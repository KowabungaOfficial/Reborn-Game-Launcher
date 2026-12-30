import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { inflate, inflateRaw, zstdDecompress } from 'node:zlib'
import { load as loadYaml } from 'js-yaml'
import { isFile, writeAtomic } from '../fsx'
import type { Fetch } from '../saves/manifest'
import { toWine } from '../parts'
import { splitArgs } from '../play'
import { Demux, DemuxError, type Channel } from './demux'
import { cleanTitle, folderName } from './ea'
import { decode, encode, type Shape } from './pb'
import { Fatal, Files, Gauge, Journal, crew, grab, safeJoin } from './pull'
import type { AskSignIn, Friend, Own, Owned, Plan, SetupStep, Trophy, Who, Work } from './types'
import type { Vault } from './vault'
import { chunks, HttpError, SignInOver, Web } from './web'

// Not kept on the drive: the page notes its keys in plain text, and the launcher has its own copy, encrypted.
const UBI_PARTITION = 'signin-ubisoft'
const APP = '82b650c0-6cb3-40c0-9f41-25a53b62b206', PAGE = `https://connect.ubisoft.com/login?appId=${APP}&genomeId=42d07c95-9914-4450-8b38-267c4e462b21&lang=en-US&nextUrl=https:%2F%2Fconnect.ubisoft.com%2Fready`
/** Ubisoft Connect's own number at Ubisoft. */
const CONNECT = 'f68a4bb5-608a-4ff2-8123-be8ef797e0a6'
const TROPHIES = 'query GetAchievements($spaceId: String!, $productId: Int) { game(spaceId: $spaceId) { id viewer { meta { id achievements(productId: $productId) { nodes { id achievementId title description icon viewer { meta { id completionDate isCompleted } } } } } } } }'
/** "Assassin's Creed Mirage (PC)" is a game, Ubisoft's own apps are not. */
export const gameOf = (app: string) => (!app || /ubisoft connect|uplay|harbour|ubi(services|soft club)|\b(web|mobile|launcher|overlay|companion)\b/i.test(app) ? undefined : app.replace(/[™®©]/g, '').replace(/\s*[-–([]?\s*\b(PC|Steam|Epic|Uplay|Windows|PS[45]|PlayStation ?\d?|Xbox[\w ]*|XB1|XBSX|Switch|Stadia|Luna|Live|Prod(uction)?|Retail)\b[\w ]*[)\]]?\s*$/i, '').trim() || undefined)
const SERVICES = 'https://public-ubiservices.ubi.com', SESSIONS = `${SERVICES}/v3/profiles/sessions`, ART = 'https://ubistatic3-a.akamaihd.net/orbit/uplay_launcher_3_0/assets/'
/** The number of the Ubisoft Connect version that this was written for. The server tells the current one. */
const CLIENT = 13393

// ------------------------------------------------------------ messages, only the fields that are used

const OWNER_UP: Shape = { request: [1, { id: [1, 'int'], start: [2, { associations: [2, 'bool'], version: [3, 'int'], staging: [5, 'bool'] }], token: [28, { product: [1, 'int'] }], ticket: [30, 'text'], session: [31, 'text'] }] }
const OWNER_DOWN: Shape = {
  response: [1, {
    id: [1, 'int'],
    start: [2, { success: [1, 'bool'], owned: [2, { games: [1, { id: [1, 'int'], owned: [20, 'bool'], type: [8, 'int'], state: [13, 'int'], config: [17, 'text'], uplay: [19, 'int'], manifest: [21, 'text'], partner: [38, 'int'], suspended: [33, 'int'] }, 'many'] }] }],
    token: [27, { success: [1, 'bool'], token: [2, 'text'], until: [3, 'int'] }],
  }],
}
const LOAD_UP: Shape = { request: [1, { id: [1, 'int'], start: [2, { token: [5, 'text'] }], urls: [3, { wanted: [1, { product: [1, 'int'], paths: [2, 'text', 'many'] }, 'many'] }] }] }
const LOAD_DOWN: Shape = { response: [1, { id: [1, 'int'], start: [2, { ok: [1, 'bool'] }], urls: [3, { answers: [1, { result: [1, 'int'], files: [2, { urls: [1, 'text', 'many'] }, 'many'] }, 'many'], ttl: [2, 'int'] }] }] }

const FILE: Shape = { name: [1, 'text'], size: [2, 'int'], dir: [3, 'bool'], hashes: [4, 'bytes', 'many'], slices: [7, { size: [1, 'int'], packed: [2, 'int'], sum: [3, 'bytes'], at: [4, 'int'] }, 'many'] }
export const MANIFEST: Shape = {
  licenses: [1, { id: [1, 'text'], version: [2, 'int'] }, 'many'],
  runs: [2, { exe: [1, 'text'], cwd: [2, 'text'], args: [3, 'text'], about: [4, 'text'], id: [5, 'text'], version: [6, 'int'], kind: [8, 'int'] }, 'many'],
  registry: [5, { key: [1, 'text'], type: [2, 'int'], texts: [3, { value: [1, 'text'], language: [2, 'text'] }, 'many'], numbers: [4, { value: [1, 'int'], language: [2, 'text'] }, 'many'] }, 'many'],
  chunks: [4, { id: [1, 'int'], type: [2, 'int'], files: [3, FILE, 'many'], uplay: [4, 'int'], language: [5, 'text'], tags: [7, 'text'], uplays: [8, 'int', 'many'] }, 'many'],
  packed: [17, 'bool'], version: [20, 'text'], method: [21, 'int'], languages: [23, { code: [1, 'text'] }, 'many'],
}
const STATE: Shape = {
  manifest: [1, 'text'], version: [2, 'int'], language: [3, 'text'], licenses: [4, { id: [1, 'text'], version: [2, 'int'] }, 'many'],
  chunks: [6, { id: [1, 'int'], required: [2, 'bool'], here: [3, 'bool'], language: [4, 'text'], uplay: [5, 'int'], tags: [6, 'text'], uplays: [7, 'int', 'many'] }, 'many'],
  shortcut: [11, 'text'], languages: [17, 'text', 'many'], name: [22, 'text'], gameVersion: [25, 'text'], installed: [26, 'text', 'many'], uplay: [28, 'int'], date: [32, 'int'],
}

interface Slice { size: number; packed: number; sum?: Buffer; at?: number }
export interface UbiFile { name: string; size: number; dir?: boolean; hashes: Buffer[]; slices: Slice[] }
interface Chunk { id: number; type: number; files: UbiFile[]; uplay?: number; language?: string; tags?: string; uplays: number[] }
export interface Manifest { licenses: { id: string; version: number }[]; runs: { exe: string; cwd: string; args: string; about: string; id?: string; version?: number; kind?: number }[]; registry: { key: string; type: number; texts: { value: string; language?: string }[]; numbers: { value: number; language?: string }[] }[]; chunks: Chunk[]; packed?: boolean; version?: string; method?: number; languages: { code: string }[] }

/** These files start with 356 bytes of signature. */
const HEADER = 356
export const readManifest = async (raw: Buffer): Promise<Manifest> => decode<Manifest>(MANIFEST, await promisify(inflate)(raw.subarray(HEADER)).catch(() => { throw new Fatal('Ubisoft’s list of files can’t be read.') }) as Buffer)
/** Where a part of a file is on Ubisoft's servers. */
export const slicePath = (hash: string) => { const h = hash.toUpperCase(), d = '0123456789abcdefghijklmnopqrstuv'; return `slices_v3/${d[parseInt(h[1]!, 16) + (parseInt(h[0]!, 16) % 2 ? 16 : 0)]}/${h}` }
const sha1 = async (b: Uint8Array) => (b.length > 64 * 1024 ? Buffer.from(await crypto.subtle.digest('SHA-1', b as Uint8Array<ArrayBuffer>)) : createHash('sha1').update(b).digest()).toString('hex')

/** The parts of a game that belong here: the game itself, the person's language, and add-ons they own. */
export function wanted(m: Manifest, owned: Set<number>, language = 'en-US'): { files: UbiFile[]; chunks: Set<number>; language: string } {
  const all = [...new Set([...m.languages.map((l) => l.code), ...m.chunks.map((c) => c.language)].filter((x): x is string => !!x))]
  const lang = all.find((l) => l.toLowerCase() === language.toLowerCase()) ?? all.find((l) => l.slice(0, 2).toLowerCase() === language.slice(0, 2)) ?? all[0] ?? language
  const files = new Map<string, UbiFile>(), ids = new Set<number>()
  for (const c of m.chunks) {
    const for_ = [...c.uplays, ...(c.uplay ? [c.uplay] : [])]
    if (c.language && c.language.toLowerCase() !== lang.toLowerCase()) continue
    if (for_.length ? !for_.some((u) => owned.has(u)) : c.type === 1) continue
    ids.add(c.id)
    for (const f of c.files) files.set(f.name.toLowerCase().replace(/\//g, '\\'), f)
  }
  return { files: [...files.values()], chunks: ids, language: lang }
}

/** What Ubisoft says about a game, in YAML that isn't always tidy. */
export function describe(config: string | undefined): { title?: string; cover?: string; hero?: string; playable: boolean; addon: boolean; platform?: string } | null {
  if (!config) return null
  let y: any
  try { y = loadYaml(config.replace(/\t/g, '  '), { json: true } as object) } catch { y = null }
  const r = y?.root
  if (!r) return null
  const words = y.localizations?.default ?? {}, say = (v: unknown) => (typeof v === 'string' && v ? String(words[v] ?? v) : undefined)
  const title = say(r.name), art = (v: unknown) => { const f = say(v); return f && /\.(jpe?g|png|webp)$/i.test(f) ? (/^https?:/.test(f) ? f : ART + f) : undefined }
  return { title: title && !/^(l\d+|name|gamename|ubisoft game)$/i.test(title) ? cleanTitle(title) : undefined, cover: art(r.thumb_image), hero: art(r.background_image), playable: !!r.start_game, addon: !!(r.is_ulc || r.is_dlc), platform: r.third_party_platform && (typeof r.third_party_platform === 'string' ? r.third_party_platform : r.third_party_platform.name) }
}

/** Fills in the few names that Ubisoft uses for the game's folder. Nothing, when there is one the launcher doesn't know. */
const fill = (s: string, dir: string) => { const t = s.replace(/\{+\s*(?:install_?dir|game_?dir|installpath)\s*\}+|%(?:install_?dir|game_?dir)%|\[(?:install_?dir|game_?dir)\]/gi, () => dir); return /\{\{|\}\}/.test(t) ? null : t }

/** Tells Windows, and with it Ubisoft Connect, where the game is. */
export function registryFile(id: string, title: string, dir: string, exeDir: string | undefined, m: Pick<Manifest, 'registry'>, language: string): string {
  const q = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`, slash = `${dir.replace(/\\/g, '/').replace(/\/+$/, '')}/`, out = new Map<string, Map<string, string>>()
  const set = (key: string, name: string, value: string) => { const k = out.get(key) ?? new Map<string, string>(); k.set(name, value); out.set(key, k) }
  const soft = (rest: string) => [`HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\${rest}`]
  for (const k of soft(`Ubisoft\\Launcher\\Installs\\${id}`)) { set(k, 'InstallDir', q(slash)); set(k, 'Language', q(language)) }
  for (const k of soft(`Microsoft\\Windows\\CurrentVersion\\Uninstall\\Uplay Install ${id}`)) { set(k, 'DisplayName', q(title)); set(k, 'Publisher', q('Ubisoft')); set(k, 'InstallLocation', q(slash)); set(k, 'UninstallString', q(`${exeDir ? `${exeDir}\\` : ''}UbisoftConnect.exe uplay://uninstall/${id}`)) }
  for (const r of m.registry) {
    const at = r.key.lastIndexOf('\\'), key = r.key.slice(0, at), name = r.key.slice(at + 1), mine = <T extends { language?: string }>(l: T[]) => l.find((x) => x.language?.toLowerCase() === language.toLowerCase()) ?? l.find((x) => !x.language)
    if (at < 0 || !/^HKEY_LOCAL_MACHINE\\SOFTWARE\\/i.test(key) || /["\r\n\]]/.test(r.key) || /\\(microsoft|classes|policies)(\\|$)/i.test(key)) continue
    const text = mine(r.texts), number = mine(r.numbers), value = r.type === 1 ? number && `dword:${(number.value >>> 0).toString(16).padStart(8, '0')}` : text && fill(text.value, dir) !== null ? q(fill(text.value, dir)!) : undefined
    if (!value) continue
    set(key, name, value)
    if (!/\\WOW6432Node\\/i.test(key)) set(key.replace(/^(HKEY_LOCAL_MACHINE\\SOFTWARE)\\/i, '$1\\WOW6432Node\\'), name, value)
  }
  return ['Windows Registry Editor Version 5.00', '', ...[...out].flatMap(([k, v]) => [`[${k}]`, ...[...v].map(([n, x]) => `${n ? q(n) : '@'}=${x}`), '']), ''].join('\r\n')
}

interface Session { ticket: string; sessionId: string; remember?: string; until: number; who: Who }
interface Game { id: number; owned?: boolean; type?: number; state?: number; config?: string; uplay?: number; manifest?: string; partner?: number; suspended?: number }
interface Line { demux: Demux; owner: Channel; games: Game[]; at: number }
const time = (s: unknown) => Date.parse(String(s ?? '').replace(/(\.\d{3})\d+/, '$1').replace(/(T[\d:.]+)$/, '$1Z'))

/** Ubisoft. Games come from Ubisoft's servers in the way Ubisoft Connect gets them; starting them stays its part. */
export class Ubisoft {
  readonly id = 'ubisoft' as const
  readonly name = 'Ubisoft'
  private web: Web
  private line: Promise<Line> | null = null
  private users = 0
  private idle: NodeJS.Timeout | undefined
  private lists = new Map<string, Manifest>()

  /** `client`: where Ubisoft Connect is, for the entry in Windows' list of programs. */
  constructor(private vault: Vault, private fetch: Fetch, private dir: string, private client: () => Promise<string | undefined>) { this.web = new Web(fetch, 'Ubisoft') }

  private get saved() { return this.vault.get<Session>('ubisoft') }
  who(): Who | undefined { return this.saved?.who }

  async signIn(ask: AskSignIn): Promise<Who> {
    const got = JSON.parse(await ask({
      store: 'Ubisoft', partition: UBI_PARTITION, url: PAGE,
      async found(url, _page, read) {
        if (!/^https:\/\/connect\.ubisoft\.com\/(ready|change_domain)/.test(url)) return undefined
        const o = await read(['PRODloginData', 'PRODrememberMe', 'PRODlastProfile'])
        const all = Object.assign({}, ...['PRODlastProfile', 'PRODrememberMe', 'PRODloginData'].map((k) => { try { return JSON.parse(o[k] ?? 'null') ?? {} } catch { return {} } }))
        return all.ticket && all.sessionId ? JSON.stringify(all) : undefined
      },
    }))
    const who: Who = { id: String(got.userId ?? got.profileId), name: got.nameOnPlatform ?? 'Ubisoft', avatar: got.userId ? `https://ubisoft-avatars.akamaized.net/${got.userId}/default_146_146.png` : undefined }
    await this.vault.set('ubisoft', { ticket: got.ticket, sessionId: got.sessionId, remember: got.rememberMeTicket, until: 0, who } satisfies Session)
    // Only this makes sure that the sign-in lasts.
    try { await this.session(true) } catch (e) { await this.vault.set('ubisoft', null); throw e }
    this.hangUp()
    return who
  }
  async signOut() { this.hangUp(); this.own = null; this.lists.clear(); await this.vault.set('ubisoft', null) }

  private renewing: Promise<Session> | null = null
  private session(fresh = false): Promise<Session> {
    const s = this.saved
    if (!s) return Promise.reject(new SignInOver('Ubisoft'))
    if (!fresh && s.until > Date.now() + 10 * 60_000) return Promise.resolve(s)
    return (this.renewing ??= (async () => {
      const call = (method: string, auth: string, body?: string, id?: string) => this.web.json(SESSIONS, { method, body, headers: { Authorization: auth, 'Content-Type': 'application/json', 'Ubi-AppId': APP, 'Ubi-RequestedPlatformType': 'uplay', ...(id ? { 'Ubi-SessionId': id } : {}) } })
      const refused = (e: unknown) => { if (e instanceof HttpError && [400, 401, 403, 404, 409].includes(e.status)) return null; throw e }
      const r = (await call('PUT', `Ubi_v1 t=${s.ticket}`, undefined, s.sessionId).catch(refused)) ?? (s.remember ? await call('POST', `rm_v1 t=${s.remember}`, JSON.stringify({ rememberMe: true })).catch(refused) : null)
      if (!r?.ticket) throw new SignInOver('Ubisoft')
      const span = time(r.expiration) - time(r.serverTime)
      const n: Session = { ...s, ticket: r.ticket, sessionId: r.sessionId ?? s.sessionId, remember: r.rememberMeTicket ?? s.remember, until: Date.now() + (Number.isFinite(span) && span > 0 ? span : 3 * 3600_000), who: { ...s.who, name: r.nameOnPlatform ?? s.who.name } }
      if (this.saved) await this.vault.set('ubisoft', n)
      return n
    })().finally(() => { this.renewing = null }))
  }

  // ------------------------------------------------------------ friends and achievements

  private ask(url: string, s: Pick<Session, 'ticket' | 'sessionId'>, app = APP, body?: object) {
    return this.web.json<any>(url, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { Authorization: `Ubi_v1 t=${s.ticket}`, 'Ubi-AppId': app, 'Ubi-SessionId': s.sessionId, 'Ubi-LocaleCode': 'en-US', 'Content-Type': 'application/json', Accept: 'application/json' } })
      .catch((e) => { if (e instanceof HttpError && e.status === 401) throw new SignInOver('Ubisoft'); throw e })
  }
  /** Names of the apps that friends are in. */
  private apps = new Map<string, string>()

  async friends(): Promise<Friend[]> {
    const s = await this.session(), older = (e: unknown) => { if (e instanceof HttpError && [400, 404, 410].includes(e.status)) return this.ask(`${SERVICES}/v2/profiles/me/friends`, s); throw e }
    const rows: any[] = (await this.ask(`${SERVICES}/v3/profiles/me/friends?locale=en-US`, s).catch(older))?.friends ?? []
    const people = new Map<string, string>()
    // Open invitations are in the same list.
    for (const f of rows) { const id = f?.pid ?? f?.profileId ?? f?.friendId ?? f?.userId ?? f?.id; if (id && (!f.state || /^friends?$/i.test(f.state))) people.set(String(id), String(f.nameOnPlatform ?? f.name ?? '')) }
    const bare = [...people].filter(([, n]) => !n).map(([id]) => id)
    for (const part of chunks(bare, 50)) for (const p of (await this.ask(`${SERVICES}/v3/profiles?profileIds=${part.join(',')}`, s).catch(() => null))?.profiles ?? []) if (p?.profileId && p.nameOnPlatform) people.set(String(p.profileId), String(p.nameOnPlatform))
    const states = new Map<string, any>()
    for (const part of chunks([...people.keys()], 50)) for (const x of (await this.ask(`${SERVICES}/v1/users/onlineStatuses?UserIds=${part.join(',')}`, s).catch(() => null))?.onlineStatuses ?? []) if (x?.userId) states.set(String(x.userId), x)
    const used = [...new Set([...states.values()].flatMap((x) => (x.connections ?? []).map((c: any) => String(c.applicationId ?? ''))))].filter((id) => id && !this.apps.has(id))
    for (const part of chunks(used, 50)) for (const a of (await this.ask(`${SERVICES}/v1/applications?applicationIds=${part.join(',')}`, s).catch(() => null))?.applications ?? []) if (a?.applicationId) this.apps.set(String(a.applicationId), String(a.name ?? ''))
    return [...people].filter(([, n]) => n).map(([id, name]): Friend => {
      const x = states.get(id), on = String(x?.onlineStatus ?? '').toLowerCase()
      const game = (x?.connections ?? []).map((c: any) => gameOf(this.apps.get(String(c.applicationId)) ?? '')).find(Boolean)
      return { id, name, avatar: `https://ubisoft-avatars.akamaized.net/${id}/default_146_146.png`, state: !x ? 'unknown' : on === 'offline' ? 'offline' : game ? 'playing' : on === 'online' ? 'online' : 'away', game: on === 'offline' ? undefined : game }
    })
  }

  /** The achievements belong to Ubisoft Connect, so the questions about them go out under its number. */
  private own: { ticket: string; sessionId: string; until: number; spaces: Promise<Map<string, string>> } | null = null
  private async asConnect() {
    if (this.own && this.own.until > Date.now()) return this.own
    const s = await this.session()
    const r = await this.web.json<any>(SESSIONS, { method: 'PUT', body: JSON.stringify({ rememberMe: false }), headers: { Authorization: `Ubi_v1 t=${s.ticket}`, 'Content-Type': 'application/json', 'Ubi-AppId': CONNECT, 'Ubi-RequestedPlatformType': 'uplay', 'Ubi-SessionId': s.sessionId } })
      .catch((e) => { if (e instanceof HttpError && [401, 403].includes(e.status)) throw new SignInOver('Ubisoft'); throw e })
    if (!r?.ticket) throw new HttpError(200, 'Ubisoft didn’t hand over your achievements.')
    const now = { ticket: String(r.ticket), sessionId: String(r.sessionId ?? s.sessionId) }
    // Achievements are filed under the "space" of a game, not under its number in the shop.
    const spaces = this.ask('https://api-ubiservices.ubi.com/v1/profiles/me/global/ubiconnect/entitlement/api/entitlements', now, CONNECT).then((x) => { const m = new Map<string, string>(); for (const e of x?.entitlements ?? []) if (e?.spaceId && e.productId && /^game$/i.test(e.type ?? '') && !m.has(String(e.productId))) m.set(String(e.productId), String(e.spaceId)); return m })
    const own = { ...now, until: Date.now() + 45 * 60_000, spaces }
    spaces.catch(() => { if (this.own === own) this.own = null })
    return (this.own = own)
  }

  async trophies(id: string): Promise<Trophy[]> {
    const s = await this.asConnect(), space = (await s.spaces).get(id)
    if (!space) return []
    const r = await this.ask(`${SERVICES}/v1/profiles/me/uplay/graphql`, s, CONNECT, { operationName: 'GetAchievements', query: TROPHIES, variables: { spaceId: space, productId: Number(id) } })
    if (!r?.data?.game) { if ((r?.errors ?? []).every((e: any) => e?.extensions?.code === 'NOT_FOUND')) return []; throw new HttpError(200, 'Ubisoft didn’t hand over your achievements.', r) }
    return (r.data.game.viewer?.meta?.achievements?.nodes ?? []).filter((n: any) => n?.achievementId && n.title).map((n: any): Trophy => {
      const m = n.viewer?.meta, at = m?.completionDate ? Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(m.completionDate) ? m.completionDate : `${m.completionDate}Z`) : NaN
      return { id: String(n.achievementId), name: String(n.title), about: n.description || undefined, icon: n.icon || undefined, done: !!m?.isCompleted, at: m?.isCompleted && Number.isFinite(at) ? at : undefined }
    })
  }

  // ------------------------------------------------------------ the line to Ubisoft

  private async dial(): Promise<Line> {
    for (let again = false; ; again = true) {
      const s = await this.session(again), demux = await Demux.connect()
      try {
        await demux.signIn(s.ticket, CLIENT)
        const owner = await demux.channel('ownership_service', OWNER_UP, OWNER_DOWN)
        const r = await owner.ask({ start: { associations: true, version: 7, staging: false }, ticket: s.ticket, session: s.sessionId })
        if (!r.start?.success) throw new DemuxError('Ubisoft didn’t say which games you own.')
        return { demux, owner, games: r.start.owned?.games ?? [], at: Date.now() }
      } catch (e) {
        demux.close()
        if (e instanceof DemuxError && e.over) { if (!again) continue; throw new SignInOver('Ubisoft') }
        throw e
      }
    }
  }
  private hangUp() { clearTimeout(this.idle); const l = this.line; this.line = null; void l?.then((x) => x.demux.close(), () => {}) }

  /** One connection for everything that happens at the same time. It is closed a minute later. */
  private async with<T>(fn: (l: Line) => Promise<T>, fresh = false): Promise<T> {
    if (this.line) { const l = await this.line.catch(() => null); if (!l?.demux.open || !l.owner.open || (fresh && !this.users)) this.hangUp() }
    const mine = (this.line ??= this.dial())
    mine.catch(() => { if (this.line === mine) this.line = null })
    this.users++
    clearTimeout(this.idle)
    try { return await fn(await mine) } finally { if (--this.users === 0) { this.idle = setTimeout(() => this.hangUp(), 60_000); this.idle.unref?.() } }
  }

  async owned(): Promise<Owned[]> {
    return this.with(async ({ games }) => {
      const out: Owned[] = []
      for (const g of games) {
        // Partner 1 is Epic, 3 is Microsoft: those copies are downloaded and started over there.
        if ((g.type ?? 0) !== 0 || g.owned === false || (g.state ?? 3) < 2 || g.partner === 1 || g.partner === 3 || g.suspended === 2) continue
        const d = describe(g.config)
        if (!d?.title || !d.playable || d.addon || d.platform) continue
        out.push({ id: String(g.id), title: d.title, ids: [String(g.id), ...(g.uplay ? [String(g.uplay)] : [])], cover: d.cover, hero: d.hero, version: g.manifest || undefined, needs: g.manifest ? undefined : 'Ubisoft Connect' })
      }
      return out
    }, true)
  }

  private known(l: Line, id: string): Game & { manifest: string } {
    const g = l.games.find((x) => String(x.id) === id)
    if (!g) throw new Error('This game is no longer in your Ubisoft account.')
    if (!g.manifest) throw new Error('Ubisoft has no download for this game right now.')
    return g as Game & { manifest: string }
  }

  /** Gives out addresses for files. They only hold for a while and are asked for in batches. */
  private signer(id: string) {
    let channel: Channel | null = null, opening: Promise<Channel> | null = null, until = 0
    const open = () => (opening ??= this.with(async (l) => {
      const t = (await l.owner.ask({ token: { product: Number(id) } })).token
      if (!t?.success || !t.token) throw new Fatal('Ubisoft says that this account doesn’t own the game.')
      const c = await l.demux.channel('download_service', LOAD_UP, LOAD_DOWN), r = await c.ask({ start: { token: t.token } })
      if (r.start && r.start.ok === false) throw new Fatal('Ubisoft didn’t allow the download.')
      until = t.until ? t.until * 1000 : Date.now() + 10 * 60_000
      return (channel = c)
    }).finally(() => { opening = null }))
    return async (paths: string[]): Promise<{ urls: string[][]; ttl: number }> => {
      const c = channel?.open && Date.now() < until - 30_000 ? channel : await open()
      const r = (await c.ask({ urls: { wanted: [{ product: Number(id), paths }] } })).urls, a = r?.answers?.[0]
      if (a?.result) throw new Fatal('Ubisoft says that this account doesn’t own the game.')
      const urls: string[][] = (a?.files ?? []).map((f: any) => f.urls)
      if (urls.length !== paths.length || urls.some((u) => !u.length)) throw new Error('Ubisoft didn’t say where the files are.')
      return { urls, ttl: (r.ttl || 300) * 1000 }
    }
  }

  private async manifest(id: string, sha: string, sign = this.signer(id), signal?: AbortSignal): Promise<{ m: Manifest; raw: Buffer }> {
    const file = path.join(this.dir, `${id}-${sha}.manifest`)
    const raw = await fs.readFile(file).catch(async () => { const { urls } = await sign([`manifests/${sha}.manifest`]), b = await grab(this.fetch, urls[0]![0]!, { signal, store: 'Ubisoft' }); await writeAtomic(file, b); return b })
    let m = this.lists.get(sha)
    if (!m) try { m = await readManifest(raw); this.lists.set(sha, m) } catch (e) { await fs.rm(file, { force: true }); throw e }
    // Lists of versions that are no longer needed.
    for (const f of await fs.readdir(this.dir).catch(() => [])) if (f.startsWith(`${id}-`) && f.endsWith('.manifest') && !f.includes(sha)) await fs.rm(path.join(this.dir, f), { force: true }).catch(() => {})
    return { m, raw }
  }
  private mine = (l: Line) => new Set(l.games.filter((g) => g.owned !== false && (g.state ?? 3) >= 2).flatMap((g) => [g.id, ...(g.uplay ? [g.uplay] : [])]))

  async plan(id: string): Promise<Plan> {
    return this.with(async (l) => {
      const { manifest } = this.known(l, id), { m } = await this.manifest(id, manifest)
      if (m.packed && m.method === 2) throw new Error('This game is packed in a way that only Ubisoft Connect can open.')
      const seen = new Set<string>()
      let download = 0, disk = 0
      for (const f of wanted(m, this.mine(l)).files) { disk += f.size; for (const [i, s] of f.slices.entries()) { const h = f.hashes[i]?.toString('hex') ?? ''; if (!seen.has(h)) { seen.add(h); download += s.packed || s.size } } }
      return { download, disk, version: manifest }
    })
  }

  private async unpack(m: Manifest, raw: Buffer, s: Slice, hash: string): Promise<Buffer> {
    const same = async (b: Buffer) => b.length === s.size && (await sha1(b)) === hash
    if (raw.length === s.size && (await same(raw))) return raw
    const limit = { maxOutputLength: Math.max(s.size, 1024) }
    for (const fn of m.method === 3 ? [promisify(zstdDecompress)] : [promisify(inflate), promisify(inflateRaw), promisify(zstdDecompress)]) {
      const b = await (fn as any)(raw, limit).catch(() => null) as Buffer | null
      if (b && (await same(b))) return b
    }
    throw new Error('A part of the game arrived damaged.')
  }

  async work(w: Work): Promise<Own> {
    w.tell({ note: 'Asking Ubisoft for the files' })
    return this.with(async (l) => {
      const { manifest: sha, uplay } = this.known(l, w.id), sign = this.signer(w.id), { m, raw } = await this.manifest(w.id, sha, sign, w.signal)
      if (m.packed && m.method === 2) throw new Error('This game is packed in a way that only Ubisoft Connect can open.')
      if (w.signal.aborted) throw new Error('stopped')
      const pick = wanted(m, this.mine(l)), dir = w.dir ?? path.join(w.base, folderName(w.title))
      if (!w.dir) w.tell({ folder: dir })
      await fs.mkdir(dir, { recursive: true })
      const before = await readManifest(await fs.readFile(path.join(dir, 'uplay_install.manifest')).catch(() => Buffer.alloc(0))).catch(() => null)
      await this.fill(w, m, sha, pick.files, before, dir, sign)
      const now = new Set(pick.files.map((f) => f.name.toLowerCase().replace(/\//g, '\\')))
      if (w.kind === 'update' && before) for (const f of before.chunks.flatMap((c) => c.files)) if (!f.dir && !now.has(f.name.toLowerCase().replace(/\//g, '\\'))) await fs.rm(safeJoin(dir, f.name), { force: true }).catch(() => {})
      w.tell({ note: 'Finishing', share: 1 })
      await writeAtomic(path.join(dir, 'uplay_install.manifest'), raw)
      await writeAtomic(path.join(dir, 'uplay_install.state'), encode(STATE, {
        manifest: sha, version: 2, language: pick.language, licenses: m.licenses.map((x) => ({ id: x.id, version: x.version })), name: w.title, shortcut: w.title, languages: [pick.language], installed: [pick.language], gameVersion: m.version, uplay: uplay ?? Number(w.id), date: Math.floor(Date.now() / 1000),
        chunks: m.chunks.map((c) => ({ id: c.id, required: c.type === 0, here: pick.chunks.has(c.id), language: c.language, uplay: c.uplay, tags: c.tags, uplays: c.uplays })),
      }))
      const wine = process.platform !== 'win32', at = wine ? toWine(dir) : dir, reg = path.join(this.dir, `${w.id}.reg`), client = await this.client().catch(() => undefined)
      await writeAtomic(reg, Buffer.from(`\uFEFF${registryFile(w.id, w.title, at, client, m, pick.language)}`, 'utf16le'))
      const setup: SetupStep[] = [{ name: w.title, exe: 'reg.exe', args: ['import', wine ? toWine(reg) : reg], own: at }]
      for (const r of m.runs) {
        let exe: string
        try { exe = safeJoin(dir, fill(r.exe, '.')?.replace(/^\.[\\/]+/, '') ?? '..') } catch { continue }
        if (await isFile(exe)) setup.push({ name: r.about || path.basename(exe), exe, args: splitArgs(fill(r.args, at) ?? '') })
      }
      return { store: 'ubisoft', id: w.id, dir, target: 'windows', version: sha, setup, launch: { kind: 'url', url: `uplay://launch/${w.id}/0` }, size: pick.files.reduce((n, f) => n + f.size, 0) }
    }, true)
  }

  /** Gets every file that isn't there yet. Parts that the old version has are taken from it. */
  private async fill(w: Work, m: Manifest, sha: string, files: UbiFile[], before: Manifest | null, dir: string, sign: ReturnType<Ubisoft['signer']>) {
    const journal = await Journal.open(path.join(this.dir, `${w.id}.log`), `${sha}/${dir}/${w.kind === 'repair' ? 'repair' : ''}`), io = new Files(), key = (n: string) => n.toLowerCase().replace(/\//g, '\\')
    interface Open { file: UbiFile; path: string; left: number }
    interface Bit { hash: string; slice: Slice; size: number; to: { o: Open; at: number }[]; from?: { path: string; at: number } }
    const old = new Map((before?.chunks ?? []).flatMap((c) => c.files).map((f) => [key(f.name), f])), bits = new Map<string, Bit>(), local = new Map<string, { path: string; at: number }>(), opens: Open[] = []
    const places = (f: UbiFile) => { let at = 0; return f.slices.map((s, i) => { const here = s.at ?? at; at = here + s.size; return { hash: f.hashes[i]!.toString('hex'), slice: s, at: here } }) }
    const all = files.reduce((n, f) => n + f.size, 0)
    let read = 0
    /** Reads a file that is there and tells which parts of it are right. */
    const check = async (file: string, f: UbiFile): Promise<Set<number>> => {
      const good = new Set<number>(), h = await fs.open(file, 'r')
      try {
        for (const [i, p] of places(f).entries()) {
          if (w.signal.aborted) throw new Error('stopped')
          const b = Buffer.allocUnsafe(p.slice.size), n = (await h.read(b, 0, b.length, p.at)).bytesRead
          if (n === b.length && (await sha1(b)) === p.hash) good.add(i)
          w.tell({ note: 'Checking the files', share: Math.min(1, (read += b.length) / Math.max(1, all)) })
        }
      } finally { await h.close() }
      return good
    }
    try {
      for (const f of files) {
        const file = safeJoin(dir, f.name)
        if (f.dir) { await fs.mkdir(file, { recursive: true }); continue }
        const k = key(f.name), size = (await fs.stat(file).catch(() => null))?.size, was = old.get(k), same = was && was.size === f.size && was.hashes.length === f.hashes.length && was.hashes.every((h, i) => h.equals(f.hashes[i]!))
        if (journal.has(`f:${k}`)) { if (size === f.size) continue; journal.forget(`f:${k}`) }
        if (!f.slices.length || !f.size) { await fs.rm(file, { force: true }); await io.write(file, Buffer.alloc(0), 0, 0); await io.close(file); journal.add(`f:${k}`); continue }
        if (f.slices.length !== f.hashes.length) throw new Fatal('Ubisoft’s list of files can’t be read.')
        if (size !== undefined) {
          if (w.kind !== 'repair' && same && size === f.size) continue
          if (w.kind === 'repair' || !was) {
            const good = await check(file, f)
            if (good.size === f.slices.length && size === f.size) { journal.add(`f:${k}`); continue }
            for (const [i, p] of places(f).entries()) if (good.has(i)) local.set(p.hash, { path: file, at: p.at })
          } else if (size === was.size) for (const p of places(was)) if (!local.has(p.hash)) local.set(p.hash, { path: file, at: p.at })
        }
        const o: Open = { file: f, path: file, left: 0 }, begun = (await fs.stat(`${file}.rgl-part`).catch(() => null))?.size === f.size
        opens.push(o)
        for (const p of places(f)) {
          const mark = `${p.hash}@${k}:${p.at}`
          if (journal.has(mark)) { if (begun) continue; journal.forget(mark) }
          o.left++
          const b = bits.get(p.hash) ?? { hash: p.hash, slice: p.slice, size: p.slice.packed || p.slice.size, to: [] }
          b.to.push({ o, at: p.at })
          bits.set(p.hash, b)
        }
      }
      for (const b of bits.values()) b.from = local.get(b.hash)
      const todo = [...bits.values()], net = todo.filter((b) => !b.from).reduce((n, b) => n + b.size, 0), done = async (o: Open) => {
        await io.close(`${o.path}.rgl-part`)
        waiting.push(o)
      }
      // A file is only replaced at the end: others may still take parts from its old version.
      const waiting: Open[] = []
      w.tell({ note: undefined })
      const gauge = new Gauge(net, 0, w.tell), links = this.links(sign)
      for (const o of opens) if (!o.left) await done(o)
      // Addresses are asked for in the order in which they are needed.
      const queue = todo.filter((b) => !b.from).map((b) => slicePath(b.hash))
      links.queue(queue)
      await crew(todo, {
        at: 8, signal: w.signal, gauge,
        one: async (b, got, signal) => {
          let data: Buffer | null = null
          if (b.from) {
            const h = await fs.open(b.from.path, 'r').catch(() => null), x = Buffer.allocUnsafe(b.slice.size)
            if (h) { const n = (await h.read(x, 0, x.length, b.from.at).catch(() => ({ bytesRead: 0 }))).bytesRead; await h.close(); if (n === x.length && (await sha1(x)) === b.hash) data = x }
          }
          if (!data) {
            const p = slicePath(b.hash), url = await links.get(p)
            try { data = await this.unpack(m, await grab(this.fetch, url, { signal, got: b.from ? undefined : got, store: 'Ubisoft' }), b.slice, b.hash) } catch (e) { links.drop(p); throw e }
          }
          for (const t of b.to) {
            const mark = `${b.hash}@${key(t.o.file.name)}:${t.at}`
            if (journal.has(mark)) continue
            await io.write(`${t.o.path}.rgl-part`, data, t.at, t.o.file.size)
            journal.add(mark)
            if (--t.o.left === 0) await done(t.o)
          }
        },
      })
      for (const o of waiting) { await fs.rm(o.path, { force: true }); await fs.rename(`${o.path}.rgl-part`, o.path); journal.add(`f:${key(o.file.name)}`) }
      await io.close()
      await journal.drop()
    } finally { await io.close(); await journal.flush() }
  }

  /** Addresses in stock: some are fetched ahead, and those that grew old are replaced. */
  private links(sign: ReturnType<Ubisoft['signer']>) {
    const have = new Map<string, { urls: string[]; until: number; next: number }>(), coming = new Map<string, Promise<void>>()
    let order: string[] = [], place = new Map<string, number>()
    return {
      queue(p: string[]) { order = p; place = new Map(p.map((x, i) => [x, i])) },
      drop(p: string) { const x = have.get(p); if (x && ++x.next >= x.urls.length) have.delete(p) },
      get: async (p: string): Promise<string> => {
        for (let i = 0; i < 3; i++) {
          const x = have.get(p)
          if (x && x.until > Date.now() + 15_000) return x.urls[x.next]!
          let c = coming.get(p)
          if (!c) {
            const at = place.get(p) ?? -1, batch = at < 0 ? [p] : order.slice(at, at + 150).filter((q) => q === p || (!coming.has(q) && !((have.get(q)?.until ?? 0) > Date.now() + 15_000)))
            c = sign(batch).then(({ urls, ttl }) => { batch.forEach((q, k) => have.set(q, { urls: urls[k]!, until: Date.now() + ttl, next: 0 })) }).finally(() => { for (const q of batch) coming.delete(q) })
            c.catch(() => {})
            for (const q of batch) coming.set(q, c)
          }
          await c
        }
        throw new Error('Ubisoft didn’t say where the files are.')
      },
    }
  }

  async remove(id: string) { for (const f of await fs.readdir(this.dir).catch(() => [])) if (f === `${id}.log` || f === `${id}.reg` || (f.startsWith(`${id}-`) && f.endsWith('.manifest'))) await fs.rm(path.join(this.dir, f), { force: true }) }
}
