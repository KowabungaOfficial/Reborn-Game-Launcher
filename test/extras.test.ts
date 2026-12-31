import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { LinkLine } from '../src/shared/link'
import { hasTool, withTool } from '../src/shared/launch'
import { ProtonDb } from '../src/main/deck'
import { GridDb } from '../src/main/griddb'
import { DeckLink, type LinkHost } from '../src/main/link'
import { decky, launchTools } from '../src/main/tools'
import { Vault } from '../src/main/online/vault'
import { EMULATORS, launchSpec, type EmulatorApp } from '../src/main/emu/apps'
import { saverFor } from '../src/main/emu/saves'
import type { Env } from '../src/main/env'
import { Combo, COMBO, handheldOf, readPc, windowsDrives } from '../src/main/handheld'

let home = ''
beforeEach(async () => { home = await fs.mkdtemp(path.join(os.tmpdir(), 'rgl-extras-')) })
afterEach(() => fs.rm(home, { recursive: true, force: true }))
const put = async (f: string, t = 'x') => { const p = path.join(home, f); await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, t); return p }
const env = () => ({ platform: 'linux', home, xdgConfig: path.join(home, '.config'), xdgData: path.join(home, '.local/share') }) as Env

describe('what a game is started with', () => {
  it('goes into the launch options and out again', () => {
    let o = withTool('-windowed', 'gamemoderun', true)
    expect(o).toBe('gamemoderun %command% -windowed')
    o = withTool(o, 'mangohud', true)
    o = withTool(o, 'ENABLE_VKBASALT=1', true)
    expect(o).toBe('ENABLE_VKBASALT=1 mangohud gamemoderun %command% -windowed')
    expect(hasTool(o, 'gamemoderun')).toBe(true)
    expect(withTool(o, 'mangohud', true)).toBe(o)
    for (const t of ['gamemoderun', 'ENABLE_VKBASALT=1', 'mangohud']) o = withTool(o, t, false)
    expect(o).toBe('-windowed')
  })
  it('knows a program by its full path too, and leaves other settings alone', () => {
    const o = 'PROTON_LOG=1 /home/deck/.local/bin/vkpost %command%'
    expect(hasTool(o, '~/.local/bin/vkpost')).toBe(true)
    expect(withTool(o, '~/.lsfg', true)).toBe('PROTON_LOG=1 ~/.lsfg /home/deck/.local/bin/vkpost %command%')
    expect(withTool(o, 'vkpost', false)).toBe('PROTON_LOG=1 %command%')
    expect(hasTool('gamemoderun', 'gamemoderun')).toBe(false)
  })
  it('only lists what is there', async () => {
    expect(await launchTools(env(), [path.join(home, 'bin')])).toEqual([])
    await put('bin/gamemoderun'); await put('.lsfg'); await put('.local/bin/vkpost'); await put('.local/share/vulkan/implicit_layer.d/vkBasalt.json')
    expect((await launchTools(env(), [path.join(home, 'bin')])).map((t) => t.token)).toEqual(['gamemoderun', '~/.lsfg', '~/.local/bin/vkpost', 'ENABLE_VKBASALT=1'])
  })
})

describe('Decky Loader', () => {
  it('is found with the launcher’s plugin in any folder', async () => {
    expect(await decky(env())).toEqual({ here: false, version: undefined, plugin: undefined })
    await put('homebrew/services/PluginLoader'); await put('homebrew/services/.loader.version', 'v3.2.9\n'); await put('homebrew/plugins/other/plugin.json', '{"name":"Other"}')
    expect(await decky(env())).toEqual({ here: true, version: '3.2.9', plugin: undefined })
    await put('homebrew/plugins/x/plugin.json', '{"name":"Reborn Game Launcher"}'); await put('homebrew/plugins/x/package.json', '{"version":"1.0.0"}')
    expect((await decky(env())).plugin).toBe('1.0.0')
  })

  const host = (did: string[]): LinkHost => ({
    home, state: () => ({ version: '1', exe: '/x', me: 'Player', games: [], downloads: [{ id: 'a', title: 'A', status: 'running' }], cloud: { status: 'off' }, asks: [], friends: [], invites: [], plugin: { version: '1', file: '', sha256: '' } }),
    act: { play: (id) => { did.push(id) }, download: () => {}, backup: () => { throw new Error('No cloud') }, chat: () => ({}), say: () => {}, invite: () => {}, open: () => {}, options: () => null },
  })
  const talk = async (at: string) => {
    const c = net.connect(at), got: LinkLine[] = []; let buf = ''
    c.on('data', (d) => { buf += d; const l = buf.split('\n'); buf = l.pop()!; got.push(...l.map((x) => JSON.parse(x) as LinkLine)) })
    await new Promise((r) => c.once('connect', r))
    return { c, got, until: async (f: (l: LinkLine) => boolean) => { for (let i = 0; i < 100; i++) { const x = got.find(f); if (x) return x; await new Promise((r) => setTimeout(r, 20)) } throw new Error(`nothing in ${JSON.stringify(got)}`) } }
  }
  it('talks to the launcher over a line that only the person can open', async () => {
    const did: string[] = [], l = new DeckLink(host(did))
    expect(l.note({ title: 'a', text: 'b', kind: 'info' })).toBe(false)
    await l.start()
    const at = path.join(l.dir, 'link.sock')
    expect((await fs.stat(at)).mode & 0o777).toBe(0o600)
    expect((await fs.stat(l.dir)).mode & 0o777).toBe(0o700)
    const t = await talk(at)
    expect(await t.until((x) => 'state' in x)).toMatchObject({ state: { running: true, me: 'Player' } })
    t.c.write('{"id":1,"do":"play","args":["steam:1"]}\n{"id":2,"do":"backup"}\n{"id":3,"do":"constructor","args":[]}\nnonsense\n')
    expect(await t.until((x) => 'id' in x && x.id === 1)).toMatchObject({ ok: true })
    expect(await t.until((x) => 'id' in x && x.id === 2)).toMatchObject({ ok: false, error: 'No cloud' })
    expect(await t.until((x) => 'id' in x && x.id === 3)).toMatchObject({ ok: false })
    expect(did).toEqual(['steam:1'])
    expect(l.note({ title: 'Mara', text: 'hi', kind: 'chat' })).toBe(true)
    expect(await t.until((x) => 'note' in x)).toMatchObject({ note: { title: 'Mara' } })
    await l.stop()
    await expect(fs.stat(at)).rejects.toThrow()
    // What it said last stays for the time when it is closed, without what only counts now.
    expect(JSON.parse(await fs.readFile(path.join(l.dir, 'state.json'), 'utf8'))).toMatchObject({ running: false, downloads: [] })
  })
  it('starts with the wished game, but not days later', async () => {
    const l = new DeckLink(host([]))
    expect(await l.wish()).toBeUndefined()
    await put('.local/share/reborn-game-launcher/wish.json', JSON.stringify({ play: 'steam:1', at: Date.now() - 5000 }))
    expect(await l.wish()).toBe('steam:1')
    expect(await l.wish()).toBeUndefined()
    await put('.local/share/reborn-game-launcher/wish.json', JSON.stringify({ play: 'steam:1', at: Date.now() - 86_400_000 }))
    expect(await l.wish()).toBeUndefined()
  })
})

describe('what others know about games', () => {
  it('reads ProtonDB once a week, and nothing from games without reports', async () => {
    let asked = 0
    const f = (async (u: string) => { asked++; return /\/1\.json/.test(u) ? Response.json({ tier: 'gold', trendingTier: 'platinum', total: 12 }) : new Response('', { status: 404 }) }) as any
    const p = new ProtonDb(path.join(home, 'p.json'), f)
    await p.init()
    expect(await p.of('1')).toEqual({ app: '1', tier: 'gold', now: 'platinum', total: 12 })
    expect(await p.of('2')).toBeNull()
    await p.of('1'); await p.of('2')
    expect(asked).toBe(2)
    expect(await p.of('../x')).toBeNull()
  })
  it('needs a key for SteamGridDB, only takes its own pictures, and forgets a key that was taken back', async () => {
    let key = 'a'.repeat(32)
    const f = (async (u: string, i: any) => {
      if (i?.headers?.Authorization !== `Bearer ${key}`) return Response.json({ success: false }, { status: 401 })
      if (/games\/steam\/10$/.test(u)) return Response.json({ success: true, data: { id: 5, name: 'Moss', release_date: 1_700_000_000 } })
      if (/autocomplete/.test(u)) return Response.json({ success: true, data: [{ id: 5, name: 'Moss' }, { id: 6, name: 'Moss 2' }] })
      return Response.json({ success: true, data: [{ id: 1, url: 'https://cdn2.steamgriddb.com/grid/a.png', thumb: 'https://cdn2.steamgriddb.com/thumb/a.jpg', width: 600, height: 900 }, { id: 2, url: 'https://evil.example/a.png', thumb: 'https://evil.example/a.jpg' }] })
    }) as any
    const v = new Vault(path.join(home, 'v.bin'), 's'), g = new GridDb(v, f)
    await v.load()
    await expect(g.connect('b'.repeat(32), async () => 'no')).rejects.toThrow('doesn’t know this key')
    await g.connect(undefined, async (p) => { expect(await p.found('https://www.steamgriddb.com/profile/preferences/api', async () => `<script>${'c'.repeat(32)}</script><input value="${key}">`, null as never)).toBeTruthy(); return 'yes' })
    expect(g.on).toBe(true)
    expect(await g.games('Moss™', '10')).toEqual([{ id: 5, name: 'Moss', year: 2023 }, { id: 6, name: 'Moss 2', year: undefined }])
    expect((await g.pictures(5, 'cover')).map((p) => p.id)).toEqual([1])
    await expect(g.get('https://evil.example/a.png')).rejects.toThrow()
    key = 'd'.repeat(32)
    await expect(g.games('Moss')).rejects.toThrow('Connect it again')
    expect(g.on).toBe(false)
  })
})

describe('RetroDECK', () => {
  const app = (): EmulatorApp => ({ key: 'retrodeck@x', def: EMULATORS.find((e) => e.id === 'retrodeck')!, exe: 'net.retrodeck.retrodeck', flatpak: true, cores: new Map(), config: [path.join(home, 'c')] })
  it('gets the game’s file and finds its console by itself', () => {
    const rom = '/run/media/deck/SD/retrodeck/roms/snes/Moon.sfc'
    expect(launchSpec({ app: app() }, { rom, system: 'snes' }, true)).toMatchObject({ exe: 'flatpak', argv: ['run', '--filesystem=/run/media/deck/SD/retrodeck/roms/snes', 'net.retrodeck.retrodeck', rom] })
    expect(app().def.only!.test(rom)).toBe(true)
    expect(app().def.only!.test('/home/deck/ROMs/snes/Moon.sfc')).toBe(false)
  })
  it('shares its saves with RetroArch on other PCs, and learns the files of its other emulators', async () => {
    const save = await saverFor(app(), env()), rom = await put('retrodeck/roms/snes/Moon (USA).sfc'), srm = await put('retrodeck/saves/snes/Moon (USA).srm'), card = await put('retrodeck/saves/ps2/pcsx2/memcards/Mcd001.ps2')
    const snes = save({ title: 'Moon', saveName: 'moon', system: 'snes', opens: rom })
    expect(snes).toMatchObject({ slug: 'moon-snes-retroarch', stem: 'Moon (USA)' })
    expect(await snes.hits()).toEqual([srm])
    const ps2 = save({ title: 'Racer', saveName: 'racer', system: 'ps2', opens: path.join(home, 'retrodeck/roms/ps2/Racer.iso'), learnt: ['saves/pcsx2/memcards/Mcd001.ps2'] })
    expect(await ps2.hits()).toEqual([card])
    expect(ps2.watch).toHaveLength(1)
  })
})

describe('Windows handhelds', () => {
  it('are known by what their makers wrote into them', () => {
    const is = (maker: string, product: string, board = '', more = {}) => handheldOf({ maker, product, board, ...more })
    expect(is('ASUSTeK COMPUTER INC.', 'ROG Ally RC71L_RC71L', 'RC71L')).toBe('ROG Ally')
    expect(is('ASUSTeK COMPUTER INC.', 'ROG Ally X RC72LA_RC72LA', 'RC72LA')).toBe('ROG Ally X')
    expect(is('ASUSTeK COMPUTER INC.', 'ROG Xbox Ally RC73YA', 'RC73YA')).toBe('ROG Xbox Ally')
    expect(is('ASUSTeK COMPUTER INC.', 'ROG Xbox Ally X RC73XA', 'RC73XA')).toBe('ROG Xbox Ally X')
    expect(is('LENOVO', '83E1', '', { version: 'Legion Go 8APU1' })).toBe('Legion Go')
    expect(is('LENOVO', '83L3')).toBe('Legion Go S')
    expect(is('LENOVO', '83N0')).toBe('Legion Go 2')
    expect(is('Micro-Star International Co., Ltd.', 'Claw 8 AI+ A2VM', 'MS-1T52')).toBe('MSI Claw')
    expect(is('AYANEO', 'AIR 1S')).toBe('AYANEO AIR 1S')
    expect(is('AYANEO', 'AYANEO 2S')).toBe('AYANEO 2S')
    expect(is('GPD', 'G1618-04')).toBe('GPD Win')
    expect(is('ONE-NETBOOK', 'ONEXPLAYER F1')).toBe('OneXPlayer')
    expect(is('Valve', 'Jupiter')).toBe('Steam Deck')
  })
  it('aren’t mixed up with other PCs from the same makers', () => {
    for (const [m, p, b] of [['ASUSTeK COMPUTER INC.', 'ROG Strix G16 G614JV', 'G614JV'], ['LENOVO', '82WK', 'LNVNB161216'], ['Micro-Star International Co., Ltd.', 'MS-7E12', 'MAG B650 TOMAHAWK'], ['AYANEO', 'AM02', 'AM02'], ['GPD', 'G1628-04', ''], ['Dell Inc.', 'XPS 15', '']]) expect(handheldOf({ maker: m, product: p, board: b })).toBeUndefined()
    // Its maker may still have told Windows.
    expect(handheldOf({ maker: 'Someone', product: 'New One', form: 46 })).toBe('this handheld')
  })
  it('are read from the registry', async () => {
    const tree = { 'HKEY_LOCAL_MACHINE\\HARDWARE\\DESCRIPTION\\SYSTEM\\BIOS': { path: '', values: { systemmanufacturer: 'LENOVO', systemproductname: '83E1' } } }
    expect(await readPc({ reg: async (k: string) => (/BIOS$/.test(k) ? tree : {}) } as unknown as Env)).toMatchObject({ maker: 'LENOVO', product: '83E1', form: undefined })
  })
  it('open the launcher over a game when three buttons are held, once each time', () => {
    const c = new Combo(500)
    expect(c.see([COMBO], 0)).toBe(false)
    expect(c.see([0x300], 200)).toBe(false) // let go of one
    expect(c.see([COMBO], 300)).toBe(false)
    expect(c.see([0, COMBO | 1], 900)).toBe(true)
    expect(c.see([COMBO], 1500)).toBe(false)
    expect(c.see([], 1600)).toBe(false)
    c.see([COMBO], 1700)
    expect(c.see([COMBO], 2300)).toBe(true)
  })
  it('offer their other drives for games', async () => {
    expect(await windowsDrives('C:\\Users\\me', async (p) => ['C:\\', 'D:\\', 'E:\\'].includes(p))).toEqual(['D:\\Games', 'E:\\Games'])
  })
})
