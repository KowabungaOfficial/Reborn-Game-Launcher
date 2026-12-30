import type { Colors, Look } from '../shared/colors'
import nodeFs from 'node:fs'
import path from 'node:path'

/** Electron treats app.asar as a folder. When replacing the app itself, it has to be handled as the plain file it is. */
export const raw: typeof nodeFs.promises = (() => {
  if (process.versions.electron) { try { return require('original-fs').promises } catch { /* not inside Electron */ } }
  return nodeFs.promises
})()

/**
 * Where an update is prepared, inside the launcher's own folder:
 *   app/  the new version, ready to be moved into place
 *   run/  a second copy, which does the moving on Windows (a running program can't move its own files)
 *   old/  the version before, until the new one has started
 */
export const workDir = (dir: string) => path.join(dir, '.update')

/** Written for the new version by the old one, so fields may be added here but never changed. */
export interface Job {
  dir: string
  exe: string
  pid: number
  from: string
  to: string
  bounds?: { x: number; y: number; width: number; height: number }
  dark: boolean
  colors?: Partial<Record<Look, Colors>>
  flags: string[]
}

export const there = (p: string) => raw.lstat(p).then(() => true, () => false)

async function move(from: string, to: string, patience: number) {
  const until = Date.now() + patience
  for (;;) {
    try { return await raw.rename(from, to) } catch (e: any) {
      if (Date.now() > until || !['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(e?.code)) throw e
      await new Promise((r) => setTimeout(r, 150)) // still closing, or looked at by a virus scanner
    }
  }
}

/** Moves the new version in and the old one out. If any part fails, everything goes back to how it was. */
export async function swapIn(dir: string, patience = 20_000) {
  const work = workDir(dir), fresh = path.join(work, 'app'), old = path.join(work, 'old')
  await raw.rm(old, { recursive: true, force: true })
  await raw.mkdir(old, { recursive: true })
  const undo: (() => Promise<void>)[] = []
  try {
    for (const name of await raw.readdir(fresh)) {
      const now = path.join(dir, name)
      if (await there(now)) {
        await move(now, path.join(old, name), patience)
        undo.push(() => move(path.join(old, name), now, 5000))
      }
      await move(path.join(fresh, name), now, patience)
      undo.push(() => move(now, path.join(fresh, name), 5000))
    }
  } catch (e) {
    for (const u of undo.reverse()) await u()
    throw e
  }
}

export async function copyTree(from: string, to: string, onShare: (n: number) => void, signal?: AbortSignal) {
  const files: { rel: string; size: number; mode: number }[] = []
  const walk = async (rel: string): Promise<void> => {
    await raw.mkdir(path.join(to, rel), { recursive: true })
    for (const e of await raw.readdir(path.join(from, rel), { withFileTypes: true })) {
      const r = path.join(rel, e.name)
      if (e.isDirectory()) await walk(r)
      else { const s = await raw.stat(path.join(from, r)); files.push({ rel: r, size: s.size, mode: s.mode }) }
    }
  }
  await walk('')
  const total = files.reduce((n, f) => n + f.size, 0) || 1
  let done = 0
  for (const f of files) {
    if (signal?.aborted) throw new Error('Stopped.')
    await raw.copyFile(path.join(from, f.rel), path.join(to, f.rel))
    onShare((done += f.size) / total)
  }
}

/** Reads the version out of an app.asar without loading it (that would keep the file open). */
export async function asarVersion(file: string): Promise<string | null> {
  let h: nodeFs.promises.FileHandle | undefined
  try {
    h = await raw.open(file, 'r')
    const head = Buffer.alloc(16)
    await h.read(head, 0, 16, 0)
    const size = head.readUInt32LE(12)
    if (size > 50_000_000) return null
    const json = Buffer.alloc(size)
    await h.read(json, 0, size, 16)
    const entry = JSON.parse(json.toString('utf8')).files?.['package.json']
    if (!entry) return null
    const body = Buffer.alloc(entry.size)
    await h.read(body, 0, entry.size, 8 + head.readUInt32LE(4) + Number(entry.offset))
    return JSON.parse(body.toString('utf8')).version ?? null
  } catch { return null } finally { await h?.close() }
}

export async function waitForExit(pid: number, ms: number) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    try { process.kill(pid, 0) } catch (e: any) { if (e?.code !== 'EPERM') return true }
    await new Promise((r) => setTimeout(r, 100))
  }
  return false
}

export async function waitForFile(file: string, ms: number) {
  const until = Date.now() + ms
  while (Date.now() < until) { if (await there(file)) return true; await new Promise((r) => setTimeout(r, 100)) }
  return false
}
