import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { ZipFile } from 'yazl'
import yauzl from 'yauzl'

export async function hashFile(p: string): Promise<string> {
  const h = createHash('sha256')
  await pipeline(createReadStream(p), h)
  return h.digest('hex')
}

/** One value for a whole set of files: same names and contents, same hash. Dates and capitals in names don't count. */
export function combineHashes(items: { name: string; sha: string }[]): string {
  const h = createHash('sha256')
  for (const line of items.map((i) => `${i.name.toLowerCase()}\0${i.sha}\n`).sort()) h.update(line)
  return h.digest('hex')
}

export async function writeZip(out: string, files: { abs: string; name: string; mtime: number }[]) {
  await fs.mkdir(path.dirname(out), { recursive: true })
  const zip = new ZipFile()
  const tmp = out + '.tmp'
  const done = pipeline(zip.outputStream, createWriteStream(tmp))
  const failed = new Promise<never>((_, no) => zip.once('error', no))
  for (const f of files) zip.addFile(f.abs, f.name, { mtime: new Date(Math.max(f.mtime, 315_619_200_000)) })
  zip.end()
  try {
    await Promise.race([done, failed])
    await fs.rename(tmp, out)
  } catch (e) {
    await fs.rm(tmp, { force: true })
    throw e
  }
}

/** Unpacks into `dir` as numbered files, so names from the archive never reach the disk unchecked. */
export function unpack(file: string, dir: string): Promise<{ name: string; tmp: string; sha: string }[]> {
  return new Promise((ok, no) => {
    yauzl.open(file, { lazyEntries: true, validateEntrySizes: true }, (err, zip) => {
      if (err || !zip) return no(new Error('This save file is damaged and can’t be opened.'))
      const out: { name: string; tmp: string; sha: string }[] = []
      const fail = (e: unknown) => { zip.close(); no(e) }
      zip.on('error', () => fail(new Error('This save file is damaged and can’t be opened.')))
      zip.on('end', () => ok(out))
      zip.on('entry', (e: yauzl.Entry) => {
        if (e.fileName.endsWith('/')) return zip.readEntry()
        zip.openReadStream(e, async (er, stream) => {
          if (er || !stream) return fail(er)
          const tmp = path.join(dir, String(out.length))
          const h = createHash('sha256')
          stream.on('data', (d: Buffer) => h.update(d))
          try {
            await pipeline(stream, createWriteStream(tmp))
            out.push({ name: e.fileName, tmp, sha: h.digest('hex') })
            zip.readEntry()
          } catch (x) { fail(x) }
        })
      })
      zip.readEntry()
    })
  })
}
