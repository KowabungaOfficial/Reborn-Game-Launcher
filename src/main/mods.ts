import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { OWNER, REPO } from '../shared/app'
import type { Game, GameSource, ModView } from '../shared/types'
import { errorText, normTitle } from '../shared/util'
import bundled from '../../mods.json'
import type { SevenZip } from './archives'
import { run, type Env } from './env'
import { exists, isDir, isFile, list, readJson, writeAtomic } from './fsx'
import { compareVersions, type Release, type Releases } from './releases'
import type { Fetch } from './saves/manifest'

export interface ModEntry {
  id: string; name: string; repo: string; game: string
  /** The game is recognised by name, Steam id, or a file only this game has. */
  titles: string[]; steam: string[]; files: string[]
  /** The program the mod's files go next to, when it isn't the first of `files`. */
  exe?: string
  /** A file or folder that is there once the mod is installed. */
  marker: string
  /** Start of the zip's name, before the version. */
  zip: string
  fixes: string[]; adds: string[]; note?: string
  /** The mod brings its own installer, run as: installer /quiet "<game folder>" */
  installer?: string
  /** Linux: libraries that Proton has to take from the game's folder. */
  overrides?: string
  removal?: string
  stores?: GameSource[]
}

interface Record_ { mod: string; version: string; dir: string; files: string[]; backups: string[] }

const text = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && x.length < 400
const texts = (x: unknown): x is string[] => Array.isArray(x) && x.every(text)
const inside = (x: string) => !path.isAbsolute(x) && !x.split(/[\\/]/).includes('..') && !/^[a-z]:/i.test(x)

/** The list can be updated online, so check it, and never let it point at someone else's files. */
export function readCatalogue(j: any): ModEntry[] {
  return (Array.isArray(j?.mods) ? j.mods : []).filter((m: any): m is ModEntry =>
    text(m?.id) && text(m.name) && text(m.game) && text(m.marker) && text(m.zip) && texts(m.titles) && Array.isArray(m.steam) && texts(m.files) && m.files.length > 0 && texts(m.fixes) && texts(m.adds) &&
    new RegExp(`^${OWNER}/[\\w.-]+$`).test(m.repo) && [m.marker, m.exe, m.installer, ...m.files].every((f) => f === undefined || inside(f)))
}

/** Offers the Reborn and Revived mods for games in the library, installs and removes them. */
/** The game's own files that a mod replaced, kept in the game's folder. The second name is from when the launcher was called Savepoint. */
const BACKUP = 'Reborn Game Launcher mod backup', OLD_BACKUP = 'Savepoint mod backup'

export class Mods {
  entries: ModEntry[] = readCatalogue(bundled)
  private records: Record<string, Record_> = {}
  private found: { entry: ModEntry; gameId: string; dir: string; there: boolean; release?: Release | null }[] = []
  private busy = new Map<string, { share?: number; error?: string }>()
  private file: string
  private cache: string

  constructor(private o: { dir: string; pcDir?: string; env: Env; seven: SevenZip; releases: Releases; fetch: Fetch; changed(): void }) {
    this.file = path.join(o.pcDir ?? o.dir, 'mods.json')
    this.cache = path.join(o.dir, 'mods-list.json')
  }

  async init() {
    this.records = (await readJson(this.file)) ?? {}
    const saved = readCatalogue(await readJson(this.cache))
    if (saved.length) this.entries = saved
  }

  /** New mods can be added without a new version of the launcher. */
  async refreshList() {
    const r = await this.o.fetch(`https://raw.githubusercontent.com/${REPO}/HEAD/mods.json`, { signal: AbortSignal.timeout(15_000) })
    if (!r.ok) return
    const next = readCatalogue(await r.json())
    if (next.length) { this.entries = next; await writeAtomic(this.cache, JSON.stringify({ mods: next })) }
  }

  private async place(e: ModEntry, g: Game): Promise<string | null> {
    const exe = (e.exe ?? e.files[0]!).toLowerCase(), sure = e.files.map((f) => f.toLowerCase())
    const look = async (d: string, depth: number): Promise<string | null> => {
      const names = await list(d)
      const lower = names.filter((n) => n.isFile()).map((n) => n.name.toLowerCase())
      if (lower.includes(exe) && (exe === sure[0] || sure.some((f) => lower.includes(f)) || depth === 0)) return d
      if (depth < 3) for (const n of names) if (n.isDirectory()) { const hit = await look(path.join(d, n.name), depth + 1); if (hit) return hit }
      return null
    }
    return look(g.installDir, 0)
  }

  /** Which mods fit the games that are installed. */
  async match(games: Game[]) {
    const out: typeof this.found = []
    for (const g of games) {
      if (g.missing) continue
      const own = g.source === 'folder' || g.source === 'manual'
      const names = own ? new Set((await list(g.launch?.kind === 'exe' ? path.dirname(g.launch.exe) : g.installDir)).map((f) => f.name.toLowerCase())) : null
      for (const e of this.entries) {
        if (e.stores && !e.stores.includes(g.source)) continue
        const known = (!!g.steamAppId && e.steam.includes(g.steamAppId)) || e.titles.some((t) => normTitle(t) === normTitle(g.title)) || !!names && e.files.some((f) => names.has(f.toLowerCase()))
        if (!known) continue
        const dir = await this.place(e, g)
        if (!dir) continue
        out.push({ entry: e, gameId: g.id, dir, there: await exists(path.join(dir, ...e.marker.split('/'))), release: this.found.find((f) => f.entry.id === e.id)?.release })
      }
    }
    this.found = out
    this.o.changed()
    await Promise.all([...new Set(out.map((f) => f.entry))].map(async (e) => {
      try {
        const r = await this.latest(e)
        for (const f of this.found) if (f.entry.id === e.id) f.release = r
      } catch { /* no internet: ask another time */ }
    }))
    this.o.changed()
  }

  private latest(e: ModEntry, fresh = false) {
    return this.o.releases.newest(e.repo, (v) => `${e.zip.replace(/\(([^)]*)\)\?/g, '$1')}${v}.zip`, new RegExp(`^${e.zip}\\d[\\d.]*\\.zip$`, 'i'), fresh)
  }

  views(muted: string[]): ModView[] {
    return this.found.flatMap(({ entry: e, gameId, there, release }): ModView[] => {
      const rec = this.records[gameId]?.mod === e.id ? this.records[gameId] : undefined
      const b = this.busy.get(gameId)
      const manual = !!e.installer && this.o.env.platform === 'linux'
      const state = b && b.error === undefined ? 'busy' : there ? (rec && release && compareVersions(release.version, rec.version) > 0 ? 'update' : 'installed') : release ? 'offer' : 'none'
      if (state === 'none') return [] // nothing released yet, or GitHub can't be reached
      return [{ id: e.id, gameId, name: e.name, game: e.game, repo: e.repo, fixes: e.fixes, adds: e.adds, note: e.note, state, version: release?.version, installed: rec?.version, size: release?.size, share: b?.share, error: b?.error, manual, removal: e.removal, muted: muted.includes(e.id), overrides: this.o.env.platform === 'linux' ? e.overrides : undefined }]
    })
  }

  /** What Proton needs to be told so that it loads the mod. */
  overrides(gameId: string): string | undefined {
    return this.found.find((f) => f.gameId === gameId && f.there)?.entry.overrides
  }

  async install(gameId: string, modId: string) {
    const f = this.found.find((x) => x.gameId === gameId && x.entry.id === modId)
    if (!f) throw new Error('This game is no longer in your library.')
    if (this.busy.get(gameId)?.error === undefined && this.busy.has(gameId)) return
    const work = path.join(this.o.dir, 'tmp', `mod-${randomBytes(4).toString('hex')}`)
    this.busy.set(gameId, { share: 0 })
    this.o.changed()
    try {
      const r = await this.latest(f.entry, true)
      if (!r) throw new Error(`${f.entry.name} has no download right now.`)
      let shown = 0
      const zip = path.join(work, 'mod.zip')
      await this.o.releases.download(r, zip, (n) => { if (n - shown > 0.01) { shown = n; this.busy.set(gameId, { share: n }); this.o.changed() } })
      this.busy.set(gameId, {})
      this.o.changed()
      const out = path.join(work, 'files')
      await this.o.seven.unpack(zip, out)
      const old = this.records[gameId]
      const rec: Record_ = { mod: modId, version: r.version, dir: f.dir, files: [], backups: old?.mod === modId ? old.backups : [] }
      if (f.entry.installer) await this.runInstaller(f.entry, out, f.dir)
      else await this.copyIn(out, f.dir, rec, old?.mod === modId ? new Set(old.files) : new Set())
      // Files that only the version before had still belong to the mod, and go with it.
      if (old?.mod === modId) rec.files = [...new Set([...rec.files, ...old.files])]
      f.there = await exists(path.join(f.dir, ...f.entry.marker.split('/')))
      if (!f.there) throw new Error('The mod’s files didn’t arrive in the game’s folder.')
      this.records[gameId] = rec
      f.release = r
      await writeAtomic(this.file, JSON.stringify(this.records, null, 1))
      this.busy.delete(gameId)
    } catch (e: any) {
      const m = ['EBUSY', 'EPERM', 'EACCES'].includes(e?.code) ? 'Windows didn’t let the files be replaced. Close the game and try again.' : errorText(e)
      this.busy.set(gameId, { error: m })
      throw new Error(m)
    } finally {
      await fs.rm(work, { recursive: true, force: true }).catch(() => {})
      this.o.changed()
    }
  }

  private async copyIn(from: string, dir: string, rec: Record_, before: Set<string>) {
    const top = await list(from)
    const root = top.length === 1 && top[0]!.isDirectory() ? path.join(from, top[0]!.name) : from
    const keep = path.join(dir, (await isDir(path.join(dir, OLD_BACKUP))) ? OLD_BACKUP : BACKUP)
    const copy = async (rel: string): Promise<void> => {
      for (const e of await list(path.join(root, rel))) {
        const r = rel ? `${rel}/${e.name}` : e.name
        if (!rel && /^(readme|license|third-party)/i.test(e.name)) continue
        if (e.isDirectory()) { await copy(r); continue }
        const target = path.join(dir, ...r.split('/'))
        await fs.mkdir(path.dirname(target), { recursive: true })
        if (!before.has(r) && !rec.backups.includes(r) && (await isFile(target))) {
          const b = path.join(keep, ...r.split('/'))
          await fs.mkdir(path.dirname(b), { recursive: true })
          await fs.copyFile(target, b)
          rec.backups.push(r)
        }
        await fs.copyFile(path.join(root, ...r.split('/')), target)
        rec.files.push(r)
      }
    }
    await copy('')
  }

  /** The mod's own installer stays in the game's folder, because it is also what uninstalls the mod. */
  private async runInstaller(e: ModEntry, from: string, dir: string) {
    if (this.o.env.platform !== 'win32') throw new Error('This mod’s installer only runs on Windows. The mod’s page explains how to install it on Linux.')
    const parts = e.installer!.split('/')
    if (!(await isFile(path.join(from, ...parts)))) throw new Error('The mod’s installer is missing from the download.')
    await fs.cp(path.join(from, parts[0]!), path.join(dir, parts[0]!), { recursive: true, force: true })
    await run(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'call', path.join(dir, ...parts), '/quiet', dir], 5 * 60_000).catch(() => { throw new Error('The mod’s installer didn’t finish. Close the game and try again.') })
  }

  async remove(gameId: string) {
    const rec = this.records[gameId], f = this.found.find((x) => x.gameId === gameId)
    if (!rec || !f || f.entry.installer) throw new Error('This mod wasn’t installed by the launcher. Its page explains how to remove it.')
    for (const r of rec.files) await fs.rm(path.join(rec.dir, ...r.split('/')), { force: true })
    for (const r of rec.backups) {
      for (const k of [BACKUP, OLD_BACKUP]) { const b = path.join(rec.dir, k, ...r.split('/')); if (await isFile(b)) await fs.copyFile(b, path.join(rec.dir, ...r.split('/'))) }
    }
    for (const k of [BACKUP, OLD_BACKUP]) await fs.rm(path.join(rec.dir, k), { recursive: true, force: true })
    // Folders that are empty now; anything the mod saved there itself stays.
    for (const d of [...new Set(rec.files.flatMap((r) => { const p = r.split('/').slice(0, -1); return p.map((_, i) => p.slice(0, i + 1).join('/')) }))].sort((a, b) => b.length - a.length)) await fs.rmdir(path.join(rec.dir, ...d.split('/'))).catch(() => {})
    delete this.records[gameId]
    await writeAtomic(this.file, JSON.stringify(this.records, null, 1))
    f.there = await isDir(f.dir) && (await exists(path.join(f.dir, ...f.entry.marker.split('/')))) && !!f.entry.marker.includes('.')
    this.o.changed()
  }
}
