import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/**
 * The portable version: a file with this name next to the program keeps everything in the folder "data" beside it.
 *
 *   data/          settings, library, saves, covers: goes along when the folder is copied or the stick is moved
 *   data/pc/<PC>/  what is only true for one PC: its cloud sign-in (encrypted for that PC), and how far its saves
 *                  agree with the cloud. Otherwise a second PC would take the first one's word for saves it doesn't have.
 */
export const MARK = 'portable.txt'
export const isPortable = (appDir: string) => fs.existsSync(path.join(appDir, MARK))

/** A folder name for this PC and user that a person can recognize. */
export function pcName(host: string, user: string, platform: string): string {
  const plain = `${host}-${user}`.normalize('NFKD').replace(/[^\w-]+/g, '').replace(/^-|-$/g, '').slice(0, 40)
  return `${plain || 'pc'}-${createHash('sha256').update(`${host}\n${user}\n${platform}`).digest('hex').slice(0, 6)}`
}

/** Makes the folders. Throws when the launcher lies somewhere it may not write, such as Program Files or a write-protected stick. */
export function portableDirs(appDir: string, pc: string): { dataDir: string; pcDir: string } {
  const dataDir = path.join(appDir, 'data'), pcDir = path.join(dataDir, 'pc', pc), probe = path.join(pcDir, 'check')
  fs.mkdirSync(pcDir, { recursive: true })
  fs.writeFileSync(probe, '')
  fs.rmSync(probe, { force: true })
  return { dataDir, pcDir }
}

/** What differs between two places of the launcher: "E:\Stick\Launcher" and "F:\Stick\Launcher" are "E:\" and "F:\". */
export function movedBase(old: string, now: string, win: boolean): [string, string] | null {
  const p = win ? path.win32 : path.posix
  const same = (a: string, b: string) => (win ? a.toLowerCase() === b.toLowerCase() : a === b)
  let a = p.resolve(old), b = p.resolve(now)
  if (same(a, b)) return null
  while (p.dirname(a) !== a && p.dirname(b) !== b && same(p.basename(a), p.basename(b))) { a = p.dirname(a); b = p.dirname(b) }
  return [a, b]
}

/**
 * The launcher is somewhere else now, for example because the stick got another drive letter. Games, ROMs and emulators that
 * moved along are found at their new place. A path only changes when nothing is at the old one and something is at the new one,
 * so games on the PC's own drives stay as they are.
 */
export function followMove(files: string[], old: string, now: string, win: boolean, there: (p: string) => boolean = fs.existsSync): number {
  const base = movedBase(old, now, win)
  if (!base) return 0
  const [from, to] = base, sep = win ? '\\' : '/', seen = new Map<string, string>()
  const start = from.endsWith(sep) ? from : from + sep, key = (s: string) => (win ? s.replace(/\//g, '\\').toLowerCase() : s)
  const place = (s: string): string => {
    if (!key(s + sep).startsWith(key(start))) return s
    let r = seen.get(s)
    if (r === undefined) {
      const next = (to.endsWith(sep) ? to : to + sep) + s.slice(start.length)
      seen.set(s, (r = !there(s) && there(next) ? next : s))
    }
    return r
  }
  // An emulator is remembered as "dolphin@E:\Dolphin\Dolphin.exe", with "#core" at the end for RetroArch.
  const text = (s: string) => { const m = /^([a-z0-9]+@)(.*?)(#[\w-]+)?$/is.exec(s); return m ? m[1] + place(m[2]!) + (m[3] ?? '') : place(s) }
  let changed = 0
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') { const r = text(v); if (r !== v) changed++; return r }
    if (Array.isArray(v)) return v.map(walk)
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [text(k), walk(x)]))
    return v
  }
  for (const f of files) {
    let j: unknown
    try { j = JSON.parse(fs.readFileSync(f, 'utf8')) } catch { continue }
    const n = changed, next = walk(j)
    if (changed === n) continue
    fs.writeFileSync(`${f}.new`, JSON.stringify(next, null, 1))
    fs.renameSync(`${f}.new`, f)
  }
  return changed
}

/** Compares where the launcher is with where it was the last time, and corrects what moved along. */
export function settleIn(dataDir: string, pcDir: string, appDir: string, win: boolean): number {
  const note = path.join(dataDir, 'place.json')
  let old: string | undefined
  try { old = JSON.parse(fs.readFileSync(note, 'utf8')).dir } catch { /* first start */ }
  if (old === appDir) return 0
  const n = typeof old === 'string' ? followMove([...['settings.json', 'library.json', 'emulators.json', 'stores/legendary/installed.json'].map((f) => path.join(dataDir, f)), ...['pc.json', 'mods.json', 'downloads.json', 'stores/nile/nile/installed.json'].map((f) => path.join(pcDir, f))], old, appDir, win) : 0
  fs.writeFileSync(note, JSON.stringify({ dir: appDir }))
  return n
}
