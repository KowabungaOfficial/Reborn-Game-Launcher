import fs from 'node:fs/promises'
import { readText } from '../fsx'
import { dig, parseVdf, str, type Vdf } from '../vdf'

/** What Steam knows about an app before it is installed. */
export interface AppInfo { name?: string; type?: string; installdir?: string; systems: string[]; download?: number; disk?: number }

/** One block of Valve's binary key/value format. Since 2024 the names of the keys are kept in one table at the end of the file. */
function binaryVdf(b: Buffer, at: number, names: string[] | null): Vdf {
  let p = at
  const text = () => { const e = b.indexOf(0, p), s = b.toString('utf8', p, e); p = e + 1; return s }
  const block = (depth: number): Vdf => {
    const o: Vdf = {}
    while (p < b.length) {
      const type = b[p++]!
      if (type === 8 || type === 11) break
      const key = (names ? names[(p += 4, b.readUInt32LE(p - 4))] ?? '' : text()).toLowerCase()
      if (type === 0) { if (depth > 24) throw new Error('nested too deep'); o[key] = block(depth + 1) } else if (type === 1) o[key] = text()
      else if (type === 2 || type === 3 || type === 4 || type === 6) { o[key] = String(type === 3 ? b.readFloatLE(p) : b.readInt32LE(p)); p += 4 } else if (type === 7) { o[key] = String(b.readBigUInt64LE(p)); p += 8 } else if (type === 10) { o[key] = String(b.readBigInt64LE(p)); p += 8 } else throw new Error(`unknown type ${type}`)
    }
    return o
  }
  return block(0)
}

/** Reads Steam's appcache/appinfo.vdf for a few apps. */
export async function readAppInfo(file: string, ids: string[]): Promise<Map<string, AppInfo>> {
  const out = new Map<string, AppInfo>(), want = new Set(ids.map(Number))
  const b = await fs.readFile(file).catch(() => null)
  if (!b || b.length < 16) return out
  const version = b.readUInt32LE(0) & 0xff
  if (b.readUInt32LE(0) >>> 8 !== 0x075644 || version < 0x27 || version > 0x29) return out
  let p = 8, names: string[] | null = null
  if (version >= 0x29) {
    let q = Number(b.readBigInt64LE(8))
    p = 16
    names = []
    for (let n = b.readUInt32LE(q), i = ((q += 4), 0); i < n; i++) { const e = b.indexOf(0, q); if (e < 0) break; names.push(b.toString('utf8', q, e)); q = e + 1 }
  }
  // Per app: id, size, then a fixed head (state, time, token, checksum, change number and, since 2022, a second checksum).
  const head = version >= 0x28 ? 60 : 40
  while (p + 8 <= b.length && want.size) {
    const id = b.readUInt32LE(p), size = b.readUInt32LE(p + 4)
    if (!id) break
    if (want.delete(id)) try { out.set(String(id), summary(binaryVdf(b, p + 8 + head, names))) } catch { /* a layout that isn't known: go without */ }
    p += 8 + size
  }
  return out
}

function summary(v: Vdf): AppInfo {
  const a = dig(v, 'appinfo') ?? v, common = dig(a, 'common'), os = process.platform === 'win32' ? 'windows' : 'linux'
  const systems = (str(common, 'oslist') ?? 'windows').split(',').filter(Boolean)
  const target = systems.includes(os) ? os : 'windows'
  let download = 0, disk = 0
  for (const [k, d] of Object.entries(dig(a, 'depots') ?? {})) {
    if (!/^\d+$/.test(k) || typeof d === 'string' || str(d, 'dlcappid') || str(d, 'sharedinstall') || str(d, 'depotfromapp')) continue
    const c = dig(d, 'config'), lang = str(c, 'language'), sys = str(c, 'oslist')
    if ((lang && lang !== 'english') || (sys && !sys.split(',').includes(target)) || str(c, 'lowviolence') === '1' || str(c, 'osarch') === '32' && Object.values(dig(a, 'depots') ?? {}).some((x) => typeof x !== 'string' && str(dig(x, 'config'), 'osarch') === '64')) continue
    const m = dig(d, 'manifests', 'public')
    disk += Number(str(m, 'size') ?? 0) || 0
    download += Number(str(m, 'download') ?? 0) || 0
  }
  return { name: str(common, 'name'), type: str(common, 'type')?.toLowerCase(), installdir: str(dig(a, 'config'), 'installdir'), systems, download: download || undefined, disk: disk || undefined }
}

const q = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

/** A note for Steam: this game should be here. Steam downloads it at its next start. */
export function newManifest(o: { id: string; name: string; installdir: string; owner?: string }): string {
  const rows: [string, string][] = [
    ['appid', o.id], ['Universe', '1'], ['name', o.name], ['StateFlags', '1026'], ['installdir', o.installdir], ['LastUpdated', '0'], ['SizeOnDisk', '0'], ['StagingSize', '0'], ['buildid', '0'], ['LastOwner', o.owner ?? '0'],
    ['UpdateResult', '0'], ['BytesToDownload', '0'], ['BytesDownloaded', '0'], ['BytesToStage', '0'], ['BytesStaged', '0'], ['AutoUpdateBehavior', '0'], ['AllowOtherDownloadsWhileRunning', '0'], ['ScheduledAutoUpdate', '0'],
  ]
  return `"AppState"\n{\n${rows.map(([k, v]) => `\t${q(k)}\t\t${q(v)}\n`).join('')}}\n`
}

export interface ManifestState { flags: number; toGet: number; got: number; toWrite: number; wrote: number; dir?: string; disk: number }
export async function readManifest(file: string): Promise<ManifestState | null> {
  const t = await readText(file), a = t ? dig(parseVdf(t), 'appstate') : undefined
  if (!a) return null
  const n = (k: string) => Number(str(a, k) ?? 0) || 0
  return { flags: n('stateflags'), toGet: n('bytestodownload'), got: n('bytesdownloaded'), toWrite: n('bytestostage'), wrote: n('bytesstaged'), dir: str(a, 'installdir'), disk: n('sizeondisk') }
}

/** Adds a folder to Steam's list of library folders, and leaves everything else in the file as it is. */
export function addLibrary(text: string, folder: string): string {
  const lf = dig(parseVdf(text), 'libraryfolders') ?? {}
  const have = Object.values(lf).map((v) => (typeof v === 'string' ? v : str(v, 'path') ?? ''))
  const key = (p: string) => p.replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase()
  if (have.some((p) => key(p) === key(folder))) return text
  const nl = text.includes('\r\n') ? '\r\n' : '\n', n = Math.max(-1, ...Object.keys(lf).filter((k) => /^\d+$/.test(k)).map(Number)) + 1
  const entry = [`\t"${n}"`, '\t{', `\t\t"path"\t\t${q(folder)}`, '\t\t"label"\t\t""', '\t\t"contentid"\t\t"0"', '\t\t"totalsize"\t\t"0"', '\t\t"update_clean_bytes_tally"\t\t"0"', '\t\t"time_last_update_verified"\t\t"0"', '\t\t"apps"', '\t\t{', '\t\t}', '\t}', ''].join(nl)
  const end = text.lastIndexOf('}')
  if (end < 0 || !dig(parseVdf(text), 'libraryfolders')) return `"libraryfolders"${nl}{${nl}${entry}}${nl}`
  const at = text.lastIndexOf('\n', end) + 1
  return text.slice(0, at) + entry + text.slice(at)
}
