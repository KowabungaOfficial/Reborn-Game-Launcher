import type { Cloud } from '../src/main/cloud/types'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Env } from '../src/main/env'
import { SaveEngine, type EngineGame } from '../src/main/saves/engine'
import type { ManifestGame } from '../src/main/saves/manifest-index'

export const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'sp-test-'))
export async function put(file: string, text: string, at?: number) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, text)
  if (at) await fs.utimes(file, new Date(at), new Date(at))
}
export const read = (f: string) => fs.readFile(f, 'utf8').catch(() => null)

export function fakeEnv(home: string, o: Partial<Env> = {}): Env {
  return {
    platform: 'linux', home, user: 'me', documents: path.join(home, 'Documents'), appData: path.join(home, 'AppData/Roaming'), localAppData: path.join(home, 'AppData/Local'),
    localLow: path.join(home, 'AppData/LocalLow'), programData: path.join(home, 'ProgramData'), publicDir: path.join(home, 'Public'), programFiles: [path.join(home, 'Program Files (x86)')],
    xdgConfig: path.join(home, '.config'), xdgData: path.join(home, '.local/share'), reg: async () => ({}), powershell: async () => '', local: (p) => path.normalize(p), ...o,
  }
}

/** A Windows PC, as far as the save code can tell. */
export const fakeWindows = (home: string) => fakeEnv(home, { platform: 'win32' })

export const HERO: ManifestGame = {
  title: 'Lantern Keep', steam: '777', registry: [],
  files: [{ p: '<winDocuments>/My Games/Lantern Keep/*.sav', t: 's', w: ['windows/'] }, { p: '<winDocuments>/My Games/Lantern Keep/options.sav', t: 'c', w: ['windows/'] }, { p: '<xdgData>/lantern-keep/*.sav', t: 's', w: ['linux/'] }],
}

let n = 0
export async function pc(name: string, home: string, env: Env, o: { keep?: number; cloudCopies?: boolean; entry?: ManifestGame | null } = {}) {
  const dir = path.join(home, '.reborn-game-launcher')
  const engine = new SaveEngine({ dir, env, device: { id: `dev${++n}`, name }, lookup: () => (o.entry === undefined ? HERO : o.entry), keep: () => o.keep ?? 15, cloudCopies: () => o.cloudCopies ?? true, includeConfig: () => false, changed() {} })
  await engine.init()
  return engine
}

export const game = (installDir: string, o: Partial<EngineGame> = {}): EngineGame => ({ id: 'steam:777', title: 'Lantern Keep', source: 'steam', sourceId: '777', steamAppId: '777', installDir, ...o })

/** A cloud that is only a folder on this disk. */
export function folderCloud(dir: string): Cloud {
  const walk = async (d: string, rel = ''): Promise<{ path: string; size: number }[]> => (await Promise.all((await fs.readdir(d, { withFileTypes: true }).catch(() => [])).map(async (e) => (e.isDirectory() ? walk(path.join(d, e.name), `${rel}${e.name}/`) : [{ path: rel + e.name, size: 1 }])))).flat()
  return {
    list: (at: string) => walk(path.join(dir, at)), upload: async (f: string, to: string) => { await fs.mkdir(path.dirname(path.join(dir, to)), { recursive: true }); await fs.copyFile(f, path.join(dir, to)) },
    download: async (from: string, f: string) => { await fs.mkdir(path.dirname(f), { recursive: true }); await fs.copyFile(path.join(dir, from), f) }, remove: (p: string) => fs.rm(path.join(dir, p), { force: true }),
  } as unknown as Cloud
}
