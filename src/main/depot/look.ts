import fs from 'node:fs/promises'
import path from 'node:path'
import { toWine } from '../parts'

/** Which program made a setup. It decides whether the setup can work without asking anything. */
export type SetupKind = 'inno' | 'nsis' | 'msi' | 'installshield' | 'burn' | 'archive' | 'gog-linux' | 'other'

const HEAD = 6 * 1024 * 1024

/** Reads the first part of a file. */
export async function head(file: string, n = HEAD): Promise<Buffer> {
  const h = await fs.open(file, 'r')
  try { const b = Buffer.alloc(Math.min(n, (await h.stat()).size)); let got = 0; while (got < b.length) { const { bytesRead } = await h.read(b, got, b.length - got, got); if (!bytesRead) break; got += bytesRead } return b.subarray(0, got) } finally { await h.close() }
}

/** Where a Windows program ends. What comes after it was added by the maker of a setup. */
export function programEnd(b: Buffer): number | undefined {
  if (b.length < 0x40 || b.toString('latin1', 0, 2) !== 'MZ') return undefined
  const pe = b.readUInt32LE(0x3c)
  if (pe + 24 > b.length || b.toString('latin1', pe, pe + 4) !== 'PE\0\0') return undefined
  const n = b.readUInt16LE(pe + 6), at = pe + 24 + b.readUInt16LE(pe + 20)
  let end = 0
  for (let i = 0; i < n && at + i * 40 + 24 <= b.length; i++) end = Math.max(end, b.readUInt32LE(at + i * 40 + 16) + b.readUInt32LE(at + i * 40 + 20))
  return end || undefined
}

const has = (b: Buffer, t: string) => b.includes(t, 0, 'latin1') || b.includes(Buffer.from(t, 'utf16le'))

/** `size`: how large the whole file is, when only its beginning is here. */
export function kindOf(b: Buffer, name: string): SetupKind | undefined {
  if (b.length > 8 && b.readUInt32BE(0) === 0xd0cf11e0) return 'msi'
  if (/\.(sh|run)$/i.test(name)) return /mojosetup|GOG\.com/i.test(b.toString('latin1', 0, Math.min(b.length, 200_000))) ? 'gog-linux' : 'other'
  if (programEnd(b) === undefined) return undefined
  if (has(b, 'Inno Setup') || has(b, 'JR.Inno.Setup')) return 'inno'
  if (has(b, 'NullsoftInst') || has(b, 'Nullsoft.NSIS') || has(b, 'Nullsoft Install System')) return 'nsis'
  if (b.includes('.wixburn', 0, 'latin1')) return 'burn'
  if (has(b, 'InstallShield')) return 'installshield'
  if (has(b, '7-Zip SFX') || has(b, '7zS.sfx') || has(b, 'WinRAR SFX') || has(b, 'WINRAR.SFX')) return 'archive'
  if (has(b, 'Setup Factory') || has(b, 'Wise Installation') || has(b, 'InstallAware') || has(b, 'Advanced Installer') || has(b, 'Smart Install Maker') || has(b, 'Install Creator')) return 'other'
  return undefined
}
export const setupKind = async (file: string) => (/\.msi$/i.test(file) ? 'msi' : kindOf(await head(file).catch(() => Buffer.alloc(0)), file))

/** A lone program in the store's folder: a setup, or a small game? */
export function judge(b: Buffer, name: string, size: number): 'setup' | 'program' | undefined {
  if (kindOf(b, name)) return 'setup'
  const end = programEnd(b)
  if (end === undefined) return undefined
  // A setup carries its files behind the program itself.
  return size - end > 20e6 && size - end > end ? 'setup' : 'program'
}

/** What to tell a setup so that it puts the game into `dir` without asking. Nothing: it has to be clicked through. */
export function quietArgs(kind: SetupKind | undefined, dir: string, windows: boolean): string[] | undefined {
  const at = windows ? dir : toWine(dir)
  switch (kind) {
    case 'inno': return ['/SP-', '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOGUI', '/MERGETASKS=!desktopicon', `/DIR=${at}`]
    // Its folder comes last and never has quotes, not even with spaces in it.
    case 'nsis': return ['/S', `/D=${at}`]
    case 'msi': return ['/qn', '/norestart', ...['INSTALLDIR', 'INSTALLFOLDER', 'APPDIR', 'TARGETDIR'].map((p) => `${p}=${at}`)]
    case 'gog-linux': return ['--', '--i-agree-to-all-licenses', '--noreadme', '--nooptions', '--noprompt', '--destination', dir]
    default: return undefined
  }
}
/** The folder that a setup with windows shows first. */
export const shownArgs = (kind: SetupKind | undefined, dir: string, windows: boolean): string[] => (kind === 'inno' ? ['/SP-', '/NORESTART', `/DIR=${windows ? dir : toWine(dir)}`] : [])

// ---------------------------------------------------------------- raw disc images

/** How the sectors of a raw image are laid out: where its data starts, how far apart they are, and what comes before each. */
export function layoutOf(b: Buffer): { from: number; step: number; skip: number } | null {
  for (const from of [0, 150 * 2048, 150 * 2352, 150 * 2336, 150 * 2448]) for (const [step, skip] of [[2048, 0], [2352, 16], [2352, 24], [2336, 8], [2448, 16], [2448, 24]] as const) {
    const at = from + 16 * step + skip
    // Every data disc names its format in sector 16.
    if (at + 6 <= b.length && ['CD001', 'BEA01'].includes(b.toString('latin1', at + 1, at + 6))) return { from, step, skip }
  }
  return null
}

/** Turns .bin, .mdf, .nrg and raw .img images into the kind that everything opens. Returns the file to open. */
export async function plainDisc(file: string, to: string, onShare?: (n: number) => void, signal?: AbortSignal): Promise<string> {
  const l = layoutOf(await head(file, 1_200_000))
  if (!l) { if (/\.(iso|img|udf)$/i.test(file)) return file; throw new Error('This disc image has a form that the launcher can’t read.') }
  if (l.step === 2048 && !l.from) { if (/\.(iso|img|udf)$/i.test(file)) return file }
  await fs.mkdir(path.dirname(to), { recursive: true })
  const size = (await fs.stat(file)).size - l.from, count = Math.floor(size / l.step), many = 2048
  const a = await fs.open(file, 'r'), z = await fs.open(to, 'w')
  try {
    const inb = Buffer.alloc(l.step * many), out = Buffer.alloc(2048 * many)
    for (let i = 0; i < count; i += many) {
      if (signal?.aborted) throw new Error('stopped')
      const n = Math.min(many, count - i), { bytesRead } = await a.read(inb, 0, n * l.step, l.from + i * l.step), full = Math.floor(bytesRead / l.step)
      for (let k = 0; k < full; k++) inb.copy(out, k * 2048, k * l.step + l.skip, k * l.step + l.skip + 2048)
      await z.write(out, 0, full * 2048)
      onShare?.((i + full) / count)
      if (full < n) break
    }
  } finally { await a.close(); await z.close() }
  return to
}
