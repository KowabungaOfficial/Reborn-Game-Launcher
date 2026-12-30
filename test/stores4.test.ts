import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Library } from '../src/main/library'
import { Agent, agentError, codeOf, launchCode } from '../src/main/online/battlenet'
import { Demux } from '../src/main/online/demux'
import { folderName, newest, touchup } from '../src/main/online/ea'
import { decode, encode, type Shape } from '../src/main/online/pb'
import { crew, Fatal, grab, Journal, safeJoin } from '../src/main/online/pull'
import { describe as about, readManifest, registryFile, slicePath, Ubisoft, wanted } from '../src/main/online/ubisoft'
import { Vault } from '../src/main/online/vault'
import type { Work } from '../src/main/online/types'
import { installScript, product, storeError, Xbox } from '../src/main/online/xbox'
import { extract, readDirectory } from '../src/main/online/zipnet'
import { bareUid } from '../src/main/stores/windows'
import { agentServer, fileServer, listen, testCert, ubiBuild, ubiConfig, ubiServer, zipOf, type UbiGame } from './fakes'

const dirs: string[] = [], closers: (() => void)[] = []
const tmp = async () => { const d = await fs.mkdtemp(path.join(os.tmpdir(), 'rgl4-')); dirs.push(d); return d }
afterAll(async () => { for (const c of closers) c(); for (const d of dirs) await fs.rm(d, { recursive: true, force: true }) })
const text = (n: number) => Buffer.from(Array.from({ length: n }, (_, i) => `line ${i % 977}\n`).join('')), noise = (n: number) => randomBytes(n)

describe('Ubisoft’s messages', () => {
  const s: Shape = { a: [1, 'int'], b: [2, 'text'], c: [3, 'bytes'], d: [4, { x: [1, 'bool'], y: [2, 'int', 'many'] }, 'many'], e: [500, 'int'] }
  it('come back as they were sent', () => {
    const v = { a: 2 ** 41 + 3, b: 'Äpfel', c: Buffer.from([0, 255]), d: [{ x: true, y: [1, 300] }, { x: false, y: [] }], e: 7 }
    expect(decode(s, encode(s, v))).toEqual(v)
  })
  it('may have fields nobody knows, and numbers packed together', () => {
    const known: Shape = { n: [2, 'int', 'many'] }
    // field 1 as 8 bytes, field 2 packed [1, 150], field 9 as text
    expect(decode(known, Buffer.from([0x09, 1, 2, 3, 4, 5, 6, 7, 8, 0x12, 3, 1, 0x96, 1, 0x4a, 1, 65]))).toEqual({ n: [1, 150] })
    expect(() => decode(known, Buffer.from([0x12, 9, 1]))).toThrow()
  })
})

describe('Large archives on a server', () => {
  const files = [
    { name: '__Installer/installerdata.xml', data: text(50) }, { name: 'empty.txt', data: Buffer.alloc(0) }, { name: 'Data/', data: Buffer.alloc(0) },
    ...Array.from({ length: 60 }, (_, i) => ({ name: `Data/small${i}.txt`, data: text(100 + i * 40) })),
    { name: 'Data/packed.bin', data: Buffer.concat([noise(9_000_000), text(400_000)]) }, { name: 'Data/plain.cas', data: noise(17_000_123), store: true }, { name: 'Game.exe', data: noise(300_000) },
  ]
  for (const long of [false, true]) it(`are unpacked without fetching them whole${long ? ', with the numbers of very large ones' : ''}`, async () => {
    const zip = await zipOf(files, long), dir = await tmp()
    let asked = 0, most = 0, fails = 0
    const s = fileServer(() => zip, { before(_p, r) { asked++; if (r) most = Math.max(most, r[1] - r[0]); if (asked % 9 === 0) { fails++; return asked % 2 ? 503 : -1 } } }), port = await listen(s)
    closers.push(() => s.close())
    const range = (from: number, to: number, got: (n: number) => void = () => {}, signal?: AbortSignal) => grab(fetch, `http://127.0.0.1:${port}/x.zip`, { from, to, got, signal, store: 'EA' })
    const again = async (from: number, to: number) => { for (;;) try { return await range(from, to) } catch { /* once more */ } }
    const entries = await readDirectory(again, zip.length)
    expect(entries.map((e) => e.name)).toEqual(files.map((f) => f.name))
    const j = await Journal.open(path.join(dir, 'log'), 'v1'), stop = new AbortController(), out = path.join(dir, 'game')
    // Stopped in the middle, then again from there.
    let calls = 0
    await expect(extract({ entries, dir: out, journal: j, want: () => true, range: async (...a) => { const b = await range(...a); if (++calls === 6) setTimeout(() => stop.abort(), 1); return b }, signal: stop.signal, pause: 5, at: 2, tell: () => {} })).rejects.toThrow('stopped')
    expect(j.size).toBeGreaterThan(0)
    const j2 = await Journal.open(path.join(dir, 'log'), 'v1')
    let first: number | undefined
    await extract({ entries, dir: out, journal: j2, want: () => true, range, signal: new AbortController().signal, pause: 5, tell: (m) => { first ??= m.share } })
    expect(first).toBeGreaterThan(0.1)
    for (const f of files) if (!f.name.endsWith('/')) expect((await fs.readFile(path.join(out, f.name))).equals(f.data), f.name).toBe(true)
    expect((await fs.readdir(path.join(out, 'Data'))).filter((n) => /rgl-/.test(n))).toEqual([])
    expect(most).toBeLessThan(9 * 1024 * 1024)
    expect(fails).toBeGreaterThan(0)
  }, 60_000)
  it('are refused when a name points out of the folder', async () => {
    expect(() => safeJoin('/g', '../x')).toThrow(Fatal)
    expect(() => safeJoin('/g', 'C:/x')).toThrow(Fatal)
    expect(() => safeJoin('/g', 'a/../../x')).toThrow(Fatal)
    expect(() => safeJoin('/g', 'a/nul.txt')).toThrow(Fatal)
    expect(safeJoin('/g', 'a\\b/c d.txt')).toBe(path.join('/g', 'a', 'b', 'c d.txt'))
  })
  it('stop with plain words when the drive is full', async () => {
    const e = Object.assign(new Error('x'), { code: 'ENOSPC' })
    await expect(crew([1, 2, 3], { at: 2, signal: new AbortController().signal, pause: 1, one: async () => { throw e } })).rejects.toThrow(/drive is full/)
  })
})

describe('EA', () => {
  it('takes the newest build that is out', () => {
    expect(newest([{ buildId: 'a', downloadType: 'LIVE', buildLiveDate: '2024-01-01T00:00Z' }, { buildId: 'c', downloadType: 'STAGED', buildLiveDate: '2027-01-01T00:00Z' }, { buildId: 'b', downloadType: 'LIVE', buildLiveDate: '2025-01-01T00:00Z', gameVersion: '2' }])).toEqual({ id: 'b', version: '2' })
    expect(newest([])).toBeNull()
  })
  it('runs the game’s last step with the folder in it', async () => {
    const d = path.join(await tmp(), 'My Game')
    await fs.mkdir(path.join(d, '__Installer'), { recursive: true })
    await fs.writeFile(path.join(d, '__Installer', 'Touchup.exe'), 'MZ')
    const xml = '<DiPManifest><touchup><filePath>/__Installer/Touchup.exe</filePath><parameters>install -locale {locale} -installPath "{installLocation}" -autologging</parameters></touchup></DiPManifest>'
    for (const raw of [Buffer.from(xml), Buffer.from('\uFEFF' + xml, 'utf16le')]) {
      await fs.writeFile(path.join(d, '__Installer', 'installerdata.xml'), raw)
      expect(await touchup(d, 'My Game', 'b1', false)).toEqual([{ name: 'My Game', exe: path.join(d, '__Installer', 'Touchup.exe'), args: ['install', '-locale', 'en_US', '-installPath', d, '-autologging'], own: 'once' }])
    }
    await fs.writeFile(path.join(d, '__Installer', 'installerdata.xml'), xml.replace('<touchup>', '<featureFlags forceTouchupInstallerAfterUpdate="1" /><touchup>'))
    expect((await touchup(d, 'x', 'b1', true))[0]!.own).toBe('b1')
    expect((await touchup(d, 'x', 'b1', true))[0]!.args[4]).toBe('Z:' + d.replace(/\//g, '\\'))
  })
  it('names folders in a way Windows accepts', () => { expect(folderName('NEED FOR SPEED™: Heat?')).toBe('NEED FOR SPEED Heat'); expect(folderName('...')).toBe('Game') })
})

describe('Ubisoft', () => {
  const cert = testCert(), has = it.skipIf(!cert || !(tls as any).setDefaultCACertificates)
  beforeAll(() => { if (cert) (tls as any).setDefaultCACertificates?.([...(tls as any).getCACertificates('default'), cert.ca]) })
  it('knows where a slice is', () => {
    expect(slicePath('0a000000')).toBe('slices_v3/a/0A000000')
    expect(slicePath('1f000000')).toBe('slices_v3/v/1F000000')
    expect(slicePath('2c')).toBe('slices_v3/c/2C')
  })
  it('reads what Ubisoft says about a game', () => {
    expect(about(ubiConfig('Assassin’s Creed® Test'))).toEqual({ title: 'Assassin’s Creed Test', cover: expect.stringMatching(/assets\/thumb\.jpg$/), hero: expect.stringMatching(/wide\.jpg$/), playable: true, addon: false, platform: undefined })
    expect(about(ubiConfig('X', '  third_party_platform:\n    name: Steam\n'))!.platform).toBe('Steam')
    expect(about('root: [')).toBeNull()
    expect(about(undefined)).toBeNull()
  })
  it('takes only the parts that belong to the person', async () => {
    const b = ubiBuild([{ name: 'a', data: text(3) }, { name: 'en.txt', data: text(4), language: 'en-US' }, { name: 'de.txt', data: text(5), language: 'de-DE' }, { name: 'dlc1', data: text(6), uplay: 11 }, { name: 'dlc2', data: text(7), uplay: 12 }, { name: 'hd', data: text(8), optional: true }])
    const m = await readManifest(b.files.get(`manifests/${b.sha}.manifest`)!), w = wanted(m, new Set([11]))
    expect(w.files.map((f) => f.name)).toEqual(['a', 'en.txt', 'dlc1'])
    expect(w.language).toBe('en-US')
  })
  it('writes a registry file that Windows understands', () => {
    const t = registryFile('635', 'Six "Siege"', 'D:\\Games\\Six', 'C:\\U', { registry: [{ key: 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Ubisoft\\Six\\Path', type: 0, texts: [{ value: '{{InstallDir}}\\x' }], numbers: [] }, { key: 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\Run', type: 0, texts: [{ value: 'evil' }], numbers: [] }, { key: 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Ubisoft\\Six\\N', type: 1, texts: [], numbers: [{ value: 5 }] }] }, 'en-US')
    expect(t).toContain('[HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs\\635]\r\n"InstallDir"="D:/Games/Six/"')
    expect(t).toContain('"Path"="D:\\\\Games\\\\Six\\\\x"')
    expect(t).toContain('"N"=dword:00000005')
    expect(t).toContain('"DisplayName"="Six \\"Siege\\""')
    expect(t).not.toContain('evil')
  })

  for (const method of [1, 3] as const) has(`downloads, goes on after a pause, updates and repairs (${method === 1 ? 'deflate' : 'zstd'})`, async () => {
    const dir = await tmp(), big = noise(3_000_000), store = new Map<string, Buffer>()
    const v1 = [{ name: 'Game.exe', data: noise(200_000) }, { name: 'data\\big.forge', data: big }, { name: 'data\\same.forge', data: big.subarray(0, 640 * 1024) }, { name: 'readme.txt', data: text(5000) }, { name: 'empty', data: Buffer.alloc(0) }, { name: 'gone.txt', data: text(9) }, { name: 'de.txt', data: text(10), language: 'de-DE' }]
    const put = (b: ReturnType<typeof ubiBuild>) => { for (const [k, v] of b.files) store.set(k, v); return b.sha }
    const games: UbiGame[] = [{ id: 635, uplay: 4, title: 'Six', config: ubiConfig('Six'), manifest: put(ubiBuild(v1, { method, runs: [{ exe: 'Game.exe', cwd: '', args: '/quiet', about: 'Runtime' }] })) }, { id: 9, title: 'DLC', config: ubiConfig('DLC', '  is_ulc: yes\n'), manifest: 'X' }, { id: 10, title: 'Epic copy', config: ubiConfig('Epic copy'), manifest: 'X', partner: 1 }, { id: 11, title: 'Old', config: ubiConfig('Old') }]
    let served: string[] = [], n = 0, tickets = new Set(['T2']), drops = 1
    const web = fileServer((p) => store.get(p), { before(p) { served.push(p); if (++n % 11 === 0) return 503 } }), port = await listen(web)
    const heard: string[] = [], dmx = ubiServer(cert!, { games: () => games, ticket: (t) => tickets.has(t), url: (p) => [`http://127.0.0.1:${port}/${p}`], heard: (w, m) => heard.push(m === undefined ? w : `${w} ${JSON.stringify(m)}`), drop: () => heard.filter((h) => h.startsWith('urls')).length === 3 && drops-- > 0 }), dport = await listen(dmx)
    closers.push(() => web.close(), () => dmx.close())
    process.env.RGL_DEMUX = `localhost:${dport}`
    const vault = new Vault(path.join(dir, 'v'), 's'), api = async (url: string, init: any) => {
      if (!String(url).includes('ubiservices')) return fetch(url, init)
      const h = init.headers
      if (init.method === 'PUT') return h.Authorization === 'Ubi_v1 t=T1' && tickets.has('T2') ? Response.json({ ticket: 'T2', sessionId: 'S2', rememberMeTicket: 'R2', expiration: '2027-01-01T03:00:00.1234567Z', serverTime: '2027-01-01T00:00:00.1234567Z' }) : Response.json({}, { status: 401 })
      return h.Authorization === 'rm_v1 t=R2' ? Response.json({ ticket: 'T3', sessionId: 'S3', rememberMeTicket: 'R3', nameOnPlatform: 'Joe' }) : Response.json({}, { status: 401 })
    }
    const u = new Ubisoft(vault, api as any, path.join(dir, 'u'), async () => undefined)
    const who = await u.signIn(async (p) => (await p.found('https://connect.ubisoft.com/ready', async () => '', async () => ({ PRODloginData: JSON.stringify({ ticket: 'T1', sessionId: 'S1', userId: 'U' }), PRODrememberMe: JSON.stringify({ rememberMeTicket: 'R1' }), PRODlastProfile: JSON.stringify({ nameOnPlatform: 'Joe' }) })))!)
    expect(who).toMatchObject({ id: 'U', name: 'Joe' })
    expect(await u.owned()).toMatchObject([{ id: '635', title: 'Six', ids: ['635', '4'], needs: undefined }, { id: '11', title: 'Old', needs: 'Ubisoft Connect' }])
    expect(heard[0]).toBe('sign-in {"ok":true,"version":14000}')
    const plan = await u.plan('635')
    expect(plan.disk).toBe(v1.filter((f) => !f.language).reduce((s, f) => s + f.data.length, 0))
    const base = path.join(dir, 'games'), stop = new AbortController(), work = (o: Partial<Work> = {}): Work => ({ id: '635', title: 'Six', base, target: 'windows', kind: 'install', signal: new AbortController().signal, tell: () => {}, ...o })
    await expect(u.work(work({ signal: stop.signal, tell: (m) => { if ((m.share ?? 0) > 0.4) stop.abort() } }))).rejects.toThrow('stopped')
    served = []
    let first: number | undefined
    const own = await u.work(work({ tell: (m) => { if (m.share !== undefined && !m.note) first ??= m.total } })), game = path.join(base, 'Six')
    const right = async (files: { name: string; data: Buffer; language?: string }[]) => { for (const f of files) if (!f.language) expect((await fs.readFile(path.join(game, ...f.name.split('\\')))).equals(f.data), f.name).toBe(true) }
    await right(v1)
    expect(first).toBeLessThan(plan.download!)
    await expect(fs.stat(path.join(game, 'de.txt'))).rejects.toThrow()
    expect(own).toMatchObject({ store: 'ubisoft', id: '635', dir: game, version: games[0]!.manifest, launch: { kind: 'url', url: 'uplay://launch/635/0' }, setup: [{ exe: 'reg.exe' }, { name: 'Runtime', args: ['/quiet'] }] })

    // Version 2: something in the middle of the large file is new, one file goes, one comes.
    const big2 = Buffer.concat([big.subarray(0, 64 * 1024 * 10), noise(64 * 1024), big.subarray(64 * 1024 * 11)]), v2 = [v1[0]!, { name: 'data\\big.forge', data: big2 }, v1[2]!, v1[3]!, v1[4]!, { name: 'new.txt', data: text(77) }]
    games[0]!.manifest = put(ubiBuild(v2, { method }))
    expect((await u.owned())[0]!.version).toBe(games[0]!.manifest)
    served = []
    await u.work(work({ kind: 'update', dir: game }))
    await right(v2)
    expect(new Set(served.filter((p) => p.startsWith('slices'))).size).toBe(2)
    await expect(fs.stat(path.join(game, 'gone.txt'))).rejects.toThrow()

    // A damaged byte and a missing file: only these come again.
    const h = await fs.open(path.join(game, 'data', 'big.forge'), 'r+')
    await h.write(Buffer.from('damage'), 0, 6, 64 * 1024 * 20 + 5)
    await h.close()
    await fs.rm(path.join(game, 'readme.txt'))
    served = []
    await u.work(work({ kind: 'repair', dir: game }))
    await right(v2)
    expect(new Set(served.filter((p) => p.startsWith('slices'))).size).toBe(2)

    // The key grew old: the launcher renews it by itself, and says so when that is no longer possible.
    tickets = new Set(['T3'])
    expect((await u.owned()).length).toBe(2)
    tickets = new Set()
    await expect(u.owned()).rejects.toThrow(/expired/)
    await u.signOut()
  }, 60_000)
  has('says so when nobody is there', async () => { process.env.RGL_DEMUX = '127.0.0.1:1'; await expect(Demux.connect()).rejects.toThrow(/can’t be reached/) })
})

describe('Battle.net', () => {
  it('reads the short names out of the account page’s numbers', () => {
    expect([5730135, 5198665, 1096108883, 17459, 4613486].map(codeOf)).toEqual(['WoW', 'OSI', 'AUKS', 'D3', 'Fen'])
    expect(['s2_enus', 'hs_beta', 'wow_classic', 'diablo3_dede', 'odin'].map(bareUid)).toEqual(['s2', 'hs_beta', 'wow_classic', 'diablo3', 'odin'])
    expect(['s2_enus', 'hs_beta', 'spot', 'fenris'].map(launchCode)).toEqual(['S2', 'WTCG', 'SPOT', 'Fen'])
  })
  const setUp = async (o: Partial<Parameters<typeof agentServer>[0]> = {}) => {
    const d = await tmp(), heard: any[] = [], s = agentServer({ heard, ...o }), port = await listen(s), started: string[][] = []
    closers.push(() => s.close())
    for (const v of ['Agent.9166', 'Agent.10021']) { await fs.mkdir(path.join(d, 'Battle.net', 'Agent', v), { recursive: true }); await fs.writeFile(path.join(d, 'Battle.net', 'Agent', v, 'Agent.exe'), '') }
    const a = new Agent({ env: { programData: d } as any, path: (p) => `Z:${p}`, start: async (exe, args) => { started.push([exe, ...args]); return null } }, { every: 5, ports: [port] })
    return { d, a, heard, started }
  }
  it('installs through its own service', async () => {
    const { d, a, heard, started } = await setUp(), told: any[] = []
    await a.open()
    expect(started).toEqual([[path.join(d, 'Battle.net', 'Agent', 'Agent.10021', 'Agent.exe'), '--internalclienttools']])
    await a.install({ uid: 'osi', dir: '/g/D2', kind: 'install', signal: new AbortController().signal, tell: (m) => told.push(m.share) })
    expect(heard.slice(0, 3)).toMatchObject([{ method: 'POST', path: 'install', auth: '4242', body: { uid: 'osi', instructions_product: 'NGDP', instructions_patch_url: 'http://us.patch.battle.net:1119/osi' } }, { method: 'POST', path: 'install/osi', body: { game_dir: 'Z:/g/D2\\', finalized: true, language: ['enus'] } }, { method: 'POST', path: 'update', body: { uid: 'osi', priority: { value: 699 } } }])
    expect(told).toEqual([0.25, 0.5, 0.75])
    await a.close()
  })
  it('tries a game’s other name, and explains a refusal', async () => {
    const { a, heard } = await setUp({ refuse: { 'POST install s2_enus': { error: 2221 }, 'POST install osi': { error: 1, form: { min_spec: { error: 2421 } } } } })
    await a.open()
    await a.install({ uid: 's2', dir: 'D:\\g', kind: 'install', signal: new AbortController().signal, tell: () => {} })
    expect(heard.filter((h) => h.path === 'install').map((h) => h.body.uid)).toEqual(['s2_enus', 's2'])
    await expect(a.install({ uid: 'osi', dir: 'D:\\g', kind: 'install', signal: new AbortController().signal, tell: () => {} })).rejects.toThrow(/room on that drive/)
    expect(agentError(7)).toMatch(/number 7/)
  })
  it('stops when the person pauses', async () => {
    const { a } = await setUp({ step: 0.001 }), stop = new AbortController()
    await a.open()
    setTimeout(() => stop.abort(), 60)
    await expect(a.install({ uid: 'osi', dir: 'x', kind: 'install', signal: stop.signal, tell: () => {} })).rejects.toThrow('stopped')
  })
})

describe('Xbox', () => {
  const env = (out: string[] = []) => ({ platform: 'win32', powershell: async () => out.shift() ?? '' }) as any
  const raw = (id: string, title: string, pfn: string, plat = 'Windows.Desktop') => ({ ProductId: id, LocalizedProperties: [{ ProductTitle: title, Images: [{ ImagePurpose: 'Poster', Uri: '//store/p.jpg' }] }], DisplaySkuAvailabilities: [{ Sku: { Properties: { Packages: [{ PackageFamilyName: pfn, MaxDownloadSizeInBytes: 1000, MaxInstallSizeInBytes: 3000, PlatformDependencies: [{ PlatformName: plat }] }] } } }] })
  it('knows a PC game from a console one', () => {
    expect(product(raw('9ABC', 'Halo Infinite (PC)', 'P_1'))).toEqual({ id: '9ABC', pfn: 'P_1', title: 'Halo Infinite', cover: 'https://store/p.jpg', hero: undefined, download: 1000, disk: 3000 })
    expect(product(raw('9ABD', 'Console', 'P_2', 'Windows.Xbox'))).toBeNull()
  })
  it('follows Windows’ store service, prepares a new drive once, and explains errors', async () => {
    const lines = [[{ x: 'volume' }], [{ p: 0, b: 0, t: 0, s: 2 }, { p: 40, b: 400, t: 1000, s: 3 }, { p: 100, b: 1000, t: 1000, s: 0 }]], scripts: string[] = [], added: string[] = [], told: any[] = []
    const x = new Xbox({} as any, (async () => Response.json({ Products: [raw('9ABC', 'Halo', 'P_1')] })) as any, env(), { stream: async (s, line) => { scripts.push(s); const l = lines.shift()!; for (const o of l) line(JSON.stringify(o)); return l[0]!.hasOwnProperty('x') ? 3 : 0 }, elevated: async (s) => { added.push(s) } })
    await x.install({ pfn: 'P_1', title: 'Halo', base: 'E:\\Games', kind: 'install', signal: new AbortController().signal, tell: (m) => told.push(m) })
    expect(added).toEqual(["Add-AppxVolume -Path 'E:\\'"])
    expect(scripts[0]).toContain("$id = '9ABC'; $drive = 'E:\\'")
    expect(told.map((t) => t.note)).toEqual(expect.arrayContaining(['Checking your licence', 'Getting the drive ready']))
    expect(told.at(-1)).toMatchObject({ share: 1, got: 1000 })
    lines.push([{ x: 'refused', e: '0x803F8001' } as any])
    await expect(x.install({ pfn: 'P_1', title: 'Halo', base: 'C:\\', kind: 'install', signal: new AbortController().signal, tell: () => {} })).rejects.toThrow(/no licence/)
    expect(storeError('0x80070070')).toMatch(/free space/)
    expect(installScript("a'; exit", 'C:\\', false)).toContain("$id = 'a''; exit'")
  })
})

describe('One game, one entry', () => {
  const own = (l: Library, id: string) => [...l.games.values()].filter((g) => g.source === id).map((g) => [g.id, g.title, !g.missing, g.installDir])
  it('also when a store’s app calls it something else', async () => {
    const d = await tmp(), pf = path.join(d, 'pf'), g = path.join(pf, 'EA Games', 'BH')
    const env = { platform: 'win32', programFiles: [pf], programData: path.join(d, 'pd'), appData: d, localAppData: d, home: d, reg: async () => ({}), powershell: async () => '', local: (p: string) => p } as any
    const put = async () => { await fs.mkdir(path.join(g, '__Installer'), { recursive: true }); await fs.writeFile(path.join(g, 'Game.exe'), 'x'); await fs.writeFile(path.join(g, '__Installer', 'installerdata.xml'), '<a><contentIDs><contentID>1031469</contentID></contentIDs><gameTitle locale="en_US">BH</gameTitle><launcher><filePath>[X]Game.exe</filePath></launcher></a>') }
    // Listed by the account first, then installed by the EA app.
    const l = new Library(d, env), rows = [{ id: 'OFR.1', title: 'Burnout Harbor', ids: ['OFR.1', '1031469'] }]
    await l.setOwned('ea', rows)
    expect(own(l, 'ea')).toEqual([['ea:OFR.1', 'Burnout Harbor', false, '']])
    await put()
    for (let i = 0; i < 2; i++) { await l.scan(['ea']); expect(own(l, 'ea')).toEqual([['ea:OFR.1', 'Burnout Harbor', true, g]]) }
    await fs.rm(g, { recursive: true })
    await l.scan(['ea'])
    expect(own(l, 'ea')[0]![2]).toBe(false)
    // The other way round: installed first, then signed in.
    await put()
    const m = new Library(path.join(d, 'b'), env)
    await m.scan(['ea'])
    await m.setOwned('ea', rows)
    expect(own(m, 'ea')).toEqual([['ea:BH', 'BH', true, g]])
  })
})
