import fs from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import type { Env } from '../src/main/env'
import { findExes, scanGameFolder, titleFromFolder } from '../src/main/exes'
import { Library } from '../src/main/library'
import { inventory, titleFromSetup } from '../src/main/installs'
import { byVersion, FAMILIES, setSteamTool, steamTool } from '../src/main/proton'
import { parseReg, type RegTree } from '../src/main/reg'
import { parseLaunchOptions, belongsTo } from '../src/main/play'
import { rankSetups } from '../src/main/archives'
import { buildIndex, findGame } from '../src/main/saves/manifest-index'
import { fakeEnv, put, tmp } from './helpers'

const esc = (s: string) => s.replace(/\\/g, '\\\\')
/** Answers registry questions from the text that `reg export` would have written. */
const regFrom = (text: string) => async (key: string): Promise<RegTree> => {
  const k = key.replace(/^HKLM/, 'HKEY_LOCAL_MACHINE').replace(/^HKCU/, 'HKEY_CURRENT_USER').toUpperCase()
  return Object.fromEntries(Object.entries(parseReg(text)).filter(([p]) => p === k || p.startsWith(k + '\\')))
}
const acf = (id: number, name: string, dir: string) => `"AppState"\n{\n\t"appid"\t\t"${id}"\n\t"name"\t\t"${name}"\n\t"installdir"\t\t"${dir}"\n\t"StateFlags"\t\t"4"\n}\n`

async function windowsPc(): Promise<{ env: Env; home: string }> {
  const home = await tmp()
  const d = (...p: string[]) => path.join(home, ...p)
  // Steam with a second library
  await put(d('Steam/steamapps/libraryfolders.vdf'), `"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"${esc(d('Steam'))}"\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t"${esc(d('D/SteamLibrary'))}"\n\t}\n}\n`)
  await put(d('Steam/steamapps/appmanifest_10.acf'), acf(10, 'Moss & Ember™', 'Moss'))
  await put(d('Steam/steamapps/common/Moss/moss.exe'), 'x')
  await put(d('Steam/steamapps/appmanifest_228980.acf'), acf(228980, 'Steamworks Common Redistributables', 'Shared'))
  await put(d('Steam/steamapps/common/Shared/x'), 'x')
  await put(d('D/SteamLibrary/steamapps/appmanifest_20.acf'), acf(20, 'Gravel Run', 'Gravel'))
  await put(d('D/SteamLibrary/steamapps/common/Gravel/g.exe'), 'x')
  await put(d('Steam/userdata/42/config/localconfig.vdf'), `"UserLocalConfigStore"\n{\n"Software"\n{\n"Valve"\n{\n"Steam"\n{\n"apps"\n{\n"10"\n{\n"LastPlayed" "1700000000"\n"Playtime" "90"\n}\n}\n}\n}\n}\n}`)
  await put(d('Steam/appcache/librarycache/10/ab12/library_600x900.jpg'), 'jpg')
  // Epic: a game, an add-on, the engine, a half-finished download
  const item = (n: string, o: object) => put(d('ProgramData/Epic/EpicGamesLauncher/Data/Manifests', `${n}.item`), JSON.stringify({ AppName: n, DisplayName: n, InstallLocation: d('Epic', n), CatalogNamespace: 'ns', CatalogItemId: 'ci', AppCategories: ['public', 'games', 'applications'], ...o }))
  for (const n of ['Tidefall', 'TidefallDLC', 'UE_5.6', 'Half']) await fs.mkdir(d('Epic', n), { recursive: true })
  await item('Tidefall', { MainGameAppName: 'Tidefall' }); await item('TidefallDLC', { MainGameAppName: 'Tidefall' }); await item('UE_5.6', { AppCategories: ['engines'] }); await item('Half', { bIsIncompleteInstall: true })
  // GOG: one from Galaxy, one from an offline installer, one add-on
  for (const n of ['Cinder', 'Pale']) await put(d('GOG', n, `${n}.exe`), 'x')
  await put(d('GOG/Galaxy/GalaxyClient.exe'), 'x')
  await fs.mkdir(d('ProgramData/GOG.com/Galaxy/storage'), { recursive: true })
  const db = new DatabaseSync(d('ProgramData/GOG.com/Galaxy/storage/galaxy-2.0.db'))
  db.exec('CREATE TABLE InstalledBaseProducts (productId INTEGER); INSERT INTO InstalledBaseProducts VALUES (111)'); db.close()
  // EA, Origin, Ubisoft, Battle.net, Rockstar
  await put(d('EA/Rally/__Installer/installerdata.xml'), `<DiPManifest><gameTitles><gameTitle locale="de_DE">Rallye</gameTitle><gameTitle locale="en_US">Rally Kings™ &amp; Co</gameTitle></gameTitles><runtime><launcher uid="1"><filePath>[HKEY_LOCAL_MACHINE\\SOFTWARE\\EA Games\\Rally\\Install Dir]Bin\\Trial.exe</filePath><trial>1</trial></launcher><launcher uid="2"><filePath>[HKEY_LOCAL_MACHINE\\SOFTWARE\\EA Games\\Rally\\Install Dir]Bin\\Rally.exe</filePath><trial>0</trial></launcher></runtime></DiPManifest>`)
  await put(d('EA/Rally/Bin/Rally.exe'), 'x'); await put(d('EA/Rally/Bin/Trial.exe'), 'x')
  await put(d('Origin Games/Old Skies/game.exe'), 'x')
  await put(d('ProgramData/Origin/LocalContent/Old Skies/OFB-EAST50885.mfst'), `?currentstate=kReadyToStart&id=OFB-EAST%3a50885&dipinstallpath=${encodeURIComponent(d('Origin Games/Old Skies') + '/')}`)
  await put(d('Ubi/games/Harbor/h.exe'), 'x'); await put(d('Bnet/Battle.net.exe'), 'x'); await put(d('BnetGames/Orbit/o.exe'), 'x')
  await put(d('Rockstar/Launcher/Launcher.exe'), 'x'); await put(d('Rockstar/Dust Town/d.exe'), 'x')
  const LM = 'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node'
  const key = (k: string, v: Record<string, string>) => `[${k}]\r\n${Object.entries(v).map(([a, b]) => `"${a}"="${esc(b).replace(/"/g, '\\"')}"`).join('\r\n')}\r\n\r\n`
  const reg = 'Windows Registry Editor Version 5.00\r\n\r\n' + [
    key('HKEY_CURRENT_USER\\Software\\Valve\\Steam', { SteamPath: d('Steam') }),
    key(`${LM}\\GOG.com\\Games\\111`, { gameID: '111', gameName: 'Cinder Path', path: d('GOG/Cinder'), exe: d('GOG/Cinder/Cinder.exe') }),
    key(`${LM}\\GOG.com\\Games\\222`, { gameID: '222', gameName: 'Pokéball Légende', path: d('GOG/Pale'), exe: d('GOG/Pale/Pale.exe'), launchParam: '-w', workingDir: d('GOG/Pale') }),
    key(`${LM}\\GOG.com\\Games\\333`, { gameID: '333', gameName: 'Soundtrack', path: d('GOG/Pale'), dependsOn: '222' }),
    key(`${LM}\\GOG.com\\GalaxyClient`, { clientExecutable: 'GalaxyClient.exe' }), key(`${LM}\\GOG.com\\GalaxyClient\\paths`, { client: d('GOG/Galaxy') }),
    key(`${LM}\\EA Games\\Rally`, { 'Install Dir': d('EA/Rally') + '/', DisplayName: 'Rally Kings™' }),
    key(`${LM}\\Ubisoft\\Launcher`, { InstallDir: d('Ubi') }), key(`${LM}\\Ubisoft\\Launcher\\Installs\\5595`, { InstallDir: d('Ubi/games/Harbor') + '/' }),
    key(`${LM}\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Uplay Install 5595`, { DisplayName: 'Harbor Watch' }),
    key(`${LM}\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Battle.net`, { DisplayName: 'Battle.net', InstallLocation: d('Bnet') }),
    key(`${LM}\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Orbit`, { DisplayName: 'Orbit Wars', InstallLocation: d('BnetGames/Orbit'), UninstallString: '"C:\\ProgramData\\Battle.net\\Agent\\Blizzard Uninstaller.exe" --lang=enUS --uid=prometheus --displayname="Orbit Wars"' }),
    key(`${LM}\\Rockstar Games\\Launcher`, { InstallFolder: d('Rockstar/Launcher') }), key(`${LM}\\Rockstar Games\\Dust Town`, { InstallFolder: d('Rockstar/Dust Town') }),
  ].join('')
  return { home, env: fakeEnv(home, { platform: 'win32', reg: regFrom(reg), powershell: async () => JSON.stringify([{ pfn: 'Studio.Wisp_abc', name: 'Studio.WispQuest2', dir: d('Xbox/Wisp'), app: 'Game', title: 'ms-resource:Title' }]) }) }
}

describe('stores on Windows', () => {
  it('finds the installed games of every store, once each', async () => {
    const { env, home } = await windowsPc()
    const lib = new Library(path.join(home, 'data'), env)
    const { views } = await lib.detect(null)
    const count = Object.fromEntries(views.filter((v) => v.found).map((v) => [v.id, v.count]))
    expect(views.filter((v) => v.error)).toEqual([])
    expect(count).toEqual({ steam: 2, epic: 1, gog: 1, 'gog-offline': 1, ea: 1, origin: 1, ubisoft: 1, battlenet: 1, xbox: 1, rockstar: 1 })
    await lib.scan(views.map((v) => v.id))
    const g = (id: string) => lib.games.get(id)
    expect(g('steam:10')).toMatchObject({ title: 'Moss & Ember™', playedMinutes: 90, launch: { url: 'steam://rungameid/10' } })
    expect(g('steam:10')!.coverFile).toMatch(/library_600x900/)
    expect(g('epic:Tidefall')!.launch).toEqual({ kind: 'url', url: 'com.epicgames.launcher://apps/ns%3Aci%3ATidefall?action=launch&silent=true' })
    expect(g('gog:111')!.launch).toMatchObject({ args: `/command=runGame /gameId=111 /path="${path.join(home, 'GOG/Cinder')}"` })
    expect(g('gog-offline:222')).toMatchObject({ title: 'Pokéball Légende', launch: { kind: 'exe', exe: path.join(home, 'GOG/Pale/Pale.exe'), args: '-w' } })
    expect(g('ea:Rally')).toMatchObject({ title: 'Rally Kings & Co', launch: { exe: path.join(home, 'EA/Rally/Bin/Rally.exe') } })
    expect(g('origin:OFB-EAST:50885')!.launch).toEqual({ kind: 'url', url: 'origin2://game/launch?offerIds=OFB-EAST%3A50885' })
    expect(g('ubisoft:5595')).toMatchObject({ title: 'Harbor Watch', launch: { url: 'uplay://launch/5595/0' } })
    expect(g('battlenet:prometheus')!.launch).toMatchObject({ args: '--exec="launch Pro"' })
    expect(g('rockstar:Dust Town')!.launch).toMatchObject({ kind: 'exe' })
    expect(g('xbox:Studio.Wisp_abc')).toMatchObject({ title: 'Wisp Quest 2', launch: { kind: 'appx', aumid: 'Studio.Wisp_abc!Game' } })
  })

  it('marks uninstalled games and brings them back with their play time', async () => {
    const { env, home } = await windowsPc()
    const lib = new Library(path.join(home, 'data'), env)
    await lib.scan(['steam'])
    expect([...lib.games.keys()].sort()).toEqual(['steam:10', 'steam:20'])
    lib.games.get('steam:20')!.trackedMinutes = 33
    const m = path.join(home, 'D/SteamLibrary/steamapps/appmanifest_20.acf')
    await fs.rename(m, m + '.off'); await lib.scan(['steam'])
    expect(lib.games.get('steam:20')!.missing).toBe(true)
    await fs.rename(m + '.off', m); await lib.scan(['steam'])
    expect(lib.games.get('steam:20')).toMatchObject({ missing: false, trackedMinutes: 33 })
    const again = new Library(path.join(home, 'data'), env); await again.load()
    expect(again.games.size).toBe(2)
  })
})

describe('Windows stores inside a Wine prefix', () => {
  it('finds GOG, Epic and Ubisoft games and knows their Linux paths', async () => {
    const home = await tmp(), pfx = path.join(home, 'Games/store'), c = path.join(pfx, 'drive_c')
    await put(path.join(c, 'GOG Games/Ember/Ember.exe'), 'x'); await put(path.join(home, 'disk/Isle/isle.exe'), 'x'); await put(path.join(c, 'users/me/x'), '')
    await fs.mkdir(path.join(pfx, 'dosdevices'), { recursive: true })
    await fs.symlink('../drive_c', path.join(pfx, 'dosdevices/c:')); await fs.symlink(path.join(home, 'disk'), path.join(pfx, 'dosdevices/e:'))
    await put(path.join(pfx, 'system.reg'), `WINE REGISTRY Version 2\n;; All keys relative to \\\\Machine\n\n[Software\\\\Wow6432Node\\\\GOG.com\\\\Games\\\\9] 1700000000\n#time=1d\n"gameID"="9"\n"gameName"="Ember \\x00c9toile"\n"path"="C:\\\\GOG Games\\\\Ember"\n"exe"="C:\\\\GOG Games\\\\Ember\\\\Ember.exe"\n\n[Software\\\\Wow6432Node\\\\Ubisoft\\\\Launcher] 1\n"InstallDir"="C:\\\\Ubi\\\\"\n\n[Software\\\\Wow6432Node\\\\Ubisoft\\\\Launcher\\\\Installs\\\\77] 1\n"InstallDir"="E:/Isle/"\n`)
    const lib = new Library(path.join(home, 'data'), fakeEnv(home))
    const { views } = await lib.detect(null)
    expect(views.filter((v) => v.found).map((v) => [v.id, v.count])).toEqual([['gog-offline', 1], ['ubisoft', 1]])
    await lib.scan(['gog-offline', 'ubisoft'])
    const [gog, ubi] = [...lib.games.values()]
    expect(gog).toMatchObject({ title: 'Ember Étoile', inPrefix: true, installDir: path.join(c, 'GOG Games/Ember'), launch: { exe: path.join(c, 'GOG Games/Ember/Ember.exe') } })
    expect(ubi).toMatchObject({ installDir: path.join(home, 'disk/Isle'), launch: { kind: 'url', url: 'uplay://launch/77/0' } })
  })
})

describe('folders and programs', () => {
  it('offers the programs of each game and puts the likely one first', async () => {
    const r = await tmp()
    await put(path.join(r, 'Night.Harbor.v1.2-GRP/NightHarbor.exe'), 'x'.repeat(900_000)); await put(path.join(r, 'Night.Harbor.v1.2-GRP/unins000.exe'), 'x'.repeat(2_000_000)); await put(path.join(r, 'Night.Harbor.v1.2-GRP/_CommonRedist/vcredist_x64.exe'), 'x')
    await put(path.join(r, 'Quiet Woods/QW/Binaries/Win64/QW-Win64-Shipping.exe'), 'x'.repeat(5000)); await put(path.join(r, 'Quiet Woods/QuietWoods.exe'), 'x'.repeat(500)); await put(path.join(r, 'Quiet Woods/UnityCrashHandler64.exe'), 'x')
    await put(path.join(r, 'Shadow/goggame-5.info'), JSON.stringify({ gameId: '5', rootGameId: '5', name: 'Shadow of the Lake', playTasks: [{ isPrimary: true, path: 'bin\\run.exe' }] })); await put(path.join(r, 'Shadow/bin/run.exe'), 'x'); await put(path.join(r, 'Shadow/Shadow.exe'), 'x'.repeat(100_000))
    await put(path.join(r, 'Music/song.mp3'), 'x')
    const found = await scanGameFolder(r, 'win32', (d) => d.endsWith('Shadow'))
    expect(found.map((f) => [f.title, f.exes[0]!.label, f.exes[0]!.likely, f.alreadyAdded])).toEqual([['Night Harbor', 'NightHarbor.exe', true, false], ['Quiet Woods', 'QuietWoods.exe', true, false], ['Shadow of the Lake', 'bin/run.exe', true, true]])
    expect(found[0]!.exes.map((e) => e.label)).toContain('unins000.exe') // still offered, just last
    expect(await scanGameFolder(path.join(r, 'Shadow'), 'win32', () => false)).toHaveLength(1)
  })
  it('reads names from folders and setup files', () => {
    expect(titleFromFolder('Hollow_Garden')).toBe('Hollow Garden'); expect(titleFromFolder('DeepRoad')).toBe('Deep Road'); expect(titleFromFolder('Half-Light 2')).toBe('Half-Light 2')
    expect(titleFromSetup('/x/setup_the_quiet_lake_1.31_(64bit)_(5123).exe')).toBe('The Quiet Lake'); expect(titleFromSetup('/x/Iron Meadow.part1.rar')).toBe('Iron Meadow'); expect(titleFromSetup('/games/Red Barn/setup.exe')).toBe('Red Barn'); expect(titleFromSetup('/x/IRON_TIDE.iso')).toBe('IRON TIDE')
    expect(rankSetups([{ path: 'Redist/vcredist_x64.exe', size: 9e6 }, { path: 'data/tool.exe', size: 1e6 }, { path: 'Setup.exe', size: 1e6 }, { path: 'readme.txt', size: 1 }])[0]).toEqual({ path: 'Setup.exe', likely: true })
  })
  it('understands Steam-style launch options', () => {
    expect(parseLaunchOptions('ENABLE_VKPOST=1 DXVK_HUD="fps,api" gamemoderun %command% -w "-x y"')).toEqual({ env: { ENABLE_VKPOST: '1', DXVK_HUD: 'fps,api' }, before: ['gamemoderun'], after: ['-w', '-x y'] })
    expect(parseLaunchOptions('-windowed')).toEqual({ env: {}, before: [], after: ['-windowed'] })
  })
  it('recognises a running game', () => {
    const win = fakeEnv('/h', { platform: 'win32' }), lin = fakeEnv('/h'), g = { installDir: '/games/Moss', source: 'steam' as const, steamAppId: '10' }
    expect(belongsTo({ pid: 1, name: 'moss.exe', exe: '/Games/moss/bin/moss.exe' }, g, win, new Set())).toBe(true)
    expect(belongsTo({ pid: 1, name: 'moss.exe', exe: '' }, g, win, new Set(['moss.exe']))).toBe(true)
    expect(belongsTo({ pid: 1, name: 'x.exe', exe: '/games/Moss2/x.exe' }, g, win, new Set())).toBe(false)
    expect(belongsTo({ pid: 1, name: 'wine64-preloader', exe: '/p/wine64-preloader', extra: '\0Z:\\games\\Moss\\moss.exe\0-w' }, g, lin, new Set())).toBe(true)
    expect(belongsTo({ pid: 1, name: 'bash', exe: '/bin/bash', extra: '\0bash' }, g, lin, new Set())).toBe(false)
    // On the prefix's own drives the folder has another beginning.
    const c = { installDir: '/data/store-x/pfx/drive_c/Games/Grand Tour', source: 'rockstar' } as any
    expect(belongsTo({ pid: 1, name: 'wine64-preloader', exe: '/p/wine64-preloader', extra: '\0C:\\Games\\Grand Tour\\bin\\gt.exe' }, c, lin, new Set())).toBe(true)
    expect(belongsTo({ pid: 1, name: 'wine64-preloader', exe: '/p/wine64-preloader', extra: '\0D:\\Grand Tour\\gt.exe' }, { ...c, installDir: '/home/me/Games/Grand Tour' }, lin, new Set())).toBe(true)
    expect(belongsTo({ pid: 1, name: 'wine64-preloader', exe: '/p/wine64-preloader', extra: '\0C:\\Other\\Grand Tour\\gt.exe' }, c, lin, new Set())).toBe(false)
    expect(belongsTo({ pid: 1, name: 'wine64-preloader', exe: '/p/wine64-preloader', extra: '\0C:\\windows\\system32\\services.exe' }, c, lin, new Set())).toBe(false)
  })
})

describe('Proton', () => {
  it('orders versions by number and matches the real file names', () => {
    expect(['GE-Proton11-9', 'GE-Proton11-19', 'GE-Proton10-34'].sort(byVersion)).toEqual(['GE-Proton11-19', 'GE-Proton11-9', 'GE-Proton10-34'])
    const hit = (id: string, names: string[]) => names.filter((n) => FAMILIES.find((f) => f.id === id)!.asset.test(n))
    expect(hit('ge', ['GE-Proton11-19-aarch64.tar.gz', 'GE-Proton11-19-x86_64.sha512sum', 'GE-Proton11-19-x86_64.tar.gz', 'GE-Proton10-25.tar.gz'])).toEqual(['GE-Proton11-19-x86_64.tar.gz', 'GE-Proton10-25.tar.gz'])
    expect(hit('cachyos', ['proton-cachyos-11.0-20261015-slr-x86_64.tar.xz', 'proton-cachyos-11.0-20261015-slr-x86_64_v3.tar.xz', 'proton-cachyos-11.0-20261015-slr-arm64.tar.xz'])).toEqual(['proton-cachyos-11.0-20261015-slr-x86_64.tar.xz'])
    expect(hit('em', ['proton-EM-10.0-37-HDR.tar.xz', 'proton-EM-10.0-37-HDR.sha256sum'])).toEqual(['proton-EM-10.0-37-HDR.tar.xz'])
  })
  const conf = (inner: string) => `"InstallConfigStore"\n{\n\t"Software"\n\t{\n\t\t"Valve"\n\t\t{\n\t\t\t"Steam"\n\t\t\t{\n\t\t\t\t"Accounts"\n\t\t\t\t{\n\t\t\t\t\t"me"\t\t{ "SteamID" "1" }\n\t\t\t\t}\n${inner}\t\t\t}\n\t\t}\n\t}\n\t"Music"\n\t{\n\t}\n}\n`
  const map = `\t\t\t\t"CompatToolMapping"\n\t\t\t\t{\n\t\t\t\t\t"10"\n\t\t\t\t\t{\n\t\t\t\t\t\t"name"\t\t"proton_9"\n\t\t\t\t\t\t"config"\t\t""\n\t\t\t\t\t\t"priority"\t\t"250"\n\t\t\t\t\t}\n\t\t\t\t\t"20"\n\t\t\t\t\t{\n\t\t\t\t\t\t"name"\t\t"proton_experimental"\n\t\t\t\t\t\t"config"\t\t""\n\t\t\t\t\t\t"priority"\t\t"250"\n\t\t\t\t\t}\n\t\t\t\t}\n`
  it('changes one game in Steam’s settings and nothing else', () => {
    const a = conf(map)
    const b = setSteamTool(a, '10', 'GE-Proton11-19-x86_64')
    expect(steamTool(b, '10')).toBe('GE-Proton11-19-x86_64'); expect(steamTool(b, '20')).toBe('proton_experimental')
    expect(setSteamTool(b, '10', '')).toBe(setSteamTool(a, '10', ''))
    expect(steamTool(setSteamTool(a, '30', 'x'), '30')).toBe('x')
    expect(setSteamTool(setSteamTool(a, '30', 'x'), '30', '')).toBe(a)
    const empty = conf('')
    expect(steamTool(setSteamTool(empty, '10', 'x'), '10')).toBe('x')
    expect(setSteamTool(empty, '10', 'x')).toContain('"Music"\n\t{\n\t}\n}')
    expect(() => setSteamTool('"Other"\n{\n}', '10', 'x')).toThrow(/nothing was changed/)
  })
})

describe('save database', () => {
  it('matches games by store id, name, edition and nickname', () => {
    const ix = buildIndex(`Ember Fall:\n  files:\n    "<base>/saves":\n      tags:\n        - save\n  steam:\n    id: 5\nEmberfall Old:\n  alias: Ember Fall\nMac Only:\n  files:\n    "<home>/Library/x":\n      when:\n        - os: mac\nNope:\n  steam:\n    id: 6\n`)
    expect(findGame(ix, { title: 'whatever', steamAppId: '5' })!.title).toBe('Ember Fall')
    expect(findGame(ix, { title: 'EMBER FALL™' })!.title).toBe('Ember Fall')
    expect(findGame(ix, { title: 'Ember Fall: Game of the Year Edition' })!.title).toBe('Ember Fall')
    expect(findGame(ix, { title: 'Emberfall Old' })!.title).toBe('Ember Fall')
    expect(findGame(ix, { title: 'constructor' })).toBeNull(); expect(findGame(ix, { title: 'Mac Only' })).toBeNull()
  })
})

it('sees what a setup installed', async () => {
  const { env, home } = await windowsPc()
  const all = await inventory(env)
  expect(all.map((e) => e.title)).toContain('Cinder Path')
  expect(all.find((e) => e.title === 'Pokéball Légende')!.dir).toBe(path.join(home, 'GOG/Pale'))
})
