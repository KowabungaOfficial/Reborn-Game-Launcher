import { spawn, type ChildProcess } from 'node:child_process'
import { cleanEnv, run } from '../env'
import { isFile } from '../fsx'

export interface ToolResult { code: number; out: string; err: string; stopped: boolean }
export interface Flow { signal?: AbortSignal; line?(l: string): void; timeout?: number }

/** Runs one of the download programs that ship with the launcher. */
export class Tool {
  constructor(private bin: string, private name: string, private vars: Record<string, string>) {}
  has() { return isFile(this.bin) }

  async run(args: string[], o: Flow = {}): Promise<ToolResult> {
    if (!(await this.has())) throw new Error(`The download helper (${this.name}) is missing. Reinstall Reborn Game Launcher.`)
    if (o.signal?.aborted) return { code: 1, out: '', err: '', stopped: true }
    const p = spawn(this.bin, args, { env: { ...cleanEnv(), PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', ...this.vars }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
    return new Promise((ok, no) => {
      let out = '', err = '', stopped = false
      const rest = { out: '', err: '' }
      const lines = (from: 'out' | 'err', d: string) => { const all = (rest[from] + d).split(/\r?\n|\r/); rest[from] = all.pop()!; for (const l of all) o.line?.(l) }
      const stop = () => { stopped = true; endTree(p) }
      const timer = o.timeout ? setTimeout(stop, o.timeout) : undefined
      o.signal?.addEventListener('abort', stop, { once: true })
      p.stdout!.setEncoding('utf8').on('data', (d: string) => { out += d; if (o.line) { lines('out', d); out = out.slice(-60_000) } })
      p.stderr!.setEncoding('utf8').on('data', (d: string) => {
        err = (err + d).slice(-60_000)
        lines('err', d)
      })
      const done = () => { clearTimeout(timer); o.signal?.removeEventListener('abort', stop) }
      p.once('error', (e) => { done(); no(new Error(`${this.name} could not start: ${e.message}`)) })
      p.once('close', (code) => { done(); for (const l of [rest.out, rest.err]) if (l) o.line?.(l); if (code === 127 && /python/.test(err)) return no(new Error('Downloads need Python 3 on Linux. Install “python3” with your package manager.')); ok({ code: code ?? 1, out, err, stopped }) })
    })
  }

  /** For calls whose answer is JSON. */
  async json<T = any>(args: string[], o: Flow = {}): Promise<T> {
    const r = await this.run(args, { timeout: 120_000, ...o })
    const at = r.out.search(/[[{]/)
    if (at >= 0) try { return JSON.parse(r.out.slice(at)) } catch { /* explained below */ }
    throw new Error(problem(r) || `${this.name} gave no answer.`)
  }
}

const PLAIN: [RegExp, string][] = [
  [/\b401 Client Error|InvalidCredentials/, 'The store didn’t accept the sign-in any more. Sign in again.'],
  [/Errno 28\]|No space left|not enough (available )?(disk )?space/i, 'There isn’t enough room on the drive.'],
  [/Errno 13\]|PermissionError|Access is denied/i, 'The launcher may not write in this folder. Pick another one, or change its permissions.'],
  [/ConnectionError|NameResolution|Max retries exceeded|ConnectTimeout|ReadTimeout|RemoteDisconnected|SSLError/, 'The store can’t be reached right now. Check your connection and try again.'],
]

/** The last thing that went wrong, without the program's own decoration. */
export function problem(r: Pick<ToolResult, 'err' | 'out'>): string {
  const lines = `${r.err}\n${r.out}`.split(/\r?\n/)
  const bad = lines.filter((l) => /(ERROR|CRITICAL|FATAL)\b|^\s*! Failure/.test(l)).at(-1) ?? lines.filter((l) => /^[\w.]*(Error|Exception):/.test(l)).at(-1)
  const known = PLAIN.find(([re]) => re.test(bad ?? ''))
  if (known) return known[1]
  return (bad ?? '').replace(/^(\w+\.)+(?=\w*(Error|Exception):)/, '').replace(/^\s*! Failure:\s*/, '').replace(/^\[?[\w.\- ]*\]?\s*(ERROR|CRITICAL|FATAL):?\s*/, '').replace(/^\[[^\]]*\]:?\s*/, '').trim().slice(0, 300)
}

/** Ends a program and everything it started: politely first, so that it can write down how far it got. */
export function endTree(p: ChildProcess) {
  if (!p.pid || p.exitCode !== null) return
  if (process.platform === 'win32') { void run('taskkill.exe', ['/pid', String(p.pid), '/t', '/f']).catch(() => p.kill()); return }
  const kill = (s: NodeJS.Signals) => { try { process.kill(-p.pid!, s) } catch { /* over already */ } }
  kill('SIGINT')
  const t = setTimeout(() => kill('SIGKILL'), 6000)
  p.once('close', () => { clearTimeout(t); kill('SIGKILL') })
}

/** "= Progress: 12.34% (10/81), Running for 00:00:12, ETA: 00:01:02" and its relatives from legendary, gogdl and nile. */
export interface Meter { share?: number; got?: number; speed?: number; left?: number; disk?: number }
export function readMeter(l: string, m: Meter): boolean {
  const p = /= Progress: ([\d.]+)%? .*?ETA: (\d+):(\d+):(\d+)/.exec(l)
  if (p) { m.share = Math.min(1, Number(p[1]) / 100); m.left = m.share ? Number(p[2]) * 3600 + Number(p[3]) * 60 + Number(p[4]) : undefined; return true }
  const d = /(?:-|=) Downloaded: ([\d.]+) MiB/.exec(l)
  if (d) { m.got = Number(d[1]) * 1048576; return true }
  const s = /\+ Download\s*- ([\d.]+) MiB\/s/.exec(l)
  if (s) { m.speed = Number(s[1]) * 1048576; return true }
  const w = /\+ Disk\s*- ([\d.]+) MiB\/s \(write\)/.exec(l)
  if (w) { m.disk = Number(w[1]) * 1048576; return true }
  return false
}
