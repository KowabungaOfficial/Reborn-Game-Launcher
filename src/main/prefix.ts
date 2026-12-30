import fs from 'node:fs/promises'
import path from 'node:path'
import type { Env } from './env'
import { isDir, list, readText, subdirs } from './fsx'
import type { RegTree } from './reg'

/** Reads the registry that Wine keeps as text files inside a prefix. */
export function parseWineReg(text: string, hive: string, into: RegTree) {
  let cur: RegTree[string] | null = null
  for (const line of text.replace(/\\\r?\n\s*/g, '').split(/\r?\n/)) {
    const k = /^\[((?:[^\]\\]|\\.)+)\]/.exec(line)
    if (k) {
      const p = `${hive}\\${k[1]!.replace(/\\\\/g, '\\').replace(/\\x([0-9a-f]{1,4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))}`
      cur = into[p.toUpperCase()] = { path: p, values: {} }
      continue
    }
    const m = cur && /^(?:@|"((?:[^"\\]|\\.)*)")=(?:str\(2\):)?(.*)$/.exec(line)
    if (!m) continue
    const un = (s: string) => s.replace(/\\x([0-9a-f]{1,4})|\\(.)/gi, (_, h, c) => (h ? String.fromCharCode(parseInt(h, 16)) : c === '0' ? '' : c))
    const raw = m[2]!
    if (raw.startsWith('"')) cur!.values[un(m[1] ?? '').toLowerCase()] = un(raw.slice(1, raw.lastIndexOf('"')))
    else if (raw.startsWith('dword:')) cur!.values[un(m[1] ?? '').toLowerCase()] = String(parseInt(raw.slice(6), 16))
  }
}

/** Places where Linux launchers keep Wine prefixes. `root` is the folder that holds drive_c. */
export async function findPrefixes(env: Env, steamLibraries: string[], extra: string[]): Promise<string[]> {
  const h = env.home
  const guesses = [
    path.join(h, '.wine'),
    ...(await subdirs(path.join(h, 'Games', 'umu'))), ...(await subdirs(path.join(h, 'Games', 'Heroic', 'Prefixes'))), ...(await subdirs(path.join(h, 'Games', 'Heroic', 'Prefixes', 'default'))),
    ...(await subdirs(path.join(h, 'Games'))),
    ...(await subdirs(path.join(env.xdgData, 'bottles', 'bottles'))),
    ...(await subdirs(path.join(h, '.var', 'app', 'com.usebottles.bottles', 'data', 'bottles', 'bottles'))),
    ...extra,
  ]
  // Programs added to Steam by hand get ids above 2 billion; normal games are found by the Steam scanner.
  for (const l of steamLibraries) for (const d of await list(path.join(l, 'steamapps', 'compatdata'))) if (Number(d.name) > 2_000_000_000) guesses.push(path.join(l, 'steamapps', 'compatdata', d.name))
  const out = new Map<string, string>()
  for (const g of guesses) for (const p of [path.join(g, 'pfx'), g]) {
    if (!(await isDir(path.join(p, 'drive_c')))) continue
    const real = await fs.realpath(p).catch(() => p)
    if (!out.has(real)) out.set(real, real)
    break
  }
  return [...out.values()]
}

/** Makes the Windows scanners work inside a Wine prefix: same questions, answered from the prefix. */
export async function prefixEnv(env: Env, prefix: string): Promise<Env> {
  const c = path.join(prefix, 'drive_c')
  const users = (await list(path.join(c, 'users'))).filter((d) => d.isDirectory() && d.name !== 'Public').map((d) => d.name)
  const user = users.includes('steamuser') ? 'steamuser' : users.includes(env.user) ? env.user : users[0] ?? 'steamuser'
  const home = path.join(c, 'users', user)
  let tree: Promise<RegTree> | null = null
  const load = async () => {
    const t: RegTree = {}
    const sys = await readText(path.join(prefix, 'system.reg')), usr = await readText(path.join(prefix, 'user.reg'))
    if (sys) parseWineReg(sys, 'HKEY_LOCAL_MACHINE', t)
    if (usr) parseWineReg(usr, 'HKEY_CURRENT_USER', t)
    return t
  }
  const drives = new Map<string, string>()
  for (const d of await list(path.join(prefix, 'dosdevices'))) {
    if (/^[a-z]:$/i.test(d.name)) drives.set(d.name.toLowerCase(), await fs.realpath(path.join(prefix, 'dosdevices', d.name)).catch(() => ''))
  }
  const env2: Env = {
    platform: 'win32', home, user, documents: path.join(home, 'Documents'), appData: path.join(home, 'AppData', 'Roaming'), localAppData: path.join(home, 'AppData', 'Local'),
    localLow: path.join(home, 'AppData', 'LocalLow'), programData: path.join(c, 'ProgramData'), publicDir: path.join(c, 'users', 'Public'),
    programFiles: [path.join(c, 'Program Files (x86)'), path.join(c, 'Program Files')], xdgConfig: env.xdgConfig, xdgData: env.xdgData,
    reg: async (key) => {
      const all = await (tree ??= load())
      const k = key.replace(/^HKLM/, 'HKEY_LOCAL_MACHINE').replace(/^HKCU/, 'HKEY_CURRENT_USER').toUpperCase()
      return Object.fromEntries(Object.entries(all).filter(([p]) => p === k || p.startsWith(k + '\\')))
    },
    powershell: async () => '',
    local: (p) => {
      const m = /^([a-z]:)[\\/]*(.*)$/i.exec(p)
      const root = m && (drives.get(m[1]!.toLowerCase()) || (m[1]!.toLowerCase() === 'c:' ? c : ''))
      return root ? path.join(root, ...m![2]!.split(/[\\/]+/)) : p
    },
  }
  return env2
}
