import path from 'node:path'
import { systemOfFolder } from '../../shared/systems'
import type { Env } from '../env'
import { isDir, isInside, list, pathKey, readJson, readText, subdirs } from '../fsx'
import { setting, type EmulatorApp } from './apps'

export interface RomFolder { path: string; from: string; hint?: string }

/** ROM folders that are already known to an emulator, or lie where other launchers put them. */
export async function findRomFolders(env: Env, apps: EmulatorApp[]): Promise<RomFolder[]> {
  const linux = env.platform === 'linux', out: RomFolder[] = []
  const add = (p: string | undefined, from: string, hint?: string) => { if (p && path.isAbsolute(p)) out.push({ path: path.normalize(p).replace(/(?<=[^:])[\\/]+$/, ''), from, hint }) }
  const spots: [string, string][] = []
  const bases = [env.home, env.documents]
  if (linux) for (const m of ['/run/media', '/media', '/mnt']) for (const a of await subdirs(m)) bases.push(a, ...(m === '/mnt' ? [] : await subdirs(a)))
  else for (const c of 'CDEFGHIJKLMNOPQRSTUVWXYZ') bases.push(`${c}:\\`)
  for (const b of bases) spots.push([path.join(b, 'Emulation', 'roms'), 'EmuDeck'], [path.join(b, 'RetroBat', 'roms'), 'RetroBat'], [path.join(b, 'retrodeck', 'roms'), 'RetroDECK'], [path.join(b, 'LaunchBox', 'Games'), 'LaunchBox'], [path.join(b, 'ROMs'), ''], [path.join(b, 'roms'), ''], [path.join(b, 'Games', 'ROMs'), ''], [path.join(b, 'Emulators', 'ROMs'), ''], [path.join(b, 'Emulation', 'ROMs'), ''])
  // "Launchers" of this kind have a folder for every console, most of them empty.
  for (const [d, from] of spots) if ((await subdirs(d)).some((s) => systemOfFolder(path.basename(s)))) add(d, from)

  for (const a of apps) {
    const at = a.config[0]
    if (!at) continue
    const id = a.def.id, name = a.def.name
    const lines = async (file: string, key: RegExp) => [...((await readText(file)) ?? '').matchAll(key)].map((m) => m[1]!.trim().replace(/^"|"$/g, '')).filter(Boolean)
    if (id === 'dolphin' || id === 'primehack') {
      const ini = [path.join(at, 'Config', 'Dolphin.ini'), path.join(a.flatpak ? path.join(path.dirname(path.dirname(at)), 'config') : env.xdgConfig, 'dolphin-emu', 'Dolphin.ini')]
      for (const f of ini) for (const p of await lines(f, /^ISOPath\d+\s*=\s*(.+)$/gm)) add(p, name)
    } else if (id === 'pcsx2') for (const f of [path.join(at, 'inis', 'PCSX2.ini'), path.join(at, 'PCSX2.ini')]) for (const p of await lines(f, /^(?:Recursive)?Paths\s*=\s*(.+)$/gm)) add(p, name, 'ps2')
    else if (id === 'duckstation') for (const p of await lines(path.join(at, 'settings.ini'), /^(?:Recursive)?Paths\s*=\s*(.+)$/gm)) add(p, name, 'ps1')
    else if (id === 'cemu') for (const f of [path.join(at, 'settings.xml'), path.join(env.xdgConfig, 'Cemu', 'settings.xml')]) for (const p of /<GamePaths>([\s\S]*?)<\/GamePaths>/.exec((await readText(f)) ?? '')?.[1]?.matchAll(/<Entry>([^<]+)</g) ?? []) add(p[1]!.replace(/&amp;/g, '&'), name, 'wiiu')
    else if (id === 'ryujinx') for (const p of (await readJson<{ game_dirs?: string[] }>(path.join(at, 'Config.json')))?.game_dirs ?? []) add(p, name, 'switch')
    else if (a.def.systems[0] === 'switch' || a.def.systems[0] === '3ds') for (const f of [path.join(at, 'config', 'qt-config.ini'), path.join(env.xdgConfig, path.basename(at), 'qt-config.ini')]) for (const p of await lines(f, /^Paths\\gamedirs\\\d+\\path=(.+)$/gm)) add(p.replace(/\\\\/g, '\\'), name, a.def.systems[0])
    else if (id === 'rpcs3') {
      add(path.join(at, 'dev_hdd0', 'game'), name)
      for (const f of [path.join(at, 'games.yml'), path.join(at, 'config', 'games.yml')]) for (const p of await lines(f, /^\S+:\s*(.+)$/gm)) add(isInside(p, path.join(at, 'dev_hdd0'), !linux) ? undefined : path.dirname(p.replace(/[\\/]+$/, '')), name, 'ps3')
    } else if (id === 'vita3k') add(path.join(at, 'ux0', 'app'), name)
    else if (id === 'shadps4') for (const p of (await lines(path.join(at, 'config.toml'), /^installDirs\s*=\s*\[(.*)\]/gm)).flatMap((l) => [...l.matchAll(/"([^"]+)"|'([^']+)'/g)].map((m) => m[1] ?? m[2]!))) add(p.replace(/\\\\/g, '\\'), name)
    else if (id === 'melonds' || id === 'mgba') add(await setting(path.join(at, id === 'mgba' ? 'config.ini' : 'melonDS.toml'), id === 'mgba' ? 'lastDirectory' : 'LastROMFolder'), name)
    else if (id === 'retroarch') {
      const said = await setting(path.join(at, 'retroarch.cfg'), 'rgui_browser_directory')
      if (said && systemOfFolder(path.basename(said))) add(said, name)
      for (const l of await list(path.join(at, 'playlists'))) if (/\.lpl$/i.test(l.name)) {
        const items = (await readJson<{ items?: { path?: string }[] }>(path.join(at, 'playlists', l.name)))?.items ?? [], dirs = new Map<string, number>()
        for (const i of items) if (i.path) { const d = path.dirname(i.path.split('#')[0]!); dirs.set(d, (dirs.get(d) ?? 0) + 1) }
        for (const [d] of [...dirs].sort((x, y) => y[1] - x[1]).slice(0, 5)) add(d, name, systemOfFolder(l.name.replace(/\.lpl$/i, '')))
      }
    }
  }
  // Never a whole drive or home folder, nothing twice, and nothing inside a folder that is in the list.
  const win = !linux, ok: RomFolder[] = []
  for (const f of out.sort((a, b) => a.path.length - b.path.length)) {
    if (path.dirname(f.path) === f.path || [env.home, env.documents, path.join(env.home, 'Downloads'), path.join(env.home, 'Desktop')].some((x) => pathKey(x, win) === pathKey(f.path, win)) || !(await isDir(f.path))) continue
    const outer = ok.find((o) => isInside(f.path, o.path, win))
    if (outer) { outer.hint ??= pathKey(outer.path, win) === pathKey(f.path, win) ? f.hint : undefined; outer.from ||= f.from } else ok.push(f)
  }
  return ok
}
