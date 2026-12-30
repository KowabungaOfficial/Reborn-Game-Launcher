// Runs real Windows programs with a real GE-Proton. Needs:
//   SP_GE=<unpacked GE-Proton folder>  SP_INST=<folder with the test installers>  and a display.
import fs from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Game } from '../src/shared/types'
import { SevenZip } from '../src/main/archives'
import { run } from '../src/main/env'
import { Installs } from '../src/main/installs'
import { Library } from '../src/main/library'
import { bundledParts, forgetVerb, PartInstaller } from '../src/main/parts'
import { follow, start } from '../src/main/play'
import { prefixRoot, Protons } from '../src/main/proton'
import { SaveEngine } from '../src/main/saves/engine'
import { fakeEnv, put, read, tmp } from './helpers'

const GE = process.env.SP_GE!, INST = process.env.SP_INST!
const wait = async (ok: () => boolean, ms = 90_000) => { const t = Date.now(); while (!ok()) { if (Date.now() - t > ms) throw new Error('waited too long'); await new Promise((r) => setTimeout(r, 100)) } }

describe.skipIf(!GE)('Linux with a real Proton', () => {
  let home: string, env: ReturnType<typeof fakeEnv>, protons: Protons, installs: Installs, lib: Library
  const offline = async () => new Response('', { status: 503 })
  beforeAll(async () => {
    home = await tmp()
    env = fakeEnv(home)
    const tools = path.join(home, '.local/share/Steam/compatibilitytools.d')
    await fs.mkdir(tools, { recursive: true })
    await fs.symlink(GE, path.join(tools, 'GE-Proton11-19-x86_64'))
    // A second version: same files, other name.
    await run('cp', ['-al', GE, path.join(path.dirname(GE), 'GE-Proton11-18')]).catch(() => {})
    await fs.symlink(path.join(path.dirname(GE), 'GE-Proton11-18'), path.join(tools, 'GE-Proton11-18'))
    const root = path.join(home, '.local/share/Steam')
    protons = new Protons(path.join(home, 'data'), env, offline, async () => ({ root, libraries: [root] }), () => {})
    await protons.init()
    lib = new Library(path.join(home, 'data'), env)
    installs = new Installs({
      env, dir: path.join(home, 'data'), seven: new SevenZip(path.resolve('vendor/linux/7zip/7zz')), protons, game: (id) => lib.games.get(id), defaultProton: () => 'latest:ge', changed() {},
      async add({ title, dir, exe, prefix, proton }) { const [id] = await lib.addPicks([{ title, dir, exe }]); Object.assign(lib.games.get(id!)!, { winePrefix: prefix, proton, prefix: await prefixRoot(prefix) }); return id! },
    })
  })
  afterAll(async () => { for (const b of protons?.builds ?? []) await run('pkill', ['-f', path.join(b.path, 'files')]).catch(() => {}) })

  it('sees both versions and picks the newest', async () => {
    expect(protons.builds.filter((b) => b.family === 'ge').map((b) => b.name)).toHaveLength(2)
    expect((await protons.pick('latest:ge')).path).toMatch(/GE-Proton11-19/)
  })

  it('runs a list of setups by itself: plain, add-on, ISO, locked archive, archive in archive, no setup', async () => {
    const f = (n: string) => path.join(INST, n)
    await installs.add([f('setup_copper_lake_1.2_(64bit)_(4411).exe'), f('setup_copper_lake_songs_1.0_(4412).exe'), f('Amber Isles.iso'), f('Locked Vault.7z'), f('Wrapped.zip'), f('Pocket Run.zip')])
    const [lake, songs, isles, vault, wrapped, pocket] = installs.items as any[]
    expect(songs.into).toBe(lake.id)
    expect(isles).toMatchObject({ title: 'Amber Isles', status: 'ready', setup: 'setup.exe' })
    expect(vault.status).toBe('password')
    await installs.change(vault.id, { password: 'nope' }); expect(vault).toMatchObject({ status: 'password', message: 'That password didn’t work.' })
    await installs.change(vault.id, { password: 'secret' }); expect(vault).toMatchObject({ status: 'ready', setup: 'disc/setup.exe' })
    expect(pocket).toMatchObject({ portable: true, status: 'ready' })
    void installs.start()
    await wait(() => !installs.busy && installs.items.every((i) => ['pick', 'done', 'failed'].includes(i.status)), 180_000)
    expect(installs.items.map((i) => [i.title, i.status, i.message])).toEqual([
      ['Copper Lake', 'pick', undefined], ['Copper Lake Songs', 'done', undefined], ['Amber Isles', 'pick', undefined], ['Amber Isles', 'pick', undefined], ['Amber Isles', 'pick', undefined], ['Pocket Run', 'pick', undefined],
    ].map((x, n) => (n === 3 ? [expect.any(String), 'pick', undefined] : n === 4 ? [expect.any(String), 'pick', undefined] : x)))
    expect(lake.dir).toMatch(/drive_c\/GOG Games\/Copper Lake$/)
    expect(await fs.readdir(path.join(lake.dir, 'dlc'))).toContain('CopperLake.exe') // the add-on went into the same place
    expect(isles.dir).toBe(path.join(home, 'Games', 'Amber Isles')) // D: is the Games folder
    expect(pocket.dir).toBe(path.join(home, 'Games', 'Pocket Run'))
    expect(lake.exes[0]).toMatchObject({ label: 'CopperLake.exe', likely: true })
    expect((await fs.readdir(INST)).filter((n) => n.startsWith('.rgl-'))).toEqual([]) // nothing left behind
    await installs.pick(lake.id, lake.exes[0].path)
    expect(lake.status).toBe('done')
    expect([...lib.games.values()].map((g) => g.title)).toEqual(['Copper Lake'])
  }, 200_000)

  it('installs prerequisites, and again for another Proton version', async () => {
    const g = [...lib.games.values()][0]! as Game
    const parts = await bundledParts(g.installDir)
    expect(parts.map((p) => p.name)).toEqual(['Visual C++ 2022 (64-bit)'])
    const p = new PartInstaller(path.join(home, 'data'), protons, offline)
    const runs = async () => ((await read(path.join(g.prefix!, 'drive_c/windows/redist-runs.txt'))) ?? '').match(/run/g)?.length ?? 0
    for (const [n, b] of protons.builds.filter((x) => x.family === 'ge').entries()) { await p.install(parts[0]!, b, g.winePrefix!); expect(await runs()).toBe(n + 1) }
  }, 120_000)

  it('starts the game with Proton, follows it to the end and keeps its save', async () => {
    const g = [...lib.games.values()][0]! as Game
    const build = await protons.pick('latest:ge')
    const cmd = await protons.command(build, g.winePrefix!, {})
    expect(cmd.via).toBe('proton') // umu can't be downloaded here
    const child = await start(g, g.launch!, env, { url: async () => {}, file: async () => '' }, cmd)
    let seen = false
    const r = await follow(g, child, env, new Set(), () => { seen = true }, { startWait: 20_000, every: 500 }).done
    expect(seen && r.seen).toBe(true)
    const engine = new SaveEngine({ dir: path.join(home, 'data'), env, device: { id: 'x', name: 'Deck' }, lookup: () => ({ title: 'Copper Lake', registry: [], files: [{ p: '<winDocuments>/Copper Lake/*.sav', t: 's', w: ['windows/'] }] }), keep: () => 15, includeConfig: () => false, changed() {} })
    await engine.init()
    expect(await engine.backup({ ...g, title: 'Copper Lake' }, 'after-play')).toMatchObject({ made: true })
    const [s] = await engine.snapshots(g)
    expect(s).toMatchObject({ fileCount: 1, current: true })
  }, 60_000)

  it('makes Winetricks forget what it installed before', async () => {
    const d = await tmp()
    await put(path.join(d, 'pfx/winetricks.log'), 'vcrun2022\nd3dx9\n')
    await forgetVerb(d, 'vcrun2022')
    expect(await read(path.join(d, 'pfx/winetricks.log'))).toBe('d3dx9\n')
  })
})
