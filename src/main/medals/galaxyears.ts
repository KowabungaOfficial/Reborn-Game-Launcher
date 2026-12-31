import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { gunzipSync, inflateRawSync } from 'node:zlib'
import type { Game } from '../../shared/types'
import type { Env } from '../env'
import { exists, isFile, readJson, writeAtomic, list } from '../fsx'
import { hourKey } from '../online/hours'
import { toWine } from '../parts'
import type { RegTree } from '../reg'
import type { Fetch } from '../saves/manifest'
import { folders } from './ears'
import { GalaxyLine, type GalaxyData, type GalaxyMedal, type GalaxyStat } from './galaxy'
import type { Medal } from './read'

/** GOG games while GOG Galaxy isn't there: with the person's GOG account they count at GOG, and without one the launcher keeps them. */
export interface GalaxyEarsHost {
  dir: string
  env: Env
  fetch: Fetch
  /** The folder with rgl-galaxy.exe. */
  files: string
  on(): boolean
  player(): string
  minutes(g: Game): number
  /** Signs in to one game with the person's account. "no": GOG says that it isn't theirs. Null: no account, or no connection. */
  token(client: string, secret: string): Promise<{ access: string; refresh: string; user: string } | 'no' | null>
  /** Names for a game without an account at GOG, from where the launcher has its list. */
  names(g: Game): Promise<(Medal & { at?: number })[]>
  /** Kept by the launcher. */
  mine(g: Game, key: string, at: number): Promise<void>
  /** Kept at GOG, with everything that the game has. */
  theirs(g: Game, all: GalaxyMedal[], key: string): void
}
interface Kept { user?: string; mode: string; medals: GalaxyMedal[]; stats: GalaxyStat[]; /** Not at GOG yet: medals by their number (0: taken back), and stats. */ owed: { medals: Record<string, number>; stats: Record<string, number> } }
export interface GalaxyOpen { env: Record<string, string>; starter?: string; /** "quit": the game didn't get along with it. */ stop(minutes: number): Promise<'quit' | undefined> }
interface Row { off?: 'person' | 'quit'; /** It ran well once. */ fine?: boolean }

const SERVICE = 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\GalaxyCommunication'
const OTHERS = new Set<string>(['steam', 'epic', 'ea', 'origin', 'ubisoft', 'battlenet', 'xbox', 'rockstar', 'riot', 'gamejolt', 'emulator'])
const PEERS = 'https://cfg.gog.com/desktop-galaxy-peer/7/master/files-windows.json', PLAY = 'https://gameplay.gog.com/clients'
/** For somebody without an account. The same everywhere, since some games name their save folder after it. */
const NOBODY = '46990000000000001'
const inPrefix = 'Program Files/Reborn Game Launcher Service/rgl-galaxy.exe'
/** Numbers that stay the same for a name. */
const numberOf = (key: string) => String(50_000_000_000_000_000n + (createHash('sha256').update(key).digest().readBigUInt64BE() % 9_000_000_000_000_000n))

/** The one file in a small archive. */
export function unzipOne(b: Buffer): Buffer {
  if (b.length > 30 && b.readUInt32LE(0) === 0x04034b50) {
    let end = b.length - 22
    while (end >= 0 && b.readUInt32LE(end) !== 0x06054b50) end--
    const dir = end < 0 ? -1 : b.readUInt32LE(end + 16)
    if (dir >= 0 && b.readUInt32LE(dir) === 0x02014b50) {
      const how = b.readUInt16LE(dir + 10), size = b.readUInt32LE(dir + 20), at = b.readUInt32LE(dir + 42), from = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28), data = b.subarray(from, from + size)
      return how === 8 ? inflateRawSync(data) : Buffer.from(data)
    }
  }
  return b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b
}

export class GalaxyEars {
  private found = new Map<string, boolean>()
  private getting: Promise<void> | null = null
  private rows: Record<string, Row> = {}
  constructor(private h: GalaxyEarsHost) {}
  private get linux() { return this.h.env.platform === 'linux' }
  async init() { this.rows = (await readJson(path.join(this.h.dir, 'ears.json'))) ?? {} }
  private save() { return writeAtomic(path.join(this.h.dir, 'ears.json'), JSON.stringify(this.rows)) }
  async set(g: Game, on: boolean) { const r = (this.rows[hourKey(g)] ??= {}); if (on) delete r.off; else r.off = 'person'; await this.save() }
  private file(client: string) { return path.join(this.h.dir, `${client.replace(/\D/g, '') || 'none'}.json`) }

  /** Does it bring GOG's library along? */
  async asks(g: Game): Promise<boolean> {
    const had = this.found.get(g.id)
    if (had !== undefined) return had
    let r = false
    if (!g.emu && !g.missing && !OTHERS.has(g.source) && g.installDir && g.launch?.kind === 'exe' && /\.exe$/i.test(g.launch.exe) && !/galaxyclient/i.test(g.launch.exe)) for (const d of await folders(g.installDir)) if ((await list(d)).some((x) => x.isFile() && /^galaxy(64)?\.dll$/i.test(x.name))) { r = true; break }
    this.found.set(g.id, r)
    return r
  }
  /** setup: some games only look for Galaxy when Windows knows its service, and that takes the person's permission once. */
  async state(g: Game): Promise<'on' | 'off' | 'setup' | undefined> {
    if (!this.h.on() || !(await this.asks(g))) return undefined
    if (this.rows[hourKey(g)]?.off) return 'off'
    return this.linux || (await this.known()) ? 'on' : 'setup'
  }
  private async known() { return !!Object.keys(await this.h.env.reg(SERVICE).catch(() => ({}))).length }
  /** Is it the launcher's own? GOG Galaxy's has the same name. */
  async service(remove = false) {
    const mine = async () => !this.linux && /rgl-galaxy/i.test(String(Object.values(await this.h.env.reg(SERVICE).catch(() => ({}) as RegTree))[0]?.values.imagepath ?? ''))
    if (remove && (await mine())) await this.setUp(false)
    return mine()
  }
  /** Windows: puts the small service in place, or takes it away. Windows asks first. */
  async setUp(put = true): Promise<boolean> {
    if (this.linux) return true
    await this.h.env.powershell(`Start-Process -FilePath '${path.join(this.h.files, 'rgl-galaxy.exe').replace(/'/g, "''")}' -ArgumentList '${put ? 'install' : 'remove'}' -Verb RunAs -Wait`).catch(() => {})
    return (await this.known()) === put
  }

  /** Right before the start. Null: the game runs as always, for example because Galaxy is there itself. */
  async open(g: Game, prefix?: string): Promise<GalaxyOpen | null> {
    if (!this.h.on() || !(await this.asks(g)) || this.rows[hourKey(g)]?.off) return null
    void this.peers().catch(() => {})
    const now = new Map<string, Kept & { access?: string; late?: NodeJS.Timeout }>()
    let alone = false
    const line = new GalaxyLine({
      language: () => 'en-US', minutes: () => this.h.minutes(g),
      peer: async (v) => { await Promise.race([this.peers(), new Promise((_, no) => setTimeout(() => no(new Error('GOG’s library didn’t arrive in time.')), 25_000))]); const at = path.join(this.h.dir, 'peer', `msvc-${v}`), use = (await exists(at)) ? at : path.join(this.h.dir, 'peer', 'msvc-18'); return this.linux ? toWine(use) : use },
      open: async (client, secret) => { const { data, kept, access } = await this.data(g, client, secret); alone = !kept.user; now.set(client, { ...kept, access }); return data },
      unlocked: (client, m) => { const k = now.get(client); if (k) void this.got(g, client, k, m).catch((e) => console.error('galaxy', e instanceof Error ? e.message : e)) },
      cleared: (client, m) => { const k = now.get(client); if (k?.user) { k.owed.medals[m.id] = 0; void this.settle(client, k) } },
      stat: (client, s) => { const k = now.get(client); if (!k?.user) return; const mine = k.stats.find((x) => x.id === s.id); if (mine) mine.value = s.value; k.owed.stats[s.id] = s.value; k.late ??= setTimeout(() => { k.late = undefined; void this.settle(client, k) }, 3000) },
    })
    if (!(await line.start(Number(process.env.RGL_GALAXY_PORT) || undefined))) return null
    let starter: string | undefined
    const env: Record<string, string> = {}
    // In Proton the service can be put into the game's own prefix, without asking anybody.
    if (this.linux && !(prefix && (await isFile(path.join(prefix, 'drive_c', ...inPrefix.split('/')))))) {
      const at = path.join(this.h.dir, 'rgl-galaxy.exe')
      await writeAtomic(at, await fs.readFile(path.join(this.h.files, 'rgl-galaxy.exe')))
      env.RGL_GALAXY = toWine(at)
      starter = 'rgl-start.exe'
    }
    return { env, starter, stop: async (minutes) => {
      await new Promise((r) => setTimeout(r, 300))
      await line.stop()
      for (const [client, k] of now) { clearTimeout(k.late); await this.settle(client, k).catch(() => {}) }
      if (!alone) return undefined
      // Without an account the names are a guess, and nobody knows the game's own numbers. A game that can't cope with that closes.
      const r = (this.rows[hourKey(g)] ??= {}), quit = !r.fine && minutes < (Number(process.env.RGL_ALONE) || 2) / 2
      if (quit) r.off = 'quit'; else r.fine = true
      await this.save()
      return quit ? 'quit' : undefined
    } }
  }

  // ------------------------------------------------------------ what the game gets to see

  private async data(g: Game, client: string, secret: string): Promise<{ data: GalaxyData; kept: Kept; access?: string }> {
    const old = await readJson<Kept>(this.file(client)), t = /^\d{6,24}$/.test(client) ? await this.h.token(client, secret).catch(() => null) : null
    if (t && t !== 'no') {
      const kept: Kept = { user: t.user, mode: 'all_visible', medals: [], stats: [], owed: old?.user === t.user ? old.owed : { medals: {}, stats: {} } }
      try {
        const [m, s] = await Promise.all([this.ask(`${PLAY}/${client}/users/${t.user}/achievements`, t.access), this.ask(`${PLAY}/${client}/users/${t.user}/stats`, t.access).catch(() => null)])
        kept.mode = m?.achievements_mode ?? 'all_visible'
        kept.medals = (m?.items ?? []).map((a: any): GalaxyMedal => ({ id: String(a.achievement_id), key: String(a.achievement_key), name: String(a.name ?? '').trim(), about: String(a.description ?? '').trim(), icon: a.image_url_unlocked ?? '', gray: a.image_url_locked ?? '', visible: a.visible !== false, at: a.date_unlocked ? new Date(a.date_unlocked).getTime() : undefined, rarity: a.rarity ?? undefined }))
        kept.stats = (s?.items ?? []).map((x: any): GalaxyStat => ({ id: String(x.stat_id), key: String(x.stat_key), kind: ['int', 'float', 'avgrate'].includes(x.type) ? x.type : 'int', value: Number(x.value) || 0, only: !!x.increment_only, window: x.window ?? undefined, from: x.default_value ?? undefined, min: x.min_value ?? undefined, max: x.max_value ?? undefined, change: x.max_change ?? undefined }))
      } catch { if (old?.user === t.user) Object.assign(kept, { mode: old.mode, medals: old.medals, stats: old.stats }) }
      // What GOG hasn't heard of yet counts already.
      for (const m of kept.medals) { const at = kept.owed.medals[m.id]; if (at !== undefined) m.at = at || undefined }
      for (const s of kept.stats) s.value = kept.owed.stats[s.id] ?? s.value
      await this.keep(client, kept)
      return { kept, access: t.access, data: { refresh: t.refresh, user: t.user, name: this.h.player(), mode: kept.mode, medals: kept.medals, stats: kept.stats } }
    }
    // No connection: with what was there the last time.
    if (t === null && old?.user && old.medals.length) return { kept: old, data: { user: old.user, name: this.h.player(), mode: old.mode, medals: old.medals, stats: old.stats } }
    const names = await this.h.names(g).catch(() => []), kept: Kept = { mode: 'all_visible', stats: [], owed: { medals: {}, stats: {} }, medals: names.map((m) => ({ id: numberOf(m.id), key: m.id, name: m.name, about: m.about ?? '', icon: m.icon ?? '', gray: m.gray ?? '', visible: !m.hidden, at: m.at })) }
    return { kept, data: { user: NOBODY, name: this.h.player(), mode: kept.mode, medals: kept.medals, stats: [] } }
  }
  /** The list that GOG gave the last time, for a game of the person's account. */
  async theirs(client: string): Promise<GalaxyMedal[]> { const k = await readJson<Kept>(this.file(client)); return k?.user ? k.medals : [] }

  private async got(g: Game, client: string, k: Kept & { access?: string }, m: GalaxyMedal) {
    if (!k.user) return this.h.mine(g, m.key, m.at!)
    const mine = k.medals.find((x) => x.id === m.id)
    if (mine) mine.at = m.at
    k.owed.medals[m.id] = m.at!
    this.h.theirs(g, k.medals, m.key)
    await this.settle(client, k)
  }
  private keep(client: string, k: Kept) { const { user, mode, medals, stats, owed } = k; return writeAtomic(this.file(client), JSON.stringify({ user, mode, medals, stats, owed })) }
  /** Tells GOG what is new. What doesn't get through is told the next time. */
  private settling: Promise<unknown> = Promise.resolve()
  private settle(client: string, k: Kept & { access?: string }): Promise<void> {
    const p = this.settling.then(async () => {
      if (!k.user) return
      await this.keep(client, k)
      if (!k.access) return
      const send = async (url: string, body: unknown) => { const r = await this.h.fetch(`${PLAY}/${client}/users/${k.user}/${url}`, { method: 'POST', headers: { Authorization: `Bearer ${k.access}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) } as any); if (!r.ok && r.status !== 409) throw new Error(`GOG answered with an error (${r.status}).`) }
      for (const [id, at] of Object.entries(k.owed.medals)) { await send(`achievements/${id}`, { date_unlocked: at ? new Date(at).toISOString().replace(/\.\d+Z$/, '+0000') : null }); if (k.owed.medals[id] === at) delete k.owed.medals[id] }
      for (const [id, value] of Object.entries(k.owed.stats)) { await send(`stats/${id}`, { value }); if (k.owed.stats[id] === value) delete k.owed.stats[id] }
      await this.keep(client, k)
    })
    this.settling = p.catch(() => {})
    return p
  }
  private async ask(url: string, access: string): Promise<any> {
    const r = await this.h.fetch(url, { headers: { Authorization: `Bearer ${access}`, 'X-Gog-Lc': 'en-US' }, signal: AbortSignal.timeout(12_000) } as any)
    if (!r.ok) throw new Error(`GOG answered with an error (${r.status}).`)
    return r.json()
  }

  // ------------------------------------------------------------ GOG's library for games

  private peers(): Promise<void> {
    this.getting ??= (async () => {
      const mark = path.join(this.h.dir, 'peer', 'version.json'), have = await readJson<{ version: string; at: number }>(mark)
      if (have && Date.now() - have.at < 30 * 86_400_000) return
      const r = await this.h.fetch(PEERS, { signal: AbortSignal.timeout(20_000) }).catch(() => null), m = r?.ok ? ((await r.json().catch(() => null)) as any) : null
      if (!m?.files?.length) { if (have) return; throw new Error('GOG can’t be reached right now.') }
      if (have?.version !== m.version) for (const f of m.files) {
        const to = path.join(this.h.dir, ...String(f.path).split('/'))
        if (!/^peer\/msvc-\d+\/[\w.]+\.dll$/.test(f.path)) continue
        const z = await this.h.fetch(`${m.baseURI}/${f.resource}`, { signal: AbortSignal.timeout(120_000) }), b = unzipOne(Buffer.from(await z.arrayBuffer()))
        if (!z.ok || createHash('sha256').update(b).digest('hex') !== f.sha256) throw new Error('GOG’s library arrived damaged.')
        await writeAtomic(to, b)
      }
      await writeAtomic(mark, JSON.stringify({ version: m.version, at: Date.now() }))
    })().catch((e) => { this.getting = null; throw e })
    return this.getting
  }
}
