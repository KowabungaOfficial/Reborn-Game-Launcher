import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterAll, describe, expect, it } from 'vitest'
import { SevenZip } from '../src/main/archives'
import { editions, GameJolt } from '../src/main/online/gamejolt'
import { installable, Itch, named } from '../src/main/online/itch'
import { FETCHED, folderFor, SetupOnly } from '../src/main/online/place'
import { Gauge, toDisk } from '../src/main/online/pull'
import { riotInstalled } from '../src/main/online/riot'
import { ownedFrom, Rockstar } from '../src/main/online/rockstar'
import { fromScript, startOf } from '../src/main/online/start'
import type { AskSignIn, SignInPage, Work } from '../src/main/online/types'
import { Vault } from '../src/main/online/vault'
import { SignInOver } from '../src/main/online/web'
import { sizeOf, Zoom } from '../src/main/online/zoom'
import { gamejolt, itch, riot, rockstar, zoom } from '../src/main/stores/windows'
import { pageGame, SHOPS } from '../src/shared/shops'
import { zipOf } from './fakes'
import { fakeWindows } from './helpers'

const dirs: string[] = []
const tmp = async () => { const d = await fs.mkdtemp(path.join(os.tmpdir(), 'rgl5-')); dirs.push(d); return d }
afterAll(async () => { for (const d of dirs) await fs.rm(d, { recursive: true, force: true }) })
const seven = new SevenZip(path.resolve('vendor/linux/7zip/7zz')), put = async (f: string, t: string | Buffer = 'x') => { await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f, t) }
const vault = async (d: string) => { const v = new Vault(path.join(d, 'accounts.bin'), 'secret'); await v.load(); return v }
const work = (o: Partial<Work> & { id: string; title: string; base: string }): Work => ({ target: 'windows', kind: 'install', signal: new AbortController().signal, tell() {}, ...o })
const there = (f: string) => fs.stat(f).then(() => true, () => false)

type Answer = object | Buffer | string | Response | undefined
/** A store on the other side. Files know about parts, like the real servers. */
function server(answer: (url: URL, init: any) => Answer | Promise<Answer>) {
  const heard: { url: URL; method: string; headers: Record<string, string>; body?: any }[] = []
  const fetch = async (u: string, init: any = {}): Promise<Response> => {
    const url = new URL(u)
    heard.push({ url, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body && JSON.parse(init.body) })
    const a = await answer(url, init)
    if (a instanceof Response) return a
    if (a === undefined) return new Response('{}', { status: 404 })
    if (!Buffer.isBuffer(a)) return new Response(JSON.stringify(a), { headers: { 'content-type': 'application/json' } })
    const m = /bytes=(\d+)-/.exec(init.headers?.Range ?? ''), from = m ? Number(m[1]) : 0, part = a.subarray(from)
    return m && from >= a.length ? new Response('', { status: 416 }) : new Response(new Uint8Array(part), { status: m ? 206 : 200, headers: { 'content-length': String(part.length), 'content-type': 'application/octet-stream' } })
  }
  return { fetch, heard }
}
/** The sign-in window, visiting these pages one after the other. */
const visits = (pages: { url: string; html?: string }[], seen: string[] = []): AskSignIn => async (p: SignInPage) => {
  let twice = false
  for (const x of pages) {
    const v = await p.found(x.url, async () => x.html ?? '', async () => ({}))
    if (v) return v
    const to = p.again?.(x.url)
    if (to) { seen.push(to); if (twice) throw new Error('not handed over'); twice = true }
  }
  throw new Error('closed')
}

describe('Files that are fetched straight onto the drive', () => {
  const data = Buffer.from(Array.from({ length: 300_000 }, (_, i) => i % 251)), gauge = () => new Gauge(data.length, 0, () => {})
  it('go on where the connection broke, with a fresh address', async () => {
    const dir = await tmp(), from: number[] = []
    let asked = 0
    const f = async (_u: string, i: any) => {
      const at = Number(/(\d+)-/.exec(i.headers.Range ?? '0-')![1]); from.push(at)
      const end = from.length < 3 ? at + 100_000 : data.length, cut = end < data.length
      let sent = false
      return new Response(new ReadableStream({ pull(c) { if (!sent) { sent = true; c.enqueue(new Uint8Array(data.subarray(at, end))) } else if (cut) c.error(new Error('gone')); else c.close() } }), { status: at ? 206 : 200, headers: { 'content-length': String(data.length - at) } })
    }
    const g = gauge()
    await toDisk(f as any, async () => `https://x/${++asked}`, path.join(dir, 'a.bin'), { store: 'X', signal: new AbortController().signal, gauge: g, pause: 5 })
    expect(await fs.readFile(path.join(dir, 'a.bin'))).toEqual(data)
    expect(from).toEqual([0, 100_000, 200_000])
    expect([asked, g.got, await there(path.join(dir, 'a.bin.part'))]).toEqual([3, data.length, false])
  })
  it('start over when a server doesn’t know parts, and are kept when they are stopped', async () => {
    const dir = await tmp(), file = path.join(dir, 'b.bin')
    await fs.writeFile(`${file}.part`, 'old start')
    await toDisk((async () => new Response(new Uint8Array(data), { headers: { 'content-length': String(data.length) } })) as any, async () => 'https://x', file, { store: 'X', signal: new AbortController().signal, gauge: gauge() })
    expect(await fs.readFile(file)).toEqual(data)
    const stop = new AbortController(), other = path.join(dir, 'c.bin')
    const slow = async (_u: string, i: any) => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(data.subarray(0, 5000))); i.signal.addEventListener('abort', () => c.error(new Error('stopped'))); setTimeout(() => stop.abort(), 20) } }), { headers: { 'content-length': String(data.length) } })
    await expect(toDisk(slow as any, async () => 'https://x', other, { store: 'X', signal: stop.signal, gauge: gauge() })).rejects.toThrow('stopped')
    expect((await fs.stat(`${other}.part`)).size).toBe(5000)
  })
  it('are never a page that came instead', async () => {
    const dir = await tmp()
    await expect(toDisk((async () => new Response('<html>', { headers: { 'content-type': 'text/html; charset=utf-8' } })) as any, async () => 'https://x', path.join(dir, 'd'), { store: 'X', signal: new AbortController().signal, gauge: gauge() })).rejects.toThrow('sent a page')
    await expect(toDisk((async () => new Response('', { status: 403 })) as any, async () => 'https://x', path.join(dir, 'd'), { store: 'X', signal: new AbortController().signal, gauge: gauge(), pause: 1 })).rejects.toThrow('403')
  })
})

describe('ZOOM Platform', () => {
  const setup = Buffer.from('MZ setup'), files = { windows: [{ id: 7, name: 'Setup_Alpha_1.0.exe', size: '1.4 GB' }, { id: 9, name: 'notes.pdf', size: '2 MB' }], linux: [{ id: 8, name: 'alpha.tar.xz', size: '900 MB' }], manual: [] as any[] }
  const make = async (o: { run?: (files: string[], dir: string, quiet: boolean) => Promise<void>; tar?: () => Buffer; files?: () => any; token?: string } = {}) => {
    const dir = await tmp(), v = await vault(dir), runs: { files: string[]; quiet: boolean }[] = []
    const s = server((u, i) => {
      if (u.host === 'cdn') return u.pathname === '/8' ? o.tar!() : setup
      if (i.headers?.Authorization !== `Bearer ${o.token ?? '12|abc'}`) return new Response('{}', { status: 401 })
      const page = Number(u.searchParams.get('page') ?? 1)
      if (u.pathname === '/li/loggedin') return { name: 'Joe' }
      if (u.pathname === '/li/games') return { current_page: page, total_pages: 2, games: page === 1 ? [{ id: 1, slug: 'alpha', name: 'Alpha', poster_url: 'https://z/a.jpg', operating_systems: ['windows', 'linux'] }, { id: 2, slug: 'book', name: 'A Book', operating_systems: ['osx'] }] : [{ id: 3, slug: 'beta', name: 'Beta', operating_systems: ['windows'] }] }
      if (/^\/li\/game\/\d+\/files$/.test(u.pathname)) return o.files?.() ?? files
      const m = /^\/li\/download\/(\d+)$/.exec(u.pathname)
      return m ? { url: `https://cdn/${m[1]}` } : undefined
    })
    const z = new Zoom(v, s.fetch as any, seven, async (_w, f, d, quiet) => { runs.push({ files: f.map((x) => path.basename(x)), quiet }); await o.run?.(f, d, quiet) })
    return { dir, v, z, s, runs }
  }
  it('reads the sizes that are written as text', () => { expect([sizeOf('1.4 GB'), sizeOf('900 MB'), sizeOf('1,234 KB'), sizeOf(55), sizeOf('12'), sizeOf(null)]).toEqual([1503238554, 943718400, 1263616, 55, 12, 0]) })
  it('signs in, also when the shop only shows the account first', async () => {
    const { z, v } = await make(), seen: string[] = []
    await z.signIn(visits([{ url: 'https://www.zoom-platform.com/login?li=reborn&return_li_token=true' }, { url: 'https://www.zoom-platform.com/account' }, { url: 'https://www.zoom-platform.com/account?li_token=12%7Cabc' }], seen))
    expect(seen).toEqual(['https://www.zoom-platform.com/login?li=reborn&return_li_token=true'])
    expect([z.who(), v.get<any>('zoom').token]).toEqual([{ id: 'Joe', name: 'Joe' }, '12|abc'])
    // Another site can't hand over anything.
    await expect((await make()).z.signIn(visits([{ url: 'https://evil.example/?li_token=x' }]))).rejects.toThrow('closed')
  })
  it('lists every page of games, without books and Mac versions', async () => {
    const { z, v } = await make()
    await expect(z.owned()).rejects.toThrow(SignInOver)
    await v.set('zoom', { token: '12|abc', who: { id: '1', name: 'Joe' } })
    expect((await z.owned()).map((g) => [g.id, g.title, g.linux, g.ids])).toEqual([['1', 'Alpha', true, ['alpha']], ['3', 'Beta', undefined, ['beta']]])
  })
  it('sets a game up quietly, and with its window when that did nothing', async () => {
    const t = await make({ run: async (_f, d, quiet) => { if (!quiet) { await put(path.join(d, 'Alpha.exe'), 'MZ'.repeat(200)); await put(path.join(d, 'unins000.exe')) } } })
    await t.v.set('zoom', { token: '12|abc', who: { id: '1', name: 'Joe' } })
    const plan = await t.z.plan('1', 'windows')
    expect([plan.download, plan.disk]).toEqual([sizeOf('1.4 GB'), sizeOf('1.4 GB') * 2])
    const own = await t.z.work(work({ id: '1', title: 'Alpha: The Game', base: t.dir }))
    expect(t.runs).toEqual([{ files: ['Setup_Alpha_1.0.exe'], quiet: true }, { files: ['Setup_Alpha_1.0.exe'], quiet: false }])
    expect([own.dir, own.exe, own.version]).toEqual([path.join(t.dir, 'Alpha - The Game'), path.join(t.dir, 'Alpha - The Game', 'Alpha.exe'), '7/Setup_Alpha_1.0.exe'])
    expect(await there(path.join(own.dir, FETCHED))).toBe(false)
    expect(await t.z.latest('1', 'windows')).toBe(own.version)
  })
  it('keeps what was fetched when the setup wasn’t allowed, but not from another version', async () => {
    let allowed = false, now = files
    const t = await make({ files: () => now, run: async (f, d) => { if (!allowed) throw new Error('not now'); expect(await fs.readFile(f[0]!)).toEqual(setup); await put(path.join(d, 'Alpha.exe')) } })
    await t.v.set('zoom', { token: '12|abc', who: { id: '1', name: 'Joe' } })
    const w = () => t.z.work(work({ id: '1', title: 'Alpha', base: t.dir })), fetched = () => t.s.heard.filter((h) => h.url.host === 'cdn').length
    await expect(w()).rejects.toThrow('not now')
    await expect(w()).rejects.toThrow('not now')
    expect(fetched()).toBe(1)
    now = { ...files, windows: [{ id: 11, name: 'Setup_Alpha_1.1.exe', size: '1.4 GB' }] }
    allowed = true
    expect((await w()).version).toBe('11/Setup_Alpha_1.1.exe')
    expect(fetched()).toBe(2)
  })
  it('unpacks the Linux version, and what may run stays runnable', async () => {
    const src = await tmp()
    await put(path.join(src, 'Alpha', 'start.sh'), '#!/bin/sh\n'); await put(path.join(src, 'Alpha', 'data', 'a.pak'))
    await fs.chmod(path.join(src, 'Alpha', 'start.sh'), 0o755)
    execFileSync('tar', ['-cJf', path.join(src, 'a.tar.xz'), '-C', src, 'Alpha'])
    const tar = await fs.readFile(path.join(src, 'a.tar.xz')), t = await make({ tar: () => tar })
    await t.v.set('zoom', { token: '12|abc', who: { id: '1', name: 'Joe' } })
    const own = await t.z.work(work({ id: '1', title: 'Alpha', base: t.dir, target: 'linux' }))
    expect([own.exe, await there(path.join(own.dir, 'data', 'a.pak'))]).toEqual([path.join(own.dir, 'start.sh'), true])
    expect((await fs.stat(own.exe!)).mode & 0o111).toBeTruthy()
  })
  it('finds out how old DOS and adventure games start', async () => {
    const d = await tmp()
    await put(path.join(d, 'DOSBOX', 'dosbox.exe')); await put(path.join(d, 'ScummVM', 'scummvm.exe')); await put(path.join(d, 'manual.bat'), 'start notes.exe')
    expect(await fromScript(d, '@echo off\r\n.\\DOSBOX\\DOSBox.exe -conf "game.conf" -noconsole\r\nexit')).toEqual({ exe: path.join(d, 'DOSBOX', 'dosbox.exe'), args: '-conf "game.conf" -noconsole', cwd: d })
    expect(await fromScript(d, 'start "" ".\\scummvm\\scummvm.exe" -c game.ini monkey')).toEqual({ exe: path.join(d, 'ScummVM', 'scummvm.exe'), args: '-c game.ini monkey', cwd: d })
    expect(await fromScript(d, 'cd /d "%~dp0DOSBOX"\ndosbox.exe -c mount')).toEqual({ exe: path.join(d, 'DOSBOX', 'dosbox.exe'), args: '-c mount', cwd: path.join(d, 'DOSBOX') })
    for (const bad of ['C:\\Windows\\system32\\calc.exe', '..\\other.exe', '%TEMP%\\x.exe', 'echo dosbox.exe', '.\\DOSBOX\\dosbox.exe > log & del *']) expect(await fromScript(d, bad)).toBeNull()
    await put(path.join(d, 'Launch Game.bat'), '.\\DOSBOX\\dosbox.exe -conf a.conf')
    expect(await startOf(d, 'Game', 'windows')).toMatchObject({ args: '-conf a.conf' })
  })
  it('makes folder names that Windows takes', () => { expect([folderFor('Foo™: Bar?'), folderFor('A/B...'), folderFor('???')]).toEqual(['Foo - Bar', 'A - B', 'Game']) })
})

describe('Game Jolt', () => {
  const win = { os_windows_64: true, os_windows: true }
  const build = (id: number, pack: number, release: number, o: object = {}) => ({ id, game_package_id: pack, game_release_id: release, type: 'downloadable', status: 'active', primary_file: { filename: `b${id}.zip`, filesize: '1000' }, ...o })
  const overview = () => ({
    packages: [{ id: 1, title: null, sort: 1 }, { id: 2, title: 'Demo', sort: 0 }, { id: 3, title: 'Big', sort: 2 }],
    releases: [{ id: 10, game_package_id: 1, version_number: '1.0', published_on: 5 }, { id: 11, game_package_id: 1, version_number: '1.1', published_on: 9 }, { id: 12, game_package_id: 2, version_number: '0.1', published_on: 1 }, { id: 13, game_package_id: 3, version_number: '3', published_on: 1 }],
    builds: [build(100, 1, 10, win), build(110, 1, 11, { ...win, is_installer: true }), build(111, 1, 11, win), build(112, 1, 11, { os_linux_64: true }), build(120, 2, 12, win), build(130, 3, 13, win), build(131, 1, 11, { ...win, type: 'html' })],
    launchOptions: [{ game_build_id: 111, os: 'windows', executable_path: 'Cave (1.1)/UnityCrashHandler32.exe' }, { game_build_id: 111, os: 'windows_64', executable_path: 'Cave (1.1)/bin/Cave.exe' }],
    sellables: [{ type: 'free', resource: { id: 1 } }, { type: 'paid', resource: { id: 3 } }],
  })
  const make = async () => {
    const dir = await tmp(), v = await vault(dir), state = { zip: Buffer.alloc(0) as Buffer, over: overview() as any, me: { id: 5, username: 'joe', display_name: 'Joe J', img_avatar: 'https://g/a.png' } as any }
    const games = (n: number, from: number) => Array.from({ length: n }, (_, i) => ({ id: from + i, title: `Game ${from + i}`, img_thumbnail: 'https://g/t.jpg', compatibility: i % 3 === 2 ? { type_html: true } : i % 3 ? { os_windows: true } : { os_linux: true, os_windows_64: true } }))
    const s = server((u) => {
      const p = u.pathname.replace('/site-api/web/', '')
      if (u.host === 'cdn') return state.zip
      if (p === 'touch') return { payload: {}, user: state.me }
      if (p === 'library/games/owned/@joe') return { payload: { games: games(1, 900), gamesCount: 1 } }
      if (p === 'library/games/followed/@joe') { const at = Number(u.searchParams.get('page')); return { payload: { games: at === 1 ? games(3, 1) : at === 2 ? games(2, 50) : [], gamesCount: 5 } } }
      if (p === 'discover/games/77') return { payload: { game: { id: 77, title: 'Free One ', compatibility: { os_windows: true } } } }
      if (p === 'discover/games/78') return { payload: { game: { id: 78, title: 'Web One', compatibility: { type_html: true } } } }
      if (p.startsWith('discover/games/overview/')) return { payload: state.over }
      if (p.startsWith('discover/games/builds/get-download-url/')) return { payload: { url: `//cdn/${p.split('/').pop()}` } }
      if (p.startsWith('discover/games/trophies/')) return { payload: { trophies: [{ id: 1, title: 'One', description: 'd', experience: 25, img_thumbnail: 'https://g/1.png' }, { id: 2, title: 'Two', secret: true }], trophiesAchieved: [{ game_trophy_id: 1, logged_on: 1700000000000 }] } }
      if (p.startsWith('dash/token/get-for-game')) return { payload: { username: 'joe', token: 'tok' } }
      return undefined
    })
    return { dir, v, s, state, g: new GameJolt(v, s.fetch as any, s.fetch as any, async () => {}, seven, path.join(dir, 'gj')) }
  }
  it('takes the newest build of each edition, and tells what has to be bought', () => {
    const w = editions(overview() as any, 'windows', 'Cave')
    expect(w.map((e) => [e.pack.title, e.build.id, e.buy])).toEqual([['Demo', 120, false], ['Cave', 111, false], ['Big', 130, true]])
    expect(editions(overview() as any, 'linux').map((e) => e.build.id)).toEqual([112])
  })
  it('signs in once the page knows who it is, and lists followed and owned games', async () => {
    const { g, state } = await make()
    state.me = null
    await expect(g.signIn(visits([{ url: 'https://gamejolt.com/login' }, { url: 'https://gamejolt.com/' }]))).rejects.toThrow('closed')
    state.me = { id: 5, username: 'joe', display_name: 'Joe J' }
    expect((await g.signIn(visits([{ url: 'https://gamejolt.com/login' }, { url: 'https://gamejolt.com/' }]))).name).toBe('Joe J')
    expect((await g.owned('win32')).map((r) => r.id)).toEqual(['900', '1', '2', '50', '51'])
    state.me = null
    await expect(g.owned('win32')).rejects.toThrow(SignInOver)
  })
  it('puts a free game into the library without an account, and lets it go again', async () => {
    const { g } = await make()
    expect(await g.take('77', 'win32')).toMatchObject({ id: '77', title: 'Free One' })
    expect((await g.owned('win32')).map((r) => r.id)).toEqual(['77'])
    await expect(g.take('78', 'win32')).rejects.toThrow('browser')
    await g.letGo('77')
    expect(await g.owned('win32')).toEqual([])
  })
  it('downloads, starts the right program, and updates without losing saves', async () => {
    const t = await make(), file = (name: string, data = 'x') => ({ name: `Cave (1.1)/${name}`, data: Buffer.from(data) })
    t.state.zip = await zipOf([file('bin/Cave.exe', 'MZ'.repeat(500)), file('UnityCrashHandler32.exe'), file('old.dat')])
    const plan = await t.g.plan('5', 'windows')
    expect([plan.choice, plan.choices?.map((c) => [c.label, c.note]), plan.download]).toEqual(['2', [['Demo', '0.1'], ['The game', '1.1'], ['Big', '3, has to be bought']], 1000])
    expect((await t.g.plan('5', 'windows', '3')).problem).toContain('bought')
    await expect(t.g.work(work({ id: '5', title: 'Cave', base: t.dir, choice: '3' }))).rejects.toThrow('bought')
    const own = await t.g.work(work({ id: '5', title: 'Cave', base: t.dir, choice: '1' }))
    expect([own.exe, own.version, own.choice]).toEqual([path.join(t.dir, 'Cave', 'bin', 'Cave.exe'), '111', '1'])
    expect((await fs.readdir(own.dir)).sort()).toEqual(['UnityCrashHandler32.exe', 'bin', 'old.dat'])
    expect(t.s.heard.find((h) => h.url.pathname.includes('get-download-url'))).toMatchObject({ method: 'POST', body: { forceDownload: true } })
    await put(path.join(own.dir, 'save.dat'), 'mine')
    t.state.zip = await zipOf([{ name: 'Cave (1.2)/bin/Cave.exe', data: Buffer.from('MZ new'.repeat(300)) }, { name: 'Cave (1.2)/new.dat', data: Buffer.from('n') }])
    const up = await t.g.work(work({ id: '5', title: 'Cave', base: t.dir, dir: own.dir, choice: '1', kind: 'update' }))
    expect((await fs.readdir(up.dir)).sort()).toEqual(['bin', 'new.dat', 'save.dat'])
    expect(await fs.readFile(path.join(up.dir, 'save.dat'), 'utf8')).toBe('mine')
    expect(await t.g.marks('5')).toContain('new.dat')
  })
  it('hands a setup program over instead of guessing', async () => {
    const t = await make()
    t.state.over = { packages: [{ id: 1 }], releases: [{ id: 1, game_package_id: 1 }], builds: [build(1, 1, 1, { ...win, is_installer: true, primary_file: { filename: 'Setup.exe', filesize: 4 } })] }
    t.state.zip = Buffer.from('MZ!!')
    const e = await t.g.work(work({ id: '6', title: 'S', base: t.dir })).catch((x) => x)
    expect(e).toBeInstanceOf(SetupOnly)
    expect(await fs.readFile(e.file, 'utf8')).toBe('MZ!!')
  })
  it('signs the game in only while it runs, and reads the trophies', async () => {
    const t = await make(), dir = path.join(t.dir, 'game')
    await put(path.join(dir, 'bin', 'a.exe'))
    const own = { store: 'gamejolt' as const, id: '5', dir, target: 'windows' as const, exe: path.join(dir, 'bin', 'a.exe') }
    await (await t.g.greet(own))()
    expect(await there(path.join(dir, '.gj-credentials'))).toBe(false)
    await t.v.set('gamejolt', { who: { id: '5', name: 'Joe' }, user: 'joe' })
    const bye = await t.g.greet(own)
    expect(await fs.readFile(path.join(dir, 'bin', '.gj-credentials'), 'utf8')).toBe('0.2.1\njoe\ntok\n')
    await bye()
    expect(await there(path.join(dir, 'bin', '.gj-credentials'))).toBe(false)
    expect(await t.g.trophies('5')).toMatchObject([{ id: '1', name: 'One', done: true, at: 1700000000000, points: 25 }, { id: '2', done: false, hidden: true }])
  })
})

describe('itch.io', () => {
  const KEY = 'aB3'.repeat(13) + 'z'
  const make = async () => {
    const dir = await tmp(), v = await vault(dir), state = { zip: Buffer.alloc(0) as Buffer, build: 1, uploads: undefined as any }
    const s = server((u, i) => {
      const p = u.pathname
      if (u.host === 'dev.itch.io') return p === '/cave/data.json' ? { id: 41, title: 'Cave' } : undefined
      if (i.headers?.Authorization !== KEY) return new Response('{"errors":["invalid key"]}', { status: 403 })
      if (p === '/profile') return { user: { id: 9, username: 'joe', display_name: 'Joe', cover_url: 'https://i/a.png' } }
      if (p === '/profile/owned-keys') { const n = Number(u.searchParams.get('page')); return { owned_keys: n === 1 ? [{ id: 500, game: { id: 40, title: 'Paid', classification: 'game', traits: ['p_windows'], cover_url: 'https://i/c.png' } }, { id: 501, game: { id: 42, title: 'Tiles', classification: 'assets', traits: ['p_windows'] } }] : n === 2 ? [{ id: 502, game: { id: 43, title: 'Penguin', platforms: { linux: 'all' } } }] : {} } }
      if (p === '/games/41') return { game: { id: 41, title: 'Cave', platforms: { windows: 'all' } } }
      if (p === '/games/40/uploads') return u.searchParams.get('download_key_id') === '500' ? { uploads: state.uploads ?? [{ id: 1, filename: 'paid-win.zip', size: 10, traits: ['p_windows'], build_id: state.build, channel_name: 'windows' }, { id: 2, filename: 'demo.zip', demo: true, traits: ['p_windows'] }, { id: 3, filename: 'music.zip', type: 'soundtrack', traits: ['p_windows'] }] } : { uploads: {} }
      if (p === '/games/41/uploads') return { uploads: [{ id: 5, filename: 'Cave.exe', traits: ['p_windows'], updated_at: '2026' }] }
      if (/^\/games\/\d+\/download-sessions$/.test(p)) return { uuid: 'u-1' }
      if (/^\/uploads\/\d+\/download$/.test(p)) return state.zip
      return undefined
    })
    return { dir, v, s, state, i: new Itch(v, s.fetch as any, seven, path.join(dir, 'itch')) }
  }
  it('takes the key from the page, and only one that itch.io knows', async () => {
    const { i, s } = await make(), page = (k: string) => `<head><script>var x='${'q'.repeat(40)}'</script></head><input name="csrf_token" value="${'w'.repeat(40)}"><img src="https://i/${'e'.repeat(40)}/a.png"><td>${'Zz9'.repeat(13)}</td>${k}`
    await i.signIn(visits([{ url: 'https://itch.io/login', html: KEY }, { url: 'https://itch.io/user/settings/api-keys', html: page('') }, { url: 'https://itch.io/user/settings/api-keys', html: page(`<td class="key">${KEY}</td>`) }]))
    expect(i.who()).toEqual({ id: '9', name: 'Joe', avatar: 'https://i/a.png' })
    expect(s.heard.map((h) => h.headers.Authorization)).toEqual(['Zz9'.repeat(13), KEY])
    await expect((await make()).i.connect('nope')).rejects.toThrow('doesn’t know')
  })
  it('lists what was bought, without assets, on the system that runs it', async () => {
    const { i } = await make()
    await i.connect(KEY)
    expect((await i.owned('win32')).map((r) => r.title)).toEqual(['Paid'])
    expect((await i.owned('linux')).map((r) => [r.title, r.linux])).toEqual([['Paid', undefined], ['Penguin', true]])
  })
  it('downloads with the purchase, never with the key in the address, and sees new versions', async () => {
    const t = await make()
    await t.i.connect(KEY); await t.i.owned('win32')
    t.state.zip = await zipOf([{ name: 'Paid.exe', data: Buffer.from('MZ'.repeat(400)) }, { name: 'tools/play.exe', data: Buffer.from('MZ') }, { name: '.itch.toml', data: Buffer.from('[[actions]]\nname = "manual"\npath = "readme.txt"\n[[actions]]\nname = "play"\npath = "tools/play.exe"\n') }])
    const plan = await t.i.plan('40', 'windows')
    expect([plan.choice, plan.choices?.map((c) => c.note)]).toEqual(['1/paid-win.zip', [undefined, 'demo']])
    const own = await t.i.work(work({ id: '40', title: 'Paid', base: t.dir, choice: plan.choice }))
    expect([own.exe, own.version]).toEqual([path.join(t.dir, 'Paid', 'tools', 'play.exe'), '1/1'])
    const got = t.s.heard.find((h) => /download$/.test(h.url.pathname))!
    expect([got.url.search, got.headers.Authorization]).toEqual(['?download_key_id=500&uuid=u-1', KEY])
    expect(t.s.heard.some((h) => h.url.href.includes(KEY))).toBe(false)
    t.state.build = 2
    ;(t.i as any).lists.clear()
    expect(await t.i.latest('40', 'windows', own.choice)).toBe('1/2')
    // The file has another number now, but the same name.
    t.state.uploads = [{ id: 8, filename: 'other.zip', size: 99, traits: ['p_windows'] }, { id: 9, filename: 'paid-win.zip', traits: ['p_windows'], build_id: 3 }]
    ;(t.i as any).lists.clear()
    expect(await t.i.latest('40', 'windows', own.choice)).toBe('9/3')
  })
  it('takes free games from their page', async () => {
    const t = await make()
    await expect(t.i.take('https://dev.itch.io/cave', 'win32')).rejects.toThrow('Sign in to itch.io')
    await t.i.connect(KEY)
    expect(await t.i.take('https://dev.itch.io/cave', 'win32')).toMatchObject({ id: '41', title: 'Cave' })
    await expect(t.i.take('https://evil.example/cave', 'win32')).rejects.toThrow('page of a game')
    t.state.zip = Buffer.from('MZ alone')
    const own = await t.i.work(work({ id: '41', title: 'Cave', base: t.dir }))
    expect(own.exe).toBe(path.join(t.dir, 'Cave', 'Cave.exe'))
  })
  it('knows the better file, and what a developer named', () => {
    const f = (id: number, filename: string, o = {}) => ({ id, filename, traits: ['p_windows'], ...o })
    expect(installable([f(1, 'game-win32.zip'), f(2, 'game-win64.zip'), f(3, 'setup.exe'), f(4, 'game-demo.zip', { demo: true }), f(5, 'readme.txt'), f(6, 'mac.zip', { traits: ['p_osx'] })] as any, 'windows').map((u) => u.id)).toEqual([2, 1, 3, 4])
    expect(named('[[actions]]\nname = "Editor"\npath = "ed.exe"\n[[actions]]\nname = \'play\'\npath = \'a b.exe\'\n[[actions]]\nname="web"\npath="https://x"')).toEqual(['a b.exe', 'ed.exe'])
  })
})

describe('Rockstar and Riot', () => {
  const line = (t: string, what: string) => `[2026-12-30 07:00:00.000] [DISPLAY] [Launcher] [ 1234] Title info for ${t}: ${what}`
  it('reads from Rockstar’s own notes which games there are', async () => {
    expect([...ownedFrom([line('gta5', 'on branch default'), line('rdr2', 'no branches!'), line('launcher', 'on branch x'), line('gta5_gen9', 'on branch default'), 'noise: on branch'].join('\r\n'))]).toEqual([['gta5', true], ['rdr2', false], ['gta5_gen9', true]])
    const home = await tmp(), env = fakeWindows(home), dir = path.join(env.documents, 'Rockstar Games', 'Launcher')
    await put(path.join(dir, 'launcher.01.log'), [line('gta5', 'on branch default'), line('rdr2', 'on branch default')].join('\n')); await put(path.join(dir, 'launcher.log'), line('rdr2', 'no branches!'))
    expect((await new Rockstar(await vault(home), async () => env, (async () => new Response('{}')) as any, async () => undefined, async () => {}).owned()).map((g) => g.title)).toEqual(['Grand Theft Auto V'])
  })
  it('knows installed games by their program', async () => {
    const home = await tmp(), at = path.join(home, 'GTA V')
    await put(path.join(at, 'GTA5.exe')); await put(path.join(home, 'L', 'Launcher.exe'))
    const key = 'HKLM\\SOFTWARE\\WOW6432Node\\Rockstar Games', full = key.replace('HKLM', 'HKEY_LOCAL_MACHINE')
    const env = { ...fakeWindows(home), reg: async (k: string) => (k === key ? Object.fromEntries([['Launcher', path.join(home, 'L')], ['Grand Theft Auto V', at]].map(([n, d]) => [`${full}\\${n}`.toUpperCase(), { path: `${full}\\${n}`, values: { installfolder: d } }])) : {}) as any }
    expect((await rockstar.scan(env)).map((g) => [g.ids, g.installDir])).toEqual([[['gta5'], at]])
  })
  it('finds what the Riot Client has, ready or not', async () => {
    const home = await tmp(), env = fakeWindows(home), data = path.join(env.programData, 'Riot Games'), client = path.join(home, 'Riot Client', 'RiotClientServices.exe')
    await put(client); await put(path.join(data, 'RiotClientInstalls.json'), JSON.stringify({ rc_live: client }))
    const add = async (id: string, dir: string) => { await fs.mkdir(dir, { recursive: true }); await put(path.join(data, 'Metadata', `${id}.live`, `${id}.live.product_settings.yaml`), `auto_patching_enabled_by_player: false\nproduct_install_full_path: "${dir}"\nproduct_install_root: "${home}"\n`) }
    await add('valorant', path.join(home, 'VALORANT', 'live')); await add('league_of_legends', path.join(home, 'LoL')); await add('unknown', home)
    await put(path.join(home, 'LoL', 'LeagueClient.exe'))
    expect((await riotInstalled(env)).map((x) => [x.id, x.ready]).sort()).toEqual([['league_of_legends', true], ['valorant', false]])
    expect(await riot.detect(env)).toBe(true)
    expect(await riot.scan(env)).toMatchObject([{ sourceId: 'league_of_legends', title: 'League of Legends', launch: { exe: client, args: '--launch-product=league_of_legends --launch-patchline=live' } }])
  })
})

describe('Games that the stores’ own programs installed', () => {
  it('from ZOOM Platform’s setups', async () => {
    const home = await tmp(), at = path.join(home, 'Alpha')
    await put(path.join(at, 'Alpha.exe'), 'MZ'.repeat(100))
    const key = 'HKLM\\SOFTWARE\\WOW6432Node\\ZOOM PLATFORM', full = `${key.replace('HKLM', 'HKEY_LOCAL_MACHINE')}\\Alpha One`
    const env = { ...fakeWindows(home), reg: async (k: string) => (k === key ? { [full.toUpperCase()]: { path: full, values: { installpath: `${at}\\`, 'site guid': 'AB-1' } } } : {}) as any }
    expect(await zoom.scan(env)).toMatchObject([{ sourceId: 'ab-1', title: 'Alpha One', ids: ['alpha-one'], installDir: at, launch: { exe: path.join(at, 'Alpha.exe') } }])
  })
  it('from Game Jolt’s app', async () => {
    const home = await tmp(), env = fakeWindows(home), g = path.join(env.localAppData, 'game-jolt-client', 'User Data', 'Default', 'Games', 'deep-cave-77', 'Full-5')
    await put(path.join(g, '.manifest'), JSON.stringify({ gameInfo: { dir: 'data-1', uid: '5-1' }, launchOptions: { executable: 'bin/cave.exe' } })); await put(path.join(g, 'data-1', 'bin', 'cave.exe'))
    expect(await gamejolt.scan(env)).toMatchObject([{ sourceId: '77', title: 'Deep Cave', launch: { exe: path.join(g, 'data-1', 'bin', 'cave.exe') } }])
  })
})

describe('The stores’ pages', () => {
  it('tell which game they are about', () => {
    const t: [any, string, any][] = [
      ['steam', 'https://store.steampowered.com/app/440/Team_Fortress_2/', { ref: '440', slug: 'Team_Fortress_2' }], ['steam', 'https://store.steampowered.com/search/?term=a', null],
      ['gamejolt', 'https://gamejolt.com/games/cave/77', { ref: '77', slug: 'cave' }], ['gamejolt', 'https://gamejolt.com/games', null],
      ['epic', 'https://store.epicgames.com/en-US/p/hades-2f1a3b', { slug: 'hades' }], ['gog', 'https://www.gog.com/en/game/cyberpunk_2077', { slug: 'cyberpunk_2077' }],
      ['zoom', 'https://www.zoom-platform.com/product/alien-trilogy', { slug: 'alien-trilogy' }], ['itch', 'https://dev.itch.io/cave', { slug: 'cave' }], ['itch', 'https://itch.io/games', null],
      ['xbox', 'https://www.xbox.com/en-US/games/store/forza-horizon-5/9NNX1VVR3KNQ', { slug: 'forza-horizon-5' }], ['humble', 'https://www.humblebundle.com/store/hades', { slug: 'hades' }], ['steam', 'nonsense', null],
    ]
    for (const [shop, url, want] of t) expect([url, pageGame(shop, url)]).toEqual([url, want])
  })
  it('all have a safe address, a place for their cookies, and search in the person’s own country', () => {
    for (const s of SHOPS) { expect(s.home).toMatch(/^https:\/\//); expect(s.partition).toMatch(/^persist:(signin|shop)-/); if (s.search) expect(s.search('a b&c')).toContain('a%20b%26c') }
    const by = (id: string) => SHOPS.find((s) => s.id === id)!
    expect(by('ubisoft').search!('x', 'https://store.ubisoft.com/de/home')).toBe('https://store.ubisoft.com/de/search?q=x')
    expect(by('xbox').search!('x', 'https://www.xbox.com/de-DE/games')).toContain('/de-DE/search/')
    expect(by('gog').search!('x', 'https://evil.example/zz/')).toContain('gog.com/en/games')
  })
})
void itch
