import fs from 'node:fs/promises'
import path from 'node:path'
import type { Game } from '../shared/types'
import type { Env } from './env'
import { list, pathKey } from './fsx'
import { belongsTo, endsAlike, lone, NOT_THE_GAME, type Proc } from './play'

/** What runs right now. It is asked for all day long, so only new programs are looked at closely. */
export type Look = () => Promise<Proc[]>

export function linuxLook(): Look {
  let known = new Map<number, Proc>()
  return async () => {
    const now = new Map<number, Proc>()
    for (const d of await list('/proc')) {
      if (!/^\d+$/.test(d.name)) continue
      const pid = Number(d.name), exe = await fs.readlink(`/proc/${pid}/exe`).catch(() => '')
      if (!exe) continue // somebody else's
      const had = known.get(pid)
      if (had?.exe === exe) { now.set(pid, had); continue } // a script that turned into a game has another one
      const cmd = (await fs.readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')).split('\0').filter(Boolean)
      const vars = await fs.readFile(`/proc/${pid}/environ`, 'latin1').catch(() => ''), steam = /(?:^|\0)SteamAppId=(\d+)/.exec(vars)?.[1]
      now.set(pid, { pid, name: path.basename(exe), exe, extra: [steam ? `steam:${steam}` : '', ...cmd].join('\0'), app: exe.startsWith('/app/') ? /(?:^|\0)FLATPAK_ID=([\w.-]+)/.exec(vars)?.[1] : undefined })
    }
    known = now
    return [...now.values()]
  }
}

/** Asks Windows itself: a PowerShell that runs all day would cost far more. */
export function windowsLook(koffiFile: string): Look {
  const k = require(koffiFile).load('kernel32.dll')
  const all = k.func('int K32EnumProcesses(void *ids, uint32_t size, void *needed)'), open = k.func('intptr_t OpenProcess(uint32_t access, int inherit, uint32_t pid)'), close = k.func('int CloseHandle(intptr_t h)')
  const name = k.func('int QueryFullProcessImageNameW(intptr_t h, uint32_t flags, void *out, void *size)')
  const ids = Buffer.alloc(4 * 8192), needed = Buffer.alloc(4), text = Buffer.alloc(2 * 4096), size = Buffer.alloc(4)
  let known = new Map<number, Proc>()
  return async () => {
    if (!all(ids, ids.length, needed)) return [...known.values()]
    const now = new Map<number, Proc>()
    for (let i = 0; i < needed.readUInt32LE(0); i += 4) {
      const pid = ids.readUInt32LE(i), had = known.get(pid)
      if (had) { now.set(pid, had); continue }
      const h = pid > 4 ? Number(open(0x1000, 0, pid)) : 0
      let exe = ''
      if (h) { size.writeUInt32LE(4096); if (name(h, 0, text, size)) exe = text.toString('utf16le', 0, size.readUInt32LE(0) * 2); close(h) }
      now.set(pid, { pid, name: path.win32.basename(exe), exe })
    }
    known = now
    return [...now.values()]
  }
}

/** Folders with much more in them than one game. */
export function tooBroad(dir: string, env: Env): boolean {
  const win = env.platform === 'win32', p = win ? path.win32 : path.posix, d = pathKey(dir, win), home = pathKey(env.home, win)
  if (!dir || p.dirname(d) === d || home === d || home.startsWith(d + p.sep)) return true
  return win ? /^[a-z]:\\(windows(\\.*)?|program files( \(x86\))?)$/.test(d) || /^[a-z]:$/.test(d) : /^\/(s?bin|usr(\/(s?bin|games|lib\d*|share|local(\/(s?bin|games))?))?|opt|app(\/bin)?|tmp)$/.test(d)
}

interface Seen { game?: Game; emulator?: string; began: number; gone: number }
interface Options {
  env: Env
  look: Look
  games(): Iterable<Game>
  /** Emulators: a key, and the program. */
  emulators(): { key: string; exe: string }[]
  /** The launcher follows this one itself. */
  own(): string | undefined
  ended(what: { game: Game } | { emulator: string }, began: number): void
}

/** Notices games that were started without the launcher, and when they end. */
export class Elsewhere {
  private on = new Map<string, Seen>()
  private whose = new Map<number, { exe: string; key?: string }>()
  private timer?: NodeJS.Timeout
  private busy = false
  constructor(private o: Options) {}

  /** `wanted`: is there anything to do when a game ends? Otherwise nobody looks. */
  start(wanted: () => boolean, every = 10_000) {
    this.timer = setInterval(() => {
      if (!wanted()) { this.on.clear(); this.whose.clear(); return }
      if (!this.busy) { this.busy = true; void this.round().catch(() => {}).finally(() => { this.busy = false }) }
    }, every)
    this.timer.unref()
  }
  stop() { clearInterval(this.timer) }

  /** Which games run that the launcher didn't start. */
  get running() { return [...this.on.keys()] }

  async round(now = Date.now()) {
    const procs = await this.o.look(), whose = new Map<number, { exe: string; key?: string }>(), here = new Map<string, Seen>(), own = this.o.own()
    let find: ((p: Proc) => Omit<Seen, 'began' | 'gone'> | undefined) | undefined
    for (const p of procs) {
      const had = this.whose.get(p.pid)
      if (had && had.exe === p.exe) { whose.set(p.pid, had); const s = had.key && this.on.get(had.key); if (s) here.set(had.key!, s); if (!had.key || s) continue }
      find ??= this.finder()
      const hit = find(p), key = hit?.game ? hit.game.id : hit?.emulator && `emulator ${hit.emulator}`
      whose.set(p.pid, { exe: p.exe, key: key || undefined })
      if (key) here.set(key, this.on.get(key) ?? { ...hit, began: now, gone: 0 })
    }
    this.whose = whose
    // The launcher backs this one up itself, also when an emulator plays it.
    if (own) for (const [k, s] of [...here]) if (k === own || (s.emulator && own.startsWith('emulator'))) { here.delete(k); this.on.delete(k) }
    for (const [k, s] of here) { s.gone = 0; this.on.set(k, s) }
    for (const [k, s] of [...this.on]) {
      // Launchers often close before the game opens, so it has to be gone twice.
      if (here.has(k) || ++s.gone < 2) continue
      this.on.delete(k)
      this.o.ended(s.game ? { game: s.game } : { emulator: s.emulator! }, s.began)
    }
  }

  private finder() {
    const { env } = this.o, win = env.platform === 'win32', up = win ? path.win32.dirname : path.posix.dirname
    const dirs = new Map<string, Game>(), steam = new Map<string, Game>(), files = new Map<string, Game>(), apps = new Map<string, Game>(), games: Game[] = []
    for (const g of this.o.games()) {
      if (g.emu || g.missing || !g.installDir) continue
      if (g.launch?.kind === 'exe' && lone(g)) { files.set(g.launch.exe, g); continue }
      if (g.recomp && g.launch?.kind === 'exe' && g.launch.argv?.[0] === 'run') { apps.set(g.launch.argv[1]!, g); continue }
      if (tooBroad(g.installDir, env)) continue
      games.push(g)
      dirs.set(pathKey(g.installDir, win), g)
      if (g.source === 'steam' && g.steamAppId) steam.set(g.steamAppId, g)
    }
    const emulators = new Map(this.o.emulators().map((e) => [pathKey(e.exe, win), e.key]))
    const above = (file: string) => { for (let d = up(pathKey(file, win)); ; d = up(d)) { const g = dirs.get(d); if (g) return g; if (up(d) === d) return undefined } }
    return (p: Proc) => {
      if (!p.exe || p.pid === process.pid || NOT_THE_GAME.test(p.name)) return undefined
      const emulator = emulators.get(p.app ?? pathKey(p.exe, win))
      if (emulator) return { emulator }
      const g = (p.app && apps.get(p.app)) || files.get(p.exe) || above(p.exe)
      if (g) return { game: g }
      if (win || !p.extra) return undefined
      const [tag, ...cmd] = p.extra.split('\0'), s = steam.get(tag!.slice(6))
      if (s && belongsTo(p, s, env, new Set())) return { game: s }
      // Wine shows Windows paths: Z:\home\me\Games\... is /home/me/Games/...
      for (const c of cmd.slice(0, 6)) {
        if (!/\.exe$/i.test(c) && !c.startsWith('/')) continue
        const u = c.replace(/^[A-Z]:/i, '').replace(/\\/g, '/')
        if (!u.startsWith('/')) continue
        const game = above(u) ?? (/^[A-Y]:/i.test(c) ? games.find((x) => endsAlike(u, x.installDir)) : undefined)
        if (game) return { game }
      }
      return undefined
    }
  }
}
