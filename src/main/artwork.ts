import path from 'node:path'
import type { ArtId, ArtLook, ArtSourceView, Game } from '../shared/types'
import { normTitle } from '../shared/util'
import type { BoxArt } from './emu/art'
import { readJson, writeAtomic } from './fsx'
import type { GridDb } from './griddb'
import { KEYS } from './keys'
import type { AskSignIn } from './online/types'
import type { Vault } from './online/vault'
import type { Fetch } from './saves/manifest'
import { searchSteam, steamArt } from './steamweb'

type Kind = 'cover' | 'hero'
type Pictures = ArtLook['pictures']
type Games = ArtLook['games']
const DAY = 86_400_000

/** Consoles as the databases number or name them. */
const SCREENSCRAPER: Record<string, number> = { nes: 3, fds: 106, snes: 4, n64: 14, gc: 13, wii: 16, wiiu: 18, switch: 225, gb: 9, gbc: 10, gba: 12, nds: 15, '3ds': 17, vb: 11, pokemini: 211, ps1: 57, ps2: 58, ps3: 59, ps4: 60, psp: 61, vita: 62, xbox: 32, xbox360: 33, genesis: 1, '32x': 19, segacd: 20, saturn: 22, dreamcast: 23, sms: 2, gg: 21, sg1000: 109, arcade: 75, neogeocd: 70, ngp: 25, ngpc: 82, pce: 31, pcecd: 114, pcfx: 72, '3do': 29, atari2600: 26, atari5200: 40, atari7800: 41, jaguar: 27, lynx: 28, coleco: 48, intv: 115, vectrex: 102, ws: 45, wsc: 46, c64: 66, amiga: 64, msx: 113, zx: 76, dos: 135, scummvm: 123 }
const GAMESDB: Record<string, string> = { nes: '7', fds: '4936', snes: '6', n64: '3', gc: '2', wii: '9', wiiu: '38', switch: '4971', gb: '4', gbc: '41', gba: '5', nds: '8', '3ds': '4912', vb: '4918', pokemini: '4957', ps1: '10', ps2: '11', ps3: '12', ps4: '4919', psp: '13', vita: '39', xbox: '14', xbox360: '15', genesis: '18,36', '32x': '33', segacd: '21', saturn: '17', dreamcast: '16', sms: '35', gg: '20', sg1000: '4949', arcade: '23', neogeocd: '4956', ngp: '4922', ngpc: '4923', pce: '34', pcecd: '4955', pcfx: '4930', '3do': '25', atari2600: '22', atari5200: '26', atari7800: '27', jaguar: '28', lynx: '4924', coleco: '31', intv: '32', vectrex: '4939', ws: '4925', wsc: '4926', c64: '40', amiga: '4911', msx: '4929', zx: '4913', dos: '1' }
/** GameTDB: its folder, the list with the names, and the picture that is large enough. */
const TDB: Record<string, { dir: string; list: string; files: string[] }> = {
  gc: { dir: 'wii', list: 'wiitdb', files: ['cover/*.png'] }, wii: { dir: 'wii', list: 'wiitdb', files: ['cover/*.png'] }, wiiu: { dir: 'wiiu', list: 'wiiutdb', files: ['coverHQ/*.jpg', 'coverM/*.jpg', 'cover/*.png'] },
  nds: { dir: 'ds', list: 'dstdb', files: ['coverHQ/*.jpg', 'coverM/*.jpg', 'cover/*.png'] }, '3ds': { dir: '3ds', list: '3dstdb', files: ['coverHQ/*.jpg', 'coverM/*.jpg', 'cover/*.png'] },
  ps3: { dir: 'ps3', list: 'ps3tdb', files: ['coverHQ/*.jpg', 'coverM/*.jpg', 'cover/*.jpg'] }, switch: { dir: 'switch', list: 'switchtdb', files: ['coverHQ/*.jpg', 'coverM/*.jpg', 'cover/*.jpg'] },
}
const LANDS: Record<string, string> = { E: 'US', P: 'EN', J: 'JA', K: 'KO', D: 'DE', F: 'FR', S: 'ES', I: 'IT', R: 'RU', W: 'ZH', U: 'AU', H: 'NL', X: 'EN', Y: 'EN', Z: 'EN' }
const PLACES: Record<string, string> = { US: 'America', EN: 'Europe', JA: 'Japan', KO: 'Korea', DE: 'Germany', FR: 'France', ES: 'Spain', IT: 'Italy', RU: 'Russia', ZH: 'Taiwan', AU: 'Australia', NL: 'Netherlands' }

const HOSTS: Record<Exclude<ArtId, 'steamgriddb'>, RegExp> = {
  igdb: /^images\.igdb\.com$/, screenscraper: /(^|\.)screenscraper\.fr$/, gametdb: /^art\.gametdb\.com$/, steam: /(^|\.)steamstatic\.com$/, gog: /^images(-\d)?\.gog(-statics)?\.com$/,
  libretro: /^raw\.githubusercontent\.com$/, thegamesdb: /(^|\.)thegamesdb\.net$/, wikipedia: /^upload\.wikimedia\.org$/,
}
/** Is this a picture from there? Nothing else is ever downloaded as artwork. */
export function fromSource(id: ArtId, url: string): boolean {
  try { const u = new URL(url); return id !== 'steamgriddb' && u.protocol === 'https:' && HOSTS[id].test(u.hostname) && (id !== 'libretro' || /^\/libretro-thumbnails\//.test(u.pathname)) } catch { return false }
}

const year = (t: unknown) => { const y = Number(/\b(19[5-9]\d|20[0-4]\d)\b/.exec(String(t ?? ''))?.[1]); return y || undefined }
/** The one that is called exactly like the game comes first. */
const nearest = <T extends { name: string }>(rows: T[], title: string): T[] => { const t = normTitle(title), rank = (n: string) => { const x = normTitle(n); return x === t ? 0 : x.startsWith(t) ? 1 : x.includes(t) ? 2 : 3 }; return rows.map((r, i) => ({ r, i, k: rank(r.name) })).sort((a, b) => a.k - b.k || a.i - b.i).map((x) => x.r) }

/** Every place that covers and backgrounds can come from. SteamGridDB first, then IGDB, then the others. */
export class Artwork {
  private token?: { key: string; until: number }
  private found = new Map<string, { covers: Pictures; heroes: Pictures }>()
  private names = new Map<string, Promise<{ id: string; name: string }[]>>()

  constructor(private o: { vault: Vault; fetch: Fetch; grid: GridDb; box: BoxArt; dir: string; steam(g: Game): string | undefined }) {}

  private saved<T>(id: ArtId): T | undefined { return this.o.vault.get<T>(`art-${id}`) }
  private get igdb() { return this.saved<{ id: string; secret: string }>('igdb') ?? KEYS.igdb }
  private get scraper() { const s = this.saved<{ user: string; password: string; dev?: string; devPassword?: string }>('screenscraper'), dev = s?.dev ? { id: s.dev, password: s.devPassword ?? '' } : KEYS.screenscraper; return s && dev ? { ...s, dev: dev.id, devPassword: dev.password } : undefined }
  private get tgdb() { return this.saved<{ key: string }>('thegamesdb')?.key ?? KEYS.thegamesdb }

  views(): ArtSourceView[] {
    return [
      { id: 'steamgriddb', name: 'SteamGridDB', about: 'Covers and backgrounds made by players, for nearly every game.', on: this.o.grid.on, needs: 'page', own: true },
      { id: 'igdb', name: 'IGDB', about: 'Official covers, artwork and screenshots, old games and consoles included. It belongs to Twitch.', on: !!this.igdb, needs: 'form', own: !!this.saved('igdb') },
      { id: 'screenscraper', name: 'ScreenScraper', about: 'Boxes and fan art for console games.', on: !!this.scraper, needs: 'form', own: !!this.saved('screenscraper'), developer: !KEYS.screenscraper },
      { id: 'gametdb', name: 'GameTDB', about: 'Boxes of GameCube, Wii, Wii U, DS, 3DS, Switch and PlayStation 3 games, for each region.', on: true },
      { id: 'steam', name: 'Steam', about: 'What Steam’s store and library show.', on: true },
      { id: 'gog', name: 'GOG', about: 'Covers and screenshots from GOG’s store, good for old PC games.', on: true },
      { id: 'libretro', name: 'libretro-thumbnails', about: 'Boxes and in-game pictures of console and arcade games.', on: true },
      { id: 'thegamesdb', name: 'TheGamesDB', about: 'Boxes and fan art for PC and console games.', on: !!this.tgdb, needs: 'form', own: !!this.saved('thegamesdb') },
      { id: 'wikipedia', name: 'Wikipedia', about: 'Small covers, also of games that nobody else has.', on: true },
    ]
  }
  /** Those that can have a picture of this kind for this game. */
  for(g: Game, kind: Kind): ArtId[] {
    return this.views().map((v) => v.id).filter((id) => (id === 'gametdb' ? kind === 'cover' && !!g.emu && !!TDB[g.emu.system] : id === 'libretro' ? !!g.emu && this.o.box.has(g.emu.system) : id === 'wikipedia' ? kind === 'cover' : id === 'screenscraper' ? !g.emu || !!SCREENSCRAPER[g.emu.system] : id === 'gog' ? !g.emu : true))
  }

  async connect(id: ArtId, values: Record<string, string> | undefined, ask: AskSignIn): Promise<void> {
    const v = Object.fromEntries(Object.entries(values ?? {}).map(([k, x]) => [k, String(x).trim()]))
    if (id === 'steamgriddb') return this.o.grid.connect(v.key || undefined, ask)
    if (id === 'igdb') {
      if (!v.id || !v.secret) throw new Error('Fill in both, the client ID and the client secret.')
      this.token = undefined
      await this.twitch({ id: v.id, secret: v.secret })
      return this.o.vault.set('art-igdb', { id: v.id, secret: v.secret })
    }
    if (id === 'thegamesdb') {
      if (!v.key) throw new Error('Fill in the key.')
      await this.gamesDb('Games/ByGameName', { name: 'Tetris' }, v.key)
      return this.o.vault.set('art-thegamesdb', { key: v.key })
    }
    if (id === 'screenscraper') {
      const s = { user: v.user ?? '', password: v.password ?? '', dev: v.dev || KEYS.screenscraper?.id || '', devPassword: v.dev ? v.devPassword ?? '' : KEYS.screenscraper?.password ?? '' }
      if (!s.user || !s.password || !s.dev || !s.devPassword) throw new Error('Fill in all of it.')
      await this.scrape('ssuserInfos', {}, s)
      return this.o.vault.set('art-screenscraper', v.dev ? s : { user: s.user, password: s.password })
    }
  }
  forget(id: ArtId) { this.token = undefined; return id === 'steamgriddb' ? this.o.grid.forget() : this.o.vault.set(`art-${id}`, null) }

  // ------------------------------------------------------------ looking

  /** Games there with this name, and the pictures of the likeliest one, or of `game`. */
  async look(g: Game, kind: Kind, id: ArtId, game?: string, words?: string): Promise<ArtLook> {
    const title = words?.trim() || g.customTitle || g.title, own = words?.trim() ? undefined : g
    if (!this.views().find((v) => v.id === id)?.on) throw new Error('This isn’t connected.')
    const ready = async (games: Games, pictures: (at: string) => Promise<Pictures> | Pictures): Promise<ArtLook> => { const at = game && games.some((x) => x.id === game) ? game : games[0]?.id; return { games, game: at, pictures: at ? await pictures(at) : [] } }
    const kept = (at: string) => { const p = this.found.get(`${id}/${at}`); return (kind === 'cover' ? p?.covers : p?.heroes) ?? [] }
    const keep = (at: string, covers: Pictures, heroes: Pictures) => { if (this.found.size > 400) this.found.clear(); this.found.set(`${id}/${at}`, { covers, heroes }) }

    if (id === 'steamgriddb') {
      const games = (await this.o.grid.games(title, own && this.o.steam(own))).map((x) => ({ id: String(x.id), name: x.name, year: x.year }))
      return ready(games, async (at) => (await this.o.grid.pictures(Number(at), kind)).map((p) => ({ ...p, id: String(p.id) })))
    }
    if (id === 'igdb') {
      const rows: any[] = await this.igdbAsk(`search "${title.replace(/["\\]/g, ' ').slice(0, 100)}"; fields name,first_release_date,cover.image_id,cover.width,cover.height,game_localizations.cover.image_id,game_localizations.region.name,artworks.image_id,artworks.width,artworks.height,screenshots.image_id,screenshots.width,screenshots.height; limit 15;`)
      const at = (i: any, size: string) => `https://images.igdb.com/igdb/image/upload/t_${size}/${i.image_id}.jpg`, ok = (i: any) => /^[a-z0-9_]+$/i.test(String(i?.image_id ?? ''))
      for (const r of rows) keep(String(r.id),
        [r.cover, ...(r.game_localizations ?? []).map((l: any) => l.cover && { ...l.cover, note: l.region?.name })].filter(ok).map((i: any) => ({ id: i.image_id, url: at(i, 'original'), thumb: at(i, 'cover_big'), note: i.note, width: i.width ?? 0, height: i.height ?? 0 })),
        [...(r.artworks ?? []), ...(r.screenshots ?? [])].filter(ok).filter((i: any) => !i.width || i.width > i.height).map((i: any) => ({ id: i.image_id, url: at(i, '1080p'), thumb: at(i, 'screenshot_med'), width: i.width ?? 0, height: i.height ?? 0 })))
      return ready(nearest(rows.map((r) => ({ id: String(r.id), name: String(r.name), year: r.first_release_date ? new Date(r.first_release_date * 1000).getUTCFullYear() : undefined })), title), kept)
    }
    if (id === 'screenscraper') {
      const sys = g.emu ? SCREENSCRAPER[g.emu.system] : 138 // Windows
      const rows: any[] = (await this.scrape('jeuRecherche', { recherche: title, ...(sys ? { systemeid: String(sys) } : {}) }))?.jeux ?? []
      const games = rows.filter((r) => r?.id).map((r) => ({ id: String(r.id), name: String((r.noms ?? []).find((n: any) => ['us', 'wor', 'eu', 'ss'].includes(n.region))?.text ?? r.noms?.[0]?.text ?? r.nom ?? 'Game'), year: year((r.dates ?? [])[0]?.text) }))
      for (const r of rows) {
        const of = (types: string[]) => types.flatMap((t) => (r.medias ?? []).filter((m: any) => m.type === t && m.url)).map((m: any) => { const u = this.bare(m.url); return { id: u, url: u, thumb: `${u}&maxwidth=400&maxheight=400`, note: String(m.region ?? '').toUpperCase() || undefined, width: 0, height: 0 } })
        keep(String(r.id), of(['box-2D', 'support-2D']), of(['fanart', 'ss', 'sstitle']))
      }
      return ready(nearest(games, title), kept)
    }
    if (id === 'gametdb') return this.gameTdb(g, title, own, game)
    if (id === 'steam') {
      const known = own && this.o.steam(own), rows = nearest((await searchSteam(this.o.fetch, title)).map((x) => ({ id: x.id, name: x.title })), title)
      const games = known ? [rows.find((x) => x.id === known) ?? { id: known, name: g.customTitle || g.title }, ...rows.filter((x) => x.id !== known)] : rows
      return ready(games.slice(0, 10), async (at) => { const a = await steamArt(this.o.fetch, at); return kind === 'cover' ? (a?.covers ?? []).slice(0, 3).map((u) => ({ id: u, url: u, thumb: u, width: 0, height: 0 })) : [...(a?.heroes ?? []).map((u) => ({ url: u, thumb: u })), ...(a?.shots ?? [])].map((p) => ({ ...p, id: p.url, width: 0, height: 0 })) })
    }
    if (id === 'gog') {
      const r = await this.json(`https://catalog.gog.com/v1/catalog?limit=12&query=${encodeURIComponent(`like:${title.replace(/[™®©]/g, '')}`)}&order=desc:score&productType=in:game&countryCode=US&locale=en-US&currencyCode=USD`, 'GOG'), rows: any[] = r?.products ?? []
      for (const p of rows) keep(String(p.id), one(p.coverVertical), [...one(p.galaxyBackgroundImage), ...(p.screenshots ?? []).flatMap((s: string) => (typeof s === 'string' ? [{ id: s, url: s.replace('_{formatter}', '_1600'), thumb: s.replace('_{formatter}', '_product_card_v2_mobile_slider_639'), width: 0, height: 0 }] : []))])
      return ready(nearest(rows.map((p) => ({ id: String(p.id), name: String(p.title), year: year(p.releaseDate) })), title), kept)
    }
    if (id === 'libretro') {
      const rows = g.emu ? await this.o.box.all(g.emu, title, kind) : []
      return { games: rows.length ? [{ id: 'all', name: title }] : [], game: 'all', pictures: rows.map((r) => ({ id: r.url, url: r.url, thumb: r.url, note: r.name, width: 0, height: 0 })) }
    }
    if (id === 'thegamesdb') {
      const p = g.emu ? GAMESDB[g.emu.system] : '1', r = await this.gamesDb('Games/ByGameName', { name: title, include: 'boxart', ...(p ? { 'filter[platform]': p } : {}) })
      const games = nearest<Games[number]>((r?.data?.games ?? []).slice(0, 15).map((x: any) => ({ id: String(x.id), name: String(x.game_title), year: year(x.release_date) })), title), base = r?.include?.boxart?.base_url
      if (kind === 'cover') return ready(games, (at) => (r?.include?.boxart?.data?.[at] ?? []).filter((x: any) => x.side === 'front' && base).map((x: any) => ({ id: String(x.id), url: base.original + x.filename, thumb: base.medium + x.filename, width: 0, height: 0 })))
      return ready(games, async (at) => { const i = await this.gamesDb('Games/Images', { games_id: at, 'filter[type]': 'fanart,screenshot' }), b = i?.data?.base_url; return (b ? i.data.images?.[at] ?? [] : []).map((x: any) => ({ id: String(x.id), url: b.original + x.filename, thumb: b.medium + x.filename, width: Number(/^(\d+)/.exec(x.resolution ?? '')?.[1]) || 0, height: 0 })) })
    }
    // Wikipedia: the picture of the game's article is nearly always its box.
    const r = await this.json(`https://en.wikipedia.org/w/api.php?action=query&format=json&generator=search&gsrlimit=8&gsrsearch=${encodeURIComponent(`${title} video game`)}&prop=pageimages&piprop=original|thumbnail&pithumbsize=300&pilicense=any`, 'Wikipedia')
    const pages: any[] = Object.values(r?.query?.pages ?? {}).sort((a: any, b: any) => a.index - b.index).filter((p: any) => p.original?.source && !/\.svg(\?|$)/i.test(p.original.source))
    return { games: pages.length ? [{ id: 'all', name: title }] : [], game: 'all', pictures: nearest(pages.map((p) => ({ ...p, name: String(p.title).replace(/ \(.*\)$/, '') })), title).map((p) => ({ id: String(p.pageid), url: String(p.original.source).split('?')[0]!, thumb: String(p.thumbnail?.source ?? p.original.source).split('?')[0]!, note: p.title, width: p.original.width ?? 0, height: p.original.height ?? 0 })) }
  }

  // ------------------------------------------------------------ the databases

  private async json(url: string, name: string, init: RequestInit = {}): Promise<any> {
    const r = await this.o.fetch(url, { ...init, signal: AbortSignal.timeout(25_000) }).catch(() => { throw new Error(`${name} can’t be reached right now.`) })
    if (r.status === 404) return null
    const j: any = await r.json().catch(() => null)
    if (!r.ok) throw Object.assign(new Error(r.status === 429 ? `${name} is asked too often right now. Try again in a minute.` : `${name} answered with an error (${r.status}).`), { status: r.status })
    return j
  }

  /** IGDB is asked with a key that Twitch hands out for an hour or longer. */
  private async twitch(k = this.igdb): Promise<string> {
    if (!k) throw new Error('Connect IGDB first.')
    if (this.token && this.token.until > Date.now()) return this.token.key
    const r = await this.o.fetch('https://id.twitch.tv/oauth2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: k.id, client_secret: k.secret, grant_type: 'client_credentials' }).toString(), signal: AbortSignal.timeout(20_000) }).catch(() => { throw new Error('Twitch can’t be reached right now.') })
    const j: any = await r.json().catch(() => null)
    if (!r.ok || !j?.access_token) throw new Error([400, 401, 403].includes(r.status) ? 'Twitch doesn’t take this client ID and secret. Copy both again from its page.' : `Twitch answered with an error (${r.status}).`)
    this.token = { key: j.access_token, until: Date.now() + Math.max(60, (Number(j.expires_in) || 3600) - 300) * 1000 }
    return this.token.key
  }
  private async igdbAsk(body: string): Promise<any[]> {
    const go = async () => this.json('https://api.igdb.com/v4/games', 'IGDB', { method: 'POST', headers: { 'Client-ID': this.igdb!.id, Authorization: `Bearer ${await this.twitch()}`, Accept: 'application/json', 'Content-Type': 'text/plain' }, body })
    try { return (await go()) ?? [] } catch (e) { if ((e as { status?: number }).status !== 401) throw e; this.token = undefined; return (await go()) ?? [] }
  }

  private async scrape(what: string, args: Record<string, string>, k = this.scraper): Promise<any> {
    if (!k) throw new Error('Connect ScreenScraper first.')
    const q = new URLSearchParams({ devid: k.dev!, devpassword: k.devPassword!, softname: 'RebornGameLauncher', output: 'json', ssid: k.user, sspassword: k.password, ...args })
    const r = await this.o.fetch(`https://api.screenscraper.fr/api2/${what}.php?${q}`, { signal: AbortSignal.timeout(40_000) }).catch(() => { throw new Error('ScreenScraper can’t be reached right now.') }), text = await r.text().catch(() => '')
    if (r.status === 404) return null
    let j: any
    try { j = JSON.parse(text) } catch { /* it says errors in plain words, in French */ }
    if (r.ok && j) return j.response
    throw new Error(/d[ée]veloppeur/i.test(text) ? 'ScreenScraper doesn’t take this developer ID and password.' : /identifi|login|utilisateur/i.test(text) ? 'ScreenScraper doesn’t know this user name with this password.' : [429, 430, 431].includes(r.status) ? 'ScreenScraper says that you asked for enough today. Try again later.' : [401, 423, 426].includes(r.status) ? 'ScreenScraper is closed or too busy right now. Try again later.' : `ScreenScraper answered with an error (${r.status}).`)
  }
  /** Its picture addresses contain the sign-in. It is taken out here, and put back in when a picture is fetched. */
  private bare(url: string): string { try { const u = new URL(url); for (const k of ['devid', 'devpassword', 'softname', 'ssid', 'sspassword']) u.searchParams.delete(k); u.protocol = 'https:'; return u.toString() } catch { return '' } }
  dress(url: string): string {
    if (!fromSource('screenscraper', url)) return url
    const k = this.scraper, u = new URL(url)
    if (k) for (const [n, v] of Object.entries({ devid: k.dev!, devpassword: k.devPassword!, softname: 'RebornGameLauncher', ssid: k.user, sspassword: k.password })) u.searchParams.set(n, v)
    return u.toString()
  }

  private async gamesDb(what: string, args: Record<string, string>, key = this.tgdb): Promise<any> {
    if (!key) throw new Error('Connect TheGamesDB first.')
    try { return await this.json(`https://api.thegamesdb.net/v1/${what}?${new URLSearchParams({ apikey: key, ...args })}`, 'TheGamesDB') } catch (e) { const s = (e as { status?: number }).status; throw s === 401 || s === 403 ? new Error('TheGamesDB doesn’t take this key, or its requests for this month are used up.') : e }
  }

  /** GameTDB files its boxes under a game's number and region. The numbers come from its lists of names. */
  private tdbNames(list: string): Promise<{ id: string; name: string }[]> {
    let p = this.names.get(list)
    if (!p) this.names.set(list, (p = (async () => {
      const file = path.join(this.o.dir, `${list}.json`), have = await readJson<{ at: number; rows: { id: string; name: string }[] }>(file)
      if (have && Date.now() - have.at < 30 * DAY) return have.rows
      const r = await this.o.fetch(`https://www.gametdb.com/${list}.txt?LANG=EN`, { signal: AbortSignal.timeout(60_000) }).catch(() => null), text = r?.ok ? await r.text() : ''
      const rows = [...text.matchAll(/^([A-Z0-9-]{4,10}) = (.+?)\s*$/gm)].filter((m) => m[1] !== 'TITLES').map((m) => ({ id: m[1]!, name: m[2]! }))
      if (!rows.length) { if (have) return have.rows; throw new Error('GameTDB can’t be reached right now.') }
      await writeAtomic(file, JSON.stringify({ at: Date.now(), rows }))
      return rows
    })()))
    p.catch(() => this.names.delete(list))
    return p
  }
  private async gameTdb(g: Game, title: string, own: Game | undefined, game?: string): Promise<ArtLook> {
    const t = g.emu && TDB[g.emu.system]
    if (!t) return { games: [], pictures: [] }
    const rows = await this.tdbNames(t.list), want = normTitle(title.replace(/^(.*), (The|A|An)\b/i, '$2 $1')), code = own && gameCode(g)
    const hits = rows.filter((r) => { const n = normTitle(r.name); return n === want || (want.length > 5 && n.startsWith(want)) || (!!code && r.id.startsWith(code)) })
    const groups = new Map<string, string[]>()
    for (const r of hits) { const k = normTitle(r.name); groups.set(k, [...(groups.get(k) ?? []), r.id]) }
    const mine = code ? hits.find((r) => r.id.startsWith(code)) : undefined, names = [...groups].map(([k, ids]) => ({ id: k, name: hits.find((r) => normTitle(r.name) === k)!.name, ids }))
    const games = nearest(names, mine?.name ?? title).slice(0, 12), at = games.find((x) => x.id === game) ?? games[0]
    if (!at) return { games: [], pictures: [] }
    const ids = [...at.ids].sort((a, b) => Number(!!code && b.startsWith(code)) - Number(!!code && a.startsWith(code))).slice(0, 14), pictures: Pictures = []
    await Promise.all(ids.map(async (id, i) => {
      const land = t.dir === 'ps3' ? ({ U: 'US', E: 'EN', J: 'JA', A: 'ZH', K: 'KO' } as Record<string, string>)[id[2]!] ?? 'US' : t.dir === 'switch' ? 'US' : LANDS[id[3]!] ?? 'US'
      for (const l of [...new Set([land, 'US', 'EN', 'JA'])]) for (const f of t.files) {
        const url = `https://art.gametdb.com/${t.dir}/${f.replace('*', `${l}/${id}`)}`
        const r = await this.o.fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(15_000) }).catch(() => null)
        if (r?.ok && /^image\//.test(r.headers.get('content-type') ?? '')) { pictures[i] = { id: url, url, thumb: url, note: PLACES[l] ?? l, width: 0, height: 0 }; return }
      }
    }))
    return { games: games.map(({ id, name }) => ({ id, name })), game: at.id, pictures: pictures.filter(Boolean) }
  }

  /** The chosen picture, in full size. */
  async get(id: ArtId, url: string): Promise<Buffer> {
    if (id === 'steamgriddb') return this.o.grid.get(url)
    if (!fromSource(id, url)) throw new Error('This picture isn’t from there.')
    if (id === 'libretro') { const b = await this.o.box.picture(url); if (b) return b; throw new Error('The picture couldn’t be downloaded.') }
    const r = await this.o.fetch(this.dress(url), { signal: AbortSignal.timeout(60_000) }).catch(() => null), b = r?.ok ? Buffer.from(await r.arrayBuffer()) : null
    if (!b || b.length < 500 || b.length > 40_000_000 || !/^image\//.test(r!.headers.get('content-type') ?? '')) throw new Error('The picture couldn’t be downloaded.')
    return b
  }
}

const one = (u: unknown): Pictures => (typeof u === 'string' && u ? [{ id: u, url: u, thumb: u, width: 0, height: 0 }] : [])

/** The first letters of a game's number, as GameTDB writes it. */
function gameCode(g: Game): string | undefined {
  const id = g.emu?.titleId ?? ''
  if (g.emu?.system === 'gc' || g.emu?.system === 'wii') { const hex = /^[0-9a-f]{16}$/i.test(id) ? id.slice(8) : /^[0-9a-f]{8}$/i.test(id) ? id : ''; const t = hex ? Buffer.from(hex, 'hex').toString('latin1') : id; return /^[A-Z0-9]{4,6}$/.test(t) ? t : undefined }
  if (g.emu?.system === 'ps3') return /\b([A-Z]{4}\d{5})\b/.exec(`${id} ${g.emu.rom}`)?.[1]
  return undefined
}
