import fs from 'node:fs/promises'
import path from 'node:path'
import type { Game } from '../shared/types'
import { exists, writeAtomic } from './fsx'
import type { Fetch } from './saves/manifest'
import { steamArt, type SteamArt } from './steamweb'

const CDN = 'https://shared.steamstatic.com/store_item_assets/steam/apps'

/** Keeps a copy of each game's artwork in the launcher's own folder. */
export class Covers {
  private tried = new Set<string>()
  /** The backup in the cloud, which comes before every other place. */
  backup?: (g: Game, kind: 'cover' | 'hero') => Promise<{ data: Buffer; chosen: boolean; at: number } | null>
  /** There are new pictures. */
  changed?: () => void
  constructor(private dir: string, private fetch: Fetch, private steamIdFor: (g: Game) => string | undefined, private more?: (g: Game) => Promise<{ cover?: string; hero?: string }>, private shrink?: (b: Buffer) => Buffer | null) {}

  file(id: string, kind: 'cover' | 'hero') { return path.join(this.dir, `${encodeURIComponent(id).replace(/%/g, '_')}.${kind}`) }

  private async copy(from: string, to: string) {
    await fs.mkdir(this.dir, { recursive: true })
    await fs.copyFile(from, to)
  }

  private async download(url: string, to: string): Promise<boolean> {
    try {
      const r = await this.fetch(url, { signal: AbortSignal.timeout(20_000) })
      if (!r.ok || !/^image\//.test(r.headers.get('content-type') ?? '')) return false
      const b = Buffer.from(await r.arrayBuffer())
      if (b.length < 1000 || b.length > 25_000_000) return false
      // Store pictures can be much larger than any cover on screen.
      await writeAtomic(to, (b.length > 900_000 && to.endsWith('.cover') && this.shrink?.(b)) || b)
      return true
    } catch { return false }
  }

  /** Fills in what is missing. Returns true when something new arrived. */
  async ensure(g: Game, kinds: ('cover' | 'hero')[] = ['cover', 'hero']): Promise<boolean> {
    let changed = false, art: Promise<SteamArt | null> | undefined, more: Promise<{ cover?: string; hero?: string }> | undefined
    for (const kind of kinds) {
      const file = this.file(g.id, kind)
      if (await exists(file)) { if (!g[kind]) { g[kind] = 1; changed = true } continue }
      const local = kind === 'cover' ? g.coverFile : g.heroFile
      const own = this.anew.has(g.id) ? null : await this.backup?.(g, kind).catch(() => null)
      if (own) {
        await writeAtomic(file, own.data)
        g[kind] = own.at
        if (kind === 'cover') g.customCover = own.chosen || undefined; else g.customHero = own.chosen || undefined
        changed = true
        continue
      }
      let ok = !!local && (await this.copy(local, file).then(() => true, () => false))
      const key = `${g.id}/${kind}`
      if (!ok && !this.tried.has(key)) {
        this.tried.add(key)
        const steam = g.steamAppId ?? this.steamIdFor(g)
        if (steam) ok = await this.download(`${CDN}/${steam}/${kind === 'cover' ? 'library_600x900.jpg' : 'library_hero.jpg'}`, file)
        // Newer games keep theirs elsewhere.
        if (!ok && steam) for (const url of ((a) => (kind === 'cover' ? a?.covers.slice(0, 2) : a?.heroes) ?? [])(await (art ??= steamArt(this.fetch, steam).catch(() => null)))) if ((ok = await this.download(url, file))) break
        if (!ok && kind === 'cover' && g.coverUrl) ok = await this.download(g.coverUrl, file)
        if (!ok && this.more) { const url = (await (more ??= this.more(g).catch((): { cover?: string; hero?: string } => ({}))))[kind]; if (url) ok = await this.download(url, file) }
      }
      const v = ok ? Date.now() : 0
      if (!!g[kind] !== ok) { g[kind] = v; changed = true }
    }
    if (changed) this.changed?.()
    return changed
  }

  /** A file on this PC, or a picture that was just downloaded. */
  async setCustom(g: Game, from: string | Buffer, kind: 'cover' | 'hero' = 'cover') {
    if (typeof from === 'string') await this.copy(from, this.file(g.id, kind)); else await writeAtomic(this.file(g.id, kind), from)
    g[kind] = Date.now()
    if (kind === 'cover') g.customCover = true; else g.customHero = true
    this.changed?.()
  }

  private anew = new Set<string>()
  /** `other`: the game is another one now, and the picture in the backup belongs to the one before. */
  async forget(id: string, other = false) {
    if (other) this.anew.add(id)
    await Promise.all((['cover', 'hero'] as const).map((k) => fs.rm(this.file(id, k), { force: true })))
  }
}
