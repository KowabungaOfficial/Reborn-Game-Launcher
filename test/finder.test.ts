import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { engineNames, findSaves, MAYBE, SURE } from '../src/main/saves/finder'
import { locate, type SaveSubject } from '../src/main/saves/locate'
import { fakeWindows, folderCloud, pc as launcherOn, tmp } from './helpers'

const put = async (f: string, text = 'x', at?: number) => { await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f, text); if (at) await fs.utimes(f, new Date(at), new Date(at)) }
const pc = async () => { const root = await tmp(), env = { ...fakeWindows(root), platform: 'win32' } as ReturnType<typeof fakeWindows>; return { root, env } }
const subject = (title: string, installDir: string): SaveSubject => ({ title, source: 'folder', sourceId: title, installDir })
const HOUR = 3600_000

describe('saves that nobody has listed', () => {
  it('are found by the game’s name, whole folder and all', async () => {
    const { env, root } = await pc(), game = path.join(root, 'Games', 'Copper Sky'), since = Date.now() - 1000, old = Date.now() - HOUR
    const home = path.join(env.localLow, 'Tiny Works', 'Copper Sky')
    await put(path.join(home, 'slot0.json')); await put(path.join(home, 'slot1.json'), 'y', old); await put(path.join(home, 'Player.log')); await put(path.join(home, 'Unity', 'abc', 'Analytics', 'values'))
    await put(path.join(env.localAppData, 'Google', 'Chrome', 'User Data', 'Default', 'Preferences')); await put(path.join(env.appData, 'discord', 'settings.json')); await put(path.join(env.appData, 'Notes', 'state.json'))
    await put(path.join(game, 'Copper.exe'), 'MZ'); await put(path.join(game, 'assets.dat'))
    const r = await findSaves({ g: subject('Copper Sky', game), env, since, names: [], others: ['Moon Harbor'] })
    expect(r.map((x) => x.path)).toEqual([home]); expect(r[0]!.score).toBeGreaterThanOrEqual(SURE)
    // The logs next to them don't belong to the save.
    const l = await locate({ ...subject('Copper Sky', game), savePaths: [home], savesFound: [home] }, null, env, { includeConfig: false })
    expect(l.files.map((f) => f.name)).toEqual(['winLocalLow/Tiny Works/Copper Sky/slot0.json', 'winLocalLow/Tiny Works/Copper Sky/slot1.json']); expect(l.places).toMatchObject([{ path: home, found: true, files: 2 }])
  })
  it('are found next to an Unreal game’s settings', async () => {
    const { env, root } = await pc(), at = path.join(env.localAppData, 'HK_Project', 'Saved')
    await put(path.join(at, 'SaveGames', 'Slot1.sav')); await put(path.join(at, 'Config', 'Windows', 'GameUserSettings.ini')); await put(path.join(at, 'Logs', 'HK.log'))
    const r = await findSaves({ g: subject('Harbor King', path.join(root, 'g')), env, since: Date.now() - 1000, names: ['HK_Project'], others: [] })
    expect(r.map((x) => x.path)).toEqual([path.join(at, 'SaveGames')])
  })
  it('are found in the game’s own folder, as all files that are called alike', async () => {
    const { env, root } = await pc(), game = path.join(root, 'Old Hero')
    await put(path.join(game, 'SAVEGAM1.DSG')); await put(path.join(game, 'SAVEGAM2.DSG'), 'x', Date.now() - HOUR); await put(path.join(game, 'HERO.EXE')); await put(path.join(game, 'LEVELS.DAT')); await put(path.join(game, 'hero.log'))
    const r = await findSaves({ g: subject('Old Hero', game), env, since: Date.now() - 1000, names: [], others: [] }), p = path.join(game, 'SAVEGAM*.DSG')
    expect(r.map((x) => x.path)).toEqual([p])
    const l = await locate({ ...subject('Old Hero', game), savePaths: [p], savesFound: [p] }, null, env, { includeConfig: false })
    expect(l.files.map((f) => f.name)).toEqual(['game/SAVEGAM1.DSG', 'game/SAVEGAM2.DSG']); expect(l.places).toEqual([{ path: p, custom: true, found: true, files: 2, size: 2 }])
  })
  it('are never the launcher’s own folders, wherever those are', async () => {
    const { env, root } = await pc(), data = path.join(env.home, 'Launcher', 'data'), at = path.join(data, 'prefixes', 'manual_Copper_Sky')
    await put(path.join(at, 'state.json')); await put(path.join(at, 'version'))
    const go = (away?: string[]) => findSaves({ g: subject('Copper Sky', path.join(root, 'g')), env, since: Date.now() - 1000, names: [], others: [], away })
    expect((await go()).length).toBe(1); expect(await go([data])).toEqual([])
  })
  it('aren’t those of another game, or what the person took off', async () => {
    const { env, root } = await pc(), g = subject('Copper Sky', path.join(root, 'g')), since = Date.now() - 1000
    await put(path.join(env.documents, 'My Games', 'Moon Harbor', 'save1.sav')); await put(path.join(env.documents, 'My Games', 'Copper Sky', 'save1.sav'))
    const at = path.join(env.documents, 'My Games', 'Copper Sky'), look = (not: string[]) => findSaves({ g, env, since, names: [], others: ['Moon Harbor'], not })
    expect((await look([])).map((x) => x.path)).toEqual([at]); expect(await look([at])).toEqual([])
  })
  it('count when something uncertain is written to again', async () => {
    const { env, root } = await pc(), g = subject('Copper Sky', path.join(root, 'g')), f = path.join(env.appData, 'Copper Sky', 'data.bin')
    await fs.mkdir(path.dirname(f), { recursive: true }); await put(f)
    const o = { g, env, since: Date.now() - 1000, names: [], others: [] }, first = await findSaves(o)
    expect(first).toHaveLength(1); expect(first[0]!.score).toBeGreaterThanOrEqual(MAYBE); expect(first[0]!.score).toBeLessThan(SURE)
    const again = await findSaves({ ...o, hints: { [first[0]!.path]: first[0]!.score } })
    expect(again[0]!.score).toBeGreaterThanOrEqual(SURE)
  })
  it('know the names that engines use', async () => {
    const dir = await tmp()
    await put(path.join(dir, 'Sky', 'sky.exe')); await put(path.join(dir, 'Sky', 'sky_Data', 'app.info'), 'Tiny Works\nCopper Sky\n')
    expect(await engineNames(path.join(dir, 'Sky'), [path.join(dir, 'Sky', 'sky.exe')])).toEqual({ names: ['Sky', 'sky', 'Copper Sky'], keys: ['HKEY_CURRENT_USER\\Software\\Tiny Works\\Copper Sky'] })
    expect((await engineNames('/g/King', ['/g/King/HK/Binaries/Win64/HK-Win64-Shipping.exe', '/g/King/Launcher.exe'])).names).toEqual(['King'])
    expect((await engineNames('/g/King', ['/g/King/Harbor/Binaries/Win64/Harbor-Win64-Shipping.exe'])).names).toEqual(['King', 'Harbor'])
  })
})

describe('another PC', () => {
  it('knows from the cloud where the saves are', async () => {
    const { engineAt } = await two(), a = await engineAt('One'), home = path.join(a.env.localLow, 'Tiny Works', 'Copper Sky')
    await put(path.join(home, 'slot0.json'), 'first')
    const g = { ...subject('Copper Sky', path.join(a.root, 'g')), id: 'folder:sky', savePaths: [home], savesFound: [home] }
    expect(await a.engine.backup(g, 'after-play')).toMatchObject({ made: true, uploaded: true })
    const b = await engineAt('Two'), h = { ...subject('Copper Sky', path.join(b.root, 'g')), id: 'folder:sky' }
    await b.engine.refreshAll()
    const there = path.join(b.env.localLow, 'Tiny Works', 'Copper Sky')
    expect(await b.engine.placesFrom(h)).toEqual([there])
    expect(await b.engine.prepare({ ...h, savePaths: [there], savesFound: [there] })).toMatchObject({ action: 'fetched' })
    expect(await fs.readFile(path.join(there, 'slot0.json'), 'utf8')).toBe('first')
  })
})
async function two() {
  const cloud = await tmp()
  return { async engineAt(name: string) { const { env, root } = await pc(), engine = await launcherOn(name, root, env, { entry: null }); await engine.setCloud(folderCloud(cloud), true); return { env, root, engine } } }
}
