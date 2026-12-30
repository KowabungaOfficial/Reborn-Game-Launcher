import path from 'node:path'
import type { FoundGame } from '../../shared/types'
import type { Env } from '../env'
import { exists, isDir, isFile, list, readJson, readText, subdirs } from '../fsx'
import { children, type RegTree } from '../reg'
import { querySqlite } from '../sqlite'
import { normTitle, slugify } from '../../shared/util'
import { titleFromFolder } from '../exes'
import { riotArgs, riotClient, riotInstalled } from '../online/riot'
import { TITLES } from '../online/rockstar'
import { startOf } from '../online/start'
import type { Store } from './index'

const SOFT = 'HKLM\\SOFTWARE'
const SOFT32 = 'HKLM\\SOFTWARE\\WOW6432Node'
const full = (k: string) => k.replace(/^HKLM/, 'HKEY_LOCAL_MACHINE').replace(/^HKCU/, 'HKEY_CURRENT_USER')

/** Children of a key in both the 32-bit and the 64-bit part of the registry. */
export async function both(env: Env, sub: string) {
  const out: ReturnType<typeof children> = []
  for (const base of [SOFT32, SOFT]) {
    const key = `${base}\\${sub}`
    out.push(...children(await env.reg(key), full(key)))
  }
  return out
}

export async function uninstallEntries(env: Env) {
  const out = await both(env, 'Microsoft\\Windows\\CurrentVersion\\Uninstall')
  const cu = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
  out.push(...children(await env.reg(cu), full(cu)))
  return out
}

// ---------------------------------------------------------------- Epic

export const epicDir = (env: Env) => path.join(env.programData, 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests')

export const epic: Store = {
  id: 'epic', name: 'Epic Games', platforms: ['win32'],
  detect: (env) => isDir(epicDir(env)),
  async scan(env) {
    const games: FoundGame[] = []
    for (const f of await list(epicDir(env))) {
      if (!f.name.toLowerCase().endsWith('.item')) continue
      const m = await readJson(path.join(epicDir(env), f.name))
      if (!m?.AppName || !m.InstallLocation || m.bIsIncompleteInstall) continue
      if (m.MainGameAppName && m.MainGameAppName !== m.AppName) continue // add-on
      const cats: string[] = m.AppCategories ?? []
      if (cats.length && !cats.some((c) => c === 'games' || c.startsWith('games/'))) continue // Unreal Engine and plugins
      const installDir = env.local(m.InstallLocation)
      if (!(await isDir(installDir))) continue
      const id = m.CatalogNamespace && m.CatalogItemId ? [m.CatalogNamespace, m.CatalogItemId, m.AppName].map(encodeURIComponent).join('%3A') : encodeURIComponent(m.AppName)
      games.push({
        source: 'epic', sourceId: m.AppName, title: m.DisplayName || m.AppName, installDir,
        launch: { kind: 'url', url: `com.epicgames.launcher://apps/${id}?action=launch&silent=true` },
      })
    }
    return games
  },
}

// ---------------------------------------------------------------- GOG

const galaxyDb = (env: Env) => path.join(env.programData, 'GOG.com', 'Galaxy', 'storage', 'galaxy-2.0.db')

async function galaxyClient(env: Env): Promise<string | null> {
  const tree = await env.reg(`${SOFT32}\\GOG.com\\GalaxyClient`)
  const root = full(`${SOFT32}\\GOG.com\\GalaxyClient`).toUpperCase()
  const dir = tree[`${root}\\PATHS`]?.values.client
  const exe = tree[root]?.values.clientexecutable || 'GalaxyClient.exe'
  const p = dir ? path.join(env.local(dir), exe) : null
  return p && (await isFile(p)) ? p : null
}

interface GogReg { id: string; title: string; dir: string; raw: string; exe?: string; args?: string; cwd?: string }

async function gogRegistry(env: Env): Promise<GogReg[]> {
  const out: GogReg[] = []
  const seen = new Set<string>()
  for (const { name, values: v } of await both(env, 'GOG.com\\Games')) {
    const id = v.gameid || name
    if (!v.path || !v.gamename || v.dependson || seen.has(id)) continue // dependsOn marks add-ons
    const dir = env.local(v.path)
    if (!(await isDir(dir))) continue
    seen.add(id)
    out.push({ id, title: v.gamename, dir, raw: v.path, exe: v.exe && env.local(v.exe), args: v.launchparam, cwd: v.workingdir && env.local(v.workingdir) })
  }
  return out
}

/** Which GOG games were installed through (or imported into) the Galaxy app. */
async function galaxyIds(env: Env): Promise<Set<string>> {
  try {
    const rows = await querySqlite<{ productId: number | bigint }>(galaxyDb(env), 'SELECT productId FROM InstalledBaseProducts')
    return new Set(rows.map((r) => String(r.productId)))
  } catch { return new Set() }
}

const gogExe = async (g: GogReg): Promise<FoundGame['launch']> => {
  let { exe, args, cwd } = g
  if (!exe || !(await isFile(exe))) {
    const info = await readJson(path.join(g.dir, `goggame-${g.id}.info`))
    const t = (info?.playTasks ?? []).find((x: any) => x?.isPrimary && x.path)
    exe = t ? path.join(g.dir, ...String(t.path).split(/[\\/]/)) : undefined
    args = t?.arguments
    cwd = t?.workingDir ? path.join(g.dir, ...String(t.workingDir).split(/[\\/]/)) : undefined
  }
  return exe && (await isFile(exe)) ? { kind: 'exe', exe, args: args || undefined, cwd: cwd || path.dirname(exe) } : undefined
}

export const gog: Store = {
  id: 'gog', name: 'GOG Galaxy', platforms: ['win32'],
  detect: async (env) => (await exists(galaxyDb(env))) || !!(await galaxyClient(env)),
  async scan(env) {
    const ids = await galaxyIds(env)
    const client = await galaxyClient(env)
    const games: FoundGame[] = []
    for (const g of await gogRegistry(env)) {
      if (!ids.has(g.id)) continue
      games.push({
        source: 'gog', sourceId: g.id, title: g.title, installDir: g.dir,
        launch: client ? { kind: 'exe', exe: client, args: `/command=runGame /gameId=${g.id} /path="${g.raw}"` } : await gogExe(g),
      })
    }
    return games
  },
}

export const gogOffline: Store = {
  id: 'gog-offline', name: 'GOG offline installers', platforms: ['win32', 'linux'],
  async detect(env) { return (await gogOffline.scan(env)).length > 0 },
  async scan(env) {
    const games: FoundGame[] = []
    if (env.platform === 'win32') {
      const ids = await galaxyIds(env)
      for (const g of await gogRegistry(env)) {
        if (ids.has(g.id)) continue
        games.push({ source: 'gog-offline', sourceId: g.id, title: g.title, installDir: g.dir, launch: await gogExe(g) })
      }
    } else {
      for (const dir of await subdirs(path.join(env.home, 'GOG Games'))) {
        const info = await readText(path.join(dir, 'gameinfo'))
        const start = path.join(dir, 'start.sh')
        if (!info || !(await isFile(start))) continue
        games.push({
          source: 'gog-offline', sourceId: path.basename(dir), title: info.split(/\r?\n/)[0]!.trim() || path.basename(dir), installDir: dir,
          launch: { kind: 'exe', exe: start, cwd: dir },
        })
      }
    }
    return games
  },
}

// ---------------------------------------------------------------- Ubisoft

export const ubisoft: Store = {
  id: 'ubisoft', name: 'Ubisoft Connect', platforms: ['win32'],
  async detect(env) {
    const k = `${SOFT32}\\Ubisoft\\Launcher`
    return !!(await env.reg(k))[full(k).toUpperCase()]
  },
  async scan(env) {
    const k = `${SOFT32}\\Ubisoft\\Launcher`
    const tree = await env.reg(k)
    const root = tree[full(k).toUpperCase()]?.values.installdir
    const names = new Map((await uninstallEntries(env)).filter((e) => /^uplay install \d+$/i.test(e.name)).map((e) => [e.name.replace(/\D/g, ''), e.values.displayname]))
    const games: FoundGame[] = []
    for (const { name: id, values } of children(tree, `${full(k)}\\Installs`)) {
      const dir = values.installdir && env.local(values.installdir)
      if (!dir || !(await isDir(dir))) continue
      games.push({
        source: 'ubisoft', sourceId: id, ids: [id], title: names.get(id) || path.basename(dir), installDir: dir.replace(/[\\/]+$/, ''),
        launch: { kind: 'url', url: `uplay://launch/${id}/0` }, storeRoot: root && env.local(root),
      })
    }
    return games
  },
}

// ---------------------------------------------------------------- Battle.net

/** "s2_enus" is StarCraft II in English: the same game as "s2". */
export const bareUid = (uid: string) => uid.toLowerCase().replace(/_(?:en(?:us|gb|sg)|dede|es(?:es|mx)|frfr|itit|kokr|plpl|pt(?:br|pt)|ruru|thth|zh(?:cn|tw)|jajp|arsa)$/, '')
export const BNET_CODES: Record<string, string> = {
  wow: 'WoW', wow_classic: 'WoWC', diablo3: 'D3', s1: 'S1', s2: 'S2', heroes: 'Hero', hs_beta: 'WTCG', prometheus: 'Pro',
  fenris: 'Fen', osi: 'OSI', w3: 'W3', viper: 'VIPR', odin: 'ODIN', lazarus: 'LAZR', zeus: 'ZEUS', fore: 'FORE', auks: 'AUKS', anbs: 'ANBS',
}

export const battlenet: Store = {
  id: 'battlenet', name: 'Battle.net', platforms: ['win32'],
  async detect(env) { return (await uninstallEntries(env)).some((e) => e.name.toLowerCase() === 'battle.net' || /blizzard uninstaller\.exe/i.test(e.values.uninstallstring ?? '')) },
  async scan(env) {
    const all = await uninstallEntries(env)
    const at = all.find((e) => e.name.toLowerCase() === 'battle.net')?.values.installlocation
    const app = at && env.local(at)
    const client = app && (await isFile(path.join(app, 'Battle.net.exe'))) ? path.join(app, 'Battle.net.exe') : null
    const games: FoundGame[] = []
    for (const { values: v } of all) {
      const uid = /blizzard uninstaller\.exe.*--uid=([\w-]+)/i.exec(v.uninstallstring ?? '')?.[1]
      if (!uid || uid === 'battle.net' || !v.displayname || !v.installlocation || !(await isDir(env.local(v.installlocation)))) continue
      // Newer games go by the same four letters everywhere.
      const bare = bareUid(uid), code = BNET_CODES[uid] ?? BNET_CODES[bare] ?? (/^[a-z0-9]{4}$/.test(bare) ? bare.toUpperCase() : undefined)
      games.push({
        source: 'battlenet', sourceId: uid, ids: [...new Set([uid, bare])], title: v.displayname, installDir: env.local(v.installlocation),
        launch: client && code ? { kind: 'exe', exe: client, args: `--exec="launch ${code}"` } : undefined,
      })
    }
    return games
  },
}

// ---------------------------------------------------------------- Xbox app

const XBOX_PS = `
$r = foreach ($p in Get-AppxPackage) {
  if ($p.IsFramework -or $p.IsResourcePackage -or -not $p.InstallLocation) { continue }
  $c = Join-Path $p.InstallLocation 'MicrosoftGame.Config'; $game = Test-Path -LiteralPath $c
  if (-not $game -and "$($p.SignatureKind)" -ne 'Store') { continue }
  $title = $null
  if ($game) { [xml]$x = Get-Content -LiteralPath $c -Raw -Encoding UTF8; $title = $x.Game.ShellVisuals.DefaultDisplayName }
  [xml]$m = Get-Content -LiteralPath (Join-Path $p.InstallLocation 'AppxManifest.xml') -Raw -Encoding UTF8
  $app = @($m.Package.Applications.Application)[0].Id
  [pscustomobject]@{ pfn = $p.PackageFamilyName; name = $p.Name; dir = $p.InstallLocation; app = $app; title = $title; game = $game }
}
ConvertTo-Json -Compress -InputObject @($r)`

export const xbox: Store = {
  id: 'xbox', name: 'Xbox app', platforms: ['win32'],
  async detect(env) { return (await xbox.scan(env)).length > 0 },
  /** `owned`: some games from the store look like any other app. Those of the person's account are known by name. */
  async scan(env, owned = []) {
    const out = (await env.powershell(XBOX_PS)).trim(), mine = new Set(owned.map((p) => p.toLowerCase()))
    const rows: any[] = out ? [JSON.parse(out)].flat() : []
    return rows.filter((r) => r?.pfn && r.app && r.dir && (r.game !== false || mine.has(String(r.pfn).toLowerCase()))).map((r): FoundGame => ({
      source: 'xbox', sourceId: r.pfn, ids: [r.pfn], installDir: r.dir,
      title: r.title && !/^ms-resource:/i.test(r.title) ? r.title : String(r.name).split('.').pop()!.replace(/([a-z])([A-Z0-9])/g, '$1 $2'),
      launch: { kind: 'appx', aumid: `${r.pfn}!${r.app}` },
    }))
  },
}

// ---------------------------------------------------------------- Rockstar

/** Which of its titles this is, by the program in its folder, because names are written in several ways. */
async function rockstarId(name: string, dir: string): Promise<string[] | undefined> {
  const same = TITLES.filter((t) => normTitle(t.title) === normTitle(name))
  for (const t of [...same, ...TITLES]) if (await isFile(path.join(dir, ...t.exe.split('/')))) return [t.id]
  return same[0] && [same[0].id]
}

export const rockstar: Store = {
  id: 'rockstar', name: 'Rockstar Games', platforms: ['win32'],
  async detect(env) { return (await both(env, 'Rockstar Games')).length > 0 },
  async scan(env) {
    const keys = await both(env, 'Rockstar Games')
    const launcherDir = keys.find((k) => k.name.toLowerCase() === 'launcher')?.values.installfolder
    const launcher = launcherDir ? path.join(env.local(launcherDir), 'Launcher.exe') : null
    const games: FoundGame[] = []
    const seen = new Set<string>()
    for (const { name, values } of keys) {
      const dir = values.installfolder && env.local(values.installfolder)
      if (!dir || /launcher|social club/i.test(name) || seen.has(name) || !(await isDir(dir))) continue
      seen.add(name)
      games.push({
        source: 'rockstar', sourceId: name, ids: (await rockstarId(name, dir)), title: name, installDir: dir,
        launch: launcher && (await isFile(launcher)) ? { kind: 'exe', exe: launcher, args: `-launchTitleInFolder "${values.installfolder}"` } : undefined,
      })
    }
    return games
  },
}

// ---------------------------------------------------------------- Amazon, itch.io, Humble

const amazonDb = (env: Env) => path.join(env.localAppData, 'Amazon Games', 'Data', 'Games', 'Sql', 'GameInstallInfo.sqlite')

export const amazon: Store = {
  id: 'amazon', name: 'Amazon Games', platforms: ['win32'],
  detect: (env) => exists(amazonDb(env)),
  async scan(env) {
    const rows = await querySqlite<{ Id: string; InstallDirectory: string; ProductTitle: string }>(amazonDb(env), 'SELECT Id, InstallDirectory, ProductTitle FROM DbSet WHERE Installed = 1')
    const games: FoundGame[] = []
    for (const r of rows) {
      if (!r.InstallDirectory || !(await isDir(env.local(r.InstallDirectory)))) continue
      games.push({ source: 'amazon', sourceId: r.Id, title: r.ProductTitle, installDir: env.local(r.InstallDirectory), launch: { kind: 'url', url: `amazon-games://play/${r.Id}` } })
    }
    return games
  },
}

const itchDb = (env: Env) => path.join(env.platform === 'win32' ? env.appData : env.xdgConfig, 'itch', 'db', 'butler.db')

export const itch: Store = {
  id: 'itch', name: 'itch.io', platforms: ['win32', 'linux'],
  detect: (env) => exists(itchDb(env)),
  async scan(env) {
    const rows = await querySqlite<any>(itchDb(env), `
      SELECT c.id AS cave, c.game_id AS game, c.custom_install_folder AS custom, c.install_folder_name AS folder, l.path AS root, g.title AS title, g.cover_url AS cover, g.classification AS kind
      FROM caves c JOIN games g ON g.id = c.game_id LEFT JOIN install_locations l ON l.id = c.install_location_id`)
    const games: FoundGame[] = []
    for (const r of rows) {
      if (r.kind && r.kind !== 'game') continue
      const dir = r.custom || (r.root && r.folder ? path.join(r.root, r.folder) : null)
      if (!dir || !(await isDir(dir))) continue
      games.push({ source: 'itch', sourceId: r.cave, ids: r.game ? [String(r.game)] : undefined, title: r.title, installDir: dir, coverUrl: r.cover || undefined, launch: { kind: 'url', url: `itch://caves/${r.cave}/launch` } })
    }
    return games
  },
}

const humbleFile = (env: Env) => path.join(env.appData, 'Humble App', 'config.json')

export const humble: Store = {
  id: 'humble', name: 'Humble App', platforms: ['win32'],
  detect: (env) => exists(humbleFile(env)),
  async scan(env) {
    const c = await readJson(humbleFile(env))
    const games: FoundGame[] = []
    for (const g of c?.['game-collection-4'] ?? []) {
      if (!g?.filePath || !['installed', 'downloaded'].includes(g.status) || !(await isDir(env.local(g.filePath)))) continue
      const dir = env.local(g.filePath)
      const exe = g.executablePath ? path.join(dir, ...String(g.executablePath).split(/[\\/]/)) : null
      games.push({
        source: 'humble', sourceId: g.machineName || g.gameName, title: g.gameName, installDir: dir,
        launch: exe && (await isFile(exe)) ? { kind: 'exe', exe, cwd: path.dirname(exe) } : undefined,
      })
    }
    return games
  },
}

export type { RegTree }

// ---------------------------------------------------------------- ZOOM Platform

/** Its setups note every game under a key of their own, with the folder it is in. */
export const zoom: Store = {
  id: 'zoom', name: 'ZOOM Platform', platforms: ['win32'],
  async detect(env) { return (await both(env, 'ZOOM PLATFORM')).length > 0 },
  async scan(env) {
    const games: FoundGame[] = [], seen = new Set<string>(), listed = await uninstallEntries(env)
    for (const k of await both(env, 'ZOOM PLATFORM')) {
      const at = k.values.installpath ?? k.values['install path'] ?? k.values.path
      if (!at) continue
      const installDir = env.local(at.replace(/^"|"$/g, '').replace(/[\\/]+$/, '')), id = (k.values['site guid'] ?? k.name).toLowerCase()
      if (seen.has(id) || !(await isDir(installDir))) continue
      seen.add(id)
      const same = (p?: string) => !!p && p.replace(/^"|"$/g, '').replace(/[\\/]+$/, '').toLowerCase() === at.replace(/^"|"$/g, '').replace(/[\\/]+$/, '').toLowerCase()
      const title = (listed.find((e) => same(e.values.installlocation) || same(e.values['inno setup: app path']))?.values.displayname ?? '').replace(/\s+version\s+[\d.]+$/i, '').trim() || (/^[{(]?[0-9a-f]{8}-/i.test(k.name) ? titleFromFolder(path.basename(installDir)) : k.name)
      const start = await startOf(installDir, title, 'windows')
      games.push({ source: 'zoom', sourceId: id, ids: [slugify(title)], title, installDir, launch: start.exe ? { kind: 'exe', exe: start.exe, args: start.args, cwd: start.cwd } : undefined })
    }
    return games
  },
}

// ---------------------------------------------------------------- Game Jolt

const joltDir = (env: Env) => (env.platform === 'win32' ? path.join(env.localAppData, 'game-jolt-client', 'User Data', 'Default', 'Games') : path.join(env.xdgConfig, 'game-jolt-client', 'Default', 'Games'))

/** Games that Game Jolt's own app installed: a folder per game with its number, and in it one per edition with a note. */
export const gamejolt: Store = {
  id: 'gamejolt', name: 'Game Jolt', platforms: ['win32', 'linux'],
  detect: (env) => isDir(joltDir(env)),
  async scan(env) {
    const games: FoundGame[] = []
    for (const dir of await subdirs(joltDir(env))) {
      const m = /^(.*)-(\d+)$/.exec(path.basename(dir))
      if (!m) continue
      for (const edition of await subdirs(dir)) {
        const note = await readJson(path.join(edition, '.manifest')), sub = note?.gameInfo?.dir, exe = note?.launchOptions?.executable
        if (typeof sub !== 'string' || typeof exe !== 'string' || /(^|[\\/])\.\.([\\/]|$)/.test(`${sub}/${exe}`)) continue
        const at = path.join(edition, sub), file = path.join(at, ...exe.split(/[\\/]+/))
        if (!(await isDir(at))) continue
        games.push({ source: 'gamejolt', sourceId: m[2]!, ids: [m[2]!], title: m[1]!.split(/[-_]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ') || 'Game', installDir: at, launch: (await isFile(file)) ? { kind: 'exe', exe: file, cwd: path.dirname(file) } : undefined })
        break
      }
    }
    return games
  },
}

// ---------------------------------------------------------------- Riot

export const riot: Store = {
  id: 'riot', name: 'Riot Client', platforms: ['win32'],
  detect: async (env) => !!(await riotClient(env)),
  async scan(env) {
    const client = await riotClient(env)
    return (await riotInstalled(env)).filter((g) => g.ready).map((g): FoundGame => ({ source: 'riot', sourceId: g.id, ids: [g.id], title: g.title, installDir: g.dir, launch: client ? { kind: 'exe', exe: client, args: riotArgs(g.id) } : undefined }))
  },
}
