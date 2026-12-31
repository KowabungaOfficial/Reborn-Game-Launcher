import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { expect, it } from 'vitest'
import type { Game, Settings } from '../src/shared/types'
import { Carry, CARRIED, fit, STAYS } from '../src/main/carry'
import { Covers } from '../src/main/covers'
import { hourKey } from '../src/main/online/hours'
import { Trophies } from '../src/main/online/trophies'
import { folderCloud, put, read, tmp } from './helpers'

const USUAL = { theme: 'dark', style: 'usual', tint: 40, copies: true, keep: 5, umu: true, playButtons: false, modsMuted: [], medalPlace: 'bottom' } as unknown as Settings
const picture = (n: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(3000, n)])
const steam = (id: string, more: Partial<Game> = {}) => ({ id: `steam:${id}`, source: 'steam', sourceId: id, title: `Game ${id}`, installDir: '/x', ...more }) as Game

async function launcher(cloudDir: string, id: string, games: Game[], o: { settings?: Partial<Settings>; free?: number } = {}) {
  const dir = await tmp(), trophies = new Trophies(path.join(dir, 'trophies')), covers = new Covers(path.join(dir, 'covers'), async () => new Response(picture(99), { headers: { 'content-type': 'image/jpeg' } }) as any, (g) => g.sourceId)
  await trophies.init()
  const s = { ...USUAL, ...o.settings } as Settings, me = { at: 0 } as { at: number; name?: string; picture?: any; own?: Buffer }
  let asked = false
  const cloud = folderCloud(cloudDir), log: string[] = [], c = new Carry({
    dir, device: { id, name: `PC ${id}` }, version: '1.2.0', settings: () => s, usual: USUAL, apply: async (p) => { Object.assign(s, p) }, profile: () => ({ at: me.at, name: me.name, picture: me.picture }),
    async setProfile(p, own) { Object.assign(me, p, { own }); if (own) await put(path.join(dir, 'me.img'), own as any) }, picture: path.join(dir, 'me.img'), isPicture: (b) => b[0] === 0xff && b[1] === 0xd8, trophies, games: () => games, art: covers,
    arrived() {}, busy: () => false, free: () => o.free, changed() {}, asked: () => asked, async setAsked() { asked = true },
  })
  await c.init()
  covers.backup = (g, k) => c.saved(g, k)
  c.setCloud({ ...cloud, upload: (f, to) => { log.push(to); return cloud.upload(f, to) } })
  return { dir, c, s, me, trophies, covers, games, log, cover: (g: Game) => fs.readFile(covers.file(g.id, 'cover')) }
}
const names = async (d: string) => (await fs.readdir(d).catch(() => [])).sort()

it('knows for every setting if it comes along', async () => {
  const text = (await read('src/main/index.ts'))!, usual = /const DEFAULTS: Settings = \{([^]*?)\n\}/.exec(text)![1]!, keys = [...usual.matchAll(/(\w+):/g)].map((m) => m[1]!).filter((k) => k !== 'latest')
  expect(keys.length).toBeGreaterThan(25)
  expect(keys.filter((k) => !(k in CARRIED) && !STAYS.includes(k as keyof Settings))).toEqual([])
  expect(Object.keys(CARRIED).filter((k) => STAYS.includes(k as keyof Settings))).toEqual([])
})
it('takes what it can use from the settings of another version, and nothing else', () => {
  expect(fit({ theme: 'light', keep: 7, umu: false, cloudCopies: true, includeConfig: true, gameFolders: ['/etc'], installDir: '/x', theFuture: { a: 1 } })).toEqual({ theme: 'light', keep: 7, umu: false })
  expect(fit({ theme: 'hologram', keep: 'many', copies: 1, medalPlace: 'under the desk', proton: '/home/me/proton', modsMuted: [1], colors: 'red', padMaps: ['rm -rf'] })).toEqual({})
  expect(fit({ colors: { dark: { main: '#ff0000', evil: 'x' } } }).colors).toBeDefined()
  for (const x of [null, undefined, 5, 'x', [], [1], { __proto__: { theme: 'light' } }, { constructor: true, toString: 1 }]) expect(fit(x)).toEqual({})
})
it('offers a new launcher the settings of the one before, and gives the old ones back', async () => {
  const cloud = await tmp(), a = await launcher(cloud, 'aaa', [], { settings: { theme: 'light', keep: 9 } })
  await a.c.sync(); expect(a.c.view()).toMatchObject({ pcs: [], error: undefined }); expect(a.c.view().offer).toBeUndefined()
  const n = a.log.length; await a.c.sync(); expect(a.log.length).toBe(n) // nothing new, nothing sent
  const b = await launcher(cloud, 'bbb', []); await b.c.sync()
  expect(b.c.view().offer).toBe('aaa'); expect(b.c.view().pcs).toMatchObject([{ id: 'aaa', name: 'PC aaa' }])
  await b.c.use('aaa'); expect(b.s).toMatchObject({ theme: 'light', keep: 9 }); expect(b.c.view()).toMatchObject({ undo: true, offer: undefined })
  await b.c.use('back'); expect(b.s).toMatchObject({ theme: 'dark', keep: 5 }); expect(b.c.view().undo).toBeUndefined()
  // Somebody who has set things up already isn't asked.
  const c = await launcher(cloud, 'ccc', [], { settings: { keep: 50 } }); await c.c.sync(); expect(c.c.view().offer).toBeUndefined(); expect(c.c.view().pcs.length).toBe(2)
  a.s.keep = 12; await a.c.sync(); await c.c.sync(); await c.c.use('aaa'); expect(c.s.keep).toBe(12); expect((await names(path.join(cloud, '_launcher'))).filter((f) => /^settings-aaa/.test(f)).length).toBe(1)
})
it('survives a damaged backup', async () => {
  const cloud = await tmp(), bad = createHash('sha256').update('x').digest('hex').slice(0, 12)
  await put(path.join(cloud, `_launcher/settings-zzz-${bad}.json`), '{"v":1,"set'); await put(path.join(cloud, `_points/zzz-${bad}.gz`), 'no'); await put(path.join(cloud, `_artwork/steam_1-x.cover-c-abc-${bad}.img`), 'no picture')
  const a = await launcher(cloud, 'aaa', [steam('1')]); await a.c.sync(); expect(a.c.view().error).toBeUndefined(); expect(a.c.view().pcs).toEqual([])
})
it('brings name and picture along, and the newest change wins', async () => {
  const cloud = await tmp(), a = await launcher(cloud, 'aaa', []), b = await launcher(cloud, 'bbb', [])
  Object.assign(a.me, { at: 1000, name: 'KowabungaOfficial', picture: 'own' }); await put(path.join(a.dir, 'me.img'), picture(1) as any); await a.c.sync()
  await b.c.sync(); expect(b.me).toMatchObject({ at: 1000, name: 'KowabungaOfficial', picture: 'own' }); expect(b.me.own!.equals(picture(1))).toBe(true)
  Object.assign(b.me, { at: 2000, name: 'Kowabunga', picture: 'none' }); await b.c.sync(); await a.c.sync(); expect(a.me).toMatchObject({ at: 2000, name: 'Kowabunga', picture: 'none' })
  expect((await names(path.join(cloud, '_launcher'))).filter((f) => /^(profile|picture)/.test(f)).length).toBe(1)
})
it('gives the points and lists of all games back, also without signing in anywhere', async () => {
  const cloud = await tmp(), g = steam('10'), a = await launcher(cloud, 'aaa', [g, steam('11')]), item = (id: string, done: boolean) => ({ id, name: id, done, at: done ? 5000 : undefined, rarity: 50 })
  await a.trophies.put(g.id, 'steam', [item('x', true), item('y', false)], { key: hourKey(g) }); await a.trophies.put('retro:1', 'retro', [item('r', true)], { key: 'emu:snes/hero' }); const score = a.trophies.score; expect(score).toBeGreaterThan(1000)
  await a.c.sync()
  const b = await launcher(cloud, 'bbb', [steam('10')]); await b.c.sync()
  expect(b.trophies.score).toBe(score); expect(b.trophies.counts[g.id]).toMatchObject({ unlocked: 1, total: 2, from: 'steam', at: 0 }); expect((await b.trophies.list(g.id))!.items[0]).toMatchObject({ id: 'x', done: true }); expect(b.trophies.recent[0]).toMatchObject({ game: g.id, name: 'x' })
  // The store knows more by now: it counts once, not twice.
  await b.trophies.put(g.id, 'steam', [item('x', true), item('y', true)], { key: hourKey(g) }); expect(b.trophies.score).toBe(1000 + (score - a.trophies.counts[g.id]!.points!))
  const again = new Trophies(path.join(b.dir, 'trophies')); await again.init(); expect(again.score).toBe(b.trophies.score)
  await b.c.sync(); const n = b.log.length; await b.c.sync(); expect(b.log.length).toBe(n)
})
it('puts the artwork of the backup first, and keeps what somebody picks', async () => {
  const cloud = await tmp(), g = steam('20'), a = await launcher(cloud, 'aaa', [g, steam('21', { missing: true, owned: true })])
  await a.covers.setCustom(g, picture(1)); await a.covers.ensure(g); await a.covers.ensure(a.games[1]!); await a.c.sync()
  expect((await names(path.join(cloud, '_artwork'))).map((f) => f.replace(/-[0-9a-z]+-[0-9a-f]{12}\.img$/, ''))).toEqual([expect.stringMatching(/^steam_20-\w{6}\.cover-c$/), expect.stringMatching(/^steam_20-\w{6}\.hero-a$/)]) // not the one that is only owned
  // A new PC: the game shows up, and the picked cover comes before the one of the store.
  const b = await launcher(cloud, 'bbb', []); await b.c.sync(); const g2 = steam('20'); b.games.push(g2); await b.covers.ensure(g2)
  expect((await b.cover(g2)).equals(picture(1))).toBe(true); expect(g2.customCover).toBe(true)
  // Another PC that had the store's one already.
  const g3 = steam('20'), c = await launcher(cloud, 'ccc', [g3]); c.covers.backup = undefined; await c.covers.ensure(g3); expect((await c.cover(g3)).equals(picture(99))).toBe(true); await c.c.sync(); expect((await c.cover(g3)).equals(picture(1))).toBe(true); expect(c.log.some((x) => /_artwork/.test(x))).toBe(false)
  // Picked anew there: it goes everywhere, and only one stays in the cloud.
  await new Promise((r) => setTimeout(r, 5)); await c.covers.setCustom(g3, picture(2)); await c.c.sync(); await a.c.sync(); expect((await a.cover(g)).equals(picture(2))).toBe(true); expect((await names(path.join(cloud, '_artwork'))).length).toBe(2)
  const n = a.log.length; await a.c.sync(); await a.c.sync(); expect(a.log.length).toBe(n); expect(a.c.view().art).toEqual({ done: 2, total: 2 })
})
it('leaves artwork out when the cloud is too small for it', async () => {
  const cloud = await tmp(), g = steam('30'), a = await launcher(cloud, 'aaa', [g], { free: 1000 }); await a.covers.ensure(g); await a.c.sync()
  expect(a.c.view().error).toMatch(/enough space/); expect((await names(path.join(cloud, '_launcher'))).length).toBe(1); expect(await names(path.join(cloud, '_artwork'))).toEqual([])
})
