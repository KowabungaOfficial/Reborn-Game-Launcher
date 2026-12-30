import fs from 'node:fs/promises'
import path from 'node:path'
import { slugify, normTitle } from '../../shared/util'
import type { EmuGame } from '../../shared/types'
import type { Env } from '../env'
import { exists, isDir, isInside, list, readText } from '../fsx'
import { system } from '../../shared/systems'
import { raPath, RETRODECK, setting, type EmulatorApp } from './apps'
import { cleanName } from './scan'

/** Reads a folder. Looking through many games at once uses one that remembers. */
export type Ls = typeof list

/** Where one emulator game keeps its saves. */
export interface SavePlan {
  /** Names the history of these saves. The same on every PC with the same game and kind of emulator. */
  slug: string
  /** Set when all games of the emulator are in the same files, as on a memory card. */
  shared?: string
  /** Folders under names that mean the same on every PC. */
  dirs: Record<string, string>
  /** Saves named after the ROM go into the cloud under "%rom%", since the file can have another name elsewhere. */
  stem?: string
  hits(ls?: Ls): Promise<string[]>
  /** Nothing says which files belong to the game: notice what changes while it runs. */
  watch?: { root: string; token: string; unit?: number }[]
  none?: string
}
export type SaveGame = Pick<EmuGame, 'system' | 'saveName' | 'titleId' | 'learnt'> & { title: string; /** The file that is opened. */ opens: string; core?: string }
export type Saver = (g: SaveGame) => SavePlan

/** What a game's saves are called: "Zelda (USA)" and "Zelda" are the same game, "Zelda (Japan)" isn't. */
export function saveNameOf(title: string, tags = ''): string {
  const rest = tags.split(', ').filter((t) => t && !/^(!|usa|us|u|world|w|ue|usa, .*|en|[a-z]{2}(,[a-z]{2})+|verified|vimm.*)$/i.test(t))
  return slugify(`${title} ${rest.join(' ')}`)
}

const NOT_A_SAVE = /\.(state.*|st\d+|s\d\d|png|jpe?g|bmp|cht|cfg|opt|ips|bps|ups|xdelta|nfo|txt|log|tmp|rgl-tmp|srm\.bak|ldci)$/i
const SAVE_EXT = /\.(sav|srm|sa1|rtc|ram|eeprom|eep|flash|fla|sra|mpk|mempak|pak|dsv|dsx|bram|nvram|nv|bkr|bcr|smpc|mcd|mcr|mc|ps2|psu|vmu|gci|raw|saveram|hi|cap)$/i

/** Files in a folder (and a few below) that are named after the ROM. */
async function named(dir: string, stem: string, ok: (name: string) => boolean, depth: number, ls: Ls = list): Promise<string[]> {
  const out: string[] = [], s = stem.toLowerCase()
  for (const e of await ls(dir)) {
    const n = e.name.toLowerCase(), p = path.join(dir, e.name)
    if (e.isDirectory()) { if (n === s && depth > 0) out.push(p); else if (depth > 0 && !/^(states?|cache|shaders?|system|textures?|screenshots?)$/.test(n)) out.push(...(await named(p, stem, ok, depth - 1, ls))) } else if (e.isFile() && (n.startsWith(s + '.') || (n.startsWith(s + '_') && /^_\d\.mc[dr]$/.test(n.slice(s.length)))) && ok(e.name)) out.push(p)
  }
  return out
}
const kids = async (dir: string, ok: (n: string) => boolean = () => true, ls: Ls = list) => (await ls(dir)).filter((e) => ok(e.name)).map((e) => path.join(dir, e.name))
const id8 = (id: string) => id.slice(-8).toLowerCase()

/** Reads an emulator's settings once and returns the rules for its games. */
export async function saverFor(app: EmulatorApp, env: Env): Promise<Saver> {
  const at = app.config[0] ?? path.dirname(app.exe), win = env.platform === 'win32'
  const beside = app.flatpak ? at : path.dirname(app.exe)
  const family = ['yuzu', 'eden', 'citron', 'suyu', 'sudachi'].includes(app.def.id) ? 'yuzu' : ['citra', 'azahar', 'lime3ds'].includes(app.def.id) ? 'citra' : app.def.id === 'primehack' ? 'dolphin' : app.def.id === 'other' ? slugify(app.def.name) : app.def.id
  const bySlug = (g: SaveGame) => `${g.saveName}-${g.system}-${family}`
  const byId = (g: SaveGame) => slugify(`${g.system} ${g.titleId} ${family}`)
  const stemOf = (g: SaveGame) => path.parse(g.opens).name
  const learnt = (g: SaveGame, dirs: Record<string, string>) => async () => {
    const out: string[] = []
    for (const n of g.learnt ?? []) { const [t, ...rest] = n.split('/'), p = dirs[t!] && path.join(dirs[t!]!, ...rest); if (p && (await exists(p))) out.push(p) }
    return out
  }
  /** Nobody can say in advance: take what changed. */
  const watched = (roots: { root: string; token: string; unit?: number }[] = []): Saver => (g) => {
    const all = roots.length ? roots : [{ root: at, token: 'emulator' }, ...(isInside(path.dirname(g.opens), at, win) ? [] : [{ root: path.dirname(g.opens), token: 'saves' }])]
    const dirs = Object.fromEntries(all.map((r) => [r.token, r.root]))
    return { slug: bySlug(g), dirs, hits: learnt(g, dirs), watch: all }
  }
  /** Named after the ROM, in a folder of the emulator or next to the ROM. */
  const byName = (dir: string | undefined, depth = 0): Saver => (g) => {
    const saves = dir || path.dirname(g.opens), stem = stemOf(g)
    return { slug: bySlug(g), dirs: { saves }, stem, hits: (ls) => named(saves, stem, (n) => (dir ? !NOT_A_SAVE.test(n) : SAVE_EXT.test(n)), dir ? depth : 0, ls) }
  }
  /** Folders or files in one place that start with the game's number. */
  const byNumber = (saves: string, match: (name: string, id: string) => boolean): Saver => (g) => g.titleId
    ? { slug: byId(g), dirs: { saves }, hits: (ls) => kids(saves, (n) => match(n, g.titleId!), ls) } : watched([{ root: saves, token: 'saves', unit: 1 }])(g)
  const starts = (n: string, id: string) => n.toUpperCase().startsWith(id.toUpperCase())
  const threeDs = (sdmc: string): Saver => {
    const saves = path.join(sdmc, 'Nintendo 3DS', '0'.repeat(32), '0'.repeat(32))
    return (g) => g.titleId ? {
      slug: byId(g), dirs: { saves }, hits: async () => {
        const out: string[] = [], low = id8(g.titleId!), ext = `00${low.slice(0, 6)}`
        for (const p of [path.join(saves, 'title', g.titleId!.slice(0, 8).toLowerCase(), low, 'data'), path.join(saves, 'extdata', '00000000', ext)]) if (await isDir(p)) out.push(p)
        return out
      },
    } : watched([{ root: path.join(saves, 'title'), token: 'saves', unit: 2 }])(g)
  }
  const dolphin = (user: string, raw: boolean, wii: string): Saver => (g) => {
    if (!g.titleId) return watched([{ root: path.join(user, 'GC'), token: 'gc' }, { root: path.join(wii, 'title'), token: 'wii', unit: 2 }])(g)
    const code = g.titleId.slice(0, 4)
    if (g.system === 'wii') {
      const hex = Buffer.from(code, 'latin1').toString('hex')
      return { slug: slugify(`wii ${g.titleId} dolphin`), dirs: { wii: path.join(wii, 'title') }, hits: async () => {
        const out: string[] = []
        for (const t of ['00010000', '00010001', '00010004']) { const p = path.join(wii, 'title', t, hex, 'data'); if (await isDir(p)) out.push(p) }
        return out
      } }
    }
    const region = code[3] === 'E' ? 'USA' : code[3] === 'J' ? 'JAP' : 'EUR', gc = path.join(user, 'GC')
    if (raw) return { slug: `dolphin-memory-cards-${region.toLowerCase()}`, shared: 'Dolphin’s GameCube memory cards', dirs: { gc }, hits: () => kids(gc, (n) => new RegExp(`^MemoryCard[AB]\\.${region}\\.raw$`, 'i').test(n)) }
    return { slug: slugify(`gc ${g.titleId} dolphin`), dirs: { gc }, hits: async (ls) => {
      const out: string[] = []
      for (const r of ['USA', 'EUR', 'JAP']) for (const c of ['Card A', 'Card B']) out.push(...(await kids(path.join(gc, r, c), (n) => n.split('-')[1]?.toUpperCase() === code.toUpperCase() && /\.gci$/i.test(n), ls)))
      return out
    } }
  }

  switch (app.def.id) {
    case 'retroarch': return retroarch()
    // Its RetroArch keeps saves in a folder for each console. Those are the same files as RetroArch's elsewhere, so they share a history.
    case 'retrodeck': return (g) => {
      const m = RETRODECK.exec(g.opens)
      if (!m) return watched()(g)
      const saves = path.join(m[1]!, 'saves', m[2]!), stem = stemOf(g), dirs = { saves }
      // Other emulators in it, such as PCSX2, have memory cards there. Those are noticed when they change.
      return { slug: `${g.saveName}-${g.system}-${system(g.system)?.cores ? 'retroarch' : 'retrodeck'}`, dirs, stem, watch: [{ root: saves, token: 'saves', unit: 2 }], hits: async (ls) => [...new Set([...(await named(saves, stem, (n) => !NOT_A_SAVE.test(n), 2, ls)), ...(await learnt(g, dirs)())])] }
    }
    case 'mgba': return byName(await clean(setting(path.join(at, 'config.ini'), 'savegamePath')))
    case 'melonds': return byName((await clean(setting(path.join(at, 'melonDS.toml'), 'SaveFilePath'))) ?? (await clean(setting(path.join(at, 'melonDS.ini'), 'SaveFilePath'))))
    case 'snes9x': return byName(win ? path.join(beside, 'Saves') : path.join(at, 'sram'))
    case 'desmume': return byName(win ? path.join(beside, 'Battery') : at)
    case 'mesen': return byName(path.join(at, 'Saves'))
    case 'ares': return byName(undefined)
    case 'supermodel': return byName(path.join(at, 'NVRAM'))
    case 'mame': return byName(path.join(at, 'nvram'), 1)
    case 'stella': case 'xemu': return (g) => ({ slug: bySlug(g), dirs: {}, hits: async () => [], ...(app.def.id === 'xemu' ? { none: 'xemu keeps all saves inside its hard disk image, so they can’t be backed up game by game.' } : {}) })
    case 'ppsspp': return byNumber(path.join(at, 'PSP', 'SAVEDATA'), starts)
    case 'rpcs3': {
      const said = /^\/dev_hdd0\/:\s*"?(.+?)"?\s*$/m.exec((await readText(path.join(at, 'config', 'vfs.yml'))) ?? (await readText(path.join(at, 'vfs.yml'))) ?? '')?.[1]
      const hdd = said && !said.startsWith('$(') ? said : path.join(at, 'dev_hdd0')
      return byNumber(path.join(hdd, 'home', '00000001', 'savedata'), starts)
    }
    case 'vita3k': {
      const pref = /^pref-path:\s*"?(.+?)"?\s*$/m.exec((await readText(path.join(at, 'config.yml'))) ?? (await readText(path.join(beside, 'config.yml'))) ?? '')?.[1]
      return byNumber(path.join(pref || at, 'ux0', 'user', '00', 'savedata'), (n, id) => n.toUpperCase() === id)
    }
    case 'shadps4': {
      const now = path.join(at, 'home', '1000', 'savedata')
      return byNumber((await isDir(now)) ? now : path.join(at, 'savedata', '1'), (n, id) => n.toUpperCase() === id)
    }
    case 'cemu': {
      const mlc = /<mlc_path>([^<]+)</.exec((await readText(path.join(at, 'settings.xml'))) ?? (await readText(path.join(env.xdgConfig, 'Cemu', 'settings.xml'))) ?? '')?.[1]
      return byNumber(path.join(mlc || path.join(at, 'mlc01'), 'usr', 'save', '00050000'), (n, id) => n.toLowerCase() === id8(id))
    }
    case 'citra': case 'azahar': case 'lime3ds': return threeDs((await clean(setting(path.join(at, 'config', 'qt-config.ini'), 'sdmc_directory'))) ?? path.join(at, 'sdmc'))
    case 'xenia': {
      const content = path.join(at, 'content')
      return (g) => {
        if (!g.titleId) return watched([{ root: content, token: 'saves', unit: 3 }])(g)
        // Newer versions have one folder per profile, and every PC has its own profile number.
        return perProfile(byId(g), content, async (d) => /^[0-9A-F]{16}$/i.test(d) && !/^0+$/.test(d), path.join(g.titleId, '00000001'), path.join(content, g.titleId, '00000001'))
      }
    }
    case 'yuzu': case 'eden': case 'citron': case 'suyu': case 'sudachi': {
      const nand = (await clean(setting(path.join(at, 'config', 'qt-config.ini'), 'nand_directory'))) ?? path.join(at, 'nand')
      const users = path.join(nand, 'user', 'save', '0'.repeat(16))
      return (g) => g.titleId ? perProfile(byId(g), users, async (d) => /^[0-9A-F]{32}$/i.test(d) && !/^0+$/.test(d), g.titleId) : watched([{ root: users, token: 'saves', unit: 2 }])(g)
    }
    case 'ryujinx': {
      const root = path.join(at, 'bis', 'user', 'save')
      return (g) => {
        if (!g.titleId) return { slug: bySlug(g), dirs: {}, hits: async () => [], none: 'Ryujinx numbers its save folders differently on every PC, and this file doesn’t say its title number. A file name with the number in brackets helps, such as “Game [0100…000].xci”.' }
        const dirs: Record<string, string> = {}
        return { slug: byId(g), dirs, hits: async () => {
          // The folder has a running number; which game it is for stands in a small file inside.
          for (const d of await list(root)) {
            const b = await fs.readFile(path.join(root, d.name, 'ExtraData0')).catch(() => null)
            if (!b || b.length < 8 || b.readBigUInt64LE(0).toString(16).padStart(16, '0').toUpperCase() !== g.titleId) continue
            dirs.saves = path.join(root, d.name, '0')
            return kids(dirs.saves)
          }
          return []
        } }
      }
    }
    case 'dolphin': case 'primehack': {
      const ini = win || (await isDir(path.join(at, 'Config'))) ? path.join(at, 'Config', 'Dolphin.ini') : path.join(app.flatpak ? path.join(path.dirname(path.dirname(at)), 'config') : env.xdgConfig, 'dolphin-emu', 'Dolphin.ini')
      return dolphin(at, (await setting(ini, 'SlotA', 'Core')) === '1', (await clean(setting(ini, 'NANDRootPath', 'General'))) ?? path.join(at, 'Wii'))
    }
    case 'pcsx2': {
      const ini = (await exists(path.join(at, 'inis', 'PCSX2.ini'))) ? path.join(at, 'inis', 'PCSX2.ini') : path.join(at, 'PCSX2.ini')
      const said = await clean(setting(ini, 'MemoryCards', 'Folders')), cards = said ? path.resolve(at, said) : path.join(at, 'memcards')
      const names = [(await setting(ini, 'Slot1_Filename', 'MemoryCards')) || 'Mcd001.ps2', (await setting(ini, 'Slot2_Filename', 'MemoryCards')) || 'Mcd002.ps2']
      return () => ({ slug: 'pcsx2-memory-cards', shared: 'PCSX2’s memory cards', dirs: { cards }, hits: () => kids(cards, (n) => names.includes(n)) })
    }
    case 'duckstation': {
      const ini = path.join(at, 'settings.ini'), said = await clean(setting(ini, 'Directory', 'MemoryCards'))
      const cards = said ? path.resolve(at, said) : path.join(at, 'memcards'), kind = await setting(ini, 'Card1Type', 'MemoryCards')
      if (kind === 'Shared') return () => ({ slug: 'duckstation-memory-cards', shared: 'DuckStation’s memory cards', dirs: { cards }, hits: () => kids(cards, (n) => /^shared_card_\d\.mcd$/i.test(n)) })
      return (g) => ({ slug: g.titleId ? byId(g) : bySlug(g), dirs: { cards }, hits: (ls) => kids(cards, (n) => {
        const s = /^(.+)_\d\.mcd$/i.exec(n)?.[1]
        return !!s && (s === stemOf(g) || s.replace(/[^A-Z0-9]/gi, '').toUpperCase() === g.titleId || normTitle(cleanName(s).title) === normTitle(g.title))
      }, ls) })
    }
    case 'flycast': case 'redream': {
      const data = app.def.id === 'flycast' && (await isDir(path.join(at, 'data'))) ? path.join(at, 'data') : at
      return (g) => g.system === 'dreamcast' ? { slug: `${app.def.id}-memory-cards`, shared: `${app.def.name}’s memory cards`, dirs: { cards: data }, hits: () => kids(data, (n) => /^(vmu_save_[A-D]\d|vmu\d)\.bin$/i.test(n)) } : watched()(g)
    }
    default: return watched()
  }

  /** One folder per user of the console, which every PC names differently. */
  function perProfile(slug: string, users: string, isUser: (d: string) => Promise<boolean>, rest: string, older?: string): SavePlan {
    const dirs: Record<string, string> = {}
    return { slug, dirs, hits: async () => {
      const all: { dir: string; has: boolean; t: number }[] = []
      for (const d of await list(users)) if (d.isDirectory() && (await isUser(d.name))) { const dir = path.join(users, d.name, rest); all.push({ dir, has: await isDir(dir), t: (await fs.stat(path.join(users, d.name)).catch(() => null))?.mtimeMs ?? 0 }) }
      const best = older && (await isDir(older)) ? older : all.sort((a, b) => Number(b.has) - Number(a.has) || b.t - a.t)[0]?.dir ?? older
      if (!best) return []
      dirs.saves = best
      return kids(best)
    } }
  }

  async function retroarch(): Promise<Saver> {
    const cfg = path.join(at, 'retroarch.cfg')
    const [said, sorted, byContent, inContent, infoDir] = await Promise.all(['savefile_directory', 'sort_savefiles_enable', 'sort_savefiles_by_content_enable', 'savefiles_in_content_dir', 'libretro_info_path'].map((k) => setting(cfg, k)))
    const root = said === 'default' || inContent === 'true' ? null : raPath(said, app.exe, env.home) ?? path.join(at, 'saves')
    const info = raPath(infoDir, app.exe, env.home) ?? path.join(at, 'info')
    const coreName = new Map<string, string>()
    for (const c of app.cores.keys()) { const n = await setting(path.join(info, `${c}_libretro.info`), 'corename'); if (n) coreName.set(c, n) }
    return (g) => {
      const stem = stemOf(g), core = coreName.get(g.core ?? '')
      const dir = root && path.join(root, ...(byContent === 'true' ? [path.basename(path.dirname(g.opens))] : []), ...(sorted === 'true' && core ? [core] : []))
      if (dir && g.core === 'ppsspp' && g.titleId) return { ...byNumber(path.join(dir, 'PSP', 'SAVEDATA'), starts)(g), slug: slugify(`${g.system} ${g.titleId} ppsspp`) }
      if (dir && g.core === 'dolphin' && g.titleId) return dolphin(path.join(dir, 'User'), false, path.join(dir, 'User', 'Wii'))(g)
      if (dir && g.core === 'citra' && g.titleId) return { ...threeDs(path.join(dir, 'Citra', 'sdmc'))(g), slug: slugify(`${g.system} ${g.titleId} citra`) }
      const dirs = { saves: dir ?? path.dirname(g.opens) }
      return { slug: bySlug(g), dirs, stem, hits: async (ls) => {
        if (!root) return named(dirs.saves, stem, (n) => SAVE_EXT.test(n), 0, ls)
        const first = await named(dir!, stem, (n) => !NOT_A_SAVE.test(n), 2, ls)
        if (first.length || dir === root) return first
        // Saved before the folders were sorted differently.
        const other = await named(root, stem, (n) => !NOT_A_SAVE.test(n), 3, ls)
        if (other.length) dirs.saves = path.dirname(other[0]!)
        return other.filter((p) => path.dirname(p) === dirs.saves)
      } }
    }
  }
}

const clean = async (v: Promise<string | undefined>) => { const t = (await v)?.replace(/^"|"$/g, '').replace(/\\\\/g, '\\'); return t || undefined }

type Seen = Map<string, string>
const NOISE = /(^|[\\/])(cache|shaders?|shader_?cache|logs?|screenshots?|textures?|states?|savestates?|sstates|statesaves|crash.*|covers?|thumbnails|gpucache)([\\/]|$)/i
/** Every file in the folders where saves could appear. */
export async function lookAt(plan: SavePlan): Promise<Seen> {
  const out: Seen = new Map()
  const walk = async (d: string, depth: number): Promise<void> => {
    for (const e of await list(d)) {
      const p = path.join(d, e.name)
      if (out.size > 40_000 || NOISE.test(p.slice(d.length))) continue
      if (e.isDirectory()) { if (depth > 0) await walk(p, depth - 1) } else if (e.isFile()) { const s = await fs.stat(p).catch(() => null); if (s) out.set(p, `${s.mtimeMs}/${s.size}`) }
    }
  }
  for (const w of plan.watch ?? []) await walk(w.root, w.token === 'saves' && !w.unit ? 0 : 7)
  return out
}

/** Which save files changed since then, under names that work on every PC. */
export function changedSaves(plan: SavePlan, before: Seen, after: Seen): string[] {
  const out = new Set<string>()
  for (const [p, v] of after) {
    if (before.get(p) === v) continue
    const w = plan.watch!.filter((x) => isInside(p, x.root, process.platform === 'win32')).sort((a, b) => b.root.length - a.root.length)[0]
    if (!w) continue
    const rel = path.relative(w.root, p).split(path.sep)
    if (w.unit) { if (rel.length > w.unit) out.add([w.token, ...rel.slice(0, w.unit)].join('/')); continue }
    if (NOT_A_SAVE.test(p) || !(SAVE_EXT.test(p) || rel.slice(0, -1).some((s) => /save|sram|nvram|battery|memcard|mempak|eeprom/i.test(s)))) continue
    out.add([w.token, ...rel].join('/'))
  }
  return [...out]
}
