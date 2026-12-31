import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import nacl from 'tweetnacl'
import { cleanEnv } from '../env'
import { exists, writeAtomic } from '../fsx'
import type { Cloud, RemoteFile } from './types'

/** rclone's own format for an encrypted config file, so passwords are encrypted from the very first write. */
export function emptyEncryptedConfig(password: string): string {
  const key = createHash('sha256').update(`[${password}][rclone-config]`).digest()
  const nonce = randomBytes(24)
  const box = nacl.secretbox(Buffer.from('\n'), nonce, key)
  return `# Encrypted rclone configuration File\n\nRCLONE_ENCRYPT_V0:\n${Buffer.concat([nonce, Buffer.from(box)]).toString('base64')}\n`
}

export class RcloneError extends Error {}

/** Runs rclone in the background and talks to it on this PC only, so passwords never appear on a command line. */
export class Rclone {
  private proc: ChildProcess | null = null
  private starting: Promise<string> | null = null
  private auth = ''
  /** Called with sign-in links that rclone prints. */
  onLink?: (url: string) => void

  constructor(private bin: string, private config: string, private password: string) {}

  private async start(): Promise<string> {
    if (!(await exists(this.bin))) throw new RcloneError('The upload helper (rclone) is missing. Reinstall Reborn Game Launcher.')
    if (!(await exists(this.config))) await writeAtomic(this.config, emptyEncryptedConfig(this.password))
    const user = randomBytes(12).toString('hex'), pass = randomBytes(24).toString('hex')
    this.auth = 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64')
    const p = spawn(this.bin, ['rcd', '--rc-addr', '127.0.0.1:0', '--rc-serve', '--rc-serve-no-modtime', '--config', this.config, '--cache-dir', path.join(path.dirname(this.config), 'rclone-cache'), '--contimeout', '15s', '--timeout', '60s', '--retries', '2', '--low-level-retries', '4', '--user-agent', 'Reborn-Game-Launcher'], {
      env: { ...cleanEnv(), RCLONE_CONFIG_PASS: this.password, RCLONE_RC_USER: user, RCLONE_RC_PASS: pass },
      windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    })
    this.proc = p
    return new Promise((ok, no) => {
      let log = ''
      const t = setTimeout(() => { p.kill(); no(new RcloneError('The upload helper did not start.')) }, 20_000)
      p.stderr!.setEncoding('utf8')
      p.stderr!.on('data', (d: string) => {
        log = (log + d).slice(-8000)
        const m = /Serving remote control on (http:\/\/127\.0\.0\.1:\d+)/.exec(log)
        if (m) { clearTimeout(t); ok(m[1]!) }
        const link = /(http:\/\/(?:127\.0\.0\.1|localhost):53682\/auth\?state=[\w-]+)/.exec(d)
        if (link) this.onLink?.(link[1]!)
      })
      p.once('error', (e) => { clearTimeout(t); no(new RcloneError(`The upload helper could not start: ${e.message}`)) })
      p.once('exit', () => {
        clearTimeout(t)
        if (this.proc === p) { this.proc = null; this.starting = null }
        no(new RcloneError(`The upload helper stopped. ${log.trim().split('\n').pop() ?? ''}`))
      })
    })
  }

  async call<T = any>(method: string, params: Record<string, unknown>, timeout = 120_000): Promise<T> {
    this.starting ??= this.start().catch((e) => { this.starting = null; throw e })
    const base = await this.starting
    let res: Response
    try {
      res = await fetch(`${base}/${method}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: this.auth }, body: JSON.stringify(params),
        signal: timeout ? AbortSignal.timeout(timeout) : undefined,
      })
    } catch (e: any) {
      throw new RcloneError(e?.name === 'TimeoutError' ? 'timeout: the cloud took too long to answer' : 'cancelled')
    }
    const body: any = await res.json().catch(() => ({}))
    if (!res.ok) throw new RcloneError(String(body.error ?? `error ${res.status}`))
    return body
  }

  /** The address of a file on one of the servers, for this PC only and with rclone's own password. */
  async link(fs: string, file: string): Promise<{ url: string; headers: Record<string, string> }> {
    this.starting ??= this.start().catch((e) => { this.starting = null; throw e })
    const base = await this.starting, q = (t: string) => t.split('/').map(encodeURIComponent).join('/')
    return { url: `${base}/${encodeURIComponent(`[${fs}]`)}/${q(file)}`, headers: { Authorization: this.auth } }
  }

  /** Stops rclone, which also abandons a sign-in that is waiting for the browser. */
  async stop() {
    const p = this.proc
    this.proc = null
    this.starting = null
    if (!p || p.exitCode !== null) return
    await new Promise<void>((ok) => {
      const t = setTimeout(() => { p.kill('SIGKILL'); ok() }, 2000)
      p.once('exit', () => { clearTimeout(t); ok() })
      p.kill()
    })
  }
}

const NOT_FOUND = /directory not found|object not found|not found|doesn't exist|NoSuchKey|NoSuchBucket/i

export class RcloneCloud implements Cloud {
  /** `root` is an rclone path such as "abc:Reborn Game Launcher" or a folder on this PC. */
  constructor(private rc: Rclone, private root: string, private name: string, private checkRoot?: () => Promise<void>) {}

  private async do<T>(fn: () => Promise<T>): Promise<T> {
    try { await this.checkRoot?.(); return await fn() } catch (e) { throw new Error(explain(e, this.name)) }
  }

  list(dir: string, recursive: boolean): Promise<RemoteFile[]> {
    return this.do(async () => {
      try {
        const r = await this.rc.call('operations/list', { fs: this.root, remote: dir, opt: { recurse: recursive, filesOnly: true, noModTime: true, noMimeType: true } })
        const strip = dir ? dir + '/' : ''
        return (r.list ?? []).map((f: any) => ({ path: f.Path.startsWith(strip) ? f.Path.slice(strip.length) : f.Path, size: f.Size }))
      } catch (e) {
        if (e instanceof RcloneError && /directory not found/i.test(e.message)) return []
        throw e
      }
    })
  }
  upload(local: string, remote: string) {
    return this.do(async () => {
      await this.rc.call('operations/copyfile', { srcFs: path.dirname(local), srcRemote: path.basename(local), dstFs: this.root, dstRemote: remote }, 30 * 60_000)
    })
  }
  download(remote: string, local: string) {
    return this.do(async () => {
      await fs.mkdir(path.dirname(local), { recursive: true })
      await this.rc.call('operations/copyfile', { srcFs: this.root, srcRemote: remote, dstFs: path.dirname(local), dstRemote: path.basename(local) }, 30 * 60_000)
    })
  }
  remove(remote: string) {
    return this.do(async () => {
      try { await this.rc.call('operations/deletefile', { fs: this.root, remote }) } catch (e) {
        if (!(e instanceof RcloneError && NOT_FOUND.test(e.message))) throw e
      }
    })
  }
  async about(): Promise<{ used?: number; total?: number }> {
    try { const r = await this.rc.call('operations/about', { fs: this.root }, 30_000); return { used: r.used, total: r.total } } catch { return {} }
  }
}

/** Says what went wrong in words that help fix it. */
export function explain(e: unknown, name: string): string {
  const m = e instanceof Error ? e.message : String(e)
  if (/shared client_id|client_id.*(disabled|deleted|retired)|disabled_client|deleted_client|invalid_client/i.test(m)) return `${name} no longer accepts the shared sign-in. Use your own client ID, or the ${name} app’s folder.`
  if (/auth webserver|:53682.*in use/i.test(m)) return 'Another program is using the connection that sign-in needs. Wait a minute and try again.'
  if (/no such host|network is unreachable|no route to host|i\/o timeout|dial tcp|connection refused|timeout:|TLS handshake|connectex/i.test(m)) return `Couldn’t reach ${name}. Check your connection and the address.`
  if (/x509|certificate/i.test(m)) return `${name} has a security certificate that this PC doesn’t trust.`
  if (/insufficient.?storage|quota|storage.?full|507|no space left|over.?quota/i.test(m)) return `${name} is full.`
  if (/2fa|two.?factor|EMFARequired|multi-factor/i.test(m)) return `${name} asked for a two-factor code, or the code was wrong. Try again with a fresh code.`
  if (/invalid_grant|token (has )?expired|couldn't fetch token|empty token|reconnect|re-?auth/i.test(m)) return `The sign-in to ${name} has expired. Connect again in Settings.`
  if (/\b401\b|unauthori[sz]ed|incorrect.*password|invalid.*(credential|password|login)|InvalidAccessKeyId|SignatureDoesNotMatch|ENOENT|user\) not found|wrong password|\b403\b|AccessDenied|forbidden/i.test(m)) return `${name} refused the sign-in. Check what you typed and try again.`
  if (/NoSuchBucket|bucket.*(not found|does not exist)/i.test(m)) return 'That bucket doesn’t exist.'
  if (/\b429\b|rate.?limit|too many requests/i.test(m)) return `${name} is limiting requests right now. Try again in a few minutes.`
  const first = m.split('\n')[0]!.slice(0, 220)
  return `${name}: ${first}`
}
