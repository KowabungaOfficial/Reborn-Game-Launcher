import fs from 'node:fs/promises'
import path from 'node:path'
import type { FoundGame } from '../../shared/types'
import type { Env } from '../env'
import { isDir, isFile, list, readText, subdirs } from '../fsx'
import { both, uninstallEntries } from './windows'
import type { Store } from './index'

const unescape = (s: string) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e as 'amp']!)

/** EA and Origin put the same description file in every game folder. */
export async function readInstallerData(dir: string): Promise<{ title?: string; exe?: string; ids: string[] } | null> {
  const raw = await fs.readFile(path.join(dir, '__Installer', 'installerdata.xml')).catch(() => null)
  // Some of these files are UTF-16.
  const xml = raw && (raw[0] === 0xff && raw[1] === 0xfe ? raw.toString('utf16le') : raw.toString('utf8'))
  if (!xml) return null
  const title = /<gameTitle\s+locale="en_US"[^>]*>([^<]+)</i.exec(xml)?.[1] ?? /<gameTitle[^>]*>([^<]+)</i.exec(xml)?.[1]
  let exe: string | undefined
  for (const m of xml.matchAll(/<launcher\b[^>]*>([\s\S]*?)<\/launcher>/gi)) {
    if (/<trial>\s*1\s*<\/trial>/i.test(m[1]!)) continue
    // "[HKEY_LOCAL_MACHINE\SOFTWARE\...\Install Dir]Game.exe": the bracket stands for the game's folder.
    const rel = /<filePath>\s*(?:\[[^\]]*\])?\s*([^<]+?)\s*<\/filePath>/i.exec(m[1]!)?.[1]
    if (!rel) continue
    const p = path.join(dir, ...unescape(rel).split(/[\\/]/).filter(Boolean))
    if (await isFile(p)) { exe = p; break }
  }
  const ids = [...new Set([...xml.matchAll(/<contentID>\s*([^<\s]+)\s*<\/contentID>/gi)].map((m) => m[1]!))]
  return { title: title && unescape(title).replace(/[™®]/g, '').trim(), exe, ids }
}

export const ea: Store = {
  id: 'ea', name: 'EA app', platforms: ['win32'],
  async detect(env) {
    if ((await both(env, 'Electronic Arts')).some((k) => /^ea (desktop|core)$/i.test(k.name))) return true
    return (await ea.scan(env)).length > 0
  },
  async scan(env) {
    const dirs = new Map<string, string | undefined>()
    for (const pub of ['EA Games', 'Electronic Arts', 'BioWare', 'DICE', 'Respawn', 'Maxis', 'Criterion Games']) {
      for (const { values } of await both(env, pub)) {
        const d = values['install dir'] || values.installdir
        if (d) dirs.set(env.local(d).replace(/[\\/]+$/, ''), values.displayname)
      }
    }
    for (const { values: v } of await uninstallEntries(env)) {
      if (/electronic arts/i.test(v.publisher ?? '') && v.installlocation && !/^(ea app|ea desktop|origin)$/i.test(v.displayname ?? '')) dirs.set(env.local(v.installlocation).replace(/[\\/]+$/, ''), v.displayname)
    }
    for (const pf of env.programFiles) for (const d of await subdirs(path.join(pf, 'EA Games'))) if (!dirs.has(d)) dirs.set(d, undefined)
    const originDirs = new Set((await origin.scan(env)).map((g) => g.installDir.toLowerCase()))
    const games: FoundGame[] = []
    for (const [dir, name] of dirs) {
      if (originDirs.has(dir.toLowerCase()) || !(await isDir(dir))) continue
      const data = await readInstallerData(dir)
      if (!data) continue // every real EA install has one
      games.push({
        source: 'ea', sourceId: path.basename(dir), title: data.title || name?.replace(/[™®]/g, '') || path.basename(dir), installDir: dir, ids: data.ids,
        launch: data.exe ? { kind: 'exe', exe: data.exe, cwd: path.dirname(data.exe) } : undefined,
      })
    }
    return games
  },
}

const originContent = (env: Env) => path.join(env.programData, 'Origin', 'LocalContent')

export const origin: Store = {
  id: 'origin', name: 'Origin', platforms: ['win32'],
  detect: async (env) => (await subdirs(originContent(env))).length > 0,
  async scan(env) {
    const games: FoundGame[] = []
    for (const dir of await subdirs(originContent(env))) {
      for (const f of await list(dir)) {
        if (!f.name.toLowerCase().endsWith('.mfst')) continue
        const q = new URLSearchParams((await readText(path.join(dir, f.name)))?.replace(/^\?/, '') ?? '')
        const raw = q.get('dipinstallpath') || q.get('dipInstallPath')
        const install = raw && env.local(raw)
        const id = q.get('id') || f.name.slice(0, -5).replace(/^(.*?)(\d+)$/, '$1:$2')
        if (!install || !(await isDir(install))) continue
        const installDir = install.replace(/[\\/]+$/, '')
        const data = await readInstallerData(installDir)
        games.push({
          source: 'origin', sourceId: id, title: data?.title || path.basename(dir), installDir,
          launch: { kind: 'url', url: `origin2://game/launch?offerIds=${encodeURIComponent(id)}` },
        })
        break
      }
    }
    return games
  },
}
