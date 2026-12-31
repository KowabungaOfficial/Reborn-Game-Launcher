import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Rclone } from '../cloud/rclone'
import { explain } from '../cloud/rclone'
import type { Env } from '../env'
import { isDir, list } from '../fsx'
import { diskError, Fatal, type Gauge, toDisk } from '../online/pull'
import type { Entry } from './find'
import { head } from './look'

/** One folder of the person's own store: on this PC, on a network drive that the system knows, or on a server that only the launcher signs in to. */
export interface PlaceConf { id: string; /** A folder, or an address such as smb://nas/games. */ path: string; user?: string }

export interface Address { type: 'smb' | 'sftp' | 'ftp' | 'webdav'; host: string; port?: number; user?: string; /** Below the server, with forward slashes: for Windows shares it starts with the share. */ dir: string; tls?: boolean; /** The way it is written down. */ text: string }

/** Understands \\nas\games, //nas/games, nas/games, smb://, sftp://, ftp:// and web folders. */
export function readAddress(given: string): Address | null {
  let t = given.trim().replace(/^"|"$/g, '')
  if (/^[a-z]:[\\/]/i.test(t) || !t) return null
  if (/^[\\/]{2}[^\\/]/.test(t)) t = `smb:${t.replace(/\\/g, '/')}`
  else if (!/^[a-z]+:\/\//i.test(t)) { if (/^[\\/~.]/.test(t) || !/^[\w.-]+(:\d+)?([\\/]|$)/.test(t)) return null; t = `smb://${t.replace(/\\/g, '/')}` }
  let u: URL
  // Only web addresses are taken apart the same way everywhere.
  const scheme = /^([a-z]+):\/\//i.exec(t)?.[1]?.toLowerCase() ?? ''
  try { u = new URL(t.replace(/^[a-z]+:\/\//i, 'http://').replace(/#/g, '%23').replace(/\?/g, '%3F')) } catch { return null }
  const type = scheme === 'smb' || scheme === 'cifs' ? 'smb' : scheme === 'sftp' || scheme === 'ssh' ? 'sftp' : scheme === 'ftp' || scheme === 'ftps' ? 'ftp' : /^(https?|davs?|webdavs?)$/.test(scheme) ? 'webdav' : null
  if (!type || !u.hostname) return null
  const dir = u.pathname.split('/').map((x) => { try { return decodeURIComponent(x) } catch { return x } }).filter((x) => x && x !== '.' && x !== '..').join('/'), tls = scheme === 'ftps' || /^(https|davs|webdavs)$/.test(scheme) || undefined
  const port = u.port ? Number(u.port) : undefined, shown = type === 'webdav' ? (tls ? 'https' : 'http') : type === 'ftp' && tls ? 'ftps' : type
  return { type, host: u.hostname, port, user: decodeURIComponent(u.username) || undefined, dir, tls, text: `${shown}://${u.hostname}${port ? `:${port}` : ''}${dir ? `/${dir}` : ''}` }
}
/** The address as people know it from their own system. */
export const shownAddress = (a: Address, dir = a.dir) => (a.type === 'smb' && !a.port ? `\\\\${a.host}${dir ? `\\${dir.replace(/\//g, '\\')}` : ''}` : `${a.text.slice(0, a.text.length - (a.dir ? a.dir.length + 1 : 0))}${dir ? `/${dir}` : ''}`)

export interface Place {
  conf: PlaceConf
  /** Files have to be copied to this PC before they can be used. */
  far: boolean
  /** Everything in it, or below one of its folders. */
  walk(dir?: string, depth?: number): Promise<Entry[]>
  /** Where a file is, when it can be opened directly. */
  local(rel: string): string | undefined
  head(rel: string, n: number): Promise<Buffer>
  copy(rel: string, to: string, o: { signal: AbortSignal; gauge: Gauge; size: number }): Promise<void>
}

const DEPTH = 6, MANY = 80_000

/** A folder that this PC sees, also one on a network drive. */
export class FolderPlace implements Place {
  constructor(readonly conf: PlaceConf, readonly far: boolean) {}
  async walk(dir = '', depth = DEPTH) {
    const root = this.conf.path, out: Entry[] = [], at = (rel: string) => path.join(root, ...rel.split('/'))
    if (!(await isDir(at(dir)))) throw new Away()
    const read = async (rel: string) => {
      const down: string[] = []
      await Promise.all((await list(at(rel))).map(async (e) => {
        const p = rel ? `${rel}/${e.name}` : e.name, s = e.isFile() || e.isSymbolicLink() ? await fs.stat(at(p)).catch(() => null) : null
        if (s?.isFile()) out.push({ path: p, size: s.size, at: s.mtimeMs })
        else if ((e.isDirectory() || s?.isDirectory()) && !/^(\$recycle\.bin|system volume information|@eadir|#recycle|lost\+found)$/i.test(e.name)) down.push(p)
      }))
      return down
    }
    // Level by level, a few folders at a time: a network drive takes long for each answer.
    let level = [dir]
    for (let n = 0; n <= depth && level.length && out.length < MANY; n++) {
      const next: string[] = [], todo = [...level]
      await Promise.all(Array.from({ length: 8 }, async () => { for (let d; (d = todo.shift()) !== undefined && out.length < MANY; ) next.push(...(await read(d))) }))
      level = next
    }
    return out
  }
  local(rel: string) { return path.join(this.conf.path, ...rel.split('/')) }
  head(rel: string, n: number) { return head(this.local(rel), n) }
  copy(rel: string, to: string, o: { signal: AbortSignal; gauge: Gauge; size: number }) { return copyFile(this.local(rel), to, o) }
}

/** The folder or its drive isn't there right now. */
export class Away extends Error { constructor() { super('It isn’t connected right now.') } }

/** Copies one file and goes on where it stopped. */
export async function copyFile(from: string, to: string, o: { signal: AbortSignal; gauge: Gauge; size: number }) {
  const part = `${to}.part`
  if (await fs.stat(to).then((s) => s.isFile() && s.size === o.size, () => false)) { o.gauge.add(o.size); return }
  await fs.mkdir(path.dirname(to), { recursive: true }).catch((e) => { throw diskError(e) ?? e })
  let have = (await fs.stat(part).catch(() => ({ size: 0 }))).size
  if (have > o.size) have = 0
  o.gauge.add(have)
  const a = await fs.open(from, 'r').catch((e) => { throw e.code === 'ENOENT' || e.code === 'ENOTCONN' || e.code === 'EHOSTDOWN' ? new Fatal('The file isn’t in your store’s folder any more. Is the drive connected?') : new Error(`${path.basename(from)} can’t be read. ${e.message}`) })
  try {
    const z = await fs.open(part, have ? 'r+' : 'w').catch((e) => { throw diskError(e) ?? e })
    try {
      const b = Buffer.allocUnsafe(4 * 1024 * 1024)
      for (;;) {
        if (o.signal.aborted) throw new Error('stopped')
        const { bytesRead: n } = await a.read(b, 0, b.length, have).catch(() => { throw new Error('The connection to the drive was lost. Try again: it goes on where it was.') })
        if (!n) break
        for (let k = 0; k < n; ) k += (await z.write(b, k, n - k, have + k).catch((e) => { throw diskError(e) ?? e })).bytesWritten
        have += n
        o.gauge.add(n)
      }
      if (have !== o.size) { o.gauge.back(have); throw new Error('The file changed while it was being copied. Try again.') }
    } finally { await z.close() }
  } catch (e) { if (/changed while/.test((e as Error).message)) await fs.rm(part, { force: true }); throw e } finally { await a.close() }
  o.gauge.show(true)
  await fs.rename(part, to).catch((e) => { throw diskError(e) ?? e })
}

/** A server that the launcher signs in to by itself, with rclone. Nothing has to be set up in the system for it. */
const STALE = /connection error|(read|write) tcp|broken pipe|connection reset|closed network|\bEOF\b/i

export class NetPlace implements Place {
  readonly far = true
  private addr: Address
  constructor(readonly conf: PlaceConf, private rc: Rclone, private name = remoteName(conf.id)) { this.addr = readAddress(conf.path)! }
  private get fs() { return `${this.name}:${this.addr.type === 'sftp' ? '/' : ''}` }
  private get root() { return this.addr.type === 'webdav' ? '' : this.addr.dir }
  private at(rel: string) { return [this.root, rel].filter(Boolean).join('/') }
  /** rclone keeps connections for later, and some have died by then: trying again gets a new one. */
  private async list(p: Record<string, unknown>, ms: number): Promise<any> {
    for (let n = 0; ; n++) try { return await this.rc.call('operations/list', p, ms) } catch (e) { if (n > 4 || !STALE.test(String(e))) throw e }
  }

  async walk(dir = '', depth = DEPTH): Promise<Entry[]> {
    const from = this.at(dir)
    try {
      const r = await this.list({ fs: this.fs, remote: from, opt: { recurse: true, filesOnly: true, noMimeType: true }, _config: { MaxDepth: depth + 1 } }, 5 * 60_000), strip = this.root ? `${this.root}/` : ''
      return ((r.list ?? []) as any[]).slice(0, MANY).map((f) => ({ path: String(f.Path).startsWith(strip) ? String(f.Path).slice(strip.length) : String(f.Path), size: Number(f.Size) || 0, at: Date.parse(f.ModTime) || 0 }))
    } catch (e) { throw netError(e, this.addr.host) }
  }
  async folders(dir: string): Promise<string[]> {
    try { const r = await this.list({ fs: this.fs, remote: this.at(dir), opt: { dirsOnly: true, noMimeType: true, noModTime: true } }, 60_000); return ((r.list ?? []) as any[]).map((f) => String(f.Name)).filter((n) => !/^[.$@#]|\$$/.test(n)).sort((a, b) => a.localeCompare(b)) } catch (e) { throw netError(e, this.addr.host) }
  }
  local() { return undefined }
  private link(rel: string) { return this.rc.link(this.fs, this.at(rel)) }
  async head(rel: string, n: number) {
    const { url, headers } = await this.link(rel), ask = () => fetch(url, { headers: { ...headers, Range: `bytes=0-${n - 1}` }, signal: AbortSignal.timeout(60_000) })
    let r = await ask()
    if (r.status >= 500) r = await ask()
    if (!r.ok) throw new Error(`error ${r.status}`)
    const b = Buffer.from(await r.arrayBuffer())
    return b.subarray(0, n)
  }
  async copy(rel: string, to: string, o: { signal: AbortSignal; gauge: Gauge; size: number }) {
    await toDisk((u, i) => fetch(u, i), () => this.link(rel), to, { store: this.addr.host, signal: o.signal, gauge: o.gauge, size: o.size })
    if ((await fs.stat(to)).size !== o.size) { await fs.rm(to, { force: true }); throw new Error('The file arrived incomplete. Try again.') }
  }
}
export const remoteName = (id: string) => `rgl-store-${id}`
export const newId = () => randomBytes(4).toString('hex')

export function netError(e: unknown, host: string): Error {
  const m = e instanceof Error ? e.message : String(e)
  if (/no such host|network is unreachable|no route|i\/o timeout|dial tcp|connection refused|timeout:|host is down|connectex/i.test(m) || STALE.test(m)) return Object.assign(new Away(), { message: `${host} doesn’t answer. Is it switched on, and in the same network?` })
  if (/logon|STATUS_ACCESS_DENIED|access is denied|bad username|auth|\b401\b|\b403\b|530 |permission denied|password/i.test(m)) return new Denied(host)
  if (/bad network name|directory not found|not found|\b404\b/i.test(m)) return new Error('This folder isn’t there.')
  if (/didn't find section in config|section.*not found/i.test(m)) return new Denied(host)
  return new Error(explain(e, host))
}
/** The server wants another name or password. */
export class Denied extends Error { constructor(host: string) { super(`${host} wants a user name and password, or the ones you gave aren’t right.`) } }

/** Saves how to sign in to a server. rclone keeps it encrypted. */
export async function signInto(rc: Rclone, id: string, a: Address, user: string, password: string) {
  const parameters: Record<string, unknown> = a.type === 'webdav' ? { url: a.text, vendor: 'other' } : { host: a.host, ...(a.port ? { port: String(a.port) } : {}) }
  if (user) { const [, domain, name] = /^([^\\/]+)[\\/](.+)$/.exec(user) ?? []; parameters.user = name ?? user; if (domain && a.type === 'smb') parameters.domain = domain } else if (a.type === 'smb') parameters.user = 'guest'
  if (password) parameters.pass = password
  if (a.type === 'smb') parameters.idle_timeout = '15s'
  if (a.type === 'ftp' && a.tls) parameters.explicit_tls = 'true'
  await rc.call('config/create', { name: remoteName(id), type: a.type, parameters, opt: { nonInteractive: true, obscure: true } }, 60_000)
}
export const signOutOf = (rc: Rclone, id: string) => rc.call('config/delete', { name: remoteName(id) }).catch(() => {})

const FAR = /^(cifs|smb3?|smbfs|nfs4?|afs|ncpfs|9p|davfs|sshfs|ceph|glusterfs|fuse\.(sshfs|rclone|gvfsd-fuse|kio-fuse|davfs2?|s3fs|glusterfs|smbnetfs))$/i
/** Is this folder on another computer? Then its files are copied first: setups with administrator rights can't see such drives. */
export async function isFar(dir: string, env: Env): Promise<boolean> {
  if (env.platform === 'win32') {
    if (/^[\\/]{2}(?![?.][\\/])/.test(dir)) return true
    const letter = /^([a-z]):/i.exec(dir)?.[1]
    if (!letter) return false
    return (await env.powershell(`[int]([System.IO.DriveInfo]::new('${letter}:')).DriveType`).catch(() => '')).trim() === '4'
  }
  const real = await fs.realpath(dir).catch(() => dir)
  let best = '', type = ''
  for (const l of (await fs.readFile('/proc/mounts', 'utf8').catch(() => '')).split('\n')) {
    const [, at, kind] = l.split(' ').map((x) => x.replace(/\\(\d{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8))))
    if (at && kind && (real === at || real.startsWith(at === '/' ? '/' : `${at}/`)) && at.length >= best.length) { best = at; type = kind }
  }
  return FAR.test(type)
}
