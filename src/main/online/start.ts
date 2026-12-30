import fs from 'node:fs/promises'
import path from 'node:path'
import { findExes } from '../exes'
import { isDir, isFile, list, readText } from '../fsx'
import type { Own, Target } from './types'

/** The program that starts the game. Old DOS and adventure games come with a small script that says how. */
export async function startOf(dir: string, title: string, target: Target): Promise<Pick<Own, 'exe' | 'args' | 'cwd'>> {
  if (target === 'windows') {
    const scripts = (await list(dir)).filter((e) => e.isFile() && /\.bat$/i.test(e.name) && !/unins|setup|install|config|settings|manual|readme/i.test(e.name))
    scripts.sort((a, b) => Number(/^(launch|play|start|run)/i.test(b.name)) - Number(/^(launch|play|start|run)/i.test(a.name)))
    for (const s of scripts) { const found = await fromScript(dir, (await readText(path.join(dir, s.name))) ?? ''); if (found) return found }
  }
  const exe = (await findExes(dir, title, target === 'windows' ? 'win32' : 'linux')).find((e) => e.likely)?.path
  if (exe && target === 'linux') await fs.chmod(exe, 0o755).catch(() => {})
  return { exe, cwd: exe && path.dirname(exe) }
}

/** Reads the line of a script that starts a program lying in the same folder. */
export async function fromScript(dir: string, text: string): Promise<{ exe: string; args?: string; cwd: string } | null> {
  let cwd = dir
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^[\s@]+/, '')
    const cd = /^(?:cd|chdir|pushd)\s+(?:\/d\s+)?"?([^"&|]+?)"?\s*$/i.exec(line)
    if (cd && !/%/.test(cd[1]!.replace(/%~dp0/gi, ''))) { const to = await inside(cwd, cd[1]!.replace(/%~dp0/gi, ''), isDir); if (to) cwd = to; continue }
    const m = /^(?:start\s+(?:""\s+|"[^"]*"\s+(?=["%.\w]))?(?:\/\w+\s+)*)?(?:"([^"]+\.exe)"|(\S+\.exe))\s*(.*)$/i.exec(line)
    if (!m) continue
    const name = (m[1] ?? m[2])!.replace(/%~dp0/gi, ''), args = m[3]!.trim()
    if (/%/.test(name) || /%/.test(args) || /[|<>&]/.test(args)) continue
    const exe = await inside(cwd, name, isFile)
    if (exe) return { exe, args: args || undefined, cwd }
  }
  return null
}
/** Finds a file whatever its letters' case, but never outside the game's folder. */
async function inside(dir: string, rel: string, is: (p: string) => Promise<boolean>): Promise<string | undefined> {
  if (/^([a-z]:|[\\/]{2})/i.test(rel)) return undefined
  let at = dir
  for (const p of rel.split(/[\\/]+/).filter((x) => x && x !== '.')) {
    if (p === '..') return undefined
    const hit = (await list(at)).find((e) => e.name.toLowerCase() === p.toLowerCase())
    if (!hit) return undefined
    at = path.join(at, hit.name)
  }
  return (await is(at)) ? at : undefined
}
