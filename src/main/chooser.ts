import fs from 'node:fs/promises'
import path from 'node:path'
import type { ChooserList } from '../shared/types'
import { otherDrives } from './deck'
import type { Env } from './env'
import { isDir, list } from './fsx'

const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare

/** What a folder holds, for choosing something in the launcher itself. `exts`: also files, of these kinds (any, when empty). */
export async function listFolder(dir: string, exts: string[] | undefined, make: string | undefined, env: Env): Promise<ChooserList> {
  let at = path.resolve(dir || env.home)
  // A folder that isn't there yet: the nearest one above it.
  while (!(await isDir(at)) && path.dirname(at) !== at) at = path.dirname(at)
  if (make) {
    const name = make.trim()
    if (!name || /[\\/:*?"<>|\0]/.test(name) || /^\.+$/.test(name)) throw new Error('A folder can’t have this name.')
    at = path.join(at, name)
    await fs.mkdir(at, { recursive: true })
  }
  const rows: ChooserList['rows'] = []
  for (const e of await fs.readdir(at, { withFileTypes: true }).catch(() => { throw new Error('This folder can’t be opened.') })) {
    if (e.name.startsWith('.') || /^(\$recycle\.bin|system volume information|lost\+found)$/i.test(e.name)) continue
    const full = path.join(at, e.name), folder = e.isDirectory() || (e.isSymbolicLink() && (await isDir(full)))
    if (folder) rows.push({ name: e.name, dir: true })
    else if (exts && (!exts.length || exts.includes(path.extname(e.name).slice(1).toLowerCase()))) rows.push({ name: e.name, dir: false, size: (await fs.stat(full).catch(() => null))?.size })
  }
  rows.sort((a, b) => Number(b.dir) - Number(a.dir) || order(a.name, b.name))
  const places = [{ name: 'Home', path: env.home }, { name: 'Downloads', path: path.join(env.home, 'Downloads') }]
  if (env.platform === 'linux') for (const d of await otherDrives()) { const root = path.dirname(d); places.push({ name: /mmcblk|sdcard/i.test(root) ? 'SD card' : path.basename(root), path: root }) } else {
    for (const l of 'CDEFGHIJKLMNOPQRSTUVWXYZ') if ((await list(`${l}:\\`)).length) places.push({ name: `Drive ${l}:`, path: `${l}:\\` })
  }
  const known: typeof places = []
  for (const p of places) if (await isDir(p.path)) known.push(p)
  return { path: at, up: path.dirname(at) !== at ? path.dirname(at) : undefined, places: known, rows: rows.slice(0, 3000) }
}
