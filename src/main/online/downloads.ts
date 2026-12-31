import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AccountId, DownloadView } from '../../shared/types'
import { errorText } from '../../shared/util'
import { readJson, writeAtomic } from '../fsx'
import type { Meterable, Own, Target } from './types'

export interface Job {
  /** The game's id in the library. */
  game: string
  store: AccountId | 'mystore'
  ref: string
  title: string
  kind: 'install' | 'update' | 'repair'
  base: string
  dir?: string
  target: Target
  /** Which edition of the game, where a store has several. */
  choice?: string
  more?: { skip?: string[]; show?: boolean }
  /** The store's own app comes along, because the game needs it to start. */
  helper?: boolean
  status: 'waiting' | 'running' | 'paused' | 'failed' | 'done'
  message?: string
  share?: number
  total?: number
  disk?: number
  /** The folder that this download made. Empty: it was there before, so it isn't ours to delete. */
  made?: string
}

export interface DownloadHost {
  file: string
  changed(): void
  /** Does the whole job. Throws "stopped" when the signal ended it. */
  work(j: Job, signal: AbortSignal, tell: (m: Meterable) => void): Promise<Own | string>
  finished(j: Job, r: Own | string): Promise<void>
  /** The person doesn't want it any more: clean up what is there. */
  dropped(j: Job): Promise<void>
  /** Paused: some stores have to be told. */
  paused(j: Job): Promise<void>
}

/** The person has to do something first. That isn't a failure: the download waits. */
export class YourTurn extends Error {}
/** Something else takes over from here, so the download goes off the list. */
export class HandedOver extends Error {}

type Why = 'pause' | 'cancel' | 'quit' | 'stuck'
const STUCK = 12 * 60_000
/** These have their own pace, or wait for the person to click through a setup. */
const PATIENT = ['steam', 'battlenet', 'xbox', 'rockstar', 'riot', 'mystore']

/** One download after the other. What isn't finished goes on at the next start. */
export class Downloads {
  jobs: Job[] = []
  private now: { job: Job; stop: AbortController; meter: Meterable; why?: Why; over: Promise<void> } | null = null
  private closing = false

  constructor(private h: DownloadHost) {}

  async init() {
    for (const j of (await readJson<Job[]>(this.h.file)) ?? []) this.jobs.push({ ...j, status: j.status === 'running' ? 'waiting' : j.status, message: j.status === 'failed' || j.status === 'paused' ? j.message : undefined })
    this.jobs = this.jobs.filter((j) => j.status !== 'done')
  }
  private save() { return writeAtomic(this.h.file, JSON.stringify(this.jobs, null, 1)).catch(() => {}) }
  get busy() { return !!this.now }
  of(game: string) { return this.jobs.find((j) => j.game === game && j.status !== 'done') }

  view(): DownloadView[] {
    return this.jobs.map((j) => {
      const m = this.now?.job === j ? this.now.meter : {}
      return { gameId: j.game, title: j.title, from: j.store, kind: j.kind, status: j.status, dir: j.dir ?? j.base, message: m.note ?? j.message, share: m.share ?? j.share, done: m.got, total: m.total ?? j.total, speed: m.speed, left: m.left }
    })
  }

  async add(j: Omit<Job, 'status'>) {
    const old = this.jobs.find((x) => x.game === j.game)
    if (old && ['waiting', 'running'].includes(old.status)) return
    this.jobs = [...this.jobs.filter((x) => x.game !== j.game), { ...j, status: 'waiting' }]
    await this.save()
    this.h.changed()
    void this.next()
  }

  resume() { this.closing = false; void this.next() }

  /** After the PC slept: whatever was cut off goes on by itself. */
  woke() {
    const now = Date.now()
    for (const j of this.jobs) if (j.status === 'failed' && now - (this.failedAt.get(j) ?? 0) < 3 * 60_000) j.status = 'waiting'
    if (this.now && !PATIENT.includes(this.now.job.store)) { this.now.why ??= 'quit'; this.now.stop.abort() } else void this.next()
  }
  private failedAt = new WeakMap<Job, number>()

  private async next() {
    if (this.now || this.closing) return
    const job = this.jobs.find((j) => j.status === 'waiting')
    if (!job) return
    let over!: () => void
    const now = (this.now = { job, stop: new AbortController(), meter: { share: job.share } as Meterable, over: new Promise<void>((ok) => { over = ok }), why: undefined as Why | undefined })
    job.status = 'running'
    job.message = undefined
    this.h.changed()
    // A helper that lost its connection for good can wait forever.
    let moved = Date.now(), last = ''
    const watch = setInterval(() => { if (!PATIENT.includes(job.store) && Date.now() - moved > STUCK) { now.why = 'stuck'; now.stop.abort() } }, 20_000)
    try {
      const own = await this.h.work(job, now.stop.signal, (m) => { Object.assign(now.meter, m); const s = `${now.meter.share}/${now.meter.got}/${now.meter.note}`; if (s !== last) { last = s; moved = Date.now() } if (m.folder && job.made === undefined) { job.made = existsSync(m.folder) ? '' : m.folder; void this.save() } if (m.share !== undefined) job.share = m.share; if (m.total) job.total = m.total; this.h.changed() })
      now.meter = { note: 'Finishing' }
      this.h.changed()
      await this.h.finished(job, own)
      job.status = 'done'
      job.share = 1
    } catch (e) {
      if (now.why === 'cancel') await this.h.dropped(job).catch(() => {})
      else if (e instanceof HandedOver) now.why = 'cancel'
      else if (now.why === 'quit') job.status = 'waiting'
      else if (now.why === 'pause') job.status = 'paused'
      else if (e instanceof YourTurn) { job.status = 'paused'; job.message = e.message }
      else { this.failedAt.set(job, Date.now()); job.status = 'failed'; job.message = now.why === 'stuck' ? 'The download stood still for a while. Try again: it goes on where it was.' : errorText(e) }
    } finally {
      clearInterval(watch)
      if (now.why === 'cancel') this.jobs = this.jobs.filter((x) => x !== job)
      this.now = null
      await this.save()
      over()
      this.h.changed()
      void this.next()
    }
  }

  /** What happens after the download itself, for example that Visual C++ is installed. */
  note(j: Job, note: string) { if (this.now?.job === j) { this.now.meter = { note }; this.h.changed() } }

  async act(game: string, what: 'pause' | 'resume' | 'cancel' | 'first' | 'clear') {
    const j = this.jobs.find((x) => x.game === game), on = this.now?.job === j ? this.now : null
    if (!j) return
    if (what === 'clear') { if (['done', 'failed'].includes(j.status)) this.jobs = this.jobs.filter((x) => x !== j) } else if (what === 'resume') { if (['paused', 'failed'].includes(j.status)) j.status = 'waiting' } else if (what === 'first') { this.jobs = [j, ...this.jobs.filter((x) => x !== j)] } else if (on) {
      on.why = what
      on.meter.note = what === 'pause' ? 'Pausing' : 'Stopping'
      this.h.changed()
      on.stop.abort()
      await on.over
      if (what === 'pause') await this.h.paused(j).catch(() => {})
    } else if (what === 'pause') { if (j.status === 'waiting') j.status = 'paused' } else { this.jobs = this.jobs.filter((x) => x !== j); if (j.status !== 'done') await this.h.dropped(j).catch(() => {}) }
    await this.save()
    this.h.changed()
    void this.next()
  }

  /** Stops cleanly; the rest is fetched after the next start. */
  async close() {
    this.closing = true
    if (this.now) { this.now.why ??= 'quit'; this.now.stop.abort(); await Promise.race([this.now.over, new Promise((r) => setTimeout(r, 9000))]) }
    await this.save()
  }
}

/** Free space where a folder is, or will be. */
export async function freeSpace(dir: string): Promise<number | undefined> {
  for (let d = dir; ; d = path.dirname(d)) {
    const s = await fs.statfs(d).catch(() => null)
    if (s) return s.bavail * s.bsize
    if (path.dirname(d) === d) return undefined
  }
}
