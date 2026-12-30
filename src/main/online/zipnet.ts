import { crc32, createInflateRaw } from 'node:zlib'
import { createReadStream, createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { Fatal, Files, Gauge, Journal, MB, crew, safeJoin } from './pull'
import type { Meterable } from './types'

/** One file inside a large archive on a server. */
export interface Entry { name: string; crc: number; method: number; packed: number; size: number; at: number; dir: boolean }
export type Range = (from: number, to: number, got: (n: number) => void, signal: AbortSignal) => Promise<Buffer>

const bad = () => new Fatal('EA’s download has a layout that the launcher doesn’t know.')
const big = (b: Buffer, at: number) => { const n = Number(b.readBigUInt64LE(at)); if (!Number.isSafeInteger(n)) throw bad(); return n }

/** Reads the list of files at the end of an archive without fetching the rest. */
export async function readDirectory(range: (from: number, to: number) => Promise<Buffer>, length: number): Promise<Entry[]> {
  const from = Math.max(0, length - 128 * 1024), tail = await range(from, length - 1)
  let e = -1
  for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50 && i + 22 + tail.readUInt16LE(i + 20) === tail.length) { e = i; break }
  if (e < 0) throw bad()
  let count = tail.readUInt16LE(e + 10), size = tail.readUInt32LE(e + 12), at = tail.readUInt32LE(e + 16)
  if (count === 0xffff || size === 0xffffffff || at === 0xffffffff) {
    if (e < 20 || tail.readUInt32LE(e - 20) !== 0x07064b50) throw bad()
    const z = big(tail, e - 12), r = z >= from ? tail.subarray(z - from) : await range(z, z + 55)
    if (r.length < 56 || r.readUInt32LE(0) !== 0x06064b50) throw bad()
    count = big(r, 32); size = big(r, 40); at = big(r, 48)
  }
  if (at + size > length || size > 512 * MB) throw bad()
  const d = !size ? Buffer.alloc(0) : at >= from ? tail.subarray(at - from, at - from + size) : await range(at, at + size - 1), out: Entry[] = []
  for (let p = 0; out.length < count; ) {
    if (p + 46 > d.length || d.readUInt32LE(p) !== 0x02014b50) throw bad()
    const flags = d.readUInt16LE(p + 8), n = d.readUInt16LE(p + 28), x = d.readUInt16LE(p + 30), c = d.readUInt16LE(p + 32), raw = d.subarray(p + 46, p + 46 + n)
    const entry: Entry = { name: raw.toString(flags & 0x800 ? 'utf8' : 'latin1').replace(/\\/g, '/'), crc: d.readUInt32LE(p + 16), method: d.readUInt16LE(p + 10), packed: d.readUInt32LE(p + 20), size: d.readUInt32LE(p + 24), at: d.readUInt32LE(p + 42), dir: false }
    // Sizes above 4 GB are in an extra field, and only those that didn't fit.
    for (let q = p + 46 + n, end = q + x; q + 4 <= end; ) {
      const id = d.readUInt16LE(q), len = d.readUInt16LE(q + 2)
      if (id === 1) { let w = q + 4; for (const k of ['size', 'packed', 'at'] as const) if (entry[k] === 0xffffffff) { if (w + 8 > q + 4 + len) throw bad(); entry[k] = big(d, w); w += 8 } }
      q += 4 + len
    }
    if (flags & 1 || ![0, 8].includes(entry.method) || entry.at + entry.packed > length) throw bad()
    entry.dir = entry.name.endsWith('/')
    out.push(entry)
    p += 46 + n + x + c
  }
  return out
}

/** Length of the small header in front of an entry's data. */
const headOf = (b: Buffer, at = 0) => { if (b.length < at + 30 || b.readUInt32LE(at) !== 0x04034b50) throw bad(); return 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28) }

const inflate = (b: Buffer, size: number) => new Promise<Buffer>((ok, no) => {
  const out: Buffer[] = [], z = createInflateRaw()
  let n = 0
  z.on('data', (c: Buffer) => { n += c.length; if (n > size) z.destroy(new Error('too long')); else out.push(c) })
  z.on('end', () => ok(Buffer.concat(out, n)))
  z.on('error', no)
  z.end(b)
})

/** CRC-32 of a file, in pieces, so that the window stays responsive. */
export async function crcOf(file: string, signal?: AbortSignal, seen?: (n: number) => void): Promise<number> {
  let c = 0
  for await (const b of createReadStream(file, { highWaterMark: MB, signal }) as AsyncIterable<Buffer>) { c = crc32(b, c); seen?.(b.length) }
  return c >>> 0
}

const SMALL = 2 * MB, CHUNK = 8 * MB
interface Piece { kind: 'group'; list: number[]; from: number; to: number; size: number }
interface Bit { kind: 'bit'; i: number; from: number; to: number; size: number }

/**
 * Takes the files out of an archive that stays on the server. Small neighbours come in one go, large files in
 * parts that can arrive in any order. Whatever is complete is noted, so a pause only costs the parts on their way.
 */
export async function extract(o: { entries: Entry[]; want: (i: number) => boolean; dir: string; journal: Journal; range: Range; signal: AbortSignal; tell(m: Meterable): void; at?: number; pause?: number; patience?: number }) {
  const { entries, dir, journal: j, signal } = o, files = new Files(), done = (i: number) => j.has(`f${i}`)
  const paths = entries.map((e) => safeJoin(dir, e.name)), todo: (Piece | Bit)[] = [], left = new Map<number, number>()
  let total = 0, have = 0, group: Piece | null = null
  for (const [i, e] of entries.entries()) if (e.dir) await fs.mkdir(paths[i]!, { recursive: true })
  for (const i of entries.map((_, k) => k).filter((k) => !entries[k]!.dir).sort((a, b) => entries[a]!.at - entries[b]!.at)) {
    const e = entries[i]!
    if (!o.want(i)) continue
    total += e.packed
    // Somebody may have deleted files since the last time.
    if (done(i)) { if ((await fs.stat(paths[i]!).catch(() => null))?.size === e.size) { have += e.packed; continue } j.forget(`f${i}`) }
    if (e.packed <= SMALL) {
      // The header in front has a length that only the server knows: 64 KB more than enough is asked for, and what is too much is cut off below.
      const from = e.at, to = e.at + 30 + Buffer.byteLength(e.name) + e.packed
      if (group && from - group.to < 64 * 1024 && to - group.from <= CHUNK) { group.list.push(i); group.to = to; group.size += e.packed } else todo.push((group = { kind: 'group', list: [i], from, to, size: e.packed }))
      continue
    }
    const parts = Math.ceil(e.packed / CHUNK), begun = (await fs.stat(`${paths[i]}.${e.method ? 'rgl-z' : 'rgl-part'}`).catch(() => null))?.size === e.packed
    let missing = 0
    for (let k = 0; k < parts; k++) {
      if (!begun) j.forget(`p${i}:${k}`)
      const from = k * CHUNK, to = Math.min(e.packed, from + CHUNK)
      if (j.has(`p${i}:${k}`)) { have += to - from; continue }
      missing++
      todo.push({ kind: 'bit', i, from, to, size: to - from })
    }
    left.set(i, missing)
  }
  const starts = new Map<number, Promise<number>>(), start = (i: number, s: AbortSignal) => {
    let p = starts.get(i)
    if (!p) { starts.set(i, (p = o.range(entries[i]!.at, entries[i]!.at + 29, () => {}, s).then((b) => entries[i]!.at + headOf(b)))); p.catch(() => starts.delete(i)) }
    return p
  }
  const part = (i: number) => `${paths[i]}.${entries[i]!.method ? 'rgl-z' : 'rgl-part'}`
  /** All parts of a large file are there: unpack it, check it, and give it its name. */
  const finish = async (i: number) => {
    const e = entries[i]!, from = part(i), to = `${paths[i]}.rgl-part`
    await files.close(from)
    let c = 0
    if (e.method) {
      const sum = new Transform({ transform(b, _, cb) { c = crc32(b, c); cb(null, b) } })
      await pipeline(createReadStream(from, { highWaterMark: MB }), createInflateRaw({ chunkSize: 256 * 1024 }), sum, createWriteStream(to, { highWaterMark: 4 * MB }), { signal }).catch((err) => { if (/^Z_/.test(err?.code ?? '')) c = -1; else throw err })
    } else c = await crcOf(from, signal)
    if (c >>> 0 !== e.crc || (await fs.stat(to).catch(() => null))?.size !== e.size) {
      // Damaged on the way: all of it once more.
      for (let k = 0; k * CHUNK < e.packed; k++) j.forget(`p${i}:${k}`)
      await fs.rm(from, { force: true })
      await fs.rm(to, { force: true })
      throw new Fatal('A file arrived damaged. Try again: only that file is fetched once more.')
    }
    await fs.rm(paths[i]!, { force: true })
    await fs.rename(to, paths[i]!)
    if (from !== to) await fs.rm(from, { force: true })
    j.add(`f${i}`)
  }
  const gauge = new Gauge(total, have, o.tell)
  try {
    // Everything was there already, only the last step was missing.
    for (const [i, n] of left) if (!n) { left.delete(i); await finish(i) }
    await crew(todo, {
      at: o.at ?? 8, signal, gauge, pause: o.pause, patience: o.patience,
      async one(p, got, s) {
        if (p.kind === 'bit') {
          const at = await start(p.i, s), b = await o.range(at + p.from, at + p.to - 1, got, s)
          await files.write(part(p.i), b, p.from, entries[p.i]!.packed)
          j.add(`p${p.i}:${p.from / CHUNK}`)
          const n = left.get(p.i)! - 1
          left.set(p.i, n)
          if (!n) await finish(p.i)
          return
        }
        const list = p.list.filter((i) => !done(i))
        let b = await o.range(p.from, p.to - 1, got, s)
        for (const i of list) {
          const e = entries[i]!, a = e.at - p.from, from = a + headOf(b, a), to = from + e.packed
          // The header here was longer than in the list.
          if (to > b.length) b = Buffer.concat([b, await o.range(p.from + b.length, p.from + to - 1, () => {}, s)])
          const raw = b.subarray(from, to), data = e.method ? await inflate(raw, e.size).catch(() => null) : raw
          if (!data || data.length !== e.size || crc32(data) >>> 0 !== e.crc) throw new Error('A file arrived damaged.')
          await fs.rm(paths[i]!, { force: true })
          await files.write(paths[i]!, data, 0, e.size)
          await files.close(paths[i]!)
          j.add(`f${i}`)
        }
      },
    })
  } finally { await files.close(); await j.flush() }
}
