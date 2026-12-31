import path from 'node:path'
import type { Game, GameSource } from '../shared/types'
import { readJson, writeAtomic } from './fsx'
import type { Fetch } from './saves/manifest'

/** What umu's list of fixes calls the stores. */
const STORES: Partial<Record<GameSource, string>> = { epic: 'egs', gog: 'gog', 'gog-offline': 'gog', amazon: 'amazon', ea: 'ea', origin: 'ea', ubisoft: 'ubisoft', humble: 'humble', itch: 'itchio', zoom: 'zoomplatform', battlenet: 'battlenet' }
const WEEK = 7 * 24 * 3600_000

export interface UmuKey { store: string; code: string }
/** A game's number in its store. For ZOOM Platform it is the one that its setups write down. */
export function umuKey(g: Pick<Game, 'source' | 'sourceId' | 'umu'>): UmuKey | undefined {
  if (g.umu) return g.umu
  const store = STORES[g.source], code = g.sourceId.replace(/@[0-9a-f]{6}$/, '')
  return store ? { store, code } : undefined
}

/**
 * Linux: umu's list says which ready-made fixes (protonfixes) belong to a game, by its number in the store it came from.
 * ZOOM Platform's own zoom-platform.sh asks the same list.
 */
export class UmuIds {
  private lists: Record<string, { at: number; ids: Record<string, string> }> | null = null
  private asking = new Map<string, Promise<void>>()
  constructor(private dir: string, private fetch: Fetch) {}
  private get file() { return path.join(this.dir, 'umu-ids.json') }

  async of(key: UmuKey | undefined): Promise<string | undefined> {
    if (!key || !/^[a-z]+$/.test(key.store)) return undefined
    this.lists ??= (await readJson(this.file)) ?? {}
    const l = this.lists![key.store], code = key.code.toLowerCase()
    if (!l || Date.now() - l.at > WEEK) {
      let p = this.asking.get(key.store)
      if (!p) this.asking.set(key.store, (p = this.load(key.store).finally(() => this.asking.delete(key.store))))
      // What is known already is good enough to start a game. The first time it is worth a short wait.
      if (!l) await Promise.race([p, new Promise((r) => setTimeout(r, 8000))])
    }
    const id = this.lists![key.store]?.ids[code]
    return id && /^umu-[\w-]+$/.test(id) ? id : undefined
  }
  private async load(store: string) {
    try {
      const r = await this.fetch(`https://umu.openwinecomponents.org/umu_api.php?store=${store}`, { headers: { 'User-Agent': 'Reborn-Game-Launcher' }, signal: AbortSignal.timeout(20_000) })
      if (!r.ok) return
      const rows = await r.json() as any
      if (!Array.isArray(rows)) return
      this.lists = { ...this.lists, [store]: { at: Date.now(), ids: Object.fromEntries(rows.filter((x) => x?.codename && x.umu_id).map((x) => [String(x.codename).toLowerCase(), String(x.umu_id)])) } }
      await writeAtomic(this.file, JSON.stringify(this.lists))
    } catch { /* another time */ }
  }
}
