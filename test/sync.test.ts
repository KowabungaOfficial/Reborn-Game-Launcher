import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { connect, openCloud, type CloudConfig, type ConnectUi } from '../src/main/cloud/connect'
import { Rclone, type RcloneCloud } from '../src/main/cloud/rclone'
import { fakeWindows, fakeEnv, game, pc, put, read, tmp } from './helpers'

const BIN = path.resolve('vendor/linux/rclone/rclone')
const HOUR = 3600_000
const servers: ChildProcess[] = []
const daemons: Rclone[] = []
const freePort = () => new Promise<number>((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as any).port; s.close(() => ok(p)) }) })
const up = async (port: number) => { for (let i = 0; i < 60; i++) { if (await new Promise((ok) => { const s = net.connect(port, '127.0.0.1', () => { s.destroy(); ok(true) }); s.on('error', () => ok(false)) })) return; await new Promise((r) => setTimeout(r, 100)) } throw new Error('server did not start') }
const ui: ConnectUi = { status() {}, ask: async () => '', open() {}, cancelled: () => false, fetch: (u, i) => fetch(u, i), deviceName: 'test' }

afterAll(async () => { for (const d of daemons) await d.stop(); for (const s of servers) s.kill() })

/** The same scenarios against a real WebDAV server, a real S3 server and a plain folder. */
describe.each(['webdav', 's3', 'folder'] as const)('two PCs through %s', (kind) => {
  let values: Record<string, string>, store: string
  beforeAll(async () => {
    store = await tmp()
    if (kind === 'folder') { values = { path: store }; return }
    const port = await freePort()
    if (kind === 'webdav') {
      servers.push(spawn(BIN, ['serve', 'webdav', store, '--addr', `127.0.0.1:${port}`, '--user', 'ana', '--pass', 'p@ss word'], { stdio: 'ignore' }))
      values = { url: `http://127.0.0.1:${port}`, user: 'ana', password: 'p@ss word' }
    } else {
      await fs.mkdir(path.join(store, 'games'))
      servers.push(spawn(BIN, ['serve', 's3', store, '--addr', `127.0.0.1:${port}`, '--auth-key', 'KEY,SECRETSECRET', '--vfs-cache-mode', 'writes'], { stdio: 'ignore' }))
      values = { endpoint: `http://127.0.0.1:${port}`, access_key_id: 'KEY', secret_access_key: 'SECRETSECRET', bucket: 'games' }
    }
    await up(port)
  })

  const id = kind === 'folder' ? 'folder' : kind
  let folder = 0
  /** Two PCs signed in to the same, empty cloud folder. */
  async function pair(o: { keep?: number; cloudCopies?: boolean } = {}, second = o) {
    const at = `Run${++folder}`
    const make = async (name: string, o: { keep?: number; cloudCopies?: boolean }) => {
      const home = await tmp()
      const rc = new Rclone(BIN, path.join(home, 'rclone.conf'), 'key')
      daemons.push(rc)
      const c: CloudConfig = await connect(rc, id, kind === 'folder' ? 'folder' : 'signin', values, at, path.join(home, 't'), ui)
      const cloud: RcloneCloud = openCloud(rc, c, at)
      const engine = await pc(name, home, fakeWindows(home), o)
      await engine.setCloud(cloud, true)
      const file = path.join(home, 'Documents/My Games/Lantern Keep/slot1.sav')
      return { home, engine, file, g: game(path.join(home, 'game')), dir: path.dirname(file), cloud }
    }
    return [await make('Desktop', o), await make('Laptop', second)] as const
  }
  const t0 = Date.now() - 100 * HOUR

  it('carries a save from one PC to the other and back', async () => {
    const [a, b] = await pair()
    await put(a.file, 'level 1', t0)
    await put(path.join(a.dir, 'options.sav'), 'fullscreen', t0)
    expect(await a.engine.backup(a.g, 'after-play')).toMatchObject({ made: true, uploaded: true, conflict: false })
    expect(await b.engine.prepare(b.g)).toMatchObject({ action: 'fetched', from: 'Desktop' })
    expect(await read(b.file)).toBe('level 1')
    expect(await read(path.join(b.dir, 'options.sav'))).toBeNull() // settings stay on their own PC
    expect(Math.abs((await fs.stat(b.file)).mtimeMs - Math.floor(t0 / 1000) * 1000)).toBeLessThan(1000)
    expect(await b.engine.prepare(b.g)).toEqual({ action: 'none' })
    await put(b.file, 'level 2', t0 + HOUR)
    await put(path.join(b.dir, 'slot2.sav'), 'second slot', t0 + HOUR)
    expect(await b.engine.backup(b.g, 'after-play')).toMatchObject({ uploaded: true, conflict: false })
    expect(await a.engine.prepare(a.g)).toMatchObject({ action: 'fetched', from: 'Laptop' })
    expect(await read(a.file)).toBe('level 2')
    expect(await read(path.join(a.dir, 'slot2.sav'))).toBe('second slot')
    expect(await read(path.join(a.dir, 'options.sav'))).toBe('fullscreen')
    expect(a.engine.summary(a.g)).toMatchObject({ state: 'synced' })
  })

  it('does nothing when nothing changed', async () => {
    const [a] = await pair()
    await put(a.file, 'x', t0)
    await a.engine.backup(a.g, 'after-play')
    expect(await a.engine.backup(a.g, 'after-play')).toMatchObject({ made: false, uploaded: false })
    expect(a.engine.summary(a.g).blocks).toHaveLength(1)
  })

  it('asks when both PCs moved on, and loses neither save', async () => {
    const [a, b] = await pair()
    await put(a.file, 'start', t0)
    await a.engine.backup(a.g, 'after-play')
    await b.engine.prepare(b.g)
    await put(a.file, 'desktop progress', t0 + HOUR)
    await a.engine.backup(a.g, 'after-play')
    await put(b.file, 'laptop progress', t0 + 2 * HOUR) // played offline
    const r = await b.engine.prepare(b.g)
    expect(r).toMatchObject({ action: 'conflict', info: { cloud: { device: 'Desktop' } } })
    expect(await read(b.file)).toBe('laptop progress')
    // Playing on regardless keeps both, and doesn't push the laptop's save onto the desktop.
    expect(await b.engine.backup(b.g, 'after-play')).toMatchObject({ uploaded: true, conflict: true })
    expect(b.engine.summary(b.g).state).toBe('conflict')
    expect(await a.engine.prepare(a.g)).toEqual({ action: 'none' })
    expect(await read(a.file)).toBe('desktop progress')
    expect(await a.engine.snapshots(a.g)).toHaveLength(3)
    await b.engine.resolve(b.g, 'local')
    expect(b.engine.summary(b.g).state).toBe('synced')
    expect(await a.engine.prepare(a.g)).toMatchObject({ action: 'fetched', from: 'Laptop' })
    expect(await read(a.file)).toBe('laptop progress')
  })

  it('can take the cloud save and still go back to its own', async () => {
    const [a, b] = await pair()
    await put(a.file, 'cloud one', t0)
    await a.engine.backup(a.g, 'after-play')
    await put(b.file, 'mine', t0 + HOUR)
    expect(await b.engine.prepare(b.g)).toMatchObject({ action: 'conflict' }) // first meeting of two old saves
    await b.engine.resolve(b.g, 'cloud')
    expect(await read(b.file)).toBe('cloud one')
    const mine = (await b.engine.snapshots(b.g)).find((s) => s.reason === 'before-restore')!
    await b.engine.restore(b.g, mine.id)
    expect(await read(b.file)).toBe('mine')
    expect(await a.engine.prepare(a.g)).toMatchObject({ action: 'fetched' })
    expect(await read(a.file)).toBe('mine')
  })

  it('goes back to an older save everywhere, and removes files that came later', async () => {
    const [a, b] = await pair()
    await put(a.file, 'old', t0)
    await a.engine.backup(a.g, 'after-play')
    const first = (await a.engine.snapshots(a.g))[0]!.id
    await put(a.file, 'new', t0 + HOUR)
    await put(path.join(a.dir, 'later.sav'), 'later', t0 + HOUR)
    await a.engine.backup(a.g, 'after-play')
    await b.engine.prepare(b.g)
    expect(await read(b.file)).toBe('new')
    await a.engine.restore(a.g, first)
    expect(await read(a.file)).toBe('old')
    expect(await read(path.join(a.dir, 'later.sav'))).toBeNull()
    expect(await a.engine.prepare(a.g)).toEqual({ action: 'none' }) // must not undo what the person just chose
    expect(await read(a.file)).toBe('old')
    expect(await b.engine.prepare(b.g)).toMatchObject({ action: 'fetched' })
    expect(await read(b.file)).toBe('old')
    expect(await read(path.join(b.dir, 'later.sav'))).toBeNull()
  })

  it('only keeps copies when Steam Cloud already moves the saves', async () => {
    const [a, b] = await pair()
    await put(a.file, 'one', t0)
    await a.engine.backup({ ...a.g, backupOnly: true }, 'after-play')
    await put(b.file, 'one', t0); await b.engine.backup({ ...b.g, backupOnly: true }, 'changed')
    await put(a.file, 'two', t0 + HOUR); await a.engine.backup({ ...a.g, backupOnly: true }, 'after-play')
    await put(b.file, 'three', t0 + 2 * HOUR) // Steam brought "two" here, then the game went on
    expect(await b.engine.backup({ ...b.g, backupOnly: true }, 'after-play')).toMatchObject({ uploaded: true, conflict: false })
    expect(b.engine.summary({ ...b.g, backupOnly: true })).toMatchObject({ state: 'synced', message: undefined })
    expect(await b.engine.snapshots(b.g)).toHaveLength(3)
  })

  it('keeps the chosen number of saves', async () => {
    const [a] = await pair({ keep: 3 })
    for (let i = 0; i < 6; i++) { await put(a.file, `v${i}`, t0 + i * HOUR); await a.engine.backup(a.g, 'after-play') }
    expect(a.engine.summary(a.g).blocks).toHaveLength(3)
    expect((await a.cloud.list('', true)).length).toBe(6) // a zip and a json each
    const fresh = (await a.engine.snapshots(a.g))[0]!
    expect(fresh).toMatchObject({ current: true, cloud: true })
    // A save whose files are older than all copies, such as one from a friend: it isn't thrown away again right after it was copied.
    await put(a.file, 'from long ago', t0 - 50 * HOUR); await a.engine.backup(a.g, 'after-play')
    expect(a.engine.summary(a.g).blocks).toHaveLength(3)
    expect((await a.engine.snapshots(a.g)).filter((x) => x.current)).toHaveLength(1)
  })

  it('keeps copies on this PC and only the newest save in the cloud', async () => {
    const [a, b] = await pair({ keep: 4, cloudCopies: false })
    for (let i = 0; i < 6; i++) { await put(a.file, `v${i}`, t0 + i * HOUR); expect(await a.engine.backup(a.g, 'after-play')).toMatchObject({ made: true, uploaded: true, conflict: false }) }
    expect(a.engine.summary(a.g)).toMatchObject({ state: 'synced' })
    expect(a.engine.summary(a.g).blocks.map((x) => x.cloud)).toEqual([true, false, false, false])
    expect((await a.cloud.list('', true)).length).toBe(2)
    expect(await a.engine.backup(a.g, 'after-play')).toMatchObject({ made: false, uploaded: false }) // the older ones aren't sent again
    expect((await a.cloud.list('', true)).length).toBe(2)
    expect(await a.engine.used()).toMatchObject({ copies: 4 })
    // The other PC still goes on from it, and its save comes back.
    expect(await b.engine.prepare(b.g)).toMatchObject({ action: 'fetched', from: 'Desktop' }); expect(await read(b.file)).toBe('v5')
    await put(b.file, 'v6', t0 + 6 * HOUR); await b.engine.backup(b.g, 'after-play')
    expect(await a.engine.prepare(a.g)).toMatchObject({ action: 'fetched', from: 'Laptop' }); expect(await read(a.file)).toBe('v6')
    // A broken save: back to an older copy, which the other PC gets as well.
    await put(a.file, '', t0 + 7 * HOUR); await a.engine.backup(a.g, 'after-play')
    const old = (await a.engine.snapshots(a.g)).find((x) => !x.current && x.size > 0 && !x.cloud)!
    await a.engine.restore(a.g, old.id); const back = await read(a.file); expect(back).toMatch(/^v\d$/)
    expect(await b.engine.prepare(b.g)).toMatchObject({ action: 'fetched' }); expect(await read(b.file)).toBe(back)
  })

  it('asks about two saves also when the cloud has no older ones', async () => {
    const [a, b] = await pair({ cloudCopies: false })
    await put(a.file, 'start', t0); await a.engine.backup(a.g, 'after-play'); await b.engine.prepare(b.g)
    await put(b.file, 'laptop progress', t0 + HOUR)
    await put(a.file, 'desktop progress', t0 + 2 * HOUR); await a.engine.backup(a.g, 'after-play')
    expect(await b.engine.backup(b.g, 'after-play')).toMatchObject({ uploaded: true, conflict: true })
    await a.engine.backup(a.g, 'after-play'); expect(await a.engine.prepare(a.g)).toEqual({ action: 'none' }); expect(await read(a.file)).toBe('desktop progress')
    await b.engine.resolve(b.g, 'local'); expect(b.engine.summary(b.g).state).toBe('synced')
    expect(await a.engine.prepare(a.g)).toMatchObject({ action: 'fetched', from: 'Laptop' }); expect(await read(a.file)).toBe('laptop progress')
  })

  it('leaves the copies of a PC alone that wants them in the cloud', async () => {
    const [a, b] = await pair({ keep: 5 }, { keep: 5, cloudCopies: false })
    for (let i = 0; i < 4; i++) { await put(a.file, `v${i}`, t0 + i * HOUR); await a.engine.backup(a.g, 'after-play') }
    await b.engine.prepare(b.g)
    for (let i = 4; i < 7; i++) { await put(b.file, `v${i}`, t0 + i * HOUR); await b.engine.backup(b.g, 'after-play') }
    expect((await a.cloud.list('', true)).length).toBe(10) // four of one PC, the newest one of the other
  })

  it('can copy without uploading', async () => {
    const [a] = await pair()
    await put(a.file, 'one', t0); expect(await a.engine.backup(a.g, 'after-play', false, true)).toEqual({ made: true, uploaded: false, conflict: false })
    expect(a.engine.summary(a.g).blocks).toMatchObject([{ cloud: false }]); expect(await a.cloud.list('', true).catch(() => [])).toEqual([])
  })
})

describe('trouble', () => {
  it('uploads later when the cloud was away', async () => {
    const home = await tmp(), store = await tmp()
    const rc = new Rclone(BIN, path.join(home, 'rclone.conf'), 'key')
    daemons.push(rc)
    const drive = path.join(store, 'usb')
    await fs.mkdir(drive)
    const c = await connect(rc, 'folder', 'folder', { path: drive }, 'Reborn Game Launcher', path.join(home, 't'), ui)
    const e = await pc('PC', home, fakeWindows(home))
    await e.setCloud(openCloud(rc, c, 'Reborn Game Launcher'), true)
    const g = game(path.join(home, 'game')), file = path.join(home, 'Documents/My Games/Lantern Keep/a.sav')
    await fs.rename(drive, drive + '-gone')
    await put(file, 'played without the drive')
    await expect(e.backup(g, 'after-play')).rejects.toThrow(/isn’t there right now/)
    expect(e.summary(g).state).toBe('error')
    expect(await e.prepare(g)).toMatchObject({ action: 'offline' })
    expect(await read(file)).toBe('played without the drive')
    await fs.rename(drive + '-gone', drive)
    expect(await e.backup(g, 'after-play')).toMatchObject({ uploaded: true })
    expect(e.summary(g).state).toBe('synced')
  })

  it('refuses a damaged save and changes nothing', async () => {
    const home = await tmp()
    const e = await pc('PC', home, fakeWindows(home))
    const g = game(path.join(home, 'game')), file = path.join(home, 'Documents/My Games/Lantern Keep/a.sav')
    await put(file, 'one'); await e.backup(g, 'manual')
    const id = (await e.snapshots(g))[0]!.id
    await put(file, 'two')
    const zip = path.join(home, '.reborn-game-launcher/saves/lantern-keep', `${id}.zip`)
    const b = await fs.readFile(zip); b[b.length - 40]! ^= 0xff; b[45]! ^= 0xff
    await fs.writeFile(zip, b)
    await expect(e.restore(g, id)).rejects.toThrow(/damaged/)
    expect(await read(file)).toBe('two')
  })

  it('explains a wrong password', async () => {
    const home = await tmp(), store = await tmp(), port = await freePort()
    servers.push(spawn(BIN, ['serve', 'webdav', store, '--addr', `127.0.0.1:${port}`, '--user', 'a', '--pass', 'b'], { stdio: 'ignore' }))
    await up(port)
    const rc = new Rclone(BIN, path.join(home, 'rclone.conf'), 'key')
    daemons.push(rc)
    await expect(connect(rc, 'webdav', 'signin', { url: `http://127.0.0.1:${port}`, user: 'a', password: 'wrong' }, 'S', path.join(home, 't'), ui)).rejects.toThrow(/refused the sign-in/)
    await expect(connect(rc, 'webdav', 'signin', { url: 'http://127.0.0.1:9', user: 'a', password: 'b' }, 'S', path.join(home, 't'), ui)).rejects.toThrow(/Couldn’t reach/)
    const conf = await fs.readFile(path.join(home, 'rclone.conf'), 'utf8')
    expect(conf).toContain('RCLONE_ENCRYPT_V0')
    expect(conf).not.toContain('127.0.0.1')
  }, 60_000)
})

describe('Windows and Linux', () => {
  it('moves a Windows save into a Proton prefix and back', async () => {
    const store = await tmp()
    const mk = async (name: string, home: string, env: ReturnType<typeof fakeEnv>) => {
      const rc = new Rclone(BIN, path.join(home, 'rclone.conf'), 'key')
      daemons.push(rc)
      const c = await connect(rc, 'folder', 'folder', { path: store }, 'S', path.join(home, 't'), ui)
      const e = await pc(name, home, env)
      await e.setCloud(openCloud(rc, c, 'S'), true)
      return e
    }
    const wh = await tmp(), lh = await tmp()
    const win = await mk('Windows PC', wh, fakeWindows(wh)), deck = await mk('Steam Deck', lh, fakeEnv(lh))
    const wf = path.join(wh, 'Documents/My Games/Lantern Keep/slot1.sav')
    await put(wf, 'from windows', Date.now() - HOUR)
    await win.backup(game(path.join(wh, 'g')), 'after-play')
    const pfx = path.join(lh, 'compatdata/777/pfx')
    // Proton made this folder with other capitals; to Windows programs it is the same one.
    await fs.mkdir(path.join(pfx, 'drive_c/users/steamuser/Documents/my games'), { recursive: true })
    const g = game(path.join(lh, 'g'), { prefix: pfx })
    expect(await deck.prepare(g)).toMatchObject({ action: 'fetched', from: 'Windows PC' })
    const lf = path.join(pfx, 'drive_c/users/steamuser/Documents/my games/Lantern Keep/slot1.sav')
    expect(await read(lf)).toBe('from windows')
    await put(lf, 'from the deck')
    await deck.backup(g, 'after-play')
    expect(await win.prepare(game(path.join(wh, 'g')))).toMatchObject({ action: 'fetched', from: 'Steam Deck' })
    expect(await read(wf)).toBe('from the deck')
  })

  it('leaves everything alone when a save belongs to the other system', async () => {
    const wh = await tmp(), lh = await tmp(), store = await tmp()
    const rc = new Rclone(BIN, path.join(wh, 'rclone.conf'), 'key')
    daemons.push(rc)
    const c = await connect(rc, 'folder', 'folder', { path: store }, 'S', path.join(wh, 't'), ui)
    const win = await pc('W', wh, fakeWindows(wh)), lin = await pc('L', lh, fakeEnv(lh))
    await win.setCloud(openCloud(rc, c, 'S'), true); await lin.setCloud(openCloud(rc, c, 'S'), true)
    await put(path.join(wh, 'Documents/My Games/Lantern Keep/s.sav'), 'w')
    await win.backup(game(path.join(wh, 'g')), 'after-play')
    expect(await lin.prepare(game(path.join(lh, 'g')))).toEqual({ action: 'none' })
  })
})
