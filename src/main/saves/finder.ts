import fs from 'node:fs/promises'
import path from 'node:path'
import type { Env } from '../env'
import { isInside, list, readText } from '../fsx'
import { spacesFor, type SaveSubject } from './locate'

/** A place that looks like the game's saves. A name with a * stands for all files like it. */
export interface Guess { path: string; score: number; files: number }
export interface FindOptions {
  g: SaveSubject
  env: Env
  /** When the game was started. What was written since then may be its save. */
  since: number
  /** What the game's folders could be called: its programs, and what the engine says. */
  names: string[]
  /** Other games on this PC. Their folders are theirs. */
  others: string[]
  /** What the person said isn't a save. */
  not?: string[]
  /** The launcher's own folders. */
  away?: string[]
  /** Places from earlier times that weren't certain enough yet. */
  hints?: Record<string, number>
  /** Linux: other games are in the same prefix, such as all of a store that has its own app. */
  shared?: boolean
  /** The longest that looking may take. */
  within?: number
}

/** From here on a place is taken without asking. */
export const SURE = 8
/** Worth remembering: when it is written to again the next time, it is one. */
export const MAYBE = 5
const MAX_BYTES = 512 * 1024 ** 2, MAX_FILES = 4000

const plain = (s: string) => s.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
/** Folders that never hold saves, wherever they are. */
const NOISE = /^(.*cache.*|te?mp|logs?|crash.*|.*crash(es|dumps?|reports?|pad)|telemetry|analytics|blob_storage|indexeddb|service worker|session storage|local storage|databases|ebwebview|cef|webkit|node_modules|\.git|\.svn|__pycache__|shaders?|pipeline.*|d3ds?cache|dumps?|screenshots?|captures?|recordings?|videos?|movies?|music|downloads?|redist.*|_commonredist|backups? ?\(launcher\)|unity|archivedevents|trash|inetcache|history|cookies)$/i
/** Other programs, right below the folders that everything shares. */
const PROGRAMS = /^(microsoft.*|google|chromium.*|mozilla|firefox|brave.*|opera.*|vivaldi|discord.*|vesktop|slack|spotify|zoom|teams|telegram.*|whatsapp|signal|skype|adobe|autodesk|nvidia.*|amd|ati|intel.*|realtek|logi.*|corsair|razer|steelseries.*|asus|msi|gigabyte|elgato|obs-studio|vlc|code.*|jetbrains|docker|git.*|npm.*|pip|yarn|pnpm.*|nuget|cargo|go|programs?|package ?(cache|s)|packages|installer|connecteddevicesplatform|comms|onedrive|dropbox|nextcloud|syncthing|mega.*|proton.*|1password|bitwarden|steam|epicgameslauncher|unrealengine(launcher)?|gog\.com|galaxy.*|ubisoft.*|origin|ea.*desktop|electronic arts|battle\.net|blizzard.*|riot.*|rockstar.*launcher|itch|heroic|lutris|playnite|reborn game launcher|reborn-game-launcher|savepoint|easyanticheat.*|battleye|kde.*|plasma.*|k[a-z]+rc|gnome.*|gtk.*|dconf|pulse|pipewire|wireplumber|systemd|autostart|baloo|klipper|fontconfig|mime|applications|icons|themes|fonts|flatpak|containers|umu|vulkan|openxr|mesa.*|qt.*|ibus|fcitx.*|recently-used.*|user-places.*|usoshared|softwaredistribution|regid.*|ssh|windows.*|virtualbox.*|vmware.*|7-zip|winrar|java|oracle|python.*|claude.*|anthropic.*)$/i
/** Folders in the home folder that belong to the person, not to games. */
const PERSONAL = /^(desktop|downloads?|pictures|videos|music|templates|public|contacts|links|favorites|searches|3d objects|onedrive.*|dropbox|nextcloud|appdata|application data|local settings|documents|my documents|snap|\.cache|\.local|\.config|\.mozilla|\.steam.*|\.var|\.ssh|\.gnupg|\.pki|\.cargo|\.rustup|\.npm|\.nvm|\.docker|\.vscode.*|\.wine|\.nv|\.android|\.gradle|\.m2|\.dotnet|\.java|\.oh-my-zsh|\.cups|\.icons|\.themes|\.fonts|\.bash.*|\.zsh.*|\.x.*|\.ollama|\.claude)$/i
const SAVES = /(^|[^a-z])(auto|quick|manual)?[ _-]?sav(e|es|ed|egames?|edgames?|edata|efiles?|eslots?)?([^a-z]|$)|savegam|savedata|saveslot|savefile|sav\d|save\d|profile|slot|career|progress|userdata|playerdata|gamedata|campaign|persistent|storyline|checkpoint/i
const PLAYER = /(^|[^a-z])(player|user|world|game|state|data|char(acter)?)s?[ _-]?\d*([^a-z]|$)/i
/** Endings that say "save", and those that could be one. */
const STRONG = /\.(sav|save|savegame|sgm|svg?s|sl2|ess|fos|gam|dsg|sg\d|s\d\d|rpgsave|rmmzsave|rvdata2|rxdata|lsd|es3|plr|wld|gsave|profile|slot\d*|autosave|quicksave|usersave|savx|sgd|save\d+|sav\d+)$/i
const WEAK = /(\.(dat|bin|json|xml|db|sqlite3?|txt|data|bytes|gd|lua|cfg2|yaml|yml|toml|ini2|zip|gz|lz4|bak\d?))$|^[^.]+$/i
/** Settings, logs and the like. */
const OTHER = /\.(log|dmp|mdmp|etl|tmp|temp|lock|pid|ini|cfg|conf|config|vdf|acf|dll|exe|so|pak|pck|ucas|utoc|png|jpe?g|webp|bmp|mp4|webm|ogg|wav|ttf|otf|url|lnk|desktop|html?|css|js|md|pdf|cache|upipelinecache|foz|vkcache|dxvk-cache|ico|ldb|blk|shader.*)$/i
const SETTINGS = /^(settings?|options?|preferences|prefs|graphics?|video|audio|display|controls?|input|keybind.*|bindings|gameusersettings|engine|config(uration)?|launcher.*|version|window.*|analytics.*|eula|imgui|desktop|thumbs|steam_autocloud|steam_appid|desktop\.ini|manifest)(\.[a-z0-9]+)?$/i
/** Shared folders that hold the folders of many games. */
const SHELVES = /^(my games|saved games|games|documents|my documents|savedgames|savegames)$/i

interface Hit { file: string; root: string; token: string; score: number }

/** What the game's engine says about its names, and where Unity keeps small saves. */
export async function engineNames(installDir: string, exes: string[]): Promise<{ names: string[]; keys: string[] }> {
  const names = new Set<string>([path.basename(installDir)]), keys: string[] = []
  for (const e of exes) {
    const base = path.basename(e).replace(/\.(exe|x86_64|x86|sh|appimage|bat)$/i, ''), dir = path.dirname(e)
    names.add(base.replace(/[-_ ]?(win(32|64|dows)?|linux|x64|x86|64|32)?[-_ ]?(shipping|release|launcher|client|dx1[12]|vulkan)$/i, ''))
    // Unity writes the maker and the name next to the program.
    const [maker, product] = ((await readText(path.join(dir, `${base}_Data`, 'app.info'))) ?? '').split(/\r?\n/).map((l) => l.trim())
    if (maker && product) { names.add(product); keys.push(`HKEY_CURRENT_USER\\Software\\${maker}\\${product}`) }
    // Unreal keeps the project's name in its folders: Project/Binaries/Win64.
    if (/^(win64|win32|wingdk|linux)$/i.test(path.basename(dir)) && /^binaries$/i.test(path.basename(path.dirname(dir)))) names.add(path.basename(path.dirname(path.dirname(dir))))
  }
  return { names: [...names].filter((n) => plain(n).length >= 3 && !/^(game|launcher|start|setup|main|play|app|bin|engine|client|dosbox|scummvm|nw|renpy)$/i.test(n)), keys }
}

/** Looks through everything that games write to, for what was written since the game started. Best guesses first. */
export async function findSaves(o: FindOptions): Promise<Guess[]> {
  const { g, env } = o, win = env.platform === 'win32', end = Date.now() + (o.within ?? 25_000), own = new Set([g.title, ...o.names].map(plain).filter((n) => n.length >= 3)), theirs = new Set(o.others.map(plain).filter((n) => n.length >= 5 && !own.has(n)))
  const mine = (seg: string) => { const s = plain(seg); if (s.length < 3) return false; if (own.has(s)) return true; for (const n of own) if (n.length >= 5 && s.length >= 5 && (s.includes(n) || (n.includes(s) && s.length * 2 >= n.length))) return true; return false }
  const roots = await places(g, env, !!o.shared), hits: Hit[] = [], born = new Map<string, boolean>(), since = o.since - 2000
  const isNew = async (dir: string) => { let b = born.get(dir); if (b === undefined) { const s = await fs.stat(dir).catch(() => null); born.set(dir, (b = !!s && s.birthtimeMs >= since && s.birthtimeMs <= Date.now() + 5000)) } return b }

  for (const root of roots) {
    const skip = roots.filter((r) => r !== root && isInside(r.dir, root.dir, win)).map((r) => r.dir), key = (p: string) => (win ? p.toLowerCase() : p)
    const walk = async (dir: string, segs: string[]): Promise<void> => {
      if (Date.now() > end || segs.length > 9) return
      // Its own folders first, in case there isn't enough time for everything.
      for (const e of (await list(dir)).sort((a, b) => Number(mine(b.name)) - Number(mine(a.name)))) {
        const p = path.join(dir, e.name)
        if (e.isSymbolicLink()) continue
        if (e.isDirectory()) {
          // Games made with a browser inside keep everything where a browser does.
          if (/^(local storage|indexeddb)$/i.test(e.name) && root.only !== 'game' && segs.some(mine)) { if (await touched(p, since)) hits.push({ file: path.join(p, 'x'), root: root.dir, token: 'browser', score: SURE }); continue }
          if ([...skip, ...(o.away ?? [])].some((s) => key(s) === key(p)) || NOISE.test(e.name) || theirs.has(plain(e.name))) continue
          if (!segs.length && root.only !== 'game' && !mine(e.name) && (root.home ? PERSONAL : PROGRAMS).test(e.name)) continue
          await walk(p, [...segs, e.name])
          continue
        }
        if (!e.isFile() || OTHER.test(e.name) || SETTINGS.test(e.name)) continue
        const st = await fs.lstat(p).catch(() => null)
        if (!st || st.mtimeMs < since || !st.size) continue
        const save = SAVES.test(e.name) || segs.some((s) => SAVES.test(s)), strong = STRONG.test(e.name)
        // In the game's own folder a lot is written that isn't a save.
        if (root.only === 'game' && !save && !strong) continue
        if (!strong && !save && !WEAK.test(e.name)) continue
        let score = root.score + (save ? 3 : 0) + (strong ? 3 : PLAYER.test(e.name) ? 1 : 0)
        if (root.only !== 'game' && segs.some(mine)) score += 5
        else if (!root.only && segs.length && (await isNew(path.join(root.dir, segs[0]!)))) score += 3
        if (score >= MAYBE) hits.push({ file: p, root: root.dir, token: root.only ?? '', score })
      }
    }
    await walk(root.dir, [])
  }

  const groups = new Map<string, Guess>()
  for (const h of hits) {
    const at = folderOf(h, mine), had = groups.get(at)
    if (had) { had.score = Math.max(had.score, h.score); had.files++ } else groups.set(at, { path: at, score: h.score, files: 1 })
  }
  const not = (o.not ?? []).map((p) => (win ? p.toLowerCase() : p)), out: Guess[] = []
  for (const x of groups.values()) {
    if (not.some((n) => n === (win ? x.path.toLowerCase() : x.path))) continue
    if (x.files > 1) x.score++
    // It was written to before as well, each time the game ran.
    if (o.hints?.[x.path]) x.score = Math.max(x.score, o.hints[x.path]!) + 3
    if (!x.path.includes('*') && !(await fits(x.path))) continue
    out.push(x)
  }
  out.sort((a, b) => b.score - a.score || a.path.length - b.path.length)
  // A folder inside another one that is taken anyway adds nothing.
  return out.filter((x) => !out.some((y) => y !== x && y.path !== x.path && y.score >= MAYBE && isInside(x.path, y.path, win)))
}

interface Root { dir: string; /** How much being there says by itself. */ score: number; /** "game": its own folder. "prefix": nobody else writes there. */ only?: 'game' | 'prefix'; home?: boolean }
async function places(g: SaveSubject, env: Env, shared: boolean): Promise<Root[]> {
  const out: Root[] = [], add = (dir: string | undefined, score: number, more: Partial<Root> = {}) => { if (dir && !out.some((r) => r.dir === dir)) out.push({ dir, score, ...more }) }
  if (g.installDir) add(g.installDir, 4, { only: 'game' })
  for (const s of await spacesFor(g, env)) {
    const d = s.dirs, inPrefix = env.platform === 'linux' && s.os === 'windows' && !shared
    if (s.os === 'windows') {
      const o: Partial<Root> = inPrefix ? { only: 'prefix' } : {}, base = inPrefix ? 5 : 0
      for (const t of ['winDocuments', 'winAppData', 'winLocalAppData', 'winLocalLow', 'winProgramData', 'winPublic']) add(d[t], base, o)
      add(d.winHome && path.join(d.winHome, 'Saved Games'), base + (inPrefix ? 0 : 1), o)
      add(d.winHome, base, { home: true, ...o })
    } else {
      for (const t of ['linuxConfig', 'linuxData']) add(d[t], 0)
      if (d.linuxHome) { add(path.join(d.linuxHome, '.local', 'state'), 0); add(path.join(d.linuxHome, 'Documents'), 0); add(d.linuxHome, 0, { home: true }) }
    }
  }
  return out
}

/** The folder that holds all of the game's saves, from one of them. */
function folderOf(h: Hit, mine: (seg: string) => boolean): string {
  if (h.token === 'browser') return path.dirname(h.file)
  const segs = path.relative(h.root, path.dirname(h.file)).split(path.sep).filter(Boolean), upTo = (i: number) => path.join(h.root, ...segs.slice(0, i + 1))
  let save = segs.findIndex((s) => SAVES.test(s) && !SHELVES.test(s))
  // Unreal has logs and settings next to its saves: Saved/SaveGames.
  if (save >= 0 && /^saved$/i.test(segs[save]!) && segs[save + 1] && SAVES.test(segs[save + 1]!)) save++
  if (save < 0) save = segs.findIndex((s, i) => i > 0 && /^(savegames|savedgames|saves)$/i.test(s))
  if (save >= 0) return upTo(save)
  if (h.token !== 'game') { const name = segs.findLastIndex(mine); if (name >= 0) return upTo(name) }
  if (segs.length && h.token !== 'game' && !SHELVES.test(segs.at(-1)!)) return upTo(segs.length - 1)
  // Right in a folder with much else: then all files that are called like it.
  const name = path.basename(h.file), e = path.extname(name), stem = e ? name.slice(0, -e.length) : name
  return path.join(path.dirname(h.file), /\d/.test(stem) ? `${stem.replace(/\d+/g, '*')}${e}` : /^\.\d{1,3}$/.test(e) ? `${stem}.*` : name)
}

async function touched(dir: string, since: number, depth = 0): Promise<boolean> {
  for (const e of await list(dir)) { const p = path.join(dir, e.name); if (e.isDirectory() ? depth < 3 && (await touched(p, since, depth + 1)) : ((await fs.stat(p).catch(() => null))?.mtimeMs ?? 0) >= since) return true }
  return false
}

/** Saves are small. A folder with a whole game in it isn't one. */
async function fits(p: string): Promise<boolean> {
  let bytes = 0, files = 0
  const add = async (x: string, depth: number): Promise<boolean> => {
    const st = await fs.lstat(x).catch(() => null)
    if (!st || st.isSymbolicLink()) return true
    if (st.isDirectory()) { if (depth > 12) return true; for (const e of await list(x)) if (!(await add(path.join(x, e.name), depth + 1))) return false; return true }
    bytes += st.size
    return ++files <= MAX_FILES && bytes <= MAX_BYTES
  }
  return add(p, 0)
}
