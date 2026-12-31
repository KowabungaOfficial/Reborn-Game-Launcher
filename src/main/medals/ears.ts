import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Game } from '../../shared/types'
import type { Env } from '../env'
import { exists, isFile, list, readJson, readText, writeAtomic } from '../fsx'
import { hourKey } from '../online/hours'
import { toWine } from '../parts'
import type { Medal, Unlocks } from './read'

/**
 * Many games without a store still ask Steam for their achievements. For those the launcher answers in Steam's place: the
 * game's own steam_api.dll loads the file that the registry names (native/steam), and that one writes down what is unlocked.
 * Nothing in the game's folder is changed.
 *
 * It isn't made to run games that need Steam. It only listens to games that already ran without it for a while, never to
 * programs with Steam's lock around them, and whoever asks if the game was bought there gets a no.
 */

export interface EarsHost {
  dir: string
  env: Env
  /** The folder with the pieces, and the way to Windows' registry. */
  files: string
  koffi: string
  on(): boolean
  /** Does Steam's app run? */
  steam(): Promise<boolean>
  /** Is this one of the person's own games at Steam? Then Steam counts them, while it runs. */
  owned(app: string): boolean
  player(): string
  language(): string
}
interface Row { app?: string; /** When it was seen running without Steam. */ alone?: number; off?: 'person' | 'quit'; /** The game was heard at least once. */ heard?: number }
export interface Asks { app?: string }
export interface Open { app: string; dir: string; env: Record<string, string>; /** In Proton: goes in front of the game. */ starter?: string }
export type Ended = 'ready' | 'first' | 'quit' | undefined

/** Their games have achievements of their own, or don't come without the store. */
const STORES = new Set<string>(['steam', 'epic', 'gog', 'ea', 'origin', 'ubisoft', 'battlenet', 'xbox', 'rockstar', 'riot', 'gamejolt', 'emulator'])
const PIECES = ['rgl-steam64.dll', 'rgl-steam.dll', 'rgl-start.exe'] as const
const BIG = /^(\.|node_modules$|content$|data$|paks?$|movies?$|videos?$|sound|audio|music$|textures?|levels?$|maps?$|_commonredist$|redist|directx$|locali[sz]ation$|streamingassets$|resources$|il2cpp_data$|mono)/i
const line = (...x: (string | number)[]) => x.map((v) => String(v).replace(/[\t\r\n]+/g, ' ').slice(0, 1000)).join('\t')

/** All folders of a game, the upper ones first. Unreal puts Steam's library six folders down. */
export async function folders(root: string, depth = 7, most = 1500): Promise<string[]> {
  const out = [root]
  for (let i = 0, end = 1, d = 0; d < depth && i < out.length; d++, end = out.length) for (; i < end; i++) for (const x of await list(out[i]!)) if (out.length < most && x.isDirectory() && !BIG.test(x.name)) out.push(path.join(out[i]!, x.name))
  return out
}
/** Steam's lock around a program puts a part of this name into it. */
export async function locked(exe: string): Promise<boolean> {
  const f = await fs.open(exe, 'r').catch(() => null)
  if (!f) return false
  try {
    const b = Buffer.alloc(4096), { bytesRead: n } = await f.read(b, 0, 4096, 0), pe = n > 64 ? b.readUInt32LE(60) : 0
    if (!pe || pe + 24 > n || b.toString('latin1', pe, pe + 4) !== 'PE\0\0') return false
    for (let i = 0, at = pe + 24 + b.readUInt16LE(pe + 20); i < b.readUInt16LE(pe + 6) && at + 40 <= n; i++, at += 40) if (b.toString('latin1', at, at + 8).replace(/\0+$/, '') === '.bind') return true
    return false
  } finally { await f.close() }
}

export class SteamEars {
  private rows: Record<string, Row> = {}
  private found = new Map<string, Asks | null>()
  private desk?: Registry
  constructor(private h: EarsHost) {}
  private get file() { return path.join(this.h.dir, 'ears.json') }
  private save() { return writeAtomic(this.file, JSON.stringify(this.rows)) }
  private row(g: Pick<Game, 'source' | 'sourceId' | 'title' | 'emu'>) { return (this.rows[hourKey(g)] ??= {}) }
  dirOf(g: Game) { return path.join(this.h.dir, createHash('sha256').update(hourKey(g)).digest('hex').slice(0, 12)) }

  async init() {
    this.rows = (await readJson(this.file)) ?? {}
    // The launcher was ended in the middle of a game: Steam's own entries come back.
    if (this.h.env.platform === 'win32') try { this.registry().giveBack() } catch (e) { console.error('steam entries', e instanceof Error ? e.message : e) }
  }
  private registry() { return (this.desk ??= openRegistry(this.h.koffi)) }

  /** Does the game bring Steam's own library along, and could the launcher answer it? Its number, when a file says it. */
  async asks(g: Game, anew = false): Promise<Asks | null> {
    const key = `${g.id}|${g.launch?.kind === 'exe' ? g.launch.exe : ''}`
    if (!anew && this.found.has(key)) return this.found.get(key)!
    const r = await this.look(g).catch(() => null)
    this.found.set(key, r)
    return r
  }
  private async look(g: Game): Promise<Asks | null> {
    if (g.emu || g.missing || STORES.has(g.source) || (g.own && g.own.store !== 'mystore' && STORES.has(g.own.store)) || !g.installDir || g.launch?.kind !== 'exe' || !/\.exe$/i.test(g.launch.exe)) return null
    let any = false, app: string | undefined
    const near = path.dirname(g.launch.exe)
    for (const dir of await folders(g.installDir)) {
      const names = (await list(dir)).filter((x) => x.isFile()).map((x) => x.name), libs = names.filter((n) => /^steam_api(64)?\.dll$/i.test(n))
      if (names.some((n) => n.toLowerCase() === 'steam_appid.txt')) { const n = /^\s*(\d{2,10})\s*$/.exec((await readText(path.join(dir, names.find((x) => x.toLowerCase() === 'steam_appid.txt')!))) ?? '')?.[1]; if (n && n !== '480') app ??= n }
      if (!libs.length) continue
      // Others answer for Steam already.
      if (names.some((n) => /^(steam_emu|steam_api|cream_api|smartsteamemu|valve|onlinefix)\.ini$/i.test(n)) || (await exists(path.join(dir, 'steam_settings')))) return null
      for (const n of libs) if (!(await fs.readFile(path.join(dir, n))).includes('SteamClientDll')) return null
      any = true
    }
    if (!any) return null
    for (const exe of new Set([g.launch.exe, ...(await list(near)).filter((x) => /\.exe$/i.test(x.name)).slice(0, 12).map((x) => path.join(near, x.name))])) if (await locked(exe)) return null
    return { app }
  }

  /** on: it is heard. wait: first it has to run once without Steam. */
  async state(g: Game): Promise<'on' | 'wait' | 'off' | undefined> {
    if (!this.h.on() || !(await this.asks(g))) return undefined
    const r = this.rows[hourKey(g)]
    return r?.off ? 'off' : r?.alone ? 'on' : 'wait'
  }
  async set(g: Game, on: boolean) { const r = this.row(g); if (on) delete r.off; else r.off = 'person'; await this.save() }
  /** What was heard so far. */
  caught(g: Game): { app: string; file: string } | undefined { const r = this.rows[hourKey(g)]; return r?.app && r.heard ? { app: r.app, file: path.join(this.dirOf(g), 'unlocked.txt') } : undefined }
  async progress(g: Game): Promise<Map<string, number>> {
    const out = new Map<string, number>()
    for (const l of ((await readText(path.join(this.dirOf(g), 'progress.txt'))) ?? '').split(/\r?\n/)) { const [id, now, most] = l.split('\t'); if (id && Number(most) > 0) out.set(id, Math.min(1, Number(now) / Number(most))) }
    return out
  }

  /** Right before the start. Null: the game runs as always. */
  async open(g: Game, app: string | undefined, items: Medal[], got: Map<string, number>): Promise<Open | null> {
    if (!app || (await this.state(g)) !== 'on' || (this.h.owned(app) && (await this.h.steam()))) return null
    const r = this.row(g), dir = this.dirOf(g), files = path.join(this.h.dir, 'files'), linux = this.h.env.platform === 'linux', seen = linux ? toWine : (p: string) => p
    if (r.app && r.app !== app) await fs.rm(path.join(dir, 'progress.txt'), { force: true })
    await fs.mkdir(path.join(dir, 'remote'), { recursive: true })
    await fs.rm(path.join(dir, 'here.txt'), { force: true })
    // A copy: the launcher's own folder may be one that Proton can't see, and an update has to be able to replace it.
    for (const f of PIECES) {
      const now = await fs.readFile(path.join(this.h.files, f)), to = path.join(files, f)
      if (!(await fs.readFile(to).catch(() => null))?.equals(now)) await writeAtomic(to, now).catch((e) => { throw new Error(`${f}: ${e instanceof Error ? e.message : e}`) })
    }
    await writeAtomic(path.join(dir, 'list.txt'), items.map((m) => line(m.id, m.hidden ? 1 : 0, m.name, m.about ?? '')).join('\n') + '\n')
    await writeAtomic(path.join(dir, 'unlocked.txt'), [...got].map(([id, at]) => line(id, Math.max(1, Math.floor(at / 1000)))).join('\n') + '\n')
    const share = await this.progress(g), old = (await readText(path.join(dir, 'progress.txt'))) ?? ''
    if (old.length > 100_000) await writeAtomic(path.join(dir, 'progress.txt'), [...share].map(([id, x]) => line(id, Math.round(x * 1000), 1000)).join('\n') + '\n')
    r.app = app
    await this.save()
    if (!linux) this.registry().take(files)
    return {
      app, dir, starter: linux ? path.join(files, 'rgl-start.exe') : undefined,
      env: { RGL_STEAM: seen(dir), RGL_STEAM_APP: app, RGL_STEAM_FILES: seen(files), RGL_PLAYER: this.h.player().slice(0, 60), RGL_LANGUAGE: this.h.language(), SteamAppId: app, SteamGameId: app },
    }
  }

  /** After the game. `alone`: Steam didn't have a part in it. */
  async ended(g: Game, open: Open | null, minutes: number, alone: boolean, enough = Number(process.env.RGL_ALONE) || 2): Promise<Ended> {
    if (open && this.h.env.platform === 'win32') try { this.registry().giveBack() } catch (e) { console.error('steam entries', e instanceof Error ? e.message : e) }
    const r = this.row(g)
    if (!open) {
      if (r.alone || r.off || !alone || minutes < enough || !this.h.on() || !(await this.asks(g, true))) return undefined
      r.alone = Date.now()
      await this.save()
      return 'ready'
    }
    if (!(await exists(path.join(open.dir, 'here.txt')))) return undefined
    const first = !r.heard
    // It ran for minutes before, and now it is gone at once.
    if (first && minutes < Math.min(1, enough / 2)) { r.off = 'quit'; await this.save(); return 'quit' }
    r.heard ??= Date.now()
    await this.save()
    return first ? 'first' : undefined
  }
  /** One of the pieces, for games that need nothing else from here. */
  async piece(name: string) { const to = path.join(this.h.dir, 'files', name), now = await fs.readFile(path.join(this.h.files, name)); if (!(await fs.readFile(to).catch(() => null))?.equals(now)) await writeAtomic(to, now); return to }
  /** Small files that the game gave to Steam's cloud. */
  async keeps(g: Game): Promise<string | undefined> { const d = path.join(this.dirOf(g), 'remote'); return (await list(d)).length ? d : undefined }
}

export function readCaught(text: string): Unlocks {
  const out: Unlocks = new Map()
  for (const l of text.split(/\r?\n/)) { const [id, at] = l.split('\t'); if (id) out.set(id, Number(at) > 1 ? Number(at) * 1000 : undefined) }
  return out
}

// ---------------------------------------------------------------- Windows: where the client is

export interface Registry { take(files: string): void; giveBack(): void }
/** What the entries were before stands next to the launcher's own, where the pieces find the way to the real client too. */
export function openRegistry(koffiFile: string): Registry {
  const lib = require(koffiFile).load('advapi32.dll'), HKCU = -2147483647, STEAM = 'Software\\Valve\\Steam\\ActiveProcess', MINE = 'Software\\Reborn Game Launcher\\Steam'
  const put = lib.func('int32_t RegSetKeyValueW(intptr_t key, str16 sub, str16 name, uint32_t type, void *data, uint32_t size)'), get = lib.func('int32_t RegGetValueW(intptr_t key, str16 sub, str16 name, uint32_t flags, void *type, void *data, void *size)')
  const drop = lib.func('int32_t RegDeleteKeyValueW(intptr_t key, str16 sub, str16 name)')
  const read = (sub: string, name: string): string | number | undefined => {
    const type = Buffer.alloc(4), data = Buffer.alloc(4096), size = Buffer.alloc(4)
    size.writeUInt32LE(4096)
    if (get(HKCU, sub, name, 0xffff, type, data, size) !== 0) return undefined
    return type.readUInt32LE() === 4 ? data.readUInt32LE() : data.toString('utf16le', 0, size.readUInt32LE()).replace(/\0.*$/s, '')
  }
  const write = (sub: string, name: string, v: string | number | undefined) => {
    if (v === undefined) { drop(HKCU, sub, name); return }
    const b = typeof v === 'number' ? Buffer.alloc(4) : Buffer.from(`${v}\0`, 'utf16le')
    if (typeof v === 'number') b.writeUInt32LE(v)
    const e = put(HKCU, sub, name, typeof v === 'number' ? 4 : 1, b, b.length)
    if (e) throw new Error(`Windows didn’t take the entry (${e}).`)
  }
  const ours = (v: unknown) => typeof v === 'string' && /\\rgl-steam(64)?\.dll$/i.test(v)
  const lives = (pid: unknown) => { if (typeof pid !== 'number' || !pid) return false; try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' } }
  const giveBack = () => {
    for (const [name, kept] of [['SteamClientDll64', 'Client64'], ['SteamClientDll', 'Client']] as const) if (ours(read(STEAM, name))) write(STEAM, name, (read(MINE, kept) as string | undefined) || undefined)
    const pid = read(MINE, 'Pid')
    if (pid !== undefined) { if (read(STEAM, 'pid') === pid) write(STEAM, 'pid', 0); write(MINE, 'Pid', undefined) }
  }
  return {
    giveBack,
    take(files) {
      giveBack()
      write(MINE, 'Client64', String(read(STEAM, 'SteamClientDll64') ?? '')); write(MINE, 'Client', String(read(STEAM, 'SteamClientDll') ?? ''))
      // The game looks if this program runs. Steam itself stays there when it does.
      if (!lives(read(STEAM, 'pid'))) { write(MINE, 'Pid', process.pid); write(STEAM, 'pid', process.pid) }
      write(STEAM, 'SteamClientDll64', path.win32.join(files, PIECES[0])); write(STEAM, 'SteamClientDll', path.win32.join(files, PIECES[1]))
    },
  }
}

const TONGUES: Record<string, string> = { ar: 'arabic', bg: 'bulgarian', cs: 'czech', da: 'danish', nl: 'dutch', en: 'english', fi: 'finnish', fr: 'french', de: 'german', el: 'greek', hu: 'hungarian', id: 'indonesian', it: 'italian', ja: 'japanese', ko: 'koreana', no: 'norwegian', nb: 'norwegian', nn: 'norwegian', pl: 'polish', pt: 'portuguese', 'pt-br': 'brazilian', ro: 'romanian', ru: 'russian', zh: 'schinese', 'zh-tw': 'tchinese', 'zh-hk': 'tchinese', 'zh-hant': 'tchinese', es: 'spanish', 'es-419': 'latam', 'es-mx': 'latam', 'es-ar': 'latam', sv: 'swedish', th: 'thai', tr: 'turkish', uk: 'ukrainian', vi: 'vietnamese' }
/** "de-AT" is "german" at Steam. */
export const steamLanguage = (l: string): string => { const x = l.toLowerCase().replace('_', '-'), zh = /^zh-(hant|tw|hk|mo)/.test(x) ? 'zh-hant' : x; return TONGUES[zh] ?? TONGUES[x.split('-')[0]!] ?? 'english' }
