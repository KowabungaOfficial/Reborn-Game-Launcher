import { createHash } from 'node:crypto'
import path from 'node:path'
import type { TrophyFrom } from '../../shared/types'
import { award } from '../../shared/points'
import type { Saved } from '../carry'
import { readJson, writeAtomic } from '../fsx'
import type { Trophy } from './types'

export interface TrophyCount { unlocked: number; total: number; at: number; from?: TrophyFrom; /** When something was unlocked last. */ last?: number; /** Achievement Points: what is unlocked, and all there are. */ points?: number; max?: number; /** The same game from two places counts once. */ key?: string }
export interface Kept { from: TrophyFrom; at: number; items: Trophy[]; /** Its store has points of its own. */ real?: boolean; worth?: Record<string, number> }
export interface Unlocked { game: string; name: string; about?: string; icon?: string; at: number; rarity?: number; points?: number }

/** Achievements as they were last seen, so that they also show without a connection. */
export class Trophies {
  counts: Record<string, TrophyCount> = {}
  recent: Unlocked[] = []
  private lists = new Map<string, Kept>()
  /** Something changed. */
  saved?: () => void
  constructor(private dir: string) {}

  private get index() { return path.join(this.dir, 'index.json') }
  private file(game: string) { return path.join(this.dir, `${createHash('sha256').update(game).digest('hex').slice(0, 24)}.json`) }
  async init() { const j = await readJson(this.index); this.counts = j?.counts ?? {}; this.recent = j?.recent ?? []; this.others = (await readJson(this.othersFile)) ?? {}; this.add() }
  /** All points together. A game that was removed keeps them. */
  score = 0
  private add() {
    const by = new Map<string, number>()
    for (const [id, c] of Object.entries(this.counts)) if (c.points) { const k = c.key ?? id; by.set(k, Math.max(by.get(k) ?? 0, c.points)) }
    for (const o of Object.values(this.others)) for (const [k, g] of Object.entries(o.games)) if (g.count.points) by.set(k, Math.max(by.get(k) ?? 0, g.count.points))
    this.score = [...by.values()].reduce((n, x) => n + x, 0)
  }
  /** Lists from before there were points. */
  async upgrade(key: (game: string) => string | undefined) {
    for (const [id, c] of Object.entries(this.counts)) if (c.points === undefined && c.at) { const k = await this.list(id); if (k?.items.length) await this.put(id, k.from, k.items, { key: c.key ?? key(id), real: k.from === 'xbox' || k.from === 'epic' || (k.from === 'own' && k.items.every((t) => t.points !== undefined)), at: k.at }) }
  }
  // ------------------------------------------------------------ from other PCs, through the cloud

  /** What other PCs have, by the game's key, so that points and lists are back on a new PC before anybody signs in to a store. */
  private others: Record<string, { file: string; games: Record<string, Saved> }> = {}
  private get othersFile() { return path.join(this.dir, 'others.json') }
  knows(file: string) { return Object.values(this.others).some((o) => o.file === file) }
  async takeFrom(pc: string, file: string, games: Record<string, Saved>) {
    const good = (g: Saved) => !!g?.count && [g.count.unlocked, g.count.total].every((n) => Number.isFinite(n) && n >= 0) && (g.list === undefined || Array.isArray(g.list.items))
    this.others[pc] = { file, games: Object.fromEntries(Object.entries(games).filter(([, g]) => good(g))) }
    await writeAtomic(this.othersFile, JSON.stringify(this.others))
    this.add()
  }
  /** Games of this library that nothing is known about yet get the list of another PC. */
  async adopt(games: { id: string; key: string }[]) {
    let any = false
    for (const g of games) {
      if (this.counts[g.id]) continue
      const best = Object.values(this.others).map((o) => o.games[g.key]).filter((x): x is Saved => !!x?.list?.items.length).sort((a, b) => b.count.unlocked - a.count.unlocked || b.count.at - a.count.at)[0]
      if (!best) continue
      // From long ago, so that the store is asked as soon as it can be.
      const k: Kept = { ...best.list!, at: 0 }
      this.lists.set(g.id, k)
      await writeAtomic(this.file(g.id), JSON.stringify(k))
      this.counts[g.id] = { ...best.count, at: 0, key: g.key }
      this.recent = [...this.recent, ...k.items.filter((t) => t.done && t.at).map((t) => ({ game: g.id, name: t.name, about: t.about, icon: t.icon, at: t.at!, rarity: t.rarity, points: t.points }))].sort((a, b) => b.at - a.at).slice(0, 60)
      any = true
    }
    if (any) await this.save()
  }
  /** Everything for the backup, by the games' keys. */
  async all(title: (key: string) => string | undefined): Promise<Record<string, Saved>> {
    const out: Record<string, Saved> = {}
    for (const [id, c] of Object.entries(this.counts).sort(([a], [b]) => (a < b ? -1 : 1))) {
      const key = c.key ?? id, had = out[key]
      if (had && had.count.unlocked >= c.unlocked) continue
      const list = this.lists.get(id) ?? (await readJson<Kept>(this.file(id))) ?? undefined
      // When it was looked at says nothing about the game, and would make every backup look new.
      out[key] = { title: title(key) ?? had?.title ?? key, count: { ...c, at: c.last ?? 0 }, list: list && { ...list, at: c.last ?? 0 } }
    }
    return out
  }

  save() { this.add(); this.saved?.(); return writeAtomic(this.index, JSON.stringify({ counts: this.counts, recent: this.recent })) }

  async list(game: string): Promise<Kept | null> {
    const have = this.lists.get(game) ?? (await readJson<Kept>(this.file(game)))
    if (have) this.lists.set(game, have)
    return have
  }

  /** Keeps a fresh list, and returns what was unlocked since the one before. */
  async put(game: string, from: TrophyFrom, raw: Trophy[], o: { key?: string; real?: boolean; at?: number } = {}): Promise<Trophy[]> {
    const old = await this.list(game), had = new Set(old?.items.filter((t) => t.done).map((t) => t.id))
    const worth = award(raw, o.real, old?.from === from && !!old.real === !!o.real ? old.worth : undefined), items = raw.map((t) => ({ ...t, points: worth[t.id] }))
    const k: Kept = { from, at: o.at ?? Date.now(), items, real: o.real || undefined, worth }
    this.lists.set(game, k)
    await writeAtomic(this.file(game), JSON.stringify(k))
    if (items.length) this.counts[game] = { unlocked: items.filter((t) => t.done).length, total: items.length, at: k.at, from, last: Math.max(0, ...items.map((t) => (t.done && t.at) || 0)) || undefined, points: items.reduce((n, t) => n + (t.done ? t.points ?? 0 : 0), 0), max: items.reduce((n, t) => n + (t.points ?? 0), 0), key: o.key }
    else delete this.counts[game]
    this.recent = [...this.recent.filter((r) => r.game !== game), ...items.filter((t) => t.done && t.at).map((t) => ({ game, name: t.name, about: t.about, icon: t.icon, at: t.at!, rarity: t.rarity, points: t.points }))].sort((a, b) => b.at - a.at).slice(0, 60)
    await this.save()
    // A list from somewhere else has other names for the same things.
    return old?.from === from ? items.filter((t) => t.done && !had.has(t.id)) : []
  }

  /** From services that tell the numbers of many games at once. */
  count(game: string, unlocked: number, total: number, from: TrophyFrom, key?: string) { const c = this.counts[game]; this.counts[game] = { unlocked, total, at: c?.at ?? 0, from, last: c?.last, ...(c?.from === from ? { points: c.points, max: c.max } : {}), key: key ?? c?.key } }
  /** The numbers say more than the list that is kept here, or there is none yet. */
  async behind(game: string): Promise<boolean> { const c = this.counts[game], k = await this.list(game); return !!c && (!k || k.from !== c.from || k.items.filter((t) => t.done).length !== c.unlocked) }

  /** After signing out. */
  async drop(games: string[]) {
    const gone = new Set(games)
    for (const g of gone) delete this.counts[g]
    this.recent = this.recent.filter((r) => !gone.has(r.game))
    await this.save()
  }
}
