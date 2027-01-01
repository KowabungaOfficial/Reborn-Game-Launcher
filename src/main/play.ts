import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Game, LaunchSpec } from '../shared/types'
import { cleanEnv, powershellPath, run, type Env } from './env'
import { isInside, list } from './fsx'

export interface Proc { pid: number; name: string; exe: string; extra?: string; /** The app id, for a flatpak. */ app?: string }

/** Reports the running programs every few seconds, for as long as someone listens. */
export function watchProcesses(env: Env, onList: (p: Proc[]) => void, every = 4000): () => void {
  if (env.platform === 'linux') {
    let stop = false
    ;(async () => {
      while (!stop) {
        onList(await linuxProcesses())
        await new Promise((r) => setTimeout(r, every))
      }
    })()
    return () => { stop = true }
  }
  const script = `$ErrorActionPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8
while (Get-Process -Id ${process.pid}) {
  Get-CimInstance Win32_Process -Property ProcessId,Name,ExecutablePath | ForEach-Object { "$($_.ProcessId)\`t$($_.Name)\`t$($_.ExecutablePath)" }
  '--'
  Start-Sleep -Milliseconds ${every}
}`
  const p = spawn(powershellPath(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  let buf = ''
  let cur: Proc[] = []
  p.stdout!.setEncoding('utf8')
  p.stdout!.on('data', (d: string) => {
    buf += d
    const lines = buf.split(/\r?\n/)
    buf = lines.pop()!
    for (const l of lines) {
      if (l === '--') { onList(cur); cur = []; continue }
      const [pid, name, exe] = l.split('\t')
      if (pid && name) cur.push({ pid: Number(pid), name, exe: exe ?? '' })
    }
  })
  // PowerShell can be blocked on managed PCs. Then ask for the plain list of names instead.
  let stopped = false
  const fallback = async () => {
    while (!stopped) {
      const out = await run('tasklist.exe', ['/fo', 'csv', '/nh']).catch(() => null)
      if (out !== null) onList([...out.matchAll(/^"([^"]+)","(\d+)"/gm)].map((m) => ({ pid: Number(m[2]), name: m[1]!, exe: '' })))
      else onList([])
      await new Promise((r) => setTimeout(r, every))
    }
  }
  let once = false
  const lost = () => { if (!stopped && !once) { once = true; void fallback() } }
  p.once('error', lost)
  p.once('exit', lost)
  return () => { stopped = true; p.kill() }
}

export async function linuxProcesses(): Promise<Proc[]> {
  const out: Proc[] = []
  for (const d of await list('/proc')) {
    if (!/^\d+$/.test(d.name)) continue
    const exe = await fs.readlink(`/proc/${d.name}/exe`).catch(() => '')
    if (!exe) continue
    const cmd = (await fs.readFile(`/proc/${d.name}/cmdline`, 'utf8').catch(() => '')).split('\0').filter(Boolean)
    const steam = /(?:^|\0)SteamAppId=(\d+)/.exec(await fs.readFile(`/proc/${d.name}/environ`, 'latin1').catch(() => ''))?.[1]
    out.push({ pid: Number(d.name), name: path.basename(exe), exe, extra: [steam ? `steam:${steam}` : '', ...cmd].join('\0') })
  }
  return out
}

export const NOT_THE_GAME = /^(steam|steamwebhelper|reaper|galaxyclient.*|epicgameslauncher|eadesktop|upc|ubisoftconnect|battle\.net|unitycrashhandler.*|crashreport.*|easyanticheat.*|beservice.*)(\.exe)?$/i

/** An AppImage is a whole game in one file, and its folder often holds many of them. */
export const lone = (g: Pick<Game, 'launch'>) => g.launch?.kind === 'exe' && /\.appimage$/i.test(g.launch.exe)

export function belongsTo(p: Proc, g: Pick<Game, 'installDir' | 'steamAppId' | 'source' | 'launch'>, env: Env, exeNames: Set<string>): boolean {
  if (p.pid === process.pid || NOT_THE_GAME.test(p.name)) return false
  const win = env.platform === 'win32'
  if (lone(g) && g.launch?.kind === 'exe') return p.exe === g.launch.exe || !!p.extra?.split('\0').includes(g.launch.exe)
  if (p.exe && isInside(p.exe, g.installDir, win)) return true
  // Programs started as administrator hide their path; go by name.
  if (win) return !p.exe && exeNames.has(p.name.toLowerCase())
  if (!p.extra) return false
  const [tag, ...cmd] = p.extra.split('\0')
  if (g.source === 'steam' && tag === `steam:${g.steamAppId}` && /wine|proton|\.exe/i.test(cmd.join(' ')) && !/winedevice|services\.exe|explorer\.exe|plugplay|svchost|rpcss|steam\.exe|tabtip|iscriptevaluator/i.test(cmd.join(' '))) return true
  // Wine shows Windows paths: Z:\home\me\Games\... is /home/me/Games/...
  return cmd.some((c) => {
    const u = c.replace(/^[A-Z]:/i, '').replace(/\\/g, '/')
    return u.startsWith('/') && (isInside(u, g.installDir, false) || (/^[A-Y]:/i.test(c) && endsAlike(u, g.installDir)))
  })
}

/** Other drives lie somewhere else: C:\Games\Foo\foo.exe is .../drive_c/Games/Foo/foo.exe. So the end of the folder has to match. */
export function endsAlike(file: string, dir: string): boolean {
  const d = dir.replace(/\/+$/, '').toLowerCase(), last = d.slice(d.lastIndexOf('/')), f = file.toLowerCase()
  for (let at = f.indexOf(`${last}/`); at >= 0; at = f.indexOf(`${last}/`, at + 1)) if (d.endsWith(f.slice(0, at + last.length))) return true
  return false
}

/** Splits like a shell would, keeping quoted parts together. */
export function splitArgs(s: string): string[] {
  const out: string[] = []
  for (const m of s.matchAll(/((?:[^\s"']+|"[^"]*"|'[^']*')+)/g)) out.push(m[1]!.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b))
  return out
}

/** Steam-style launch options: "VAR=1 gamemoderun %command% -windowed". Without %command%, everything is an argument. */
export function parseLaunchOptions(opts: string): { env: Record<string, string>; before: string[]; after: string[] } {
  const parts = splitArgs(opts)
  const i = parts.indexOf('%command%')
  if (i < 0) return { env: {}, before: [], after: parts }
  const env: Record<string, string> = {}
  const before = parts.slice(0, i)
  while (before.length && /^[A-Za-z_]\w*=/.test(before[0]!)) {
    const [k, ...v] = before.shift()!.split('=')
    env[k!] = v.join('=')
  }
  return { env, before, after: parts.slice(i + 1) }
}

export interface ProtonCommand { cmd: string[]; env: Record<string, string> }

/** Windows programs need Proton on Linux; everything else runs by itself. */
export const needsProton = (g: Pick<Game, 'inPrefix' | 'launch'>, env: Env) =>
  env.platform === 'linux' && (!!g.inPrefix || (g.launch?.kind === 'exe' && /\.(exe|bat|msi)$/i.test(g.launch.exe)))

export interface Opener { url(u: string): Promise<void>; file(p: string): Promise<string> }

/** Starts the game. Returns the program when it was started directly. */
export async function start(g: Game, spec: LaunchSpec, env: Env, open: Opener, proton: ProtonCommand | null): Promise<ChildProcess | null> {
  // A link for a store app that lives in a Wine prefix is opened there, with Wine's own "start".
  if (proton && spec.kind === 'url') spec = { kind: 'exe', exe: 'C:\\windows\\command\\start.exe', args: spec.url, cwd: g.installDir }
  if (spec.kind === 'url') { await open.url(spec.url); return null }
  if (spec.kind === 'appx') { spawn('explorer.exe', [`shell:AppsFolder\\${spec.aumid}`], { detached: true, stdio: 'ignore' }).unref(); return null }
  const o = parseLaunchOptions(g.launchOptions ?? '')
  // Steam hands these to a shell, which knows what ~ is.
  o.before = o.before.map((x) => (/^~\//.test(x) ? path.join(env.home, x.slice(2)) : x))
  const cwd = spec.cwd || path.dirname(spec.exe)
  const vars = cleanEnv({ ...proton?.env, ...spec.env, ...o.env })
  const cmd = [...o.before, ...(proton?.cmd ?? []), spec.exe]
  // The store's own arguments keep their quotes exactly as written on Windows (GOG Galaxy and Battle.net need that).
  const verbatim = env.platform === 'win32' && !!spec.args
  const args = spec.argv ? [...cmd.slice(1), ...spec.argv, ...o.after] : verbatim ? [...cmd.slice(1).map(quote), spec.args!, ...o.after.map(quote)] : [...cmd.slice(1), ...splitArgs(spec.args ?? ''), ...o.after]
  return new Promise((ok, no) => {
    // As written also means without quotes around the program itself, and then its folder's spaces would count as arguments.
    const p = spawn(cmd[0]!, args, { cwd, env: vars, detached: true, stdio: 'ignore', windowsVerbatimArguments: verbatim, argv0: verbatim ? `"${cmd[0]}"` : undefined })
    p.once('spawn', () => { p.unref(); ok(p) })
    p.once('error', async (e: NodeJS.ErrnoException) => {
      if (env.platform === 'win32' && ['EACCES', 'UNKNOWN'].includes(e.code ?? '')) {
        // Needs administrator rights: let Windows ask.
        const problem = await open.file(spec.exe)
        return problem ? no(new Error(problem)) : ok(null)
      }
      no(new Error(e.code === 'ENOENT' ? `${cmd[0]} was not found.` : e.message))
    })
  })
}

const quote = (a: string) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)

export interface Session { done: Promise<{ minutes: number; seen: boolean }>; end(): void; /** Asks its programs to close, or ends them. */ close(force: boolean): Promise<void> }

/** Follows the game from start to finish by watching the programs inside its folder. */
export function follow(g: Game, child: ChildProcess | null, env: Env, exeNames: Set<string>, onSeen: () => void, opt = { startWait: 5 * 60_000, every: 4000 }): Session {
  let end!: () => void, mine: Proc[] = []
  const done = new Promise<{ minutes: number; seen: boolean }>((resolve) => {
    const began = Date.now()
    let first = 0, last = 0, gone = 0, over = false, slept = 0, tick = began
    const direct = child && !/galaxyclient|battle\.net|ubisoftconnect|upc\.exe|\\start\.exe|launcher\.exe/i.test(child.spawnargs.join(' '))
    let alive = !!direct
    const finish = () => {
      if (over) return
      over = true
      stop()
      resolve({ minutes: first ? Math.max(0, (last - first - slept) / 60_000) : 0, seen: !!first })
    }
    end = finish
    const seen = () => { last = Date.now(); if (!first) { first = began; onSeen() } }
    if (direct) { seen(); child!.once('exit', () => { alive = false }) }
    const stop = watchProcesses(env, (procs) => {
      if (over) return
      // A look that comes much too late means that the PC slept, as a handheld does in the middle of a game. That isn't play time.
      const now = Date.now(), late = now - tick - opt.every
      tick = now
      mine = procs.filter((p) => belongsTo(p, g, env, exeNames))
      if (alive || mine.length) { if (first && late > Math.max(45_000, opt.every * 4)) slept += late; gone = 0; seen(); return }
      if (!first) { if (Date.now() - began > opt.startWait) finish(); return }
      // Launchers often close before the game opens: wait a little before calling it over.
      if (++gone >= (Date.now() - first < 60_000 ? 5 : 2)) finish()
    }, opt.every)
  })
  return {
    done, end: () => end(),
    async close(force) {
      const all = mine.length ? mine.map((p) => p.pid) : child?.pid ? [child.pid] : []
      // Without /f Windows closes the game's window like its own X does, so it can still save.
      if (env.platform === 'win32') await run('taskkill.exe', [...all.flatMap((p) => ['/pid', String(p)]), ...(force ? ['/f', '/t'] : [])]).catch(() => {})
      else for (const p of all) try { process.kill(p, force ? 'SIGKILL' : 'SIGTERM') } catch { /* gone */ }
    },
  }
}
