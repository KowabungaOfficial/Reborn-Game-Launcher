import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { type Entry, findOffers, markOf, titleOf, versionOf } from '../src/main/depot/find'
import { judge, kindOf, layoutOf, plainDisc, quietArgs } from '../src/main/depot/look'
import { copyFile, FolderPlace, readAddress, shownAddress } from '../src/main/depot/places'
import { Gauge } from '../src/main/online/pull'
import { normTitle } from '../src/shared/util'
import { put, tmp } from './helpers'

const MB = 1024 * 1024
const e = (p: string, mb = 100, at = 1000): Entry => ({ path: p, size: mb * MB, at })
const WORLD: Record<string, string> = { 'Lantern Keep': '777', 'Lantern Keep 2': '778', 'Copper Sky': '900', 'Lantern Keep Origins': '779' }
const known = (t: string) => { const k = Object.keys(WORLD).find((x) => normTitle(x) === normTitle(t)); return k ? { title: k, steam: WORLD[k] } : null }
const find = (files: Entry[], o: { linux?: boolean; name?: string; peek?: (f: string) => 'setup' | 'program' | undefined } = {}) => findOffers(files, { name: o.name ?? 'Installers', known, linux: !!o.linux, peek: async (f) => o.peek?.(f) })
const names = (r: Awaited<ReturnType<typeof find>>) => r.map((x) => x.title)

describe('names', () => {
  it('reads titles and versions from file names', () => {
    expect(titleOf('setup_lantern_keep_1.4.2_(64bit)_(51234).exe')).toBe('Lantern Keep')
    expect(titleOf('CopperSky_v2.0_[GOG].iso')).toBe('Copper Sky')
    expect(titleOf('Copper Sky (Disc 1).iso')).toBe('Copper Sky')
    expect(['Old-Hero-English-Setup-1.2.exe', 'the-long-road-setup.exe', 'Half-Moon.iso', 'S.T.A.R. Runner.iso', 'setup_7_days_out_1.0.exe', 'Harbor.2016.zip'].map(titleOf)).toEqual(['Old Hero', 'The Long Road', 'Half-Moon', 'S.T.A.R. Runner', '7 Days Out', 'Harbor 2016'])
    expect(titleOf('patch_lantern_keep_1.4.2_to_1.5.exe')).toBe('Lantern Keep')
    expect(versionOf('setup_lantern_keep_1.4.2_(64bit)_(51234).exe')).toBe('1.4.2')
    expect(versionOf('Copper.Sky.v2.0.iso')).toBe('2.0')
    expect(versionOf('setup.exe')).toBeUndefined()
  })
})

describe('games in a folder', () => {
  it('sees setups, archives and images lying side by side', async () => {
    const r = await find([e('setup_lantern_keep_1.4.exe'), e('setup_lantern_keep_1.4-1.bin', 4000), e('setup_lantern_keep_1.4-2.bin', 2000), e('CopperSky.iso', 3000), e('Moon Harbor.zip', 500), e('Tin Soldier.part1.rar'), e('Tin Soldier.part2.rar'), e('Tin Soldier.part3.rar'), e('River.7z.001'), e('River.7z.002'), e('Old Mill.msi', 40), e('data1.cab', 300), e('readme.txt', 1)])
    expect(names(r)).toEqual(['Copper Sky', 'Lantern Keep', 'Moon Harbor', 'Old Mill', 'River', 'Tin Soldier'])
    const by = Object.fromEntries(r.map((x) => [x.title, x.windows!]))
    expect(by['Lantern Keep']).toMatchObject({ kind: 'setup', size: 6100 * MB, version: '1.4' })
    expect(by['Lantern Keep']!.parts).toHaveLength(3)
    expect(by['Tin Soldier']).toMatchObject({ kind: 'archive', file: 'Tin Soldier.part1.rar', size: 300 * MB })
    expect(by.River).toMatchObject({ file: 'River.7z.001', size: 200 * MB })
    expect(by['Old Mill']!.parts.map((p) => p.path)).toEqual(['Old Mill.msi', 'data1.cab'])
    expect(r.find((x) => x.title === 'Lantern Keep')!.steam).toBe('777')
  })
  it('takes a folder with a setup.exe as one game, named after the folder', async () => {
    const r = await find([e('Copper Sky/setup.exe', 2), e('Copper Sky/data1.cab', 600), e('Copper Sky/Extra/film.dat', 50), e('Copper Sky/Updates/Copper_Sky_Patch_1.1.exe', 20), e('Lantern Keep [GOG]/Setup/setup.exe', 3), e('Lantern Keep [GOG]/Setup/data.bin', 900)])
    expect(names(r)).toEqual(['Copper Sky', 'Lantern Keep'])
    expect(r[0]!.windows).toMatchObject({ kind: 'setup', file: 'Copper Sky/setup.exe', size: 652 * MB })
    expect(r[0]!.addons).toHaveLength(1)
    expect(r[0]!.addons[0]).toMatchObject({ patch: true, version: '1.1' })
    expect(r[1]!.windows!.file).toBe('Lantern Keep [GOG]/Setup/setup.exe')
  })
  it('puts several discs together', async () => {
    const r = await find([e('Copper Sky (Disc 2).iso', 700), e('Copper Sky (Disc 1).iso', 650), e('Lantern Keep/CD1/setup.exe', 2), e('Lantern Keep/CD1/data1.cab', 600), e('Lantern Keep/CD2/data2.cab', 600), e('Moon Harbor/disc.cue', 1), e('Moon Harbor/disc.bin', 600)])
    expect(names(r)).toEqual(['Copper Sky', 'Lantern Keep', 'Moon Harbor'])
    expect(r[0]!.windows!.discs).toEqual(['Copper Sky (Disc 1).iso', 'Copper Sky (Disc 2).iso'])
    expect(r[1]!.windows).toMatchObject({ kind: 'setup', file: 'Lantern Keep/CD1/setup.exe', size: 1202 * MB })
    expect(r[2]!.windows).toMatchObject({ kind: 'archive', file: 'Moon Harbor/disc.bin' })
  })
  it('keeps the newest version, and puts patches and add-ons with their game', async () => {
    const r = await find([e('GOG/lantern/setup_lantern_keep_1.4.exe'), e('GOG/lantern/setup_lantern_keep_1.10.exe', 120), e('GOG/lantern/patch_lantern_keep_1.10_to_1.11.exe', 5), e('GOG/lantern/setup_lantern_keep_night_pack_1.10.exe', 30), e('GOG/lantern/lantern_keep_soundtrack.zip', 200), e('GOG/lantern/lantern_keep_manual.zip', 9), e('GOG/setup_lantern_keep_2_1.0.exe', 700), e('GOG/setup_lantern_keep_origins_1.0.exe', 300)])
    expect(names(r)).toEqual(['Lantern Keep', 'Lantern Keep 2', 'Lantern Keep Origins'])
    expect(r[0]!.windows!.version).toBe('1.10')
    expect(r[0]!.addons.map((a) => [a.title, a.patch])).toEqual([['Patch 1.10', true], ['Lantern Keep Night Pack', false]])
    expect(markOf(r[0]!.windows!)).toBe('1.10')
  })
  it('tells games that need no setup from their installers', async () => {
    const r = await find([e('Copper Sky/CopperSky.exe', 1), e('Copper Sky/UnityPlayer.dll', 20), e('Copper Sky/CopperSky_Data/level0', 900), e('Copper Sky/_Redist/vcredist_x64.exe', 7), e('Little Fox.exe', 60), e('Blue Box.exe', 90)], { peek: (f) => (/Fox/.test(f) ? 'program' : 'setup') })
    expect(r.map((x) => [x.title, x.windows!.kind, x.windows!.file])).toEqual([['Blue Box', 'setup', 'Blue Box.exe'], ['Copper Sky', 'folder', 'Copper Sky'], ['Little Fox', 'folder', 'Little Fox.exe']])
  })
  it('offers Linux versions only on Linux, next to the Windows ones', async () => {
    const files = [e('lantern_keep_1_4_2.sh', 900), e('setup_lantern_keep_1.4.2.exe', 800), e('Harbor-Linux.tar.gz', 90), e('Harbor-Win.zip', 90), e('Harbor-Mac.zip', 90), e('Fox.AppImage', 90)]
    const lin = await find(files, { linux: true }), win = await find(files)
    expect(lin.map((x) => [x.title, !!x.windows, !!x.linux])).toEqual([['Fox', false, true], ['Harbor', true, true], ['Lantern Keep', true, true]])
    expect(win.map((x) => [x.title, !!x.linux])).toEqual([['Harbor', false], ['Lantern Keep', false]])
  })
  it('leaves out what is no game', async () => {
    expect(await find([e('vcredist_x64.exe'), e('DirectX/dxsetup.exe'), e('Soundtracks/Lantern Keep OST.zip'), e('notes.txt'), e('photo.jpg'), e('Drivers/setup.exe'), e('movie.mkv'), e('save.dat')])).toEqual([])
  })
})

/** A small Windows program with `extra` behind it. */
function program(text: string, extra = 0): Buffer {
  const b = Buffer.alloc(0x600 + extra)
  b.write('MZ'); b.writeUInt32LE(0x80, 0x3c); b.write('PE\0\0', 0x80, 'latin1'); b.writeUInt16LE(1, 0x86); b.writeUInt16LE(0xe0, 0x94)
  const s = 0x80 + 24 + 0xe0
  b.write('.text', s); b.writeUInt32LE(0x200, s + 16); b.writeUInt32LE(0x400, s + 20)
  b.write(text, 0x420, 'latin1')
  return b
}
describe('looking into setups', () => {
  it('knows who made them, and how to run them without questions', () => {
    expect(kindOf(program('Inno Setup Setup Data (6.2.0)'), 'a.exe')).toBe('inno')
    expect(kindOf(program('NullsoftInst'), 'a.exe')).toBe('nsis')
    expect(kindOf(program('InstallShield'), 'a.exe')).toBe('installshield')
    expect(kindOf(Buffer.from('d0cf11e0a1b11ae1000000', 'hex'), 'a.msi')).toBe('msi')
    expect(kindOf(program('a game'), 'a.exe')).toBeUndefined()
    expect(judge(program('a game'), 'a.exe', 0x700)).toBe('program')
    expect(judge(program('unknown maker'), 'a.exe', 90 * MB)).toBe('setup')
    expect(quietArgs('inno', 'D:\\Games\\A B', true)).toContain('/DIR=D:\\Games\\A B')
    expect(quietArgs('nsis', '/home/me/Games/A', false)!.at(-1)).toBe('/D=Z:\\home\\me\\Games\\A')
    expect(quietArgs('installshield', 'D:\\Games', true)).toBeUndefined()
  })
  it('turns raw disc images into plain ones', async () => {
    const dir = await tmp(), plain = Buffer.alloc(2048 * 40)
    for (let i = 0; i < 40; i++) plain.fill(i + 1, i * 2048, (i + 1) * 2048)
    plain.write('\x01CD001\x01', 16 * 2048, 'latin1')
    const raw = Buffer.alloc(2352 * 40)
    for (let i = 0; i < 40; i++) plain.copy(raw, i * 2352 + 16, i * 2048, (i + 1) * 2048)
    expect(layoutOf(raw)).toEqual({ from: 0, step: 2352, skip: 16 })
    await fs.writeFile(path.join(dir, 'a.bin'), raw)
    const out = await plainDisc(path.join(dir, 'a.bin'), path.join(dir, 'x', 'a.iso'))
    expect(Buffer.compare(await fs.readFile(out), plain)).toBe(0)
    await fs.writeFile(path.join(dir, 'b.iso'), plain)
    expect(await plainDisc(path.join(dir, 'b.iso'), path.join(dir, 'x', 'b.iso'))).toBe(path.join(dir, 'b.iso'))
    await fs.writeFile(path.join(dir, 'c.bin'), 'nothing')
    await expect(plainDisc(path.join(dir, 'c.bin'), path.join(dir, 'x', 'c.iso'))).rejects.toThrow('can’t read')
  })
})

describe('folders and addresses', () => {
  it('understands how people write network drives', () => {
    expect(readAddress('\\\\NAS\\Games\\PC')).toMatchObject({ type: 'smb', host: 'nas', dir: 'Games/PC' })
    expect(readAddress('//192.168.1.5/My Games')).toMatchObject({ type: 'smb', host: '192.168.1.5', dir: 'My Games', text: 'smb://192.168.1.5/My Games' })
    expect(readAddress('nas/games')).toMatchObject({ type: 'smb', host: 'nas', dir: 'games' })
    expect(readAddress('sftp://me@box:2222/srv/games')).toMatchObject({ type: 'sftp', host: 'box', port: 2222, user: 'me', dir: 'srv/games' })
    expect(readAddress('https://cloud.example/dav/games')).toMatchObject({ type: 'webdav', tls: true, text: 'https://cloud.example/dav/games' })
    for (const x of ['C:\\Games', '/mnt/games', '', '~/games', 'mailto:me@x', 'two words']) expect(readAddress(x), x).toBeNull()
    const a = readAddress('smb://nas/My Games/PC')!
    expect(shownAddress(a)).toBe('\\\\nas\\My Games\\PC')
    expect(shownAddress(readAddress('sftp://box/srv')!)).toBe('sftp://box/srv')
    // What was written down is understood again.
    expect(readAddress(a.text)).toEqual(a)
  })
  it('lists a folder and copies from it, going on where it stopped', async () => {
    const dir = await tmp(), to = path.join(await tmp(), 'x', 'big.bin')
    await put(path.join(dir, 'Lantern Keep', 'setup.exe'), 'abc')
    const big = Buffer.alloc(9 * MB, 7)
    await fs.writeFile(path.join(dir, 'big.bin'), big)
    const p = new FolderPlace({ id: '1', path: dir }, true), all = await p.walk()
    expect(all.map((x) => [x.path, x.size]).sort()).toEqual([['Lantern Keep/setup.exe', 3], ['big.bin', big.length]].sort())
    await fs.mkdir(path.dirname(to), { recursive: true })
    await fs.writeFile(`${to}.part`, big.subarray(0, 5 * MB))
    let got = 0
    await copyFile(path.join(dir, 'big.bin'), to, { signal: new AbortController().signal, gauge: new Gauge(big.length, 0, (m) => { got = m.got ?? got }), size: big.length })
    expect(Buffer.compare(await fs.readFile(to), big)).toBe(0)
    expect(got).toBe(big.length)
    await expect(new FolderPlace({ id: '2', path: path.join(dir, 'gone') }, false).walk()).rejects.toThrow('isn’t connected')
  })
})
