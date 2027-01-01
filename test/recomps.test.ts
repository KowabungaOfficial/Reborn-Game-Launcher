import fs from 'node:fs/promises'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import list from '../recomps.json'
import type { Env } from '../src/main/env'
import { scanGameFolder } from '../src/main/exes'
import { Library } from '../src/main/library'
import { Medals } from '../src/main/medals'
import { belongsTo } from '../src/main/play'
import { Recomps, nameKey, readRows, savePlaces, stemOf } from '../src/main/recomps'
import { SaveEngine } from '../src/main/saves/engine'
import { writeBinary, type Entry } from '../src/main/shortcuts'
import { system } from '../src/shared/systems'
import { fakeEnv, fakeWindows, put, tmp } from './helpers'

const homes: string[] = []
const home = async () => { const d = await fs.realpath(await tmp()); homes.push(d); return d }
afterAll(async () => { for (const d of homes) await fs.rm(d, { recursive: true, force: true }) })
const nobody = async () => new Response('', { status: 404 })
const finder = (env: Env, o: Partial<ConstructorParameters<typeof Recomps>[0]> = {}) => new Recomps({ dir: path.join(env.home, '.launcher'), env, fetch: nobody, places: async () => ({}), ...o })
const pick = async (env: Env, dir: string) => finder(env).candidates(await scanGameFolder(dir, env.platform, () => false), () => false)
const at = (base: string, p: string) => path.relative(base, p).split(path.sep).join('/')

describe('The list of recompiled games', () => {
  it('is in order', () => {
    const rows = readRows(list)
    expect(rows.length).toBe(list.recomps.length)
    expect(rows.length).toBeGreaterThan(200)
    for (const r of list.recomps as any[]) if (r.console) expect(system(r.console), r.name).toBeTruthy()
    expect(new Set(rows.map((r) => r.repo.toLowerCase())).size).toBe(rows.length)
    for (const r of list.recomps as any[]) if (r.saves) expect(savePlaces(r.saves).length, r.name).toBeGreaterThanOrEqual(r.saves.length)
  })
  it('only takes places for saves that belong to a game', () => {
    expect(savePlaces(['{install}/saves', '{config}/Foo/save/'])).toEqual([{ p: '<base>/saves', t: 's' }, { p: '<winAppData>/Foo/save', t: 's' }, { p: '<xdgConfig>/Foo/save', t: 's' }])
    expect(savePlaces(['{home}', '{home}/../x', '/etc/passwd', '{config}/*', '{root}/x', 'C:\\x', '{install}/../../x'])).toEqual([])
  })
  it('reads names of files', () => {
    expect(stemOf('Takedawn-0.3.1-linux-x86_64.AppImage')).toBe('Takedawn')
    expect(stemOf('/a/Zelda64Recompiled.exe')).toBe('Zelda64Recompiled')
    expect(nameKey('Mario-Kart_7')).toBe(nameKey('mario kart 7'))
  })
  it('is renewed from the web, and kept', async () => {
    const env = fakeEnv(await home()), many = { recomps: [...list.recomps, { name: 'New One', repo: 'a/new-one', programs: ['BrandNewThing'] }] }
    const r = finder(env, { fetch: async () => new Response(JSON.stringify(many)) })
    expect(await r.program('/g/BrandNewThing')).toBeNull()
    expect(await r.refresh()).toBe(true)
    expect(await r.program('/g/BrandNewThing')).toMatchObject({ name: 'New One', repo: 'a/new-one' })
    const later = finder(env)
    await later.init()
    expect((await later.program('/g/BrandNewThing'))?.name).toBe('New One')
  })
})

describe('Which game is it?', () => {
  it('knows programs by their names', async () => {
    const env = fakeWindows(await home()), r = finder(env), who = async (...p: string[]) => (await r.program(path.join(env.home, ...p)))?.name
    expect(await who('x', 'Zelda64Recompiled.exe')).toBe('Zelda 64: Recompiled')
    expect(await who('x', 'UnleashedRecomp.exe')).toBe('Unleashed Recompiled')
    expect(await who('x', 'SomethingElseRecomp.exe')).toBe('Something Else Recomp')
    // Short and ordinary names only count in a folder that says the same.
    expect(await who('x', 'sm.exe')).toBeUndefined()
    expect(await who('Perfect_Dark-v1', 'pd.exe')).toBe('Perfect Dark')
    expect(await who('Nebula Photo', 'Nebula.exe')).toBeUndefined()
    expect(await who('x', 'Starship.exe')).toBeUndefined()
    await put(path.join(env.home, 'y', 'starship.o2r'), 'x')
    expect(await who('y', 'Starship.exe')).toBe('Starship')
    // Tools and setups aren't games.
    for (const t of ['N64Recomp.exe', 'RSPRecomp.exe', 'XenonRecomp.exe', 'RecompLauncher.exe', 'QuiverLauncher.exe', 'Zelda64Recompiled-Setup.exe']) expect(await who('x', t), t).toBeUndefined()
    for (const t of ['witcher3.exe', 'Halo.exe', 'launcher.exe', 'game.exe', 'Recompense.exe', 'recomp.exe', 'Recompiled.exe']) expect(await who('x', t), t).toBeUndefined()
  })
  it('reads recomplauncher.json, and takes the program for this system', async () => {
    const h = await home(), dir = path.join(h, 'Games', 'some-folder')
    await put(path.join(dir, 'recomplauncher.json'), '\uFEFF' + JSON.stringify({ name: 'Banjo Recomp', repo: 'BanjoRecomp/BanjoRecomp', start: { program: ['../evil.exe', 'run.bat', 'bin/game.exe', 'game.AppImage'] }, saves: ['{data}/saves', '{home}/..'] }))
    await put(path.join(dir, 'bin', 'game.exe'), 'x')
    await put(path.join(dir, 'game-1.2.AppImage'), 'x')
    const w = await finder(fakeWindows(h)).identify(dir, [path.join(dir, 'bin', 'game.exe')]), l = await finder(fakeEnv(h)).identify(dir, [])
    expect(w).toMatchObject({ name: 'Banjo Recomp', game: 'Banjo-Kazooie', system: 'n64', repo: 'BanjoRecomp/BanjoRecomp', dir, saves: ['{data}/saves'] })
    expect(at(dir, w!.exe!)).toBe('bin/game.exe')
    expect(at(dir, l!.exe!)).toBe('game-1.2.AppImage')
  })
  it('doesn’t stumble over a broken one', async () => {
    const h = await home(), dir = path.join(h, 'g')
    await put(path.join(dir, 'recomplauncher.json'), '{ nope')
    await put(path.join(dir, 'BanjoRecompiled.exe'), 'x')
    expect((await finder(fakeWindows(h)).identify(dir, [path.join(dir, 'BanjoRecompiled.exe')]))?.name).toBe('Banjo: Recompiled')
  })
})

describe('Importing a folder', () => {
  it('names the games and picks their programs', async () => {
    const h = await home(), g = path.join(h, 'Games')
    await put(path.join(g, 'zelda-v1.2', 'Zelda64Recompiled', 'Zelda64Recompiled.exe'), 'x')
    await put(path.join(g, 'zelda-v1.2', 'Zelda64Recompiled', 'crashreport.exe'), 'x')
    await put(path.join(g, 'fuzzy', 'Game.exe'), 'x')
    await put(path.join(g, 'DustRecompiled', 'dust.exe'), 'x')
    const rows = await pick(fakeWindows(h), g)
    expect(rows.map((r) => [r.title, at(g, r.dir), r.exes[0]!.label, !!r.recomp])).toEqual([['Dust Recompiled', 'DustRecompiled', 'dust.exe', true], ['fuzzy', 'fuzzy', 'Game.exe', false], ['Zelda 64: Recompiled', 'zelda-v1.2/Zelda64Recompiled', 'Zelda64Recompiled.exe', true]])
    expect(rows[2]).toMatchObject({ recomp: { game: 'The Legend of Zelda: Majora’s Mask'.replace('’', "'"), system: 'n64' } })
    expect(rows[2]!.exes.map((e) => e.likely)).toEqual([true, false])
    expect(rows[0]!.recomp!.game).toBe('Dust')
    await put(path.join(h, 'x', 'Recomp', 'recomp.exe'), 'x')
    await put(path.join(h, 'x', 'FoxRecomp', 'recomp.exe'), 'x')
    expect((await pick(fakeWindows(h), path.join(h, 'x'))).map((r) => [r.title, !!r.recomp])).toEqual([['Fox Recomp', true], ['Recomp', false]])
  })
  it('opens up a folder with many of them, and the folder of another launcher', async () => {
    const h = await home(), a = path.join(h, 'Applications'), q = path.join(h, 'N64RecompLauncher')
    for (const f of ['Zelda64Recompiled-v1.2.AppImage', 'BanjoRecompiled.AppImage', 'Krita.AppImage']) await put(path.join(a, f), 'x')
    const rows = await pick(fakeEnv(h), a)
    expect(rows.map((r) => [r.title, r.alone, r.exes.length])).toEqual(expect.arrayContaining([['Banjo: Recompiled', true, 1], ['Zelda 64: Recompiled', true, 1], ['Applications', undefined, 1]]))
    await put(path.join(q, 'N64RecompLauncher.exe'), 'x')
    for (const d of ['Banjo', 'Goemon']) await put(path.join(q, 'Apps', d, `${d === 'Banjo' ? 'BanjoRecompiled' : 'Goemon64Recompiled'}.exe`), 'x')
    const there = await pick(fakeWindows(h), q)
    expect(there.map((r) => [r.title, r.alone]).sort()).toEqual([['Banjo: Recompiled', undefined], ['Goemon 64: Recompiled', undefined]])
    expect(at(q, there.find((r) => /Banjo/.test(r.title))!.dir)).toBe('Apps/Banjo')
  })
  it('two AppImages in one folder are two games, and each only counts its own program', async () => {
    const h = await home(), a = path.join(h, 'Applications'), env = fakeEnv(h), lib = new Library(path.join(h, '.l'), env), exe = (n: string) => path.join(a, n)
    await put(exe('A.AppImage'), 'x'); await put(exe('B.AppImage'), 'x')
    const ids = await lib.addPicks([{ dir: a, title: 'A', exe: exe('A.AppImage') }, { dir: a, title: 'B', exe: exe('B.AppImage') }], 'manual')
    expect(new Set(ids).size).toBe(2)
    expect(lib.hasDir(a)).toBe(false)
    expect(lib.hasProgram(exe('A.AppImage'))).toBe(true)
    const g = lib.games.get(ids[0]!)!
    expect(belongsTo({ pid: 1, name: 'B.AppImage', exe: exe('B.AppImage'), extra: '\0' + exe('B.AppImage') }, g, env, new Set())).toBe(false)
    expect(belongsTo({ pid: 1, name: 'A.AppImage', exe: exe('A.AppImage'), extra: '\0' + exe('A.AppImage') }, g, env, new Set())).toBe(true)
  })
})

describe('Finding them on the whole PC', () => {
  it('reads what the other launchers have, and looks into the usual folders', async () => {
    const h = await home(), env = fakeWindows(h), drive = path.join(h, 'D'), lib = path.join(h, 'Recomp Library')
    await put(path.join(lib, 'sonic', 'start-me.exe'), 'x')
    await put(path.join(env.appData, 'com.recomplauncher.app', 'library.json'), JSON.stringify({ installed: { a: { name: 'Sonic Unleashed', game: 'Sonic Unleashed', repo: 'hedge-dev/UnleashedRecomp', path: path.join(lib, 'sonic'), exe: 'start-me.exe', played_secs: 5400, last_played: 1_700_000_000 }, gone: { name: 'Gone', path: path.join(lib, 'gone'), exe: 'x.exe' } }, settings: {} }))
    const q = path.join(env.localAppData, 'QuiverLauncher')
    await put(path.join(q, 'apps.json'), JSON.stringify({ apps: [{ name: 'Ship of Harkinian', repository: 'HarbourMasters/Shipwright', folderName: 'SoH' }, { name: 'Some Tool', repository: 'x/tool', folderName: 'Tool' }] }))
    await put(path.join(q, 'Apps', 'SoH', 'soh.exe'), 'x'); await put(path.join(q, 'Apps', 'Tool', 'tool.exe'), 'x')
    await put(path.join(drive, 'Games', 'MarioKart64Recompiled-v1', 'MarioKart64Recompiled.exe'), 'x')
    await put(path.join(drive, 'Games', 'Normal Game', 'normal.exe'), 'x')
    await put(path.join(h, 'Downloads', 'GoldenRecomp', 'GoldenRecomp.exe'), 'x')
    await put(path.join(h, 'Downloads', 'N64Recomp', 'N64Recomp.exe'), 'x')
    const all = await finder(env, { places: async () => ({ drives: [drive] }) }).scan(), by = Object.fromEntries(all.map((g) => [g.title, g]))
    expect(Object.keys(by).sort()).toEqual(['GoldenRecomp', 'Mario Kart 64: Recompiled', 'Ship of Harkinian', 'Unleashed Recompiled'])
    expect(by['Unleashed Recompiled']).toMatchObject({ source: 'recomp', sourceId: 'hedge-dev/unleashedrecomp', playedMinutes: 90, lastPlayed: 1_700_000_000_000, recomp: { game: 'Sonic Unleashed', system: 'xbox360' } })
    expect(by['Ship of Harkinian']!.recomp!.game).toBe('The Legend of Zelda: Ocarina of Time')
  })
  it('finds Steam’s shortcuts, AppImages and Flatpaks on Linux', async () => {
    const h = await home(), env = fakeEnv(h), steam = path.join(env.xdgData, 'Steam'), dir = path.join(h, 'stuff', 'sf')
    await put(path.join(steam, 'steamapps', 'libraryfolders.vdf'), '"libraryfolders"\n{\n}\n')
    await put(path.join(dir, 'Starfox64Recompiled'), 'x')
    const cut = (name: string, exe: string): Entry[] => [['AppName', name], ['Exe', `"${exe}"`], ['LaunchOptions', '']]
    await fs.mkdir(path.join(steam, 'userdata', '1', 'config'), { recursive: true })
    await put(path.join(h, 'mine', 'launcher'), 'x')
    await fs.writeFile(path.join(steam, 'userdata', '1', 'config', 'shortcuts.vdf'), writeBinary([['shortcuts', [['0', cut('Fox', path.join(dir, 'Starfox64Recompiled'))], ['1', cut('Zelda Recomp', path.join(h, 'mine', 'launcher'))], ['2', cut('Firefox', '/usr/bin/env')]]]]))
    await put(path.join(h, 'AppImages', 'BM64Recompiled-x86_64.AppImage'), 'x')
    await put(path.join(h, 'apps', 'BMHeroRecompiled.AppImage'), 'x')
    await put(path.join(env.xdgData, 'applications', 'bm.desktop'), `[Desktop Entry]\nName=BM\nExec="${path.join(h, 'apps', 'BMHeroRecompiled.AppImage')}" %U\n`)
    await put(path.join(env.xdgData, 'flatpak', 'exports', 'share', 'applications', 'io.github.hedge_dev.unleashedrecomp.desktop'), '[Desktop Entry]\nName=Unleashed Recompiled\n')
    const all = await finder(env, { mine: (e) => e === path.join(h, 'mine', 'launcher') }).scan(), by = Object.fromEntries(all.map((g) => [g.title, g]))
    expect(Object.keys(by).sort()).toEqual(['Bomberman 64: Recompiled', 'Bomberman Hero: Recompiled', 'Starfox 64: Recompiled', 'Unleashed Recompiled'])
    expect(by['Unleashed Recompiled']).toMatchObject({ launch: { exe: '/usr/bin/flatpak', argv: ['run', 'io.github.hedge_dev.unleashedrecomp'] }, installDir: path.join(h, '.var/app/io.github.hedge_dev.unleashedrecomp') })
    expect(by['Unleashed Recompiled']!.recomp!.saves).toContain('{install}/config/UnleashedRecomp/save')
  })
  it('brings them into the library once, and leaves those alone that are there', async () => {
    const h = await home(), env = fakeWindows(h), r = finder(env), lib = new Library(path.join(h, '.l'), env, [r.store(() => [])]), dl = path.join(h, 'Downloads')
    for (const n of ['BanjoRecompiled', 'Zelda64Recompiled']) await put(path.join(dl, n, `${n}.exe`), 'x')
    await lib.addPicks([{ dir: path.join(dl, 'BanjoRecompiled'), title: 'My Banjo', exe: path.join(dl, 'BanjoRecompiled', 'BanjoRecompiled.exe') }])
    const { views } = await lib.detect([])
    expect(views.find((v) => v.id === 'recomp')).toMatchObject({ name: 'Recompiled games', found: true, count: 1 })
    expect((await lib.scan(['recomp'])).added).toBe(1)
    expect((await lib.scan(['recomp'])).added).toBe(0)
    expect([...lib.games.values()].map((g) => [g.source, g.title, !!g.missing])).toEqual([['folder', 'My Banjo', false], ['recomp', 'Zelda 64: Recompiled', false]])
    await fs.rm(path.join(dl, 'Zelda64Recompiled'), { recursive: true })
    await lib.scan(['recomp'])
    expect(lib.games.get('recomp:zelda64recomp/zelda64recomp')?.missing).toBe(true)
    const again = new Library(path.join(h, '.l'), env)
    await again.load()
    expect(again.games.size).toBe(2)
  })
})

describe('What a recompiled game brings along', () => {
  it('its saves, on both systems', async () => {
    const h = await home(), saves = ['{local}/BanjoRecompiled/saves', '{config}/BanjoRecompiled/saves', '{install}/saves']
    for (const env of [fakeWindows(h), fakeEnv(h)]) {
      const where = path.join(env.platform === 'win32' ? env.localAppData : env.xdgConfig, 'BanjoRecompiled', 'saves')
      await put(path.join(where, 'banjo.bin'), 'save')
      const e = new SaveEngine({ dir: path.join(h, env.platform), env, device: { id: 'a', name: 'A' }, lookup: () => ({ title: 'Banjo', registry: [], files: savePlaces(saves) }), keep: () => 5, cloudCopies: () => true, includeConfig: () => false, changed() {} } as any)
      await e.init()
      const found = await e.locations({ id: 'recomp:x', title: 'Banjo: Recompiled', source: 'recomp', sourceId: 'x', installDir: path.join(h, 'g') })
      expect(found.filter((x) => x.files).map((x) => x.path)).toEqual([where])
    }
  })
  it('its achievements, when its makers wrote them down', async () => {
    const h = await home(), dir = path.join(h, 'g'), env = fakeEnv(h), m = new Medals({ dir: path.join(h, 'medals'), device: { id: 'a', name: 'A' }, fetch: nobody, env, changed() {}, wanted: () => false, recomps: () => true, steam: () => undefined, windows: async () => null, emulator: () => undefined, retro: { on: () => false }, ears: { on: () => false, player: () => '' }, galaxy: {}, prefix: async () => undefined, atGog() {}, unlocked() {} } as any)
    await put(path.join(dir, 'recomplauncher.json'), JSON.stringify({ name: 'X', achievements: [{ id: 'first', title: 'First Steps', description: 'Begin', event: 'start', points: 10 }] }))
    await m.init()
    const g = { id: 'recomp:x', source: 'recomp', sourceId: 'x', title: 'X', installDir: dir, launch: { kind: 'exe', exe: path.join(dir, 'x') }, addedAt: 0, trackedMinutes: 0 } as any
    expect((await m.of(g))?.items.map((t) => [t.id, t.name, t.points, t.done])).toEqual([['first', 'First Steps', 10, false]])
  })
})
