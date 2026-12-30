import fs from 'node:fs/promises'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { exists, readJson, writeAtomic } from '../fsx'
import { findGame, type ManifestGame, type ManifestIndex } from './manifest-index'

const URL_ = 'https://raw.githubusercontent.com/mtkennerly/ludusavi-manifest/data/data/manifest.yaml'
const WEEK = 7 * 24 * 3600_000

export type Fetch = (url: string, init?: any) => Promise<Response>

/**
 * The community list of where games keep their saves (the Ludusavi manifest, built from PCGamingWiki).
 * Downloaded on first start and refreshed weekly.
 */
export class SaveDatabase {
  private index: ManifestIndex | null = null
  private file: string
  private info: string

  constructor(private dir: string, private worker: string, private fetch: Fetch, private url = URL_) {
    this.file = path.join(dir, 'save-locations.json')
    this.info = path.join(dir, 'save-locations.info.json')
  }

  get ready() { return !!this.index }

  async load() {
    this.index = await readJson<ManifestIndex>(this.file)
    return this.ready
  }

  async update(force = false): Promise<boolean> {
    const info = (await readJson(this.info)) ?? {}
    if (!force && this.index && Date.now() - (info.checked ?? 0) < WEEK) return false
    const have = await exists(this.file)
    const res = await this.fetch(this.url, { headers: have && info.etag ? { 'If-None-Match': info.etag } : {} })
    if (res.status === 304) {
      await writeAtomic(this.info, JSON.stringify({ ...info, checked: Date.now() }))
      return false
    }
    if (!res.ok) throw new Error(`The list of save locations could not be downloaded (${res.status}).`)
    const raw = path.join(this.dir, 'save-locations.yaml')
    await fs.mkdir(this.dir, { recursive: true })
    await fs.writeFile(raw, Buffer.from(await res.arrayBuffer()))
    try {
      await new Promise<void>((ok, no) => {
        const w = new Worker(this.worker, { workerData: { input: raw, output: this.file }, resourceLimits: { maxOldGenerationSizeMb: 2048 } })
        w.once('message', () => ok())
        w.once('error', no)
        w.once('exit', (c) => c && no(new Error('The list of save locations could not be read.')))
      })
    } finally {
      await fs.rm(raw, { force: true })
    }
    await writeAtomic(this.info, JSON.stringify({ etag: res.headers.get('etag') ?? undefined, checked: Date.now() }))
    await this.load()
    return true
  }

  find(g: { title: string; source: string; sourceId: string; steamAppId?: string }): ManifestGame | null {
    if (!this.index) return null
    const gogId = g.source === 'gog' || g.source === 'gog-offline' ? g.sourceId : g.source === 'heroic' && g.sourceId.startsWith('gog/') ? g.sourceId.slice(4) : undefined
    return findGame(this.index, { title: g.title, steamAppId: g.steamAppId, gogId })
  }
}
