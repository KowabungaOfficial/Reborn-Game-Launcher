import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { Artwork, fromSource } from '../src/main/artwork'
import { BoxArt } from '../src/main/emu/art'
import { GridDb } from '../src/main/griddb'
import { WebPictures } from '../src/main/pictures'
import { Vault } from '../src/main/online/vault'
import type { Game } from '../src/shared/types'
import { put, tmp } from './helpers'

const pc = { id: 'folder:x', title: 'Copper Sky', source: 'folder', sourceId: 'x', installDir: '/x' } as Game
const ds = { id: 'emulator:x', title: 'Copper Sky', source: 'emulator', sourceId: 'x', installDir: '/x', emu: { system: 'nds', rom: '/roms/Copper Sky (USA).nds', name: 'Copper Sky (USA)', tags: 'USA', saveName: 'x' } } as Game
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(3000, 5)]), PNG = Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n'), Buffer.alloc(900, 5)])

async function maker(answer: (u: URL, init: any) => Response | undefined) {
  const dir = await tmp(), asked: { url: string; init: any }[] = []
  const fetch: any = async (url: string, init: any) => { asked.push({ url, init }); return answer(new URL(url), init) ?? new Response('', { status: 404 }) }
  const vault = new Vault(path.join(dir, 'v.bin'), 's'); await vault.load()
  const box = new BoxArt({ dir, fetch, shrink: () => null, other: async () => null })
  return { a: new Artwork({ vault, fetch, grid: new GridDb(vault, fetch), box, dir, steam: () => undefined }), asked, dir, fetch, box }
}
const never = (() => { throw new Error('no window') }) as any

describe('artwork from many places', () => {
  it('shows SteamGridDB first, then IGDB, then the rest, and only what fits', async () => {
    const { a } = await maker(() => undefined)
    expect(a.for(pc, 'cover')).toEqual(['steamgriddb', 'igdb', 'screenscraper', 'steam', 'gog', 'thegamesdb', 'wikipedia'])
    expect(a.for(ds, 'cover')).toEqual(['steamgriddb', 'igdb', 'screenscraper', 'gametdb', 'steam', 'libretro', 'thegamesdb', 'wikipedia'])
    expect(a.for(ds, 'hero')).toEqual(['steamgriddb', 'igdb', 'screenscraper', 'steam', 'libretro', 'thegamesdb'])
    expect(a.views().filter((v) => v.on).map((v) => v.id)).toEqual(['gametdb', 'steam', 'gog', 'libretro', 'wikipedia'])
    await expect(a.look(pc, 'cover', 'igdb')).rejects.toThrow('connected')
  })
  it('signs in to IGDB with a client and its secret', async () => {
    let good = 0
    const { a, asked } = await maker((u, i) => {
      if (u.host === 'id.twitch.tv') return String(i.body).includes('client_secret=right') ? Response.json({ access_token: `t${++good}`, expires_in: 5000 }) : Response.json({ message: 'invalid client secret' }, { status: 403 })
      if (u.host === 'api.igdb.com') return i.headers.Authorization === 'Bearer t1' && asked.filter((x) => x.url.includes('igdb.com/v4')).length === 2 ? new Response('{}', { status: 401 }) : Response.json([{ id: 2, name: 'Copper Sky 2' }, { id: 1, name: 'Copper Sky', first_release_date: 946684800, cover: { image_id: 'co1', width: 600, height: 800 }, game_localizations: [{ region: { name: 'Japan' }, cover: { image_id: 'co2' } }], artworks: [{ image_id: 'ar1', width: 1920, height: 1080 }, { image_id: 'tall', width: 500, height: 900 }], screenshots: [{ image_id: 'sc1', width: 1280, height: 720 }] }])
    })
    await expect(a.connect('igdb', { id: 'me', secret: 'wrong' }, never)).rejects.toThrow('client ID'); await a.connect('igdb', { id: 'me', secret: 'right' }, never); expect(a.views()[1]).toMatchObject({ on: true, own: true })
    const l = await a.look(pc, 'cover', 'igdb'); expect(l.games).toEqual([{ id: '1', name: 'Copper Sky', year: 2000 }, { id: '2', name: 'Copper Sky 2', year: undefined }]); expect(l.pictures.map((p) => [p.url, p.note])).toEqual([['https://images.igdb.com/igdb/image/upload/t_original/co1.jpg', undefined], ['https://images.igdb.com/igdb/image/upload/t_original/co2.jpg', 'Japan']])
    expect((await a.look(pc, 'hero', 'igdb')).pictures.map((p) => p.id)).toEqual(['ar1', 'sc1']); expect(good).toBe(2) // the key ran out in between
    await a.forget('igdb'); expect(a.views()[1]!.on).toBe(false)
  })
  it('keeps the sign-in to ScreenScraper out of its addresses', async () => {
    const { a, asked } = await maker((u) => {
      const q = u.searchParams
      if (q.get('devid') !== 'dev') return new Response('Erreur de login : Vérifier vos identifiants développeur !', { status: 403 })
      if (q.get('sspassword') !== 'geheim') return new Response('Erreur de login : Vérifier vos identifiants !', { status: 403 })
      if (u.pathname.includes('mediaJeu')) return new Response(PNG, { headers: { 'content-type': 'image/png' } })
      return Response.json({ response: { jeux: [{ id: 9, noms: [{ region: 'us', text: 'Copper Sky' }], dates: [{ text: '2006-01-02' }], medias: [{ type: 'box-2D', region: 'us', url: 'https://neoclone.screenscraper.fr/api2/mediaJeu.php?devid=dev&devpassword=dp&softname=x&ssid=me&sspassword=geheim&jeuid=9&media=box-2D(us)' }, { type: 'fanart', url: 'https://neoclone.screenscraper.fr/api2/mediaJeu.php?devid=dev&jeuid=9&media=fanart' }] }] } })
    })
    await expect(a.connect('screenscraper', { user: 'me', password: 'geheim' }, never)).rejects.toThrow('all of it'); await expect(a.connect('screenscraper', { user: 'me', password: 'geheim', dev: 'x', devPassword: 'dp' }, never)).rejects.toThrow('developer'); await expect(a.connect('screenscraper', { user: 'me', password: 'no', dev: 'dev', devPassword: 'dp' }, never)).rejects.toThrow('user name')
    await a.connect('screenscraper', { user: 'me', password: 'geheim', dev: 'dev', devPassword: 'dp' }, never)
    const l = await a.look(ds, 'cover', 'screenscraper'); expect(l).toMatchObject({ games: [{ id: '9', name: 'Copper Sky', year: 2006 }], pictures: [{ note: 'US' }] }); expect(JSON.stringify(l)).not.toMatch(/geheim|devpass|ssid/); expect(asked.at(-1)!.url).toContain('systemeid=15')
    expect(await a.get('screenscraper', l.pictures[0]!.url)).toEqual(PNG); expect(asked.at(-1)!.url).toContain('sspassword=geheim'); expect(a.dress('https://example.org/x')).toBe('https://example.org/x')
  })
  it('finds the boxes of every region at GameTDB', async () => {
    const { a } = await maker((u, i) => {
      if (u.pathname === '/dstdb.txt') return new Response('TITLES = https://www.gametdb.com\r\nACSE = Copper Sky\r\nACSJ = Copper Sky\r\nACSP = Copper Sky\r\nBZZE = Copper Sky Party\r\nAAAE = Other\r\n')
      return i.method === 'HEAD' && ['/ds/coverHQ/US/ACSE.jpg', '/ds/coverM/JA/ACSJ.jpg', '/ds/coverHQ/US/BZZE.jpg'].includes(u.pathname) ? new Response(null, { headers: { 'content-type': 'image/jpeg' } }) : undefined
    })
    const l = await a.look(ds, 'cover', 'gametdb'); expect(l.games.map((g) => g.name)).toEqual(['Copper Sky', 'Copper Sky Party']); expect(l.pictures.map((p) => p.note)).toEqual(['America', 'Japan'])
    expect((await a.look(ds, 'cover', 'gametdb', l.games[1]!.id)).pictures[0]!.url).toBe('https://art.gametdb.com/ds/coverHQ/US/BZZE.jpg')
  })
  it('asks Steam, GOG, TheGamesDB and Wikipedia', async () => {
    const { a } = await maker((u) => {
      if (u.pathname.includes('storesearch')) return Response.json({ items: [{ type: 'app', id: 5, name: 'Copper Sky' }] })
      if (u.pathname.includes('GetItems')) return Response.json({ response: { store_items: [{ success: 1, name: 'Copper Sky', assets: { asset_url_format: 'steam/apps/5/${FILENAME}?t=1', library_capsule_2x: 'aa/library_capsule_2x.jpg', library_hero: 'bb/library_hero.jpg' }, screenshots: { all_ages_screenshots: [{ filename: 'steam/apps/5/ss_1.jpg?t=1' }] } }] } })
      if (u.host === 'catalog.gog.com') return Response.json({ products: [{ id: '7', title: 'Copper Sky', releaseDate: '2001.02.03', coverVertical: 'https://images.gog-statics.com/v.jpg', galaxyBackgroundImage: 'https://images.gog-statics.com/b.jpg', screenshots: ['https://images.gog-statics.com/s_{formatter}.jpg'] }] })
      if (u.host === 'api.thegamesdb.net') return u.searchParams.get('apikey') !== 'k' ? Response.json({}, { status: 403 }) : u.pathname.endsWith('Images') ? Response.json({ data: { base_url: { original: 'https://cdn.thegamesdb.net/o/', medium: 'https://cdn.thegamesdb.net/m/' }, images: { 3: [{ id: 1, filename: 'f.jpg', resolution: '1920x1080' }] } } }) : Response.json({ data: { games: [{ id: 3, game_title: 'Copper Sky', release_date: '2001-02-03' }] }, include: { boxart: { base_url: { original: 'https://cdn.thegamesdb.net/o/', medium: 'https://cdn.thegamesdb.net/m/' }, data: { 3: [{ id: 1, side: 'back', filename: 'x.jpg' }, { id: 2, side: 'front', filename: 'y.jpg' }] } } } })
      if (u.host === 'en.wikipedia.org') return Response.json({ query: { pages: { 1: { pageid: 1, index: 2, title: 'Copper', original: { source: 'https://upload.wikimedia.org/a.svg' } }, 2: { pageid: 2, index: 1, title: 'Copper Sky (video game)', original: { source: 'https://upload.wikimedia.org/c.jpg?utm=1', width: 200, height: 300 }, thumbnail: { source: 'https://upload.wikimedia.org/t.jpg?utm=1' } } } } })
      return undefined
    })
    const urls = async (id: any, kind: 'cover' | 'hero') => (await a.look(pc, kind, id)).pictures.map((p) => p.url)
    expect(await urls('steam', 'cover')).toEqual(['https://shared.steamstatic.com/store_item_assets/steam/apps/5/aa/library_capsule_2x.jpg?t=1']); expect(await urls('steam', 'hero')).toHaveLength(2)
    expect(await urls('gog', 'cover')).toEqual(['https://images.gog-statics.com/v.jpg']); expect(await urls('gog', 'hero')).toEqual(['https://images.gog-statics.com/b.jpg', 'https://images.gog-statics.com/s_1600.jpg'])
    await expect(a.connect('thegamesdb', { key: 'no' }, never)).rejects.toThrow('key'); await a.connect('thegamesdb', { key: 'k' }, never); expect(await urls('thegamesdb', 'cover')).toEqual(['https://cdn.thegamesdb.net/o/y.jpg']); expect(await urls('thegamesdb', 'hero')).toEqual(['https://cdn.thegamesdb.net/o/f.jpg'])
    expect(await a.look(pc, 'cover', 'wikipedia')).toMatchObject({ pictures: [{ url: 'https://upload.wikimedia.org/c.jpg', note: 'Copper Sky (video game)' }] })
  })
  it('shows every region of the libretro collection, and follows its links', async () => {
    const base = '/libretro-thumbnails/Nintendo_-_Nintendo_DS/master/Named_Boxarts/'
    const { a, dir, fetch, box } = await maker((u) => (u.pathname === `${base}Copper%20Sky%20(Japan).png` ? new Response('Copper Sky (USA).png') : u.pathname === `${base}Copper%20Sky%20(USA).png` ? new Response(PNG) : undefined))
    await put(path.join(dir, 'Nintendo_-_Nintendo_DS.json'), JSON.stringify({ at: Date.now(), names: ['Copper Sky (Japan)', 'Copper Sky (USA)', 'Other (USA)'] }))
    const l = await a.look(ds, 'cover', 'libretro'); expect(l.pictures.map((p) => p.note)).toEqual(['Copper Sky (USA)', 'Copper Sky (Japan)']); expect(await a.get('libretro', l.pictures[1]!.url)).toEqual(PNG); expect((await a.look(ds, 'hero', 'libretro')).pictures).toHaveLength(4)
    const web = new WebPictures(path.join(dir, 'web'), fetch, (url) => (fromSource('libretro', url) ? box.picture(url) : undefined)); expect((await web.get(l.pictures[1]!.url))!.data).toEqual(PNG); expect(await web.get('https://raw.githubusercontent.com/someone/else/x.png')).toBeNull()
  })
  it('never downloads a picture from elsewhere', async () => {
    const { a, asked } = await maker(() => new Response(JPG, { headers: { 'content-type': 'image/jpeg' } }))
    for (const [id, url] of [['igdb', 'https://images.igdb.com.evil.org/x.jpg'], ['steam', 'http://shared.steamstatic.com/x.jpg'], ['libretro', 'https://raw.githubusercontent.com/a/b/x.png'], ['steamgriddb', 'https://example.org/x.png']] as const) await expect(a.get(id, url)).rejects.toThrow()
    expect(asked).toHaveLength(0); expect(await a.get('steam', 'https://shared.steamstatic.com/x.jpg')).toEqual(JPG)
  })
})
