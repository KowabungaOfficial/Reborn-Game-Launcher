import fs from 'node:fs/promises'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { findEmulators, launchSpec, playersFor } from '../src/main/emu/apps'
import { BoxArt, parseArcade } from '../src/main/emu/art'
import { titleIdOf } from '../src/main/emu/disc'
import { Emulators } from '../src/main/emu'
import { cleanName, scanRoms, type Rom } from '../src/main/emu/scan'
import { saveNameOf } from '../src/main/emu/saves'
import type { Env } from '../src/main/env'
import { Library } from '../src/main/library'
import { needsProton } from '../src/main/play'
import { SaveEngine, type EngineGame } from '../src/main/saves/engine'
import type { EmuGame, Game } from '../src/shared/types'
import { systemOfFolder } from '../src/shared/systems'
import { fakeEnv, fakeWindows, folderCloud, put, read, tmp } from './helpers'
import { collection, ncsd, nsp, ps2, rvz, write, xiso } from './roms'

const ARCADE = parseArcade(`<datafile><game isbios="yes" name="neogeo" sourcefile="x"><description>Neo Geo</description></game>
<game name="sf2" sourcefile="capcom/d.cpp"><description>Street Fighter II: The World Warrior (World 910522)</description></game>
<game name="sf2ce" romof="sf2"><description>Street Fighter II&apos; - Champion Edition (World 920313)</description></game>
<game name="mslug" romof="neogeo"><description>Metal Slug - Super Vehicle-001</description></game></datafile>`)

describe('names', () => {
  it.each([
    ['Legend of Zelda, The - A Link to the Past (USA) (Rev 1) [!]', 'The Legend of Zelda: A Link to the Past', 'USA, Rev 1, !', undefined],
    ['Final Fantasy VII (USA) (Disc 2)', 'Final Fantasy VII', 'USA', 2],
    ['Metal_Gear_Solid_CD1', 'Metal Gear Solid', '', 1],
    ['SLUS_203.12.Final Fantasy X', 'Final Fantasy X', '', undefined],
    ['Dr. Mario (World)', 'Dr. Mario', 'World', undefined],
    ['Riven - The Sequel to Myst (USA) (Disc 1 of 5)', 'Riven: The Sequel to Myst', 'USA', 1],
    ['WarioWare, Inc. - Mega Microgames! (USA)', 'WarioWare, Inc.: Mega Microgames!', 'USA', undefined],
    ['F-Zero (USA)', 'F-Zero', 'USA', undefined],
    ['1942', '1942', '', undefined],
  ])('%s', (name, title, tags, disc) => expect(cleanName(name)).toEqual({ title, tags, disc }))
  it('knows folder names', () => {
    expect(['PS2', 'Sony - PlayStation 2', 'PlayStation 2 ROMs', 'GameCube', 'Nintendo - Super Nintendo Entertainment System', 'Mega Drive', 'n3ds', 'Games', 'My Stuff'].map(systemOfFolder)).toEqual(['ps2', 'ps2', 'ps2', 'gc', 'snes', 'genesis', '3ds', undefined, undefined])
  })
  it('keeps regions apart, but not two names for the same version', () => {
    expect(saveNameOf('Zelda', 'USA')).toBe(saveNameOf('Zelda', 'World, En,Fr,De'))
    expect(saveNameOf('Zelda', 'USA')).not.toBe(saveNameOf('Zelda', 'Japan'))
    expect(saveNameOf('Zelda', 'USA, Rev 1')).not.toBe(saveNameOf('Zelda', 'USA'))
  })
})

describe('scanning ROM folders', () => {
  let root: string, roms: Rom[]
  const of = (s: string) => roms.filter((r) => r.system === s).map((r) => `${r.title}${r.extra ? ' *' : ''}`)
  beforeAll(async () => { root = path.join(await tmp(), 'My ROMs'); collection(root); roms = (await scanRoms([root], { arcade: ARCADE })).roms })

  it('sorts them by console, by folder or by a look inside', () => {
    expect(of('snes')).toEqual(['Chrono Trigger', 'Star Fox', 'Star Fox *', 'Super Metroid', 'The Legend of Zelda: A Link to the Past', 'The Legend of Zelda: A Link to the Past *'])
    expect(of('gba')).toEqual(['Golden Sun', 'Metroid Fusion'])
    expect(of('ps1')).toEqual(['Castlevania: Symphony of the Night', 'Final Fantasy VII'])
    expect(of('ps2')).toEqual(['Final Fantasy X', 'Okami', 'Persona 4'])
    expect(of('gc')).toEqual(['Metroid Prime', 'Super Smash Bros. Melee', 'Wind Waker'])
    expect(of('wii')).toEqual(['Super Mario Galaxy']) // in the GameCube folder, as in many Dolphin folders
    expect([of('psp'), of('xbox'), of('xbox360')]).toEqual([['Crisis Core'], ['Halo 2'], ['Fable II']])
    expect(of('dreamcast')).toEqual(['Crazy Taxi', 'Sonic Adventure'])
    expect([of('ps3'), of('wiiu')]).toEqual([["Demon's Souls"], ['The Wind Waker HD']])
    expect(of('switch')).toEqual(['Celeste', 'Hades']) // no updates, no add-ons
    expect([of('3ds'), of('n64'), of('genesis')]).toEqual([['Pokemon X'], ['Super Mario 64'], ['Sonic The Hedgehog']])
    expect(of('arcade')).toEqual(['Metal Slug: Super Vehicle-001', 'Street Fighter II: The World Warrior', "Street Fighter II': Champion Edition"])
  })
  it('joins discs and leaves out tracks, BIOS files and saves', () => {
    const ff = roms.find((r) => r.title === 'Final Fantasy VII')!
    expect(ff.discs!.map((d) => path.basename(d))).toEqual([1, 2, 3].map((n) => `Final Fantasy VII (USA) (Disc ${n}).cue`))
    expect(roms.some((r) => /track|scph|bios|\.srm|\.png|readme|notes/i.test(r.rom))).toBe(false)
  })
  it('asks about discs that don’t say what they are', async () => {
    const r = await scanRoms([root])
    expect(r.unsure).toEqual([{ dir: path.join(root, 'Discs'), count: 1, examples: ['Mystery.chd'] }])
    const said = await scanRoms([root], { assign: { [path.join(root, 'Discs')]: 'saturn' } })
    expect(said.unsure).toEqual([])
    expect(said.roms.find((x) => x.title === 'Mystery')?.system).toBe('saturn')
    expect(said.roms.find((x) => x.title === 'Halo 2')?.system).toBe('xbox') // what the disc says counts more
  })
  it('finds a console by the folder that was picked, and nothing in a project folder', async () => {
    expect((await scanRoms([path.join(root, 'snes')])).roms).toHaveLength(6)
    const dir = await tmp()
    write(path.join(dir, 'README.md'), '# hi'); write(path.join(dir, 'main.int')); write(path.join(dir, 'chair.3ds'), Buffer.alloc(8192, 77)); write(path.join(dir, 'model.smd'), 'version 1'.padEnd(8192)); write(path.join(dir, 'level.col'), Buffer.alloc(9000)); write(path.join(dir, 'a.zip'), 'PK'); write(path.join(dir, 'photo.png'))
    expect(await scanRoms([dir])).toEqual({ roms: [], unsure: [] })
  })
  it('reads the numbers that saves are filed under', async () => {
    const id = (t: string) => { const r = roms.find((x) => x.title === t)!; return titleIdOf(r.system, r.discs?.[0] ?? r.rom) }
    expect(await id('Okami')).toBe('SLUS21115')
    expect(await id('Metroid Prime')).toBe('GM8E01')
    expect(await id('Super Mario Galaxy')).toBe('RMGE01')
    expect(await id('Crisis Core')).toBe('ULUS10336')
    expect(await id('Pokemon X')).toBe('0004000000055D00')
    expect(await id('Celeste')).toBe('01002B30028F6000')
    expect(await id('Hades')).toBe('0100535012974000')
    expect(await id('Fable II')).toBe('4D5307F1')
  })
})

/** A PC with emulators, ROMs and the launcher's own parts, as the main process puts them together. */
async function emuPc(name: string, home: string, env: Env, cloud: string) {
  const dir = path.join(home, 'launcher'), library = new Library(dir, env)
  await library.load()
  const emus = new Emulators({ dir, env, library, fetch: async () => new Response('', { status: 404 }) })
  await emus.init()
  const engine = new SaveEngine({ dir, env, device: { id: name.toLowerCase(), name }, lookup: () => null, keep: () => 15, includeConfig: () => false, changed() {} })
  await engine.init()
  await engine.setCloud(folderCloud(cloud), true)
  const game = (title: string) => [...library.games.values()].find((g) => g.title === title) as Game & { emu: EmuGame }
  const eg = (title: string): EngineGame => { const g = game(title), p = emus.plan(g)!; return { id: `emulator-save:${p.slug}`, title, source: g.source, sourceId: g.sourceId, installDir: g.installDir, spots: p } }
  const all = async (...folders: string[]) => { const f = await emus.find(folders.length ? folders : undefined); await emus.add({ off: [], skip: [], players: {} }); return f }
  return { home, env, library, emus, engine, game, eg, all }
}

/** The emulators of a Windows PC: portable ones in D:\Emulators, others installed. */
function windowsEmulators(home: string) {
  const e = path.join(home, 'Emulators')
  for (const f of ['RetroArch-Win64/retroarch.exe', 'RetroArch-Win64/cores/snes9x_libretro.dll', 'RetroArch-Win64/cores/mgba_libretro.dll', 'PCSX2/pcsx2-qt.exe', 'PCSX2/portable.ini', 'Dolphin-x64/Dolphin.exe', 'duckstation/duckstation-qt-x64-ReleaseLTCG.exe', 'duckstation/portable.txt', 'Ryujinx/Ryujinx.exe', 'Azahar/azahar.exe']) write(path.join(e, f))
  write(path.join(e, 'RetroArch-Win64/retroarch.cfg'), 'savefile_directory = ":\\saves"\nsort_savefiles_enable = "true"\nlibretro_info_path = ":\\info"\nlibretro_directory = ":\\cores"\n')
  write(path.join(e, 'RetroArch-Win64/info/snes9x_libretro.info'), 'display_name = "Nintendo - SNES / SFC (Snes9x - Current)"\ncorename = "Snes9x"\n')
  write(path.join(e, 'RetroArch-Win64/info/mgba_libretro.info'), 'corename = "mGBA"\n')
  return e
}

describe('emulators', () => {
  it('finds them on Windows and starts each game the right way', async () => {
    const home = await tmp(), env = fakeWindows(home), e = windowsEmulators(home)
    write(path.join(home, 'Emulators/PCSX2/inis/PCSX2.ini'), `[GameList]\nRecursivePaths = ${path.join(home, 'Discs/ps2')}\n`)
    write(path.join(home, 'Discs/ps2/Okami (USA).iso'), ps2('SLUS21115'))
    collection(path.join(home, 'Emulation/roms'))
    const pc = await emuPc('Desk', home, env, await tmp())
    const f = await pc.all()
    expect(f.folders).toEqual([{ path: path.join(home, 'Discs/ps2'), from: 'PCSX2' }, { path: path.join(home, 'Emulation/roms'), from: 'EmuDeck' }])
    expect(f.emulators).toEqual(expect.arrayContaining(['RetroArch', 'PCSX2', 'Dolphin', 'DuckStation', 'Ryujinx', 'Azahar']))
    const cmd = async (t: string) => { const g = pc.game(t); return pc.emus.command(g.emu, pc.emus.playerOf(g.emu)!) }
    const roms = path.join(home, 'Emulation/roms')
    expect(await cmd('Chrono Trigger')).toMatchObject({ exe: path.join(e, 'RetroArch-Win64/retroarch.exe'), argv: ['-L', path.join(e, 'RetroArch-Win64/cores/snes9x_libretro.dll'), '-f', path.join(roms, 'snes/Chrono Trigger (USA).sfc')] })
    expect((await cmd('Okami')).argv).toEqual(['-batch', '-fullscreen', '--', path.join(home, 'Discs/ps2/Okami (USA).iso')])
    expect((await cmd('Metroid Prime')).argv!.at(-1)).toBe(`--exec=${path.join(roms, 'gc/Metroid Prime (USA) (Rev 2).rvz')}`)
    // Three discs: a list that the emulator can swap, named so that older saves are still found.
    const ff = (await cmd('Final Fantasy VII')).argv!.at(-1)!
    expect(path.basename(ff)).toBe('Final Fantasy VII (USA) (Disc 1).m3u')
    expect((await read(ff))!.trim().split('\n')).toHaveLength(3)
    // Nothing plays Dreamcast here.
    expect(pc.emus.playerOf(pc.game('Crazy Taxi').emu)).toBeUndefined()
    expect(pc.game('Okami').launch).toBeUndefined()
    expect(needsProton(pc.game('Okami'), env)).toBe(false)
  })

  it('finds Flatpaks, AppImages and system packages on Linux', async () => {
    const home = await tmp(), env = fakeEnv(home), roms = path.join(home, 'Emulation/roms')
    write(path.join(home, '.local/share/flatpak/app/org.libretro.RetroArch/x')); write(path.join(home, '.local/share/flatpak/app/net.pcsx2.PCSX2/x'))
    write(path.join(home, 'Applications/DuckStation-x64.AppImage')); write(path.join(home, 'Applications/Notes.AppImage'))
    write(path.join(home, '.var/app/org.libretro.RetroArch/config/retroarch/cores/snes9x_libretro.so'))
    collection(roms)
    write(path.join(home, 'media/STICK/Emulators/mgba/mGBA-0.10.5.AppImage')); write(path.join(home, 'media/STICK/Photos/mGBA-old.AppImage'))
    expect((await findEmulators(env, [path.join(home, 'media/STICK/ROMs')], [])).filter((a) => a.def.id === 'mgba').map((a) => a.exe)).toEqual([path.join(home, 'media/STICK/Emulators/mgba/mGBA-0.10.5.AppImage')])
    const apps = await findEmulators(env, [], [])
    expect(apps.filter((a) => a.exe.startsWith(home) || a.flatpak).map((a) => a.def.id)).toEqual(['retroarch', 'pcsx2', 'duckstation'])
    const [p] = playersFor('snes', apps)
    expect(p!.label).toBe('RetroArch (snes9x)')
    expect(launchSpec(p!, { rom: `${roms}/snes/Chrono Trigger (USA).sfc`, system: 'snes' }, true)).toMatchObject({ exe: 'flatpak', argv: ['run', `--filesystem=${roms}/snes`, 'org.libretro.RetroArch', '-L', expect.stringContaining('snes9x_libretro.so'), '-f', `${roms}/snes/Chrono Trigger (USA).sfc`] })
  })

  it('takes a program by hand, also one it doesn’t know', async () => {
    const home = await tmp(), env = fakeWindows(home), pc = await emuPc('Desk', home, env, await tmp())
    collection(path.join(home, 'roms'))
    await pc.all(path.join(home, 'roms'))
    write(path.join(home, 'Odd/SuperN64.exe'))
    const v = await pc.emus.addOwn(path.join(home, 'Odd/SuperN64.exe'), 'n64')
    const g = pc.game('Super Mario 64'), p = pc.emus.playerOf(g.emu)!
    expect([p.value, p.label]).toEqual([v, 'SuperN64'])
    expect((await pc.emus.command(g.emu, p)).argv).toEqual([g.emu.rom])
    await expect(pc.emus.addOwn(path.join(home, 'Odd/SuperN64.exe'))).rejects.toThrow('doesn’t know')
  })

  it('keeps the library in step with the folders', async () => {
    const home = await tmp(), env = fakeWindows(home), roms = path.join(home, 'ROMs')
    collection(roms)
    const pc = await emuPc('Desk', home, env, await tmp())
    const f = await pc.emus.find([roms])
    const snes = f.groups.find((g) => g.system === 'snes')!
    const off = snes.games.filter((x) => x.extra || x.title === 'Chrono Trigger').map((x) => x.key)
    await pc.emus.add({ off, skip: ['arcade'], players: {} })
    const titles = () => [...pc.library.games.values()].filter((g) => !g.missing).map((g) => g.title)
    expect(titles()).toEqual(expect.arrayContaining(['Super Metroid', 'Okami'])); expect(titles()).not.toContain('Chrono Trigger'); expect(titles()).not.toContain('Metal Slug')
    expect(await pc.emus.rescan()).toBe(0) // what was unticked stays out
    // A new game, and one that moved to another folder with its play time.
    const g = pc.game('Super Metroid'); g.trackedMinutes = 90
    await fs.mkdir(path.join(roms, 'snes/Favorites'))
    await fs.rename(path.join(roms, 'snes/Super Metroid (Japan, USA) (En,Ja).sfc'), path.join(roms, 'snes/Favorites/Super Metroid (Japan, USA) (En,Ja).sfc'))
    write(path.join(roms, 'snes/EarthBound (USA).sfc'))
    expect(await pc.emus.rescan()).toBe(1)
    expect(pc.game('Super Metroid')).toMatchObject({ id: g.id, trackedMinutes: 90, missing: false, emu: { rom: path.join(roms, 'snes/Favorites/Super Metroid (Japan, USA) (En,Ja).sfc') } })
    await fs.rm(path.join(roms, 'snes/EarthBound (USA).sfc'))
    await pc.emus.rescan()
    expect(pc.game('EarthBound').missing).toBe(true)
    await pc.emus.forgetFolder(roms)
    expect(pc.library.games.size).toBe(0)
  })
})

describe('saves of emulator games between two PCs', () => {
  /** A Windows PC and a Linux one, with the same games under other names. */
  async function pair() {
    const cloud = await tmp(), w = await tmp(), l = await tmp()
    const e = windowsEmulators(w)
    collection(path.join(w, 'ROMs'))
    const lr = path.join(l, 'roms')
    write(path.join(lr, 'snes/Chrono Trigger.sfc')); write(path.join(lr, 'gc/mp.rvz'), rvz('GM8E01', 1)); write(path.join(lr, 'ps2/Okami.iso'), ps2('SLUS21115')); write(path.join(lr, 'n3ds/PokemonX.3ds'), ncsd('0004000000055D00')); write(path.join(lr, 'switch/Hades.nsp'), nsp('0100535012974000')); write(path.join(lr, 'xbox360/Fable II.iso'), xiso('default.xex', '4D5307F1')); write(path.join(lr, 'n64/Super Mario 64 (USA).z64'))
    for (const a of ['RetroArch-Linux.AppImage', 'Dolphin_Emulator.AppImage', 'pcsx2-v2.AppImage', 'azahar.AppImage', 'ryujinx-1.AppImage']) write(path.join(l, 'Applications', a))
    write(path.join(l, '.config/retroarch/cores/snes9x_libretro.so')); write(path.join(l, '.config/retroarch/retroarch.cfg'), 'savefile_directory = "~/.config/retroarch/saves"\n')
    const a = await emuPc('Desk', w, fakeWindows(w), cloud), b = await emuPc('Deck', l, fakeEnv(l), cloud)
    await a.all(path.join(w, 'ROMs')); await b.all(lr)
    return { a, b, e, w, l, cloud }
  }

  it('carries a RetroArch save to a ROM with another file name and another folder layout', async () => {
    const { a, b, e, l } = await pair()
    await put(path.join(e, 'RetroArch-Win64/saves/Snes9x/Chrono Trigger (USA).srm'), 'lvl 20')
    await put(path.join(e, 'RetroArch-Win64/saves/Snes9x/Chrono Trigger (USA).state1'), 'a state')
    await put(path.join(e, 'RetroArch-Win64/saves/Snes9x/Super Metroid (Japan, USA) (En,Ja).srm'), 'other game')
    expect(await a.engine.backup(a.eg('Chrono Trigger'), 'after-play')).toMatchObject({ made: true, uploaded: true })
    expect((await a.engine.snapshots(a.eg('Chrono Trigger')))[0]).toMatchObject({ fileCount: 1 })
    expect(await b.engine.prepare(b.eg('Chrono Trigger'))).toMatchObject({ action: 'fetched', from: 'Desk' })
    const here = path.join(l, '.config/retroarch/saves/Chrono Trigger.srm')
    expect(await read(here)).toBe('lvl 20')
    await put(here, 'lvl 30', Date.now() + 5000)
    expect(await b.engine.backup(b.eg('Chrono Trigger'), 'after-play')).toMatchObject({ uploaded: true, conflict: false })
    expect(await a.engine.prepare(a.eg('Chrono Trigger'))).toMatchObject({ action: 'fetched', from: 'Deck' })
    expect(await read(path.join(e, 'RetroArch-Win64/saves/Snes9x/Chrono Trigger (USA).srm'))).toBe('lvl 30')
    expect(await read(path.join(e, 'RetroArch-Win64/saves/Snes9x/Super Metroid (Japan, USA) (En,Ja).srm'))).toBe('other game')
    expect(await read(path.join(e, 'RetroArch-Win64/saves/Snes9x/Chrono Trigger (USA).state1'))).toBe('a state')
  })

  it('finds GameCube and 3DS saves by the game’s number', async () => {
    const { a, b, w, l } = await pair()
    const gci = 'GC/USA/Card A/01-GM8E-MetroidPrime A.gci'
    await put(path.join(w, 'Emulators/Dolphin-x64/User', 'x'), ''); await a.emus.look() // Dolphin's folder next to the program
    await put(path.join(w, 'Emulators/Dolphin-x64/User', gci), 'phazon'); await put(path.join(w, 'Emulators/Dolphin-x64/User/GC/USA/Card A/01-GALE-SmashBros.gci'), 'melee')
    await a.engine.backup(a.eg('Metroid Prime'), 'after-play')
    expect(await b.engine.prepare(b.eg('mp'))).toMatchObject({ action: 'fetched' })
    expect(await read(path.join(l, '.local/share/dolphin-emu', gci))).toBe('phazon')
    expect(await read(path.join(l, '.local/share/dolphin-emu/GC/USA/Card A/01-GALE-SmashBros.gci'))).toBeNull()

    const at = `sdmc/Nintendo 3DS/${'0'.repeat(32)}/${'0'.repeat(32)}`
    await put(path.join(w, 'AppData/Roaming/Azahar', at, 'title/00040000/00055d00/data/00000001/main'), 'team'); await put(path.join(w, 'AppData/Roaming/Azahar', at, 'extdata/00000000/0000055d/user/x'), 'photos')
    await a.emus.look()
    await a.engine.backup(a.eg('Pokemon X'), 'after-play')
    expect(await b.engine.prepare(b.eg('PokemonX'))).toMatchObject({ action: 'fetched' })
    expect(await read(path.join(l, '.local/share/azahar-emu', at, 'title/00040000/00055d00/data/00000001/main'))).toBe('team')
  })

  it('treats a shared memory card as one save of all games', async () => {
    const { a, b, e, l } = await pair()
    await put(path.join(e, 'PCSX2/memcards/Mcd001.ps2'), 'card with okami')
    expect(a.eg('Okami').id).toBe(a.eg('Final Fantasy X').id)
    await a.engine.backup(a.eg('Okami'), 'after-play')
    expect(a.engine.summary(a.eg('Persona 4')).blocks).toHaveLength(1)
    expect(await b.engine.prepare(b.eg('Okami'))).toMatchObject({ action: 'fetched' })
    expect(await read(path.join(l, '.config/PCSX2/memcards/Mcd001.ps2'))).toBe('card with okami')
    await put(path.join(l, '.config/PCSX2/memcards/Mcd001.ps2'), 'card, further', Date.now() + 5000)
    await b.engine.backup(b.eg('Okami'), 'after-play')
    // Any PS2 game on the first PC gets the newer card, once.
    expect(await a.engine.prepare(a.eg('Final Fantasy X'))).toMatchObject({ action: 'fetched' })
    expect(await a.engine.prepare(a.eg('Okami'))).toEqual({ action: 'none' })
  })

  it('finds Switch saves although every PC numbers them differently', async () => {
    const { a, b, w, l } = await pair()
    const num = (n: number, id: string) => { const h = Buffer.alloc(0x200); h.writeBigUInt64LE(BigInt(`0x${id}`), 0); return [`bis/user/save/${n.toString(16).padStart(16, '0')}`, h] as const }
    const place = async (root: string, n: number, id: string, text?: string) => { const [d, h] = num(n, id); write(path.join(root, d, 'ExtraData0'), h); await fs.mkdir(path.join(root, d, '0'), { recursive: true }); if (text) await put(path.join(root, d, '0/Profile1.sav'), text) }
    const wr = path.join(w, 'AppData/Roaming/Ryujinx'), lr = path.join(l, '.config/Ryujinx')
    await place(wr, 1, '01002B30028F6000', 'celeste'); await place(wr, 2, '0100535012974000', 'heat 5')
    await a.emus.look()
    await a.engine.backup(a.eg('Hades'), 'after-play')
    // Never started there: there is no folder yet, so nothing is put anywhere.
    await fs.mkdir(lr, { recursive: true }); await b.emus.look()
    expect(await b.engine.prepare(b.eg('Hades'))).toEqual({ action: 'none' })
    await place(lr, 7, '0100535012974000')
    expect(await b.engine.prepare(b.eg('Hades'))).toMatchObject({ action: 'fetched' })
    expect(await read(path.join(lr, 'bis/user/save/0000000000000007/0/Profile1.sav'))).toBe('heat 5')
  })

  it('notices where an emulator saves when nothing says it', async () => {
    const { a, b, w, l } = await pair()
    for (const [pc, home, name] of [[a, w, 'SuperN64.exe'], [b, l, 'SuperN64']] as const) { write(path.join(home, 'Odd', name)); await pc.emus.addOwn(path.join(home, 'Odd', name), 'n64') }
    const g = a.game('Super Mario 64'), root = path.dirname(a.emus.playerOf(g.emu)!.app.exe)
    write(path.join(root, 'settings.ini'), 'a'); write(path.join(root, 'Save/ZELDA.sra'), 'another game')
    const done = await a.emus.watch(g, a.emus.playerOf(g.emu)!)
    await put(path.join(root, 'Save/SUPER MARIO 64-A1B2/SUPER MARIO 64.eep'), '70 stars'); await put(path.join(root, 'settings.ini'), 'changed'); await put(path.join(root, 'logs/run.log'), 'x'); await put(path.join(root, 'Save/SUPER MARIO 64.st1'), 'state')
    await done()
    expect(g.emu.learnt).toEqual(['emulator/Save/SUPER MARIO 64-A1B2/SUPER MARIO 64.eep'])
    expect(await a.engine.backup(a.eg('Super Mario 64'), 'after-play')).toMatchObject({ uploaded: true })
    // The other PC puts the file where its own copy of the emulator will look, and knows from then on that it's the save.
    const p = b.emus.plan(b.game('Super Mario 64'))!, eep = path.join(p.dirs.emulator!, 'Save/SUPER MARIO 64-A1B2/SUPER MARIO 64.eep')
    expect(await b.engine.prepare(b.eg('Super Mario 64'))).toMatchObject({ action: 'fetched' })
    expect(await read(eep)).toBe('70 stars')
    await put(path.join(root, 'Save/SUPER MARIO 64-A1B2/SUPER MARIO 64.eep'), '80 stars', Date.now() + 5000)
    await a.engine.backup(a.eg('Super Mario 64'), 'after-play')
    expect(await b.engine.prepare(b.eg('Super Mario 64'))).toMatchObject({ action: 'fetched' })
    expect(await read(eep)).toBe('80 stars')
  })
})

describe('box art', () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(2000, 7)])
  async function box(files: Record<string, Buffer | string>) {
    const dir = await tmp(), asked: string[] = []
    const o = { dir, shrink: (b: Buffer) => b, other: async () => null, fetch: async (u: string) => {
      asked.push(u)
      if (u.startsWith('https://api.github.com')) return u.endsWith('/master') ? Response.json({ tree: [{ path: 'Named_Boxarts', sha: 'abc' }] }) : Response.json({ tree: Object.keys(files).map((n) => ({ path: `${n}.png`, sha: 'x' })) })
      const f = files[decodeURIComponent(/Named_Boxarts\/(.+)\.png$/.exec(u)![1]!)]
      return f ? new Response(f as BodyInit) : new Response('', { status: 404 })
    } }
    const a = new BoxArt(o as unknown as ConstructorParameters<typeof BoxArt>[0]); await a.init()
    const get = (name: string, title: string, system = 'snes', tags = '') => a.get(name, { system, rom: '', name, saveName: '', tags: tags || (/\(USA\)/.test(name) ? 'USA' : '') }, title, path.join(dir, 'out'))
    return { get, asked, dir }
  }
  it('takes the exact picture, the nearest one, or the one it points to', async () => {
    const b = await box({ 'Chrono Trigger (USA)': png, 'Legend of Zelda, The - A Link to the Past (USA)': png, 'Legend of Zelda, The - A Link to the Past (Japan)': png, 'Star Fox (USA)': 'Star Fox (Europe).png', 'Star Fox (Europe)': png })
    expect(await b.get('Chrono Trigger (USA)', 'Chrono Trigger')).toBe(true)
    expect(b.asked).toHaveLength(1)
    expect(await b.get('Zelda LttP', 'The Legend of Zelda: A Link to the Past')).toBe(true) // written the way the collection does
    expect(b.asked).toHaveLength(3)
    expect(await b.get('Zelda3', 'Legend of Zelda: A Link to the Past', 'snes', 'Japan')).toBe(true)
    expect(decodeURIComponent(b.asked.at(-1)!)).toContain('(Japan).png')
    expect(await b.get('Star Fox (USA)', 'Star Fox')).toBe(true)
    const n = b.asked.length
    expect(await b.get('My Homebrew', 'My Homebrew')).toBe(false)
    expect(await b.get('My Homebrew', 'My Homebrew')).toBe(false)
    expect(b.asked.length - n).toBe(2) // two names, and only the first time
  })
})
