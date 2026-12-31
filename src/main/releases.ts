import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { Fetch } from './saves/manifest'

export interface Release { version: string; tag: string; notes: string; file: string; url: string; sha256?: string; size?: number; page: string; /** Every version that the page lists, the newest first, also those before this one. */ all?: Change[] }
export interface Change { version: string; notes: string; at?: number }

/** "2.04" < "2.05" < "2.10": number by number. */
export function compareVersions(a: string, b: string): number {
  const x = (a.match(/\d+/g) ?? []).map(Number), y = (b.match(/\d+/g) ?? []).map(Number)
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0)
  return 0
}

const entities = (s: string) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) => {
  if (e[0] === '#') return String.fromCodePoint(e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
  return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' } as Record<string, string>)[e] ?? m
})

/** What is new between two versions, the newest first. A version without a description is left out, unless it is the only one. */
export function changesSince(r: Release, from: string): Change[] {
  const seen = new Set<string>(), all = (r.all ?? [{ version: r.version, notes: r.notes }]).filter((c) => compareVersions(c.version, from) > 0 && compareVersions(c.version, r.version) <= 0 && !seen.has(c.version) && !!seen.add(c.version)).sort((a, b) => compareVersions(b.version, a.version))
  const told = all.filter((c) => c.notes.trim())
  return told.length ? told : all.slice(0, 1)
}

/** The release feed holds notes as HTML; turn the parts release notes use back into Markdown. */
export function htmlToNotes(html: string): string {
  return entities(html.replace(/<li[^>]*>/gi, '\n- ').replace(/<h[1-6][^>]*>/gi, '\n\n## ').replace(/<\/?(strong|b)>/gi, '**').replace(/<\/?code>/gi, '`').replace(/<(br|\/p|\/h[1-6]|\/ul|\/ol)[^>]*>/gi, '\n').replace(/<[^>]+>/g, '')).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * Finds the newest release that has the wanted file, the way the Reborn mods do it: GitHub's API first, and the
 * release feed when the API can't be used (it allows 60 questions an hour per internet address).
 */
export class Releases {
  private cache = new Map<string, { at: number; r: Release | null }>()
  constructor(private fetch: Fetch) {}

  async newest(repo: string, file: (version: string) => string, match: RegExp, fresh = false): Promise<Release | null> {
    const hit = this.cache.get(repo)
    if (hit && !fresh && Date.now() - hit.at < 30 * 60_000) return hit.r
    let r: Release | null
    try { r = await this.fromApi(repo, match) } catch { r = await this.fromFeed(repo, file) }
    this.cache.set(repo, { at: Date.now(), r })
    return r
  }

  private async fromApi(repo: string, match: RegExp): Promise<Release | null> {
    const res = await this.fetch(`https://api.github.com/repos/${repo}/releases?per_page=100`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Reborn-Game-Launcher' }, signal: AbortSignal.timeout(20_000) })
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`)
    let best: Release | null = null
    const all: Change[] = []
    for (const x of (await res.json()) as any[]) {
      if (x.draft || x.prerelease) continue
      const a = (x.assets ?? []).find((y: any) => match.test(y.name))
      const version = /(\d+(?:\.\d+)+)/.exec(x.tag_name)?.[1]
      if (version) all.push({ version, notes: String(x.body ?? '').replace(/\r\n/g, '\n').trim(), at: Date.parse(x.published_at) || undefined })
      if (!a || !version || (best && compareVersions(version, best.version) <= 0)) continue
      best = { version, tag: x.tag_name, notes: String(x.body ?? '').replace(/\r\n/g, '\n').trim(), file: a.name, url: a.browser_download_url, sha256: /^sha256:([0-9a-f]{64})$/i.exec(a.digest ?? '')?.[1]?.toLowerCase(), size: a.size, page: x.html_url }
    }
    return best && { ...(best as Release), all }
  }

  private async fromFeed(repo: string, file: (version: string) => string): Promise<Release | null> {
    const res = await this.fetch(`https://github.com/${repo}/releases.atom`, { signal: AbortSignal.timeout(20_000) })
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`)
    let best: Release | null = null
    const all: Change[] = []
    for (const e of (await res.text()).split('<entry>').slice(1)) {
      const tag = /\/releases\/tag\/([^"<]+)"/.exec(e)?.[1]
      const version = tag && /(\d+(?:\.\d+)+)/.exec(tag)?.[1]
      // The feed doesn't mark test versions, so go by the name.
      if (!tag || !version || /alpha|beta|rc|pre|test|nightly/i.test(tag)) continue
      const notes = htmlToNotes(entities(/<content[^>]*>([\s\S]*?)<\/content>/.exec(e)?.[1] ?? ''))
      all.push({ version, notes, at: Date.parse(/<updated>([^<]+)</.exec(e)?.[1] ?? '') || undefined })
      if (best && compareVersions(version, best.version) <= 0) continue
      const name = file(version)
      best = { version, tag: decodeURIComponent(tag), notes, file: name, url: `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(name)}`, page: `https://github.com/${repo}/releases/tag/${tag}` }
    }
    return best && { ...(best as Release), all }
  }

  async download(r: Release, to: string, onShare: (n: number) => void, signal?: AbortSignal): Promise<void> {
    const res = await this.fetch(r.url, signal ? { signal } : undefined)
    if (res.status === 404) throw new Error('GitHub doesn’t have this download any more.')
    if (!res.ok || !res.body) throw new Error('The download didn’t work. Check your internet connection and try again.')
    const total = Number(res.headers.get('content-length')) || r.size || 0
    const sha = createHash('sha256')
    let got = 0
    const meter = new Transform({ transform(c, _, cb) { got += c.length; sha.update(c); if (total) onShare(Math.min(1, got / total)); cb(null, c) } })
    await fs.mkdir(path.dirname(to), { recursive: true })
    await pipeline(Readable.fromWeb(res.body as any), meter, createWriteStream(to), { signal })
    if (r.sha256 && sha.digest('hex') !== r.sha256) { await fs.rm(to, { force: true }); throw new Error('The download arrived damaged. Try again.') }
  }
}
