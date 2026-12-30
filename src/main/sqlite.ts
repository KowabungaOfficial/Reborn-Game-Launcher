import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { exists } from './fsx'

/** Reads another app's database from a copy, so its locks don't matter and it can't be changed. */
export async function querySqlite<T = any>(file: string, sql: string): Promise<T[]> {
  if (!(await exists(file))) return []
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rgl-db-'))
  try {
    const copy = path.join(dir, 'db')
    await fs.copyFile(file, copy)
    for (const ext of ['-wal']) if (await exists(file + ext)) await fs.copyFile(file + ext, copy + ext).catch(() => {})
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(copy)
    try { return db.prepare(sql).all() as T[] } finally { db.close() }
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}
