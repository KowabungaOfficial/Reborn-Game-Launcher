import fs from 'node:fs/promises'
import path from 'node:path'
import { isDir, list, readJson } from './fsx'

export interface Program { bits: 32 | 64; /** Libraries that it asks Windows for, in small letters. */ wants: string[]; /** Made with .NET Framework. */ net?: boolean }

/** Reads from a program or library which other libraries it needs. */
export async function readProgram(file: string): Promise<Program | null> {
  const h = await fs.open(file, 'r').catch(() => null)
  if (!h) return null
  try {
    const at = async (pos: number, n: number) => { const b = Buffer.alloc(n), { bytesRead } = await h.read(b, 0, n, pos); return b.subarray(0, bytesRead) }
    const start = await at(0, 0x40)
    if (start.length < 0x40 || start.toString('latin1', 0, 2) !== 'MZ') return null
    const pe = await at(start.readUInt32LE(0x3c), 24 + 240 + 96 * 40)
    if (pe.length < 24 || pe.toString('latin1', 0, 4) !== 'PE\0\0') return null
    const sections = pe.readUInt16LE(6), size = pe.readUInt16LE(20), wide = pe.readUInt16LE(24) === 0x20b, dirs = 24 + (wide ? 112 : 96)
    const table = 24 + size, rows = Array.from({ length: sections }, (_, i) => table + i * 40).filter((r) => r + 40 <= pe.length).map((r) => ({ va: pe.readUInt32LE(r + 12), len: Math.max(pe.readUInt32LE(r + 8), pe.readUInt32LE(r + 16)), raw: pe.readUInt32LE(r + 20) }))
    const where = (rva: number) => { const s = rows.find((x) => rva >= x.va && rva < x.va + x.len); return s ? rva - s.va + s.raw : -1 }
    const dir = (n: number) => (dirs + n * 8 + 8 <= 24 + size && dirs + n * 8 + 8 <= pe.length ? pe.readUInt32LE(dirs + n * 8) : 0)
    const wants = new Set<string>()
    const name = async (rva: number) => { const p = where(rva); if (p < 0) return; const b = await at(p, 100), end = b.indexOf(0); const t = b.toString('latin1', 0, end < 0 ? b.length : end); if (/^[\w.+\-]+$/.test(t)) wants.add(t.toLowerCase()) }
    const read = async (rva: number, step: number, nameAt: number, more: (b: Buffer, i: number) => number) => {
      const p = rva ? where(rva) : -1
      if (p < 0) return
      const b = await at(p, step * 400)
      for (let i = 0; i + step <= b.length; i += step) { const n = more(b, i + nameAt); if (!n) break; await name(n) }
    }
    await read(dir(1), 20, 12, (b, i) => b.readUInt32LE(i))
    // Libraries that are only loaded when they are used for the first time.
    await read(dir(13), 32, 4, (b, i) => b.readUInt32LE(i))
    return { bits: wide ? 64 : 32, wants: [...wants], net: dir(14) ? true : undefined }
  } finally { await h.close() }
}

interface Need { verb: string; /** Any of these being asked for means that it is needed. */ re: RegExp; /** The files that prove that it is there. */ has: string[]; /** Its notes in the registry or the folder of side-by-side libraries. */ also?: RegExp; /** Where its files are, when that isn't Windows' own folder. */ at?: string }
/** Which of Winetricks' packages brings which library. */
const NEEDS: Need[] = [
  { verb: 'vcrun2022', re: /^(vcruntime140(_1)?|msvcp140(_\w+)?|concrt140|vccorlib140|vcomp140|vcamp140|mfc140u?)\.dll$/, has: ['vcruntime140.dll', 'msvcp140.dll'] },
  { verb: 'vcrun2013', re: /^(msvcr120|msvcp120|vcomp120|vccorlib120|mfc120u?)\.dll$/, has: ['msvcr120.dll', 'msvcp120.dll'] },
  { verb: 'vcrun2012', re: /^(msvcr110|msvcp110|vcomp110|vccorlib110|mfc110u?|atl110)\.dll$/, has: ['msvcr110.dll', 'msvcp110.dll'] },
  { verb: 'vcrun2010', re: /^(msvcr100|msvcp100|vcomp100|mfc100u?|atl100)\.dll$/, has: ['msvcr100.dll', 'msvcp100.dll'] },
  { verb: 'vcrun2008', re: /^(msvcr90|msvcp90|msvcm90|vcomp90|mfc90u?|atl90)\.dll$/, has: [], also: /microsoft\.vc90\.crt/i },
  { verb: 'vcrun2005', re: /^(msvcr80|msvcp80|msvcm80|vcomp|mfc80u?|atl80)\.dll$/, has: [], also: /microsoft\.vc80\.crt/i },
  { verb: 'vcrun2003', re: /^(msvcr71|msvcp71|mfc71u?)\.dll$/, has: ['msvcr71.dll'] },
  { verb: 'mfc42', re: /^mfc42u?\.dll$/, has: ['mfc42.dll'] },
  { verb: 'vb6run', re: /^msvbvm60\.dll$/, has: ['msvbvm60.dll'] },
  { verb: 'd3dx9', re: /^d3dx9_\d\d\.dll$/, has: ['d3dx9_43.dll'] },
  { verb: 'd3dx10', re: /^d3dx10(_\d\d)?\.dll$/, has: ['d3dx10_43.dll'] },
  { verb: 'd3dx11_43', re: /^d3dx11_4[23]\.dll$/, has: ['d3dx11_43.dll'] },
  { verb: 'd3dcompiler_43', re: /^d3dcompiler_(3\d|4[0-3])\.dll$/, has: ['d3dcompiler_43.dll'] },
  { verb: 'd3dcompiler_47', re: /^d3dcompiler_4[67]\.dll$/, has: ['d3dcompiler_47.dll'] },
  { verb: 'openal', re: /^(openal32|wrap_oal)\.dll$/, has: ['openal32.dll'] },
  { verb: 'physx', re: /^(physxloader|physxcore|nxcharacter|physxcooking|physxdevice)\.dll$/, has: ['physxloader.dll'], at: 'Program Files (x86)/NVIDIA Corporation/PhysX/Common' },
  { verb: 'directplay', re: /^(dplayx|dpnet|dpnhpast)\.dll$/, has: ['dplayx.dll'] },
  { verb: 'gfw', re: /^xlive\.dll$/, has: ['xlive.dll'] },
]
const NOT_THE_GAME = /^(__installer|_?commonredist|_?redist(ributables?)?|directx|dotnet.*|vc_?redist.*|support|prereq.*|.*backup.*|\$.*|\..*)$/i

/** Winetricks' names, each with the kinds of programs that need it. */
export type Needed = Record<string, (32 | 64)[]>

/** Looks through a game's programs and libraries. */
export async function gameNeeds(dir: string, exe?: string): Promise<Needed> {
  const files: string[] = [], own = new Set<string>(), nets = new Set<number>()
  let budget = 25_000
  const go = async (d: string, depth: number): Promise<void> => {
    for (const e of await list(d)) {
      if (budget-- <= 0) return
      const p = path.join(d, e.name)
      if (e.isDirectory()) { if (depth < 6 && !NOT_THE_GAME.test(e.name)) await go(p, depth + 1); continue }
      if (/\.dll$/i.test(e.name)) own.add(e.name.toLowerCase())
      if (/\.(exe|dll|asi)$/i.test(e.name) && !/^(unins|vc_?redist|dxsetup|dotnetfx|ndp|oalinst|physx_|ue\d?prereq|crash)/i.test(e.name)) files.push(p)
      // Newer .NET programs say in a file next to them which runtime they want.
      if (/\.runtimeconfig\.json$/i.test(e.name)) { const o = (await readJson(p))?.runtimeOptions; for (const f of [o?.framework, ...(Array.isArray(o?.frameworks) ? o.frameworks : [])]) { const v = /^Microsoft\.(WindowsDesktop|NETCore)\.App$/.test(f?.name ?? '') ? parseInt(f.version) : 0; if (v >= 5) nets.add(v) } }
    }
  }
  await go(dir, 0)
  // The program itself comes first, then what lies next to it.
  const near = exe ? path.dirname(exe) : dir
  files.sort((a, b) => Number(b === exe) - Number(a === exe) || Number(path.dirname(b) === near) - Number(path.dirname(a) === near))
  const out: Needed = {}
  for (const f of files.slice(0, 400)) {
    const p = await readProgram(f).catch(() => null)
    for (const w of p?.wants ?? []) {
      const n = own.has(w) ? undefined : NEEDS.find((x) => x.re.test(w))
      if (n && !out[n.verb]?.includes(p!.bits)) (out[n.verb] ??= []).push(p!.bits)
    }
  }
  for (const v of nets) if (v <= 10) out[`dotnetdesktop${Math.max(6, v)}`] = [64]
  return out
}

/** Wine puts stand-ins of its own into every prefix. They say so in their first bytes. */
async function real(file: string): Promise<boolean> {
  const h = await fs.open(file, 'r').catch(() => null)
  if (!h) return false
  try { const b = Buffer.alloc(0x60), { bytesRead } = await h.read(b, 0, 0x60, 0); return bytesRead > 0x40 && !/^Wine (builtin|placeholder) DLL/.test(b.toString('latin1', 0x40)) } finally { await h.close() }
}

/** Is this package in the prefix, whoever put it there: the game's own setup, Winetricks or the launcher? `root` holds drive_c. Nothing: nobody can tell. */
export async function isThere(verb: string, root: string, bits: (32 | 64)[] = [32]): Promise<boolean | undefined> {
  const win = path.join(root, 'drive_c', 'windows'), sys = path.join(win, 'system32'), wow = path.join(win, 'syswow64')
  const net = /^dotnetdesktop(\d+)$/.exec(verb)
  if (net) { for (const p of ['Program Files', 'Program Files (x86)']) for (const e of await list(path.join(root, 'drive_c', p, 'dotnet', 'shared', 'Microsoft.WindowsDesktop.App'))) if (e.name.startsWith(`${net[1]}.`)) return true; return false }
  const n = NEEDS.find((x) => x.verb === verb)
  if (!n) return undefined
  const kinds = (await isDir(wow)) ? bits : [32]
  if (n.at) return real(path.join(root, 'drive_c', ...n.at.split('/'), 'PhysXLoader.dll')).catch(() => false)
  if (n.also) {
    const found = (await list(path.join(win, 'winsxs'))).map((e) => e.name).filter((x) => n.also!.test(x) && !/deadbeef/i.test(x))
    return kinds.every((b) => found.some((x) => x.toLowerCase().startsWith(b === 64 ? 'amd64_' : 'x86_')))
  }
  // A 64-bit prefix has the 32-bit files in a folder of their own.
  for (const b of kinds) for (const f of n.has) if (!(await real(path.join(b === 32 && (await isDir(wow)) ? wow : sys, f)).catch(() => false))) return false
  return true
}

/** An installer that came with a game, by its name in the list of prerequisites: which package is it? */
export function verbOf(name: string): { verb: string; bits: (32 | 64)[] } | undefined {
  const bits: (32 | 64)[] = /64-bit/.test(name) ? [64] : [32], year = /Visual C\+\+ (20\d\d)/.exec(name)?.[1]
  if (year) return { verb: Number(year) >= 2015 ? 'vcrun2022' : `vcrun${year}`, bits }
  const net = /\.NET Desktop Runtime (\d+)/.exec(name)?.[1]
  if (net) return { verb: `dotnetdesktop${net}`, bits: [64] }
  if (/^OpenAL/.test(name)) return { verb: 'openal', bits: [32] }
  if (/^PhysX/.test(name)) return { verb: 'physx', bits: [32] }
  return undefined
}
