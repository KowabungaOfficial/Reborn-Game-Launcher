import fs from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { Medals, type MedalHost } from '../src/main/medals'
import { locked, steamLanguage } from '../src/main/medals/ears'
import { put as put_, unpack } from '../src/main/medals/galaxy'
import { fromWine } from '../src/main/parts'
import { openChannel } from '../src/main/medals/channel'
import { readGpd, readList, readPlayStation, readPs3Unlocks, readRex, readRexNames, readStandIn } from '../src/main/medals/read'
import type { Trophy } from '../src/main/online/types'
import type { Game } from '../src/shared/types'
import { fakeEnv, fakeWindows, folderCloud, put, tmp } from './helpers'
import { soon } from './wire'

const FILETIME = (ms: number) => BigInt(ms + 11_644_473_600_000) * 10_000n
const WHEN = Date.UTC(2026, 5, 1, 12)
/** A profile's file as Xenia writes it. */
export function gpd(title: string, items: { id: number; name: string; got: string; how: string; score: number; done?: boolean; secret?: boolean; image?: Buffer }[]): Buffer {
  const u16 = (s: string) => { const b = Buffer.from(`${s}\0`, 'utf16le'); return b.swap16() }
  const parts: { kind: number; id: bigint; data: Buffer }[] = items.flatMap((x, i) => {
    const h = Buffer.alloc(28)
    h.writeUInt32BE(0x1c, 0); h.writeUInt32BE(x.id, 4); h.writeUInt32BE(100 + i, 8); h.writeUInt32BE(x.score, 12); h.writeUInt32BE((x.secret ? 0 : 8) | (x.done ? 0x20000 : 0), 16); if (x.done) h.writeBigUInt64BE(FILETIME(WHEN), 20)
    return [{ kind: 1, id: BigInt(x.id), data: Buffer.concat([h, u16(x.name), u16(x.got), u16(x.how)]) }, ...(x.image ? [{ kind: 2, id: BigInt(100 + i), data: x.image }] : [])]
  })
  parts.push({ kind: 5, id: 0x8000n, data: u16(title) })
  const slots = 512, free = 512, head = Buffer.alloc(24 + slots * 18 + free * 8)
  head.write('XDBF', 0, 'latin1'); head.writeUInt32BE(0x10000, 4); head.writeUInt32BE(slots, 8); head.writeUInt32BE(parts.length, 12); head.writeUInt32BE(free, 16); head.writeUInt32BE(1, 20)
  let at = 0
  parts.forEach((p, i) => { const e = 24 + i * 18; head.writeUInt16BE(p.kind, e); head.writeBigUInt64BE(p.id, e + 2); head.writeUInt32BE(at, e + 10); head.writeUInt32BE(p.data.length, e + 14); at += p.data.length })
  return Buffer.concat([head, ...parts.map((p) => p.data)])
}
const PNG = Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(600, 7)])
/** TROPUSR.DAT as RPCS3 writes it. */
function tropusr(done: Record<number, number>, count: number): Buffer {
  const head = Buffer.alloc(48 + 64); head.writeUInt32BE(0x818f54ad, 0); head.writeUInt32BE(2, 8)
  const four = Buffer.alloc(count * 0x60), six = Buffer.alloc(count * 0x70)
  for (const [i, type, size, from] of [[0, 4, 0x50, head.length], [1, 6, 0x60, head.length + four.length]] as const) { const t = 48 + i * 32; head.writeUInt32BE(type, t); head.writeUInt32BE(size, t + 4); head.writeUInt32BE(1, t + 8); head.writeUInt32BE(count, t + 12); head.writeBigUInt64BE(BigInt(from), t + 16) }
  for (let n = 0; n < count; n++) { const e = n * 0x70; six.writeUInt32BE(6, e); six.writeUInt32BE(0x60, e + 4); six.writeUInt32BE(n, e + 16); if (done[n]) { six.writeUInt32BE(1, e + 20); const t = BigInt(done[n]! + 62_135_596_800_000) * 1000n; six.writeBigUInt64BE(t, e + 32); six.writeBigUInt64BE(t, e + 40) } }
  return Buffer.concat([head, four, six])
}
const SFM = '<trophyconf version="1.1"><npcommid>NPWR00001_00</npcommid><title-name>Lantern Keep &amp; Friends</title-name><trophy id="000" hidden="no" ttype="P" pid="-1"><name>All of it</name><detail>Get everything.</detail></trophy><trophy id="001" hidden="yes" ttype="B" pid="000"><name>Quiet one</name><detail>Say nothing.</detail></trophy></trophyconf>'

describe('files of emulators and games', () => {
  it('reads an Xbox 360 profile', () => {
    const r = readGpd(gpd('Copper Sky', [{ id: 7, name: 'First Light', got: 'You lit it.', how: 'Light it.', score: 10, done: true, image: PNG }, { id: 9, name: 'Secret', got: 'Done', how: 'Hidden', score: 25, secret: true }]))!
    expect(r.title).toBe('Copper Sky')
    expect(r.items[0]).toMatchObject({ id: '7', name: 'First Light', about: 'You lit it.', points: 10, done: true, at: WHEN, hidden: false })
    expect(r.items[0]!.icon).toMatch(/^data:image\/png/)
    expect(r.items[1]).toMatchObject({ id: '9', about: 'Hidden', done: false, hidden: true })
    expect(readGpd(Buffer.from('XDBF'))).toBeNull(); expect(readGpd(Buffer.alloc(200))).toBeNull()
    const cut = gpd('X', [{ id: 1, name: 'A', got: 'B', how: 'C', score: 1 }]); expect(() => readGpd(cut.subarray(0, cut.length - 30))).not.toThrow()
  })
  it('reads trophies of the PlayStation 3 and 4', () => {
    const l = readPlayStation(SFM)
    expect(l).toMatchObject({ title: 'Lantern Keep & Friends', set: 'NPWR00001_00' }); expect(l.items.map((x) => [x.id, x.name, x.hidden, x.points])).toEqual([['0', 'All of it', false, 300], ['1', 'Quiet one', true, 15]])
    expect([...readPs3Unlocks(tropusr({ 1: WHEN }, 2))]).toEqual([['1', WHEN]]); expect(readPs3Unlocks(Buffer.alloc(10)).size).toBe(0)
    expect(readPlayStation('<trophyconf><trophy id="3" ttype="G" hidden="no" unlockstate="true" timestamp="1780315200"><name>x</name></trophy></trophyconf>').items[0]).toMatchObject({ id: '3', done: true, at: 1780315200000 })
  })
  it('reads what recompiled games and stand-ins write', () => {
    expect([...readRex(`# state\n\n[unlocked.12]\nfiletime = ${FILETIME(WHEN)}\n\n[unlocked.13]\nfiletime = 0\n`)]).toEqual([['12', WHEN], ['13', undefined]])
    expect(readRexNames('[[achievements]]\nid = 12\nlabel = "A \\"b\\""\nunachieved_description = \'Do it\'\ngamerscore = 20\n[[achievements]]\nid = 13\n')).toEqual([{ id: '12', name: 'A "b"', about: 'Do it', points: 20 }])
    expect([...readStandIn({ ACH_A: { earned: true, earned_time: WHEN / 1000 }, ACH_B: { earned: false, earned_time: 0 } })]).toEqual([['ACH_A', WHEN]])
    expect(readList({ format: 1, achievements: [{ id: 1, title: 'Feather', trigger: '0xH0019=2' }, { id: 1, title: 'Again' }, { id: 2 }] })).toMatchObject([{ id: '1', name: 'Feather', trigger: '0xH0019=2' }])
    expect(readList([{ name: 'ACH_1', displayName: { english: 'One' }, hidden: '1' }])).toMatchObject([{ id: 'ACH_1', name: 'One', hidden: true }])
  })
})

describe('the channel for recompiled games', () => {
  it('says hello, gets the rules and hears unlocks', async () => {
    const heard: string[] = [], c = await openChannel({ list: (l) => heard.push(`list ${l.length}`), got: (x, e) => heard.push(JSON.stringify(x) + e), progress: (id, s) => heard.push(`${id} ${s}`), rules: () => ({ achievements: [{ id: '1', trigger: '0xH01=1' }], unlocked: ['2'] }) }, false)
    const s = net.connect(c.address); let said = ''
    s.on('data', (d) => (said += d)); s.write('{"t":"hello","sdk":"1","console":"snes","memory":true}\n{"t":"native_list","achievements":[{"id":5,"title":"A"}]}\n{"t":"unl')
    await soon(() => said.includes('list') && said, 'the rules'); s.write('ock","id":1}\nnonsense\n{"t":"native","id":5,"earlier":true}\n{"t":"event","name":"boss"}\n{"t":"progress","id":1,"value":3,"target":4}\n')
    await soon(() => heard.length === 5, 'all of it')
    expect(said.trim().split('\n').map((x) => JSON.parse(x))).toEqual([{ t: 'quiet' }, { t: 'list', achievements: [{ id: 1, trigger: '0xH01=1' }], unlocked: [2] }])
    expect(heard).toEqual(['list 1', '{"id":"1"}false', '{"native":"5"}true', '{"event":"boss"}false', '1 0.75'])
    await c.close(); await expect(fs.stat(c.address)).rejects.toThrow()
  })
})

const STEAM: Record<string, any[]> = {
  620: [{ internal_name: 'A1', localized_name: 'Wake up', localized_desc: 'Survive.', icon: 'a.jpg', icon_gray: 'b.jpg', player_percent_unlocked: '91.5' }, { internal_name: 'A2', localized_name: 'Secret', hidden: true }],
  777: [{ internal_name: 'K1', localized_name: 'Keeper' }], 900: [],
}
async function maker(o: Partial<MedalHost> & { home?: string; id?: string } = {}) {
  const home = o.home ?? (await tmp()), asked: string[] = [], told: string[] = []
  const fetch: any = async (url: string) => {
    asked.push(url)
    const u = new URL(url)
    if (u.pathname.includes('storesearch')) return Response.json({ items: [{ type: 'app', id: 900, name: 'Portal 2 Soundtrack' }, { type: 'app', id: 620, name: 'Portal 2' }, { type: 'app', id: 777, name: 'Lantern Keep: Game of the Year Edition' }] })
    if (u.pathname.includes('GetGameAchievements')) return Response.json({ response: { achievements: STEAM[u.searchParams.get('appid')!] } })
    return new Response('', { status: 404 })
  }
  const env = o.env ?? fakeEnv(home)
  const m = new Medals({ dir: path.join(home, `medals-${o.id ?? 'one'}`), device: { id: o.id ?? 'one', name: 'PC' }, fetch, env, changed() {}, wanted: () => true, recomps: () => true, steam: () => undefined, galaxy: { files: path.join(__dirname, '../native/galaxy/bin'), minutes: () => 0, token: async () => null }, prefix: async () => undefined, atGog() {}, ears: { files: path.join(__dirname, '../native/steam/bin'), koffi: '', on: () => true, steam: async () => false, owned: () => false, player: () => 'Kowa', language: () => 'german' }, windows: async () => env, emulator: () => undefined, retro: { on: () => false, page: String, title: async () => null, trophies: async () => [] }, unlocked: (_g: Game, t: Trophy) => { told.push(t.name) }, ...o })
  await m.init()
  return { m, home, asked, told, env }
}
const game = (title: string, o: Partial<Game> = {}) => ({ id: `folder:${title}`, source: 'folder', sourceId: title, title, installDir: '', trackedMinutes: 0, addedAt: 0, ...o }) as Game

describe('achievements that the launcher keeps', () => {
  it('finds a list by name, also with another edition, and asks once', async () => {
    const { m, asked } = await maker(), l = (await m.of(game('Portal 2')))!
    expect(l.items.map((t) => [t.name, t.done, t.hidden])).toEqual([['Wake up', false, false], ['Secret', false, true]]); expect(l.source).toMatchObject({ kind: 'steam', hand: true, picked: false }); expect(l.items[0]!.icon).toMatch(/apps\/620\/a\.jpg$/)
    const n = asked.length; await m.of(game('Portal 2')); expect(asked.length).toBe(n)
    expect((await m.of(game('Lantern Keep')))!.items[0]!.name).toBe('Keeper')
    expect(await m.of(game('Nobody Knows This'))).toBeNull(); expect(m.settled(game('Nobody Knows This'))).toBe(true)
  })
  it('ticks off, takes back and keeps both apart on two PCs', async () => {
    const cloudDir = await tmp(), a = await maker({ id: 'aa' }), b = await maker({ id: 'bb' }), g = game('Portal 2'), done = async (m: Medals) => (await m.of(g))!.items.filter((t) => t.done).map((t) => t.id)
    a.m.setCloud(folderCloud(cloudDir)); b.m.setCloud(folderCloud(cloudDir)); await a.m.idle(); await b.m.idle()
    await a.m.tick(g, 'A1', true); await a.m.sync(); await b.m.sync(); expect(await done(b.m)).toEqual(['A1'])
    await b.m.tick(g, 'A2', true); await new Promise((r) => setTimeout(r, 5)); await b.m.tick(g, 'A1', false); await b.m.sync(); await a.m.sync(); expect(await done(a.m)).toEqual(['A2'])
    expect((await fs.readdir(path.join(cloudDir, '_achievements'))).sort()).toEqual(['aa.json', 'bb.json'])
    // A new installation of the same PC gets its own part back.
    const c = await maker({ id: 'aa' }); c.m.setCloud(folderCloud(cloudDir)); await c.m.sync(); expect(await done(c.m)).toEqual(['A2'])
    await expect(a.m.tick(g, 'NOPE', true)).rejects.toThrow()
  })
  it('takes another list, none, or one from a file', async () => {
    const { m, home } = await maker(), g = game('Portal 2')
    expect((await m.choices(g)).map((c) => c.title)).toEqual(['Portal 2', 'Lantern Keep: Game of the Year Edition'])
    expect((await m.choices(g, 'https://store.steampowered.com/app/777/x/'))[0]).toMatchObject({ kind: 'steam', id: '777' }); await expect(m.choices(g, 'https://retroachievements.org/game/5')).rejects.toThrow('RetroAchievements')
    await m.pick(g, { kind: 'steam', id: '777', title: 'Lantern Keep' }); expect((await m.of(g))!.items[0]!.name).toBe('Keeper')
    await m.pick(g, { kind: 'none', id: '' }); expect(await m.of(g)).toBeNull(); await m.pick(g); expect((await m.of(g))!.items).toHaveLength(2)
    await put(path.join(home, 'l.json'), '{"format":1,"source":"events","achievements":[{"id":4,"title":"Boss","event":"beat_boss"}]}'); await m.pickFile(g, path.join(home, 'l.json')); expect((await m.of(g))!).toMatchObject({ source: { kind: 'file', name: 'l.json' }, items: [{ id: '4', name: 'Boss' }] })
    await put(path.join(home, 'bad.json'), '{"x":1}'); await expect(m.pickFile(g, path.join(home, 'bad.json'))).rejects.toThrow('no list')
  })
  it('notices what a running game writes, once', async () => {
    const home = await tmp(), env = fakeWindows(home), dir = path.join(home, 'Game'), { m, told } = await maker({ home, env }), g = game('Something Else', { installDir: dir, launch: { kind: 'exe', exe: path.join(dir, 'x.exe') } }), save = path.join(env.appData, 'GSE Saves', '620', 'achievements.json')
    await put(path.join(dir, 'bin', 'steam_settings', 'steam_appid.txt'), '620\n'); await put(save, JSON.stringify({ A2: { earned: true, earned_time: WHEN / 1000 } }))
    const w = await m.watch(g); expect(Object.keys(w.env)).toEqual(['RL_SESSION']); expect(told).toEqual([])
    await put(save, JSON.stringify({ A2: { earned: true, earned_time: WHEN / 1000 }, A1: { earned: true, earned_time: Math.round(Date.now() / 1000) } })); await w.stop(0)
    expect(told).toEqual(['Wake up']); const l = (await m.of(g))!; expect(l.source.auto).toBe(true); expect(l.items.every((t) => t.done)).toBe(true); expect(l.items[1]!.at).toBe(WHEN)
    // Taken back by hand, it doesn't return from the old file.
    await m.tick(g, 'A2', false); expect((await m.of(g))!.items[1]!.done).toBe(false)
  })
  it('hears a recompiled game with its own list, and one with rules from a file', async () => {
    const home = await tmp(), { m, told } = await maker({ home, wanted: () => false }), g = game('Old Hero Recompiled', { installDir: path.join(home, 'g'), launch: { kind: 'exe', exe: '/bin/true' } })
    let w = await m.watch(g), s = net.connect(w.env.RL_SESSION!); s.write('{"t":"hello","sdk":"1","console":"x360","memory":false}\n{"t":"native_list","achievements":[{"id":1,"title":"One","gamerscore":10},{"id":2,"title":"Two","gamerscore":20}]}\n{"t":"native","id":1,"earlier":true}\n{"t":"native","id":2}\n{"t":"native","id":2}\n')
    await soon(() => told.length, 'an unlock'); await w.stop(0); expect(told).toEqual(['Two']); expect(await m.of(g)).toMatchObject({ source: { kind: 'game', hand: false }, items: [{ id: '1', done: true, points: 10 }, { id: '2', done: true }] })
    await put(path.join(home, 'l.json'), '{"format":1,"source":"memory","achievements":[{"id":4,"title":"Boss","trigger":"0xH01=1"},{"id":5,"title":"End","event":"end"}]}'); await m.pickFile(g, path.join(home, 'l.json'))
    w = await m.watch(g); s = net.connect(w.env.RL_SESSION!); let said = ''; s.on('data', (d) => (said += d)); s.write('{"t":"hello","sdk":"1","console":"snes","memory":true}\n'); await soon(() => said.includes('0xH01=1'), 'its rules')
    s.write('{"t":"unlock","id":4}\n{"t":"event","name":"end"}\n'); await soon(() => told.length === 3, 'both'); await w.stop(0); expect(told.slice(1)).toEqual(['Boss', 'End'])
  })
  it('listens to a game that asks Steam, after it ran without Steam', async () => {
    const home = await tmp(), told: string[] = [], dir = path.join(home, 'Game'), exe = path.join(dir, 'Bin', 'x.exe'), dll = path.join(dir, 'Engine/Binaries/ThirdParty/Steamworks/Steamv147/Win64/steam_api64.dll')
    let steam = false, mine = false
    const { m } = await maker({ home, unlocked: (_g, t) => void told.push(t.name), ears: { files: path.join(__dirname, '../native/steam/bin'), koffi: '', on: () => true, steam: async () => steam, owned: () => mine, player: () => 'Kowa', language: () => 'german' } })
    await put(exe, 'MZ'); await put(path.join(dir, 'Bin', 'steam_appid.txt'), '620'); await put(dll, 'x SteamClientDll x')
    const g = game('Aperture', { installDir: dir, launch: { kind: 'exe', exe } }), hears = async () => (await m.of(g))?.hears?.now
    expect(await hears()).toBe('wait')
    // With Steam open nobody knows who answered it, unless the game isn't one of the person's own there.
    steam = mine = true; let w = await m.watch(g); expect(w.starter).toBeUndefined(); expect(await w.stop(30)).toBeUndefined(); expect(await hears()).toBe('wait')
    steam = mine = false; w = await m.watch(g); expect(await w.stop(1)).toBeUndefined(); w = await m.watch(g); expect(await w.stop(5)).toBe('ready'); expect(await hears()).toBe('on')
    await m.tick(g, 'A2', true)
    w = await m.watch(g); expect(w.env).toMatchObject({ RGL_STEAM_APP: '620', SteamAppId: '620', RGL_PLAYER: 'Kowa', RGL_LANGUAGE: 'german' }); expect(w.env.RGL_STEAM).toMatch(/^Z:\\/); expect(path.basename(w.starter!)).toBe('rgl-start.exe')
    const out = fromWine(w.env.RGL_STEAM!); expect(await fs.readFile(path.join(out, 'list.txt'), 'utf8')).toBe('A1\t0\tWake up\tSurvive.\nA2\t1\tSecret\t\n'); expect(await fs.readFile(path.join(out, 'unlocked.txt'), 'utf8')).toMatch(/^A2\t\d{10}\n$/)
    expect((await fs.readdir(path.dirname(w.starter!))).sort()).toEqual(['rgl-start.exe', 'rgl-steam.dll', 'rgl-steam64.dll'])
    await put(path.join(out, 'here.txt'), '1'); await put(path.join(out, 'progress.txt'), 'A1\t3\t10\n'); await put(path.join(out, 'unlocked.txt'), `A2\t5\nACH_NOT_LISTED\t${WHEN / 1000}\n`)
    await soon(() => told.length, 'the first one'); expect((await m.of(g))!.items.map((t) => [t.name, t.done, t.share])).toEqual([['Wake up', false, 0.3], ['Secret', true, undefined], ['Not listed', true, undefined]])
    await put(path.join(out, 'unlocked.txt'), `A2\t5\nACH_NOT_LISTED\t${WHEN / 1000}\nA1\t${WHEN / 1000}\n`); expect(await w.stop(12)).toBe('first'); expect(told).toEqual(['Not listed', 'Wake up'])
    w = await m.watch(g); await put(path.join(out, 'here.txt'), '1'); expect(await w.stop(0.1)).toBeUndefined() // only the first time says something
    // While Steam is open, its own games are left to it.
    steam = mine = true; w = await m.watch(g); expect(w.starter).toBeUndefined(); await w.stop(3); steam = mine = false
    await m.ears.set(g, false); expect(await hears()).toBe('off'); w = await m.watch(g); expect(w.starter).toBeUndefined(); await w.stop(3)
  })
  it('turns itself off for a game that closes, and leaves others alone', async () => {
    const home = await tmp(), { m } = await maker({ home }), make = async (name: string, files: Record<string, string>, o: Partial<Game> = {}) => { for (const [f, t] of Object.entries(files)) await put(path.join(home, name, f), t); return game(name, { installDir: path.join(home, name), launch: { kind: 'exe', exe: path.join(home, name, 'x.exe') }, ...o }) }, real = 'x SteamClientDll x'
    const g = await make('Portal 2', { 'x.exe': 'MZ', 'steam_api.dll': real }); let w = await m.watch(g); await w.stop(9); w = await m.watch(g); await put(path.join(fromWine(w.env.RGL_STEAM!), 'here.txt'), '1'); expect(await w.stop(0.2)).toBe('quit'); expect(await m.ears.state(g)).toBe('off')
    const lock = Buffer.alloc(600); lock.writeUInt32LE(64, 60); lock.write('PE\0\0', 64); lock.writeUInt16LE(2, 70); lock.writeUInt16LE(240, 84); lock.write('.text', 328); lock.write('.bind', 368); await fs.writeFile(path.join(home, 'lock.exe'), lock); expect(await locked(path.join(home, 'lock.exe'))).toBe(true); expect(await locked(path.join(home, 'Portal 2', 'x.exe'))).toBe(false)
    const none = [await make('A', { 'x.exe': 'MZ', 'steam_api.dll': 'something else' }), await make('B', { 'x.exe': 'MZ', 'steam_api.dll': real, 'steam_settings/x': '1' }), await make('C', { 'x.exe': 'MZ', 'steam_api.dll': real }, { source: 'steam' }), await make('D', { 'x.exe': 'MZ' }), await make('E', { 'x.exe': 'MZ', 'steam_api.dll': real }, { emu: { system: 'x' } as any })]
    await fs.writeFile(path.join(home, 'B2.exe'), lock); none.push(await make('F', { 'steam_api.dll': real })); await fs.copyFile(path.join(home, 'lock.exe'), path.join(home, 'F', 'x.exe'))
    for (const x of none) expect([x.title, await m.ears.asks(x)]).toEqual([x.title, null])
    expect(['de-AT', 'pt-BR', 'pt-PT', 'zh-TW', 'zh-CN', 'en-US', 'xx'].map(steamLanguage)).toEqual(['german', 'brazilian', 'portuguese', 'tchinese', 'schinese', 'english', 'english'])
  })
  it('answers a GOG game in Galaxy’s place, with and without an account', async () => {
    const home = await tmp(), told: string[] = [], theirs: [string, string[]][] = [], posts: [string, any][] = [], dir = path.join(home, 'Game'), exe = path.join(dir, 'x.exe'), port = 20000 + Math.floor(Math.random() * 20000)
    process.env.RGL_GALAXY_PORT = String(port)
    let account = false, up = true
    const fetch: any = async (url: string, init: any = {}) => {
      if (url.includes('GetGameAchievements')) return Response.json({ response: { achievements: STEAM[new URL(url).searchParams.get('appid')!] } })
      if (url.includes('gameplay.gog.com')) { if (!up) throw new Error('offline'); if (init.method === 'POST') { posts.push([url.split('/').slice(-2).join('/'), JSON.parse(init.body)]); return new Response('') } return Response.json(url.endsWith('stats') ? { items: [{ stat_id: '61', stat_key: 'kills', type: 'int', value: 3, increment_only: false }] } : { achievements_mode: 'all_visible', items: [{ achievement_id: '50000000000000011', achievement_key: 'K1', name: 'Reach the mill ', description: 'x', visible: true, date_unlocked: null }, { achievement_id: '50000000000000012', achievement_key: 'K2', name: 'Hidden', visible: false, date_unlocked: '2026-12-01T10:00:00+0000' }] }) }
      return new Response('', { status: 404 })
    }
    const { m } = await maker({ home, fetch, steam: () => '620', unlocked: (_g, t) => void told.push(t.name), atGog: (_g, items, id) => void theirs.push([id, items.filter((t) => t.done).map((t) => t.id)]), galaxy: { files: path.join(__dirname, '../native/galaxy/bin'), minutes: () => 7, token: async () => (account ? { access: 'A', refresh: 'R', user: '123' } : null) } })
    await put(exe, 'MZ'); await put(path.join(dir, 'Galaxy64.dll'), 'x'); await put(path.join(dir, 'goggame-9.info'), '{"clientId":"500100001"}')
    const g = game('Aperture', { installDir: dir, launch: { kind: 'exe', exe } }); expect((await m.of(g))!.hears).toEqual({ by: 'gog', now: 'on' })
    const talk = async (...ask: [number, Buffer][]) => { const s = net.connect(port, '127.0.0.1'), out: [number, Map<number, any[]>][] = []; let b = Buffer.alloc(0); s.on('data', (d) => { b = Buffer.concat([b, d as Buffer]); while (b.length > 2 && b.length >= 2 + b.readUInt16BE(0)) { const n = b.readUInt16BE(0), h = unpack(b.subarray(2, 2 + n)), z = Number(h.get(3)?.[0] ?? 0); if (b.length < 2 + n + z) break; out.push([Number(h.get(2)![0]), unpack(b.subarray(2 + n, 2 + n + z))]); b = b.subarray(2 + n + z) } }); ask.forEach(([t, x], i) => { const head = Buffer.concat([put_.num(1, 1), put_.num(2, t), put_.num(3, x.length), put_.num(4, i + 1)]), l = Buffer.alloc(2); l.writeUInt16BE(head.length); s.write(Buffer.concat([l, head, x])) }); await soon(() => out.filter((x) => x[0] !== 58).length === ask.length, 'the answers'); s.destroy(); return out }
    const hello: [number, Buffer] = [3, Buffer.concat([put_.text(1, '500100001'), put_.text(2, 'secret')])]
    // Without an account: the names from the launcher's list, kept by the launcher.
    let w = await m.watch(g); expect(w.env.RGL_GALAXY).toMatch(/^Z:.*rgl-galaxy\.exe$/); expect(path.basename(w.starter!)).toBe('rgl-start.exe')
    let r = await talk(hello, [23, Buffer.alloc(0)], [43, Buffer.alloc(0)]); expect(r.map((x) => x[0])).toEqual([58, 4, 24, 44]); expect(r[1]![1].has(1)).toBe(false); expect(r[1]![1].get(4)!.toString()).toBe('Kowa'); expect(Number(r[3]![1].get(1)![0])).toBe(7)
    const all = r[2]![1].get(1)!.map((x: Buffer) => unpack(x)); expect(all.map((x) => x.get(2)!.toString())).toEqual(['A1', 'A2'])
    await talk(hello, [25, Buffer.concat([put_.long(1, all[0]!.get(1)![0] as bigint), put_.word(2, WHEN / 1000)])]); await soon(() => told.length, 'the pop-up'); expect(told).toEqual(['Wake up']); await w.stop(5); expect((await m.of(g))!.items.filter((t) => t.done).map((t) => [t.id, t.at])).toEqual([['A1', WHEN]])
    // With one: GOG's own list, and GOG hears of it. Without a connection it is told the next time.
    account = true; w = await m.watch(g); r = await talk(hello, [15, Buffer.alloc(0)], [23, Buffer.alloc(0)]); expect(r[1]![1].get(1)!.toString()).toBe('R'); expect(r[1]![1].get(3)![0]).toBe((2n << 56n) | 123n); expect(r[2]![1].get(1)!.length).toBe(1); expect(unpack(r[3]![1].get(1)![1]).get(8)![0]).toBe(BigInt(Date.UTC(2026, 11, 1, 10) / 1000))
    up = false; await talk(hello, [25, Buffer.concat([put_.long(1, '50000000000000011'), put_.word(2, WHEN / 1000)])]); await soon(() => theirs.length, 'the list'); expect(theirs).toEqual([['K1', ['K1', 'K2']]]); await w.stop(5); expect(posts).toEqual([])
    up = true; w = await m.watch(g); await talk(hello, [17, Buffer.concat([put_.long(1, 61n), put_.num(2, 1), put_.num(4, 9)])]); await w.stop(5); expect(posts).toEqual([['achievements/50000000000000011', { date_unlocked: new Date(WHEN).toISOString().replace('.000Z', '+0000') }], ['stats/61', { value: 9 }]]); expect((await m.atGog(g)).map((t) => [t.name, t.done])).toEqual([['Reach the mill', true], ['Hidden', true]])
    delete process.env.RGL_GALAXY_PORT
  })
  it('reads the trophies of an emulator', async () => {
    const home = await tmp(), at = path.join(home, 'rpcs3'), set = path.join(at, 'dev_hdd0/home/00000001/trophy/NPWR00001_00'), emu = { id: 'rpcs3', at }, { m } = await maker({ home, emulator: () => emu })
    await put(path.join(set, 'TROPCONF.SFM'), SFM); await fs.writeFile(path.join(set, 'TROPUSR.DAT'), tropusr({ 1: WHEN }, 2)); await fs.writeFile(path.join(set, 'TROP001.PNG'), PNG)
    const g = game('Lantern Keep & Friends', { emu: { system: 'ps3', rom: path.join(home, 'roms/x/PS3_GAME/USRDIR/EBOOT.BIN'), name: 'x', saveName: 'x' } }), l = (await m.of(g))!
    expect(l).toMatchObject({ source: { kind: 'emulator', name: 'RPCS3' }, items: [{ id: '0', done: false }, { id: '1', done: true, at: WHEN, hidden: false }] }); expect(await m.icon(l.items[1]!.icon!.slice(12))).toEqual(PNG); expect(await m.icon('../x')).toBeNull()
    Object.assign(emu, { id: 'xenia', at: path.join(home, 'xenia') }); const d = path.join(home, 'xenia/content/E0300000A1B2C3D4/FFFE07D1/00010000/E0300000A1B2C3D4'); await fs.mkdir(d, { recursive: true }); await fs.writeFile(path.join(d, '4D5307E6.gpd'), gpd('Lantern Keep & Friends', [{ id: 3, name: 'Three', got: 'a', how: 'b', score: 5, done: true }]))
    expect((await m.of(game('Lantern Keep & Friends', { emu: { system: 'xbox360', rom: '/x.iso', name: 'x', saveName: 'x', titleId: '4D5307E6' } })))!.items[0]).toMatchObject({ name: 'Three', done: true })
    Object.assign(emu, { id: 'shadps4', at: path.join(home, 'shad') }); await put(path.join(home, 'shad/trophy/NPWR00001_00/Xml/TROP.XML'), SFM); await put(path.join(home, 'shad/home/1000/trophy/NPWR00001_00.xml'), '<trophyconf><trophy id="0" unlockstate="true" timestamp="1780315200"><name>x</name></trophy></trophyconf>')
    expect((await m.of(game('Lantern Keep & Friends', { emu: { system: 'ps4', rom: '/x', name: 'x', saveName: 'x', titleId: 'CUSA00001' } })))!.items.map((t) => t.done)).toEqual([true, false])
  })
})
