import path from 'node:path'
import { system } from '../../shared/systems'
import type { EmuGame } from '../../shared/types'
import { normTitle } from '../../shared/util'
import { readJson, writeAtomic } from '../fsx'
import type { Fetch } from '../saves/manifest'
import { cleanName, versionRank, type ArcadeName } from './scan'

const RAW = 'https://raw.githubusercontent.com/libretro-thumbnails', API = 'https://api.github.com/repos/libretro-thumbnails'
const DAY = 86_400_000
/** Signs that file names can't have are "_" in the collection. */
const fileName = (n: string) => n.replace(/[&*/:`<>?\\|"]/g, '_')

/** How collections write a title: "The Legend of Zelda: The Minish Cap" is "Legend of Zelda, The - The Minish Cap (USA)". */
const listedAs = (title: string) => { const [a, ...rest] = title.split(': '); return `${[a!.replace(/^(The|A|An) (.+)$/, '$2, $1'), ...rest].join(' - ')} (USA)` }

/** "&" is "_" in the collection, and some write "and". */
const titleKey = (t: string) => normTitle(t.replace(/^(the|an?) /i, '').replace(/ (&|_|and) /gi, ' '))

interface Listing { at: number; names: string[] }

/** Box art of console and arcade games, from github.com/libretro-thumbnails. Fetched when a game is on screen. */
export class BoxArt {
  private none: Record<string, number> = {}
  private listings = new Map<string, Promise<Map<string, string[]> | null>>()
  private waiting: { run: () => Promise<void> }[] = []
  private active = 0
  private pauseUntil = 0
  private noneTimer: NodeJS.Timeout | null = null
  private jobs = new Map<string, Promise<boolean>>()

  constructor(private o: {
    dir: string
    fetch: Fetch
    /** Makes a picture small enough for a cover. */
    shrink(b: Buffer): Buffer | null
    /** A cover from elsewhere, for consoles without a collection. */
    other(g: EmuGame, title: string): Promise<Buffer | null>
  }) {}

  async init() { this.none = (await readJson(path.join(this.o.dir, 'none.json'))) ?? {} }

  /** Puts a cover at `to`. The newest requests come first: they are for what is on screen now. */
  get(key: string, g: EmuGame, title: string, to: string): Promise<boolean> {
    const had = this.jobs.get(key)
    if (had) return had
    if (Date.now() - (this.none[key] ?? 0) < 14 * DAY) return Promise.resolve(false)
    const p = new Promise<boolean>((ok) => {
      this.waiting.push({ run: async () => {
        try {
          const b = await this.find(g, title)
          const small = b && (this.o.shrink(b) ?? b)
          if (small) await writeAtomic(to, small)
          else if (b === null) this.miss(key)
          ok(!!small)
        } catch { ok(false) }
      } })
      this.pump()
    }).finally(() => this.jobs.delete(key))
    this.jobs.set(key, p)
    return p
  }

  private pump() {
    while (this.active < 6 && this.waiting.length) {
      this.active++
      void this.waiting.pop()!.run().finally(() => { this.active--; this.pump() })
    }
  }

  private miss(key: string) {
    this.none[key] = Date.now()
    this.noneTimer ??= setTimeout(() => { this.noneTimer = null; void writeAtomic(path.join(this.o.dir, 'none.json'), JSON.stringify(this.none)) }, 3000)
  }
  /** Look again, for example after the person renamed a game. */
  forget(key: string) { delete this.none[key] }

  /** Null: there is none. Undefined: couldn't look right now. */
  private async find(g: EmuGame, title: string): Promise<Buffer | null | undefined> {
    const art = system(g.system)?.art
    if (art) {
      if (Date.now() < this.pauseUntil) return undefined
      const repo = art.replace(/ /g, '_')
      const names = g.system === 'arcade' ? [g.name] : [...new Set([g.name, ...(g.discs ? [g.name.replace(/\s*\((disc|disk|cd) \d[^)]*\)/i, '')] : []), ...(g.tags ? [] : [listedAs(title)])])]
      for (const n of names) { const b = await this.image(repo, fileName(n)); if (b !== null) return b }
      const all = await this.listing(repo)
      if (all === undefined) return undefined
      const near = all && this.nearest(all, g, title)
      if (near) { const b = await this.image(repo, near); if (b !== null) return b }
    }
    return this.o.other(g, title)
  }

  has(sys: string) { return !!system(sys)?.art }
  /** Everything the collection has for a title: each region's box, or pictures of the game itself. */
  async all(g: EmuGame, title: string, kind: 'cover' | 'hero'): Promise<{ url: string; name: string }[]> {
    const art = system(g.system)?.art
    if (!art) return []
    const repo = art.replace(/ /g, '_'), all = await this.listing(repo)
    if (all === undefined) throw new Error('The collection can’t be reached right now.')
    const short = title.split(': ')[0]!, names = [...new Set([...(all?.get(titleKey(title)) ?? []), ...(all?.get(titleKey(cleanName(g.name).title)) ?? []), ...(short.length > 12 ? all?.get(titleKey(short)) ?? [] : [])])].sort((a, b) => versionRank(cleanName(a).tags) - versionRank(cleanName(b).tags)).slice(0, 24)
    const at = (dir: string, n: string) => `${RAW}/${repo}/master/${dir}/${encodeURIComponent(n)}.png`
    return kind === 'cover' ? names.map((n) => ({ url: at('Named_Boxarts', n), name: n })) : names.slice(0, 6).flatMap((n) => [{ url: at('Named_Snaps', n), name: n }, { url: at('Named_Titles', n), name: n }])
  }
  /** One of its pictures. Two games with the same one share a file: the other is a small text with its name. */
  async picture(url: string, depth = 0): Promise<Buffer | null> {
    const m = /^(https:\/\/raw\.githubusercontent\.com\/libretro-thumbnails\/[^/]+\/master\/Named_\w+\/)([^/]+)\.png$/.exec(url)
    if (!m) return null
    const r = await this.o.fetch(url, { signal: AbortSignal.timeout(30_000) }).catch(() => null), b = r?.ok ? Buffer.from(await r.arrayBuffer()) : null
    if (!b || (b.length > 500 && (b[0] === 0x89 || b[0] === 0xff))) return b
    const link = b.length < 300 ? b.toString('utf8').trim().replace(/^\.\//, '') : ''
    return depth < 3 && /\.png$/i.test(link) && !link.includes('/') ? this.picture(`${m[1]}${encodeURIComponent(link.slice(0, -4))}.png`, depth + 1) : null
  }

  private nearest(all: Map<string, string[]>, g: EmuGame, title: string): string | undefined {
    for (const t of [title, cleanName(g.name).title]) {
      const c = all.get(titleKey(t)) ?? all.get(titleKey(t.split(': ')[0]!.length > 12 ? t.split(': ')[0]! : t))
      if (!c) continue
      const mine = (g.tags ?? '').toLowerCase().split(', ')
      const score = (n: string) => { const tags = cleanName(n).tags; return versionRank(tags) - 40 * tags.toLowerCase().split(', ').filter((x) => mine.includes(x)).length }
      return [...c].sort((a, b) => score(a) - score(b))[0]
    }
    return undefined
  }

  private async image(repo: string, name: string, depth = 0): Promise<Buffer | null | undefined> {
    const r = await this.o.fetch(`${RAW}/${repo}/master/Named_Boxarts/${encodeURIComponent(name)}.png`, { signal: AbortSignal.timeout(30_000) }).catch(() => undefined)
    if (!r) return undefined
    if (r.status === 429 || r.status === 403) { this.pauseUntil = Date.now() + 10 * 60_000; return undefined }
    if (r.status >= 500) return undefined
    if (!r.ok) return null
    const b = Buffer.from(await r.arrayBuffer())
    if (b.length > 500 && (b[0] === 0x89 || b[0] === 0xff)) return b
    // Two games with the same box: a small text with the other one's file name.
    const link = b.length < 300 && b.toString('utf8').trim().replace(/^\.\//, '')
    return link && depth < 3 && /\.png$/i.test(link) && !link.includes('/') ? this.image(repo, link.slice(0, -4), depth + 1) : null
  }

  /** All names of a collection, by title. Null: there is no such collection. Undefined: couldn't look. */
  private async listing(repo: string): Promise<Map<string, string[]> | null | undefined> {
    let p = this.listings.get(repo)
    if (!p) {
      p = (async () => {
        const file = path.join(this.o.dir, `${repo}.json`)
        const old = await readJson<Listing>(file)
        let names = old?.names
        if (!old || Date.now() - old.at > 30 * DAY) {
          const get = async (sha: string) => {
            const r = await this.o.fetch(`${API}/${repo}/git/trees/${sha}`, { signal: AbortSignal.timeout(60_000), headers: { Accept: 'application/vnd.github+json' } })
            if (r.status === 404) return null
            if (!r.ok) throw new Error(String(r.status))
            return (await r.json()) as { tree: { path: string; sha: string }[] }
          }
          try {
            const box = (await get('master'))?.tree.find((t) => t.path === 'Named_Boxarts')
            if (!box && !names) return null
            if (box) names = (await get(box.sha))!.tree.filter((t) => /\.png$/i.test(t.path)).map((t) => t.path.slice(0, -4))
            await writeAtomic(file, JSON.stringify({ at: Date.now(), names }))
          } catch (e) { if (!names) throw e }
        }
        const by = new Map<string, string[]>()
        for (const n of names!) { const k = titleKey(cleanName(n).title); by.set(k, [...(by.get(k) ?? []), n]) }
        return by
      })()
      this.listings.set(repo, p)
      p.catch(() => { setTimeout(() => this.listings.delete(repo), 10 * 60_000).unref() })
    }
    return p.catch(() => undefined)
  }
}

const LISTS = [
  'https://raw.githubusercontent.com/libretro/FBNeo/master/dats/FinalBurn%20Neo%20(ClrMame%20Pro%20XML%2C%20Arcade%20only).dat',
  'https://raw.githubusercontent.com/libretro/mame2003-plus-libretro/master/metadata/mame2003-plus.xml',
]
export function parseArcade(xml: string, into: Map<string, ArcadeName> = new Map()) {
  for (const m of xml.matchAll(/<(?:game|machine)\s([^>]*)>\s*(?:<comment>[^<]*<\/comment>\s*)?<description>([^<]*)</g)) {
    const at = m[1]!, name = /\bname="([^"]+)"/.exec(at)?.[1]
    if (!name || into.has(name)) continue
    const title = m[2]!.replace(/&amp;/g, '&').replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    into.set(name, { title, skip: /\b(isbios|isdevice)="yes"|\brunnable="no"/.test(at) || undefined, clone: /\bcloneof="/.test(at) || undefined })
  }
  return into
}

/** "sf2ce" is Street Fighter II: Champion Edition. The lists are large, so they are only fetched for people with arcade games. */
export class ArcadeNames {
  private map?: Map<string, ArcadeName>
  private have = 0
  constructor(private dir: string, private fetch: Fetch) {}
  private get file() { return path.join(this.dir, 'arcade.json') }

  async for(short: string[]): Promise<Map<string, ArcadeName>> {
    if (!this.map) {
      const j = await readJson<{ have: number; games: Record<string, ArcadeName> }>(this.file)
      this.map = new Map(Object.entries(j?.games ?? {}))
      this.have = j?.have ?? 0
    }
    while (this.have < LISTS.length && short.some((n) => !this.map!.has(n.toLowerCase()))) {
      try {
        const r = await this.fetch(LISTS[this.have]!, { signal: AbortSignal.timeout(120_000) })
        if (!r.ok) break
        parseArcade(await r.text(), this.map)
        this.have++
        await writeAtomic(this.file, JSON.stringify({ have: this.have, games: Object.fromEntries(this.map) }))
      } catch { break }
    }
    return this.map
  }
}
