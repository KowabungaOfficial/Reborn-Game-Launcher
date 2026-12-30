import fs from 'node:fs/promises'
import path from 'node:path'
import type { Env } from '../env'
import { isFile, list, writeAtomic } from '../fsx'
import type { Fetch } from '../saves/manifest'
import { both, uninstallEntries } from '../stores/windows'
import { MB } from './pull'
import type { Meterable } from './types'
import { HttpError } from './web'

export type HelperId = 'ea' | 'ubisoft' | 'battlenet' | 'rockstar'
/** `zip`: the setup comes inside an archive. */
export interface Helper { name: string; url: string; file: string; args: string[]; signer: RegExp; zip?: boolean }

/** The stores' own apps. Games need them to start, because they check that the game is yours. Always from the store itself. */
export const HELPERS: Record<HelperId, Helper> = {
  ea: { name: 'the EA app', file: 'EAappInstaller.exe', url: 'https://origin-a.akamaihd.net/EA-Desktop-Client-Download/installer-releases/EAappInstaller.exe', args: ['/quiet', '/norestart', 'EAX_LAUNCH_CLIENT=0', 'IGNORE_INSTALLED=1'], signer: /O="?Electronic Arts/i },
  ubisoft: { name: 'Ubisoft Connect', file: 'UbisoftConnectInstaller.exe', url: 'https://static3.cdn.ubi.com/orbit/launcher_installer/UbisoftConnectInstaller.exe', args: ['/S'], signer: /O="?Ubisoft/i },
  battlenet: { name: 'Battle.net', file: 'Battle.net-Setup.exe', url: 'https://downloader.battle.net/download/getInstaller?os=win&installer=Battle.net-Setup.exe', args: ['--lang=enUS', '--installpath=C:\\Program Files (x86)\\Battle.net'], signer: /O="?Blizzard Entertainment/i },
  rockstar: { name: 'the Rockstar Games Launcher', file: 'Rockstar-Games-Launcher.exe', url: 'https://gamedownloads.rockstargames.com/public/installer/Rockstar-Games-Launcher.exe', args: ['/s', '/f'], signer: /O="?(Rockstar Games|Take-Two Interactive)/i },
}
export const isHelper = (s: string): s is HelperId => s in HELPERS

const first = async (files: string[]) => { for (const f of files) if (await isFile(f)) return f; return undefined }

/** Where a store's app is, on this PC or inside a prefix. */
export async function findHelper(id: HelperId, env: Env): Promise<string | undefined> {
  if (id === 'ea') {
    const v = (await both(env, 'Electronic Arts')).filter((k) => /^ea (desktop|core)$/i.test(k.name)).flatMap((k) => Object.values(k.values)).filter((x) => /^[a-z]:[\\/]/i.test(x)).map((x) => env.local(x))
    const guess = env.programFiles.map((p) => path.join(p, 'Electronic Arts', 'EA Desktop')), deeper = (await Promise.all(guess.map(async (g) => [path.join(g, 'EA Desktop'), ...(await list(g)).filter((d) => d.isDirectory() && /^\d/.test(d.name)).map((d) => path.join(g, d.name, 'EA Desktop'))]))).flat()
    return first([...v.filter((x) => /EADesktop\.exe$/i.test(x)), ...v.filter((x) => /EALauncher\.exe$/i.test(x)), ...[...v, ...deeper].flatMap((d) => [path.join(d, 'EADesktop.exe'), path.join(d, 'EALauncher.exe')])])
  }
  if (id === 'ubisoft') {
    const dir = (await env.reg('HKLM\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher'))['HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432NODE\\UBISOFT\\LAUNCHER']?.values.installdir
    return first([...(dir ? [env.local(dir)] : []), ...env.programFiles.map((p) => path.join(p, 'Ubisoft', 'Ubisoft Game Launcher'))].flatMap((d) => ['UbisoftConnect.exe', 'upc.exe', 'Uplay.exe'].map((f) => path.join(d, f))))
  }
  if (id === 'rockstar') {
    const dir = (await both(env, 'Rockstar Games')).find((k) => k.name.toLowerCase() === 'launcher')?.values.installfolder ?? (await uninstallEntries(env)).find((e) => e.name === 'Rockstar Games Launcher')?.values.installlocation
    return first([...(dir ? [env.local(dir.replace(/^"|"$/g, ''))] : []), ...env.programFiles.map((p) => path.join(p, 'Rockstar Games', 'Launcher'))].map((d) => path.join(d, 'Launcher.exe')))
  }
  const at = (await uninstallEntries(env)).find((e) => e.name.toLowerCase() === 'battle.net')?.values.installlocation
  return first([...(at ? [env.local(at)] : []), ...env.programFiles.map((p) => path.join(p, 'Battle.net'))].flatMap((d) => [path.join(d, 'Battle.net.exe'), path.join(d, 'Battle.net Launcher.exe')]))
}

/** Gets the store's installer and makes sure that it really is the store's. */
export async function fetchHelper(what: HelperId | Helper, o: { dir: string; fetch: Fetch; env: Env; signal?: AbortSignal; tell?(m: Meterable): void; unzip?(archive: string, dir: string): Promise<void> }): Promise<string> {
  const h = typeof what === 'string' ? HELPERS[what] : what, file = path.join(o.dir, h.file), stop = () => { if (o.signal?.aborted) throw new Error('stopped') }
  o.tell?.({ note: `Getting ${h.name}` })
  const r = await o.fetch(h.url, { signal: o.signal, cache: 'no-store' } as RequestInit).catch(() => { stop(); throw new HttpError(0, `${h.name.replace(/^the /, 'The ')} can’t be downloaded right now.`) })
  if (!r.ok || !r.body) throw new HttpError(r.status, `${h.name.replace(/^the /, 'The ')} can’t be downloaded right now (${r.status}).`)
  const bits: Uint8Array[] = [], total = Number(r.headers.get('content-length')) || 0
  let n = 0
  try { for await (const c of r.body as any as AsyncIterable<Uint8Array>) { bits.push(c); n += c.length; if (n > 600 * MB) throw new Error('too large'); if (total) o.tell?.({ note: `Getting ${h.name}`, share: n / total }) } } catch { stop(); throw new HttpError(0, `The download of ${h.name} was cut off.`) }
  let data = Buffer.concat(bits, n)
  if (h.zip && data.toString('latin1', 0, 2) === 'PK') {
    const archive = `${file}.zip`, dir = `${file}.unpacked`
    await writeAtomic(archive, data)
    await fs.rm(dir, { recursive: true, force: true })
    await o.unzip!(archive, dir)
    data = await fs.readFile(path.join(dir, h.file)).catch(() => Buffer.alloc(0))
    await Promise.all([fs.rm(archive, { force: true }), fs.rm(dir, { recursive: true, force: true })])
  }
  if (data.length < 1000 || (/\.msi$/i.test(h.file) ? data.readUInt32BE(0) !== 0xd0cf11e0 : data.toString('latin1', 0, 2) !== 'MZ')) throw new Error(`What came instead of ${h.name} isn’t a program. Try again later.`)
  await writeAtomic(file, data)
  if (o.env.platform === 'win32') {
    const out = (await o.env.powershell(`$s = Get-AuthenticodeSignature -LiteralPath '${file.replace(/'/g, "''")}'; "$($s.Status)|$($s.SignerCertificate.Subject)"`)).trim()
    if (!/^Valid\|/.test(out) || !h.signer.test(out)) { await fs.rm(file, { force: true }); throw new Error(`The installer of ${h.name} isn’t signed by its maker, so it wasn’t started.`) }
  }
  return file
}
