import fs from 'node:fs/promises'
import path from 'node:path'
import picomatch from 'picomatch'
import type { GameSource } from '../../shared/types'
import type { Env } from '../env'
import { isDir, isInside, list } from '../fsx'
import { slugify } from '../../shared/util'
import type { ManifestGame, SavePattern } from './manifest-index'

/** The parts of a game that matter for finding its saves. */
export interface SaveSubject {
  title: string
  source: GameSource
  sourceId: string
  installDir: string
  steamAppId?: string
  prefix?: string
  storeRoot?: string
  savePaths?: string[]
  /** Those of them that the launcher found itself. */
  savesFound?: string[]
  /** Saves of an emulator game: their folders, under names that mean the same on every PC, and what is in them. */
  spots?: { slug: string; dirs: Record<string, string>; stem?: string; hits(): Promise<string[]> }
}

/** The folder that holds the history of a game's saves. */
export const slugOf = (g: Pick<SaveSubject, 'title' | 'spots'>) => g.spots?.slug ?? slugify(g.title)

/**
 * Folders that mean the same thing on every PC. Files are stored under these names, so a save made in
 * C:\Users\Ana\Documents can go back to D:\Docs on another PC, or into a Proton prefix on a Steam Deck.
 */
export interface Space {
  os: 'windows' | 'linux'
  nocase: boolean
  dirs: Record<string, string>
}

export interface SaveFile { abs: string; name: string; size: number; mtime: number }
export interface Place { path: string; custom: boolean; /** The launcher found it by itself. */ found?: boolean; files: number; size: number }
export interface Located { files: SaveFile[]; places: Place[]; registry: string[]; known: boolean }

const MAX_FILES = 30_000
const MAX_BYTES = 8 * 1024 ** 3
const IGNORE = /^(steam_autocloud\.vdf|desktop\.ini|thumbs\.db|\.ds_store)$/i
/** Written anew each time a game runs, and never part of a save. */
const LOGS = /\.(log|dmp|mdmp)$|^(output_log|player-prev).*$/i, LOG_DIRS = /^(logs?|crash(es|reports?|dumps?)?|crashpad|.*cache|shaders?|unity|temp)$/i

export async function spacesFor(g: SaveSubject, env: Env): Promise<Space[]> {
  if (g.spots) {
    const { spots, ...rest } = g
    return (await spacesFor(rest, env)).map((s, i) => { const { game: _g, store: _s, ...dirs } = s.dirs; return { ...s, dirs: i ? dirs : { ...dirs, ...spots.dirs } } })
  }
  const shared: Record<string, string> = { game: g.installDir, ...(g.storeRoot ? { store: g.storeRoot } : {}) }
  if (env.platform === 'win32') {
    return [{
      os: 'windows', nocase: true,
      dirs: {
        ...shared, winHome: env.home, winDocuments: env.documents, winAppData: env.appData, winLocalAppData: env.localAppData,
        winLocalLow: env.localLow, winPublic: env.publicDir, winProgramData: env.programData,
      },
    }]
  }
  const out: Space[] = [{ os: 'linux', nocase: false, dirs: { ...shared, linuxHome: env.home, linuxConfig: env.xdgConfig, linuxData: env.xdgData } }]
  if (g.prefix) {
    const c = path.join(g.prefix, 'drive_c')
    let user = 'steamuser'
    if (!(await isDir(path.join(c, 'users', user)))) {
      const others = (await list(path.join(c, 'users'))).filter((d) => d.isDirectory() && d.name !== 'Public').map((d) => d.name)
      user = others.includes(env.user) ? env.user : others[0] ?? user
    }
    const home = path.join(c, 'users', user)
    const docs = (await isDir(path.join(home, 'Documents'))) || !(await isDir(path.join(home, 'My Documents'))) ? 'Documents' : 'My Documents'
    out.push({
      os: 'windows', nocase: true,
      dirs: {
        ...shared, winHome: home, winDocuments: path.join(home, docs), winAppData: path.join(home, 'AppData', 'Roaming'),
        winLocalAppData: path.join(home, 'AppData', 'Local'), winLocalLow: path.join(home, 'AppData', 'LocalLow'),
        winPublic: path.join(c, 'users', 'Public'), winProgramData: path.join(c, 'ProgramData'),
      },
    })
  }
  return out
}

const PLACEHOLDER: Record<string, { win?: string; linux?: string }> = {
  '<base>': { win: 'game', linux: 'game' },
  '<root>': { win: 'store', linux: 'store' },
  '<home>': { win: 'winHome', linux: 'linuxHome' },
  '<winDocuments>': { win: 'winDocuments' },
  '<winAppData>': { win: 'winAppData' },
  '<winLocalAppData>': { win: 'winLocalAppData' },
  '<winLocalAppDataLow>': { win: 'winLocalLow' },
  '<winPublic>': { win: 'winPublic' },
  '<winProgramData>': { win: 'winProgramData' },
  '<xdgConfig>': { linux: 'linuxConfig' },
  '<xdgData>': { linux: 'linuxData' },
}

const STORE_NAME: Partial<Record<GameSource, string>> = {
  steam: 'steam', epic: 'epic', gog: 'gog', 'gog-offline': 'gog', ubisoft: 'uplay', ea: 'origin', origin: 'origin', xbox: 'microsoft',
}

function applies(p: SavePattern, os: string, store: string | undefined) {
  if (!p.w) return true
  return p.w.some((w) => {
    const [o, s] = w.split('/')
    if (o && o !== os) return false
    if (!s) return true
    return store ? s === store : s !== 'microsoft' // store unknown (own folder): try them all, only what exists counts
  })
}

/** Turns "<winDocuments>/My Games/*.sav" into a start folder and path parts. */
export function resolvePattern(p: string, space: Space, g: SaveSubject, user: string): { base: string; segs: string[] } | null {
  const m = /^(<\w+>)\/+(.+)$/.exec(p)
  if (!m) return null
  const token = PLACEHOLDER[m[1]!]?.[space.os === 'windows' ? 'win' : 'linux']
  const base = token && space.dirs[token]
  if (!base) return null
  const segs = m[2]!.split('/').filter((s) => s && s !== '.')
  if (segs.includes('..')) return null
  const fill = segs.map((s) => s
    .replace(/<storeUserId>/g, '*').replace(/<storeGameId>/g, g.steamAppId ?? g.sourceId)
    .replace(/<osUserName>/g, user).replace(/<game>/g, path.basename(g.installDir)))
  return fill.some((s) => /<\w+>/.test(s)) ? null : { base, segs: fill }
}

/** Finds what exists for path parts that may hold wildcards. */
export async function expand(base: string, segs: string[], nocase: boolean): Promise<string[]> {
  let cur = [base]
  for (let i = 0; i < segs.length && cur.length; i++) {
    const seg = segs[i]!
    const next: string[] = []
    if (seg === '**') {
      const walk = async (d: string, depth: number) => {
        next.push(d)
        if (depth < 8 && next.length < 5000) for (const e of await list(d)) if (e.isDirectory()) await walk(path.join(d, e.name), depth + 1)
      }
      for (const d of cur) if (await isDir(d)) await walk(d, 0)
      if (i === segs.length - 1) return next
    } else {
      const magic = /[*?[\]{}]/.test(seg)
      const match = magic ? picomatch(seg, { nocase, dot: true, nonegate: true, noextglob: true }) : null
      for (const d of cur) {
        if (!match) {
          const direct = path.join(d, seg)
          if (await fs.lstat(direct).then(() => true, () => false)) { next.push(direct); continue }
          if (nocase) for (const e of await list(d)) if (e.name.toLowerCase() === seg.toLowerCase()) next.push(path.join(d, e.name))
        } else for (const e of await list(d)) if (match(e.name) || e.name === seg) next.push(path.join(d, e.name))
      }
    }
    cur = [...new Set(next)]
  }
  return cur
}

/** Stands for the ROM's file name, which can differ between PCs. */
const ROM = '%rom%'

/** The name a file is stored under: the closest known folder plus the rest of the path. */
export function portableName(abs: string, spaces: Space[], custom: string[], win: boolean, stem?: string): string {
  let best: { token: string; dir: string } | null = null
  for (const s of spaces) for (const [token, dir] of Object.entries(s.dirs)) {
    if (isInside(abs, dir, win) && (!best || dir.length > best.dir.length)) best = { token, dir }
  }
  if (best) return [best.token, ...path.relative(best.dir, abs).split(/[\\/]/).map((s) => (stem && s.toLowerCase().startsWith(stem.toLowerCase()) && /^([._]|$)/.test(s.slice(stem.length)) ? ROM + s.slice(stem.length) : s))].join('/')
  // Somewhere of the person's own: remembered by the name of the folder they added.
  const root = custom.filter((c) => isInside(abs, c, win)).sort((a, b) => b.length - a.length)[0]!
  return ['folder', slugify(path.basename(root)), ...path.relative(root, abs).split(/[\\/]/).filter(Boolean)].join('/')
}

/** Where a stored file belongs on this PC. Null when this PC has no such place, or the name isn't safe. */
export async function targetFor(name: string, spaces: Space[], custom: string[], stem?: string): Promise<string | null> {
  const parts = name.split('/').map((p) => (stem && p.startsWith(ROM) ? stem + p.slice(ROM.length) : p))
  if (parts.some((p) => p.startsWith(ROM))) return null
  if (parts.length < 2 || parts.some((p) => !p || p === '.' || p === '..' || /[\\:\0]/.test(p) || p.length > 255)) return null
  const rest = parts.slice(1)
  // Nothing that starts with the computer has any business in a save.
  if (/(^|\/)(start menu\/|autostart\/|\.config\/autostart|\.bashrc$|\.profile$|\.ssh\/)/i.test(rest.join('/'))) return null
  if (parts[0] === 'folder') {
    const root = custom.find((c) => slugify(path.basename(c)) === parts[1])
    if (!root) return null
    return parts.length === 2 ? root : path.join(root, ...parts.slice(2))
  }
  for (const s of spaces) {
    const dir = Object.hasOwn(s.dirs, parts[0]!) ? s.dirs[parts[0]!] : undefined
    if (dir) return s.nocase ? matchCase(dir, rest) : path.join(dir, ...rest)
  }
  return null
}

/** To a Windows game, "my games" and "My Games" are the same folder: reuse the one that exists. */
async function matchCase(dir: string, rest: string[]): Promise<string> {
  let cur = dir
  for (const seg of rest) {
    const direct = path.join(cur, seg)
    const names = (await list(cur)).map((e) => e.name)
    const alt = names.includes(seg) ? undefined : names.find((n) => n.toLowerCase() === seg.toLowerCase())
    cur = alt ? path.join(cur, alt) : direct
  }
  return cur
}

/** Why a folder can't be used as a save location, or null when it can. */
export async function savePathProblem(p: string, g: SaveSubject, env: Env): Promise<string | null> {
  const roots = (await spacesFor(g, env)).flatMap((s) => Object.values(s.dirs))
  return roots.some((r) => isInside(r, p, env.platform === 'win32')) ? 'That folder holds much more than saves. Pick the folder with only the save files.' : null
}

const weight = (p: SavePattern) => p.p.split('/').length * 2 + (/[*?]/.test(p.p.split('/').pop()!) ? 0 : 1)

export async function locate(g: SaveSubject, entry: ManifestGame | null, env: Env, opt: { includeConfig: boolean; also?: string[] }): Promise<Located> {
  const win = env.platform === 'win32'
  const spaces = await spacesFor(g, env)
  const custom = g.savePaths ?? []
  const store = STORE_NAME[g.source]
  const files = new Map<string, SaveFile & { w: number }>()
  const settingsOnly = new Map<string, number>()
  const places: Place[] = []
  const placeSeen = new Set<string>()
  let bytes = 0

  const found = new Set(g.savesFound ?? [])
  const visit = async (p: string, onFile: (abs: string, size: number, mtime: number) => void, depth = 0, tidy = false): Promise<void> => {
    const st = await fs.lstat(p).catch(() => null)
    if (!st || st.isSymbolicLink()) return
    if (st.isDirectory()) {
      if (depth < 24) for (const e of await list(p)) if (!tidy || !e.isDirectory() || !LOG_DIRS.test(e.name)) await visit(path.join(p, e.name), onFile, depth + 1, tidy)
    } else if (st.isFile() && !IGNORE.test(path.basename(p)) && !(tidy && LOGS.test(path.basename(p)))) onFile(p, st.size, Math.floor(st.mtimeMs / 1000) * 1000)
  }

  const emuHits = g.spots ? [...(await g.spots.hits()), ...(opt.also ?? [])] : []
  // Asking for the saves can settle where they are, so the folders are read afterwards.
  if (g.spots) spaces.splice(0, spaces.length, ...(await spacesFor(g, env)))
  const tokenRoots = spaces.flatMap((s) => Object.values(s.dirs))
  const take = async (hit: string, w: number, isCustom: boolean, as = hit) => {
    // A whole game or a whole home folder is never "the save".
    if (tokenRoots.some((r) => isInside(r, hit, win))) return
    const place: Place = places.find((x) => as !== hit && x.path === as) ?? { path: as, custom: isCustom, files: 0, size: 0, found: found.has(as) || undefined }
    await visit(hit, (abs, size, mtime) => {
      place.files++
      place.size += size
      const key = win ? abs.toLowerCase() : abs
      const had = files.get(key)
      if (had) { had.w = Math.max(had.w, w); return }
      bytes += size
      files.set(key, { abs, name: portableName(abs, spaces, custom, win, g.spots?.stem), size, mtime, w })
      if (files.size > MAX_FILES || bytes > MAX_BYTES) throw new Error('The save folder holds too much to be saves. Check the save locations.')
    }, 0, found.has(as))
    const key = win ? as.toLowerCase() : as
    if (!placeSeen.has(key)) { placeSeen.add(key); places.push(place) }
  }

  for (const p of entry?.files ?? []) {
    for (const s of spaces) {
      if (!applies(p, s.os, store)) continue
      const r = resolvePattern(p.p, s, g, env.user)
      if (!r) continue
      const hits = await expand(r.base, r.segs, s.nocase)
      if (p.t === 'c' && !opt.includeConfig) {
        for (const h of hits) await visit(h, (abs) => settingsOnly.set(win ? abs.toLowerCase() : abs, weight(p)))
      } else for (const h of hits) await take(h, weight(p), false)
    }
  }
  // "Saves/*.dat" also matches "Saves/settings.dat"; the more exact entry decides.
  for (const [k, w] of settingsOnly) { const f = files.get(k); if (f && w > f.w) files.delete(k) }
  for (const h of new Set(emuHits)) await take(h, 5, false)
  for (const c of custom) {
    // All files that are called alike, such as SAVE1.DAT and SAVE2.DAT.
    const name = path.basename(c), alike = found.has(c) && name.includes('*') ? await expand(path.dirname(c), [name], win) : [c]
    for (const x of alike) await take(x, 1000, true, c)
    if (!alike.length) places.push({ path: c, custom: true, files: 0, size: 0, found: true })
  }

  // Folders inside other listed folders add nothing to what the person sees.
  const shown = places.filter((a) => a.files > 0 || a.custom).filter((a, _, all) => !all.some((b) => b !== a && b.custom === a.custom && a.path !== b.path && isInside(a.path, b.path, win)))

  const registry = win ? (entry?.registry ?? [])
    .filter((p) => /^HKEY_CURRENT_USER\/.+\/.+/i.test(p.p) && !/[*<]/.test(p.p) && applies(p, 'windows', store) && (p.t !== 'c' || opt.includeConfig))
    .map((p) => p.p.replace(/\//g, '\\')) : []

  return {
    files: [...files.values()].map(({ w: _w, ...f }) => f).sort((a, b) => (a.name < b.name ? -1 : 1)),
    places: shown, registry, known: !!(g.spots || entry?.files.length || entry?.registry.length || custom.length),
  }
}
