import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { readList, type Medal } from './read'

/** What a recompiled game reports while it runs. */
export interface Heard {
  /** The game brought its own list. */
  list(items: Medal[]): void
  /** By number, or by the name of an event. `earlier`: the player had it before. */
  got(x: { id?: string; native?: string; event?: string }, earlier: boolean): void
  progress(id: string, share: number): void
  /** The game asks which rules to check. */
  rules(): { achievements: { id: number | string; trigger: string }[]; unlocked: (number | string)[] } | undefined
}
export interface Channel { /** For the game's RL_SESSION. */ address: string; close(): Promise<void> }

const number = (id: string) => (/^\d{1,9}$/.test(id) ? Number(id) : id)

/**
 * Recomp Achievements: recompiled games look for a pipe that their launcher made, and tell it in one line of JSON
 * what the player unlocked. Written from its documentation (github.com/elripalda/RecompAchievements, docs/SPEC.md).
 */
export async function openChannel(h: Heard, windows = process.platform === 'win32'): Promise<Channel> {
  const name = randomBytes(8).toString('hex'), dir = windows ? '' : await fs.mkdtemp(path.join(process.env.XDG_RUNTIME_DIR || os.tmpdir(), 'rgl-'))
  const address = windows ? `\\\\.\\pipe\\RecompLauncher-${name}` : path.join(dir, 's'), open = new Set<net.Socket>()
  const server = net.createServer((s) => {
    open.add(s)
    const say = (m: object) => { if (s.writable) s.write(`${JSON.stringify(m)}\n`) }
    let rest = ''
    s.setEncoding('utf8')
    s.on('error', () => {}).on('close', () => open.delete(s)).on('data', (d: string) => {
      rest += d
      if (rest.length > 4_000_000) return s.destroy()
      const lines = rest.split('\n')
      rest = lines.pop()!
      for (const l of lines) {
        let m: any
        try { m = JSON.parse(l) } catch { continue }
        const earlier = m?.earlier === true
        if (m?.t === 'hello') {
          say({ t: 'quiet' }) // the launcher shows the message, so the game hides its own
          const r = m.memory === false ? undefined : h.rules()
          if (r?.achievements.length) say({ t: 'list', achievements: r.achievements.map((a) => ({ ...a, id: number(String(a.id)) })), unlocked: r.unlocked.map((x) => number(String(x))) })
        } else if (m?.t === 'native_list') { const items = readList(m); if (items.length) h.list(items) }
        else if (m?.t === 'unlock' && m.id !== undefined) h.got({ id: String(m.id) }, earlier)
        else if (m?.t === 'native' && m.id !== undefined) h.got({ native: String(m.id) }, earlier)
        else if (m?.t === 'event' && typeof m.name === 'string') h.got({ event: m.name }, earlier)
        else if (m?.t === 'progress' && m.id !== undefined && Number(m.target) > 0) h.progress(String(m.id), Math.max(0, Math.min(1, Number(m.value) / Number(m.target))))
      }
    })
  })
  await new Promise<void>((ok, no) => { server.once('error', no); server.listen(address, ok) })
  server.on('error', () => {})
  server.unref()
  return { address, async close() { for (const s of open) s.destroy(); await new Promise<void>((ok) => server.close(() => ok())); if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => {}) } }
}
