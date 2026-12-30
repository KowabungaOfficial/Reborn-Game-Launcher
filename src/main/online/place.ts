import fs from 'node:fs/promises'
import path from 'node:path'
import { ARCHIVE, type SevenZip } from '../archives'
import { findExes } from '../exes'
import { isFile, list, readJson, readText, writeAtomic } from '../fsx'
import { diskError, unpackAll } from './pull'
import type { Work } from './types'

/** What is fetched lies here until the game is set up. */
export const FETCHED = '.reborn-download'
/** The game only comes as a setup program, which the person has to click through. */
export class SetupOnly extends Error { constructor(readonly file: string) { super('setup') } }

/** What was half fetched only counts when it is the same version. */
export async function sameVersion(at: string, mark: string) {
  const note = path.join(at, 'version')
  if ((await readText(note)) === mark) return
  await fs.rm(at, { recursive: true, force: true })
  await fs.mkdir(at, { recursive: true }).catch((e) => { throw diskError(e) ?? e })
  await fs.writeFile(note, mark)
}
export const folderFor = (title: string) => title.replace(/[™®©]/g, '').replace(/\s*[:/\\|]\s*/g, ' - ').replace(/[<>"?*\0-\x1f]/g, '').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim() || 'Game'

/** One folder inside the archive is the game's own folder: use what is in it. */
export async function onlyFolder(dir: string): Promise<string> {
  const top = (await list(dir)).filter((e) => !/^(\.DS_Store|__MACOSX)$/i.test(e.name))
  return top.length === 1 && top[0]!.isDirectory() ? path.join(dir, top[0]!.name) : dir
}
/** Moves files into a folder that may have older ones. What it has besides stays, such as saves. */
export async function moveInto(from: string, to: string): Promise<string[]> {
  const moved: string[] = []
  const go = async (rel: string): Promise<void> => {
    await fs.mkdir(path.join(to, rel), { recursive: true })
    for (const e of await list(path.join(from, rel))) {
      const r = path.join(rel, e.name)
      if (e.isDirectory()) { await go(r); continue }
      await fs.rm(path.join(to, r), { recursive: true, force: true })
      await fs.rename(path.join(from, r), path.join(to, r))
      moved.push(r)
    }
  }
  await go('')
  return moved
}

/**
 * Puts what was fetched into the game's folder: unpacks an archive, or takes a single program as it is. Files of the
 * version before go away, and what the game wrote itself stays, such as saves. `note` remembers which files came with it.
 * Returns the name of the folder that the archive had everything in, because developers count it in their paths.
 */
export async function putInPlace(w: Work, o: { seven: SevenZip; file: string; dir: string; note: string }): Promise<string> {
  const at = path.dirname(o.file), tmp = path.join(at, 'unpacked'), name = path.basename(o.file)
  await fs.rm(tmp, { recursive: true, force: true })
  let from = tmp
  if (ARCHIVE.test(name)) {
    w.tell({ note: 'Unpacking', share: undefined, speed: undefined, left: undefined })
    await unpackAll(o.seven, o.file, tmp, (n) => w.tell({ note: 'Unpacking', share: n }), w.signal)
    if (w.signal.aborted) throw new Error('stopped')
    from = await onlyFolder(tmp)
  } else { await fs.mkdir(tmp, { recursive: true }); await fs.rename(o.file, path.join(tmp, name)) }
  const before = w.dir ? (await readJson<string[]>(o.note)) ?? [] : [], now = await moveInto(from, o.dir), kept = new Set(now)
  for (const f of before) if (!kept.has(f) && !path.isAbsolute(f) && !f.split(/[\\/]/).includes('..')) await fs.rm(path.join(o.dir, f), { force: true }).catch(() => {})
  await fs.mkdir(path.dirname(o.note), { recursive: true })
  await writeAtomic(o.note, JSON.stringify(now))
  await fs.rm(at, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 })
  return from === tmp ? '' : path.basename(from)
}

/** The program to start: the first of `named` that is there, unless that is clearly a helper, or else the likeliest. */
export async function programOf(dir: string, title: string, target: 'windows' | 'linux', named: string[], top: string): Promise<string | undefined> {
  let exe = (await findExes(dir, title, target === 'windows' ? 'win32' : 'linux')).find((e) => e.likely)?.path
  for (const n of named) {
    const parts = n.split(/[\\/]+/).filter((x) => x && x !== '.')
    if (parts.includes('..')) continue
    if (top && parts[0] === top) parts.shift()
    const f = path.join(dir, ...parts)
    if (!parts.length || !(await isFile(f)) || (/crash|unins|redist|setup|report/i.test(path.basename(f)) && exe)) continue
    exe = f
    break
  }
  if (exe && target === 'linux') await fs.chmod(exe, 0o755).catch(() => {})
  return exe
}
