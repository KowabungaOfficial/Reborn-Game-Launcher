import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Game } from '../src/shared/types'
import { SevenZip } from '../src/main/archives'
import { Mods, readCatalogue } from '../src/main/mods'
import { compareVersions, htmlToNotes, Releases } from '../src/main/releases'
import { Updater } from '../src/main/updater'
import catalogue from '../mods.json'
import { fakeEnv, put, read, tmp } from './helpers'

// The real zips of the current releases, when they were downloaded next to the test.
const REAL = process.env.SP_MODS
const seven = new SevenZip(path.resolve('vendor/linux/7zip/7zz'))
const files = new Map<string, Buffer>()
let base = '', apiDown = false
let server: http.Server
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const rel = (tag: string, name: string, body: string, o: object = {}) => ({ tag_name: tag, body, html_url: `https://github.com/x/releases/tag/${tag}`, assets: [{ name: 'notes.txt', browser_download_url: 'x' }, { name, size: files.get(name)?.length, digest: files.has(name) ? `sha256:${sha(files.get(name)!)}` : null, browser_download_url: `${base}/dl/${name}` }], ...o })
const repos: Record<string, () => object[]> = {}
const fetcher = async (u: string, i?: any) => {
  const api = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/releases/.exec(u)
  if (api) return apiDown ? new Response('{}', { status: 403 }) : repos[api[1]!] ? Response.json(repos[api[1]!]!()) : new Response('{}', { status: 404 })
  const feed = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\.atom/.exec(u)
  if (feed) return new Response(repos[feed[1]!]!().map((r: any) => `<entry><link href="https://github.com/${feed[1]}/releases/tag/${r.tag_name}"/><title>t</title><content type="html">&lt;p&gt;&lt;strong&gt;${r.tag_name}&lt;/strong&gt;&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Fixed: a &amp;amp; b&lt;/li&gt;&lt;/ul&gt;</content></entry>`).join(''))
  const dl = /^https:\/\/github\.com\/.+\/([^/]+)$/.exec(u)
  return fetch(dl ? `${base}/dl/${dl[1]}` : u, i)
}
beforeAll(async () => {
  server = http.createServer((q, r) => { const f = files.get(decodeURIComponent(q.url!.split('/').pop()!)); if (!f) { r.statusCode = 404; return r.end() } r.setHeader('content-length', f.length); r.end(f) })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  base = `http://127.0.0.1:${(server.address() as any).port}`
})
afterAll(() => server.close())

const game = (dir: string, o: Partial<Game> = {}): Game => ({ id: 'steam:1', source: 'steam', sourceId: '1', title: 'Sunset Overdrive', installDir: dir, addedAt: 0, trackedMinutes: 0, ...o })
async function zip(name: string, tree: Record<string, string>) {
  const d = await tmp()
  for (const [f, t] of Object.entries(tree)) await put(path.join(d, 'z', f), t)
  await (seven as any).exec(['a', '-bso0', '-tzip', path.join(d, 'o.zip'), path.join(d, 'z', '.')])
  files.set(name, await fs.readFile(path.join(d, 'o.zip')))
}
async function setup(platform: 'win32' | 'linux' = 'win32') {
  const home = await tmp()
  const mods = new Mods({ dir: path.join(home, 'data'), env: fakeEnv(home, { platform }), seven, releases: new Releases(fetcher), fetch: fetcher, changed() {} })
  await mods.init()
  return { home, mods }
}

describe('mods', () => {
  it('has a clean list of all six mods', () => {
    expect(readCatalogue(catalogue).map((m) => m.id)).toEqual(['sunset-overdrive-reborn', 'iron-brigade-reborn', 'the-amazing-spider-man-reborn', 'the-amazing-spider-man-2-reborn', 'fallout-3-goty-edition-reborn', 'decksplash-revived'])
    const evil = { ...catalogue.mods[0], repo: 'someone/else' }, up = { ...catalogue.mods[0], marker: '../../x' }
    expect(readCatalogue({ mods: [evil, up] })).toEqual([])
  })

  it('offers, installs, updates and removes a mod, and gives back the game’s own files', async () => {
    const { home, mods } = await setup()
    const dir = path.join(home, 'Sunset')
    await put(path.join(dir, 'Sunset.exe'), 'x'); await put(path.join(dir, 'dxvk/dxvk.conf'), 'the game’s own')
    await zip('Sunset-Overdrive-Reborn-2.9.zip', { 'xinput9_1_0.dll': 'v2.9', 'dxvk/dxvk.conf': 'mod', 'SunsetOverdriveReborn/p2p/a.dll': 'a', 'README.txt': 'r' })
    repos['KowabungaOfficial/Sunset-Overdrive-Reborn'] = () => [rel('v2.9', 'Sunset-Overdrive-Reborn-2.9.zip', '**2.9**')]
    await mods.match([game(dir), game(path.join(home, 'none'), { id: 'steam:2', title: 'Other' })])
    expect(mods.views([])).toMatchObject([{ id: 'sunset-overdrive-reborn', state: 'offer', version: '2.9', muted: false }])
    expect(mods.views(['sunset-overdrive-reborn'])[0]!.muted).toBe(true)
    await mods.install('steam:1', 'sunset-overdrive-reborn')
    expect(await read(path.join(dir, 'xinput9_1_0.dll'))).toBe('v2.9'); expect(await read(path.join(dir, 'dxvk/dxvk.conf'))).toBe('mod'); expect(await read(path.join(dir, 'README.txt'))).toBeNull()
    expect(mods.views([])[0]).toMatchObject({ state: 'installed', installed: '2.9' })
    // 2.10 is newer than 2.9, and GitHub's API can be out of questions.
    await zip('Sunset-Overdrive-Reborn-2.10.zip', { 'xinput9_1_0.dll': 'v2.10', 'dxvk/dxvk.conf': 'mod 2' })
    repos['KowabungaOfficial/Sunset-Overdrive-Reborn'] = () => [rel('v2.10', 'Sunset-Overdrive-Reborn-2.10.zip', ''), rel('v2.9', 'Sunset-Overdrive-Reborn-2.9.zip', '')]
    apiDown = true
    await mods.install('steam:1', 'sunset-overdrive-reborn'); apiDown = false
    expect(await read(path.join(dir, 'xinput9_1_0.dll'))).toBe('v2.10'); expect(mods.views([])[0]).toMatchObject({ installed: '2.10' })
    await mods.remove('steam:1')
    expect(await read(path.join(dir, 'xinput9_1_0.dll'))).toBeNull(); expect(await read(path.join(dir, 'dxvk/dxvk.conf'))).toBe('the game’s own'); expect((await fs.readdir(dir)).sort()).toEqual(['Sunset.exe', 'SunsetOverdriveReborn', 'dxvk'].filter((x) => x !== 'SunsetOverdriveReborn'))
    expect(mods.views([])[0]!.state).toBe('offer')
  })

  it('says nothing when a mod has no release yet, or the game is another version', async () => {
    const { home, mods } = await setup()
    await put(path.join(home, 'F3/Fallout3.exe'), 'x')
    repos['KowabungaOfficial/Fallout-3-GOTY-Edition-Reborn'] = () => []
    await mods.match([game(path.join(home, 'F3'), { title: 'Fallout 3: Game of the Year Edition', source: 'gog-offline' })])
    expect(mods.views([])).toEqual([])
    repos['KowabungaOfficial/Fallout-3-GOTY-Edition-Reborn'] = () => [rel('v1.10', 'Fallout-3-GOTY-Edition-Reborn-1.10.zip', '')]
    const again = await setup()
    await again.mods.match([game(path.join(home, 'F3'), { title: 'Fallout 3 - Game of the Year Edition', source: 'steam' })]); expect(again.mods.views([])).toEqual([]) // made for the GOG version
    await again.mods.match([game(path.join(home, 'F3'), { title: 'Fallout 3 GOTY Edition', source: 'gog-offline' })]); expect(again.mods.views([])).toMatchObject([{ state: 'offer' }])
  })

  it('refuses a damaged download and leaves the game alone', async () => {
    const { home, mods } = await setup()
    const dir = path.join(home, 'IB'); await put(path.join(dir, 'IronBrigade.exe'), 'x')
    await zip('Iron-Brigade-Reborn-3.0.zip', { 'Iron Brigade Reborn/dinput8.dll': 'x' })
    const good = rel('v3.0', 'Iron-Brigade-Reborn-3.0.zip', '')
    repos['KowabungaOfficial/Iron-Brigade-Reborn'] = () => [good]
    files.set('Iron-Brigade-Reborn-3.0.zip', Buffer.from('nonsense'))
    await mods.match([game(dir, { title: 'Iron Brigade' })])
    await expect(mods.install('steam:1', 'iron-brigade-reborn')).rejects.toThrow(/damaged/)
    expect(await fs.readdir(dir)).toEqual(['IronBrigade.exe'])
  })

  it.skipIf(!REAL)('installs the real, current zips', async () => {
    for (const [id, exe, zipName, title] of [['sunset-overdrive-reborn', 'Sunset.exe', 'Sunset-Overdrive-Reborn-2.21.zip', 'Sunset Overdrive'], ['iron-brigade-reborn', 'IronBrigade.exe', 'Iron-Brigade-Reborn-3.5.5.zip', 'Iron Brigade'], ['the-amazing-spider-man-reborn', 'Game.exe', 'Amazing-Spider-Man-Reborn-1.15.zip', 'The Amazing Spider-Man™'], ['the-amazing-spider-man-2-reborn', 'Game.exe', 'The-Amazing-Spider-Man-2-Reborn-1.11.zip', 'The Amazing Spider-Man 2']] as const) {
      const e = catalogue.mods.find((m) => m.id === id)!
      files.set(zipName, await fs.readFile(path.join(REAL!, zipName)))
      repos[e.repo] = () => [rel(`v${/(\d[\d.]*)\.zip/.exec(zipName)![1]}`, zipName, '')]
      const { home, mods } = await setup('linux')
      await put(path.join(home, 'g', exe), 'x')
      await mods.match([game(path.join(home, 'g'), { title, sourceId: '9' })])
      await mods.install('steam:1', id)
      expect(mods.views([])[0]).toMatchObject({ state: 'installed' }); expect(mods.linux('steam:1').env.WINEDLLOVERRIDES).toBe(e.overrides)
      await mods.remove('steam:1')
      expect(await fs.readdir(path.join(home, 'g'))).toEqual([exe])
    }
  }, 60_000)
})

describe('updates', () => {
  it('compares versions number by number', () => { expect(['2.04', '2.10', '2.05', '1.11'].sort(compareVersions)).toEqual(['1.11', '2.04', '2.05', '2.10']) })
  it('reads release notes from the feed', () => { expect(htmlToNotes('<p><strong>2.21</strong></p>\n<ul>\n<li>Fixed: a &amp; b</li>\n<li>New: c</li></ul>')).toBe('**2.21**\n\n- Fixed: a & b\n\n- New: c') })
  it('asks with both versions and the description, and only for something newer', async () => {
    const mk = (current: string) => new Updater({ current, kind: 'windows', dir: '/tmp/none', appDir: '/tmp/none', exe: 'x', releases: new Releases(fetcher), seven, changed() {}, quit: async () => {}, open() {}, look: () => ({ dark: true }) })
    files.set('Reborn-Game-Launcher-Setup-1.0.1.exe', Buffer.from('MZ'))
    repos['KowabungaOfficial/Reborn-Game-Launcher'] = () => [rel('v1.1.0-beta', 'Reborn-Game-Launcher-Setup-1.1.0.exe', 'x', { prerelease: true }), rel('v1.0.1', 'Reborn-Game-Launcher-Setup-1.0.1.exe', '**1.0.1**\r\n- Fixed: x')]
    const a = mk('1.0.0'); await a.check(true)
    expect(a.view).toMatchObject({ current: '1.0.0', version: '1.0.1', changes: [{ version: '1.0.1', notes: '**1.0.1**\n- Fixed: x' }], status: 'available', asking: true })
    a.later(); expect(a.view.asking).toBe(false)
    const b = mk('1.0.1'); await b.check(true); expect(b.view).toMatchObject({ status: 'current', asking: false })
    apiDown = true; const c = mk('1.0.0'); await c.check(true); apiDown = false
    expect(c.view).toMatchObject({ version: '1.0.1', status: 'available' })
    expect(c.view.changes![0]!.notes).toContain('- Fixed: a & b')
  })
})
