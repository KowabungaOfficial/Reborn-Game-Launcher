import path from 'node:path'
import { normTitle } from '../../shared/util'
import { titleFromFolder } from '../exes'
import { compareVersions } from '../releases'

/** A file in one of the store's folders. The path starts there and has forward slashes. */
export interface Entry { path: string; size: number; at: number }

/** What gets one game, patch or add-on onto the PC. */
export interface Pack {
  /** The file that is opened. For a game that needs no setup: its folder. */
  file: string
  kind: 'setup' | 'archive' | 'folder'
  /** Everything that has to come along: further parts, data files, more discs. */
  parts: { path: string; size: number }[]
  size: number
  at: number
  target: 'windows' | 'linux'
  version?: string
  /** More than one disc: their images in order. */
  discs?: string[]
}
export interface AddOn extends Pack { id: string; title: string; patch: boolean }
export interface Offer { id: string; title: string; steam?: string; windows?: Pack; linux?: Pack; addons: AddOn[] }

/** Tells whether a program is a setup or the game itself, by looking into it. */
export type Peek = (file: string) => Promise<'setup' | 'program' | undefined>
/** The name as the world knows it, for example from the list of save locations. */
export type Known = (title: string) => { title: string; steam?: string } | null

const base = (p: string) => p.slice(p.lastIndexOf('/') + 1), up = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')

/** Folders that come with a game but don't hold one. */
const SKIP = /^(\.|\$|@eadir$|#recycle$|system volume information$|_?_?macosx$|__installer$|_?commonredist|_?redist(ributables?)?$|directx\d*$|dotnet|vc_?redist|support$|cracks?$|soundtracks?$|osts?$|music$|manuals?$|docs?$|documents?$|artbooks?$|artworks?$|art$|goodies$|extras?$|bonus|wallpapers?$|videos?$|trailers?$|screenshots?$|covers?$|saves?$|savegames?$|trainers?$|cheats?$|tools?$|drivers?$|lost\+found$)/i
/** Files that a store hands out next to a game: music, manuals, pictures. */
const GOODIES = /(^|[^a-z])(soundtracks?|osts?|artbooks?|art ?book|manuals?|wallpapers?|avatars?|flac|mp3|wav|ringtones?|papercrafts?|reference ?cards?|walkthroughs?|strategy ?guide|making ?of|concept ?arts?|posters?|stickers?|savegames?|trainers?)([^a-z]|$)/i
const NOT_A_GAME = /^(vc_?redist|vcredist|dxsetup|dxwebsetup|directx|dotnetfx|ndp\d|windowsdesktop-runtime|oalinst|physx|xnafx|ue\d?prereq|gfwlive|unins\d*|uninstall|crash|quicktime|acroread|adberdr|webview2|steamsetup|epicinstaller|gog_galaxy|geforce|nvidia|amd-|autorun\.inf)/i
const PATCH = /(^|[^a-z])(patch(es)?|updates?|hotfix(es)?|upgrade)([^a-z]|$)/i
const EXTRA = /(^|[^a-z])(dlcs?|add-?ons?|expansions?|expansion ?pack|season ?pass|language ?packs?|bonus ?content|hd ?textures?|high ?res(olution)? ?textures?)([^a-z]|$)/i
const ADDON_DIR = /^(updates?|patch(es)?|dlcs?|add-?ons?|expansions?|hotfix(es)?|language ?packs?)$/i
/** Names that say nothing about the game: its folder does. */
const PLAIN = /^(setup|install|installer|autorun|launch|start|game|disc|disk|disc ?image|image|cd|dvd|iso|data|files?|setup ?files?|full ?setup|windows|win|pc|linux|x64|x86)?[\s_-]*(\d{1,2}|[a-e])?$/i
const DISC = /[\s._-]*[[(]?\b(?:dis[ck]|cd|dvd|disk)[\s._-]*0*(\d{1,2}|[a-e])\b(?:[\s._-]*(?:of|von|de)[\s._-]*\d+)?[\])]?/i
const IMAGE = /\.(iso|img|udf|mdf|nrg|bin)$/i
const BOXED = /\.(zip|7z|rar|tar|tgz|tbz2|txz|tar\.(gz|xz|bz2|zst)|cab)$/i
const LINUX_ONLY = /\.(sh|run|appimage|deb|rpm|flatpakref)$/i
const INERT = /\.(txt|nfo|md5|sha\d*|sfv|jpe?g|png|gif|webp|bmp|ico|pdf|url|lnk|html?|torrent|md|rtf|docx?|ini|inf|db|log|xml|json|srm|sav|mp3|flac|ogg|wav|mp4|mkv|avi|epub|m3u|cue|ccd|sub|mds)$/i

const VERSION = /(?:^|[\s_\-(\[]|v)(\d+(?:[._]\d+)+[a-z]?)(?=$|[\s_\-)\].])/i
export const versionOf = (name: string) => VERSION.exec(name.replace(/\.(part\d+\.rar|tar\.\w+|\w{2,4})$/i, ''))?.[1]?.replace(/_/g, '.')

/** "ExampleGame_v1.2_[GOG].iso" becomes "Example Game". */
export function titleOf(file: string): string {
  let t = base(file).replace(/(\.part0*1)?\.(exe|msi|sh|run|appimage|deb|rpm|zip|7z|rar|iso|img|udf|mdf|nrg|bin|tar|tgz|tbz2|txz|gz|xz|bz2|zst|cab|\d{3})$/i, '').replace(/\.(tar|7z|zip|rar)$/i, '')
  t = t.replace(/^((setup|install(er)?|gog|patch|update|hotfix|upgrade)[_\-. ]+)+(?=.)/i, '').replace(DISC, ' ').replace(/[[(][^\])]*[\])]/g, ' ')
  // The version and all that comes after it: "_1.4.2_(51234)", " v2.0", "_1_4_2", "-build 77".
  t = t.replace(/(^|[\s_-]+|\.(?=v?\d+\.\d))v?\d+(\.\d+)+[a-z]?(?=$|[\s_\-.]).*$/i, '').replace(/[\s_-]+v?\d+(_\d+)+([\s_-].*)?$/i, '').replace(/[\s_\-.]+(v\d+|build[\s_-]*\d+)\b.*$/i, '')
  if (!/[\s_]/.test(t) && (t.match(/-/g)?.length ?? 0) > 1) t = t.replace(/-/g, ' ')
  t = t.replace(/[_.]+/g, ' ')
  for (let was = ''; was !== t; ) { was = t; t = t.replace(/[\s-]+(windows|win(32|64)?|linux|pc|x64|x86(_64)?|amd64|(32|64)[\s-]?bits?|gog|steam|drm[\s-]?free|setup|install(er)?|portable|repack|multi\d*|patch|update|hotfix|upgrade)\s*$/i, '') }
  // "Example English Setup": the language is about the installer, not the game.
  if (/setup|install/i.test(base(file))) t = t.replace(/[\s-]+(english|german|french|spanish|italian|polish|russian|portuguese|brazilian|japanese|korean|chinese|dutch|czech|hungarian|turkish|international|multilingual)$/i, '')
  t = t.replace(/^[\s-]+|[\s-]+$/g, '').replace(/\s+/g, ' ').replace(/(?<=^|\s)(\p{L} ){2,}\p{L}(?=\s|$)/gu, (x) => `${x.split(' ').join('.')}.`)
  if (t && !/\s/.test(t)) t = titleFromFolder(t)
  return t === t.toLowerCase() ? t.replace(/(^|\s)(\p{L})/gu, (_, x, y) => x + y.toUpperCase()) : t
}

interface Found { title: string; pack: Pack; dir: string; /** Inside of a folder for patches or add-ons. */ extra: boolean; patch: boolean }

/** Splits a folder's files into things that belong together: volumes of one archive, a setup and its data, discs. */
function bundles(files: Entry[]): { main: Entry; parts: Entry[]; discs?: Entry[] }[] {
  const left = new Set(files), out: { main: Entry; parts: Entry[]; discs?: Entry[] }[] = [], name = (e: Entry) => base(e.path)
  const take = (main: Entry, more: (n: string) => boolean) => { left.delete(main); const parts = [...left].filter((e) => more(name(e))); for (const p of parts) left.delete(p); out.push({ main, parts: [main, ...parts] }) }
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  for (const e of files) {
    if (!left.has(e)) continue
    const n = name(e)
    let m: RegExpExecArray | null
    if ((m = /^(.*)\.part0*1\.(rar|exe)$/i.exec(n))) take(e, (x) => new RegExp(`^${esc(m![1]!)}\\.part\\d+\\.rar$`, 'i').test(x))
    else if ((m = /^(.*)\.(7z|zip|rar|iso)\.0*1$/i.exec(n)) || (m = /^(.*)\.()0*1$/i.exec(n) && /\.\d{3}$/.test(n) ? /^(.*)\.()\d{3}$/.exec(n) : null)) take(e, (x) => new RegExp(`^${esc(m![1]!)}(\\.${m![2] || '\\w+'})?\\.\\d{3}$`, 'i').test(x))
    else if ((m = /^(.*)\.(rar|zip)$/i.exec(n)) && !/\.part\d+\.rar$/i.test(n)) take(e, (x) => new RegExp(`^${esc(m![1]!)}\\.[rz]\\d\\d$`, 'i').test(x))
    else if ((m = /^(.*)\.(exe|sh)$/i.exec(n))) take(e, (x) => new RegExp(`^${esc(m![1]!)}(-\\d+[a-z]?)?\\.bin$`, 'i').test(x))
    else if (/\.msi$/i.test(n)) take(e, (x) => /\.cab$/i.test(x))
  }
  // What is left of split archives has lost its first part.
  const rest = [...left].filter((e) => !/\.part\d+\.rar$|\.[rz]\d\d$|\.\d{3}$/i.test(name(e)))
  const discs = new Map<string, { n: number; e: Entry }[]>()
  for (const e of rest) {
    const n = name(e)
    if (IMAGE.test(n)) {
      // A raw image is only one with its table of contents next to it. Other .bin files are data.
      if (/\.bin$/i.test(n) && !files.some((x) => /\.cue$/i.test(name(x)) && (name(x).slice(0, -4).toLowerCase() === n.slice(0, -4).toLowerCase() || files.filter((y) => IMAGE.test(name(y))).length === 1))) continue
      const d = DISC.exec(n), key = d ? n.replace(DISC, ' ').replace(IMAGE, '').trim().toLowerCase() : ''
      if (d) { discs.set(key, [...(discs.get(key) ?? []), { n: /\d/.test(d[1]!) ? Number(d[1]) : d[1]!.toLowerCase().charCodeAt(0) - 96, e }]); continue }
    }
    out.push({ main: e, parts: [e] })
  }
  for (const all of discs.values()) { all.sort((a, b) => a.n - b.n); out.push({ main: all[0]!.e, parts: all.map((x) => x.e), discs: all.length > 1 ? all.map((x) => x.e) : undefined }) }
  return out
}

/** Finds the games in a folder of installers, archives and disc images. */
export async function findOffers(entries: Entry[], o: { name: string; known: Known; peek?: Peek; linux: boolean }): Promise<Offer[]> {
  const files = new Map<string, Entry[]>(), dirs = new Map<string, Set<string>>([['', new Set()]])
  for (const e of entries) {
    const d = up(e.path)
    files.set(d, [...(files.get(d) ?? []), e])
    for (let at = d; at; at = up(at)) { const p = up(at); if (!dirs.has(p)) dirs.set(p, new Set()); if (!dirs.has(at)) dirs.set(at, new Set()); dirs.get(p)!.add(at) }
  }
  const below = (d: string) => entries.filter((e) => e.path.startsWith(d ? `${d}/` : ''))
  const found: Found[] = [], pack = (file: string, kind: Pack['kind'], parts: Entry[], target: Pack['target'], discs?: Entry[]): Pack => ({ file, kind, parts: parts.map(({ path: p, size }) => ({ path: p, size })), size: parts.reduce((n, p) => n + p.size, 0), at: Math.max(0, ...parts.map((p) => p.at)), target, version: versionOf(base(file)) ?? versionOf(base(up(file))), discs: discs?.map((d) => d.path) })
  /** The nearest folder whose name says something. */
  const nameOf = (d: string): string => { for (let at = d; at; at = up(at)) { const t = titleFromFolder(base(at).replace(DISC, ' ')).trim(); if (t && !PLAIN.test(t) && !ADDON_DIR.test(t)) return titleOf(t) || t } return titleFromFolder(o.name) }

  const visit = async (d: string, depth: number, extra: boolean): Promise<void> => {
    if (depth && SKIP.test(base(d))) return
    const inExtra = extra || (!!depth && ADDON_DIR.test(base(d)))
    const here = (files.get(d) ?? []).filter((e) => e.size > 0 && !NOT_A_GAME.test(base(e.path)) && !base(e.path).startsWith('.')), subs = [...(dirs.get(d) ?? [])]
    const useful = here.filter((e) => !INERT.test(e.path))
    const add = (title: string, p: Pack) => { const n = base(p.file); found.push({ title, pack: p, dir: d, extra: inExtra || EXTRA.test(n.replace(/_/g, ' ')), patch: PATCH.test(n.replace(/_/g, ' ')) || (inExtra && /update|patch|hotfix/i.test(d)) }) }

    // "setup.exe" with its data: the folder is the installer.
    const plain = useful.filter((e) => /^(setup|install|installer|autorun|start|launch)([_-]?(x64|x86|win(32|64)?|pc|\d+bit))?\.(exe|msi|sh)$/i.test(base(e.path)))
    const best = plain.sort((a, b) => Number(/^setup/i.test(base(b.path))) - Number(/^setup/i.test(base(a.path))) || Number(/\.exe$/i.test(b.path)) - Number(/\.exe$/i.test(a.path)))[0]
    if (best && (depth || !useful.some((e) => e !== best && !plain.includes(e) && /\.(exe|msi|iso|zip|7z|rar)$/i.test(e.path)))) {
      // Patches and add-ons in folders of their own are looked at one by one.
      const apart = subs.filter((s) => ADDON_DIR.test(base(s)) && below(s).some((e) => /\.(exe|msi|zip|7z|rar|iso)$/i.test(e.path))), all = below(d).filter((e) => !apart.some((s) => e.path.startsWith(`${s}/`)))
      if (!/^(start|launch)/i.test(base(best.path)) || all.every((e) => !/\.dll$/i.test(e.path))) {
        add(nameOf(d), pack(best.path, 'setup', all, /\.sh$/i.test(best.path) ? 'linux' : 'windows'))
        for (const s of apart) await visit(s, depth + 1, inExtra)
        return
      }
    }
    // "Disc 1", "Disc 2": one game on several discs that were copied into folders.
    const cds = subs.filter((s) => DISC.test(base(s)) && below(s).some((e) => up(e.path) === s && /^(setup|install|autorun)\.(exe|msi)$/i.test(base(e.path))))
    if (cds.length && subs.filter((s) => DISC.test(base(s))).length > 1) {
      const all = subs.filter((s) => DISC.test(base(s))).flatMap(below), one = below(cds.sort()[0]!).find((e) => /\/(setup|install|autorun)\.(exe|msi)$/i.test(e.path) && up(e.path) === cds[0])!
      add(nameOf(d), pack(one.path, 'setup', all, 'windows'))
      for (const s of subs) if (!DISC.test(base(s))) await visit(s, depth + 1, inExtra)
      return
    }

    const all = bundles(here), progs = all.filter((b) => /\.exe$/i.test(b.main.path) && !/setup|install|patch|update|hotfix/i.test(base(b.main.path)) && b.parts.length === 1)
    // Programs together with their libraries or data: the game itself, ready to play.
    if (depth && progs.length && (here.some((e) => /\.(dll|pak|assets|pck|dat|wad|big|ba2|bsa|vpk|unity3d|pdb|config)$/i.test(e.path)) || subs.some((s) => /_data$|^(engine|data|bin|binaries|content|resources|assets|win64|x64|system)$/i.test(base(s)))) && !here.some((e) => /\.(iso|zip|7z|rar)$/i.test(e.path) && e.size > 50e6))
      return add(nameOf(d), pack(d, 'folder', below(d), 'windows'))
    if (depth && here.some((e) => /\.x86(_64)?$/i.test(e.path)) && subs.length) return add(nameOf(d), pack(d, 'folder', below(d), 'linux'))

    const singles: { b: (typeof all)[number]; kind: Pack['kind']; target: Pack['target'] }[] = []
    for (const b of all) {
      const n = base(b.main.path)
      if (GOODIES.test(n.replace(/_/g, ' ')) && !o.known(titleOf(n))) continue
      if (/\.(exe|msi)$/i.test(n)) {
        // A lone program: only a look into it tells a setup from a small game.
        const sure = /setup|install|patch|update|hotfix/i.test(n) || /\.msi$/i.test(n) || b.parts.length > 1
        if (/\.part0*1\.exe$/i.test(n)) singles.push({ b, kind: 'archive', target: 'windows' })
        else singles.push({ b, kind: sure || (await o.peek?.(b.main.path).catch(() => undefined)) !== 'program' ? 'setup' : 'folder', target: 'windows' })
      } else if (LINUX_ONLY.test(n)) { if (!/flatpakref$/i.test(n)) singles.push({ b, kind: /\.(deb|rpm)$/i.test(n) ? 'archive' : /\.appimage$/i.test(n) ? 'folder' : 'setup', target: 'linux' }) } else if (BOXED.test(n) || IMAGE.test(n) || /\.0*1$/.test(n)) {
        if (/\.cab$/i.test(n)) continue
        const linux = /(^|[^a-z])linux([^a-z]|$)/i.test(n)
        if (/(^|[^a-z])(mac(os)?|osx|android)([^a-z]|$)/i.test(n)) continue
        singles.push({ b, kind: 'archive', target: linux || /\.tar\.|\.tgz$|\.tar$/i.test(n) && !/win/i.test(n) ? 'linux' : 'windows' })
      }
    }
    // One installer in a folder of its own: data files that nobody else needs belong to it.
    const own = depth && singles.length === 1 && singles[0]!.kind === 'setup' ? useful.filter((e) => !singles[0]!.b.parts.includes(e) && !/\.(exe|msi|sh|iso|zip|7z|rar)$/i.test(e.path)) : []
    for (const { b, kind, target } of singles) {
      const t = titleOf(b.main.path), plainName = !t || PLAIN.test(t), folder = depth ? nameOf(d) : t
      // The one that is known by its name is right. Otherwise the file's own name, unless it says nothing.
      const title = plainName ? folder : singles.length === 1 && depth && !o.known(t) && o.known(folder) ? folder : t
      add(title, pack(b.main.path, kind, [...b.parts, ...own], target, b.discs))
    }
    for (const s of subs) await visit(s, depth + 1, inExtra)
  }
  await visit('', 0, false)
  return group(found.filter((f) => f.pack.target === 'windows' || o.linux), o)
}

const numbered = /^[\s:.\-–]*(\d+|[ivx]+)\b/i
/** Puts versions, patches and add-ons together with their game. */
function group(found: Found[], o: { known: Known }): Offer[] {
  const offers = new Map<string, Offer & { dirs: Set<string> }>(), later: Found[] = [], label = (f: Found) => { const k = o.known(f.title); return k && normTitle(k.title) === normTitle(f.title) ? k : { title: f.title, steam: k?.steam } }
  const newer = (a: Pack | undefined, b: Pack) => {
    if (!a) return b
    if (/64/.test(base(a.file)) !== /64/.test(base(b.file)) && a.version === b.version) return /64/.test(base(b.file)) ? b : a
    const v = a.version && b.version ? compareVersions(b.version, a.version) : Number(!!b.version) - Number(!!a.version)
    return v > 0 || (v === 0 && b.at > a.at) ? b : a
  }
  const put = (f: Found) => {
    const k = label(f), id = normTitle(k.title), old = offers.get(id) ?? { id, title: k.title, steam: k.steam, addons: [], dirs: new Set<string>() }
    old[f.pack.target] = newer(old[f.pack.target], f.pack)
    old.dirs.add(f.dir)
    offers.set(id, old)
  }
  for (const f of found) if (f.patch || f.extra) later.push(f); else put(f)
  // "Example Game" and "Example Game Night Edition" in one folder: the longer one is an add-on, unless it is known as a game of its own.
  for (const x of [...offers.values()]) {
    const parent = [...offers.values()].filter((y) => y !== x && x.id.startsWith(y.id) && y.id.length > 3 && [...x.dirs].some((d) => y.dirs.has(d)) && !x.steam).sort((a, b) => b.id.length - a.id.length)[0]
    if (!parent || numbered.test(x.title.slice(parent.title.length)) || o.known(x.title)) continue
    // Only installers can go on top of a game. An archive or image stays what it is.
    const p = x.windows ?? x.linux
    if (!p || p.kind !== 'setup' || (parent.windows ?? parent.linux)?.kind !== 'setup') continue
    offers.delete(x.id)
    for (const y of [x.windows, x.linux]) if (y) parent.addons.push({ ...y, id: y.file, title: x.title, patch: false })
  }
  for (const f of later) {
    const id = normTitle(f.title), all = [...offers.values()]
    let near = f.dir
    const byDir = () => { for (;;) { const hit = all.filter((y) => y.dirs.has(near) || [...y.dirs].some((d) => up(d) === near && !!near)); if (hit.length === 1) return hit[0]; if (!near) return undefined; near = up(near) } }
    const parent = offers.get(id) ?? all.filter((y) => y.id.length > 3 && id.startsWith(y.id)).sort((a, b) => b.id.length - a.id.length)[0] ?? byDir()
    // Without its game here it still can be what somebody is looking for.
    if (!parent) { if (!f.patch) put(f); continue }
    parent.addons.push({ ...f.pack, id: f.pack.file, title: normTitle(f.title) === parent.id || PLAIN.test(f.title) ? (f.patch ? `Patch${f.pack.version ? ` ${f.pack.version}` : ''}` : base(f.pack.file)) : f.title, patch: f.patch })
  }
  for (const x of offers.values()) x.addons.sort((a, b) => Number(b.patch) - Number(a.patch) || (a.version && b.version ? compareVersions(a.version, b.version) : 0) || a.file.localeCompare(b.file))
  return [...offers.values()].map(({ dirs: _d, ...x }) => x).sort((a, b) => a.title.localeCompare(b.title))
}

/** One line that changes when somebody puts a newer version into the folder. */
export const markOf = (p: Pack) => p.version ?? `${path.posix.basename(p.file)}/${p.size}`
