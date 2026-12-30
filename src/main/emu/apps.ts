import fs from 'node:fs/promises'
import path from 'node:path'
import { SYSTEMS, system } from '../../shared/systems'
import type { LaunchSpec } from '../../shared/types'
import type { Env } from '../env'
import { exists, isDir, isFile, list, readText } from '../fsx'
import { steamLibraries, steamRoot } from '../stores/steam'
import { uninstallEntries } from '../stores/windows'

/**
 * How emulators are found and started. The start options are those of Playnite's emulator definitions
 * (github.com/JosefNemec/Playnite, MIT) and of the emulators' own documentation.
 */
export interface EmulatorDef {
  id: string
  name: string
  /** Empty for RetroArch: its installed cores decide. */
  systems: string[]
  win: RegExp
  /** Names of its program on Linux. */
  bin?: string[]
  flatpak?: string[]
  appimage?: RegExp
  /** File types it can't open although its system uses them. */
  not?: string[]
  /** Only plays games that lie in its own folder. */
  only?: RegExp
  /** Opens a list of discs, so that they can be changed while playing. */
  m3u?: boolean
  args(rom: string, system: string, id: string | undefined, win: boolean): string[]
}

const ARES: Record<string, string> = {
  nes: 'Famicom', fds: 'Famicom Disk System', snes: 'Super Famicom', n64: 'Nintendo 64', gb: 'Game Boy', gbc: 'Game Boy Color', gba: 'Game Boy Advance', genesis: 'Mega Drive', '32x': 'Mega 32X', segacd: 'Mega CD', saturn: 'Saturn',
  sms: 'Master System', gg: 'Game Gear', sg1000: 'SG-1000', pce: 'PC Engine', pcecd: 'PC Engine CD', ngp: 'Neo Geo Pocket', ngpc: 'Neo Geo Pocket Color', ws: 'WonderSwan', wsc: 'WonderSwan Color', coleco: 'ColecoVision', ps1: 'PlayStation', msx: 'MSX',
}
const ZIPS = ['zip', '7z']
/** RetroDECK's own folder for games. What stands after it is the console. */
export const RETRODECK = /^(.*[\\/]retrodeck)[\\/]roms[\\/]([^\\/]+)[\\/]/i
const yuzuLike = (id: string, name: string, flatpak: string[] = []): EmulatorDef => ({
  id, name, systems: ['switch'], win: new RegExp(`^${id}\\.exe$`, 'i'), bin: [id], flatpak, appimage: new RegExp(`^${id}[-_.].*\\.appimage$`, 'i'), args: (r) => ['-f', '-g', r],
})

export const EMULATORS: EmulatorDef[] = [
  // It has an emulator for every console and picks one by the folder that the game is in.
  { id: 'retrodeck', name: 'RetroDECK', systems: SYSTEMS.map((s) => s.id), win: /$^/, flatpak: ['net.retrodeck.retrodeck'], only: RETRODECK, m3u: false, args: (r) => [r] },
  { id: 'retroarch', name: 'RetroArch', systems: [], win: /^retroarch\.exe$/i, bin: ['retroarch', 'retroarch.sh'], flatpak: ['org.libretro.RetroArch'], appimage: /^retroarch.*\.appimage$/i, m3u: true, args: (r) => ['-f', r] },
  { id: 'dolphin', name: 'Dolphin', systems: ['gc', 'wii'], win: /^dolphin\.exe$/i, bin: ['dolphin-emu'], flatpak: ['org.DolphinEmu.dolphin-emu'], appimage: /^dolphin.*\.appimage$/i, m3u: true, args: (r) => ['--batch', '--config=Dolphin.Display.Fullscreen=True', `--exec=${r}`] },
  { id: 'primehack', name: 'PrimeHack', systems: ['wii', 'gc'], win: /^primehack\.exe$/i, bin: ['primehack'], flatpak: ['io.github.shiiion.primehack'], appimage: /^primehack.*\.appimage$/i, m3u: true, args: (r) => ['--batch', '--config=Dolphin.Display.Fullscreen=True', `--exec=${r}`] },
  { id: 'pcsx2', name: 'PCSX2', systems: ['ps2'], win: /^pcsx2(-qt)?(x64)?(-avx2)?\.exe$/i, bin: ['pcsx2-qt', 'pcsx2'], flatpak: ['net.pcsx2.PCSX2'], appimage: /^pcsx2.*\.appimage$/i, not: ['cue', 'm3u', 'ccd', 'mds'], args: (r) => ['-batch', '-fullscreen', '--', r] },
  { id: 'duckstation', name: 'DuckStation', systems: ['ps1'], win: /^duckstation.*\.exe$/i, bin: ['duckstation-qt'], flatpak: ['org.duckstation.DuckStation'], appimage: /^duckstation.*\.appimage$/i, m3u: true, args: (r) => ['-batch', '-fullscreen', '--', r] },
  { id: 'ppsspp', name: 'PPSSPP', systems: ['psp'], win: /^ppssppwindows(64)?\.exe$/i, bin: ['PPSSPPSDL', 'PPSSPPQt', 'ppsspp', 'ppsspp-qt', 'ppsspp-sdl'], flatpak: ['org.ppsspp.PPSSPP'], appimage: /^ppsspp.*\.appimage$/i, not: ZIPS, args: (r) => [r, '--pause-menu-exit', '--fullscreen'] },
  { id: 'rpcs3', name: 'RPCS3', systems: ['ps3'], win: /^rpcs3\.exe$/i, bin: ['rpcs3'], flatpak: ['net.rpcs3.RPCS3'], appimage: /^rpcs3.*\.appimage$/i, args: (r) => ['--no-gui', '--fullscreen', r] },
  { id: 'shadps4', name: 'shadPS4', systems: ['ps4'], win: /^shadps4(-sdl)?\.exe$/i, bin: ['shadps4'], flatpak: ['net.shadps4.shadPS4'], appimage: /^shadps4.*\.appimage$/i, args: (r) => ['-g', r] },
  { id: 'vita3k', name: 'Vita3K', systems: ['vita'], win: /^vita3k\.exe$/i, bin: ['Vita3K', 'vita3k'], appimage: /^vita3k.*\.appimage$/i, args: (r, _s, id) => ['--fullscreen', ...(id ? ['--installed-path', id] : [r])] },
  { id: 'cemu', name: 'Cemu', systems: ['wiiu'], win: /^cemu(_release)?\.exe$/i, bin: ['cemu', 'Cemu'], flatpak: ['info.cemu.Cemu'], appimage: /^cemu.*\.appimage$/i, args: (r) => ['-f', '-g', r] },
  { id: 'xemu', name: 'xemu', systems: ['xbox'], win: /^xemu\.exe$/i, bin: ['xemu'], flatpak: ['app.xemu.xemu'], appimage: /^xemu.*\.appimage$/i, args: (r) => ['-full-screen', '-dvd_path', r] },
  { id: 'xenia', name: 'Xenia', systems: ['xbox360'], win: /^xenia(_canary(_netplay)?|-canary)?\.exe$/i, args: (r) => [r, '--fullscreen=true'] },
  { id: 'azahar', name: 'Azahar', systems: ['3ds'], win: /^azahar\.exe$/i, bin: ['azahar'], flatpak: ['org.azahar_emu.Azahar'], appimage: /^azahar.*\.appimage$/i, not: ZIPS, args: (r) => ['-f', r] },
  { id: 'lime3ds', name: 'Lime3DS', systems: ['3ds'], win: /^lime(-qt|3ds(-gui)?)\.exe$/i, bin: ['lime3ds-gui', 'lime3ds'], flatpak: ['io.github.lime3ds.Lime3DS'], appimage: /^lime3ds.*\.appimage$/i, not: ZIPS, args: (r) => ['-f', r] },
  { id: 'citra', name: 'Citra', systems: ['3ds'], win: /^citra-qt\.exe$/i, bin: ['citra-qt'], flatpak: ['org.citra_emu.citra'], appimage: /^citra.*\.appimage$/i, not: [...ZIPS, 'zcci'], args: (r) => [r] },
  { id: 'ryujinx', name: 'Ryujinx', systems: ['switch'], win: /^ryujinx(\.ava)?\.exe$/i, bin: ['Ryujinx', 'ryujinx', 'Ryujinx.sh'], flatpak: ['io.github.ryubing.Ryujinx', 'org.ryujinx.Ryujinx'], appimage: /^ryujinx.*\.appimage$/i, not: ['nsz', 'xcz'], args: (r) => ['--fullscreen', r] },
  yuzuLike('eden', 'Eden', ['dev.eden_emu.eden']), yuzuLike('citron', 'Citron', ['org.citron_emu.citron']), yuzuLike('sudachi', 'Sudachi'), yuzuLike('suyu', 'suyu', ['dev.suyu_emu.suyu']), yuzuLike('yuzu', 'yuzu', ['org.yuzu_emu.yuzu']),
  { id: 'melonds', name: 'melonDS', systems: ['nds'], win: /^melonds\.exe$/i, bin: ['melonDS'], flatpak: ['net.kuribo64.melonDS'], appimage: /^melonds.*\.appimage$/i, not: ['7z', 'bin', 'rom'], args: (r) => ['-f', r] },
  { id: 'desmume', name: 'DeSmuME', systems: ['nds'], win: /^desmume.*\.exe$/i, bin: ['desmume'], flatpak: ['org.desmume.DeSmuME'], args: (r) => [r] },
  { id: 'mgba', name: 'mGBA', systems: ['gba', 'gb', 'gbc'], win: /^mgba\.exe$/i, bin: ['mgba-qt', 'mgba'], flatpak: ['io.mgba.mGBA'], appimage: /^mgba.*\.appimage$/i, args: (r) => ['-f', r] },
  { id: 'mesen', name: 'Mesen', systems: ['nes', 'snes', 'fds', 'gb', 'gbc', 'gba', 'sms', 'gg', 'pce', 'pcecd', 'ws', 'wsc', 'sg1000', 'coleco'], win: /^mesen\.exe$/i, bin: ['Mesen', 'mesen'], appimage: /^mesen.*\.appimage$/i, args: (r, _s, _i, win) => [win ? '/fullscreen' : '--fullscreen', r] },
  { id: 'snes9x', name: 'Snes9x', systems: ['snes'], win: /^snes9x(-x64)?\.exe$/i, bin: ['snes9x-gtk', 'snes9x'], flatpak: ['com.snes9x.Snes9x'], appimage: /^snes9x.*\.appimage$/i, args: (r, _s, _i, win) => (win ? [r, '-fullscreen'] : [r]) },
  { id: 'ares', name: 'ares', systems: Object.keys(ARES), win: /^ares\.exe$/i, bin: ['ares'], flatpak: ['dev.ares.ares'], not: ['7z', 'm3u'], args: (r, s) => ['--fullscreen', '--system', ARES[s]!, r] },
  { id: 'project64', name: 'Project64', systems: ['n64'], win: /^project64\.exe$/i, args: (r) => [r] },
  { id: 'rmg', name: "Rosalie's Mupen GUI", systems: ['n64'], win: /^rmg\.exe$/i, bin: ['RMG'], flatpak: ['com.github.Rosalie241.RMG'], appimage: /^rmg.*\.appimage$/i, args: (r) => ['--fullscreen', '--nogui', r] },
  { id: 'simple64', name: 'simple64', systems: ['n64'], win: /^simple64-gui\.exe$/i, bin: ['simple64-gui'], flatpak: ['io.github.simple64.simple64'], args: (r) => ['--nogui', r] },
  { id: 'flycast', name: 'Flycast', systems: ['dreamcast', 'arcade'], win: /^flycast\.exe$/i, bin: ['flycast'], flatpak: ['org.flycast.Flycast'], appimage: /^flycast.*\.appimage$/i, not: ['m3u'], args: (r) => ['-config', 'window:fullscreen=yes', r] },
  { id: 'redream', name: 'redream', systems: ['dreamcast'], win: /^redream\.exe$/i, bin: ['redream'], not: ['m3u'], args: (r) => [r] },
  { id: 'mame', name: 'MAME', systems: ['arcade'], win: /^mame(64)?\.exe$/i, bin: ['mame'], flatpak: ['org.mamedev.MAME'], args: (r) => [path.parse(r).name, '-rompath', path.dirname(r), '-skip_gameinfo', '-nowindow'] },
  { id: 'supermodel', name: 'Supermodel', systems: ['model3'], win: /^supermodel\.exe$/i, bin: ['supermodel'], flatpak: ['com.supermodel3.Supermodel'], args: (r) => [r, '-fullscreen'] },
  { id: 'scummvm', name: 'ScummVM', systems: ['scummvm'], win: /^scummvm\.exe$/i, bin: ['scummvm'], flatpak: ['org.scummvm.ScummVM'], args: (r, _s, id) => (id ? ['-f', `--path=${path.dirname(r)}`, id] : ['-f', `--path=${r}`, '--auto-detect']) },
  { id: 'stella', name: 'Stella', systems: ['atari2600'], win: /^stella\.exe$/i, bin: ['stella'], flatpak: ['io.github.stella_emu.Stella'], not: ['7z'], args: (r) => ['-fullscreen', '1', r] },
  { id: 'bigpemu', name: 'BigPEmu', systems: ['jaguar'], win: /^bigpemu\.exe$/i, bin: ['bigpemu'], not: ['7z'], args: (r) => [r] },
  { id: 'bizhawk', name: 'BizHawk', systems: ['nes', 'snes', 'n64', 'gb', 'gbc', 'gba', 'genesis', 'sms', 'gg', 'pce', 'atari2600', 'atari7800', 'lynx', 'coleco', 'ps1', 'saturn', 'vb', 'wsc', 'ngpc'], win: /^emuhawk\.exe$/i, args: (r) => ['--fullscreen', r] },
]
export const emulator = (id: string) => EMULATORS.find((e) => e.id === id)
/** Started with nothing but the game, for emulators that aren't in the list. */
const plain = (name: string, systems: string[]): EmulatorDef => ({ id: 'other', name, systems, win: /$^/, args: (r) => [r] })

/** An emulator on this PC. */
export interface EmulatorApp {
  /** Stays the same between starts: choices refer to it. */
  key: string
  def: EmulatorDef
  /** The program, or the app id of a flatpak. */
  exe: string
  flatpak?: boolean
  /** Added by the person. */
  own?: boolean
  /** RetroArch: its cores, without "_libretro". */
  cores: Map<string, string>
  /** Folders with its settings, first existing first. */
  config: string[]
}

export interface OwnEmulator { exe: string; systems: string[] }

/** Programs named like an emulator, in a folder and a few levels below. */
async function lookIn(root: string, depth: number, linux: boolean, onHit: (def: EmulatorDef, file: string) => void, budget = { n: 25_000 }) {
  const files = await list(root)
  for (const f of files) {
    if (budget.n-- <= 0) return
    if (f.isDirectory()) continue
    const win = /\.exe$/i.test(f.name)
    const def = win ? EMULATORS.find((e) => e.win.test(f.name) && (!linux || e.id === 'xenia')) : linux ? EMULATORS.find((e) => e.appimage?.test(f.name)) : undefined
    if (def) onHit(def, path.join(root, f.name))
  }
  if (depth <= 0) return
  for (const f of files) if (f.isDirectory() && !/^(\.|\$|windows$|node_modules$|system volume|bios$|saves?$|states$|shaders?|textures?|screenshots?)/i.test(f.name)) await lookIn(path.join(root, f.name), depth - 1, linux, onHit, budget)
}

/** Finds the emulators on this PC. `near` are folders with games: portable emulators usually sit next to them. */
export async function findEmulators(env: Env, near: string[], own: OwnEmulator[]): Promise<EmulatorApp[]> {
  const linux = env.platform === 'linux'
  const hits: { def: EmulatorDef; exe: string; flatpak?: boolean; own?: boolean }[] = []
  const add = (def: EmulatorDef, exe: string) => { hits.push({ def, exe }) }
  for (const o of own) {
    if (!(await isFile(o.exe))) continue
    const n = path.basename(o.exe)
    const known = EMULATORS.find((e) => e.win.test(n) || e.bin?.includes(n) || e.appimage?.test(n))
    hits.push({ def: known ?? plain(n.replace(/\.(exe|appimage)$/i, ''), o.systems), exe: o.exe, own: true })
  }
  if (linux) {
    for (const d of (process.env.PATH ?? '').split(':').concat('/usr/bin', '/usr/games', '/usr/local/bin')) {
      const names = new Set((await list(d)).map((f) => f.name))
      if (names.size) for (const e of EMULATORS) for (const b of e.bin ?? []) if (names.has(b)) add(e, path.join(d, b))
    }
    for (const d of ['/var/lib/flatpak/app', path.join(env.xdgData, 'flatpak', 'app')]) {
      const names = new Set((await list(d)).map((f) => f.name))
      for (const e of EMULATORS) for (const f of e.flatpak ?? []) if (names.has(f)) hits.push({ def: e, exe: f, flatpak: true })
    }
    for (const d of ['Applications', 'AppImages', 'Downloads', 'Desktop', '.local/bin', 'Emulators', 'Emulation/tools', 'Emulation/roms/xbox360']) await lookIn(path.join(env.home, d), 2, true, add)
  } else {
    const roots = new Map<string, number>()
    for (const u of await uninstallEntries(env).catch(() => [])) {
      const dir = u.values.installlocation || path.dirname((u.values.displayicon ?? '').replace(/^"|"?(,-?\d+)?$/g, ''))
      if (dir && dir !== '.' && /retroarch|dolphin|pcsx2|duckstation|ppsspp|rpcs3|cemu|xemu|xenia|citra|azahar|lime3ds|ryujinx|yuzu|eden|melonds|mgba|mesen|snes9x|project64|flycast|redream|mame|scummvm|stella|vita3k|shadps4|bizhawk|ares/i.test(`${u.values.displayname} ${dir}`)) roots.set(env.local(dir.replace(/^"|"$/g, '')), 1)
    }
    for (const d of [...env.programFiles, path.join(env.localAppData, 'Programs')]) roots.set(d, 2)
    for (const d of [path.join(env.appData, 'EmuDeck', 'Emulators'), path.join(env.home, 'EmuDeck'), path.join(env.localAppData, 'Ryujinx'), path.join(env.localAppData, 'yuzu'), path.join(env.home, 'scoop', 'apps'), path.join(env.home, 'Desktop'), path.join(env.home, 'Downloads'), env.documents, path.join(env.home, 'Emulators'), path.join(env.home, 'Emulation')]) roots.set(d, 3)
    for (const c of 'CDEFGHIJKLMNOPQRSTUVWXYZ') for (const f of await list(`${c}:\\`)) if (f.isDirectory() && /emu|retro|rom|launchbox|games?$|roms?$|dolphin|pcsx2|rpcs3|cemu|xenia|ryujinx|yuzu/i.test(f.name)) roots.set(`${c}:\\${f.name}`, 3)
    for (const [d, depth] of roots) await lookIn(d, depth, false, add)
  }
  const root = await steamRoot(env).catch(() => null)
  for (const l of root ? await steamLibraries(root).catch(() => []) : []) for (const n of linux ? ['retroarch.sh', 'retroarch'] : ['retroarch.exe']) {
    const f = path.join(l, 'steamapps', 'common', 'RetroArch', n)
    if (await isFile(f)) { add(emulator('retroarch')!, f); break }
  }
  // D:\Emulation\roms usually has the emulators in D:\Emulation, and a stick often has a folder "Emulators" next to "ROMs".
  const around = new Set(near.flatMap((n) => [n, path.dirname(n), path.dirname(path.dirname(n))]).filter((d) => d !== path.dirname(d) && path.resolve(d) !== path.resolve(env.home)))
  for (const d of around) {
    if (near.includes(d)) await lookIn(d, 1, linux, add)
    else if (/emu|retro|rom|game|launchbox|batocera/i.test(path.basename(d))) await lookIn(d, 3, linux, add)
  }
  for (const d of new Set(near.map((n) => path.dirname(n)))) for (const s of await list(d)) if (s.isDirectory() && /emu|retroarch|retrobat|launchbox/i.test(s.name) && !near.includes(path.join(d, s.name))) await lookIn(path.join(d, s.name), 3, linux, add)

  const seen = new Set<string>(), out: EmulatorApp[] = []
  for (const h of hits) {
    const real = h.flatpak ? h.exe : await fs.realpath(h.exe).catch(() => h.exe)
    const k = linux ? real : real.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    const config = await configDirs(h.def, h.exe, !!h.flatpak, env)
    out.push({ ...h, key: `${h.def.id}@${h.exe}`, config, cores: h.def.id === 'retroarch' ? await coresOf(h.exe, config, env) : new Map() })
  }
  // The same emulator twice, for example an old copy in Downloads: the installed one first.
  const late = (a: EmulatorApp) => (a.own ? -1 : /[\\/](downloads|desktop)[\\/]/i.test(a.exe) ? 1 : 0)
  return out.sort((a, b) => EMULATORS.indexOf(a.def) - EMULATORS.indexOf(b.def) || late(a) - late(b))
}

/** Where an emulator keeps its settings and saves, best guess first. Some create the folder only when they first run. */
export async function configDirs(def: EmulatorDef, exe: string, flatpak: boolean, env: Env): Promise<string[]> {
  const beside = flatpak ? '' : path.dirname(exe), id = def.id
  const docs = env.documents, app = env.appData, local = env.localAppData
  const here: string[] = []
  /** Uses a folder when it's there, or when one of these files in it shows that it's in use. */
  const use = async (dir: string, ...marks: string[]) => {
    let ok = !marks.length && (await isDir(dir))
    for (const m of marks) ok ||= await exists(path.join(dir, m))
    if (ok && !here.includes(dir)) here.push(dir)
  }
  let fresh = beside
  if (env.platform === 'win32') {
    const roaming = (name: string) => (fresh = path.join(app, name))
    if (id === 'retroarch') { await use(beside, 'retroarch.cfg'); await use(path.join(app, 'RetroArch'), 'retroarch.cfg'); await use(app, 'retroarch.cfg') }
    else if (id === 'dolphin' || id === 'primehack') {
      if (await exists(path.join(beside, 'portable.txt'))) return [path.join(beside, 'User')]
      await use(path.join(docs, 'Dolphin Emulator')); await use(roaming('Dolphin Emulator')); await use(path.join(beside, 'User'))
    } else if (id === 'pcsx2') { await use(beside, 'portable.ini', 'portable.txt', 'inis'); await use((fresh = path.join(docs, 'PCSX2'))) }
    else if (id === 'duckstation') { await use(beside, 'portable.txt', 'settings.ini'); await use(path.join(docs, 'DuckStation')); await use((fresh = path.join(local, 'DuckStation'))) }
    else if (id === 'ppsspp') {
      const said = (await readText(path.join(beside, 'installed.txt')))?.trim()
      fresh = said === undefined ? path.join(beside, 'memstick') : said || path.join(docs, 'PPSSPP')
    } else if (id === 'cemu') { await use(path.join(beside, 'portable')); await use(beside, 'settings.xml', 'mlc01'); await use(roaming('Cemu')) }
    else if (id === 'xenia') { await use(beside, 'portable.txt', 'content', 'xenia.config.toml', 'xenia-canary.config.toml'); await use((fresh = path.join(docs, 'Xenia'))) }
    else if (['yuzu', 'eden', 'citron', 'suyu', 'sudachi'].includes(id)) { await use(path.join(beside, 'user')); await use(roaming(id)) }
    else if (['citra', 'azahar', 'lime3ds'].includes(id)) { await use(path.join(beside, 'user')); await use(roaming(def.name)) }
    else if (id === 'ryujinx') { await use(path.join(beside, 'portable')); await use(roaming('Ryujinx')) }
    else if (id === 'vita3k') { await use(path.join(beside, 'portable')); await use(beside, 'config.yml'); await use(roaming('Vita3K/Vita3K')) }
    else if (id === 'shadps4') { await use(path.join(beside, 'user')); await use(roaming('shadPS4')) }
    else if (id === 'mesen') { await use(beside, 'settings.json', 'settings.xml'); await use((fresh = path.join(docs, 'Mesen2'))); await use(path.join(docs, 'Mesen')) }
    else if (id === 'melonds') { await use(beside, 'melonDS.toml', 'melonDS.ini'); await use(roaming('melonDS')); await use(path.join(local, 'melonDS')) }
    else if (id === 'mgba') { await use(beside, 'portable.ini', 'config.ini'); await use(roaming('mGBA')) }
    else if (id === 'scummvm') await use(roaming('ScummVM'))
  } else {
    const f = flatpak ? path.join(env.home, '.var', 'app', exe) : ''
    const conf = f ? path.join(f, 'config') : env.xdgConfig, data = f ? path.join(f, 'data') : env.xdgData
    const names: Record<string, string[]> = {
      retroarch: [path.join(conf, 'retroarch')], dolphin: [path.join(data, 'dolphin-emu')], primehack: [path.join(data, 'primehack')], pcsx2: [path.join(conf, 'PCSX2')], duckstation: [path.join(data, 'duckstation')],
      ppsspp: [path.join(conf, 'ppsspp')], rpcs3: [path.join(conf, 'rpcs3')], cemu: [path.join(data, 'Cemu')], ryujinx: [path.join(conf, 'Ryujinx')], citra: [path.join(data, 'citra-emu')], azahar: [path.join(data, 'azahar-emu')], lime3ds: [path.join(data, 'lime3ds-emu')],
      vita3k: [path.join(data, 'Vita3K', 'Vita3K')], shadps4: [path.join(data, 'shadPS4')], mesen: [path.join(conf, 'Mesen2')], melonds: [path.join(conf, 'melonDS')], mgba: [path.join(conf, 'mgba')], snes9x: [path.join(conf, 'snes9x'), path.join(env.home, '.snes9x')], flycast: [path.join(data, 'flycast')],
      rmg: [path.join(data, 'RMG')], simple64: [path.join(data, 'simple64')], mame: [f ? path.join(f, 'data', 'mame') : path.join(env.home, '.mame')], scummvm: [path.join(data, 'scummvm')], redream: [path.join(data, 'redream')], xenia: beside ? [beside] : [],
      ...Object.fromEntries(['yuzu', 'eden', 'citron', 'suyu', 'sudachi'].map((n) => [n, [path.join(data, n)]])),
    }
    const all = names[id] ?? [path.join(conf, id), path.join(data, id)]
    fresh = all[0] ?? beside
    if (beside && id !== 'retroarch') await use(path.join(beside, 'user'))
    for (const d of all) await use(d)
    // RetroArch from Steam keeps everything next to its program.
    if (id === 'retroarch' && beside) await use(beside, 'retroarch.cfg')
    if (id === 'other' && beside && !here.length) fresh = beside
  }
  return here.length ? here : [fresh]
}

/** One "name = value" out of an emulator's settings. */
export async function setting(file: string, key: string, section?: string): Promise<string | undefined> {
  let text = await readText(file)
  if (text === null) return undefined
  if (section) text = new RegExp(`^\\[${section}\\]\\s*$([\\s\\S]*?)(?=^\\[|(?![\\s\\S]))`, 'm').exec(text)?.[1] ?? ''
  return new RegExp(`^\\s*${key.replace(/[\\.]/g, '\\$&')}\\s*=[ \\t]*"?([^"\\r\\n]*)"?`, 'mi').exec(text)?.[1]?.trim()
}

/** RetroArch writes ":" for its own folder. */
export function raPath(value: string | undefined, exe: string, home: string): string | null {
  if (!value || value === 'default') return null
  if (/^:[\\/]?/.test(value)) return path.join(path.dirname(exe), ...value.slice(1).split(/[\\/]/).filter(Boolean))
  return value.startsWith('~') ? path.join(home, value.slice(1)) : value
}

async function coresOf(exe: string, config: string[], env: Env): Promise<Map<string, string>> {
  const dirs = new Set<string>()
  for (const c of config) {
    const said = raPath(await setting(path.join(c, 'retroarch.cfg'), 'libretro_directory'), exe, env.home)
    if (said) dirs.add(said)
    dirs.add(path.join(c, 'cores'))
  }
  if (env.platform === 'linux') for (const d of ['/usr/lib/libretro', '/usr/lib64/libretro', '/usr/lib/x86_64-linux-gnu/libretro']) dirs.add(d)
  const out = new Map<string, string>()
  for (const d of dirs) for (const f of await list(d)) {
    const m = /^(.+)_libretro\.(dll|so)$/.exec(f.name)
    if (m && !out.has(m[1]!)) out.set(m[1]!, path.join(d, f.name))
  }
  return out
}

/** What can play a system, best first: a choice is "<emulator>" or "<emulator>#<core>". */
export function playersFor(sys: string, apps: EmulatorApp[]): { value: string; label: string; app: EmulatorApp; core?: string }[] {
  const out: { value: string; label: string; app: EmulatorApp; core?: string }[] = []
  for (const a of apps) if (a.def.systems.includes(sys)) out.push({ value: a.key, label: a.def.name, app: a })
  for (const a of apps) if (a.def.id === 'retroarch') for (const c of system(sys)?.cores ?? []) if (a.cores.has(c)) out.push({ value: `${a.key}#${c}`, label: `RetroArch (${c.replace(/^mednafen_/, 'beetle ').replace(/_/g, ' ')})`, app: a, core: c })
  // Two copies of one emulator need telling apart.
  const twice = new Set(out.filter((o, i) => out.findIndex((x) => x.label === o.label) !== i).map((o) => o.label))
  return out.map((o) => (twice.has(o.label) ? { ...o, label: `${o.label}, ${o.app.flatpak ? 'Flatpak' : path.basename(path.dirname(o.app.exe))}` } : o))
}

/** For consoles up to the Nintendo 64, RetroArch comes first only when nothing made for the system is here. */
export const systemsOf = (a: EmulatorApp) => (a.def.id === 'retroarch' ? SYSTEMS.filter((s) => s.cores?.some((c) => a.cores.has(c))).map((s) => s.id) : a.def.systems)

/** The command that starts a game in an emulator. */
export function launchSpec(p: { app: EmulatorApp; core?: string }, g: { rom: string; system: string; titleId?: string }, linux: boolean): Extract<LaunchSpec, { kind: 'exe' }> {
  const a = p.app
  // A Windows emulator on Linux runs in Proton, where Z: is the whole computer.
  const rom = linux && /\.exe$/i.test(a.exe) ? `Z:${g.rom.replace(/\//g, '\\')}` : g.rom
  const args = a.def.args(rom, g.system, g.titleId, !linux || /\.exe$/i.test(a.exe))
  if (p.core) args.unshift('-L', a.cores.get(p.core)!)
  if (a.flatpak) return { kind: 'exe', exe: 'flatpak', argv: ['run', `--filesystem=${path.dirname(g.rom)}`, a.exe, ...args], cwd: path.dirname(g.rom) }
  return { kind: 'exe', exe: a.exe, argv: args, cwd: path.dirname(a.exe) }
}
