import fs from 'node:fs/promises'
import path from 'node:path'
import { REPO } from '../shared/app'
import { system } from '../shared/systems'
import type { FolderCandidate, FoundGame, RecompInfo } from '../shared/types'
import type { Env } from './env'
import { findExes, titleFromFolder, type Exe } from './exes'
import { isDir, isFile, isInside, list, pathKey, readText, subdirs, writeAtomic } from './fsx'
import type { Fetch } from './saves/manifest'
import type { SavePattern } from './saves/manifest-index'
import { readBinary, type Entry } from './shortcuts'
import type { Store } from './stores'
import { steamRoot } from './stores/steam'
import bundled from '../../recomps.json'

/**
 * PC versions of console games: recompiled ones, and ports from decompiled code. They come as a folder without a store, so this says which
 * game a folder is. In this order:
 *  1. recomplauncher.json next to the program. Its makers write it, and say that any launcher may read it.
 *  2. The names of the programs in recomps.json.
 *  3. A name that says it: "...Recomp" or "...Recompiled".
 * Written from the description of that file and from what the other launchers leave on the disk.
 */
export interface RecompRow { name: string; game?: string; console?: string; repo: string; programs: string[]; saves?: string[]; /** Endings of files that lie next to the real one. */ near?: string[]; /** Other programs are called the same. */ common?: boolean }
export interface Recomp extends RecompInfo { name: string; /** Its own folder. */ dir: string; /** The program that starts it. */ exe?: string }
interface Profile { name?: string; repo?: string; programs: string[]; saves: string[] }

export const PROFILE = 'recomplauncher.json'
const WORD = /recomp(iled|ilation|ed)?(?![a-z])/i
/** Programs that make recompiled games, or start them. */
const TOOL = /^(n64|rsp|ps2|psp|ps3|ps4|ps5|psx|xenon|xenos|xbox|xbe|switch|3ds|dol|gc|gb|nds|snes|nes)recomp(iler|iled|cli)?$|^(offlinemod|recompmod|liverecomp)|^rexglue|recomp(launcher|hub|store|framework|iler)|^(quiver|github)launcher$|recomptests?$/
const SETUP = /setup|install(er)?\b|unins|updat(e|er)\b|builder|redist|crash/i
const str = (v: unknown, n = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : undefined)

/** Letters and digits only, so that "Mario-Kart_7" and "mario kart 7" are the same. */
export const nameKey = (s: string) => s.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '')
const TAIL = /[-_. ]+(v?\d+(\.\d+)+[\w.-]*|linux|windows|win(32|64)?|x64|x86([-_]64)?|amd64|i686|aarch64|arm64|64|steam-?deck|portable|release|gnu|noavx2)$/i
/** "Takedawn-0.3.1-linux-x86_64.AppImage" is "Takedawn". */
export function stemOf(file: string): string {
  let s = path.basename(file).replace(/\.(exe|appimage|x86_64|x86|sh|bat|cmd)$/i, '')
  for (let t = s.replace(TAIL, ''); t && t !== s; t = s.replace(TAIL, '')) s = t
  return s
}
const repoKey = (r?: string) => r?.trim().toLowerCase().replace(/^(https?:\/\/)?(www\.)?github\.com\//, '').replace(/(\.git)?\/*$/, '') ?? ''

export function readRows(j: unknown): RecompRow[] {
  const rows = (j as { recomps?: unknown[] } | null)?.recomps
  return !Array.isArray(rows) ? [] : rows.slice(0, 5000).flatMap((x: any): RecompRow[] => {
    const name = str(x?.name), repo = str(x?.repo), words = (v: unknown) => (Array.isArray(v) ? v.flatMap((y) => str(y) ?? []).slice(0, 30) : [])
    return name && repo && /^[\w.-]+\/[\w.-]+$/.test(repo) ? [{ name, repo, game: str(x.game), console: system(x.console)?.id, programs: words(x.programs), saves: words(x.saves).filter(goodPlace), near: words(x.near), common: x.common === true }] : []
  })
}

const PLACES: Record<string, string[]> = {
  install: ['<base>'], data: ['<base>/recompdata'], documents: ['<winDocuments>', '<home>/Documents'], home: ['<home>'],
  local: ['<winLocalAppData>', '<xdgData>'], config: ['<winAppData>', '<xdgConfig>'], appdata: ['<winAppData>', '<xdgData>'],
}
const goodPlace = (p: string) => /^\{(install|data|documents|home|local|config|appdata)\}(\/[^<>{}:|"?\\]+)+\/?$/.test(p) && !p.split('/').some((x) => x === '..' || x === '.') && !/^\{(documents|home|local|config|appdata)\}\/\*/.test(p)
/** Where it keeps its saves, the way the list of the community writes it. */
export function savePlaces(saves: string[] | undefined): SavePattern[] {
  return (saves ?? []).filter(goodPlace).flatMap((s) => { const m = /^\{(\w+)\}(\/.*?)\/?$/.exec(s)!; return PLACES[m[1]!]!.map((p): SavePattern => ({ p: p + m[2]!, t: 's', ...(p === '<home>/Documents' ? { w: ['linux'] } : {}) })) })
}

async function readProfile(dir: string): Promise<Profile | null> {
  const text = await readText(path.join(dir, PROFILE))
  if (!text || text.length > 3_000_000) return null
  try {
    const j = JSON.parse(text.replace(/^\uFEFF/, '')), many = Array.isArray(j.games) ? j.games : [], programs = [j.start, ...many.map((g: any) => g?.start)].flatMap((s: any) => s?.program ?? [])
    return { name: str(j.name), repo: str(j.repo), programs: [...new Set(programs.flatMap((p: unknown) => str(p, 300) ?? []))] as string[], saves: (Array.isArray(j.saves) ? j.saves : []).flatMap((s: unknown) => str(s, 300) ?? []).filter(goodPlace).slice(0, 20) }
  } catch { return null }
}

/** "FFTARecomp" and "mario_kart_recomp" as people would write them. */
function spoken(name: string): string {
  let t = titleFromFolder(name.replace(/[-_]+/g, ' ')).replace(/([a-z\d])(Recomp)/g, '$1 $2').replace(/([a-z])(\d)/g, '$1 $2')
  if (t === t.toLowerCase()) t = t.replace(/\b[a-z]/g, (c) => c.toUpperCase())
  return t.replace(/\s+/g, ' ').trim()
}
/** What is left of the name is the game. */
const without = (t: string) => t.replace(new RegExp(`[\\s:,(-]*\\b(the\\s+)?(static\\s+)?${WORD.source}.*$`, 'i'), '').replace(/[\s:,-]+$/, '').trim()

export interface RecompPlaces { /** The launcher's own folder for games. */ folders?: string[]; /** Other drives of this PC. */ drives?: string[] }

export class Recomps {
  rows: RecompRow[] = readRows(bundled)
  private names = new Map<string, RecompRow[]>()
  private repos = new Map<string, RecompRow>()
  constructor(private o: { dir: string; env: Env; fetch: Fetch; places(): Promise<RecompPlaces>; /** The launcher's own entries in Steam. */ mine?(exe: string): boolean }) { this.index() }

  private index() {
    this.names.clear(); this.repos.clear()
    for (const r of this.rows) { this.repos.set(repoKey(r.repo), r); for (const k of new Set(r.programs.map((p) => nameKey(stemOf(p))))) if (k) this.names.set(k, [...(this.names.get(k) ?? []), r]) }
  }
  private get cache() { return path.join(this.o.dir, 'recomps-list.json') }
  async init() { const saved = readRows(await readText(this.cache).then((t) => (t ? JSON.parse(t) : null)).catch(() => null)); if (saved.length >= this.rows.length) { this.rows = saved; this.index() } }
  /** New ones can be added without a new version of the launcher. */
  async refresh(): Promise<boolean> {
    const r = await this.o.fetch(`https://raw.githubusercontent.com/${REPO}/HEAD/recomps.json`, { signal: AbortSignal.timeout(20_000) })
    const next = r.ok ? readRows(await r.json()) : []
    if (!next.length) return false
    this.rows = next; this.index()
    await writeAtomic(this.cache, JSON.stringify({ recomps: next }))
    return true
  }

  private info(row: RecompRow | undefined, p?: Profile | null): RecompInfo { return { game: row?.game ?? (row && !WORD.test(row.name) ? row.name : undefined), system: row?.console, repo: p?.repo && /^[\w.-]+\/[\w.-]+$/.test(p.repo) ? p.repo : row?.repo, saves: p?.saves.length ? p.saves : row?.saves?.length ? row.saves : undefined } }

  /** Of the programs that it names, the one that is made for this system. */
  private async made(dir: string, names: string[]): Promise<string | undefined> {
    const linux = this.o.env.platform === 'linux', windows = (p: string) => /\.(exe|bat|cmd)$/i.test(p), here: string[] = []
    for (const n of names) {
      if (/^([a-z]:|[\\/])|(^|[\\/])\.\.([\\/]|$)/i.test(n) || /\.app(\/|$)/i.test(n)) continue
      const p = path.join(dir, ...n.replace(/^\{install\}\//, '').split(/[\\/]/))
      if (await isFile(p)) here.push(p)
      else if (linux && /\.appimage$/i.test(n)) { const any = (await list(dir)).filter((e) => e.isFile() && /\.appimage$/i.test(e.name)); if (any.length === 1) here.push(path.join(dir, any[0]!.name)) }
    }
    return linux ? here.find((p) => !windows(p)) ?? here.find((p) => /\.exe$/i.test(p)) : here.find((p) => /\.exe$/i.test(p)) ?? here.find(windows)
  }

  /** Says which game a program is, by its name and by what lies next to it. */
  async program(exe: string): Promise<Recomp | null> {
    const stem = stemOf(exe), k = nameKey(stem), dir = path.dirname(exe), image = /\.appimage$/i.test(exe)
    if (!k || TOOL.test(k) || SETUP.test(path.basename(exe))) return null
    const around = nameKey(path.basename(dir)) + ' ' + nameKey(path.basename(path.dirname(dir)))
    const rows = this.names.get(k) ?? [], said = (r: RecompRow) => [r.repo.split('/')[1]!, r.name, r.game ?? ''].map(nameKey).some((x) => x.length > 3 && x !== k && around.includes(x))
    const row = rows.length > 1 ? rows.find(said) ?? rows[0] : rows[0]
    if (row) {
      const beside = row.near?.length ? (await list(dir)).some((e) => row.near!.some((n) => e.name.toLowerCase().endsWith(n))) : false
      // A short or an ordinary name needs more than itself.
      if (beside || (row.near?.length ? image : !row.common && k.length > 4 && (rows.length === 1 || said(row))) || said(row)) return { ...this.info(row), name: row.name, dir: homeOf(exe), exe }
    }
    if (!WORD.test(stem)) return null
    const name = spoken(stem), game = without(name)
    // "recomp.exe" alone says nothing.
    return !game ? null : { name, game: game.length > 2 ? game : undefined, dir: homeOf(exe), exe }
  }

  /** Which game is in this folder? `exes`: its programs, the most likely one first. */
  async identify(dir: string, exes: string[]): Promise<Recomp | null> {
    const inside = (await list(dir)).filter((e) => !e.name.startsWith('.')), only = inside.length === 1 && inside[0]!.isDirectory() ? path.join(dir, inside[0]!.name) : undefined
    for (const at of [dir, ...(only ? [only] : [])]) {
      const p = await readProfile(at)
      if (!p) continue
      const row = this.repos.get(repoKey(p.repo)), exe = (await this.made(at, p.programs)) ?? (await this.made(at, (row?.programs ?? []).flatMap((n) => [`${n}.exe`, n, `${n}.AppImage`])))
      const folder = spoken(path.basename(at))
      return { ...this.info(row, p), name: p.name ?? row?.name ?? folder, game: row ? this.info(row).game : without(p.name ?? folder) || undefined, dir: at, exe }
    }
    const near = exes.filter((e) => path.relative(dir, e).split(path.sep).length <= 4), native = (e: string) => Number(!/\.(exe|bat|cmd)$/i.test(e))
    const order = this.o.env.platform === 'linux' ? [...near].sort((a, b) => native(b) - native(a)) : near
    let by: Recomp | null = null
    for (const e of order) { const r = await this.program(e); if (r?.repo) return r; by ??= r }
    // Its folder can say it too, when its program has an ordinary name.
    const folder = path.basename(only ?? dir), k = nameKey(stemOf(folder))
    if (!by && WORD.test(folder) && !TOOL.test(k) && order.some((e) => !SETUP.test(path.basename(e)) && !TOOL.test(nameKey(stemOf(e))))) {
      const row = [...this.repos.values()].find((r) => nameKey(r.repo.split('/')[1]!) === k || nameKey(r.name) === k), name = row?.name ?? spoken(stemOf(folder))
      if (row || without(name)) by = { ...this.info(row), name, game: (row && this.info(row).game) ?? without(name), dir: only ?? dir }
    }
    return by
  }

  /** A quick look: reads names only, so that a folder with many things in it doesn't take long. */
  private async glance(dir: string): Promise<Recomp | null> {
    let at = dir, here = await list(at)
    const only = here.filter((e) => !e.name.startsWith('.'))
    if (only.length === 1 && only[0]!.isDirectory()) { at = path.join(dir, only[0]!.name); here = await list(at) }
    const files = here.filter((e) => e.isFile()), startable = files.filter((e) => /\.exe$/i.test(e.name) || (this.o.env.platform === 'linux' && /^[^.]+$|\.(appimage|x86_64|sh)$/i.test(e.name))).slice(0, 60)
    const told = files.some((e) => e.name.toLowerCase() === PROFILE)
    if (!told && !startable.length) return null
    if (!told && !WORD.test(path.basename(at)) && !startable.some((e) => { const k = nameKey(stemOf(e.name)); return this.names.has(k) || WORD.test(stemOf(e.name)) })) return null
    const r = await this.identify(at, startable.map((e) => path.join(at, e.name)))
    return !r || (told && !r.exe) ? null : r.exe ? r : { ...r, exe: (await findExes(at, r.name, this.o.env.platform, 2)).map((e) => e.path).find((e) => !SETUP.test(path.basename(e)) && !TOOL.test(nameKey(stemOf(e)))) }
  }

  // ------------------------------------------------------------ everything on this PC

  /** What other launchers, Steam and the usual folders have. `more`: folders to look into as well, such as those with ROMs. */
  async scan(more: string[] = []): Promise<FoundGame[]> {
    const { env } = this.o, win = env.platform === 'win32', out: FoundGame[] = [], ids = new Set<string>(), dirs = new Set<string>()
    const add = (r: Recomp | null, x: Partial<FoundGame> = {}) => {
      if (!r || (!r.exe && !x.launch)) return
      const at = pathKey(x.launch ? r.dir : r.exe!, win), id = repoKey(r.repo) || nameKey(r.name)
      if (dirs.has(at) || ids.has(id)) return
      dirs.add(at); ids.add(id)
      const { name, exe, dir: home, ...recomp } = r
      out.push({ source: 'recomp', sourceId: id, title: name, installDir: home, launch: { kind: 'exe', exe: exe!, cwd: path.dirname(exe ?? home) }, recomp, ...x })
    }
    const safe = (p: Promise<unknown>) => p.catch(() => {})
    await safe(this.recompLauncher(add))
    await safe(this.otherLaunchers(add))
    await safe(this.inSteam(add))
    if (!win) { await safe(this.images(add)); await safe(this.flatpaks(add)) }
    const { folders = [], drives = [] } = await this.o.places().catch((): RecompPlaces => ({}))
    const usual = ['Games', 'Recomps', 'Recomp', 'Recompiled', 'Recomp Library', 'PC Ports', 'Ports'], home = env.home
    const roots = [...more, ...folders, ...usual.map((n) => path.join(home, n)), path.join(home, 'Games', 'Recomp Library'), home, ...['Downloads', 'Desktop'].map((n) => path.join(home, n)), env.documents, ...drives.flatMap((d) => [d, ...usual.map((n) => path.join(d, n))]),
      ...(win ? [] : ['ports', 'n64recomp', 'recomp', 'recomps', 'pcports'].flatMap((n) => [path.join(home, 'Emulation', 'roms', n), path.join(home, 'retrodeck', 'roms', n), path.join(home, 'ROMs', n)]))]
    const seen = new Set<string>()
    for (const root of roots) {
      const k = pathKey(root, win)
      if (seen.has(k) || !(await isDir(root))) continue
      seen.add(k)
      for (const d of (await subdirs(root)).slice(0, 400)) if (!path.basename(d).startsWith('.')) add(await this.glance(d).catch(() => null))
    }
    return out
  }

  /** RecompLauncher: library.json has every game with its folder, its program and its hours. */
  private async recompLauncher(add: Adder) {
    const { env } = this.o, id = 'com.recomplauncher.app'
    for (const at of env.platform === 'win32' ? [path.join(env.appData, id)] : [path.join(env.xdgData, id), path.join(env.home, '.var', 'app', id, 'data', id)]) {
      const j = await json(path.join(at, 'library.json'))
      for (const g of Object.values<any>(j?.installed ?? {})) {
        const dir = str(g?.path, 1000)
        if (!dir || !(await isDir(dir))) continue
        const exe = str(g.exe, 1000) && path.resolve(dir, str(g.exe, 1000)!), r = (exe && (await isFile(exe)) ? null : await this.glance(dir)) ?? (await this.identify(dir, exe ? [exe] : []))
        const row = this.repos.get(repoKey(str(g.repo))), name = str(g.name) ?? r?.name ?? spoken(path.basename(dir)), own = { ...this.info(row), ...r }
        add({ ...own, name: row?.name ?? name, game: own.game ?? str(g.game) ?? (without(name) || undefined), repo: str(g.repo)?.match(/^[\w.-]+\/[\w.-]+$/)?.[0] ?? own.repo, exe: exe && (await isFile(exe)) ? exe : r?.exe, dir: r?.dir ?? dir },
          { playedMinutes: Math.round(Number(g.played_secs) / 60) || undefined, lastPlayed: Number(g.last_played) * 1000 || undefined })
      }
      for (const lib of [j?.settings?.library_dir, ...(j?.settings?.library_dirs ?? [])]) if (str(lib, 1000) && (await isDir(lib))) for (const d of (await subdirs(lib)).slice(0, 400)) add(await this.glance(d).catch(() => null))
    }
  }

  /** Quiver Launcher and GithubLauncher keep apps.json next to a folder "Apps". ReComp Launcher has one list with programs. */
  private async otherLaunchers(add: Adder) {
    const { env } = this.o, win = env.platform === 'win32', bases = [env.localAppData, env.appData, ...(win ? [] : [env.xdgData]), ...['Downloads', 'Desktop', 'Documents', 'Games', 'Applications', ''].map((d) => path.join(env.home, d))], roots: string[] = []
    for (const b of bases) if (b) for (const d of await subdirs(b)) if (/quiver|github ?launcher|recomp.?launcher/i.test(path.basename(d))) roots.push(d, ...(await subdirs(d)).slice(0, 40))
    for (const at of roots) {
      const apps = await appList(at)
      if (apps) {
        const conf = await json(path.join(at, 'settings.json')), home = str(conf?.AppsPath, 1000) ?? str(conf?.GamesPath, 1000) ?? ((await isDir(path.join(at, 'Apps'))) ? path.join(at, 'Apps') : path.join(at, 'RecompiledGames'))
        for (const a of apps) {
          const folder = str(a?.folderName), dir = str(a?.installPath, 1000) ?? (folder && path.join(home, folder))
          if (!dir || !(await isDir(dir))) continue
          const picked = str(await readText(path.join(dir, 'selected_executable.txt')), 1000), row = this.repos.get(repoKey(str(a.repository))), name = str(a.name) ?? folder!, r = await this.glance(dir)
          if (!r && !row && !WORD.test(`${name} ${a.repository}`)) continue
          const exe = picked && (await isFile(picked)) ? picked : r?.exe ?? (await firstProgram(dir, win))
          add({ ...this.info(row), ...r, name: row?.name ?? r?.name ?? name, exe, dir: r?.dir ?? dir })
        }
      }
      const list2 = (await json(path.join(at, 'games.json'))) ?? (await json(path.join(at, 'data', 'games.json')))
      if (Array.isArray(list2)) for (const g of list2) { const exe = str(g?.exe_path, 1000); if (!exe || !(await isFile(exe))) continue; const r = (await this.glance(path.dirname(exe))) ?? (await this.program(exe)); if (r) add({ ...r, exe }) }
    }
  }

  /** Games that were added to Steam by hand. */
  private async inSteam(add: Adder) {
    const root = await steamRoot(this.o.env), val = (e: Entry[], n: string) => String(e.find(([k]) => k.toLowerCase() === n)?.[1] ?? '')
    if (root) for (const u of await subdirs(path.join(root, 'userdata'))) {
      const b = await fs.readFile(path.join(u, 'config', 'shortcuts.vdf')).catch(() => null)
      if (!b) continue
      let rows: Entry[] = []
      try { const v = readBinary(b).find(([n]) => n.toLowerCase() === 'shortcuts')?.[1]; if (Array.isArray(v)) rows = v } catch { continue }
      for (const [, e] of rows) {
        if (!Array.isArray(e)) continue
        const exe = val(e, 'exe').trim().replace(/^"([^"]+)".*$/, '$1'), name = val(e, 'appname')
        if (!path.isAbsolute(exe) || this.o.mine?.(exe) || !(await isFile(exe))) continue
        const r = await this.program(exe), whole = r ?? (await this.glance(path.dirname(exe)))
        if (whole) add({ ...whole, exe })
        else if (WORD.test(name) && !TOOL.test(nameKey(name)) && !/flatpak$/.test(exe)) add({ name: name.trim().slice(0, 200), game: without(name) || undefined, dir: homeOf(exe), exe })
      }
    }
  }

  /** Linux: AppImages that lie in the usual folders, or that the start menu has. */
  private async images(add: Adder) {
    const { env } = this.o, all = new Set<string>()
    for (const d of ['AppImages', 'Applications', '.local/bin', 'Downloads', 'Desktop', 'Games']) for (const e of await list(path.join(env.home, d))) if (/\.appimage$/i.test(e.name)) all.add(path.join(env.home, d, e.name))
    for (const e of await list(path.join(env.xdgData, 'applications'))) if (e.name.endsWith('.desktop')) { const m = /^Exec=.*?"?(\/[^"\n]*?\.appimage)/im.exec((await readText(path.join(env.xdgData, 'applications', e.name))) ?? '')?.[1]; if (m && (await isFile(m))) all.add(m) }
    for (const f of [...all].slice(0, 400)) add(await this.program(f))
  }

  private async flatpaks(add: Adder) {
    const { env } = this.o
    for (const base of ['/var/lib/flatpak', path.join(env.xdgData, 'flatpak')]) for (const e of await list(path.join(base, 'exports', 'share', 'applications'))) {
      const id = e.name.replace(/\.desktop$/, ''), last = id.split('.').pop()!
      if (!WORD.test(last) || TOOL.test(nameKey(last))) continue
      const text = (await readText(path.join(base, 'exports', 'share', 'applications', e.name))) ?? '', k = nameKey(last), row = [...this.repos.values()].find((r) => nameKey(r.repo.split('/')[1]!) === k || r.programs.some((p) => nameKey(p) === k)), name = row?.name ?? str(/^Name=(.+)$/m.exec(text)?.[1]) ?? spoken(last)
      const info = this.info(row), dir = path.join(env.home, '.var', 'app', id)
      // Everything of a Flatpak is in a folder of its own.
      const saves = info.saves?.map((s) => s.replace(/^\{config\}/, '{install}/config').replace(/^\{(local|appdata)\}/, '{install}/data'))
      add({ ...info, saves, name, game: info.game ?? (without(name) || undefined), dir }, { launch: { kind: 'exe', exe: '/usr/bin/flatpak', argv: ['run', id], cwd: env.home } })
    }
  }

  /** What the folder import shows. Several of these games in one folder, or the folder of a launcher for them, become a row for each. */
  async candidates(rows: FolderCandidate[], added: (dir: string, exe?: string) => boolean): Promise<FolderCandidate[]> {
    const out: FolderCandidate[] = [], win = this.o.env.platform === 'win32'
    const row = async (c: FolderCandidate, r: Recomp, alone?: boolean): Promise<FolderCandidate> => {
      const { name, exe, dir, ...recomp } = r, same = (e: Exe) => !!exe && pathKey(e.path, win) === pathKey(exe, win), rest = alone ? [] : c.exes.filter((e) => !same(e) && isInside(e.path, dir, win))
      const first = exe ? [{ ...(c.exes.find(same) ?? { size: (await fs.stat(exe).catch(() => null))?.size ?? 0 }), path: exe, label: path.relative(dir, exe), likely: true }] : []
      return { dir, title: name, exes: [...first, ...rest.map((e) => ({ ...e, label: path.relative(dir, e.path), likely: !exe && e.likely }))], alreadyAdded: added(dir, exe) || (!alone && c.alreadyAdded), recomp, alone: alone || undefined }
    }
    for (const c of rows) {
      const here = c.exes.filter((e) => path.dirname(e.path) === c.dir), told = await isFile(path.join(c.dir, PROFILE)), many = new Map<string, { r: Recomp; direct: boolean }>()
      if (!told) {
        for (const e of here) { const r = await this.program(e.path); if (r && !many.has(nameKey(r.name))) many.set(nameKey(r.name), { r, direct: true }) }
        // Next to a launcher, its games are one folder further down.
        for (const d of await subdirs(c.dir)) for (const at of SHELF.test(path.basename(d)) ? await subdirs(d) : [d]) { const r = await this.glance(at).catch(() => null); if (r && !many.has(nameKey(r.name))) many.set(nameKey(r.name), { r, direct: false }) }
      }
      const only = many.size === 1 ? [...many.values()][0]! : undefined, others = here.filter((e) => !TOOL.test(nameKey(stemOf(e.path))) && !SETUP.test(path.basename(e.path)))
      if (many.size > 1 || (only && !only.direct && here.length)) {
        for (const { r, direct } of many.values()) out.push(await row(c, r, direct))
        // Something else with a program of its own is still there to pick.
        if (many.size && !only?.direct && others.some((e) => ![...many.values()].some((m) => m.r.exe === e.path))) out.push({ ...c, exes: c.exes.filter((e) => ![...many.values()].some((m) => isInside(e.path, m.direct ? m.r.exe! : m.r.dir, win))) })
        continue
      }
      const r = only?.r ?? (await this.identify(c.dir, c.exes.map((e) => e.path)).catch(() => null))
      out.push(r ? await row(c, r) : c)
    }
    return out
  }

  /** As one of the places that new games come from by themselves. */
  store(more: () => string[]): Store {
    let last: FoundGame[] = []
    return { id: 'recomp', name: 'Recompiled games', platforms: ['win32', 'linux'], detect: async () => { last = await this.scan(more()); return last.length > 0 }, scan: async () => last }
  }
}

/** Folders in which other launchers keep their games. */
const SHELF = /^(apps|games|library|recomps?|recompiledgames|recomp library|ports)$/i
/** The folder that a program belongs to: some put it into "bin". */
const homeOf = (exe: string) => { const d = path.dirname(exe); return /^(bin|x64|win64|build|release|binaries)$/i.test(path.basename(d)) ? path.dirname(d) : d }
type Adder = (r: Recomp | null, x?: Partial<FoundGame>) => void
const json = async (f: string): Promise<any> => { const t = await readText(f); if (!t || t.length > 50_000_000) return null; try { return JSON.parse(t.replace(/^\uFEFF/, '')) } catch { return null } }
async function appList(at: string): Promise<any[] | null> {
  const j = (await json(path.join(at, 'apps.json'))) ?? (await json(path.join(at, 'games.json')))
  if (!j || Array.isArray(j)) return null
  const all = Array.isArray(j.apps) ? j.apps : ['standard', 'experimental', 'custom'].flatMap((k) => (Array.isArray(j[k]) ? j[k] : []))
  return all.length ? all : null
}
async function firstProgram(dir: string, win: boolean): Promise<string | undefined> {
  const all = (await list(dir)).filter((e) => e.isFile() && /\.(exe|appimage|x86_64)$/i.test(e.name) && !SETUP.test(e.name)).map((e) => path.join(dir, e.name))
  return win ? all.find((e) => /\.exe$/i.test(e)) : all.find((e) => !/\.exe$/i.test(e)) ?? all[0]
}
