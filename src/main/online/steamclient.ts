import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { cleanEnv, run, type Env } from '../env'
import { exists, isDir, pathKey, readText, writeAtomic } from '../fsx'
import { linuxProcesses } from '../play'
import { steamLibraries, steamRoot } from '../stores/steam'
import { dig, parseVdf, str } from '../vdf'
import { addLibrary, newManifest, readAppInfo, readManifest, type AppInfo } from './steamfiles'
import type { Meterable } from './types'

/** From Steam's own list of states: installed, and everything that means "still working on it" (update needed, running, paused, started, reserving, downloading, staging, committing). */
const INSTALLED = 4, BUSY = 2 | 256 | 512 | 1024 | 524288 | 1048576 | 2097152 | 4194304
const wait = (ms: number, signal?: AbortSignal) => new Promise<void>((ok) => { const t = setTimeout(ok, ms); signal?.addEventListener('abort', () => { clearTimeout(t); ok() }, { once: true }) })

/**
 * Steam games only run with Steam, so Steam also downloads them: in the background, without its window.
 * The launcher tells Steam what to get by writing the same small file that Steam writes for every game.
 */
export class SteamClient {
  constructor(private env: Env, private o: { every?: number; grace?: number } = {}) {}

  root() { return steamRoot(this.env) }
  private get win() { return this.env.platform === 'win32' }

  /** Why nothing can be downloaded right now, or nothing. */
  async problem(): Promise<string | undefined> {
    const root = await this.root()
    if (!root) return 'Steam isn’t on this PC yet. Install Steam and sign in to it once. After that, the launcher takes over the downloads.'
    const users = dig(parseVdf((await readText(path.join(root, 'config', 'loginusers.vdf'))) ?? ''), 'users')
    if (!users || !Object.keys(users).length) return 'Open Steam and sign in to it once. After that, the launcher takes over the downloads.'
    return undefined
  }

  async info(ids: string[]): Promise<Map<string, AppInfo>> { const r = await this.root(); return r ? readAppInfo(path.join(r, 'appcache', 'appinfo.vdf'), ids) : new Map() }

  private async running(): Promise<{ on: boolean; game: boolean }> {
    if (!this.win) { const p = await linuxProcesses(); return { on: p.some((x) => x.name === 'steam'), game: p.some((x) => x.extra?.startsWith('steam:')) } }
    const on = /"steam\.exe"/i.test(await run('tasklist.exe', ['/fo', 'csv', '/nh', '/fi', 'IMAGENAME eq steam.exe']).catch(() => ''))
    const key = (await this.env.reg('HKCU\\Software\\Valve\\Steam'))['HKEY_CURRENT_USER\\SOFTWARE\\VALVE\\STEAM']
    return { on, game: on && Number(key?.values.runningappid ?? 0) > 0 }
  }

  private async command(): Promise<string[]> {
    const root = await this.root()
    if (this.win) return [path.join(root!, 'steam.exe')]
    if (root?.includes(`${path.sep}com.valvesoftware.Steam${path.sep}`)) return ['flatpak', 'run', 'com.valvesoftware.Steam']
    return ['steam']
  }
  private async tell(...args: string[]) {
    const [cmd, ...first] = await this.command()
    await new Promise<void>((ok, no) => {
      const p = spawn(cmd!, [...first, ...args], { detached: true, stdio: 'ignore', env: cleanEnv(), cwd: this.win ? path.dirname(cmd!) : undefined })
      p.once('spawn', () => { p.unref(); ok() })
      p.once('error', () => no(new Error('Steam could not be started.')))
    })
  }

  async close(signal?: AbortSignal): Promise<boolean> {
    const s = await this.running()
    if (!s.on) return false
    if (s.game) throw new Error('A Steam game is running. Close it first; Steam has to restart once for this.')
    await this.tell('-shutdown')
    for (let i = 0; i < 90 && !signal?.aborted; i++) { await wait(this.o.every ? 50 : 500); if (!(await this.running()).on) { await wait(this.o.every ? 20 : 1500); return true } }
    throw new Error('Steam didn’t close. Close it yourself and try again.')
  }
  open() { return this.tell('-silent') }

  /** The library folder that belongs to the folder the person chose. */
  async folderFor(base: string): Promise<string> {
    const root = (await this.root())!, libs = await steamLibraries(root), key = (p: string) => pathKey(p, this.win)
    const own = libs.find((l) => key(l) === key(base) || key(path.join(l, 'steamapps')) === key(base) || key(path.join(l, 'steamapps', 'common')) === key(base))
    if (own) return own
    // Already below a library folder, or on its way to become one.
    if (await isDir(path.join(base, 'steamapps'))) return base
    return path.join(base, 'SteamLibrary')
  }
  async libraries() { const r = await this.root(); return r ? steamLibraries(r) : [] }

  async install(o: { id: string; title: string; base: string; owner?: string; signal: AbortSignal; tell(m: Meterable): void }): Promise<string> {
    const why = await this.problem()
    if (why) throw new Error(why)
    const root = (await this.root())!, lib = await this.folderFor(o.base), apps = path.join(lib, 'steamapps'), file = path.join(apps, `appmanifest_${o.id}.acf`)
    const known = (await steamLibraries(root)).some((l) => pathKey(l, this.win) === pathKey(lib, this.win)), have = await readManifest(file)
    if (!have || !known) {
      o.tell({ note: 'Telling Steam about it' })
      const info = (await this.info([o.id])).get(o.id)
      await this.close(o.signal)
      if (o.signal.aborted) throw new Error('stopped')
      await fs.mkdir(path.join(apps, 'common'), { recursive: true })
      if (!known) for (const f of [path.join(root, 'steamapps', 'libraryfolders.vdf'), path.join(root, 'config', 'libraryfolders.vdf')]) {
        const t = await readText(f)
        if (t !== null) { await writeAtomic(`${f}.rgl-backup`, t); await writeAtomic(f, addLibrary(t, lib)) }
      }
      if (!have) await writeAtomic(file, newManifest({ id: o.id, name: info?.name ?? o.title, owner: o.owner, installdir: info?.installdir ?? o.title.replace(/[<>:"/\\|?*™®]/g, '').trim() }))
    }
    if (!(await this.running()).on) await this.open()
    o.tell({ note: 'Waiting for Steam' })
    return this.follow(o.id, apps, o)
  }

  /** Reads from Steam's own files how far it is. */
  private async follow(id: string, apps: string, o: { signal: AbortSignal; tell(m: Meterable): void }): Promise<string> {
    const file = path.join(apps, `appmanifest_${id}.acf`), every = this.o.every ?? 2000, began = Date.now()
    let last = { at: Date.now(), got: 0 }, speed = 0, moved = Date.now()
    for (;;) {
      await wait(every, o.signal)
      if (o.signal.aborted) throw new Error('stopped')
      const m = await readManifest(file)
      if (!m) { if (await exists(file)) continue; throw new Error('Steam took the game off its list. Open Steam to see why.') }
      if (m.flags & INSTALLED && !(m.flags & BUSY)) return path.join(apps, 'common', m.dir ?? '')
      const now = Date.now(), got = m.got
      if (got > last.got) { speed = speed * 0.6 + (((got - last.got) * 1000) / Math.max(1, now - last.at)) * 0.4; last = { at: now, got }; moved = now } else if (now - moved > 20_000) speed = 0
      if (!m.toGet) {
        const late = now - began > (this.o.grace ?? 60_000)
        if (late && now - began > 15 * 60_000) throw new Error('Steam didn’t start the download. Open Steam once and look if it asks for something.')
        o.tell({ note: late ? 'Steam hasn’t started yet. It may be asking for something in its window' : 'Waiting for Steam' })
        continue
      }
      const share = Math.min(1, (got + m.wrote) / Math.max(1, m.toGet + m.toWrite))
      o.tell({ share, got, total: m.toGet, speed: Math.round(speed), left: speed > 1000 ? Math.round((m.toGet - got) / speed) : undefined, note: got >= m.toGet ? 'Putting the files in place' : speed || now - moved < 20_000 ? undefined : 'Steam is waiting' })
    }
  }

  /** Steam keeps what it has when it is closed, and goes on when it is opened again. */
  async pause() { await this.close() }

  /** Takes a game, or a download that isn't wanted any more, off this PC. */
  async remove(id: string) {
    const root = await this.root()
    if (!root) return
    const was = await this.close()
    try {
      for (const lib of await steamLibraries(root)) {
        const apps = path.join(lib, 'steamapps'), file = path.join(apps, `appmanifest_${id}.acf`), m = await readManifest(file)
        if (!m) continue
        // Only ever one folder directly inside "common".
        if (m.dir && path.basename(m.dir) === m.dir && !/^\.*$/.test(m.dir)) await fs.rm(path.join(apps, 'common', m.dir), { recursive: true, force: true })
        for (const d of ['downloading', 'temp']) await fs.rm(path.join(apps, d, id), { recursive: true, force: true })
        await fs.rm(file, { force: true })
      }
    } finally { if (was) await this.open().catch(() => {}) }
  }

  /** The account that Steam signs in with by itself. */
  async owner(): Promise<string | undefined> {
    const root = await this.root(), users = root && dig(parseVdf((await readText(path.join(root, 'config', 'loginusers.vdf'))) ?? ''), 'users')
    for (const [id, u] of Object.entries(users || {})) if (typeof u !== 'string' && str(u, 'mostrecent') === '1') return id
    return undefined
  }
}
