import { createHash } from 'node:crypto'
import path from 'node:path'
import type { TrophyFrom } from '../../shared/types'
import { award } from '../../shared/points'
import { readJson, writeAtomic } from '../fsx'
import type { Trophy } from './types'

export interface TrophyCount { unlocked: number; total: number; at: number; from?: TrophyFrom; /** When something was unlocked last. */ last?: number; /** Achievement Points: what is unlocked, and all there are. */ points?: number; max?: number; /** The same game from two places counts once. */ key?: string }
interface Kept { from: TrophyFrom; at: number; items: Trophy[]; /** Its store has points of its own. */ real?: boolean; worth?: Record<string, number> }
export interface Unlocked { game: string; name: string; about?: string; icon?: string; at: number; rarity?: number; points?: number }

/** Achievements as they were last seen, so that they also show without a connection. */
export class Trophies {
  counts: Record<string, TrophyCount> = {}
  recent: Unlocked[] = []
  private lists = new Map<string, Kept>()
  constructor(private dir: string) {}

  private get index() { return path.join(this.dir, 'index.json') }
  private file(game: string) { return path.join(this.dir, `${createHash('sha256').update(game).digest('hex').slice(0, 24)}.json`) }
  async init() { const j = await readJson(this.index); this.counts = j?.counts ?? {}; this.recent = j?.recent ?? []; this.add() }
  /** All points together. A game that was removed keeps them. */
  score = 0
  private add() {
    const by = new Map<string, number>()
    for (const [id, c] of Object.entries(this.counts)) if (c.points) { const k = c.key ?? id; by.set(k, Math.max(by.get(k) ?? 0, c.points)) }
    this.score = [...by.values()].reduce((n, x) => n + x, 0)
  }
  /** Lists from before there were points. */
  async upgrade(key: (game: string) => string | undefined) {
    for (const [id, c] of Object.entries(this.counts)) if (c.points === undefined && c.at) { const k = await this.list(id); if (k?.items.length) await this.put(id, k.from, k.items, { key: c.key ?? key(id), real: k.from === 'xbox' || k.from === 'epic' || (k.from === 'own' && k.items.every((t) => t.points !== undefined)), at: k.at }) }
  }
  save() { this.add(); return writeAtomic(this.index, JSON.stringify({ counts: this.counts, recent: this.recent })) }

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
