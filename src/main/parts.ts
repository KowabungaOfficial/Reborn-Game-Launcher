import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ProtonBuild } from '../shared/types'
import { cleanEnv, run } from './env'
import { isFile, list, readText, writeAtomic } from './fsx'
import { prefixRoot, type Protons } from './proton'
import type { Fetch } from './saves/manifest'

export interface Part { id: string; name: string; from: 'game' | 'download'; file?: string; args?: string[]; verb?: string }

/** Offered for every game. The names on the right are Winetricks' own. */
const DOWNLOADS: [string, string][] = [
  ['Visual C++ 2015–2022', 'vcrun2022'], ['Visual C++ 2013', 'vcrun2013'], ['Visual C++ 2012', 'vcrun2012'], ['Visual C++ 2010', 'vcrun2010'], ['Visual C++ 2008', 'vcrun2008'], ['Visual C++ 2005', 'vcrun2005'],
  ['DirectX 9 (d3dx9)', 'd3dx9'], ['DirectX shader compiler', 'd3dcompiler_47'], ['DirectX sound (XACT)', 'xact'],
  ['.NET Framework 4.8', 'dotnet48'], ['.NET Desktop Runtime 6', 'dotnetdesktop6'], ['.NET Desktop Runtime 8', 'dotnetdesktop8'],
  ['XNA Framework 4', 'xna40'], ['OpenAL', 'openal'], ['PhysX', 'physx'],
]
/** Only listed when a game asks for them. */
const RARE: Record<string, string> = {
  vcrun2003: 'Visual C++ 2003', mfc42: 'Visual C++ 6 (MFC 4.2)', vb6run: 'Visual Basic 6', d3dx10: 'DirectX 10 (d3dx10)', d3dx11_43: 'DirectX 11 (d3dx11)', d3dcompiler_43: 'DirectX shader compiler, older version',
  directplay: 'DirectPlay', gfw: 'Games for Windows Live', dotnetdesktop7: '.NET Desktop Runtime 7', dotnetdesktop9: '.NET Desktop Runtime 9', dotnetdesktop10: '.NET Desktop Runtime 10',
}

/** Known prerequisite installers and how to run them without questions. */
const KNOWN: { re: RegExp; name: (file: string) => string; args: string[] }[] = [
  { re: /^vc_?redist[^/]*\.exe$/i, name: (f) => `Visual C++ ${year(f)}${bits(f)}`.replace(/ {2,}/g, ' '), args: ['/install', '/quiet', '/norestart'] },
  { re: /^dxsetup\.exe$/i, name: () => 'DirectX', args: ['/silent'] },
  { re: /^(ndp|dotnetfx)[^/]*\.exe$/i, name: (f) => `.NET Framework ${/(\d)\.?(\d)/.exec(path.basename(f).replace(/^ndp|^dotnetfx/i, ''))?.slice(1).join('.') ?? ''}`.trim(), args: ['/q', '/norestart'] },
  { re: /^windowsdesktop-runtime[^/]*\.exe$/i, name: (f) => `.NET Desktop Runtime ${/(\d+)\.\d+/.exec(path.basename(f))?.[1] ?? ''}`.trim(), args: ['/install', '/quiet', '/norestart'] },
  { re: /^ue\d?prereqsetup[^/]*\.exe$/i, name: () => 'Unreal Engine prerequisites', args: ['/quiet', '/norestart'] },
  { re: /^oalinst\.exe$/i, name: () => 'OpenAL', args: ['/SILENT'] },
  { re: /^physx[^/]*\.(msi|exe)$/i, name: () => 'PhysX', args: ['/quiet', '/norestart'] },
  { re: /^xnafx[^/]*\.msi$/i, name: () => 'XNA Framework', args: ['/quiet', '/norestart'] },
]

const year = (f: string) => /(20(?:05|08|10|12|13|15|17|19|22))/.exec(f.split(/[\\/]/).slice(-4).join('/'))?.[1] ?? ''
const bits = (f: string) => (/x64|amd64/i.test(path.basename(f)) ? ' (64-bit)' : /x86/i.test(path.basename(f)) ? ' (32-bit)' : '')

/** Prerequisites that the game's developers put in the game's folder. */
export async function bundledParts(dir: string): Promise<Part[]> {
  const out = new Map<string, Part>()
  let budget = 20_000
  const go = async (d: string, depth: number, inside: boolean): Promise<void> => {
    for (const e of await list(d)) {
      if (budget-- <= 0) return
      const p = path.join(d, e.name)
      if (e.isDirectory()) {
        const hit = inside || /redist|prereq|__installer|directx|dotnet|vcredist|support|dependenc|3rdparty|thirdparty|^extras$|^engine$/i.test(e.name)
        if (depth < (hit ? 6 : 2)) await go(p, depth + 1, hit)
        continue
      }
      const k = e.isFile() && KNOWN.find((x) => x.re.test(e.name))
      if (!k) continue
      let args = k.args
      if (/^vc_?redist/i.test(e.name) && ['2005', '2008', '2010'].includes(year(p))) args = year(p) === '2010' ? ['/q', '/norestart'] : ['/q']
      const name = k.name(p)
      const id = `file:${name}`
      if (!out.has(id)) out.set(id, { id, name, from: 'game', file: p, args })
    }
  }
  await go(dir, 0, false)
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name))
}

export const downloadParts = (asked: string[] = []): Part[] => [...DOWNLOADS, ...asked.filter((v) => RARE[v]).map((v): [string, string] => [RARE[v]!, v])].map(([name, verb]) => ({ id: `trick:${verb}`, name, from: 'download', verb }))

function runTool(cmd: string, args: string[], env: Record<string, string>, cwd: string, timeout: number): Promise<number> {
  return new Promise((ok, no) => {
    const p = spawn(cmd, args, { cwd, env: cleanEnv(env), stdio: 'ignore', timeout })
    p.once('error', no)
    p.once('exit', (c) => ok(c ?? 1))
  })
}

/** Runs a Windows program in a prefix and waits until it has finished. */
export async function runInPrefix(protons: Protons, build: ProtonBuild, prefix: string, exe: string, args: string[], cwd: string, o: { steamId?: string; along?: boolean } = {}, timeout = 0): Promise<number> {
  const c = await protons.command(build, prefix, o)
  const isMsi = /\.msi$/i.test(exe), isBat = /\.(bat|cmd)$/i.test(exe)
  const target = isMsi ? ['msiexec', '/i', toWine(exe), ...args] : isBat ? ['cmd', '/c', toWine(exe), ...args] : [exe, ...args]
  const code = await runTool(c.cmd[0]!, [...c.cmd.slice(1), ...target], c.env, cwd, timeout)
  if (!o.along) await settle(build, prefix)
  else await new Promise((r) => setTimeout(r, 2500)) // others go on running in there; Wine writes its registry every now and then
  return code
}

/** Wine writes its registry when its last program ends, a little after the setup itself. Some leave helpers running, so don't wait forever. */
async function settle(build: ProtonBuild, prefix: string) {
  const root = await prefixRoot(prefix)
  if (!root) return
  const near = build.id === 'wine' ? [path.join(path.dirname(build.path), 'wineserver')] : ['files', 'dist'].map((d) => path.join(build.path, d, 'bin', 'wineserver'))
  for (const s of near) if (await isFile(s)) { await runTool(s, ['-w'], { WINEPREFIX: root }, root, 15_000).catch(() => {}); return }
}

export const toWine = (p: string) => (p.startsWith('/') ? 'Z:' + p.replace(/\//g, '\\') : p)
export const fromWine = (p: string) => (/^z:\\/i.test(p) ? p.slice(2).replace(/\\/g, '/') : p)

/** Creates the prefix with this Proton when it isn't there yet. */
export async function preparePrefix(protons: Protons, build: ProtonBuild, prefix: string) {
  const root = await prefixRoot(prefix)
  if (root && (await isFile(path.join(root, 'system.reg')))) return
  await makeSkeleton(prefix)
  await runInPrefix(protons, build, prefix, 'wineboot', ['-i'], prefix, {}, 10 * 60_000)
}

/** Just enough folders for a Windows save to be put back before the game's first start. */
export async function makeSkeleton(prefix: string) {
  const u = path.join(prefix, 'pfx', 'drive_c', 'users', 'steamuser')
  for (const d of [['Documents'], ['AppData', 'Roaming'], ['AppData', 'Local'], ['AppData', 'LocalLow'], ['Saved Games']]) await fs.mkdir(path.join(u, ...d), { recursive: true })
}

/** Winetricks and umu skip what their notes say is installed. After a Proton switch it has to go in again. */
export async function forgetVerb(prefix: string, verb: string) {
  for (const f of [path.join(prefix, 'winetricks.log'), path.join(prefix, 'pfx', 'winetricks.log')]) {
    const t = await readText(f)
    if (t?.split('\n').includes(verb)) await writeAtomic(f, t.split('\n').filter((l) => l !== verb).join('\n'))
  }
}

export class PartInstaller {
  constructor(private dir: string, private protons: Protons, private fetch: Fetch) {}

  private async winetricks(): Promise<string> {
    const sys = await run('which', ['winetricks']).then((x) => x.trim(), () => '')
    if (sys) return sys
    const own = path.join(this.dir, 'winetricks')
    if (!(await isFile(own))) {
      const r = await this.fetch('https://raw.githubusercontent.com/Winetricks/winetricks/master/src/winetricks')
      if (!r.ok) throw new Error('Winetricks could not be downloaded.')
      await writeAtomic(own, Buffer.from(await r.arrayBuffer()))
      await fs.chmod(own, 0o755)
    }
    return own
  }

  async install(part: Part, build: ProtonBuild, prefix: string, steamId?: string) {
    const along = path.basename(prefix).startsWith('store-')
    await preparePrefix(this.protons, build, prefix)
    if (part.file) {
      const code = await runInPrefix(this.protons, build, prefix, part.file, part.args ?? [], /[\\/]/.test(part.file) ? path.dirname(part.file) : prefix, { steamId, along }, 15 * 60_000)
      // 1638: a newer version is there already. 3010, 1641: done, wants a restart (a prefix has nothing to restart).
      if (![0, 1638 & 255, 3010 & 255, 1641 & 255, 1638, 3010, 1641].includes(code)) throw new Error(`${part.name} did not install (code ${code}).`)
      return
    }
    const c = await this.protons.command(build, prefix, { steamId })
    const own = path.join(build.path, 'protonfixes', 'winetricks')
    await forgetVerb(prefix, part.verb!)
    let code: number
    if (c.via === 'umu' && (await isFile(own))) {
      code = await runTool(c.cmd[0]!, ['winetricks', '--force', part.verb!], c.env, prefix, 30 * 60_000)
    } else {
      // Winetricks works with any Wine: point it at the one inside this Proton build.
      let wine = build.path, server = path.join(path.dirname(build.path), 'wineserver')
      if (build.id !== 'wine') {
        const base = (await isFile(path.join(build.path, 'files', 'bin', 'wine'))) ? 'files' : 'dist'
        wine = path.join(build.path, base, 'bin', 'wine')
        server = path.join(build.path, base, 'bin', 'wineserver')
      }
      const root = (await prefixRoot(prefix)) ?? prefix
      code = await runTool('sh', [await this.winetricks(), '-q', '--force', part.verb!], { WINE: wine, ...((await isFile(server)) ? { WINESERVER: server } : {}), WINEPREFIX: root, WINEDEBUG: '-all' }, prefix, 30 * 60_000)
    }
    if (code !== 0) throw new Error(`${part.name} did not install. Winetricks needs “cabextract” and an internet connection.`)
  }
}
