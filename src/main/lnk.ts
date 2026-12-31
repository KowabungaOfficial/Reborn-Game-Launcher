import fs from 'node:fs/promises'
import path from 'node:path'
import { normTitle } from '../shared/util'
import type { Env } from './env'
import { isDir, isFile, isInside, list } from './fsx'

export interface Link { target: string; args?: string; cwd?: string }

/** Reads a Windows shortcut: which program it starts, with what, and where. */
export function readLnk(b: Buffer): Link | null {
  if (b.length < 76 || b.readUInt32LE(0) !== 0x4c) return null
  const flags = b.readUInt32LE(20)
  let at = 76, target = ''
  const wide = !!(flags & 0x80), zero = (from: number, two: boolean) => { let e = from; while (e < b.length && (two ? b.readUInt16LE(e) : b[e])) e += two ? 2 : 1; return b.toString(two ? 'utf16le' : 'latin1', from, e) }
  if (flags & 1) at += 2 + b.readUInt16LE(at)
  if (flags & 2) {
    const size = b.readUInt32LE(at), head = b.readUInt32LE(at + 4), kind = b.readUInt32LE(at + 8)
    if (kind & 1) {
      const more = head >= 0x24 ? b.readUInt32LE(at + 28) : 0, tail = head >= 0x24 ? b.readUInt32LE(at + 32) : 0
      target = more ? zero(at + more, true) + (tail ? zero(at + tail, true) : '') : zero(at + b.readUInt32LE(at + 16), false) + zero(at + b.readUInt32LE(at + 24), false)
    }
    at += size
  }
  // Wine counts the zero at the end of a text too, Windows doesn't.
  const texts: (string | undefined)[] = [0x4, 0x8, 0x10, 0x20, 0x40].map((f) => { if (!(flags & f) || at + 2 > b.length) return undefined; const n = b.readUInt16LE(at), from = at + 2; at = from + n * (wide ? 2 : 1); return b.toString(wide ? 'utf16le' : 'latin1', from, at).split('\0')[0] })
  // Some only name their program in a block at the end.
  if (!target) while (at + 8 <= b.length) { const size = b.readUInt32LE(at); if (size < 8) break; if (b.readUInt32LE(at + 4) === 0xa0000001 && at + 268 + 2 < b.length) { target = zero(at + 268, true); break } at += size }
  if (!target) return null
  return { target, cwd: texts[2] || undefined, args: texts[3] || undefined }
}

export interface Start { name: string; exe: string; args?: string; cwd?: string }
const USELESS = /unins|remove|manual|read ?me|website|web ?site|homepage|support|register|license|licence|eula|help|guide|visit|forum|\bfaq\b|handbuch|documentation/i
const OTHER = /config|settings|options|setup|editor|server|benchmark|safe ?mode|tool|dedicated|multiplayer|launcher|mod ?manager|windowed|directx|opengl|vulkan|glide|software/i

/** Reads from the start menu how a game wants to be started. Setups write down there what their makers tested. */
export async function startsOf(env: Env, dir: string, title: string): Promise<Start[]> {
  const win = env.platform === 'win32', found: (Start & { score: number })[] = [], want = normTitle(title)
  const look = async (d: string, depth: number, group: string): Promise<void> => {
    for (const e of await list(d)) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) { if (depth < 3) await look(p, depth + 1, e.name); continue }
      if (!/\.lnk$/i.test(e.name) || found.length > 40) continue
      let l: Link | null = null
      try { l = readLnk(await fs.readFile(p)) } catch { /* not a shortcut */ }
      const name = e.name.slice(0, -4)
      if (!l || USELESS.test(name) || !/\.exe$/i.test(l.target) || /unins/i.test(path.win32.basename(l.target))) continue
      // Some setups were given a link to the game's folder.
      const named = env.local(l.target.replace(/^"|"$/g, '')), exe = isInside(named, dir, win) ? named : await fs.realpath(named).catch(() => named)
      if (!isInside(exe, dir, win) || !(await isFile(exe))) continue
      const cwd = l.cwd ? env.local(l.cwd.replace(/^"|"$/g, '')) : '', n = normTitle(name)
      if (found.some((x) => x.exe === exe && (x.args ?? '') === (l!.args ?? ''))) continue
      found.push({ name: name.replace(/^(play|launch|start)\s+/i, '') || group, exe, args: l.args?.trim() || undefined, cwd: cwd && (await isDir(cwd)) ? cwd : path.dirname(exe), score: (n === want || n === `play${want}` || n === `launch${want}` ? 20 : want.includes(n) || n.includes(want) ? 10 : 0) - (OTHER.test(name.slice(title.length > name.length ? 0 : n.startsWith(want) ? title.length : 0)) ? 15 : 0) })
    }
  }
  for (const root of new Set([path.join(env.programData, 'Microsoft', 'Windows', 'Start Menu'), path.join(env.appData, 'Microsoft', 'Windows', 'Start Menu')])) await look(root, 0, title)
  return found.sort((a, b) => b.score - a.score).map(({ score: _s, ...x }) => x)
}
