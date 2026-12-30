import { spawn } from 'node:child_process'
import fs, { type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import type { SevenZip } from '../archives'
import type { Fetch } from '../saves/manifest'
import type { Meterable } from './types'
import { HttpError } from './web'

/** Trying again wouldn't help. */
export class Fatal extends Error {}
const MB = 1024 * 1024
const QUIET = 40_000

/** What a full or locked drive means, in plain words. */
export function diskError(e: any): Error | null {
  if (['ENOSPC', 'EDQUOT'].includes(e?.code)) return new Fatal('The drive is full. Make some room, then go on with the download.')
  if (['EACCES', 'EPERM', 'EROFS'].includes(e?.code)) return new Fatal('The launcher may not write in this folder. Close the game if it is open, or pick another folder.')
  if (e?.code === 'EBUSY') return new Fatal('A file of this game is in use. Close the game and its launcher, then try again.')
  if (['ENOENT', 'EIO', 'ENXIO', 'ENODEV'].includes(e?.code)) return new Fatal('The folder can’t be reached any more. Is its drive connected?')
  return null
}

/** Fetches a file, or a part of it. Gives up when nothing comes for a while, so it can be tried again. */
export async function grab(fetch: Fetch, url: string, o: { from?: number; to?: number; signal?: AbortSignal; got?(n: number): void; store: string }): Promise<Buffer> {
  const stop = new AbortController(), part = o.from !== undefined
  let timer = setTimeout(() => stop.abort(), QUIET)
  const over = () => stop.abort()
  if (o.signal?.aborted) over()
  o.signal?.addEventListener('abort', over, { once: true })
  try {
    const r = await fetch(url, { headers: part ? { Range: `bytes=${o.from}-${o.to}` } : {}, signal: stop.signal, cache: 'no-store' } as RequestInit).catch(() => { throw new HttpError(0, `${o.store} can’t be reached right now.`) })
    if (!r.ok || !r.body) { await r.body?.cancel().catch(() => {}); throw new HttpError(r.status, `${o.store} answered with an error (${r.status}).`) }
    if (part && r.status !== 206) { await r.body.cancel().catch(() => {}); throw new Fatal(`${o.store} sent something that the launcher doesn’t understand.`) }
    const want = part ? o.to! - o.from! + 1 : undefined, bits: Uint8Array[] = []
    let n = 0
    try {
      for await (const c of r.body as any as AsyncIterable<Uint8Array>) {
        clearTimeout(timer)
        timer = setTimeout(over, QUIET)
        bits.push(c)
        n += c.length
        o.got?.(c.length)
        if (want !== undefined && n > want) throw new Fatal(`${o.store} sent more than was asked for.`)
      }
    } catch (e) { if (e instanceof Fatal) throw e; throw new HttpError(0, `The connection to ${o.store} was lost.`) }
    if (want !== undefined && n !== want) throw new HttpError(0, `The connection to ${o.store} was lost.`)
    return Buffer.concat(bits, n)
  } finally { clearTimeout(timer); o.signal?.removeEventListener('abort', over); if (o.signal?.aborted) stop.abort() }
}

/** Adds up what came in and tells how fast it is. */
export class Gauge {
  private marks: { at: number; got: number }[] = []
  private told = 0
  constructor(readonly total: number, public got: number, private tell: (m: Meterable) => void) { this.show(true) }
  add(n: number) { this.got += n; this.show() }
  /** `n` bytes have to be fetched again. */
  back(n: number) { this.got -= n; for (const m of this.marks) m.got -= n }
  show(now = false) {
    const t = Date.now()
    if (!now && t - this.told < 400) return
    this.told = t
    this.marks.push({ at: t, got: this.got })
    while (this.marks.length > 2 && t - this.marks[0]!.at > 8000) this.marks.shift()
    const a = this.marks[0]!, speed = t - a.at > 700 ? Math.max(0, Math.round(((this.got - a.got) * 1000) / (t - a.at))) : undefined
    this.tell({ got: Math.max(0, this.got), total: this.total, share: this.total ? Math.min(1, Math.max(0, this.got / this.total)) : undefined, speed, left: speed && speed > 1000 ? Math.round(Math.max(0, this.total - this.got) / speed) : undefined, note: undefined })
  }
}

/**
 * Works through many small jobs, several at a time. What fails because of the connection is tried again,
 * with longer and longer breaks. A broken drive or a wrong answer ends everything at once.
 */
export async function crew<T>(todo: readonly T[], o: { at: number; signal: AbortSignal; gauge?: Gauge; one(x: T, got: (n: number) => void, signal: AbortSignal): Promise<void>; patience?: number; pause?: number }) {
  const stop = new AbortController(), pause = o.pause ?? 1000, patience = o.patience ?? 6 * 60_000
  const halt = () => stop.abort()
  if (o.signal.aborted) throw new Error('stopped')
  o.signal.addEventListener('abort', halt, { once: true })
  let next = 0, good = Date.now(), failure: unknown
  const nap = (ms: number) => new Promise<void>((ok) => { if (stop.signal.aborted) return ok(); const t = setTimeout(done, ms); function done() { clearTimeout(t); stop.signal.removeEventListener('abort', done); ok() } stop.signal.addEventListener('abort', done) })
  const hand = async () => {
    while (next < todo.length && !stop.signal.aborted) {
      const x = todo[next++]!
      for (let tries = 0; ; tries++) {
        let mine = 0
        try { await o.one(x, (n) => { mine += n; o.gauge?.add(n) }, stop.signal); good = Date.now(); break } catch (e) {
          if (stop.signal.aborted) return
          o.gauge?.back(mine)
          const disk = diskError(e)
          if (disk || e instanceof Fatal || (tries >= 5 && Date.now() - good > patience) || tries >= 40) { failure ??= disk ?? e; halt(); return }
          await nap(Math.min(30_000, pause * 2 ** Math.min(tries, 5)) * (0.7 + Math.random() * 0.6))
          if (stop.signal.aborted) return
        }
      }
    }
  }
  try { await Promise.all(Array.from({ length: Math.min(o.at, todo.length) }, hand)) } finally { o.signal.removeEventListener('abort', halt) }
  if (o.signal.aborted) throw new Error('stopped')
  if (failure) throw failure
  o.gauge?.show(true)
}

/** Keeps files open while parts of them arrive, but never too many. Opening one again and again makes virus scanners read it each time. */
export class Files {
  private open = new Map<string, { h: Promise<FileHandle>; users: number }>()
  constructor(private most = 48) {}

  /** `size`: how large the file will be. It gets that size at once, so there are no gaps to fill later. */
  async write(file: string, data: Uint8Array, at: number, size?: number) {
    let f = this.open.get(file)
    if (!f) {
      f = { users: 0, h: (async () => {
        await fs.mkdir(path.dirname(file), { recursive: true })
        const h = await fs.open(file, 'r+').catch((e) => { if (e.code === 'ENOENT') return fs.open(file, 'w+'); throw e })
        if (size !== undefined && (await h.stat()).size !== size) await h.truncate(size)
        return h
      })() }
      f.h.catch(() => this.open.delete(file))
      this.open.set(file, f)
    }
    f.users++
    try { const h = await f.h; for (let n = 0; n < data.length; ) n += (await h.write(data, n, data.length - n, at + n)).bytesWritten } finally { f.users-- }
    if (this.open.size > this.most) for (const [k, v] of this.open) if (!v.users && k !== file) { await this.close(k); break }
  }
  async close(file?: string) {
    for (const [k, v] of file ? [...this.open].filter(([k]) => k === file) : [...this.open]) { this.open.delete(k); await v.h.then((h) => h.close(), () => {}) }
  }
}

/** Remembers which parts are done, so a download goes on where it was. Starts over when `what` is another version. */
export class Journal {
  private done = new Set<string>()
  private lines: string[] = []
  private timer: NodeJS.Timeout | undefined
  private last: Promise<unknown> = Promise.resolve()
  private constructor(private file: string) {}

  static async open(file: string, what: string): Promise<Journal> {
    const j = new Journal(file), [first, ...rows] = (await fs.readFile(file, 'utf8').catch(() => '')).split('\n')
    if (first === what) { rows.pop(); for (const r of rows) if (r.startsWith('!')) j.done.delete(r.slice(1)); else j.done.add(r) } else { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, `${what}\n`) }
    return j
  }
  has(k: string) { return this.done.has(k) }
  get size() { return this.done.size }
  add(k: string) { this.done.add(k); this.note(k) }
  forget(k: string) { if (this.done.delete(k)) this.note(`!${k}`) }
  private note(line: string) { this.lines.push(line); this.timer ??= setTimeout(() => void this.flush(), 1500) }
  flush() {
    clearTimeout(this.timer)
    this.timer = undefined
    const t = this.lines.splice(0)
    if (t.length) this.last = this.last.then(() => fs.appendFile(this.file, t.map((x) => `${x}\n`).join(''))).catch(() => {})
    return this.last
  }
  async drop() { clearTimeout(this.timer); this.lines = []; await this.last; await fs.rm(this.file, { force: true }) }
}

/** A path from a store's list, made safe: nothing may land outside the game's folder. */
export function safeJoin(dir: string, name: string): string {
  const parts = name.split(/[\\/]+/).filter((p) => p && p !== '.')
  if (!parts.length || /^[a-z]:|^[\\/]{2}/i.test(name) || parts.some((p) => p === '..' || /[<>:"|?*\0-\x1f]/.test(p) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p))) throw new Fatal('The store’s list of files has a name in it that can’t be right, so nothing was downloaded.')
  return path.join(dir, ...parts)
}
export { MB }

/**
 * Fetches one large file straight onto the drive, and goes on where it stopped. `link` is asked again before every try,
 * because the addresses that stores hand out only work for a while.
 */
export async function toDisk(fetch: Fetch, link: () => Promise<string | { url: string; headers: Record<string, string> }>, file: string, o: { store: string; signal: AbortSignal; gauge: Gauge; size?: number; patience?: number; pause?: number }): Promise<void> {
  const part = `${file}.part`, patience = o.patience ?? 6 * 60_000
  if (await fs.stat(file).then((s) => s.isFile(), () => false)) { o.gauge.add((await fs.stat(file)).size); return }
  await fs.mkdir(path.dirname(file), { recursive: true }).catch((e) => { throw diskError(e) ?? e })
  let have = (await fs.stat(part).catch(() => ({ size: 0 }))).size, good = Date.now()
  o.gauge.add(have)
  for (let tries = 0; ; tries++) {
    if (o.signal.aborted) throw new Error('stopped')
    const stop = new AbortController(), over = () => stop.abort()
    o.signal.addEventListener('abort', over, { once: true })
    let timer = setTimeout(over, QUIET), h: FileHandle | undefined
    try {
      const to = await link(), { url, headers } = typeof to === 'string' ? { url: to, headers: {} } : to
      const r = await fetch(url, { headers: { ...headers, ...(have ? { Range: `bytes=${have}-` } : {}) }, signal: stop.signal, cache: 'no-store' } as RequestInit).catch(() => { throw new HttpError(0, `${o.store} can’t be reached right now.`) })
      if (r.status === 416 && have) { await r.body?.cancel().catch(() => {}); if (o.size === undefined || o.size === have) break; o.gauge.back(have); have = 0; await fs.rm(part, { force: true }); continue }
      if (!r.ok || !r.body) { await r.body?.cancel().catch(() => {}); throw new HttpError(r.status, `${o.store} answered with an error (${r.status}).`) }
      if (/^text\/html/i.test(r.headers.get('content-type') ?? '')) { await r.body.cancel().catch(() => {}); throw new Fatal(`${o.store} sent a page instead of the file. Try again later.`) }
      // A server that doesn't know parts starts over.
      if (have && r.status !== 206) { o.gauge.back(have); have = 0 }
      const rest = Number(r.headers.get('content-length')) || undefined, whole = rest !== undefined && !r.headers.get('content-encoding') ? have + rest : undefined
      h = await fs.open(part, have ? 'a' : 'w')
      try {
        for await (const c of r.body as any as AsyncIterable<Uint8Array>) {
          clearTimeout(timer)
          timer = setTimeout(over, QUIET)
          for (let n = 0; n < c.length; ) n += (await h.write(c, n, c.length - n)).bytesWritten
          have += c.length
          o.gauge.add(c.length)
          good = Date.now()
          tries = 0
        }
      } catch (e) { throw diskError(e) ?? new HttpError(0, `The connection to ${o.store} was lost.`) }
      if (whole !== undefined && have !== whole) throw new HttpError(0, `The connection to ${o.store} was lost.`)
      break
    } catch (e) {
      if (o.signal.aborted) throw new Error('stopped')
      const disk = diskError(e), http = e instanceof HttpError ? e : null
      if (disk || !http || [401, 403, 404, 410].includes(http.status) && tries >= 2 || Date.now() - good > patience || tries >= 40) throw disk ?? e
      await new Promise<void>((ok) => { const t = setTimeout(ok, Math.min(30_000, (o.pause ?? 1000) * 2 ** Math.min(tries, 5))); o.signal.addEventListener('abort', () => { clearTimeout(t); ok() }, { once: true }) })
    } finally { clearTimeout(timer); o.signal.removeEventListener('abort', over); await h?.close() }
  }
  o.gauge.show(true)
  await fs.rename(part, file).catch((e) => { throw diskError(e) ?? e })
}

/** Unpacks an archive, also a tar inside of another one. On Linux tar does its own, which keeps links and what may run. */
export async function unpackAll(seven: SevenZip, file: string, dir: string, onShare?: (n: number) => void, signal?: AbortSignal) {
  if (/\.(tar|tgz|txz|tbz2?|tar\.(gz|xz|bz2|zst))$/i.test(file)) {
    await fs.mkdir(dir, { recursive: true })
    if (process.platform === 'linux') {
      const code = await new Promise<number>((ok) => { const p = spawn('tar', ['-xf', file, '-C', dir, '--no-same-owner'], { stdio: 'ignore', signal }); p.once('error', () => ok(-1)); p.once('close', (c) => ok(c ?? 1)) })
      if (signal?.aborted) throw new Error('stopped')
      if (code === 0) return
    }
    if (!/\.tar$/i.test(file)) {
      const between = `${dir}.tar-only`
      try {
        await seven.unpack(file, between, '', (n) => onShare?.(n / 2), signal)
        const [tar] = await fs.readdir(between)
        if (!tar) throw new Error('This file can’t be opened. It may be damaged or incomplete.')
        await seven.unpack(path.join(between, tar), dir, '', (n) => onShare?.(0.5 + n / 2), signal)
      } finally { await fs.rm(between, { recursive: true, force: true }) }
      return
    }
  }
  await seven.unpack(file, dir, '', onShare, signal)
}
