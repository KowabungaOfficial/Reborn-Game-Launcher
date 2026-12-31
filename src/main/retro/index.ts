import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { normTitle } from '../../shared/util'
import type { EmuGame } from '../../shared/types'
import type { SevenZip } from '../archives'
import { readJson, writeAtomic } from '../fsx'
import fs from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import type { Fetch } from '../saves/manifest'
import type { Friend, Trophy, Who } from '../online/types'
import type { Vault } from '../online/vault'
import { each, form, HttpError, Web } from '../online/web'
import { isPackedRom, RA_CONSOLE, type Extra } from './hash'

const SITE = 'https://retroachievements.org', MEDIA = 'https://media.retroachievements.org'
const DAY = 86_400_000

interface Listed { id: number; title: string; total: number; hashes: string[] }
/** Which game of RetroAchievements a ROM is. `by` tells how sure that is. */
export interface RaMatch { id: number; total: number; by: 'file' | 'name'; key: string; at: number }
export interface RaProgress { id: number; unlocked: number; hard: number; total: number; award?: string }

/** Achievements for emulator games, from retroachievements.org. */
export class Retro {
  readonly id = 'retro' as const
  readonly name = 'RetroAchievements'
  private web: Web
  private lists = new Map<number, Promise<Listed[]>>()
  private worker: Worker | null = null
  private asked = new Map<number, (h: string | null) => void>()
  private count = 0
  matches: Record<string, RaMatch | { id: 0; key: string; at: number }> = {}

  constructor(private vault: Vault, fetch: Fetch, private o: { dir: string; worker: string; wasm: string; seven: SevenZip }) { this.web = new Web(fetch, 'RetroAchievements') }

  private get matchFile() { return path.join(this.o.dir, 'matches.json') }
  async init() { this.matches = (await readJson(this.matchFile)) ?? {} }

  private get saved() { return this.vault.get<{ who: Who; key: string }>('retro') }
  who() { return this.saved?.who }

  private call<T = any>(name: string, args: Record<string, string | number>, key = this.saved?.key): Promise<T> {
    if (!key) throw new Error('Connect RetroAchievements first.')
    return this.web.json<T>(`${SITE}/API/API_${name}.php?${form({ y: key, ...Object.fromEntries(Object.entries(args).map(([k, v]) => [k, String(v)])) })}`)
  }

  /** The user name and the "web API key" from the person's settings page there. */
  async signIn(user: string, key: string): Promise<Who> {
    if (!user.trim() || !key.trim()) throw new Error('Fill in your user name and your web API key.')
    const p = await this.call('GetUserProfile', { u: user.trim() }, key.trim()).catch((e) => { throw e instanceof HttpError && [401, 403, 404, 422].includes(e.status) ? new Error(e.status === 401 || e.status === 403 ? 'RetroAchievements doesn’t accept this web API key.' : 'RetroAchievements doesn’t know this user name.') : e })
    if (!p?.User) throw new Error('RetroAchievements doesn’t know this user name.')
    const who = { id: p.ULID ?? p.User, name: p.User, avatar: p.UserPic ? MEDIA + p.UserPic : undefined }
    await this.vault.set('retro', { who, key: key.trim() })
    return who
  }
  async signOut() { await this.vault.set('retro', null) }

  // ------------------------------------------------------------ which game is it

  /** All games of a console with the checksums of their files. They ask not to fetch this often. */
  private list(console: number): Promise<Listed[]> {
    let p = this.lists.get(console)
    if (!p) this.lists.set(console, (p = (async () => {
      const file = path.join(this.o.dir, `games-${console}.json`), have = await readJson<{ at: number; games: Listed[] }>(file)
      if (have && Date.now() - have.at < 7 * DAY) return have.games
      try {
        const rows = await this.call<any[]>('GetGameList', { i: console, h: 1, f: 1 })
        const games = rows.map((g): Listed => ({ id: g.ID, title: g.Title, total: g.NumAchievements, hashes: (g.Hashes ?? []).map((h: string) => h.toLowerCase()) }))
        await writeAtomic(file, JSON.stringify({ at: Date.now(), games }))
        return games
      } catch (e) { if (have) return have.games; throw e }
    })()))
    p.catch(() => this.lists.delete(console))
    return p
  }

  private hash(console: number, file: string, extra?: Extra): Promise<string | null> {
    if (!this.worker) {
      this.worker = new Worker(this.o.worker, { workerData: { wasm: this.o.wasm } })
      this.worker.on('message', (m: { id: number; hash: string | null }) => { this.asked.get(m.id)?.(m.hash); this.asked.delete(m.id) })
      this.worker.on('error', () => { for (const f of this.asked.values()) f(null); this.asked.clear(); this.worker = null })
      this.worker.unref()
    }
    const id = ++this.count, w = this.worker
    return new Promise((ok) => { this.asked.set(id, ok); w.postMessage({ id, console, file, extra }) })
  }

  /** ROMs in a zip are recognized by what is inside. */
  private async hashPacked(console: number, rom: string): Promise<string | null> {
    const inside = (await this.o.seven.files(rom)).filter((f) => !/\.(txt|nfo|diz|url|htm|html|jpg|png|sav|srm)$/i.test(f.path)).sort((a, b) => b.size - a.size)
    const total = inside.reduce((n, f) => n + f.size, 0)
    if (!inside.length || total > 1_500_000_000) return null
    const dir = path.join(path.dirname(this.o.dir), 'tmp', `ra-${randomBytes(4).toString('hex')}`)
    try {
      await this.o.seven.unpack(rom, dir)
      const main = inside.find((f) => /\.(cue|gdi|m3u)$/i.test(f.path)) ?? inside[0]!
      return await this.hash(console, path.join(dir, ...main.path.split('/')))
    } finally { await fs.rm(dir, { recursive: true, force: true }).catch(() => {}) }
  }

  covers(g: Pick<EmuGame, 'system'>) { return !!RA_CONSOLE[g.system] }

  async match(g: EmuGame & { title: string }): Promise<RaMatch | null> {
    const console = RA_CONSOLE[g.system]
    if (!console || !this.saved) return null
    const rom = g.discs?.[0] ?? g.rom, st = await fs.stat(rom).catch(() => null), key = `${st?.size ?? 0}/${Math.round(st?.mtimeMs ?? 0)}`, id = `${g.system}/${g.name}`
    const old = this.matches[id]
    if (old && old.key === key && (old.id || Date.now() - old.at < 14 * DAY)) return old.id ? (old as RaMatch) : null
    const games = await this.list(console)
    const hash = isPackedRom(console, rom) ? await this.hashPacked(console, rom).catch(() => null) : await this.hash(console, rom)
    let hit = hash ? games.find((x) => x.hashes.includes(hash)) : undefined, by: RaMatch['by'] = 'file'
    if (!hit) { hit = byName(games, g.title); by = 'name' }
    this.matches[id] = hit ? { id: hit.id, total: hit.total, by, key, at: Date.now() } : { id: 0, key, at: Date.now() }
    await writeAtomic(this.matchFile, JSON.stringify(this.matches))
    return hit ? (this.matches[id] as RaMatch) : null
  }
  known(g: EmuGame): RaMatch | null { const m = this.matches[`${g.system}/${g.name}`]; return m?.id ? (m as RaMatch) : null }

  // ------------------------------------------------------------ the person's progress

  async progress(): Promise<RaProgress[]> {
    const out: RaProgress[] = []
    for (let o = 0, total = 1; o < total && o < 20_000; o += 500) {
      const r = await this.call('GetUserCompletionProgress', { u: this.saved!.who.id, c: 500, o })
      total = r?.Total ?? 0
      for (const g of r?.Results ?? []) out.push({ id: g.GameID, unlocked: g.NumAwarded, hard: g.NumAwardedHardcore, total: g.MaxPossible, award: g.HighestAwardKind ?? undefined })
    }
    return out
  }

  async about(id: number): Promise<{ title: string; system?: string } | null> {
    const r = await this.call('GetGame', { i: id }).catch((e) => { if (e instanceof HttpError && [404, 422].includes(e.status)) return null; throw e })
    return r?.Title || r?.GameTitle ? { title: r.Title ?? r.GameTitle, system: r.ConsoleName || r.Console || undefined } : null
  }

  async trophies(id: number): Promise<Trophy[]> {
    const r = await this.call('GetGameInfoAndUserProgress', { g: id, u: this.saved!.who.id })
    const players = r?.NumDistinctPlayers || r?.NumDistinctPlayersCasual || 0
    return Object.values<any>(r?.Achievements ?? {}).sort((a, b) => a.DisplayOrder - b.DisplayOrder || a.ID - b.ID).map((a): Trophy => {
      const at = a.DateEarnedHardcore ?? a.DateEarned
      return { id: String(a.ID), name: a.Title, about: a.Description || undefined, icon: `${MEDIA}/Badge/${a.BadgeName}.png`, gray: `${MEDIA}/Badge/${a.BadgeName}_lock.png`, done: !!at, at: at ? new Date(`${String(at).replace(' ', 'T')}Z`).getTime() : undefined, points: a.Points, rarity: players ? (a.NumAwarded / players) * 100 : undefined }
    })
  }

  /** People the person follows. "Playing" means that the site heard from their emulator in the last minutes. */
  async friends(): Promise<Friend[]> {
    const rows: any[] = (await this.call('GetUsersIFollow', { c: 100 }))?.Results ?? []
    const out: Friend[] = []
    await each(rows, 3, async (f) => {
      const u = await this.call('GetUserSummary', { u: f.ULID ?? f.User, g: 1, a: 0 }).catch(() => null)
      const last = u?.RichPresenceMsgDate ? new Date(`${String(u.RichPresenceMsgDate).replace(' ', 'T')}Z`).getTime() : undefined
      const now = !!last && Date.now() - last < 6 * 60_000, game = u?.LastGame?.Title ?? u?.RecentlyPlayed?.[0]?.Title
      out.push({ id: f.ULID ?? f.User, name: f.User, avatar: `${MEDIA}/UserPic/${encodeURIComponent(f.User)}.png`, state: now && game ? 'playing' : 'offline', game: now ? game : undefined, ref: u?.LastGameID ? String(u.LastGameID) : undefined, note: now ? u?.RichPresenceMsg || undefined : undefined, last })
    })
    return out
  }

  page(id: number) { return `${SITE}/game/${id}` }
}

/** "Legend of Zelda, The | Zelda no Densetsu" is The Legend of Zelda. Hacks and test versions don't count. */
export function byName(games: Listed[], title: string): Listed | undefined {
  const names = (t: string) => t.split(/\s*\|\s*/).map((x) => normTitle(x.replace(/^(.*?), (The|A|An|Le|La|Les|Der|Die|Das)\b/i, '$2 $1')))
  const want = names(title)[0]!
  return games.find((g) => !/^~|\[Subset/i.test(g.title) && names(g.title).includes(want))
}
export type { Listed }
