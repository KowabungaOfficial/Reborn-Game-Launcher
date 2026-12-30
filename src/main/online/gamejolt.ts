import fs from 'node:fs/promises'
import path from 'node:path'
import type { SevenZip } from '../archives'
import { ARCHIVE } from '../archives'
import { readJson, writeAtomic } from '../fsx'
import type { Fetch } from '../saves/manifest'
import { FETCHED, folderFor, programOf, putInPlace, sameVersion, SetupOnly } from './place'
import { Fatal, Gauge, toDisk } from './pull'
import { JoltGrid, type GridEars } from './joltgrid'
import type { AskSignIn, Friend, Own, Owned, Plan, Target, Trophy, Who, Work } from './types'
import type { Vault } from './vault'
import { HttpError, SignInOver, Web } from './web'

const SITE = 'https://gamejolt.com', API = `${SITE}/site-api/web`
export const JOLT_PARTITION = 'persist:signin-gamejolt'

interface Build { id: number; game_package_id: number; game_release_id: number; type?: string; status?: string; is_installer?: boolean; primary_file?: { filename?: string; filesize?: string | number }; os_windows?: boolean; os_windows_64?: boolean; os_linux?: boolean; os_linux_64?: boolean }
interface Release { id: number; game_package_id: number; version_number?: string; published_on?: number; added_on?: number }
interface Pack { id: number; title?: string; sort?: number; visibility?: string }
interface Payload { packages?: Pack[]; releases?: Release[]; builds?: Build[]; launchOptions?: { game_build_id: number; os: string; executable_path: string }[]; sellables?: { type?: string; is_owned?: boolean; resource?: { id?: number }; title?: string }[] }

const fits = (b: Partial<Build>, t: Target) => (t === 'windows' ? !!(b.os_windows || b.os_windows_64) : !!(b.os_linux || b.os_linux_64))
const size = (b?: Build) => Number(b?.primary_file?.filesize) || undefined

/** The newest build of every edition that runs here. */
export function editions(p: Payload, target: Target, title = ''): { pack: Pack; release?: Release; build: Build; buy: boolean }[] {
  const out: { pack: Pack; release?: Release; build: Build; buy: boolean }[] = []
  for (const pack of [...(p.packages ?? [])].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0))) {
    if (pack.visibility === 'private') continue
    const when = (r: Release) => r.published_on || r.added_on || r.id
    for (const release of (p.releases ?? []).filter((r) => r.game_package_id === pack.id).sort((a, b) => when(b) - when(a) || b.id - a.id)) {
      const mine = (p.builds ?? []).filter((b) => b.game_release_id === release.id && (b.type ?? 'downloadable') === 'downloadable' && (b.status ?? 'active') === 'active' && fits(b, target))
      // Something that only has to be unpacked is better than a setup, and 64 bits are better than 32.
      const rate = (b: Build) => (b.is_installer ? 0 : 2) + ((target === 'windows' ? b.os_windows_64 : b.os_linux_64) ? 1 : 0)
      const build = mine.sort((a, b) => rate(b) - rate(a) || b.id - a.id)[0]
      if (!build) continue
      const deal = p.sellables?.find((s) => s.resource?.id === pack.id)
      out.push({ pack: { ...pack, title: pack.title || title }, release, build, buy: deal?.type === 'paid' && !deal.is_owned })
      break
    }
  }
  return out
}

/** Game Jolt. Most of its games are free, and the person's library there is what they follow or own. */
export class GameJolt {
  readonly id = 'gamejolt' as const
  readonly name = 'Game Jolt'
  private web: Web
  private pages = new Map<string, { at: number; p: Promise<Payload> }>()
  readonly grid: JoltGrid
  /** `cookie`: what the site noted under a name. `heard`: a friend came or went. */
  constructor(private vault: Vault, private fetch: Fetch, pageFetch: Fetch, private keep: () => Promise<void>, private seven: SevenZip, private dir: string, private cookie: (url: string, name: string) => Promise<string | undefined> = async () => undefined, heard: () => void = () => {}, ears: GridEars = {}) {
    this.web = new Web(pageFetch, this.name)
    this.grid = new JoltGrid(async (what, body) => { const r = await this.web.raw(`https://grid.gamejolt.com/grid/${what}`, body ? { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}), t = await r.text(); try { return JSON.parse(t) } catch { return t } }, heard, ears, () => this.friends())
  }

  who() { return this.vault.get<{ who: Who }>('gamejolt')?.who }

  private async ask(where: string, body?: object): Promise<any> {
    const r = await this.web.json<any>(`${API}/${where}`, body ? { method: 'POST', body: JSON.stringify(body), headers: { Accept: 'application/json', 'Content-Type': 'application/json' } } : { headers: { Accept: 'application/json' } })
    return { ...(r?.payload ?? {}), user: r?.user ?? r?.payload?.user }
  }
  private static person(u: any): Who | undefined { return u?.id && u.username ? { id: String(u.id), name: String(u.display_name || u.username), avatar: u.img_avatar || undefined } : undefined }

  async signIn(ask: AskSignIn): Promise<Who> {
    let who: (Who & { user: string }) | undefined
    await ask({
      store: this.name, url: `${SITE}/login`, partition: JOLT_PARTITION,
      found: async (u) => {
        if (!/^https:\/\/([\w-]+\.)?gamejolt\.com\//i.test(u) || /^\/(login|join|retrieve|reset)/i.test(new URL(u).pathname)) return undefined
        const { user } = await this.ask('touch'), p = GameJolt.person(user)
        if (p) who = { ...p, user: String(user.username) }
        return p ? 'yes' : undefined
      },
    })
    if (!who) throw new Error('Game Jolt didn’t accept the sign-in.')
    await this.keep()
    await this.vault.set('gamejolt', { who: { id: who.id, name: who.name, avatar: who.avatar }, user: who.user })
    return who
  }
  async signOut() { this.grid.close(); await this.vault.set('gamejolt', null); this.pages.clear() }

  /** Game Jolt says who is online, but not what they play. */
  async friends(): Promise<Friend[]> {
    const who = this.who(), key = who && (await this.cookie(SITE, 'frontend'))
    if (!who || !key) throw new SignInOver(this.name)
    return this.grid.friends(who, decodeURIComponent(key))
  }
  /** What the open line knows right now. */
  get present(): Friend[] | null { return this.grid.open ? this.grid.list() : null }
  hangUp() { this.grid.close() }

  /** Games that the person took from the store's pages without following them. */
  private get addedFile() { return path.join(this.dir, 'added.json') }
  async added(): Promise<Owned[]> { return (await readJson<Owned[]>(this.addedFile)) ?? [] }

  private static row(g: any, platform: NodeJS.Platform): Owned | null {
    const c = g?.compatibility ?? {}, linux = fits(c, 'linux')
    if (!g?.id || !g.title || !(fits(c, 'windows') || (linux && platform !== 'win32'))) return null
    return { id: String(g.id), title: String(g.title).trim(), cover: g.img_thumbnail || undefined, hero: g.header_media_item?.mediaserver_url || undefined, linux: linux || undefined }
  }

  async owned(platform: NodeJS.Platform = process.platform): Promise<Owned[]> {
    const rows = new Map((await this.added()).map((r) => [r.id, r])), user = this.vault.get<{ user: string }>('gamejolt')?.user
    if (!user) return [...rows.values()]
    const { user: me } = await this.ask('touch')
    if (!me) throw new SignInOver(this.name)
    for (const kind of ['owned', 'followed']) {
      let seen = 0
      for (let page = 1; page <= 100; page++) {
        const r = await this.ask(`library/games/${kind}/@${encodeURIComponent(user)}?page=${page}`).catch((e) => { if (e instanceof HttpError && [403, 404].includes(e.status)) return {}; throw e })
        const list: any[] = r.games ?? []
        for (const g of list) { const row = GameJolt.row(g, platform); if (row) rows.set(row.id, row) }
        seen += list.length
        if (!list.length || seen >= Number(r.gamesCount ?? 0)) break
      }
    }
    return [...rows.values()]
  }

  /** Puts one game into the library, straight from its page in the store. */
  async take(id: string, platform: NodeJS.Platform = process.platform): Promise<Owned> {
    const { game } = await this.ask(`discover/games/${encodeURIComponent(id)}`), row = GameJolt.row(game, platform)
    if (!game) throw new Error('Game Jolt doesn’t know this game.')
    if (!row) throw new Error(`${String(game.title).trim()} has nothing to download for ${platform === 'win32' ? 'Windows' : 'Windows or Linux'}. It may only run in the browser.`)
    const all = (await this.added()).filter((x) => x.id !== row.id)
    await fs.mkdir(this.dir, { recursive: true })
    await writeAtomic(this.addedFile, JSON.stringify([...all, row]))
    return row
  }
  async letGo(id: string) { const all = await this.added(); if (all.some((x) => x.id === id)) await writeAtomic(this.addedFile, JSON.stringify(all.filter((x) => x.id !== id))) }

  private payload(id: string): Promise<Payload> {
    const old = this.pages.get(id)
    if (old && Date.now() - old.at < 5 * 60_000) return old.p
    const p = this.ask(`discover/games/overview/${encodeURIComponent(id)}`) as Promise<Payload>
    p.catch(() => this.pages.delete(id))
    this.pages.set(id, { at: Date.now(), p })
    return p
  }
  /** What there is for a system, so that only that can be chosen. */
  async targets(id: string): Promise<Target[]> { const p = await this.payload(id); return (['linux', 'windows'] as const).filter((t) => editions(p, t).length) }

  private async pick(id: string, target: Target, choice?: string) {
    const p = await this.payload(id), all = editions(p, target)
    if (!all.length) throw new Fatal(`This game has nothing to download for ${target === 'windows' ? 'Windows' : 'Linux'}. It may only run in the browser.`)
    return { p, all, one: all.find((e) => String(e.pack.id) === choice) ?? all.find((e) => !e.buy) ?? all[0]! }
  }

  async plan(id: string, target: Target, choice?: string): Promise<Plan> {
    const { all, one } = await this.pick(id, target, choice), download = size(one.build)
    return {
      download, disk: download && Math.round(download * 2.5), version: String(one.build.id), choice: String(one.pack.id),
      choices: all.length > 1 ? all.map((e) => ({ value: String(e.pack.id), label: e.pack.title || 'The game', note: [e.release?.version_number, e.buy ? 'has to be bought' : ''].filter(Boolean).join(', ') || undefined })) : undefined,
      problem: one.buy ? 'This has to be bought on Game Jolt first.' : undefined,
      note: one.build.is_installer ? 'This game only comes with its own setup program. The launcher downloads it and then opens it for you.' : undefined,
    }
  }
  /** Looks at the store again, not at what it said a moment ago. */
  async latest(id: string, target: Target, choice?: string) { this.pages.delete(id); return String((await this.pick(id, target, choice)).one.build.id) }

  async work(w: Work): Promise<Own> {
    const { p, one } = await this.pick(w.id, w.target, w.choice), { build } = one, name = path.basename(String(build.primary_file?.filename || 'game.zip').replace(/\\/g, '/')).replace(/[<>:"|?*\0-\x1f]/g, '_')
    if (one.buy) throw new Fatal('This has to be bought on Game Jolt first.')
    const dir = w.dir ?? path.join(w.base, folderFor(w.title)), at = path.join(dir, FETCHED), file = path.join(at, name)
    w.tell({ folder: dir })
    await sameVersion(at, String(build.id))
    await toDisk(this.fetch, async () => {
      const { url } = await this.ask(`discover/games/builds/get-download-url/${build.id}`, { forceDownload: true })
      if (typeof url !== 'string' || !/^(https:)?\/\//i.test(url)) throw new Fatal('Game Jolt didn’t hand over this download. It may have to be bought, or opened with a key.')
      return url.startsWith('//') ? `https:${url}` : url
    }, file, { store: this.name, signal: w.signal, gauge: new Gauge(size(build) ?? 0, 0, w.tell) })
    if (build.is_installer && !ARCHIVE.test(name)) throw new SetupOnly(file)
    const top = await putInPlace(w, { seven: this.seven, file, dir, note: path.join(this.dir, `${w.id}.json`) })
    const named = (p.launchOptions ?? []).filter((x) => x.game_build_id === build.id && x.os.startsWith(w.target)).sort((a, b) => Number(b.os.endsWith('64')) - Number(a.os.endsWith('64'))).map((x) => String(x.executable_path))
    const exe = await programOf(dir, w.title, w.target, named, top)
    return { store: 'gamejolt', id: w.id, dir, target: w.target, version: String(build.id), choice: String(one.pack.id), exe, cwd: exe && path.dirname(exe) }
  }

  /** Lets the game sign in by itself, which it needs for trophies and high scores. It looks for this file next to its program. */
  async greet(own: Own): Promise<() => Promise<void>> {
    const files = [...new Set([own.dir, own.exe ? path.dirname(own.exe) : own.dir])].map((d) => path.join(d, '.gj-credentials'))
    const clear = async () => { await Promise.all(files.map((f) => fs.rm(f, { force: true }).catch(() => {}))) }
    if (!this.who()) return clear
    const r = await this.ask(`dash/token/get-for-game?game_id=${encodeURIComponent(own.id)}`)
    if (r.username && r.token) await Promise.all(files.map((f) => fs.writeFile(f, `0.2.1\n${r.username}\n${r.token}\n`, { mode: 0o600 })))
    return clear
  }

  async trophies(id: string): Promise<Trophy[]> {
    const r = await this.ask(`discover/games/trophies/${encodeURIComponent(id)}`), got = new Map<number, number>((r.trophiesAchieved ?? []).map((a: any) => [a.game_trophy_id, Number(a.logged_on) || 0]))
    return (r.trophies ?? []).filter((t: any) => t?.id && t.visible !== false).map((t: any): Trophy => ({
      id: String(t.id), name: String(t.title), about: t.description || undefined, icon: t.img_thumbnail || undefined, done: got.has(t.id), at: got.get(t.id) || undefined, hidden: !!t.secret && !got.has(t.id) || undefined, points: Number(t.experience) || undefined,
    }))
  }

  /** Some files that came with the game, to recognise its folder. */
  async marks(id: string) { return ((await readJson<string[]>(path.join(this.dir, `${id}.json`))) ?? []).slice(0, 40) }
  async remove(id: string) { await fs.rm(path.join(this.dir, `${id}.json`), { force: true }) }
}
