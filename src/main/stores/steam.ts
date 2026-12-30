import path from 'node:path'
import type { FoundGame } from '../../shared/types'
import type { Env } from '../env'
import { exists, isDir, list, readText, subdirs } from '../fsx'
import { dig, parseVdf, str, type Vdf } from '../vdf'
import type { Store } from './index'

const NOT_GAMES = /^(proton\b|steam linux runtime|steamworks common|steamvr$|steam controller configs)/i

export async function steamRoot(env: Env): Promise<string | null> {
  const guesses: string[] = []
  if (env.platform === 'win32') {
    const tree = await env.reg('HKCU\\Software\\Valve\\Steam')
    const p = tree['HKEY_CURRENT_USER\\SOFTWARE\\VALVE\\STEAM']?.values.steampath
    if (p) guesses.push(path.normalize(p))
    for (const pf of env.programFiles) guesses.push(path.join(pf, 'Steam'))
  } else {
    guesses.push(
      path.join(env.home, '.steam', 'steam'),
      path.join(env.xdgData, 'Steam'),
      path.join(env.home, '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam'),
      path.join(env.home, 'snap', 'steam', 'common', '.local', 'share', 'Steam'),
    )
  }
  for (const g of guesses) if (await isDir(path.join(g, 'steamapps'))) return g
  return null
}

export async function steamLibraries(root: string): Promise<string[]> {
  const libs = new Set([root])
  const text = await readText(path.join(root, 'steamapps', 'libraryfolders.vdf'))
  const lf = text ? dig(parseVdf(text), 'libraryfolders') : undefined
  for (const [k, v] of Object.entries(lf ?? {})) {
    if (!/^\d+$/.test(k)) continue
    const p = typeof v === 'string' ? v : str(v, 'path')
    if (p) libs.add(path.normalize(p))
  }
  return [...libs]
}

/** Play time that Steam recorded, for the account used most recently on each game. */
async function playtimes(root: string) {
  const out = new Map<string, { minutes: number; last: number }>()
  for (const user of await subdirs(path.join(root, 'userdata'))) {
    const t = await readText(path.join(user, 'config', 'localconfig.vdf'))
    if (!t) continue
    const apps = dig(parseVdf(t), 'userlocalconfigstore', 'software', 'valve', 'steam', 'apps')
    for (const [id, v] of Object.entries(apps ?? {})) {
      if (typeof v === 'string') continue
      const minutes = Number(str(v, 'playtime') ?? 0) || 0
      const last = (Number(str(v, 'lastplayed') ?? 0) || 0) * 1000
      const cur = out.get(id)
      if (!cur || last > cur.last) out.set(id, { minutes, last })
    }
  }
  return out
}

/** Cover art that Steam already downloaded. The layout changed over the years. */
export async function steamArt(root: string, appid: string): Promise<{ cover?: string; hero?: string }> {
  const cache = path.join(root, 'appcache', 'librarycache')
  const out: { cover?: string; hero?: string } = {}
  const names = { cover: ['library_600x900.jpg', 'library_capsule.jpg'], hero: ['library_hero.jpg'] } as const
  const dirs = [path.join(cache, appid), ...(await subdirs(path.join(cache, appid)))]
  for (const kind of ['cover', 'hero'] as const) {
    const options = [...dirs.flatMap((d) => names[kind].map((n) => path.join(d, n))), ...names[kind].map((n) => path.join(cache, `${appid}_${n}`))]
    for (const o of options) if (await exists(o)) { out[kind] = o; break }
  }
  return out
}

export const steam: Store = {
  id: 'steam', name: 'Steam', platforms: ['win32', 'linux'],
  detect: async (env) => !!(await steamRoot(env)),
  async scan(env) {
    const root = await steamRoot(env)
    if (!root) return []
    const played = await playtimes(root)
    const games: FoundGame[] = []
    const seen = new Set<string>()
    for (const lib of await steamLibraries(root)) {
      const apps = path.join(lib, 'steamapps')
      for (const f of await list(apps)) {
        if (!/^appmanifest_\d+\.acf$/i.test(f.name)) continue
        const text = await readText(path.join(apps, f.name))
        const a: Vdf | undefined = text ? dig(parseVdf(text), 'appstate') : undefined
        const id = str(a, 'appid'), title = str(a, 'name'), dirName = str(a, 'installdir')
        if (!id || !title || !dirName || NOT_GAMES.test(title) || seen.has(id)) continue
        const installDir = path.join(apps, 'common', dirName)
        if (!(await isDir(installDir))) continue
        seen.add(id)
        const pfx = path.join(apps, 'compatdata', id, 'pfx')
        const art = await steamArt(root, id)
        const p = played.get(id)
        games.push({
          source: 'steam', sourceId: id, steamAppId: id, title, installDir, storeRoot: root,
          launch: { kind: 'url', url: `steam://rungameid/${id}` },
          prefix: env.platform === 'linux' && (await isDir(pfx)) ? pfx : undefined,
          coverFile: art.cover, heroFile: art.hero,
          playedMinutes: p?.minutes, lastPlayed: p?.last || undefined,
        })
      }
    }
    return games
  },
}
