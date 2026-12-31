import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { list, writeAtomic } from './fsx'
import type { Fetch } from './saves/manifest'

/** Only pictures of the services that the launcher shows: friends, achievements and artwork. */
const HOSTS = /(^|\.)(steamstatic\.com|akamaihd\.net|gog\.com|gog-statics\.com|epicgames\.com|unrealengine\.com|epicgamescdn\.com|retroachievements\.org|xboxlive\.com|xboxservices\.com|microsoft\.com|ea\.com|origin\.com|ubi\.com|ubisoft\.com|akamaized\.net|gjcdn\.net|gravatar\.com|itch\.zone|rsg\.sc|rockstargames\.com|blizzard\.com|battle\.net|worldofwarcraft\.com|communitydragon\.org|steamgriddb\.com|igdb\.com|screenscraper\.fr|gametdb\.com|thegamesdb\.net|wikimedia\.org|githubusercontent\.com)$/
const KEEP = 60 * 86_400_000

/** Small pictures from the web, kept so that they are there without a connection too. */
export class WebPictures {
  private busy = new Map<string, Promise<Buffer | null>>()
  private bad = new Map<string, number>()
  /** `other`: pictures that need more than their address. Undefined: this one doesn't. */
  constructor(private dir: string, private fetch: Fetch, private other?: (url: string) => Promise<Buffer | null> | string | undefined) { setTimeout(() => void this.tidy(), 60_000).unref?.() }

  async get(url: string): Promise<{ data: Buffer; type: string } | null> {
    let u: URL
    try { u = new URL(url) } catch { return null }
    if (u.protocol !== 'https:' || !HOSTS.test(u.hostname) || (u.hostname.endsWith('githubusercontent.com') && !u.pathname.startsWith('/libretro-thumbnails/'))) return null
    const file = path.join(this.dir, createHash('sha256').update(url).digest('hex').slice(0, 32))
    let data: Buffer | null = await fs.readFile(file).catch(() => null)
    if (!data) {
      if (Date.now() - (this.bad.get(url) ?? 0) < 10 * 60_000) return null
      let p = this.busy.get(url)
      if (!p) this.busy.set(url, (p = this.load(url, file).finally(() => this.busy.delete(url))))
      data = await p
    }
    return data && { data, type: kind(data) }
  }

  private async load(url: string, file: string): Promise<Buffer | null> {
    try {
      const o = this.other?.(url), at = typeof o === 'string' ? o : url
      const get = async () => { const r = await this.fetch(at, { signal: AbortSignal.timeout(20_000) }); return r.ok ? Buffer.from(await r.arrayBuffer()) : null }
      const b = o && typeof o !== 'string' ? await o : await get()
      if (b && b.length < 3_000_000 && kind(b) !== 'application/octet-stream') { await writeAtomic(file, b); return b }
    } catch { /* noted below */ }
    this.bad.set(url, Date.now())
    return null
  }

  private async tidy() {
    for (const f of await list(this.dir)) { const p = path.join(this.dir, f.name), s = await fs.stat(p).catch(() => null); if (s && Date.now() - s.mtimeMs > KEEP) await fs.rm(p, { force: true }).catch(() => {}) }
  }
}

export function kind(b: Buffer): string {
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg'
  if (b.toString('latin1', 1, 4) === 'PNG') return 'image/png'
  if (b.toString('latin1', 0, 3) === 'GIF') return 'image/gif'
  if (b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  if (b.toString('latin1', 4, 8) === 'ftyp') return 'image/avif'
  return 'application/octet-stream'
}
