import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createPackage } from '@electron/asar'
import { expect, it } from 'vitest'
import { run } from '../src/main/env'
import { Releases } from '../src/main/releases'
import { asarVersion, copyTree, swapIn, workDir } from '../src/main/swap'
import { Updater } from '../src/main/updater'
import { put, read, tmp } from './helpers'

async function version(dir: string, v: string, extra: Record<string, string> = {}) {
  const src = await tmp()
  await put(path.join(src, 'package.json'), JSON.stringify({ name: 'reborn-game-launcher', version: v })); await put(path.join(src, 'dist/a.js'), 'a'.repeat(999))
  await fs.mkdir(path.join(dir, 'resources'), { recursive: true })
  await createPackage(src, path.join(dir, 'resources/app.asar'))
  await put(path.join(dir, 'reborn-game-launcher'), `#!/bin/sh\n# ${v}\n`); await fs.chmod(path.join(dir, 'reborn-game-launcher'), 0o755)
  for (const [f, t] of Object.entries(extra)) await put(path.join(dir, f), t)
}
const now = async (d: string) => [await asarVersion(path.join(d, 'resources/app.asar')), (await read(path.join(d, 'reborn-game-launcher')))?.split('\n')[1]]

/** A launcher in version 1.0.0, and a GitHub that has 1.0.1. */
async function scene(o: { inside?: string; broken?: boolean; slow?: boolean } = {}) {
  const root = await tmp(), app = path.join(root, 'Reborn Game Launcher')
  await version(app, '1.0.0', { 'only-old.dll': 'o', 'mine.txt': 'the person’s own file' })
  const pack = path.join(root, 'pack', 'reborn-game-launcher-1.0.1')
  await version(pack, o.inside ?? '1.0.1', { 'only-new.dll': 'n' })
  await run('tar', ['-czf', path.join(root, 'n.tgz'), '-C', path.dirname(pack), 'reborn-game-launcher-1.0.1'])
  const zip = await fs.readFile(path.join(root, 'n.tgz')), name = 'Reborn-Game-Launcher-1.0.1-linux.tar.gz'
  const fetcher = async (u: string, i?: any) => u.includes('/releases?')
    ? Response.json([{ tag_name: 'v1.0.1', body: '- New: x', html_url: 'p', assets: [{ name, size: zip.length, digest: 'sha256:' + createHash('sha256').update(zip).digest('hex'), browser_download_url: 'https://x/d' }] }])
    : new Response(new ReadableStream({ async start(c) { c.enqueue(zip.subarray(0, 100)); if (o.slow) await new Promise((ok) => { i.signal.addEventListener('abort', ok) }); if (i?.signal?.aborted) return c.error(new Error('aborted')); c.enqueue(o.broken ? Buffer.alloc(zip.length - 100) : zip.subarray(100)); c.close() } }), { headers: { 'content-length': String(zip.length) } })
  const seen: string[] = []
  let quit = 0
  const make = (): Updater => new Updater({ current: '1.0.0', kind: 'folder', dir: path.join(root, 'data'), appDir: app, exe: path.join(app, 'reborn-game-launcher'), releases: new Releases(fetcher), seven: null as any, changed: () => { if (seen.at(-1) !== u.view.status) seen.push(u.view.status) }, quit: async () => { quit++ }, open() {}, look: () => ({ dark: true }) })
  const u = make()
  await u.check(true)
  return { app, u, seen, quits: () => quit, reopened: make }
}

it('replaces itself from inside, keeps other files, and closes to reopen', async () => {
  const { app, u, seen, quits, reopened } = await scene()
  expect(u.view).toMatchObject({ status: 'available', version: '1.0.1', manual: false, asking: true })
  await u.install()
  expect(seen).toEqual(['checking', 'available', 'downloading', 'unpacking', 'restarting'])
  expect(await now(app)).toEqual(['1.0.1', '# 1.0.1'])
  expect(await read(path.join(app, 'mine.txt'))).toBe('the person’s own file'); expect(await read(path.join(app, 'only-new.dll'))).toBe('n')
  expect(quits()).toBe(1)
  await reopened().tidy(); expect(await fs.readdir(app)).not.toContain('.update')
})

it.each([['a damaged download', { broken: true }, /damaged/], ['another version than promised', { inside: '9.9.9' }, /not the version/]])('changes nothing with %s', async (_, o, says) => {
  const { app, u, quits } = await scene(o)
  await u.install()
  expect(u.view).toMatchObject({ status: 'available', asking: true }); expect(u.view.error).toMatch(says)
  expect(await now(app)).toEqual(['1.0.0', '# 1.0.0']); expect(quits()).toBe(0); expect(await fs.readdir(app)).not.toContain('.update')
})

it('can be cancelled', async () => {
  const { app, u, quits } = await scene({ slow: true })
  const job = u.install()
  await new Promise((r) => setTimeout(r, 200)); expect(u.busy).toBe(true)
  u.cancel(); await job
  expect(u.view.status).toBe('available'); expect(u.view.error).toBeUndefined(); expect(quits()).toBe(0); expect(await now(app)).toEqual(['1.0.0', '# 1.0.0'])
})

it('puts the old version back when a file can’t be moved', async () => {
  const root = await tmp(), app = path.join(root, 'app')
  await version(app, '1.0.0', { 'z.dll': 'old z' })
  await version(path.join(workDir(app), 'app'), '1.0.1', { 'z.dll': 'new z' })
  // Same as a file that Windows won't let go of: the last move fails.
  const fresh = path.join(workDir(app), 'app'), real = fs.rename
  ;(fs as any).rename = async (a: string, b: string) => { if (a === path.join(fresh, 'z.dll')) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return real(a, b) }
  try { await expect(swapIn(app, 300)).rejects.toThrow('busy') } finally { (fs as any).rename = real }
  expect(await now(app)).toEqual(['1.0.0', '# 1.0.0']); expect(await read(path.join(app, 'z.dll'))).toBe('old z')
  await swapIn(app, 300); expect(await now(app)).toEqual(['1.0.1', '# 1.0.1'])
})

it('copies whole folders and reports how far it is', async () => {
  const a = await tmp(), b = path.join(await tmp(), 'b'); await version(a, '1.0.0', { 'x/y/z': 'deep' })
  const share: number[] = []; await copyTree(a, b, (n) => share.push(n))
  expect(await now(b)).toEqual(['1.0.0', '# 1.0.0']); expect(await read(path.join(b, 'x/y/z'))).toBe('deep'); expect(share.at(-1)).toBe(1)
})

it('keeps the newest answer when an earlier check is still waiting', async () => {
  let fail!: (e: Error) => void
  let n = 0
  const good = Response.json([{ tag_name: 'v1.0.1', body: '', html_url: 'p', assets: [{ name: 'Reborn-Game-Launcher-1.0.1-linux.tar.gz', size: 1, browser_download_url: 'https://x/d' }] }])
  const fetcher = () => ++n === 1 ? new Promise<Response>((_, no) => { fail = no }) : n === 2 ? Promise.resolve(good) : Promise.reject(new Error('offline'))
  const root = await tmp()
  const u: Updater = new Updater({ current: '1.0.0', kind: 'folder', dir: root, appDir: root, exe: 'x', releases: new Releases(fetcher as any), seven: null as any, changed() {}, quit: async () => {}, open() {}, look: () => ({ dark: true }) })
  const early = u.check(true); await u.check(true)
  expect(u.view.status).toBe('available')
  fail(new Error('offline')); await early
  expect(u.view).toMatchObject({ status: 'available', version: '1.0.1' })
})

it('is not disturbed by the clean-up that runs after a start', async () => {
  for (const wait of [0, 3, 30, 200]) {
    const { app, u, quits } = await scene()
    await put(path.join(workDir(app), 'old/left-over'), 'x')
    const clean = u.tidy(), job = u.install()
    await new Promise((r) => setTimeout(r, wait)); await u.tidy(); await clean; await job
    expect(u.view.error).toBeUndefined(); expect(quits()).toBe(1); expect((await now(app))[0]).toBe('1.0.1')
  }
})
