import fs from 'node:fs/promises'
import path from 'node:path'
import { isFile, readJson, writeAtomic } from '../fsx'
import { toWine } from '../parts'
import { splitArgs } from '../play'
import type { Fetch } from '../saves/manifest'
import { readInstallerData } from '../stores/ea'
import { Journal, grab } from './pull'
import type { AskSignIn, Friend, Own, Owned, Plan, SetupStep, Trophy, Who, Work } from './types'
import type { Vault } from './vault'
import { chunks, form, HttpError, SignInOver, Web } from './web'
import { crcOf, extract, readDirectory, type Entry } from './zipnet'

export const EA_PARTITION = 'persist:signin-ea'
const AUTH = 'https://accounts.ea.com/connect/auth', DONE = 'https://www.ea.com/static-pages/auth.html', API = 'https://service-aggregation-layer.juno.ea.com/graphql'

// EA's interface is GraphQL: every question names the fields it wants back.
const PLAYER = '{ me { player { displayName pd psd avatar { medium { path } } } } }'
const FRIENDS = '{ me { friends { items { player { pd displayName uniqueName nickname avatar { medium { path } } } } } } }'
const OWNED = 'query Owned($next: String) { me { ownedGameProducts(platforms: [PC], storefronts: [EA], type: [DIGITAL_FULL_GAME, PACKAGED_FULL_GAME], entitlementEnabled: true, locale: "DEFAULT", paging: { next: $next, limit: 100 }) { items { product { baseItem { gameType } } originOfferId } next } } }'
const OFFERS = 'query Offers($ids: [String!]!) { gameProducts(locale: "DEFAULT", offerIds: $ids) { items { originOfferId id gameSlug baseItem { title packArt { largestImage { path } } keyArt { largestImage { path } } } } } legacyOffers(locale: "DEFAULT", offerIds: $ids) { offerId: id isDownloadable contentId } }'
const BUILDS = 'query Builds($id: String!) { availableBuilds(offerId: $id) { buildId buildLiveDate downloadType gameVersion } }'
const LINK = 'query Link($id: String!, $build: String) { downloadUrl(buildId: $build, offerId: $id) { url } }'
const TIMES = 'query Times($slugs: [String!]!) { me { recentGames(paging: { limit: 50 }, gameSlugs: $slugs) { items { gameSlug totalPlayTimeSeconds lastSessionEndDate } } } }'
const TROPHIES = 'query Trophies($id: String!, $persona: String!, $locale: Locale!) { achievements(locale: $locale, offerId: $id, playerPsd: $persona) { achievements { id: cacheKey name description howTo awardCount images { path } } } }'

interface Saved { who: Who; persona: string }
interface Build { id: string; version?: string }
/** What is on this PC, to tell later which files changed. */
interface Have { version: string; files: [name: string, size: number, crc: number][] }

export const cleanTitle = (t: string) => t.replace(/[™®©]/g, '').replace(/\s+/g, ' ').trim()
export const folderName = (t: string) => cleanTitle(t).replace(/[<>:"/\\|?*\0-\x1f]/g, '').replace(/[. ]+$/, '').trim() || 'Game'

/** The newest build that is out for everybody. */
export function newest(rows: any[]): Build | null {
  const live = (rows ?? []).filter((b) => b?.buildId && (!b.downloadType || /^live$/i.test(b.downloadType))).sort((a, b) => Date.parse(b.buildLiveDate ?? 0) - Date.parse(a.buildLiveDate ?? 0))
  return live.length ? { id: String(live[0].buildId), version: live[0].gameVersion ?? undefined } : null
}

/** The last step of every EA game: its own small program notes the game in Windows and installs what it needs. */
export async function touchup(dir: string, title: string, version: string, wine: boolean): Promise<SetupStep[]> {
  const raw = await fs.readFile(path.join(dir, '__Installer', 'installerdata.xml')).catch(() => null)
  if (!raw) return []
  const xml = raw[0] === 0xff && raw[1] === 0xfe ? raw.toString('utf16le') : raw.toString('utf8'), part = /<touchup>([\s\S]*?)<\/touchup>/i.exec(xml)?.[1] ?? /<executable>([\s\S]*?)<\/executable>/i.exec(xml)?.[1]
  const text = (k: string) => new RegExp(`<${k}>\\s*([^<]+?)\\s*</${k}>`, 'i').exec(part ?? '')?.[1]?.replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  const file = text('filePath')
  if (!file) return []
  const parts = file.replace(/^\[[^\]]*\]/, '').split(/[\\/]+/).filter(Boolean), exe = path.join(dir, ...parts)
  if (parts.includes('..') || !(await isFile(exe))) return []
  const at = wine ? toWine(dir) : dir
  // The folder is filled in after splitting: it may have spaces in it.
  const args = splitArgs(text('parameters') ?? 'install -locale {locale} -installPath "{installLocation}" -autologging').map((a) => a.replace(/\{locale\}/g, 'en_US').replace(/\{installLocation\}/g, () => at))
  // Windows asks for administrator rights, so it only runs again for an update when the game wants that.
  return [{ name: title, exe, args, own: /forceTouchupInstallerAfterUpdate\s*=\s*"(1|true)"/i.test(xml) ? version : 'once' }]
}

/** EA. Games come straight from EA's servers; starting them stays the EA app's part, because it holds the licence. */
export class Ea {
  readonly id = 'ea' as const
  readonly name = 'EA'
  private web: Web
  private token: { value: string; until: number } | null = null
  private asking: Promise<string> | null = null
  private slugs = new Map<string, string>()
  private lists = new Map<string, { build: Build; at: number; entries: Entry[]; length: number }>()

  constructor(private vault: Vault, private fetch: Fetch, private page: Fetch, private keep: () => Promise<void>, private dir: string) { this.web = new Web(fetch, 'EA') }

  private get saved() { return this.vault.get<Saved>('ea') }
  who(): Who | undefined { return this.saved?.who }

  async signIn(ask: AskSignIn): Promise<Who> {
    await ask({ store: 'EA', partition: EA_PARTITION, url: `${AUTH}?${form({ client_id: 'DX_DROP_JS_WEB_APP', response_type: 'token', redirect_uri: DONE })}`, found: (url) => (url.startsWith(DONE) ? 'ok' : undefined) })
    this.token = null
    const p = (await this.ask(PLAYER, {}, true))?.me?.player
    if (!p?.pd) throw new Error('EA didn’t say who signed in. Try again.')
    const who: Who = { id: String(p.pd), name: p.displayName || 'EA', avatar: p.avatar?.medium?.path }
    await this.vault.set('ea', { who, persona: String(p.psd ?? '') } satisfies Saved)
    return who
  }
  async signOut() { this.token = null; this.lists.clear(); await this.vault.set('ea', null) }

  /** EA hands out a key for a few hours to whoever is signed in on its page. */
  private key(fresh = false): Promise<string> {
    if (!fresh && this.token && this.token.until > Date.now() + 5 * 60_000) return Promise.resolve(this.token.value)
    return (this.asking ??= (async () => {
      const r = await new Web(this.page, 'EA').json(`${AUTH}?${form({ client_id: 'ORIGIN_JS_SDK', response_type: 'token', redirect_uri: 'nucleus:rest', prompt: 'none' })}`)
        .catch((e) => { if (e instanceof HttpError && [400, 401, 403].includes(e.status)) throw new SignInOver('EA'); throw e })
      if (!r?.access_token) throw new SignInOver('EA')
      this.token = { value: r.access_token, until: Date.now() + Number(r.expires_in ?? 3600) * 1000 }
      void this.keep().catch(() => {})
      return this.token.value
    })().finally(() => { this.asking = null }))
  }

  private async ask(query: string, variables: Record<string, unknown>, first = false): Promise<any> {
    if (!first && !this.saved) throw new SignInOver('EA')
    for (let again = false; ; again = true) {
      const k = await this.key(again)
      try {
        const r = await this.web.json(API, { method: 'POST', headers: { Authorization: `Bearer ${k}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) })
        if (r?.data && Object.values(r.data).some((x) => x !== null)) return r.data
        if (!again && r?.errors?.some((e: any) => /auth|token|permission/i.test(`${e?.message} ${e?.extensions?.code}`))) continue
        throw new HttpError(200, `EA answered with an error${r?.errors?.[0]?.message ? `: ${String(r.errors[0].message).slice(0, 160)}` : ''}.`, r)
      } catch (e) { if (!again && e instanceof HttpError && [401, 403].includes(e.status)) continue; throw e }
    }
  }

  /** EA says who they are, but tells only its own app who is online. */
  async friends(): Promise<Friend[]> {
    const rows: any[] = (await this.ask(FRIENDS, {}))?.me?.friends?.items ?? []
    return rows.map((r) => r?.player).filter((p) => p?.pd && (p.displayName || p.nickname || p.uniqueName)).map((p): Friend => ({ id: String(p.pd), name: String(p.displayName || p.nickname || p.uniqueName), avatar: p.avatar?.medium?.path || undefined, state: 'unknown' }))
  }

  async owned(): Promise<Owned[]> {
    const offers: string[] = [], out: Owned[] = [], seen = new Set<string>()
    for (let next: string | undefined, page = 0; page < 60; page++) {
      const r = (await this.ask(OWNED, { next }))?.me?.ownedGameProducts
      for (const i of r?.items ?? []) if (i?.originOfferId && i.product?.baseItem?.gameType === 'BASE_GAME') offers.push(i.originOfferId)
      if (!r?.next || !r.items?.length) break
      next = r.next
    }
    for (const part of chunks([...new Set(offers)], 80)) {
      const r = await this.ask(OFFERS, { ids: part }), legacy = new Map<string, any>((r.legacyOffers ?? []).filter(Boolean).map((o: any) => [o.offerId, o]))
      const products: any[] = (r.gameProducts?.items ?? []).filter(Boolean)
      for (const id of part) {
        const p = products.find((x) => x.originOfferId === id) ?? products.find((x) => x.id === id), o = legacy.get(id), title = p?.baseItem?.title && cleanTitle(p.baseItem.title)
        // The same game in two editions is one game.
        if (!title || seen.has(title.toLowerCase())) continue
        seen.add(title.toLowerCase())
        if (p.gameSlug) this.slugs.set(id, p.gameSlug)
        out.push({ id, title, ids: [id, o?.contentId, p.id].filter(Boolean).map(String), cover: p.baseItem.packArt?.largestImage?.path, hero: p.baseItem.keyArt?.largestImage?.path, needs: o?.isDownloadable === false ? 'the EA app' : undefined })
      }
    }
    return out
  }

  async minutes(ids: string[]): Promise<Map<string, { minutes: number; last?: number }>> {
    const out = new Map<string, { minutes: number; last?: number }>(), by = new Map(ids.filter((i) => this.slugs.has(i)).map((i) => [this.slugs.get(i)!, i]))
    for (const part of chunks([...by.keys()], 50)) for (const i of (await this.ask(TIMES, { slugs: part }))?.me?.recentGames?.items ?? []) {
      const id = by.get(i?.gameSlug)
      if (id && i.totalPlayTimeSeconds) out.set(id, { minutes: Math.round(i.totalPlayTimeSeconds / 60), last: Date.parse(i.lastSessionEndDate) || undefined })
    }
    return out
  }

  async trophies(id: string): Promise<Trophy[]> {
    const persona = this.saved?.persona
    if (!persona) return []
    let r: any = null
    for (const locale of ['DEFAULT', 'US']) { r = await this.ask(TROPHIES, { id, persona, locale }).catch((e) => { if (e instanceof HttpError && [200, 400, 404].includes(e.status)) return null; throw e }); if (r) break }
    return [r?.achievements ?? []].flat().flatMap((s: any) => s?.achievements ?? []).filter((a: any) => a?.name).map((a: any): Trophy => {
      const icon = [a.images].flat().find((i: any) => i?.path)?.path
      return { id: String(a.id), name: a.name, about: a.description || a.howTo || undefined, icon, gray: icon, done: Number(a.awardCount) > 0 }
    })
  }

  // ------------------------------------------------------------ on this PC

  async latest(id: string): Promise<string | undefined> { return newest((await this.ask(BUILDS, { id }))?.availableBuilds)?.id }

  private async url(id: string, build: string): Promise<string> {
    const u = (await this.ask(LINK, { id, build }))?.downloadUrl?.url
    if (!u) throw new Error('EA didn’t say where this game can be downloaded.')
    return u
  }

  /** The list of files of the newest build. The game itself isn't fetched for that. */
  private async list(id: string, signal?: AbortSignal) {
    const build = newest((await this.ask(BUILDS, { id }))?.availableBuilds)
    if (!build) throw new Error('EA has no download for this game. The EA app may still have it.')
    const old = this.lists.get(id)
    if (old?.build.id === build.id && Date.now() - old.at < 30 * 60_000) return old
    const url = await this.url(id, build.id), r = await this.web.raw(url, { headers: { Range: 'bytes=0-0' } })
    const length = Number(/\/(\d+)\s*$/.exec(r.headers.get('content-range') ?? '')?.[1])
    await r.body?.cancel().catch(() => {})
    if (!length) throw new Error('EA didn’t say how large this game is.')
    const entries = await readDirectory((from, to) => grab(this.fetch, url, { from, to, signal, store: 'EA' }), length)
    const l = { build, at: Date.now(), entries, length }
    this.lists.set(id, l)
    return l
  }

  async plan(id: string): Promise<Plan> {
    const { entries, build } = await this.list(id)
    return { download: entries.reduce((n, e) => n + e.packed, 0), disk: entries.reduce((n, e) => n + e.size, 0), version: build.id }
  }

  private file(id: string, end: string) { return path.join(this.dir, `${id.replace(/[^\w.-]+/g, '_')}${end}`) }

  async work(w: Work): Promise<Own> {
    w.tell({ note: 'Asking EA for the files' })
    const { entries, build, length } = await this.list(w.id, w.signal)
    if (w.signal.aborted) throw new Error('stopped')
    const dir = w.dir ?? path.join(w.base, folderName(w.title))
    if (!w.dir) w.tell({ folder: dir })
    await fs.mkdir(dir, { recursive: true })
    const journal = await Journal.open(this.file(w.id, '.log'), `${build.id}/${length}/${w.kind === 'repair' ? 'repair' : ''}`), before = (await readJson<Have>(this.file(w.id, '.json')))?.files ?? []
    // Files that are there already and right don't come again.
    const had = new Map(before.map(([n, size, crc]) => [n.toLowerCase(), { size, crc }])), right = new Set<number>()
    let seen = 0
    const all = entries.reduce((n, e) => n + e.size, 0), checking = w.kind === 'repair'
    for (const [i, e] of entries.entries()) {
      if (w.signal.aborted) { await journal.flush(); throw new Error('stopped') }
      if (e.dir || journal.has(`f${i}`)) { seen += e.size; continue }
      const at = path.join(dir, ...e.name.split('/')), size = (await fs.stat(at).catch(() => null))?.size, old = had.get(e.name.toLowerCase())
      if (size === e.size) {
        const same = old && old.size === e.size && old.crc === e.crc
        if (!checking && same) right.add(i)
        // Changed since the last version: no need to read it. Otherwise nobody knows yet what this file is.
        else if (checking || !old) { const start = seen; if ((await crcOf(at, w.signal, (n) => { seen += n; w.tell({ note: 'Checking the files', share: seen / Math.max(1, all) }) }).catch((err) => { if (w.signal.aborted) throw new Error('stopped'); void err; return -1 })) === e.crc) { right.add(i); if (checking) journal.add(`f${i}`) } seen = start }
      }
      seen += e.size
    }
    w.tell({ note: undefined })
    let link = await this.url(w.id, build.id), asked = Date.now()
    await extract({
      entries, dir, journal, signal: w.signal, tell: w.tell, want: (i) => !right.has(i),
      range: async (from, to, got, signal) => {
        const used = link
        try { return await grab(this.fetch, used, { from, to, got, signal, store: 'EA' }) } catch (e) {
          // Links to the files only hold for a while.
          if (e instanceof HttpError && [401, 403, 404, 410].includes(e.status) && used === link && Date.now() - asked > 10_000) { asked = Date.now(); link = await this.url(w.id, build.id) }
          throw e
        }
      },
    })
    const now = new Set(entries.map((e) => e.name.toLowerCase()))
    if (w.kind === 'update') for (const [n] of before) if (!now.has(n.toLowerCase()) && !n.includes('..')) await fs.rm(path.join(dir, ...n.split('/')), { force: true }).catch(() => {})
    await writeAtomic(this.file(w.id, '.json'), JSON.stringify({ version: build.id, files: entries.filter((e) => !e.dir).map((e) => [e.name, e.size, e.crc]) } satisfies Have))
    await journal.drop()
    const data = await readInstallerData(dir), wine = process.platform !== 'win32'
    return { store: 'ea', id: w.id, dir, target: 'windows', version: build.id, exe: data?.exe, cwd: data?.exe && path.dirname(data.exe), setup: await touchup(dir, w.title, build.id, wine), size: all }
  }

  /** Cancelled or uninstalled: what the launcher noted about the files goes too. */
  async remove(id: string) { for (const e of ['.json', '.log']) await fs.rm(this.file(id, e), { force: true }) }
}
