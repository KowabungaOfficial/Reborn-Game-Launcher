import { bareUid } from '../stores/windows'
import path from 'node:path'
import fs from 'node:fs/promises'
import type { Game } from '../../shared/types'
import { slugify } from '../../shared/util'
import type { Cloud } from '../cloud/types'
import { list, readJson, readText, writeAtomic } from '../fsx'

/** Where the hours lie in the cloud. No game's save folder starts with a line. */
const FOLDER = '_hours'
interface Row { t: string; m: number; last?: number }
interface DeviceHours {
  v: 1
  device: { id: string; name: string }
  /** Counted by the launcher on this PC. */
  games: Record<string, Row>
  /** What stores and other launchers said last. It covers all PCs already, so it isn't added up. */
  told?: Record<string, Row>
  /** The latest sessions: game, start in minutes since 1970, length. */ log: [string, number, number][]
}
type Counted = Pick<Game, 'source' | 'sourceId' | 'title' | 'emu' | 'playedMinutes' | 'lastPlayed' | 'customTitle'>

const HEROIC: Record<string, string> = { legendary: 'epic', gog: 'gog', nile: 'amazon' }
/** The same game has the same key on every PC, however it was installed. */
export function hourKey(g: Pick<Game, 'source' | 'sourceId' | 'title' | 'emu'>): string {
  if (g.emu) return `emu:${g.emu.system}/${g.emu.saveName}`
  const id = g.sourceId.replace(/@[0-9a-f]{6}$/, '')
  if (g.source === 'battlenet') return `battlenet:${bareUid(id)}`
  if (g.source === 'gog-offline' && /^\d+$/.test(id)) return `gog:${id}`
  if (g.source === 'heroic') { const [r, ...x] = id.split('/'); return HEROIC[r!] ? `${HEROIC[r!]}:${x.join('/')}` : `title:${slugify(g.title)}` }
  return ['steam', 'epic', 'gog', 'amazon', 'xbox', 'ubisoft'].includes(g.source) ? `${g.source}:${id}` : `title:${slugify(g.title)}`
}

/**
 * How long each game was played. Every PC writes only its own file, and the sum of all files counts,
 * so two PCs can't overwrite each other's hours, and a new PC gets everything back from the cloud.
 */
export class Hours {
  private mine: DeviceHours
  private others = new Map<string, DeviceHours>()
  private cloud: Cloud | null = null
  private queue: Promise<unknown> = Promise.resolve()
  error?: string
  synced?: number

  constructor(private dir: string, private device: { id: string; name: string }, private changed: () => void, private games: () => Iterable<Counted> = () => []) { this.mine = { v: 1, device, games: {}, log: [] } }
  private file(id: string) { return path.join(this.dir, `${id}.json`) }

  async init(games: Iterable<Game>) {
    for (const f of await list(this.dir)) {
      const j = f.name.endsWith('.json') ? await readJson<DeviceHours>(path.join(this.dir, f.name)) : null
      if (j?.v !== 1 || !j.games || !/^[\w-]+$/.test(j.device?.id ?? '')) continue
      if (j.device.id === this.device.id) this.mine = { ...j, device: this.device, log: j.log ?? [] }
      else this.others.set(j.device.id, j)
    }
    if (await readJson(this.file(this.device.id))) return
    // The first start with this file: what was counted until now becomes this PC's hours.
    if (!this.others.size) for (const g of games) if (g.trackedMinutes > 0) this.mine.games[hourKey(g)] = { t: g.title, m: Math.round(g.trackedMinutes * 10) / 10, last: g.trackedLast }
    await this.save()
  }
  /** Keeps what the stores say, so that it is still there after signing out or on a new PC. */
  private note() {
    const told = (this.mine.told ??= {})
    for (const g of this.games()) if (g.playedMinutes) { const k = hourKey(g), r = told[k]; if ((r?.m ?? 0) < g.playedMinutes) told[k] = { t: g.customTitle || g.title, m: g.playedMinutes, last: g.lastPlayed } }
  }
  private save() { return writeAtomic(this.file(this.device.id), JSON.stringify(this.mine)) }

  async add(g: Pick<Game, 'source' | 'sourceId' | 'title' | 'emu'>, start: number, minutes: number) {
    const k = hourKey(g), r = (this.mine.games[k] ??= { t: g.title, m: 0 })
    r.t = g.title
    r.m = Math.round((r.m + minutes) * 10) / 10
    r.last = start + minutes * 60_000
    if (minutes >= 1) this.mine.log = [...this.mine.log, [k, Math.round(start / 60_000), Math.round(minutes)] as [string, number, number]].slice(-3000)
    await this.save()
    void this.sync()
  }

  private get all() { return [this.mine, ...this.others.values()] }
  of(g: Pick<Game, 'source' | 'sourceId' | 'title' | 'emu'>): { minutes: number; last?: number } {
    const k = hourKey(g)
    let minutes = 0, last = 0
    for (const d of this.all) { const r = d.games[k]; if (r) { minutes += r.m; last = Math.max(last, r.last ?? 0) } }
    for (const d of this.all) { const r = d.told?.[k]; if (r) { minutes = Math.max(minutes, r.m); last = Math.max(last, r.last ?? 0) } }
    return { minutes, last: last || undefined }
  }
  /** Minutes per day since `from`, over all PCs. */
  days(from: number): { key: string; at: number; minutes: number }[] {
    return this.all.flatMap((d) => d.log.filter(([, at]) => at * 60_000 >= from).map(([key, at, minutes]) => ({ key, at: at * 60_000, minutes })))
  }
  /** Everything that was played somewhere, also what isn't in this library. */
  everything(): Map<string, { title: string; minutes: number }> {
    const out = new Map<string, { title: string; minutes: number }>()
    for (const d of this.all) for (const [k, r] of Object.entries(d.games)) { const o = out.get(k); out.set(k, { title: o?.title ?? r.t, minutes: (o?.minutes ?? 0) + r.m }) }
    for (const d of this.all) for (const [k, r] of Object.entries(d.told ?? {})) { const o = out.get(k); if (r.m > (o?.minutes ?? 0)) out.set(k, { title: o?.title ?? r.t, minutes: r.m }) }
    return out
  }
  /** PCs that something was played on. */
  get devices() { return this.all.filter((d) => d === this.mine || Object.keys(d.games).length).length }

  setCloud(c: Cloud | null) { this.cloud = c; this.error = undefined; if (c) void this.sync() }

  /** Sends this PC's hours, and fetches those of the others. */
  sync(): Promise<void> {
    const go = async () => {
      const c = this.cloud
      if (!c) return
      try {
        const there = await c.list(FOLDER, false)
        let sent = ''
        for (const f of there) {
          const id = /^([\w-]+)\.json$/.exec(f.path)?.[1]
          if (!id) continue
          const tmp = path.join(this.dir, 'in', `${id}.json`)
          await c.download(`${FOLDER}/${id}.json`, tmp)
          const j = await readJson<DeviceHours>(tmp)
          if (id === this.device.id) sent = (await readText(tmp)) ?? ''
          await fs.rm(tmp, { force: true })
          if (j?.v !== 1 || !j.games) continue
          if (id !== this.device.id) { this.others.set(id, j); await writeAtomic(this.file(id), JSON.stringify(j)); continue }
          // This PC's own file: after losing its data, the cloud still knows more.
          for (const [k, r] of Object.entries(j.games)) if ((this.mine.games[k]?.m ?? 0) < r.m) this.mine.games[k] = r
          for (const [k, r] of Object.entries(j.told ?? {})) if ((this.mine.told?.[k]?.m ?? 0) < r.m) (this.mine.told ??= {})[k] = r
          if (this.mine.log.length < (j.log?.length ?? 0)) { const have = new Set(this.mine.log.map((x) => x.join())); this.mine.log = [...j.log.filter((x) => !have.has(x.join())), ...this.mine.log].sort((a, b) => a[1] - b[1]).slice(-3000) }
        }
        this.note()
        await this.save()
        let text = JSON.stringify(this.mine)
        if (text !== sent.trim()) {
          // Some clouds only notice a change when the size is another one.
          if (Buffer.byteLength(text) === there.find((f) => f.path === `${this.device.id}.json`)?.size) text += '\n'
          const out = path.join(this.dir, 'out', `${this.device.id}.json`)
          await writeAtomic(out, text)
          await c.upload(out, `${FOLDER}/${this.device.id}.json`)
        }
        this.error = undefined
        this.synced = Date.now()
      } catch (e) { this.error = e instanceof Error ? e.message : String(e) }
      this.changed()
    }
    const p = this.queue.then(go, go)
    this.queue = p
    return p
  }
  idle() { return this.queue }
}
