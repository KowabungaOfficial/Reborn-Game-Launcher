import { createHash } from 'node:crypto'
import path from 'node:path'
import type { TrophyFrom } from '../../shared/types'
import { readJson, writeAtomic } from '../fsx'
import type { Trophy } from './types'

export interface TrophyCount { unlocked: number; total: number; at: number; from?: TrophyFrom; /** When something was unlocked last. */ last?: number }
interface Kept { from: TrophyFrom; at: number; items: Trophy[] }
export interface Unlocked { game: string; name: string; about?: string; icon?: string; at: number; rarity?: number }

/** Achievements as they were last seen, so that they also show without a connection. */
export class Trophies {
  counts: Record<string, TrophyCount> = {}
  recent: Unlocked[] = []
  private lists = new Map<string, Kept>()
  constructor(private dir: string) {}

  private get index() { return path.join(this.dir, 'index.json') }
  private file(game: string) { return path.join(this.dir, `${createHash('sha256').update(game).digest('hex').slice(0, 24)}.json`) }
  async init() { const j = await readJson(this.index); this.counts = j?.counts ?? {}; this.recent = j?.recent ?? [] }
  save() { return writeAtomic(this.index, JSON.stringify({ counts: this.counts, recent: this.recent })) }

  async list(game: string): Promise<Kept | null> {
    const have = this.lists.get(game) ?? (await readJson<Kept>(this.file(game)))
    if (have) this.lists.set(game, have)
    return have
  }

  /** Keeps a fresh list, and returns what was unlocked since the one before. */
  async put(game: string, from: TrophyFrom, items: Trophy[]): Promise<Trophy[]> {
    const old = await this.list(game), had = new Set(old?.items.filter((t) => t.done).map((t) => t.id))
    const k: Kept = { from, at: Date.now(), items }
    this.lists.set(game, k)
    await writeAtomic(this.file(game), JSON.stringify(k))
    if (items.length) this.counts[game] = { unlocked: items.filter((t) => t.done).length, total: items.length, at: k.at, from, last: Math.max(0, ...items.map((t) => (t.done && t.at) || 0)) || undefined }
    else delete this.counts[game]
    this.recent = [...this.recent.filter((r) => r.game !== game), ...items.filter((t) => t.done && t.at).map((t) => ({ game, name: t.name, about: t.about, icon: t.icon, at: t.at!, rarity: t.rarity }))].sort((a, b) => b.at - a.at).slice(0, 60)
    await this.save()
    // A list from somewhere else has other names for the same things.
    return old?.from === from ? items.filter((t) => t.done && !had.has(t.id)) : []
  }

  /** From services that tell the numbers of many games at once. */
  count(game: string, unlocked: number, total: number, from: TrophyFrom) { this.counts[game] = { unlocked, total, at: this.counts[game]?.at ?? 0, from, last: this.counts[game]?.last } }

  /** After signing out. */
  async drop(games: string[]) {
    const gone = new Set(games)
    for (const g of gone) delete this.counts[g]
    this.recent = this.recent.filter((r) => !gone.has(r.game))
    await this.save()
  }
}
