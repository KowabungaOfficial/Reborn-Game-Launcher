import fs from 'node:fs/promises'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'

/** Looks into disc images and packages: which console is it for, and what is its number? */

interface Source { read(at: number, len: number): Promise<Buffer>; size: number }

async function withFile<T>(file: string, fn: (s: Source) => Promise<T>): Promise<T | undefined> {
  let h: fs.FileHandle | undefined
  try {
    h = await fs.open(file, 'r')
    const f = h, size = (await h.stat()).size
    return await fn({ size, async read(at, len) { if (at < 0 || at >= size) return Buffer.alloc(0); const b = Buffer.alloc(Math.min(len, size - at)); const r = await f.read(b, 0, b.length, at); return b.subarray(0, r.bytesRead) } })
  } catch { return undefined } finally { await h?.close().catch(() => {}) }
}

/** PSP images are often packed in blocks of 2 KB. */
async function unpackedCso(s: Source): Promise<Source | null> {
  const h = await s.read(0, 24)
  if (h.toString('latin1', 0, 4) !== 'CISO' || h.readUInt32LE(4) > 0x4000) return null
  const total = Number(h.readBigUInt64LE(8)), block = h.readUInt32LE(16), shift = h[21]!
  if (!block || block > 1 << 20) return null
  return {
    size: total,
    async read(at, len) {
      const out: Buffer[] = []
      for (let b = Math.floor(at / block); b * block < at + len && b * block < total; b++) {
        const i = await s.read(24 + b * 4, 8)
        if (i.length < 8) break
        const a = i.readUInt32LE(0), z = i.readUInt32LE(4)
        const from = (a & 0x7fffffff) * 2 ** shift, to = (z & 0x7fffffff) * 2 ** shift
        const raw = await s.read(from, to - from)
        out.push(a & 0x80000000 ? raw.subarray(0, block) : inflateRawSync(raw, { finishFlush: 2 }))
      }
      const skip = at % block
      return Buffer.concat(out).subarray(skip, skip + len)
    },
  }
}

interface Iso { systemId: string; files: Map<string, { at: number; size: number }>; read(name: string, max?: number): Promise<Buffer | null> }

/** The top folder of a CD or DVD, for plain images and for raw ones with 2352 bytes per sector. */
async function iso(s: Source): Promise<Iso | null> {
  for (const [step, skip] of [[2048, 0], [2352, 24], [2352, 16], [2336, 8]] as const) {
    const sector = async (n: number, len = 2048) => {
      if (step === 2048) return s.read(n * 2048, len)
      const parts: Buffer[] = []
      for (let i = 0; i * 2048 < len; i++) parts.push(await s.read((n + i) * step + skip, 2048))
      return Buffer.concat(parts).subarray(0, len)
    }
    const v = await sector(16)
    if (v.length < 2048 || v.toString('latin1', 1, 6) !== 'CD001') continue
    const dir = await sector(v.readUInt32LE(158), Math.min(v.readUInt32LE(166), 65_536))
    const files = new Map<string, { at: number; size: number }>()
    for (let p = 0; p < dir.length; ) {
      const len = dir[p]!
      if (!len) { p = (Math.floor(p / 2048) + 1) * 2048; continue }
      if (p + 33 > dir.length) break
      const name = dir.toString('latin1', p + 33, p + 33 + dir[p + 32]!).replace(/;\d+$/, '').toUpperCase()
      if (name.length > 1) files.set(name, { at: dir.readUInt32LE(p + 2), size: dir.readUInt32LE(p + 10) })
      p += len
    }
    return { systemId: v.toString('latin1', 8, 40).trim(), files, read: async (n, max = 4096) => { const f = files.get(n); return f ? sector(f.at, Math.min(max, f.size)) : null } }
  }
  return null
}

export interface DiscInfo { system: string; id?: string }

const XBOX = 'MICROSOFT*XBOX*MEDIA'
const id6 = (b: Buffer, at = 0) => { const t = b.toString('latin1', at, at + 6); return /^[A-Z0-9]{4,6}/.test(t) ? t.replace(/[^A-Z0-9]/g, '') : undefined }

/** Which console a disc image is for. Undefined when the file doesn't say. */
export const discInfo = (file: string): Promise<DiscInfo | undefined> => withFile(file, async (s) => {
  const h = await s.read(0, 0x260)
  if (h.length < 64) return undefined
  const tag = h.toString('latin1', 0, 4)
  const nintendo = (b: Buffer, at: number): DiscInfo | undefined => (b.length < at + 32 ? undefined : b.readUInt32BE(at + 0x1c) === 0xc2339f3d ? { system: 'gc', id: id6(b, at) } : b.readUInt32BE(at + 0x18) === 0x5d1c9ea3 ? { system: 'wii', id: id6(b, at) } : undefined)
  if (tag === 'WBFS') return { system: 'wii', id: id6(h, 0x200) }
  if (tag === 'RVZ\x01' || tag === 'WIA\x01') return { system: h.readUInt32BE(0x48) === 1 ? 'gc' : 'wii', id: id6(h, 0x58) }
  if (h.readUInt32LE(0) === 0xb10bc001) return { system: h.readUInt32LE(4) === 0 ? 'gc' : 'wii' }
  if (tag === 'CISO' && h.readUInt32LE(4) >= 0x8000) return nintendo(await s.read(0x8000, 64), 0)
  if (h.toString('latin1', 0, 8) === 'MComprHD') return chd(s, h)
  const direct = nintendo(h, 0)
  if (direct) return direct
  for (const at of [0, 16]) {
    const t = h.toString('latin1', at, at + 16)
    if (t.startsWith('SEGA SEGASATURN')) return { system: 'saturn' }
    if (t.startsWith('SEGA SEGAKATANA')) return { system: 'dreamcast' }
    if (t.startsWith('SEGADISCSYSTEM') || t.startsWith('SEGABOOTDISC')) return { system: 'segacd' }
    if (h[at] === 1 && h.subarray(at + 1, at + 6).every((b) => b === 0x5a)) return { system: '3do' }
  }
  for (const base of [0, 0x18300000, 0xfd90000, 0x2080000]) {
    const x = await s.read(base + 0x10000, 32)
    if (x.toString('latin1', 0, 20) !== XBOX) continue
    const raw = await s.read(base + x.readUInt32LE(20) * 2048, Math.min(x.readUInt32LE(24), 65_536)), at = raw.toString('latin1').toLowerCase().indexOf('default.xex')
    if (at < 14) return { system: 'xbox' }
    return { system: 'xbox360', id: await xexId(s, base + raw.readUInt32LE(at - 10) * 2048) }
  }
  const d = await iso((await unpackedCso(s)) ?? s)
  if (!d) return undefined
  if (d.files.has('PS3_GAME') || d.files.has('PS3_DISC.SFB')) return { system: 'ps3' }
  if (d.files.has('UMD_DATA.BIN') || /^PSP GAME/.test(d.systemId)) return { system: 'psp', id: (await d.read('UMD_DATA.BIN'))?.toString('latin1').split('|')[0]?.replace('-', '').trim() || undefined }
  const cnf = (await d.read('SYSTEM.CNF'))?.toString('latin1')
  if (cnf) return { system: /BOOT2\s*=/i.test(cnf) ? 'ps2' : 'ps1', id: /([A-Z]{4})[_-](\d{3})\.?(\d{2})/i.exec(cnf)?.slice(1).join('').toUpperCase() }
  if (/^PLAYSTATION/.test(d.systemId)) return { system: 'ps1' }
  if (d.files.has('IPL.TXT')) return { system: 'neogeocd' }
  return undefined
})

/** The title number in an Xbox 360 program. */
async function xexId(s: Source, base = 0): Promise<string | undefined> {
  const h = await s.read(base, 4096)
  if (h.length < 0x20 || h.toString('latin1', 0, 4) !== 'XEX2') return undefined
  for (let i = 0, n = h.readUInt32BE(0x14); i < n && 0x20 + i * 8 <= h.length; i++) if (h.readUInt32BE(0x18 + i * 8) === 0x40006) {
    const e = await s.read(base + h.readUInt32BE(0x1c + i * 8), 16)
    return e.length === 16 ? e.subarray(12).toString('hex').toUpperCase() : undefined
  }
  return undefined
}

async function chd(s: Source, h: Buffer): Promise<DiscInfo | undefined> {
  if (h.readUInt32BE(12) !== 5) return undefined
  for (let at = Number(h.readBigUInt64BE(48)), n = 0; at && n < 60; n++) {
    const m = await s.read(at, 16)
    if (m.length < 16) return undefined
    const tag = m.toString('latin1', 0, 4)
    if (tag === 'CHGD' || tag === 'CHGT') return { system: 'dreamcast' }
    if (tag === 'DVD ') return { system: 'ps2' }
    if (tag === 'GDDD') return { system: 'arcade' }
    at = Number(m.readBigUInt64BE(8))
  }
  return undefined
}

/** Values out of a PlayStation PARAM.SFO. */
export function parseSfo(b: Buffer): Record<string, string> {
  const out: Record<string, string> = {}
  if (b.length < 20 || b.readUInt32BE(0) !== 0x00505346) return out
  const keys = b.readUInt32LE(8), data = b.readUInt32LE(12), n = b.readUInt32LE(16)
  for (let i = 0; i < n && 20 + i * 16 + 16 <= b.length; i++) {
    const e = 20 + i * 16, k = keys + b.readUInt16LE(e), fmt = b.readUInt16LE(e + 2), len = b.readUInt32LE(e + 4), v = data + b.readUInt32LE(e + 12)
    const key = b.toString('latin1', k, b.indexOf(0, k))
    out[key] = fmt === 0x0404 ? String(b.readUInt32LE(v)) : b.toString('utf8', v, v + len).replace(/\0.*$/s, '')
  }
  return out
}
export const readSfo = async (file: string) => parseSfo(await fs.readFile(file).catch(() => Buffer.alloc(0)))

/** The number that an emulator files a game's saves under. */
export async function titleIdOf(system: string, rom: string): Promise<string | undefined> {
  const ext = path.extname(rom).slice(1).toLowerCase()
  if (system === 'switch') {
    const said = /\[(01[0-9A-F]{14})\]/i.exec(path.basename(rom))?.[1]
    // A package from the shop names its ticket after the game.
    const ticket = said || !['nsp', 'nsz'].includes(ext) ? undefined : await withFile(rom, async (s) => { const h = await s.read(0, 32_768); return h.toString('latin1', 0, 4) === 'PFS0' ? /(01[0-9a-f]{14})[0-9a-f]{16}\.tik/i.exec(h.toString('latin1'))?.[1] : undefined })
    return (said ?? ticket)?.toUpperCase()
  }
  if (system === 'xbox360') return ext === 'xex' ? withFile(rom, (s) => xexId(s)) : (await discInfo(rom))?.id
  if (system === '3ds') return withFile(rom, async (s) => {
    const h = await s.read(0x100, 0x20), kind = h.toString('latin1', 0, 4)
    if (kind !== 'NCSD' && kind !== 'NCCH') return undefined
    const at = kind === 'NCSD' ? 8 : 0x18
    return Buffer.from(h.subarray(at, at + 8)).reverse().toString('hex').toUpperCase()
  })
  if (['gc', 'wii', 'psp', 'ps1', 'ps2'].includes(system) && ext !== 'm3u') return (await discInfo(rom))?.id
  return undefined
}

/** The names in a zip, without unpacking it. */
export const zipNames = async (file: string): Promise<string[]> => (await withFile(file, async (s) => {
  const tail = await s.read(Math.max(0, s.size - 66_000), 66_000), e = tail.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'))
  if (e < 0) return []
  const dir = await s.read(tail.readUInt32LE(e + 16), Math.min(tail.readUInt32LE(e + 12), 4_000_000)), out: string[] = []
  for (let p = 0; p + 46 <= dir.length && dir.readUInt32LE(p) === 0x02014b50; ) {
    const n = dir.readUInt16LE(p + 28)
    out.push(dir.toString('utf8', p + 46, p + 46 + n))
    p += 46 + n + dir.readUInt16LE(p + 30) + dir.readUInt16LE(p + 32)
  }
  return out
})) ?? []

export const startsWith = (file: string, at: number, text: string) => withFile(file, async (s) => (await s.read(at, text.length)).toString('latin1') === text)
/** Is it something to read, such as a README.md? */
export const isText = async (file: string) => (await withFile(file, async (s) => { const b = await s.read(0, 512); return b.length > 0 && b.every((c) => c >= 32 || c === 9 || c === 10 || c === 13) })) ?? false
