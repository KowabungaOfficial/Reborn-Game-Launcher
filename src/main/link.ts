import fs from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import type { LinkAsk, LinkChat, LinkDo, LinkLine, LinkNote, LinkState } from '../shared/link'
import { errorText } from '../shared/util'
import { readJson, writeAtomic } from './fsx'

export interface LinkHost {
  /** Decky runs plugins with the person's home folder and nothing else, so it is always the same place there. */
  home: string
  state(): Omit<LinkState, 'v' | 'running'>
  act: Record<LinkDo, (...args: any[]) => unknown>
}
export const linkDir = (home: string) => path.join(home, '.local', 'share', 'reborn-game-launcher')

/**
 * The line to the launcher's plugin in Decky Loader. It is a socket in a folder that only the person can open:
 * nothing listens on the network. What the plugin may do is the short list in `act`.
 */
export class DeckLink {
  readonly dir: string
  private server?: net.Server
  private ends = new Set<net.Socket>()
  private timer?: NodeJS.Timeout
  private sent = ''
  private written = 0
  constructor(private h: LinkHost) { this.dir = linkDir(h.home) }

  get on() { return !!this.server }
  /** Someone listens at the other end. */
  get heard() { return this.ends.size > 0 }

  async start() {
    if (this.server) return
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 })
    await fs.chmod(this.dir, 0o700)
    const at = path.join(this.dir, 'link.sock')
    await fs.rm(at, { force: true })
    const s = net.createServer((c) => this.meet(c))
    await new Promise<void>((ok, no) => { s.once('error', no); s.listen(at, () => ok()) })
    s.on('error', () => {})
    await fs.chmod(at, 0o600)
    this.server = s
    this.changed()
  }

  private meet(c: net.Socket) {
    let buf = ''
    this.ends.add(c)
    c.setEncoding('utf8')
    c.on('error', () => {})
    c.on('close', () => this.ends.delete(c))
    c.on('data', (d: string) => {
      buf += d
      const lines = buf.split('\n')
      buf = lines.pop()!
      if (buf.length > 100_000) return void c.destroy()
      for (const l of lines) if (l.trim()) void this.answer(l).then((a) => a && c.write(`${JSON.stringify(a)}\n`))
    })
    this.tell({ state: this.full(true) }, c)
  }
  private async answer(line: string): Promise<LinkLine | null> {
    let q: LinkAsk
    try { q = JSON.parse(line) } catch { return null }
    const fn = Object.hasOwn(this.h.act, String(q?.do)) ? this.h.act[q.do] : undefined
    if (!fn) return { id: Number(q?.id), ok: false, error: 'The launcher doesn’t know this. Update the plugin or the launcher.' }
    try { return { id: q.id, ok: true, value: (await fn(...(Array.isArray(q.args) ? q.args : []))) ?? null } } catch (e) { return { id: q.id, ok: false, error: errorText(e) } }
  }
  private tell(l: LinkLine, to?: net.Socket) { const t = `${JSON.stringify(l)}\n`; for (const c of to ? [to] : this.ends) c.write(t) }
  private full = (running: boolean): LinkState => ({ v: 1, running, ...this.h.state() })

  /** Something in the launcher is different. */
  changed() {
    if (!this.server) return
    this.timer ??= setTimeout(() => {
      this.timer = undefined
      const s = this.full(true), t = JSON.stringify(s)
      if (t === this.sent) return
      this.sent = t
      this.tell({ state: s })
      // For the time when the launcher is closed. A download changes every second, and that needs no file.
      if (Date.now() - this.written > 15_000) void this.keep()
    }, 400)
  }
  private async keep() { this.written = Date.now(); await writeAtomic(path.join(this.dir, 'state.json'), JSON.stringify({ ...this.full(false), now: undefined, downloads: [], invites: [] })).catch(() => {}) }
  chat(c: LinkChat) { if (this.heard) this.tell({ chat: c }) }
  /** Returns false when nobody is there to show it. */
  note(n: LinkNote): boolean { if (!this.heard) return false; this.tell({ note: n }); return true }

  /** The plugin wanted something while the launcher was closed: which game to start with. */
  async wish(): Promise<string | undefined> {
    const f = path.join(this.dir, 'wish.json'), w = await readJson<{ play?: unknown; at?: unknown }>(f)
    if (!w) return undefined
    await fs.rm(f, { force: true })
    // It was meant for right now, not for tomorrow.
    return typeof w.play === 'string' && Math.abs(Date.now() - Number(w.at)) < 120_000 ? w.play : undefined
  }
  async stop() {
    if (!this.server) return
    clearTimeout(this.timer)
    await this.keep()
    for (const c of this.ends) c.destroy()
    await new Promise<void>((ok) => this.server!.close(() => ok()))
    this.server = undefined
    await fs.rm(path.join(this.dir, 'link.sock'), { force: true }).catch(() => {})
  }
}
