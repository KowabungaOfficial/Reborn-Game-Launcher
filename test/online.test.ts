import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Cloud } from '../src/main/cloud/types'
import { Downloads, freeSpace, type DownloadHost, type Job } from '../src/main/online/downloads'
import { EpicStatus, readStatus } from '../src/main/online/epicstatus'
import { hourKey, Hours } from '../src/main/online/hours'
import { setUpOnce, setupScript } from '../src/main/online/setup'
import { SteamClient } from '../src/main/online/steamclient'
import { addLibrary, newManifest, readAppInfo, readManifest } from '../src/main/online/steamfiles'
import { readMeter } from '../src/main/online/tool'
import type { Own } from '../src/main/online/types'
import { Vault } from '../src/main/online/vault'
import { dig, parseVdf, str } from '../src/main/vdf'
import { fakeEnv, put, read, tmp } from './helpers'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async (f: () => unknown, ms = 4000) => { const t = Date.now(); while (!(await f())) { if (Date.now() - t > ms) throw new Error('waited in vain'); await wait(10) } }

/** A cloud that is only a map of files. */
function shelf(files = new Map<string, Buffer>()): Cloud & { files: Map<string, Buffer> } {
  return {
    files,
    list: async (dir: string) => [...files].filter(([k]) => k.startsWith(`${dir}/`)).map(([k, b]) => ({ path: k.slice(dir.length + 1), size: b.length })),
    download: async (from: string, to: string) => { await fs.mkdir(path.dirname(to), { recursive: true }); await fs.writeFile(to, files.get(from)!) },
    upload: async (from: string, to: string) => { files.set(to, await fs.readFile(from)) },
  } as unknown as Cloud & { files: Map<string, Buffer> }
}
const game = (id: string, title: string, more = {}) => ({ source: id.split(':')[0] as 'steam', sourceId: id.split(':')[1]!, title, ...more })

describe('hours', () => {
  it('adds up what was played on two PCs, and gets everything back on a third', async () => {
    const cloud = shelf(), a = new Hours(await tmp(), { id: 'aa', name: 'Desktop' }, () => {}), b = new Hours(await tmp(), { id: 'bb', name: 'Laptop' }, () => {}), g = game('epic:Lantern', 'Lantern Keep')
    await a.init([]); await b.init([]); a.setCloud(cloud); b.setCloud(cloud)
    await a.add(g, Date.now() - 3_600_000, 60); await a.sync()
    await b.add(g, Date.now() - 1_800_000, 30); await b.sync(); await a.sync()
    expect(a.of(g).minutes).toBe(90); expect(b.of(g).minutes).toBe(90)
    const c = new Hours(await tmp(), { id: 'cc', name: 'New' }, () => {})
    await c.init([]); c.setCloud(cloud); await c.sync()
    expect(c.of(g).minutes).toBe(90)
    expect(c.everything().get('epic:Lantern')).toEqual({ title: 'Lantern Keep', minutes: 90 })
    expect(c.days(Date.now() - 86_400_000).reduce((n, d) => n + d.minutes, 0)).toBe(90)
  })
  it('keeps what a store said, without adding it to its own count', async () => {
    const cloud = shelf(), list = [game('steam:777', 'Gravel Run', { playedMinutes: 500, lastPlayed: 7 })]
    const a = new Hours(await tmp(), { id: 'aa', name: 'Desktop' }, () => {}, () => list)
    await a.init([]); await a.add(list[0]!, Date.now(), 45); a.setCloud(cloud); await a.sync()
    expect(a.of(list[0]!).minutes).toBe(500)
    const b = new Hours(await tmp(), { id: 'bb', name: 'New' }, () => {})
    await b.init([]); b.setCloud(cloud); await b.sync()
    expect(b.of(game('steam:777', 'Gravel Run')).minutes).toBe(500)
  })
  it('takes over what was counted before, once', async () => {
    const dir = await tmp(), g = { ...game('manual:x', 'Old One'), trackedMinutes: 120, trackedLast: 5 } as any, one = () => new Hours(dir, { id: 'aa', name: 'Desktop' }, () => {})
    const a = one(); await a.init([g]); expect(a.of(g).minutes).toBe(120)
    await a.add(g, Date.now(), 10)
    const b = one(); await b.init([g]); expect(b.of(g).minutes).toBe(130)
  })
  it('gets this PC’s own count back from the cloud after its data was lost, and survives a cloud that fails', async () => {
    const cloud = shelf(), g = game('gog:1207', 'Tide Fall'), a = new Hours(await tmp(), { id: 'aa', name: 'Desktop' }, () => {})
    await a.init([]); await a.add(g, Date.now(), 70); a.setCloud(cloud); await a.sync()
    const again = new Hours(await tmp(), { id: 'aa', name: 'Desktop' }, () => {})
    await again.init([]); again.setCloud(cloud); await again.sync(); expect(again.of(g).minutes).toBe(70)
    again.setCloud({ ...cloud, list: async () => { throw new Error('No connection') } } as Cloud); await again.sync()
    expect(again.error).toBe('No connection'); expect(again.of(g).minutes).toBe(70)
  })
  it('uploads again when the size stays the same', async () => {
    const cloud = shelf(), g = game('gog:1', 'X'), a = new Hours(await tmp(), { id: 'aa', name: 'D' }, () => {})
    await a.init([]); a.setCloud(cloud); await a.add(g, 1_700_000_000_000, 11); await a.sync(); const size = cloud.files.get('_hours/aa.json')!.length
    await a.add(g, 1_700_000_000_000, 11).catch(() => {}); await a.sync()
    expect(cloud.files.get('_hours/aa.json')!.length).not.toBe(size)
  })
  it('knows the same game by the same name, however it was installed', () => {
    expect(hourKey({ source: 'gog-offline', sourceId: '1207', title: 'Tide Fall' })).toBe('gog:1207')
    expect(hourKey({ source: 'heroic', sourceId: 'legendary/Lantern', title: 'x' })).toBe('epic:Lantern')
    expect(hourKey({ source: 'steam', sourceId: '777@a1b2c3', title: 'x' })).toBe('steam:777')
    expect(hourKey({ source: 'manual', sourceId: 'zz', title: 'Paper Moons!' })).toBe('title:paper-moons')
  })
})

describe('sign-ins', () => {
  it('lie encrypted on the disk, and are lent to a tool only while it runs', async () => {
    const dir = await tmp(), file = path.join(dir, 'accounts.bin'), plain = path.join(dir, 'user.json')
    const v = new Vault(file, 'key'); await v.load(); await v.set('epic', { token: 'top-secret-1' })
    expect((await fs.readFile(file)).includes('top-secret')).toBe(false)
    const use = (then: () => Promise<void>) => v.lend('epic', plain, (x) => x, (j) => j, then)
    await Promise.all([use(async () => { expect(await read(plain)).toContain('top-secret-1'); await wait(30) }), use(async () => { await wait(80); await fs.writeFile(plain, JSON.stringify({ token: 'top-secret-2' })) })])
    expect(existsSync(plain)).toBe(false); expect(v.get('epic').token).toBe('top-secret-2')
    await use(async () => { throw new Error('crash') }).catch(() => {}); expect(existsSync(plain)).toBe(false)
    const w = new Vault(file, 'key'); await w.load(); expect(w.get('epic').token).toBe('top-secret-2')
    const other = new Vault(file, 'another PC'); await other.load(); expect(other.get('epic')).toBeUndefined()
  })
  it('stay away when the person signed out while the tool was running', async () => {
    const dir = await tmp(), v = new Vault(path.join(dir, 'a.bin'), 'k'); await v.set('gog', { token: 'x' })
    await v.lend('gog', path.join(dir, 'auth.json'), (x) => x, (j) => j, async () => { await v.set('gog', null) })
    expect(v.get('gog')).toBeUndefined(); expect(existsSync(path.join(dir, 'auth.json'))).toBe(false)
  })
})

describe('downloads', () => {
  const job = (n: string, more: Partial<Job> = {}): Omit<Job, 'status'> => ({ game: n, store: 'epic', ref: n, title: n, kind: 'install', base: '/games', target: 'windows', ...more })
  async function queue(file?: string) {
    file ??= path.join(await tmp(), 'downloads.json')
    const log: string[] = [], ends = new Map<string, { ok(): void; no(e: Error): void }>()
    const h: DownloadHost = {
      file, changed() {}, async finished(j) { log.push(`finished ${j.game}`) }, async dropped(j) { log.push(`dropped ${j.game}`) }, async paused(j) { log.push(`paused ${j.game}`) },
      work: (j, signal, tell) => new Promise<Own>((ok, no) => { log.push(`start ${j.game}`); tell({ share: 0.5, got: 5, total: 10 }); ends.set(j.game, { ok: () => ok({} as Own), no }); signal.addEventListener('abort', () => no(new Error('stopped'))) }),
    }
    const d = new Downloads(h); await d.init()
    return { d, log, ends, file, of: (n: string) => d.view().find((x) => x.gameId === n) }
  }
  it('runs one after the other', async () => {
    const q = await queue(); await q.d.add(job('a')); await q.d.add(job('b')); await q.d.add(job('c'))
    expect(q.of('a')!.status).toBe('running'); expect(q.of('a')!.share).toBe(0.5); expect(q.of('b')!.status).toBe('waiting')
    await q.d.act('c', 'first'); q.ends.get('a')!.ok(); await until(() => q.log.includes('start c'))
    expect(q.log).toEqual(['start a', 'finished a', 'start c']); expect(q.of('a')!.status).toBe('done')
  })
  it('pauses, goes on, and cancels only what is asked', async () => {
    const q = await queue(); await q.d.add(job('a')); await q.d.add(job('b'))
    await q.d.act('a', 'pause'); expect(q.of('a')!.status).toBe('paused'); await until(() => q.log.includes('start b'))
    await q.d.act('a', 'resume'); expect(q.of('a')!.status).toBe('waiting')
    await q.d.act('b', 'cancel'); expect(q.of('b')).toBeUndefined(); await until(() => q.log.filter((x) => x === 'start a').length === 2)
    expect(q.log).toContain('dropped b'); expect(q.log).not.toContain('dropped a')
  })
  it('goes on after the launcher was closed, and shows what went wrong', async () => {
    const q = await queue(); await q.d.add(job('a')); await q.d.add(job('b')); await q.d.close()
    const again = await queue(q.file); expect(again.of('a')!.status).toBe('waiting'); again.d.resume(); await until(() => again.log.includes('start a'))
    again.ends.get('a')!.no(new Error('The drive is full.')); await until(() => again.of('a')!.status === 'failed')
    expect(again.of('a')!.message).toBe('The drive is full.'); expect(again.log).toContain('start b')
    await again.d.act('a', 'resume'); expect(again.of('a')!.status).toBe('waiting')
  })
  it('gives up on a tool that hangs', async () => {
    vi.useFakeTimers()
    try {
      const file = path.join('/tmp', `sp-${process.pid}-q.json`), q = await queue(file); void q.d.add(job('a')); await vi.waitFor(() => expect(q.of('a')?.status).toBe('running'))
      await vi.advanceTimersByTimeAsync(13 * 60_000); await vi.waitFor(() => expect(q.of('a')!.status).toBe('failed'))
      expect(q.of('a')!.message).toMatch(/stood still/); await fs.rm(file, { force: true })
    } finally { vi.useRealTimers() }
  })
  it('measures free space for a folder that isn’t there yet', async () => { expect(await freeSpace(path.join(await tmp(), 'not', 'yet'))).toBeGreaterThan(0) })
  it('reads how far the tools are', () => {
    const m = {} as Record<string, number>
    for (const l of ['[DLManager] INFO: = Progress: 41.50% (412/993), Running for 00:01:00, ETA: 00:01:24', '[DLManager] INFO:  - Downloaded: 512.00 MiB, Written: 700.00 MiB', '[DLManager] INFO:  + Download\t- 12.50 MiB/s (raw) / 20.00 MiB/s (decompressed)']) readMeter(l, m)
    expect(m.share).toBeCloseTo(0.415); expect(m.got).toBe(512 * 1048576); expect(m.speed).toBe(12.5 * 1048576); expect(m.left).toBe(84)
  })
})

describe('Steam’s files', () => {
  const LIBS = '"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"C:\\\\Program Files (x86)\\\\Steam"\n\t\t"apps"\n\t\t{\n\t\t\t"777"\t\t"1"\n\t\t}\n\t}\n}\n'
  it('gets a new library folder without losing the others', () => {
    const t = addLibrary(LIBS, 'D:\\Games\\SteamLibrary'), v = dig(parseVdf(t), 'libraryfolders')
    expect(str(dig(v, '1'), 'path')).toBe('D:\\Games\\SteamLibrary'); expect(str(dig(v, '0'), 'path')).toBe('C:\\Program Files (x86)\\Steam'); expect(str(dig(v, '0', 'apps'), '777')).toBe('1')
    expect(addLibrary(t, 'd:/games/steamlibrary/')).toBe(t)
    expect(str(dig(parseVdf(addLibrary('"libraryfolders"\r\n{\r\n}\r\n', '/mnt/x')), 'libraryfolders', '0'), 'path')).toBe('/mnt/x')
  })
  it('asks for a game the way Steam writes it', async () => {
    const f = path.join(await tmp(), 'appmanifest_9.acf'); await fs.writeFile(f, newManifest({ id: '9', name: 'A "quoted" name', installdir: 'Quoted', owner: '765' }))
    expect(await readManifest(f)).toMatchObject({ flags: 1026, dir: 'Quoted', toGet: 0 }); expect(str(dig(parseVdf((await read(f))!), 'appstate'), 'lastowner')).toBe('765')
  })
  it('reads names, folders and sizes from appinfo.vdf, in the old and the new layout', async () => {
    for (const version of [0x28, 0x29]) {
      const names: string[] = [], n = (s: string) => { let i = names.indexOf(s); if (i < 0) i = names.push(s) - 1; const b = Buffer.alloc(4); b.writeUInt32LE(i); return version === 0x29 ? b : Buffer.from(`${s}\0`) }
      const pack = (o: Record<string, any>): Buffer => Buffer.concat([...Object.entries(o).map(([k, v]) => typeof v === 'object' ? Buffer.concat([Buffer.from([0]), n(k), pack(v)]) : Buffer.concat([Buffer.from([1]), n(k), Buffer.from(`${v}\0`)])), Buffer.from([8])])
      const app = (id: number, o: object) => { const body = pack({ appinfo: o }), h = Buffer.alloc(68); h.writeUInt32LE(id, 0); h.writeUInt32LE(60 + body.length, 4); return Buffer.concat([h, body]) }
      const depot = (size: number, download: number, config = {}) => ({ config, manifests: { public: { gid: '1', size: String(size), download: String(download) } } })
      const apps = [app(5, { common: { name: 'Other', type: 'Tool' } }), app(777, { common: { name: 'Gravel Run', type: 'Game', oslist: 'windows,linux' }, config: { installdir: 'GravelRun' }, depots: { 1: depot(100, 60, { oslist: 'windows' }), 2: depot(90, 50, { oslist: 'linux' }), 3: depot(10, 5), 4: depot(7, 7, { language: 'german' }), branches: {} } })]
      const head = Buffer.alloc(version === 0x29 ? 16 : 8); head.writeUInt32LE(0x07564400 | version, 0); head.writeUInt32LE(1, 4)
      const end = Buffer.alloc(4), body = Buffer.concat([...apps, end])
      if (version === 0x29) head.writeBigInt64LE(BigInt(16 + body.length), 8)
      const count = Buffer.alloc(4); count.writeUInt32LE(names.length)
      const f = path.join(await tmp(), 'appinfo.vdf'); await fs.writeFile(f, Buffer.concat([head, body, ...(version === 0x29 ? [count, Buffer.from(names.map((s) => `${s}\0`).join(''))] : [])]))
      expect((await readAppInfo(f, ['777', '9'])).get('777')).toMatchObject({ name: 'Gravel Run', type: 'game', installdir: 'GravelRun', systems: ['windows', 'linux'], disk: 100, download: 55 })
    }
    expect((await readAppInfo('/nowhere', ['1'])).size).toBe(0)
  })
  it('takes off one game and nothing beside it', async () => {
    const home = await tmp(), root = path.join(home, '.local/share/Steam'), apps = path.join(root, 'steamapps')
    await put(path.join(apps, 'libraryfolders.vdf'), `"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"${root}"\n\t}\n}\n`); await put(path.join(root, 'config/loginusers.vdf'), '"users"\n{\n\t"765"\n\t{\n\t\t"MostRecent"\t\t"1"\n\t}\n}\n')
    await put(path.join(apps, 'appmanifest_9.acf'), newManifest({ id: '9', name: 'Nine', installdir: 'Nine' })); await put(path.join(apps, 'appmanifest_8.acf'), newManifest({ id: '8', name: 'Bad', installdir: '..' }))
    await put(path.join(apps, 'common/Nine/x'), '1'); await put(path.join(apps, 'common/Ten/x'), '1')
    const c = new SteamClient(fakeEnv(home)); expect(await c.problem()).toBeUndefined(); expect(await c.owner()).toBe('765')
    await c.remove('9'); await c.remove('8')
    expect(existsSync(path.join(apps, 'common/Nine'))).toBe(false); expect(existsSync(path.join(apps, 'common/Ten/x'))).toBe(true); expect(existsSync(path.join(apps, 'libraryfolders.vdf'))).toBe(true)
    expect(await new SteamClient(fakeEnv(await tmp())).problem()).toMatch(/isn’t on this PC/)
  })
})

describe('runtimes that come with a game', () => {
  it('are installed with one question, and only once', async () => {
    const dir = await tmp(), asked: string[] = [], file = path.join(dir, 'done.json'); await put(path.join(dir, 'a/vc_redist.x64.exe'), 'abc'); await put(path.join(dir, 'b/vc_redist.x64.exe'), 'abc'); await put(path.join(dir, 'b/dxsetup.exe'), 'abcd')
    const env = fakeEnv(dir, { platform: 'win32', powershell: async (s: string) => { asked.push(s); const p = /-File "([^"]+)"/.exec(s)![1]!, t = (await read(p))!; await fs.writeFile(`${file}.log`, [...t.matchAll(/-Value '([^']*)'/g)].map((m) => m[1]).join('\r\n')); return '' } })
    const step = (f: string) => ({ name: path.basename(f), exe: path.join(dir, f), args: ['/quiet'] })
    expect(await setUpOnce([step('a/vc_redist.x64.exe')], file, env)).toBeUndefined()
    expect(await setUpOnce([step('b/vc_redist.x64.exe'), step('b/dxsetup.exe'), step('b/missing.exe')], file, env)).toBeUndefined()
    expect(asked.length).toBe(2); expect(await setUpOnce([step('b/dxsetup.exe')], file, env)).toBeUndefined(); expect(asked.length).toBe(2)
    expect(await setUpOnce([{ ...step('b/dxsetup.exe'), exe: path.join(dir, 'a/vc_redist.x64.exe') }], path.join(dir, 'other.json'), { ...env, powershell: async () => '' })).toMatch(/wasn’t installed/)
  })
  it('can’t break out of their line', () => {
    const s = setupScript([{ exe: "C:\\Games\\Joe's Game\\x.exe", args: ["/log=C:\\a b\\l.txt", "'; Remove-Item C:\\"], key: "k'1" }], 'C:\\out.log')
    expect(s).toContain("-FilePath 'C:\\Games\\Joe''s Game\\x.exe'"); expect(s).toContain("\"''; Remove-Item C:\\\""); expect(s).toContain("'k''1'")
    expect(setupScript([{ exe: 'C:\\r\\b.msi', args: [], key: 'k' }], 'o')).toContain("-ArgumentList '/i C:\\r\\b.msi /quiet /norestart'")
  })
})

describe('Epic friends', () => {
  let stop = () => {}
  afterEach(() => stop())
  /** Speaks as much XMPP over WebSocket as the launcher needs. */
  function chat() {
    const got: string[] = [], socks: Socket[] = []
    const say = (s: Socket, t: string) => { const b = Buffer.from(t), h = b.length < 126 ? Buffer.from([0x81, b.length]) : Buffer.from([0x81, 126, b.length >> 8, b.length & 255]); s.write(Buffer.concat([h, b])) }
    const srv = http.createServer().on('upgrade', (q, s: Socket) => {
      socks.push(s); s.on('error', () => {})
      s.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Protocol: xmpp\r\nSec-WebSocket-Accept: ${createHash('sha1').update(`${q.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')}\r\n\r\n`)
      let buf = Buffer.alloc(0), auth = false
      s.on('data', (d: Buffer) => {
        buf = Buffer.concat([buf, d])
        for (;;) {
          if (buf.length < 6) return
          let len = buf[1]! & 127, at = 2
          if (len === 126) { len = buf.readUInt16BE(2); at = 4 }
          if (buf.length < at + 4 + len) return
          const mask = buf.subarray(at, at + 4), op = buf[0]! & 15, t = Buffer.from(buf.subarray(at + 4, at + 4 + len).map((x, i) => x ^ mask[i % 4]!)).toString(); buf = buf.subarray(at + 4 + len)
          if (op !== 1) return void s.end()
          got.push(t)
          if (t.startsWith('<open')) { say(s, '<open/>'); say(s, auth ? '<stream:features><bind/></stream:features>' : '<stream:features><mechanisms/></stream:features>') } else if (t.startsWith('<auth')) { auth = true; say(s, '<success/>') } else if (/id="bind"/.test(t)) say(s, '<iq id="bind" type="result"/>')
        }
      })
    })
    return { got, srv, all: (t: string) => socks.forEach((s) => say(s, t)), url: () => `ws://127.0.0.1:${(srv.address() as AddressInfo).port}/` }
  }
  it('show what they play', async () => {
    const c = chat(); await new Promise<void>((ok) => c.srv.listen(0, '127.0.0.1', ok))
    const e = new EpicStatus(async () => ({ id: 'me', token: 'tok' }), () => {}, c.url()); stop = () => { e.stop(); c.srv.close() }
    e.play('Lantern Keep'); e.start(); await until(() => c.got.some((x) => x.startsWith('<presence')))
    expect(Buffer.from(/>([^<]+)<\/auth/.exec(c.got.find((x) => x.startsWith('<auth'))!)![1]!, 'base64').toString()).toBe('\0me\0tok'); expect(c.got.at(-1)).toContain('Playing Lantern Keep')
    c.all('<presence from="tomas@prod.ol.epicgames.com/V2:launcher:WIN::AB"><status>{&quot;Status&quot;:&quot;Playing Tide &amp; Fall&quot;}</status></presence>'); await until(() => e.of('tomas')); expect(e.of('tomas')).toEqual({ state: 'playing', game: 'Tide & Fall' })
    c.all('<presence from="lena@prod.ol.epicgames.com/V2:launcher:WIN::CD"><show>away</show><status/></presence>'); await until(() => e.of('lena')); expect(e.of('lena')).toEqual({ state: 'away' })
    c.all('<presence type="unavailable" from="tomas@prod.ol.epicgames.com/V2:launcher:WIN::AB"/>'); await until(() => !e.of('tomas'))
  })
  it('are understood in every spelling', () => {
    expect(readStatus('V2:launcher:WIN::1', undefined, '{"Status":"","bIsPlaying":false,"ProductName":"Epic Games Launcher"}')).toEqual({ state: 'online' })
    expect(readStatus('V2:launcher:WIN::1', undefined, '{"bIsPlaying":true,"ProductName":"Moss"}')).toEqual({ state: 'playing', game: 'Moss' })
    expect(readStatus('V2:RocketRacer:WIN::1', undefined, undefined)).toEqual({ state: 'playing', game: 'Rocket Racer' })
    expect(readStatus('V2:launcher:WIN::1', 'away', 'hello')).toEqual({ state: 'away' })
  })
})
