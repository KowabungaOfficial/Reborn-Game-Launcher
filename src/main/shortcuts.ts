import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { crc32 } from 'node:zlib'
import { cleanEnv, type Env } from './env'
import { exists, subdirs, writeAtomic } from './fsx'
import { steamRoot } from './stores/steam'

/** One entry of Steam's list of programs from elsewhere, with everything that is in it. */
export type Entry = [name: string, value: string | number | Entry[]]

/** Steam keeps this list in its binary form: a sign for the kind, the name, the value. */
export function readBinary(b: Buffer): Entry[] {
  let at = 0
  const text = () => { const end = b.indexOf(0, at); if (end < 0) throw new Error('cut off'); const t = b.toString('utf8', at, end); at = end + 1; return t }
  const map = (): Entry[] => {
    const out: Entry[] = []
    for (;;) {
      if (at >= b.length) return out
      const kind = b[at++]!
      if (kind === 8) return out
      const name = text()
      if (kind === 0) out.push([name, map()])
      else if (kind === 1) out.push([name, text()])
      else if (kind === 2) { out.push([name, b.readInt32LE(at)]); at += 4 } else throw new Error('unknown kind')
    }
  }
  return map()
}
export function writeBinary(all: Entry[]): Buffer {
  const parts: Buffer[] = [], text = (t: string) => Buffer.from(`${t}\0`, 'utf8')
  const map = (m: Entry[]) => {
    for (const [name, v] of m) {
      if (typeof v === 'string') parts.push(Buffer.from([1]), text(name), text(v))
      else if (typeof v === 'number') { const n = Buffer.alloc(4); n.writeInt32LE(v | 0); parts.push(Buffer.from([2]), text(name), n) } else { parts.push(Buffer.from([0]), text(name)); map(v); parts.push(Buffer.from([8])) }
    }
  }
  map(all)
  parts.push(Buffer.from([8]))
  return Buffer.concat(parts)
}
const value = (e: Entry[], name: string) => e.find(([n]) => n.toLowerCase() === name)?.[1]
const rowsOf = (all: Entry[]) => { const v = value(all, 'shortcuts'); return Array.isArray(v) ? v : [] }

/** What Steam starts, and how the launcher finds its own entries again. */
export interface Shortcut { title: string; /** The game's id. Nothing: the launcher itself. */ game?: string; cover?: string; hero?: string; icon?: string }
export const gameArg = (id: string) => `--play=${Buffer.from(id, 'utf8').toString('base64url')}`
export const argGame = (argv: string[]) => { const a = argv.find((x) => x.startsWith('--play=')); return a ? Buffer.from(a.slice(7), 'base64url').toString('utf8') || undefined : undefined }

export interface InSteam { launcher: boolean; id?: number; games: Map<string, number> }
export interface ShortcutHost {
  env: Env
  /** The program that Steam has to start. It stays in the same place through updates. */
  exe: string
  /** Steam runs, so its list can't be written behind its back. */
  running(): Promise<boolean>
  open(url: string): Promise<void>
  wait?: number
}

/** Puts the launcher and its games into Steam's library, which is where a Steam Deck in Gaming Mode starts everything. */
export class Shortcuts {
  constructor(private h: ShortcutHost) {}

  private get folder() { return path.join(this.h.env.xdgData, 'applications', 'reborn-game-launcher-steam') }
  private file(s: Pick<Shortcut, 'game'>) { return path.join(this.folder, `${s.game ? `game-${Buffer.from(s.game).toString('base64url').slice(0, 80)}` : 'launcher'}.desktop`) }
  private options(s: Pick<Shortcut, 'game'>) { return s.game ? gameArg(s.game) : '' }

  private async lists(): Promise<string[]> {
    const root = await steamRoot(this.h.env)
    if (!root) return []
    const out: { file: string; at: number }[] = []
    for (const u of await subdirs(path.join(root, 'userdata'))) if (/^\d+$/.test(path.basename(u)) && path.basename(u) !== '0') out.push({ file: path.join(u, 'config', 'shortcuts.vdf'), at: (await fs.stat(path.join(u, 'config', 'localconfig.vdf')).catch(() => null))?.mtimeMs ?? 0 })
    return out.sort((a, b) => b.at - a.at).map((x) => x.file)
  }
  private async read(file: string): Promise<Entry[]> { const b = await fs.readFile(file).catch(() => null); if (!b?.length) return []; return readBinary(b) }
  private mine(e: Entry[], s: Pick<Shortcut, 'game'>) {
    const exe = String(value(e, 'exe') ?? ''), args = String(value(e, 'launchoptions') ?? ''), at = String(value(e, 'shortcutpath') ?? ''), desk = this.file(s)
    if (at === desk || exe.includes(desk)) return true
    return exe.replace(/^"|"$/g, '') === this.h.exe && (s.game ? args.includes(this.options(s)) : !args.includes('--play='))
  }

  /** Which games Steam has already, and whether it has the launcher, each with its number there. */
  async have(): Promise<InSteam> {
    const out: InSteam = { launcher: false, games: new Map() }, dir = this.folder
    for (const f of await this.lists()) for (const [, e] of rowsOf(await this.read(f).catch(() => []))) {
      if (!Array.isArray(e)) continue
      const args = String(value(e, 'launchoptions') ?? ''), from = String(value(e, 'shortcutpath') ?? ''), exe = String(value(e, 'exe') ?? '').replace(/^"|"$/g, '')
      if (exe !== this.h.exe && !from.startsWith(dir)) continue
      const g = argGame(args.split(/\s+/)) ?? (from.startsWith(dir) && path.basename(from).startsWith('game-') ? Buffer.from(path.basename(from, '.desktop').slice(5), 'base64url').toString('utf8') : undefined)
      const id = Number(value(e, 'appid') ?? 0) >>> 0
      if (g) out.games.set(g, id); else { out.launcher = true; out.id = id || undefined }
    }
    return out
  }

  /** Steam gives entries a number, and looks for their pictures under it. */
  private async art(list: string, id: number, s: Shortcut) {
    const grid = path.join(path.dirname(list), 'grid'), n = String(id >>> 0)
    await fs.mkdir(grid, { recursive: true })
    const put = async (from: string | undefined, name: string) => { if (from && (await exists(from))) await fs.copyFile(from, path.join(grid, name)).catch(() => {}) }
    await put(s.cover, `${n}p.jpg`)
    await put(s.hero, `${n}_hero.jpg`)
    await put(s.hero ?? s.cover, `${n}.jpg`)
    if (s.icon) await put(s.icon, `${n}_icon.png`)
  }

  async add(s: Shortcut): Promise<void> {
    const lists = await this.lists()
    if (!lists.length) throw new Error('Steam isn’t set up on this PC yet. Open it once and sign in.')
    if (await this.h.running()) return this.ask(s, lists)
    const file = lists[0]!
    let all: Entry[]
    try { all = await this.read(file) } catch { throw new Error('Steam’s own list has a form that the launcher doesn’t know, so nothing was changed.') }
    const rows = rowsOf(all)
    if (rows.some(([, e]) => Array.isArray(e) && this.mine(e, s))) return
    // The same number that Steam itself would work out.
    const id = (crc32(`"${this.h.exe}"${s.title}`) | 0x80000000) | 0
    const next = String(rows.reduce((n, [k]) => Math.max(n, Number(k) + 1 || 0), 0))
    rows.push([next, [['appid', id], ['AppName', s.title], ['Exe', `"${this.h.exe}"`], ['StartDir', `"${path.dirname(this.h.exe)}"`], ['icon', s.icon ?? ''], ['ShortcutPath', ''], ['LaunchOptions', this.options(s)], ['IsHidden', 0], ['AllowDesktopConfig', 1], ['AllowOverlay', 1], ['OpenVR', 0], ['Devkit', 0], ['DevkitGameID', ''], ['DevkitOverrideAppID', 0], ['LastPlayTime', 0], ['FlatpakAppID', ''], ['tags', []]]])
    if (await exists(file)) await fs.copyFile(file, `${file}.rgl-backup`)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await writeAtomic(file, writeBinary([...all.filter(([n]) => n.toLowerCase() !== 'shortcuts'), ['shortcuts', rows]]))
    await this.art(file, id, s)
  }

  /** A Steam that runs takes new entries itself, from a small file that says what to start. SteamOS' own "Add to Steam" does the same. */
  private async ask(s: Shortcut, lists: string[]) {
    const file = this.file(s), safe = (t: string) => t.replace(/\\/g, '\\\\').replace(/[\r\n\t]+/g, ' '), q = (t: string) => `"${t.replace(/(["\\`$])/g, '\\$1').replace(/%/g, '%%')}"`
    await fs.mkdir(this.folder, { recursive: true })
    await fs.writeFile(file, `[Desktop Entry]\nType=Application\nName=${safe(s.title)}\nExec=${[q(this.h.exe), this.options(s)].filter(Boolean).join(' ')}\nPath=${safe(path.dirname(this.h.exe))}\n${s.icon ? `Icon=${safe(s.icon)}\n` : ''}Terminal=false\nNoDisplay=true\n`)
    await fs.chmod(file, 0o755)
    // Steam only follows such a link while this file is there, so that a web page can't do it.
    await fs.writeFile(path.join(os.tmpdir(), 'addnonsteamgamefile'), '')
    await this.h.open(`steam://addnonsteamgame/${encodeURIComponent(file)}`)
    for (let i = 0; i < 24; i++) {
      await new Promise((r) => setTimeout(r, this.h.wait ?? 500))
      for (const l of lists) {
        const e = rowsOf(await this.read(l).catch(() => [])).map(([, x]) => x).find((x): x is Entry[] => Array.isArray(x) && this.mine(x, s)), id = e && value(e, 'appid')
        if (typeof id === 'number') { await this.art(l, id, s); return }
      }
    }
    throw new Error('Steam didn’t take it. Is it open, and are you signed in there?')
  }

  /** Only while Steam is closed: it would write its own list again. */
  async remove(s: Pick<Shortcut, 'game'>) {
    if (await this.h.running()) throw new Error('Steam is open. Remove it there: its page, the gear, Manage, Remove non-Steam game.')
    for (const f of await this.lists()) {
      const all = await this.read(f), rows = rowsOf(all), keep = rows.filter(([, e]) => !Array.isArray(e) || !this.mine(e, s))
      if (keep.length === rows.length) continue
      await fs.copyFile(f, `${f}.rgl-backup`)
      await writeAtomic(f, writeBinary([...all.filter(([n]) => n.toLowerCase() !== 'shortcuts'), ['shortcuts', keep.map(([, e], i): Entry => [String(i), e])]]))
    }
    await fs.rm(this.file(s), { force: true })
  }
}

/** Is Steam open? Its own programs have several names. */
export async function steamRuns(names: () => Promise<{ name: string }[]>, env: Env): Promise<boolean> {
  if ((await names()).some((p) => p.name === 'steam')) return true
  const pid = Number((await fs.readFile(path.join(env.home, '.steam', 'steam.pid'), 'utf8').catch(() => '')).trim())
  if (!pid) return false
  // A number from last time can belong to any other program by now.
  return /steam/i.test(await fs.readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => ''))
}
/** Hands Steam a link without going through the desktop, which Gaming Mode doesn't have. */
export const tellSteam = (url: string, other: () => Promise<void>) => new Promise<void>((ok, no) => {
  const p = spawn('steam', [url], { env: cleanEnv(), detached: true, stdio: 'ignore' })
  p.once('spawn', () => { p.unref(); ok() })
  p.once('error', () => { other().then(ok, no) })
})
