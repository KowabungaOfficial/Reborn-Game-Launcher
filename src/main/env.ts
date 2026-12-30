import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { parseReg, type RegTree } from './reg'

/** Everything about this PC that the scanners and the save finder need. Tests swap it out. */
export interface Env {
  platform: 'win32' | 'linux'
  home: string
  user: string
  documents: string
  appData: string
  localAppData: string
  localLow: string
  programData: string
  publicDir: string
  programFiles: string[]
  xdgConfig: string
  xdgData: string
  /** Reads a registry key with everything below it. Empty when missing. */
  reg(key: string): Promise<RegTree>
  powershell(script: string, timeout?: number): Promise<string>
  /** Turns a path that a Windows program wrote down into one that can be opened here. */
  local(p: string): string
}

/** The environment for programs we start. An AppImage adds its own library folders, which would break games. */
export function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env }
  const app = e.APPDIR
  if (app) for (const k of ['PATH', 'LD_LIBRARY_PATH', 'XDG_DATA_DIRS', 'GSETTINGS_SCHEMA_DIR', 'QT_PLUGIN_PATH']) {
    const rest = e[k]?.split(':').filter((p) => p && !p.startsWith(app)).join(':')
    if (rest) e[k] = rest; else delete e[k]
  }
  // Steam puts its overlay into everything that it starts. It belongs into games of its own, and stops some others from starting.
  const pre = e.LD_PRELOAD?.split(/[: ]/).filter((p) => p && !p.includes('gameoverlayrenderer')).join(':')
  if (pre) e.LD_PRELOAD = pre; else delete e.LD_PRELOAD
  for (const k of ['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD', 'ELECTRON_RUN_AS_NODE', 'CHROME_DESKTOP']) delete e[k]
  return { ...e, ...extra }
}

export function run(cmd: string, args: string[], timeout = 30_000): Promise<string> {
  return new Promise((res, rej) =>
    execFile(cmd, args, { timeout, env: cleanEnv(), windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (e, out) => (e ? rej(e) : res(out))))
}

const system32 = (exe: string) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', exe)

/** `reg export` writes UTF-16, so names with accents survive (the output of `reg query` loses them). */
async function regRead(key: string): Promise<RegTree> {
  const file = path.join(os.tmpdir(), `rgl-${randomBytes(6).toString('hex')}.reg`)
  try {
    await run(system32('reg.exe'), ['export', key, file, '/y'])
    return parseReg(await fs.readFile(file, 'utf16le'))
  } catch {
    return {}
  } finally {
    fs.rm(file, { force: true }).catch(() => {})
  }
}

export const powershellPath = () => system32(path.join('WindowsPowerShell', 'v1.0', 'powershell.exe'))

async function powershell(script: string, timeout = 60_000): Promise<string> {
  const full = `$ErrorActionPreference='SilentlyContinue';$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8;${script}`
  return run(powershellPath(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(full, 'utf16le').toString('base64')], timeout)
}

export function realEnv(documents: string): Env {
  const home = os.homedir()
  const e = process.env
  const win = process.platform === 'win32'
  const local = e.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
  return {
    platform: win ? 'win32' : 'linux',
    home,
    user: os.userInfo().username,
    documents,
    appData: e.APPDATA || path.join(home, 'AppData', 'Roaming'),
    localAppData: local,
    localLow: path.join(path.dirname(local), 'LocalLow'),
    programData: e.PROGRAMDATA || 'C:\\ProgramData',
    publicDir: e.PUBLIC || 'C:\\Users\\Public',
    programFiles: [...new Set([e['ProgramFiles(x86)'], e.ProgramW6432, e.ProgramFiles].filter((x): x is string => !!x))],
    xdgConfig: e.XDG_CONFIG_HOME || path.join(home, '.config'),
    xdgData: e.XDG_DATA_HOME || path.join(home, '.local', 'share'),
    reg: win ? regRead : async () => ({}),
    powershell: win ? powershell : async () => '',
    local: (p) => path.normalize(p),
  }
}
