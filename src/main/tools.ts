import fs from 'node:fs/promises'
import path from 'node:path'
import type { LaunchTool } from '../shared/launch'
import type { Env } from './env'
import { isFile, list, readJson } from './fsx'

/** Programs and layers that can run along with a game on Linux, and how each is switched on. */
export async function launchTools(env: Env, dirs = [...(process.env.PATH ?? '').split(':'), '/usr/bin', '/usr/local/bin']): Promise<LaunchTool[]> {
  if (env.platform !== 'linux') return []
  const own = path.join(env.home, '.local', 'bin'), out: LaunchTool[] = []
  const program = async (name: string) => { for (const d of new Set(dirs)) if (d && (await isFile(path.join(d, name)))) return name; return (await isFile(path.join(own, name))) ? `~/.local/bin/${name}` : undefined }
  const add = (id: string, name: string, about: string, token: string | undefined) => { if (token) out.push({ id, name, about, token }) }
  add('gamemode', 'GameMode', 'Asks the system for full speed while the game runs.', await program('gamemoderun'))
  add('mangohud', 'MangoHud', 'Shows frames per second, temperatures and more over the game.', await program('mangohud'))
  // The Decky plugin makes a file of its own; its older versions gave it another name.
  add('lsfg', 'Lossless Scaling frame generation', 'More frames on screen, set up by the Decky plugin LSFG-VK.', (await isFile(path.join(env.home, '.lsfg'))) ? '~/.lsfg' : (await isFile(path.join(env.home, 'lsfg'))) ? '~/lsfg' : undefined)
  add('framegen', 'OptiScaler', 'FSR and XeSS frame generation, set up by the Decky plugin Framegen. Leave it off for online games: their protection may see it as cheating.', (await isFile(path.join(env.home, 'fgmod', 'fgmod'))) ? '~/fgmod/fgmod' : undefined)
  add('vkpost', 'vkPost', 'Sharper pictures, better edges, colors and more.', await program('vkpost'))
  add('vkbasalt', 'vkBasalt', 'Sharpening and smoother edges.', (await layer(env, /^vkbasalt/i)) ? 'ENABLE_VKBASALT=1' : undefined)
  return out
}
async function layer(env: Env, name: RegExp): Promise<boolean> {
  for (const d of ['/usr/share', '/usr/local/share', '/etc', path.join(env.home, '.local', 'share')]) if ((await list(path.join(d, 'vulkan', 'implicit_layer.d'))).some((f) => name.test(f.name))) return true
  return false
}

export const PLUGIN = 'Reborn Game Launcher', PLUGIN_ZIP = 'Reborn-Game-Launcher-Decky.zip'
export interface DeckyState { here: boolean; version?: string; plugin?: string }
/** Decky Loader keeps its plugins in ~/homebrew, where everybody may read them. */
export async function decky(env: Env): Promise<DeckyState> {
  const home = path.join(env.home, 'homebrew'), here = await isFile(path.join(home, 'services', 'PluginLoader'))
  const version = (await fs.readFile(path.join(home, 'services', '.loader.version'), 'utf8').catch(() => '')).trim().replace(/^v/, '') || undefined
  let plugin: string | undefined
  for (const d of await list(path.join(home, 'plugins'))) {
    const at = path.join(home, 'plugins', d.name)
    if ((await readJson<{ name?: string }>(path.join(at, 'plugin.json')))?.name === PLUGIN) plugin = (await readJson<{ version?: string }>(path.join(at, 'package.json')))?.version ?? '0'
  }
  return { here, version, plugin }
}
