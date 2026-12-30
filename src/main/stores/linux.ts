import path from 'node:path'
import { load as loadYaml } from 'js-yaml'
import type { FoundGame } from '../../shared/types'
import type { Env } from '../env'
import { exists, isDir, readJson, readText } from '../fsx'
import { querySqlite } from '../sqlite'
import type { Store } from './index'

async function heroicDir(env: Env): Promise<string | null> {
  const guesses = env.platform === 'win32'
    ? [path.join(env.appData, 'heroic')]
    : [path.join(env.xdgConfig, 'heroic'), path.join(env.home, '.var', 'app', 'com.heroicgameslauncher.hgl', 'config', 'heroic')]
  for (const g of guesses) if (await isDir(g)) return g
  return null
}

/** Heroic plays Epic, GOG and Amazon games, mostly on Linux. */
export const heroic: Store = {
  id: 'heroic', name: 'Heroic (Epic, GOG, Amazon)', platforms: ['win32', 'linux'],
  detect: async (env) => !!(await heroicDir(env)),
  async scan(env) {
    const root = await heroicDir(env)
    if (!root) return []
    const games: FoundGame[] = []
    const art = new Map<string, any>()
    for (const [file, key] of [['legendary_library.json', 'library'], ['gog_library.json', 'games'], ['nile_library.json', 'library']] as const) {
      const j = await readJson(path.join(root, 'store_cache', file))
      for (const g of j?.[key] ?? []) if (g?.app_name) art.set(String(g.app_name), g)
    }
    const add = async (runner: string, id: string, dir: string | undefined, title?: string, coverUrl?: string) => {
      if (!id || !dir || !(await isDir(dir))) return
      const meta = art.get(String(id))
      const conf = (await readJson(path.join(root, 'GamesConfig', `${id}.json`)))?.[id]
      let prefix: string | undefined = env.platform === 'linux' ? conf?.winePrefix : undefined
      if (prefix && (await isDir(path.join(prefix, 'pfx')))) prefix = path.join(prefix, 'pfx')
      const cover = coverUrl || meta?.art_square || meta?.art_cover
      games.push({
        source: 'heroic', sourceId: `${runner}/${id}`, title: title || meta?.title || path.basename(dir), installDir: dir,
        prefix: prefix && (await isDir(path.join(prefix, 'drive_c'))) ? prefix : undefined,
        coverUrl: /^https:/.test(cover ?? '') ? cover : undefined,
        launch: { kind: 'url', url: `heroic://launch?appName=${encodeURIComponent(id)}&runner=${runner}` },
      })
    }
    const legendary = (await readJson(path.join(root, 'legendaryConfig', 'legendary', 'installed.json'))) ?? (await readJson(path.join(env.xdgConfig, 'legendary', 'installed.json'))) ?? {}
    for (const g of Object.values<any>(legendary)) if (!g.is_dlc) await add('legendary', g.app_name, g.install_path, g.title)
    for (const g of (await readJson(path.join(root, 'gog_store', 'installed.json')))?.installed ?? []) if (!g.is_dlc) await add('gog', String(g.appName), g.install_path)
    for (const g of (await readJson(path.join(root, 'nile_config', 'nile', 'installed.json'))) ?? []) await add('nile', g.id, g.path)
    for (const g of (await readJson(path.join(root, 'sideload_apps', 'library.json')))?.games ?? []) {
      if (g.is_installed && g.install?.executable) await add('sideload', g.app_name, g.folder_name || path.dirname(g.install.executable), g.title, g.art_square)
    }
    return games
  },
}

export const lutris: Store = {
  id: 'lutris', name: 'Lutris', platforms: ['linux'],
  detect: (env) => exists(path.join(env.xdgData, 'lutris', 'pga.db')),
  async scan(env) {
    const data = path.join(env.xdgData, 'lutris')
    const rows = await querySqlite<any>(path.join(data, 'pga.db'), 'SELECT id, slug, name, runner, directory, configpath, playtime, lastplayed FROM games WHERE installed = 1')
    const games: FoundGame[] = []
    for (const r of rows) {
      if (r.runner === 'steam') continue // Steam reports these itself
      let conf: any = null
      for (const d of [path.join(env.xdgConfig, 'lutris', 'games'), path.join(data, 'games')]) {
        const t = r.configpath ? await readText(path.join(d, `${r.configpath}.yml`)) : null
        if (t) { try { conf = loadYaml(t) } catch { /* unreadable config: go without the prefix */ } break }
      }
      const prefix: string | undefined = conf?.game?.prefix
      const exe: string | undefined = conf?.game?.exe
      const dir = r.directory || (exe && path.isAbsolute(exe) ? path.dirname(exe) : prefix)
      if (!dir || !(await isDir(dir))) continue
      const cover = path.join(data, 'coverart', `${r.slug}.jpg`)
      games.push({
        source: 'lutris', sourceId: String(r.id), title: r.name, installDir: dir,
        prefix: prefix && (await isDir(path.join(prefix, 'drive_c'))) ? prefix : undefined,
        coverFile: (await exists(cover)) ? cover : undefined,
        playedMinutes: r.playtime ? Math.round(r.playtime * 60) : undefined,
        lastPlayed: r.lastplayed ? r.lastplayed * 1000 : undefined,
        launch: { kind: 'url', url: `lutris:rungameid/${r.id}` },
      })
    }
    return games
  },
}
