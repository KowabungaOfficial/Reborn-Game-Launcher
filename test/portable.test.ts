import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { followMove, isPortable, movedBase, pcName, portableDirs, settleIn } from '../src/main/portable'
import { SaveEngine, type EngineGame } from '../src/main/saves/engine'
import { fakeEnv, folderCloud, put, read, tmp } from './helpers'

describe('the portable version', () => {
  it('knows it by portable.txt, and keeps every PC apart', async () => {
    const dir = await tmp()
    expect(isPortable(dir)).toBe(false)
    await put(path.join(dir, 'portable.txt'), 'x')
    expect(isPortable(dir)).toBe(true)
    const a = pcName('DESKTOP-1', 'José', 'win32'), b = pcName('DESKTOP-2', 'José', 'win32')
    expect(a).toMatch(/^DESKTOP-1-Jose-[0-9a-f]{6}$/); expect(a).not.toBe(b); expect(pcName('机器', '人', 'linux')).toMatch(/^pc-[0-9a-f]{6}$/)
    expect(portableDirs(dir, a)).toEqual({ dataDir: path.join(dir, 'data'), pcDir: path.join(dir, 'data/pc', a) })
    expect(await fs.readdir(path.join(dir, 'data/pc', a))).toEqual([])
  })

  it('sees what differs between two places', () => {
    expect(movedBase('E:\\Tools\\Launcher', 'F:\\Tools\\Launcher', true)).toEqual(['E:\\', 'F:\\'])
    expect(movedBase('C:\\Users\\J\\Downloads\\Launcher', 'E:\\Launcher', true)).toEqual(['C:\\Users\\J\\Downloads', 'E:\\'])
    expect(movedBase('/run/media/joe/STICK/Launcher', '/run/media/deck/STICK/Launcher', false)).toEqual(['/run/media/joe', '/run/media/deck'])
    expect(movedBase('E:\\Launcher', 'e:\\launcher', true)).toBeNull()
  })

  it('follows a stick to another drive letter, and leaves the PC’s own games alone', async () => {
    const dir = await tmp(), f = path.join(dir, 'library.json'), e = path.join(dir, 'emulators.json')
    await put(f, JSON.stringify({ games: [
      { id: 'folder:e:\\games\\a', installDir: 'E:\\Games\\A', launch: { kind: 'exe', exe: 'E:\\Games\\A\\a.exe', args: '-x' } },
      { id: 'steam:1', installDir: 'E:\\SteamLibrary\\B' }, // another drive had E: before; its games aren't on the stick
      { id: 'c', installDir: 'C:\\Games\\C' },
      { id: 'emulator:snes/x', emu: { rom: 'E:/ROMs/snes/x.sfc', discs: ['E:\\ROMs\\1.cue'], player: 'retroarch@E:\\Emulators\\RetroArch\\retroarch.exe#snes9x' } },
    ] }))
    await put(e, JSON.stringify({ folders: ['E:\\ROMs'], assign: { 'E:\\ROMs\\Discs': 'saturn' }, defaults: { snes: 'retroarch@E:\\Emulators\\RetroArch\\retroarch.exe#snes9x' } }))
    const stick = ['Games\\A', 'Games\\A\\a.exe', 'ROMs', 'ROMs\\Discs', 'ROMs\\1.cue', 'ROMs/snes/x.sfc', 'Emulators\\RetroArch\\retroarch.exe'].map((x) => `F:\\${x}`)
    expect(followMove([f, e, path.join(dir, 'none.json')], 'E:\\Launcher', 'F:\\Launcher', true, (p) => stick.includes(p) || p.startsWith('C:'))).toBe(7)
    const { games } = JSON.parse((await read(f))!)
    expect(games[0]).toEqual({ id: 'folder:e:\\games\\a', installDir: 'F:\\Games\\A', launch: { kind: 'exe', exe: 'F:\\Games\\A\\a.exe', args: '-x' } })
    expect([games[1].installDir, games[2].installDir]).toEqual(['E:\\SteamLibrary\\B', 'C:\\Games\\C'])
    expect(games[3].emu).toEqual({ rom: 'F:\\ROMs/snes/x.sfc', discs: ['F:\\ROMs\\1.cue'], player: 'retroarch@F:\\Emulators\\RetroArch\\retroarch.exe#snes9x' })
    expect(JSON.parse((await read(e))!)).toEqual({ folders: ['F:\\ROMs'], assign: { 'F:\\ROMs\\Discs': 'saturn' }, defaults: { snes: 'retroarch@F:\\Emulators\\RetroArch\\retroarch.exe#snes9x' } })
  })

  it('doesn’t touch paths that still work when the folder was only copied', async () => {
    const dir = await tmp(), f = path.join(dir, 'l.json'), text = JSON.stringify({ a: 'D:\\Games\\A' })
    await put(f, text)
    expect(followMove([f], 'D:\\Launcher', 'E:\\Launcher', true, () => true)).toBe(0)
    expect(await read(f)).toBe(text)
  })

  it('remembers where it was', async () => {
    const root = await tmp(), a = path.join(root, 'one/Launcher'), b = path.join(root, 'two/Launcher')
    await put(path.join(a, 'data/library.json'), JSON.stringify({ games: [{ installDir: path.join(root, 'one/Game') }] })); await put(path.join(root, 'one/Game/x'), '')
    const pc = (d: string) => path.join(d, 'data/pc/me')
    await fs.mkdir(pc(a), { recursive: true })
    expect(settleIn(path.join(a, 'data'), pc(a), a, false)).toBe(0)
    await fs.rename(path.join(root, 'one'), path.join(root, 'two'))
    expect(settleIn(path.join(b, 'data'), pc(b), b, false)).toBe(1)
    expect(JSON.parse((await read(path.join(b, 'data/library.json')))!).games[0].installDir).toBe(path.join(root, 'two/Game'))
    expect(settleIn(path.join(b, 'data'), pc(b), b, false)).toBe(0)
  })
})

describe('saves of a portable launcher on two PCs', () => {
  async function stick() {
    const dir = await tmp(), cloud = await tmp()
    /** Plugged into a PC: the same data folder, but this PC's own home and sync state. */
    return { dir, on: async (name: string, home: string) => {
      const pcDir = path.join(dir, 'pc', name)
      const engine = new SaveEngine({ dir, pcDir, env: fakeEnv(home), device: { id: name, name }, lookup: () => null, keep: () => 15, includeConfig: () => false, changed() {} })
      await engine.init(); await engine.setCloud(folderCloud(cloud), false)
      const file = path.join(home, 'Game/save/1.sav'), g: EngineGame = { id: 'manual:g', title: 'Game', source: 'manual', sourceId: 'g', installDir: path.join(home, 'Game'), savePaths: [path.join(home, 'Game/save')] }
      return { engine, file, g }
    } }
  }

  it('doesn’t take the first PC’s word for saves the second one doesn’t have', async () => {
    const s = await stick(), home = await tmp(), work = await tmp()
    let a = await s.on('home', home)
    await put(a.file, 'level 5')
    expect(await a.engine.backup(a.g, 'after-play')).toMatchObject({ uploaded: true })
    const b = await s.on('work', work)
    await fs.mkdir(path.dirname(b.file), { recursive: true })
    expect(await b.engine.prepare(b.g)).toMatchObject({ action: 'fetched', from: 'home' })
    expect(await read(b.file)).toBe('level 5')
    await put(b.file, 'level 6', Date.now() + 5000)
    expect(await b.engine.backup(b.g, 'after-play')).toMatchObject({ uploaded: true, conflict: false })
    a = await s.on('home', home) // back home: its own state was kept
    expect(await a.engine.prepare(a.g)).toMatchObject({ action: 'fetched', from: 'work' })
    expect(await read(a.file)).toBe('level 6')
  })

  it('doesn’t ask when a save on the stick is only behind', async () => {
    const s = await stick(), home = await tmp(), a = await s.on('home', home)
    await put(a.file, 'level 1', Date.now() - 9000); await a.engine.backup(a.g, 'after-play')
    await put(a.file, 'level 2', Date.now() - 5000); await a.engine.backup(a.g, 'after-play')
    // A PC that never saw this launcher, with the older save that is in the cloud's history as well.
    const w = await tmp(), b = await s.on('work', w)
    await put(b.file, 'level 1')
    expect(await b.engine.prepare(b.g)).toMatchObject({ action: 'fetched' })
    expect(await read(b.file)).toBe('level 2')
    // One that the cloud has never seen is still a question.
    const x = await tmp(), c = await s.on('third', x)
    await put(c.file, 'something else')
    expect(await c.engine.prepare(c.g)).toMatchObject({ action: 'conflict' })
  })
})
