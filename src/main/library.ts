import path from 'node:path'
import type { FolderPick, FoundGame, Game, GameSource, RecompInfo, StoreId, StoreView } from '../shared/types'
import { errorText } from '../shared/util'
import type { Env } from './env'
import { isDir, pathKey, readJson, subdirs, writeAtomic } from './fsx'
import { createHash } from 'node:crypto'
import { findPrefixes, prefixEnv } from './prefix'
import { steamLibraries, steamRoot } from './stores/steam'
import { lone } from './play'
import { STORES, type Store } from './stores'
import type { Owned } from './online/types'

const gameId = (g: Pick<FoundGame, 'source' | 'sourceId'>) => `${g.source}:${g.sourceId}`

const sameIds = (a?: string[], b?: string[]) => !!a && !!b && a.some((x) => b.some((y) => x.toLowerCase() === y.toLowerCase()))

/** The registry is read many times during one scan; ask Windows once per key. */
export function cachedEnv(env: Env): Env {
  const memo = new Map<string, ReturnType<Env['reg']>>()
  const ps = new Map<string, Promise<string>>()
  return {
    ...env,
    reg: (k) => { let p = memo.get(k); if (!p) memo.set(k, (p = env.reg(k))); return p },
    powershell: (s) => { let p = ps.get(s); if (!p) ps.set(s, (p = env.powershell(s))); return p },
  }
}

export class Library {
  games = new Map<string, Game>()
  stores: StoreView[]
  private file: string

  constructor(private dir: string, private env: Env, /** Places that aren't a store, looked at last. */ private extra: Store[] = []) {
    this.file = path.join(dir, 'library.json')
    this.stores = this.available().map((s) => ({ id: s.id, name: s.name, found: false, enabled: false, count: 0 }))
  }

  /** The same list on both systems. On Linux, Windows stores are looked for inside Wine prefixes. */
  private available(): Store[] {
    if (this.env.platform === 'win32') return [...STORES.filter((s) => s.platforms.includes('win32')), ...this.extra]
    const native = STORES.filter((s) => s.platforms.includes('linux'))
    return [...native, ...STORES.filter((s) => !s.platforms.includes('linux') && s.id !== 'xbox' && s.id !== 'riot'), ...this.extra]
  }

  /** Prefixes of games that were set up by hand, so stores installed next to them are found too. */
  private async prefixes(): Promise<{ prefix: string; env: Env }[]> {
    if (this.env.platform !== 'linux') return []
    const root = await steamRoot(this.env)
    const own = [...this.games.values()].filter((g) => !g.inPrefix).map((g) => g.prefix).filter((p): p is string => !!p)
    // The ones that the launcher made for the stores' own apps.
    own.push(...(await subdirs(path.join(this.dir, 'prefixes'))).filter((d) => path.basename(d).startsWith('store-')))
    const found = await findPrefixes(this.env, root ? await steamLibraries(root) : [], own.filter((p) => !/[\\/]compatdata[\\/]/.test(p)))
    return Promise.all(found.map(async (prefix) => ({ prefix, env: await prefixEnv(this.env, prefix) })))
  }

  async load() {
    const j = await readJson<{ games: Game[] }>(this.file)
    const known = new Set<string>([...STORES.map((s) => s.id), 'recomp', 'folder', 'manual', 'emulator', 'mystore'])
    // Games of launchers that this one no longer looks into are left out.
    for (const g of j?.games ?? []) if (g?.id && g.title && known.has(g.source)) this.games.set(g.id, g)
  }
  save() { return writeAtomic(this.file, JSON.stringify({ games: [...this.games.values()] }, null, 1)) }

  /** Looks at which stores are here and how many games each has, without adding anything. */
  async detect(enabled: StoreId[] | null): Promise<{ views: StoreView[]; found: Map<StoreId, FoundGame[]> }> {
    const env = cachedEnv(this.env)
    const found = new Map<StoreId, FoundGame[]>()
    const taken = new Set<string>()
    const prefixes = await this.prefixes()
    const results = await Promise.all(this.available().map(async (s) => {
      try {
        let here = false
        const games: FoundGame[] = []
        if (s.platforms.includes(this.env.platform)) {
          here = await s.detect(env)
          const mine = [...this.games.values()].filter((g) => g.owned && g.source === s.id).map((g) => g.sourceId)
          here = here || (s.id === 'xbox' && mine.length > 0)
          if (here) games.push(...(await s.scan(env, mine)))
        }
        if (s.platforms.includes('win32') && !['steam', 'itch', 'recomp'].includes(s.id)) for (const p of prefixes) {
          if (!(await s.detect(p.env))) continue
          here = true
          const tag = createHash('sha256').update(p.prefix).digest('hex').slice(0, 6)
          games.push(...(await s.scan(p.env)).map((g) => ({ ...g, sourceId: `${g.sourceId}@${tag}`, prefix: p.prefix, inPrefix: true })))
        }
        return { s, here, games, error: undefined as string | undefined }
      } catch (e) { return { s, here: false, games: [], error: errorText(e) } }
    }))
    const views = results.map(({ s, here, games, error }): StoreView => {
      const own = s.id === 'recomp' ? games.filter((g) => this.fresh(g, taken)) : games.filter((g) => {
        const k = pathKey(g.installDir, this.env.platform === 'win32')
        return !taken.has(k) && !!taken.add(k)
      })
      found.set(s.id, own)
      return { id: s.id, name: s.name, found: here, enabled: enabled?.includes(s.id) ?? false, count: own.length, error }
    })
    this.stores = views
    return { views, found }
  }

  /** A game that was found on the disk, and that no store and no folder has brought already. */
  private fresh(f: FoundGame, taken: Set<string>): boolean {
    const win = this.env.platform === 'win32', key = (p: string) => pathKey(p, win), exe = f.launch?.kind === 'exe' && !f.launch.argv ? key(f.launch.exe) : undefined, dir = exe && lone(f) ? undefined : key(f.installDir)
    if ((dir && taken.has(dir)) || [...this.games.values()].some((g) => g.source !== 'recomp' && !g.missing && !!g.installDir && ((dir && !lone(g) && key(g.installDir) === dir) || (exe && g.launch?.kind === 'exe' && key(g.launch.exe) === exe)))) return false
    if (dir) taken.add(dir)
    return true
  }

  /** Brings the library in line with what the chosen stores have installed. */
  async scan(enabled: StoreId[]): Promise<{ added: number }> {
    const { found, views } = await this.detect(enabled), win = this.env.platform === 'win32'
    let added = 0
    // GOG's setup also notes a downloaded game in the registry: it is still the same game.
    const own = new Map([...this.games.values()].filter((g) => g.own).map((g) => [pathKey(g.own!.dir, win), g.id]))
    for (const v of views) {
      const reported = new Set<string>()
      if (v.enabled) for (const row of found.get(v.id) ?? []) {
        // A store's app names some games differently than the account does. The one that belongs to the account stays.
        const twin = row.ids && !this.games.has(gameId(row)) ? [...this.games.values()].find((g) => g.source === row.source && g.owned && sameIds(g.ids, row.ids)) : undefined
        const f = twin ? { ...row, sourceId: twin.sourceId, ids: twin.ids, title: twin.title } : row, id = gameId(f), mine = own.get(pathKey(f.installDir, win))
        if (mine && mine !== id) continue
        reported.add(id)
        const old = this.games.get(id)
        if (!old) {
          this.games.set(id, { ...f, id, addedAt: Date.now(), trackedMinutes: 0 })
          added++
        } else if (old.own && (await isDir(old.own.dir))) {
          // Put here by the launcher, and the store's app knows it too: it stays the launcher's.
          Object.assign(old, { playedMinutes: f.playedMinutes ?? old.playedMinutes, lastPlayed: f.lastPlayed ?? old.lastPlayed, missing: false })
        } else {
          old.own = undefined
          Object.assign(old, f, { title: old.owned && f.ids ? old.title : f.title, launch: old.launchPicked ? old.launch : f.launch, coverFile: f.coverFile ?? old.coverFile, heroFile: f.heroFile ?? old.heroFile, prefix: f.prefix ?? old.prefix, missing: false })
        }
      }
      if (v.error) continue // couldn't look: don't call everything uninstalled
      for (const g of this.games.values()) if (g.source === v.id && !reported.has(g.id)) g.missing = !(g.own && (await isDir(g.own.dir)))
    }
    for (const g of this.games.values()) if (g.source === 'folder' || g.source === 'manual' || (g.source === 'mystore' && g.own)) g.missing = !(await isDir(g.installDir))
    await this.save()
    return { added }
  }

  /** Is this game of an account here already, installed by another app? */
  twin(store: string, id: string, others?: string[]): Game | undefined {
    return [...this.games.values()].find((g) => !g.missing && ((store === 'gog' && g.id === `gog-offline:${id}`) || (g.source === store && ((g.inPrefix && g.sourceId.startsWith(`${id}@`)) || sameIds(g.ids, others)))))
  }

  /** Adds what belongs to an account. Games that aren't installed are listed too, ready to be downloaded. */
  async setOwned(store: StoreId | 'mystore', rows: Owned[], all = true): Promise<number> {
    const now = Date.now(), have = new Set<string>()
    let added = 0
    for (const r of rows) {
      const id = `${store}:${r.id}`
      have.add(id)
      const g = this.games.get(id), minutes = g?.playedMinutes === undefined ? r.minutes : Math.max(g.playedMinutes, r.minutes ?? 0), last = Math.max(g?.lastPlayed ?? 0, r.last ?? 0) || undefined
      if (g) {
        Object.assign(g, { owned: true, needs: r.needs, linux: r.linux, coverUrl: g.coverUrl ?? r.cover, heroUrl: g.heroUrl ?? r.hero, playedMinutes: minutes, lastPlayed: last, newer: g.own && r.version && g.own.version && r.version !== g.own.version ? r.version : store === 'epic' || store === 'ubisoft' || store === 'mystore' ? undefined : g.newer, ids: r.ids ?? g.ids })
        continue
      }
      if (this.twin(store, r.id, r.ids)) continue
      this.games.set(id, { id, source: store, sourceId: r.id, ids: r.ids, title: r.title, installDir: '', steamAppId: store === 'steam' ? r.id : undefined, addedAt: now, trackedMinutes: 0, missing: true, owned: true, needs: r.needs, linux: r.linux, coverUrl: r.cover, heroUrl: r.hero, playedMinutes: minutes, lastPlayed: last })
      added++
    }
    if (all) this.dropOwned(store, have)
    await this.save()
    return added
  }

  /** After signing out, or when a game was refunded: nothing stays that was never here. */
  dropOwned(store: GameSource, except = new Set<string>()) {
    for (const g of [...this.games.values()]) {
      if (g.source !== store || !g.owned || except.has(g.id)) continue
      g.owned = undefined
      if (g.missing && !g.installDir) this.games.delete(g.id)
    }
  }

  hasDir(dir: string) {
    const win = this.env.platform === 'win32', k = pathKey(dir, win)
    return [...this.games.values()].some((g) => !g.missing && !lone(g) && pathKey(g.installDir, win) === k)
  }
  hasProgram(exe: string) { const win = this.env.platform === 'win32', k = pathKey(exe, win); return [...this.games.values()].some((g) => !g.missing && g.launch?.kind === 'exe' && pathKey(g.launch.exe, win) === k) }

  async addPicks(picks: (FolderPick & { recomp?: RecompInfo })[], source: 'folder' | 'manual' = 'folder'): Promise<string[]> {
    const ids: string[] = []
    for (const p of picks) {
      const id = `${source}:${pathKey(source === 'manual' ? p.exe : p.dir, this.env.platform === 'win32')}`
      const old = this.games.get(id)
      this.games.set(id, {
        ...(old ?? { addedAt: Date.now(), trackedMinutes: 0 }),
        id, source, sourceId: id.slice(source.length + 1), title: p.title.trim() || path.basename(p.dir), installDir: p.dir,
        launch: { kind: 'exe', exe: p.exe, cwd: path.dirname(p.exe) }, launchPicked: true, missing: false, recomp: p.recomp,
      })
      ids.push(id)
    }
    await this.save()
    return ids
  }
}
