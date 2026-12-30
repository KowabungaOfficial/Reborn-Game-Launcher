import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { listFolder } from '../src/main/chooser'
import { deviceOf, hasGamingMode, Ratings } from '../src/main/deck'
import { cleanEnv, type Env } from '../src/main/env'
import { argGame, gameArg, readBinary, Shortcuts, writeBinary, type Entry } from '../src/main/shortcuts'
import { follow } from '../src/main/play'
import type { Game } from '../src/shared/types'
import { normal, pressed } from '../src/renderer/gamepad'

const dirs: string[] = []
const tmp = async () => { const d = await fs.mkdtemp(path.join(os.tmpdir(), 'rgld-')); dirs.push(d); return d }
afterAll(async () => { for (const d of dirs) await fs.rm(d, { recursive: true, force: true }) })
const linux = (home: string) => ({ platform: 'linux', home, xdgData: path.join(home, '.local', 'share'), xdgConfig: path.join(home, '.config') }) as Env

describe('where it runs', () => {
  it('knows a Steam Deck, and whether a desktop is there', () => {
    expect(deviceOf({ XDG_CURRENT_DESKTOP: 'gamescope', SteamDeck: '1' }, 'Valve', 'Jupiter')).toEqual({ name: 'Steam Deck', gaming: true })
    expect(deviceOf({ XDG_CURRENT_DESKTOP: 'KDE' }, 'Valve', 'Galileo')).toEqual({ name: 'Steam Deck', gaming: false })
    expect(deviceOf({ XDG_CURRENT_DESKTOP: 'gamescope' }, 'ASUSTeK', 'ROG Ally RC71L')).toEqual({ name: 'ROG Ally RC71L', gaming: true })
    expect(deviceOf({ XDG_CURRENT_DESKTOP: 'GNOME' }, 'Dell', 'XPS 15')).toEqual({ name: undefined, gaming: false })
  })
  it('knows that a PC has Gaming Mode, also from the desktop', async () => {
    const d = await tmp()
    expect(hasGamingMode(d, path.join(d, 'none'))).toBe(false)
    await fs.writeFile(path.join(d, 'gamescope-wayland.desktop'), '')
    expect([hasGamingMode(d, ''), hasGamingMode('/nowhere', path.join(d, 'gamescope-wayland.desktop'))]).toEqual([true, true])
  })
  it('keeps Steam’s overlay out of the games', () => {
    const before = process.env.LD_PRELOAD
    process.env.LD_PRELOAD = '/home/deck/.local/share/Steam/ubuntu12_32/gameoverlayrenderer.so:/home/deck/.local/share/Steam/ubuntu12_64/gameoverlayrenderer.so'
    expect(cleanEnv().LD_PRELOAD).toBeUndefined()
    process.env.LD_PRELOAD += ':/usr/lib/libmine.so'
    expect(cleanEnv().LD_PRELOAD).toBe('/usr/lib/libmine.so')
    if (before === undefined) delete process.env.LD_PRELOAD; else process.env.LD_PRELOAD = before
  })
})

describe('Valve’s ratings', () => {
  it('asks once for many games, and remembers', async () => {
    const dir = await tmp(), asked: any[] = []
    const fetch = async (u: string) => { const q = JSON.parse(new URL(u).searchParams.get('input_json')!); asked.push(q.ids.length); return new Response(JSON.stringify({ response: { store_items: q.ids.slice(0, 3).map((x: any, i: number) => ({ appid: x.appid, platforms: { steam_deck_compat_category: 3 - i } })) } })) }
    const r = new Ratings(path.join(dir, 'deck.json'), fetch as any)
    await r.init()
    expect(await r.look(Array.from({ length: 150 }, (_, i) => String(i + 1)))).toBe(true)
    expect(asked).toEqual([100, 50])
    expect(['1', '2', '3', '4', undefined].map((a) => r.of(a))).toEqual(['verified', 'playable', 'unsupported', undefined, undefined])
    const again = new Ratings(path.join(dir, 'deck.json'), fetch as any)
    await again.init()
    expect(await again.look(['1', '4'])).toBe(false)
    expect(again.of('1')).toBe('verified')
    expect(asked).toHaveLength(2)
  })
})

describe('Steam’s library', () => {
  const set = async () => {
    const home = await tmp(), steam = path.join(home, '.local', 'share', 'Steam'), user = path.join(steam, 'userdata', '4242', 'config')
    await fs.mkdir(path.join(steam, 'steamapps'), { recursive: true }); await fs.mkdir(user, { recursive: true })
    await fs.writeFile(path.join(user, 'localconfig.vdf'), '')
    return { home, user, file: path.join(user, 'shortcuts.vdf') }
  }
  it('reads and writes its list without losing anything', () => {
    const all: Entry[] = [['shortcuts', [['0', [['appid', -1234], ['AppName', 'Émile'], ['tags', [['0', 'x']]], ['LastPlayTime', 7]]]]]]
    expect(readBinary(writeBinary(all))).toEqual(all)
    expect(writeBinary([['a', 'b']]).toString('hex')).toBe('0161006200' + '08')
    expect(() => readBinary(Buffer.from([7, 65, 0]))).toThrow()
  })
  it('adds the launcher and a game while Steam is closed, with pictures', async () => {
    const { home, user, file } = await set(), cover = path.join(home, 'c.jpg')
    await fs.writeFile(cover, 'jpg')
    await fs.writeFile(file, writeBinary([['shortcuts', [['0', [['appid', 5], ['AppName', 'Mine'], ['Exe', '"/usr/bin/other"'], ['LaunchOptions', '']]]]]]))
    const s = new Shortcuts({ env: linux(home), exe: '/home/deck/Apps/Reborn.AppImage', running: async () => false, open: async () => { throw new Error('not now') } })
    await s.add({ title: 'Reborn Game Launcher', cover }); await s.add({ title: 'Ashen Lighthouse', game: 'epic:Lantern', cover }); await s.add({ title: 'Ashen Lighthouse', game: 'epic:Lantern' })
    const rows = (readBinary(await fs.readFile(file))[0]![1] as Entry[]).map(([k, e]) => [k, Object.fromEntries(e as any)] as [string, any])
    expect(rows.map(([k, e]) => [k, e.AppName, e.LaunchOptions])).toEqual([['0', 'Mine', ''], ['1', 'Reborn Game Launcher', ''], ['2', 'Ashen Lighthouse', gameArg('epic:Lantern')]])
    expect(rows[1]![1].Exe).toBe('"/home/deck/Apps/Reborn.AppImage"')
    const id = rows[2]![1].appid >>> 0
    expect(id).toBeGreaterThan(0x80000000)
    expect((await fs.readdir(path.join(user, 'grid'))).filter((f) => f.startsWith(String(id))).sort()).toEqual([`${id}.jpg`, `${id}p.jpg`])
    { const h = await s.have(); expect(h.launcher).toBe(true); expect(h.id).toBeGreaterThan(0x80000000); expect([...h.games.keys()]).toEqual(['epic:Lantern']) }
    await s.remove({ game: 'epic:Lantern' })
    expect(await s.have()).toMatchObject({ launcher: true, games: new Map() })
    expect((readBinary(await fs.readFile(file))[0]![1] as Entry[])).toHaveLength(2)
  })
  it('asks Steam itself while that is open', async () => {
    const { home, file, user } = await set(), cover = path.join(home, 'c.jpg'), links: string[] = []
    await fs.writeFile(cover, 'jpg')
    const s = new Shortcuts({
      env: linux(home), exe: '/opt/My Apps/reborn', running: async () => true, wait: 5,
      open: async (u) => {
        links.push(u)
        const at = decodeURIComponent(u.replace('steam://addnonsteamgame/', '')), text = await fs.readFile(at, 'utf8')
        expect(await fs.access(path.join(os.tmpdir(), 'addnonsteamgamefile')).then(() => true, () => false)).toBe(true)
        // Steam writes its list a moment later, with what the file says.
        const exec = /^Exec=(.*)$/m.exec(text)![1]!, cut = /^("(?:[^"\\]|\\.)*")\s*(.*)$/.exec(exec)!
        setTimeout(() => void fs.writeFile(file, writeBinary([['shortcuts', [['0', [['appid', -2000000000], ['AppName', /^Name=(.*)$/m.exec(text)![1]!], ['Exe', cut[1]!], ['ShortcutPath', at], ['LaunchOptions', cut[2]!]]]]]])), 20)
      },
    })
    await s.add({ title: 'Ashen Lighthouse', game: 'epic:Lantern', hero: cover })
    expect(links).toHaveLength(1)
    expect([...(await s.have()).games.keys()]).toEqual(['epic:Lantern'])
    expect((await fs.readdir(path.join(user, 'grid'))).sort()).toEqual(['2294967296.jpg', '2294967296_hero.jpg'])
    await expect(s.remove({ game: 'epic:Lantern' })).rejects.toThrow('Steam is open')
  })
  it('finds the game again in the start options', () => { expect(argGame(['x', gameArg('gog:1207 ä')])).toBe('gog:1207 ä'); expect(argGame(['x', '--hidden'])).toBeUndefined() })
})

describe('hours', () => {
  it('don’t count the time that a handheld slept', async () => {
    const real = Date.now, child = spawn('sleep', ['30'])
    let ahead = 0
    vi.spyOn(Date, 'now').mockImplementation(() => real() + ahead)
    const s = follow({ id: 'x', title: 'x', installDir: '/nowhere/at/all' } as Game, child, linux('/tmp'), new Set(), () => {}, { startWait: 1000, every: 25 })
    await new Promise((r) => setTimeout(r, 120))
    ahead = 2 * 3600_000 // the lid was closed for two hours
    await new Promise((r) => setTimeout(r, 120))
    ahead += 3 * 60_000 // a look that is late for other reasons still counts as sleep, never as play
    await new Promise((r) => setTimeout(r, 120))
    child.kill()
    const { minutes, seen } = await s.done
    vi.restoreAllMocks()
    expect(seen).toBe(true)
    expect(minutes).toBeLessThan(0.1)
  })
})

describe('controllers', () => {
  const held = (...on: number[]) => Array.from({ length: 11 }, (_, i) => ({ pressed: on.includes(i), value: on.includes(i) ? 1 : 0, touched: false }))
  it('reads the one that Steam makes up for every game', () => {
    const p = (b: number[], axes: number[]) => ({ mapping: '' as GamepadMappingType, buttons: held(...b), axes })
    expect([...pressed(p([0], [0, 0, -1, 0, 0, -1, 0, 0]))]).toEqual(['a'])
    expect([...pressed(p([7, 6, 10], [0, 0, -1, 0, 0, -1, 0, 0]))].sort()).toEqual(['back', 'r3', 'start'])
    expect([...pressed(p([], [0, 0, 1, 0, 0, -1, 0, 0]))]).toEqual(['lt'])
    expect([...pressed(p([], [0, 0, 0, 0, 0, 0, 0, 1]))]).toEqual(['down'])
    expect(normal(p([], [.5, .25, -1, .75, -.5, -1, 0, 0])).axes).toEqual([.5, .25, .75, -.5])
    // One that the browser knows is left as it is.
    expect([...pressed({ mapping: 'standard', buttons: held(9), axes: [0, 0, 0, 0] })]).toEqual(['start'])
  })
})

describe('choosing a folder inside the launcher', () => {
  it('shows folders, the right files, and makes new ones', async () => {
    const home = await tmp()
    await fs.mkdir(path.join(home, 'Games 10')); await fs.mkdir(path.join(home, 'Games 2')); await fs.mkdir(path.join(home, '.hidden')); await fs.mkdir(path.join(home, 'Downloads')); await fs.writeFile(path.join(home, 'a.exe'), 'x'); await fs.writeFile(path.join(home, 'b.txt'), 'x')
    const l = await listFolder(path.join(home, 'gone', 'deeper'), undefined, undefined, linux(home))
    expect(l.path).toBe(home)
    expect(l.rows.map((r) => r.name)).toEqual(['Downloads', 'Games 2', 'Games 10'])
    expect(l.places.slice(0, 2).map((p) => p.name)).toEqual(['Home', 'Downloads'])
    expect((await listFolder(home, ['exe'], undefined, linux(home))).rows.at(-1)).toEqual({ name: 'a.exe', dir: false, size: 1 })
    expect((await listFolder(home, undefined, 'New one', linux(home))).path).toBe(path.join(home, 'New one'))
    await expect(listFolder(home, undefined, '../out', linux(home))).rejects.toThrow('name')
  })
})
