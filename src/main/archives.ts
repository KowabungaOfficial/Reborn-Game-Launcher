import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Env } from './env'
import { run } from './env'
import { isDir, list } from './fsx'

export const ARCHIVE = /\.(zip|7z|rar|iso|img|udf|tar|tgz|tar\.(gz|xz|bz2|zst)|cab|7z\.001|zip\.001|part0*1\.rar|001)$/i
const DISC = /\.(iso|img|udf)$/i

export class PasswordNeeded extends Error { constructor() { super('This file has a password.') } }

/** 7-Zip opens zip, 7z, rar, tar and disc images alike. */
export class SevenZip {
  constructor(private bin: string) {}

  private exec(args: string[], onOut?: (s: string) => void, signal?: AbortSignal): Promise<string> {
    return new Promise((ok, no) => {
      const p = spawn(this.bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal })
      let out = '', err = ''
      p.stdout.setEncoding('utf8').on('data', (d: string) => { if (onOut) onOut(d); else out += d })
      p.stderr.setEncoding('utf8').on('data', (d: string) => { err += d })
      p.once('error', (e) => no((e as any).name === 'AbortError' ? new Error('Stopped.') : new Error('The unpacker (7-Zip) is missing. Reinstall Reborn Game Launcher.')))
      p.once('close', (code) => {
        const all = err + out
        if (code === 0 || code === 1) return ok(out)
        if (/wrong password|encrypted archive|enter password/i.test(all)) return no(new PasswordNeeded())
        if (/no space left|not enough space|disk full/i.test(all)) return no(new Error('There isn’t enough free space to unpack this.'))
        if (/missing volume|unexpected end|volume/i.test(all)) return no(new Error('A part of this archive is missing. Keep all parts in the same folder and pick the first one.'))
        no(new Error('This file can’t be opened. It may be damaged or incomplete.'))
      })
    })
  }

  async files(file: string, password = ''): Promise<{ path: string; size: number }[]> {
    const out = await this.exec(['l', '-slt', '-ba', '-sccUTF-8', `-p${password}`, '--', file])
    const rows: { path: string; size: number }[] = []
    let locked = false
    for (const block of out.split(/\r?\n\r?\n/)) {
      const v = Object.fromEntries(block.split(/\r?\n/).map((l) => { const i = l.indexOf(' = '); return i > 0 ? [l.slice(0, i), l.slice(i + 3)] : ['', ''] }))
      if (v.Encrypted === '+') locked = true
      if (!v.Path || v.Folder === '+' || /^D/.test(v.Attributes ?? '')) continue
      rows.push({ path: v.Path.replace(/\\/g, '/'), size: Number(v.Size) || 0 })
    }
    if (locked) {
      if (!password) throw new PasswordNeeded()
      // The list can be readable while the contents need the password: try one small file.
      const small = [...rows].filter((r) => r.size > 0).sort((a, b) => a.size - b.size)[0]
      if (small) await this.exec(['t', '-sccUTF-8', `-p${password}`, '--', file, small.path])
    }
    return rows
  }

  async unpack(file: string, dir: string, password = '', onShare?: (n: number) => void, signal?: AbortSignal) {
    await fs.mkdir(dir, { recursive: true })
    await this.exec(['x', '-y', '-bso0', '-bsp1', '-sccUTF-8', `-p${password}`, `-o${dir}`, '--', file], (s) => {
      const m = [...s.matchAll(/(\d+)%/g)].pop()
      if (m) onShare?.(Number(m[1]) / 100)
    }, signal)
  }
}

/** Opens a disc image as a drive when the system can, which saves unpacking many gigabytes. */
export async function mountDisc(file: string, env: Env): Promise<{ dir: string; release(): Promise<void> } | null> {
  if (!DISC.test(file)) return null
  if (env.platform === 'win32') {
    const q = file.replace(/'/g, "''")
    const letter = (await env.powershell(`$v = Mount-DiskImage -ImagePath '${q}' -PassThru | Get-Volume; $v.DriveLetter`).catch(() => '')).trim()
    const release = async () => { await env.powershell(`Dismount-DiskImage -ImagePath '${q}' | Out-Null`).catch(() => {}) }
    if (/^[A-Z]$/i.test(letter) && (await isDir(`${letter}:\\`))) return { dir: `${letter}:\\`, release }
    await release()
    return null
  }
  const loop = /as (\/dev\/loop\d+)/.exec(await run('udisksctl', ['loop-setup', '-r', '--no-user-interaction', '-f', file], 15_000).catch(() => ''))?.[1]
  if (!loop) return null
  const release = async () => {
    await run('udisksctl', ['unmount', '-b', loop, '--no-user-interaction']).catch(() => {})
    await run('udisksctl', ['loop-delete', '-b', loop, '--no-user-interaction']).catch(() => {})
  }
  const out = await run('udisksctl', ['mount', '-b', loop, '--no-user-interaction'], 15_000).catch((e) => String(e.message))
  const dir = / at (?:`)?(\/[^'\n]+?)['.]*\s*$/m.exec(out)?.[1]
  if (dir && (await isDir(dir))) return { dir, release }
  await release()
  return null
}

const SETUPISH = /(^|\/)(setup|install|autorun|start|launch)[^/]*\.(exe|msi)$/i
const NOISE = /redist|directx|dxsetup|dotnet|vcredist|unins|crash|support\/|physx|oalinst|acrobat|webview/i

/** Programs that could be the installer, the likely one first. */
export function rankSetups(files: { path: string; size: number }[]): { path: string; likely: boolean }[] {
  const rows = files.filter((f) => /\.(exe|msi|sh)$/i.test(f.path) || /\.(bat|cmd)$/i.test(f.path)).map((f) => {
    let s = 0
    if (SETUPISH.test('/' + f.path)) s += 50
    if (/(^|\/)setup[^/]*\.exe$/i.test(f.path)) s += 20
    if (NOISE.test(f.path)) s -= 90
    if (/\.(bat|cmd)$/i.test(f.path)) s -= 30
    s -= (f.path.split('/').length - 1) * 10
    s += Math.min(8, Math.log10(1 + f.size))
    return { path: f.path, s }
  }).sort((a, b) => b.s - a.s)
  return rows.slice(0, 80).map((r, i) => ({ path: r.path, likely: i === 0 && r.s > 0 }))
}

export async function walkFiles(dir: string, depth = 6): Promise<{ path: string; size: number }[]> {
  const out: { path: string; size: number }[] = []
  const go = async (d: string, rel: string, n: number): Promise<void> => {
    for (const e of await list(d)) {
      if (out.length > 60_000) return
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) { if (n < depth) await go(path.join(d, e.name), r, n + 1) } else if (e.isFile()) out.push({ path: r, size: (await fs.stat(path.join(d, e.name)).catch(() => ({ size: 0 }))).size })
    }
  }
  await go(dir, '', 0)
  return out
}
