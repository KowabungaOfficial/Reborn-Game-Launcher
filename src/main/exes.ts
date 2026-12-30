import path from 'node:path'
import fs from 'node:fs/promises'
import { list, readJson } from './fsx'
import { normTitle } from '../shared/util'
import type { FolderCandidate } from '../shared/types'

const HELPER = /unins|setup|install|redist|vcredist|dotnet|directx|dxsetup|dxwebsetup|crash|report|handler|updat|patch|helper|cefprocess|cefsubprocess|webhelper|subprocess|easyanticheat|eac_|battleye|be_?service|touchup|cleanup|activation|register|diagnos|benchmark|dedicated|server|config|settings|7z|unrar|ffmpeg|python|editor|shadercompile|UnityCrash|quicksfv|language ?select/i
const SKIP_DIR = /^(__installer|_?commonredist|_?redist(ributables)?|directx|dotnet.*|vcredist.*|support|easyanticheat|battleye|node_modules|mono|\$.*|\..*)$/i

export type Exe = FolderCandidate['exes'][number]

async function isElf(p: string) {
  let h: fs.FileHandle | undefined
  try {
    h = await fs.open(p, 'r')
    const b = Buffer.alloc(18)
    await h.read(b, 0, 18, 0)
    return b.readUInt32BE(0) === 0x7f454c46 && (b[16] === 2 || b[16] === 3)
  } catch { return false } finally { await h?.close() }
}

/** Finds programs that could start the game in `dir`, most likely first. */
export async function findExes(dir: string, title: string, platform: 'win32' | 'linux', maxDepth = 5): Promise<Exe[]> {
  const found: { path: string; rel: string; size: number; score: number }[] = []
  const want = normTitle(title)
  const folder = normTitle(path.basename(dir))
  // GOG games say which program starts them.
  const gogExe = new Set<string>()
  for (const e of await list(dir)) {
    if (/^goggame-\d+\.info$/i.test(e.name)) {
      const info = await readJson(path.join(dir, e.name))
      for (const t of info?.playTasks ?? []) if (t?.isPrimary && t.path) gogExe.add(String(t.path).replace(/\\/g, '/').toLowerCase())
    }
  }
  let budget = 40_000
  const walk = async (d: string, depth: number): Promise<void> => {
    for (const e of await list(d)) {
      if (budget-- <= 0) return
      const p = path.join(d, e.name)
      if (e.isDirectory()) {
        if (depth < maxDepth && !SKIP_DIR.test(e.name)) await walk(p, depth + 1)
        continue
      }
      if (!e.isFile()) continue
      const ext = path.extname(e.name).toLowerCase()
      let ok = ext === '.exe'
      if (platform === 'linux' && !ok) {
        ok = ['.x86_64', '.x86', '.appimage'].includes(ext) || (ext === '.sh' && depth <= 1)
        if (!ok && ext === '' && depth <= 2) ok = await isElf(p)
      }
      if (!ok) continue
      const size = (await fs.stat(p).catch(() => null))?.size ?? 0
      const base = normTitle(e.name.slice(0, e.name.length - ext.length))
      const rel = path.relative(dir, p)
      let score = 0
      if (gogExe.has(rel.replace(/\\/g, '/').toLowerCase())) score += 200
      if (HELPER.test(e.name)) score -= 80
      if (base && (base === want || base === folder)) score += 60
      else if (base.length > 2 && (want.includes(base) || base.includes(want) || folder.includes(base))) score += 35
      const initials = title.split(/[^\p{L}\p{N}]+/u).map((w) => (/^\d+$/.test(w) ? w : w[0] ?? '')).join('').toLowerCase()
      if (initials.length > 1 && base.startsWith(initials)) score += 25
      if (/-(win64|wingdk)-shipping$/i.test(e.name.slice(0, -4))) score += 5 // Unreal: the small exe on top is the right one
      if (/launcher/i.test(e.name)) score -= 10
      score -= depth * 8
      score += Math.min(20, Math.log2(1 + size / 100_000) * 2)
      if (platform === 'linux' && e.name === 'start.sh') score += 80
      found.push({ path: p, rel, size, score })
    }
  }
  await walk(dir, 0)
  found.sort((a, b) => b.score - a.score)
  const best = found[0]
  return found.slice(0, 60).map((f) => ({
    path: f.path, label: f.rel, size: f.size,
    likely: f === best && f.score > 0,
  }))
}

/** "Some.Game.v1.2-GROUP" and "Some_Game" become "Some Game". */
export function titleFromFolder(name: string): string {
  let t = name.replace(/\s*[\[(][^\])]*[\])]\s*/g, ' ')
  t = t.replace(/[ ._-]+v?\d+(\.\d+)+.*$/i, '')
  if (!t.includes(' ')) t = t.replace(/[._]+/g, ' ').replace(/([\p{Ll}])([\p{Lu}])/gu, '$1 $2')
  t = t.replace(/\s+/g, ' ').trim()
  return t || name
}

export async function gogTitle(dir: string): Promise<string | null> {
  for (const e of await list(dir)) {
    if (/^goggame-\d+\.info$/i.test(e.name)) {
      const i = await readJson(path.join(dir, e.name))
      if (i?.name && (!i.rootGameId || i.rootGameId === i.gameId)) return String(i.name)
    }
  }
  return null
}

export async function scanGameFolder(root: string, platform: 'win32' | 'linux', added: (dir: string) => boolean): Promise<FolderCandidate[]> {
  const one = async (dir: string, exes: Exe[]): Promise<FolderCandidate> => ({
    dir, title: (await gogTitle(dir)) ?? titleFromFolder(path.basename(dir)), exes, alreadyAdded: added(dir),
  })
  const out: FolderCandidate[] = []
  const subs = (await list(root)).filter((d) => d.isDirectory() && !SKIP_DIR.test(d.name))
  // A folder with programs right inside it is one game, not a folder of games.
  const direct = (await list(root)).filter((d) => d.isFile() && /\.(exe|x86_64|appimage)$/i.test(d.name) && !HELPER.test(d.name))
  if (direct.length) {
    const exes = await findExes(root, titleFromFolder(path.basename(root)), platform)
    if (exes.length) return [await one(root, exes)]
  }
  for (const s of subs) {
    const dir = path.join(root, s.name)
    const exes = await findExes(dir, titleFromFolder(s.name), platform)
    if (exes.length) out.push(await one(dir, exes))
  }
  return out.sort((a, b) => a.title.localeCompare(b.title))
}
