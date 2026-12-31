import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ProtonBuild, ProtonFamily, ProtonRelease } from '../shared/types'
import { run, type Env } from './env'
import { isDir, isFile, list, readText, renameRetry, writeAtomic, readJson } from './fsx'
import type { Fetch } from './saves/manifest'
import { dig, parseVdf, str } from './vdf'

interface Source extends ProtonFamily {
  api: string
  asset: RegExp
  sum: (asset: string) => string[]
  /** Does an installed build belong to this family? */
  owns: RegExp
}

const gh = (repo: string) => `https://api.github.com/repos/${repo}/releases?per_page=40`

export const FAMILIES: Source[] = [
  {
    id: 'ge', name: 'GE-Proton', by: 'GloriousEggroll', about: 'The usual pick for games outside Steam. Extra video codecs and game fixes.',
    api: gh('GloriousEggroll/proton-ge-custom'), asset: /^GE-Proton(?!.*(aarch64|arm64)).*\.tar\.(gz|xz|zst)$/,
    sum: (a) => [a.replace(/\.tar\.\w+$/, '.sha512sum')], owns: /^ge-proton/i,
  },
  {
    id: 'cachyos', name: 'Proton-CachyOS', by: 'CachyOS', about: 'Newest Valve code plus performance patches. Works on some older graphics cards.',
    api: gh('CachyOS/proton-cachyos'), asset: /^proton-cachyos-.*-x86_64\.tar\.(xz|zst|gz)$/,
    sum: (a) => [a.replace(/\.tar\.\w+$/, '.sha512sum')], owns: /^proton-cachyos/i,
  },
  {
    id: 'em', name: 'Proton-EM', by: 'Etaash Mathamsetty', about: 'HDR, FSR 4 and native Wayland work.',
    api: gh('Etaash-mathamsetty/Proton'), asset: /^proton-EM-.*(?<!aarch64|arm64)\.tar\.(xz|zst|gz)$/,
    sum: (a) => [a.replace(/\.tar\.\w+$/, '.sha256sum'), a.replace(/\.tar\.\w+$/, '.sha512sum')], owns: /^proton-em/i,
  },
  {
    id: 'dw', name: 'DW-Proton', by: 'Dawn Winery', about: 'Fixes for anime-style online games.',
    api: 'https://dawn.wine/api/v1/repos/dawn-winery/dwproton/releases?limit=40', asset: /^dwproton-.*(?<!aarch64|arm64)\.tar\.(xz|zst|gz)$/,
    sum: (a) => [a.replace(/\.tar\.\w+$/, '.sha512sum')], owns: /^dwproton/i,
  },
]

const HOUR = 3600_000
const vkey = (s: string) => (s.match(/\d+/g) ?? []).map(Number)
/** Newest first, comparing the numbers in the names (GE-Proton11-9 is older than GE-Proton11-19). */
export function byVersion(a: string, b: string) {
  const x = vkey(a), y = vkey(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0)
  return 0
}

export type Progress = (name: string, share: number | null) => void

/** Finds, downloads and starts Proton builds. Linux only. */
export class Protons {
  builds: ProtonBuild[] = []
  releases: Partial<Record<string, ProtonRelease[]>> = {}
  private jobs = new Map<string, Promise<ProtonBuild>>()
  private checked: Record<string, number> = {}
  private cacheFile: string
  private own: string

  constructor(private dir: string, private env: Env, private fetch: Fetch, private steam: () => Promise<{ root: string | null; libraries: string[] }>, private progress: Progress, private useUmu: () => boolean = () => true) {
    this.own = path.join(dir, 'proton')
    this.cacheFile = path.join(dir, 'proton-releases.json')
  }

  async init() {
    const c = await readJson(this.cacheFile)
    if (c?.releases) { this.releases = c.releases; this.checked = c.checked ?? {} }
    await this.scan()
  }

  // ------------------------------------------------------------ what is installed

  async scan(): Promise<ProtonBuild[]> {
    const { root, libraries } = await this.steam()
    const h = this.env.home
    const places: { dir: string; from: ProtonBuild['from'] }[] = [
      ...libraries.map((l) => ({ dir: path.join(l, 'steamapps', 'common'), from: 'Steam' as const })),
      ...(root ? [{ dir: path.join(root, 'compatibilitytools.d'), from: 'Steam folder' as const }] : []),
      { dir: path.join(h, '.steam', 'root', 'compatibilitytools.d'), from: 'Steam folder' },
      { dir: path.join(this.env.xdgData, 'Steam', 'compatibilitytools.d'), from: 'Steam folder' },
      { dir: '/usr/share/steam/compatibilitytools.d', from: 'System' },
      { dir: '/usr/local/share/steam/compatibilitytools.d', from: 'System' },
      ...(process.env.STEAM_EXTRA_COMPAT_TOOLS_PATHS ?? '').split(':').filter(Boolean).map((dir) => ({ dir, from: 'System' as const })),
      { dir: this.own, from: 'Launcher' },
    ]
    const out: ProtonBuild[] = []
    const seen = new Set<string>()
    for (const { dir, from } of places) {
      for (const e of await list(dir)) {
        const p = path.join(dir, e.name)
        if (e.name.startsWith('.') || !(await isFile(path.join(p, 'proton')))) continue
        const real = await fs.realpath(p).catch(() => p)
        if (seen.has(real)) continue
        seen.add(real)
        const vdf = await readText(path.join(p, 'compatibilitytool.vdf'))
        const tools = vdf ? dig(parseVdf(vdf), 'compatibilitytools', 'compat_tools') : undefined
        const tool = tools && Object.entries(tools).find(([, v]) => typeof v !== 'string')
        // Keys are lower-cased by the parser; Steam needs the exact name.
        const steamName = tool && vdf ? new RegExp(`"(${tool[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})"`, 'i').exec(vdf)?.[1] : undefined
        const name = (tool && typeof tool[1] !== 'string' && str(tool[1], 'display_name')) || e.name
        out.push({ id: p, name, path: p, from, family: FAMILIES.find((f) => f.owns.test(e.name))?.id, steamName: steamName ?? valveToolName(e.name), removable: (await isFile(path.join(p, '.reborn-game-launcher'))) || (await isFile(path.join(p, '.savepoint'))) })
      }
    }
    const wine = await run('which', ['wine']).then((x) => x.trim(), () => '')
    if (wine) out.push({ id: 'wine', name: 'Wine (installed on this system)', path: wine, from: 'System', removable: false })
    out.sort((a, b) => a.name.replace(/[\d.\-]+.*/, '').localeCompare(b.name.replace(/[\d.\-]+.*/, '')) || byVersion(a.name, b.name))
    this.builds = out
    return out
  }

  // ------------------------------------------------------------ what can be downloaded

  async check(familyId: string, force = false): Promise<ProtonRelease[]> {
    const f = FAMILIES.find((x) => x.id === familyId)
    if (!f) throw new Error('Unknown Proton.')
    const have = this.releases[f.id]
    if (have?.length && !force && Date.now() - (this.checked[f.id] ?? 0) < 6 * HOUR) return have
    const r = await this.fetch(f.api, { headers: { Accept: 'application/json', 'User-Agent': 'Reborn-Game-Launcher' }, signal: AbortSignal.timeout(20_000) })
    if (!r.ok) throw new Error(r.status === 403 || r.status === 429 ? 'GitHub is limiting requests right now. Try again in an hour.' : `The list of ${f.name} versions could not be loaded (${r.status}).`)
    const rows: any = await r.json().catch(() => null)
    if (!Array.isArray(rows)) throw new Error(`The list of ${f.name} versions could not be read. Try again later.`)
    const out: ProtonRelease[] = []
    for (const x of rows) {
      if (x.draft) continue
      const assets: any[] = x.assets ?? []
      const a = assets.find((y) => f.asset.test(y.name))
      if (!a) continue
      const sums = f.sum(a.name)
      const s = assets.find((y) => sums.includes(y.name))
      out.push({ family: f.id, name: a.name.replace(/\.tar\.\w+$/, '').replace(/-x86_64$/, ''), url: a.browser_download_url, sum: s?.browser_download_url, size: a.size, date: Date.parse(x.published_at) || 0, preview: !!x.prerelease || /nightly|test/i.test(x.tag_name) })
    }
    this.releases[f.id] = out
    this.checked[f.id] = Date.now()
    await writeAtomic(this.cacheFile, JSON.stringify({ releases: this.releases, checked: this.checked }))
    return out
  }

  installed(rel: Pick<ProtonRelease, 'name'>): ProtonBuild | undefined {
    const n = rel.name.toLowerCase()
    return this.builds.find((b) => { const d = path.basename(b.path).toLowerCase(); return d === n || d === `${n}-x86_64` })
  }

  private async target(): Promise<string> {
    // Steam's own folder, so Steam can use the same copy.
    const { root } = await this.steam()
    return root ? path.join(root, 'compatibilitytools.d') : this.own
  }

  download(rel: ProtonRelease): Promise<ProtonBuild> {
    let job = this.jobs.get(rel.name)
    if (!job) {
      job = this.fetchBuild(rel).finally(() => { this.jobs.delete(rel.name); this.progress(rel.name, null) })
      this.jobs.set(rel.name, job)
    }
    return job
  }

  private async fetchBuild(rel: ProtonRelease): Promise<ProtonBuild> {
    const have = this.installed(rel)
    if (have) return have
    const dest = await this.target()
    const work = path.join(dest, `.rgl-${rel.name}`)
    await fs.rm(work, { recursive: true, force: true })
    await fs.mkdir(work, { recursive: true })
    try {
      this.progress(rel.name, 0)
      const r = await this.fetch(rel.url)
      if (!r.ok || !r.body) throw new Error(`${rel.name} could not be downloaded (${r.status}).`)
      const total = Number(r.headers.get('content-length')) || rel.size || 0
      const file = path.join(work, 'archive')
      const sha512 = createHash('sha512'), sha256 = createHash('sha256')
      let got = 0, shown = 0
      const meter = new Transform({
        transform: (chunk, _, cb) => {
          got += chunk.length
          sha512.update(chunk); sha256.update(chunk)
          const share = total ? Math.min(0.95, (got / total) * 0.95) : 0
          if (share - shown > 0.005) { shown = share; this.progress(rel.name, share) }
          cb(null, chunk)
        },
      })
      await pipeline(Readable.fromWeb(r.body as any), meter, createWriteStream(file))
      if (rel.sum) {
        const t = await this.fetch(rel.sum).then((x) => (x.ok ? x.text() : ''), () => '')
        const want = /\b([0-9a-f]{128}|[0-9a-f]{64})\b/i.exec(t)?.[1]?.toLowerCase()
        const is = want?.length === 64 ? sha256.digest('hex') : sha512.digest('hex')
        if (want && want !== is) throw new Error(`${rel.name} arrived damaged. Try the download again.`)
      }
      this.progress(rel.name, 0.96)
      const out = path.join(work, 'files')
      await fs.mkdir(out)
      await run('tar', ['-xf', file, '-C', out], 20 * 60_000).catch((e) => { throw new Error(/xz|zstd/i.test(e.message) ? 'Unpacking needs the “xz” and “zstd” tools. Install them with your package manager.' : `${rel.name} could not be unpacked.`) })
      const top = (await list(out)).find((d) => d.isDirectory())
      if (!top || !(await isFile(path.join(out, top.name, 'proton')))) throw new Error(`${rel.name} doesn’t look like Proton.`)
      await fs.writeFile(path.join(out, top.name, '.reborn-game-launcher'), 'Downloaded by Reborn Game Launcher\n')
      const final = path.join(dest, top.name)
      await fs.rm(final, { recursive: true, force: true })
      await renameRetry(path.join(out, top.name), final)
      await this.scan()
      const b = this.builds.find((x) => x.path === final)
      if (!b) throw new Error(`${rel.name} could not be found after unpacking.`)
      return b
    } finally { await fs.rm(work, { recursive: true, force: true }).catch(() => {}) }
  }

  async remove(id: string) {
    const b = this.builds.find((x) => x.id === id)
    if (!b?.removable) throw new Error('Only versions that the launcher downloaded can be deleted here.')
    await fs.rm(b.path, { recursive: true, force: true })
    await this.scan()
  }

  // ------------------------------------------------------------ choosing one

  private newestInstalled(family: string) { return this.builds.filter((b) => b.family === family).sort((a, b) => byVersion(path.basename(a.path), path.basename(b.path)))[0] }

  /**
   * Turns a choice into a build. "latest:ge" means the newest GE-Proton: the first time it is downloaded
   * before the game starts, later a newer one is fetched in the background and used from the next start on.
   */
  async pick(choice: string): Promise<ProtonBuild> {
    if (!choice.startsWith('latest:')) {
      const b = this.builds.find((x) => x.id === choice) ?? (await this.scan()).find((x) => x.id === choice)
      if (!b) throw new Error('The chosen Proton version is no longer installed. Pick another one.')
      return b
    }
    const family = choice.slice(7)
    const have = this.newestInstalled(family)
    if (have) { void this.updateLatest(family).catch(() => {}); return have }
    const rel = await this.latest(family)
    return this.download(rel)
  }

  async latest(family: string): Promise<ProtonRelease> {
    const rows = await this.check(family)
    const rel = rows.filter((r) => !r.preview).sort((a, b) => b.date - a.date || byVersion(a.name, b.name))[0] ?? rows[0]
    if (!rel) throw new Error('No download was found.')
    return rel
  }

  async updateLatest(family: string): Promise<ProtonBuild | null> {
    const rel = await this.latest(family)
    const have = this.newestInstalled(family)
    if (have && byVersion(path.basename(have.path), rel.name) <= 0) return null
    return this.download(rel)
  }

  // ------------------------------------------------------------ umu: runs Proton outside Steam

  private async umu(): Promise<string | null> {
    const sys = await run('which', ['umu-run']).then((x) => x.trim(), () => '')
    if (sys) return sys
    const own = path.join(this.dir, 'umu', 'umu-run')
    if (await isFile(own)) return own
    if (!(await run('python3', ['--version']).then(() => true, () => false))) return null
    try {
      const r = await this.fetch('https://api.github.com/repos/Open-Wine-Components/umu-launcher/releases/latest', { headers: { 'User-Agent': 'Reborn-Game-Launcher' }, signal: AbortSignal.timeout(20_000) })
      const a = r.ok ? (await r.json()).assets?.find((x: any) => /zipapp\.tar$/.test(x.name)) : null
      if (!a) return null
      const d = await this.fetch(a.browser_download_url)
      if (!d.ok) return null
      const tar = path.join(this.dir, 'umu.tar')
      await writeAtomic(tar, Buffer.from(await d.arrayBuffer()))
      await run('tar', ['-xf', tar, '-C', this.dir])
      await fs.rm(tar, { force: true })
      return (await isFile(own)) ? own : null
    } catch { return null }
  }

  /** The command line and environment that start a Windows program with this build. */
  async command(b: ProtonBuild, prefix: string, o: { steamId?: string; /** The game's entry in umu's list of fixes. */ umu?: string; store?: string; /** Other programs may be running in there already: don't wait until they end. */ along?: boolean; /** Without umu, for this game. */ direct?: boolean }): Promise<{ cmd: string[]; env: Record<string, string>; via: 'umu' | 'proton' | 'wine' }> {
    if (b.id === 'wine') {
      const root = await prefixRoot(prefix)
      return { cmd: [b.path], env: { WINEPREFIX: root ?? prefix, WINEDEBUG: '-all' }, via: 'wine' }
    }
    await fs.mkdir(prefix, { recursive: true })
    // Steam keeps the real prefix one level down, in "pfx".
    const data = path.basename(prefix) === 'pfx' ? path.dirname(prefix) : prefix
    const umu = o.direct || !this.useUmu() ? null : await this.umu()
    if (umu) {
      return { cmd: [umu], env: { WINEPREFIX: data, PROTONPATH: b.path, GAMEID: o.umu ? o.umu : o.steamId ? `umu-${o.steamId}` : 'umu-default', ...(o.store ? { STORE: o.store } : {}), ...(o.along ? { PROTON_VERB: 'run' } : {}) }, via: 'umu' }
    }
    const { root } = await this.steam()
    const client = root ?? path.join(this.dir, 'steam-stub')
    await fs.mkdir(client, { recursive: true })
    return {
      cmd: [path.join(b.path, 'proton'), o.along ? 'run' : 'waitforexitandrun'],
      env: { STEAM_COMPAT_DATA_PATH: data, STEAM_COMPAT_CLIENT_INSTALL_PATH: client, SteamAppId: o.steamId ?? '0', SteamGameId: o.steamId ?? '0' }, via: 'proton',
    }
  }
}

function valveToolName(dir: string): string | undefined {
  if (/^proton - experimental$/i.test(dir)) return 'proton_experimental'
  if (/^proton hotfix$/i.test(dir)) return 'proton_hotfix'
  const m = /^proton (\d+)\.(\d+)/i.exec(dir)
  return m ? `proton_${m[2] === '0' ? m[1] : m[1]! + m[2]}` : undefined
}

/** The folder that holds drive_c, for prefixes made by Wine, umu or Proton. */
export async function prefixRoot(p: string | undefined): Promise<string | undefined> {
  if (!p) return undefined
  if (await isDir(path.join(p, 'pfx', 'drive_c'))) return (await fs.lstat(path.join(p, 'pfx'))).isSymbolicLink() ? p : path.join(p, 'pfx')
  return (await isDir(path.join(p, 'drive_c'))) ? p : undefined
}

// ---------------------------------------------------------------- Steam's own choice per game

/** Which compatibility tool Steam uses for a game. Empty string: Steam decides. */
export function steamTool(config: string, appid: string): string {
  const map = dig(parseVdf(config), 'installconfigstore', 'software', 'valve', 'steam', 'compattoolmapping')
  return str(dig(map, appid), 'name') ?? ''
}

/** Finds `"key"` followed by a block, between two positions, at the current nesting level. */
function block(text: string, key: string, from: number, to: number): { open: number; close: number; start: number } | null {
  let depth = 0
  const re = /"((?:[^"\\]|\\.)*)"|([{}])/g
  re.lastIndex = from
  let last: { t: string; at: number } | null = null
  let hit: { start: number; open: number } | null = null
  for (let m; (m = re.exec(text)) && m.index < to; ) {
    if (m[2] === '{') { if (depth === 0 && !hit && last?.t.toLowerCase() === key.toLowerCase()) hit = { start: last.at, open: m.index }; depth++; last = null } else if (m[2] === '}') { depth--; if (hit && depth === 0) return { ...hit, close: m.index }; if (depth < 0) return null } else last = { t: m[1]!, at: m.index }
  }
  return null
}

/** Changes one game's tool in Steam's config.vdf and leaves every other character as it is. */
export function setSteamTool(config: string, appid: string, tool: string): string {
  let from = 0, to = config.length
  let parent: { open: number; close: number } | null = null
  for (const k of ['InstallConfigStore', 'Software', 'Valve', 'Steam']) {
    const b = block(config, k, from, to)
    if (!b) throw new Error('Steam’s settings file has a layout that the launcher doesn’t know, so nothing was changed.')
    parent = b; from = b.open + 1; to = b.close
  }
  const nl = config.includes('\r\n') ? '\r\n' : '\n'
  const t = (n: number) => '\t'.repeat(n)
  const entry = `${t(5)}"${appid}"${nl}${t(5)}{${nl}${t(6)}"name"\t\t"${tool}"${nl}${t(6)}"config"\t\t""${nl}${t(6)}"priority"\t\t"250"${nl}${t(5)}}${nl}`
  const map = block(config, 'CompatToolMapping', from, to)
  if (!map) {
    if (!tool) return config
    const at = config.lastIndexOf('\n', parent!.close) + 1
    return config.slice(0, at) + `${t(4)}"CompatToolMapping"${nl}${t(4)}{${nl}${entry}${t(4)}}${nl}` + config.slice(at)
  }
  const old = block(config, appid, map.open + 1, map.close)
  let out = config, close = map.close
  if (old) {
    const a = config.lastIndexOf('\n', old.start) + 1
    const nlAt = config.indexOf('\n', old.close)
    const b = nlAt < 0 ? old.close + 1 : nlAt + 1
    out = config.slice(0, a) + config.slice(b)
    close -= b - a
  }
  if (!tool) return out
  const at = out.lastIndexOf('\n', close) + 1
  return out.slice(0, at) + entry + out.slice(at)
}
