import fs from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import path from 'node:path'

export const exists = (p: string) => fs.access(p).then(() => true, () => false)
export const isDir = (p: string) => fs.stat(p).then((s) => s.isDirectory(), () => false)
export const isFile = (p: string) => fs.stat(p).then((s) => s.isFile(), () => false)
export const readText = (p: string) => fs.readFile(p, 'utf8').then((s) => s.replace(/^\uFEFF/, ''), () => null)
export const list = (p: string) => fs.readdir(p, { withFileTypes: true }).catch(() => [])
export const subdirs = async (p: string) => (await list(p)).filter((d) => d.isDirectory()).map((d) => path.join(p, d.name))

export async function readJson<T = any>(p: string): Promise<T | null> {
  const t = await readText(p)
  if (t === null) return null
  try { return JSON.parse(t) } catch { return null }
}

/** Writes to a temporary file first, so a crash never leaves half a file behind. */
export async function writeAtomic(p: string, data: string | Buffer) {
  await fs.mkdir(path.dirname(p), { recursive: true })
  const tmp = `${p}.${randomBytes(4).toString('hex')}.tmp`
  await fs.writeFile(tmp, data)
  await renameRetry(tmp, p)
}

/** Virus scanners on Windows can hold a new file open for a moment. */
export async function renameRetry(from: string, to: string) {
  for (let i = 0; ; i++) {
    try { return await fs.rename(from, to) } catch (e: any) {
      if (i >= 8 || !['EPERM', 'EACCES', 'EBUSY'].includes(e?.code)) { await fs.rm(from, { force: true }).catch(() => {}); throw e }
      await new Promise((r) => setTimeout(r, 40 * (i + 1)))
    }
  }
}

/** Same folder? Windows ignores case and accepts both slashes. */
export function samePath(a: string, b: string, win: boolean) {
  return pathKey(a, win) === pathKey(b, win)
}
export function pathKey(p: string, win: boolean) {
  const s = path.normalize(p).replace(/[\\/]+$/, '')
  return win ? s.replace(/\//g, '\\').toLowerCase() : s
}
export function isInside(child: string, parent: string, win: boolean) {
  const c = pathKey(child, win), p = pathKey(parent, win)
  return c === p || c.startsWith(p + (win ? '\\' : '/')) || (!win && c.startsWith(p + path.sep))
}
