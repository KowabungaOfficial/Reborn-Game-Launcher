import { createHash } from 'node:crypto'
import path from 'node:path'
import { system, systemName, SYSTEMS } from '../../shared/systems'
import type { EmuGame, EmuState, Game, LaunchSpec, PlayerOption, RomChoice, RomFind } from '../../shared/types'
import type { Env } from '../env'
import { exists, isDir, isFile, isInside, pathKey, readJson, writeAtomic } from '../fsx'
import type { Library } from '../library'
import type { Fetch } from '../saves/manifest'
import { configDirs, EMULATORS, findEmulators, launchSpec, playersFor, type EmulatorApp, type OwnEmulator } from './apps'
import { ArcadeNames } from './art'
import { titleIdOf } from './disc'
import { findRomFolders, type RomFolder } from './folders'
import { changedSaves, lookAt, saveNameOf, saverFor, type SavePlan, type Saver } from './saves'
import { scanRoms, type Rom, type ScanResult } from './scan'

interface Stored {
  folders: string[]
  /** What the person said about a folder whose console nobody could tell. */
  assign: Record<string, string>
  /** Folders taken from an emulator's own list: which console it is for. */
  hint: Record<string, string>
  defaults: Record<string, string>
  own: OwnEmulator[]
  /** ROMs the person doesn't want in the library, as "<system>/<name>". */
  skip: string[]
}
export type Player = ReturnType<typeof playersFor>[number]

const keyOf = (r: Pick<Rom, 'system' | 'name'>) => `${r.system}/${r.name}`

/** Finds emulators and their games, and knows how to start each one and where its saves are. */
export class Emulators {
  apps: EmulatorApp[] = []
  private s: Stored = { folders: [], assign: {}, hint: {}, defaults: {}, own: [], skip: [] }
  private savers = new Map<string, Saver>()
  private found: { roms: Rom[]; folders: RomFolder[]; assign: Record<string, string> } | null = null
  private arcade: ArcadeNames
  private looking: Promise<void> | null = null

  constructor(private o: { dir: string; env: Env; library: Library; fetch: Fetch }) { this.arcade = new ArcadeNames(path.join(o.dir, 'art'), o.fetch) }

  private get win() { return this.o.env.platform === 'win32' }
  private get file() { return path.join(this.o.dir, 'emulators.json') }
  private save() { return writeAtomic(this.file, JSON.stringify(this.s, null, 1)) }
  games() { return [...this.o.library.games.values()].filter((g): g is Game & { emu: EmuGame } => !!g.emu) }

  async init() {
    this.s = { ...this.s, ...(await readJson<Partial<Stored>>(this.file)) }
    if (this.games().length) await this.look()
  }

  /** Which emulators are here now, and where they keep their saves. */
  look(): Promise<void> {
    this.looking ??= (async () => {
      this.apps = await findEmulators(this.o.env, this.s.folders, this.s.own)
      const savers = new Map<string, Saver>()
      for (const a of this.apps) savers.set(a.key, await saverFor(a, this.o.env))
      this.savers = savers
    })().finally(() => { this.looking = null })
    return this.looking
  }

  /** Emulators write their settings when they first run or when the person changes them: read them again. */
  async reread(app: EmulatorApp) {
    app.config = await configDirs(app.def, app.exe, !!app.flatpak, this.o.env)
    this.savers.set(app.key, await saverFor(app, this.o.env))
  }

  // ------------------------------------------------------------ importing

  private async scan(folders: string[], assign: Record<string, string>, hint: Record<string, string>): Promise<ScanResult> {
    const known = new Map(this.games().map((g) => [g.emu.rom, g.emu.system]))
    const opt = { assign, hint, known: (f: string) => known.get(f) }
    const r = await scanRoms(folders, opt)
    const arcade = r.roms.filter((x) => x.system === 'arcade')
    if (!arcade.length) return r
    const names = await this.arcade.for(arcade.map((x) => x.name))
    return names.size ? scanRoms(folders, { ...opt, arcade: names }) : r
  }

  async find(folders?: string[], assign: Record<string, string> = {}): Promise<RomFind> {
    await this.look()
    let dirs: RomFolder[]
    if (folders) dirs = folders.map((p) => ({ path: p, from: this.found?.folders.find((f) => f.path === p)?.from ?? '', hint: this.found?.folders.find((f) => f.path === p)?.hint ?? this.s.hint[p] }))
    else {
      dirs = this.s.folders.map((p) => ({ path: p, from: '', hint: this.s.hint[p] }))
      for (const f of await findRomFolders(this.o.env, this.apps)) if (!dirs.some((d) => isInside(f.path, d.path, this.win))) dirs.push(f)
    }
    // Emulators often lie next to the games, in folders that weren't known before.
    if (folders?.some((f) => !this.s.folders.includes(f))) { const more = await findEmulators(this.o.env, [...this.s.folders, ...folders], this.s.own); if (more.length > this.apps.length) { this.apps = more; for (const a of more) if (!this.savers.has(a.key)) this.savers.set(a.key, await saverFor(a, this.o.env)) } }
    const all = { ...this.s.assign, ...assign }
    const r = await this.scan(dirs.map((d) => d.path), all, Object.fromEntries(dirs.filter((d) => d.hint).map((d) => [d.path, d.hint!])))
    this.found = { roms: r.roms, folders: dirs, assign: all }
    const have = this.have()
    const groups = new Map<string, Rom[]>()
    for (const x of r.roms) groups.set(x.system, [...(groups.get(x.system) ?? []), x])
    return {
      folders: dirs.map(({ path: p, from }) => ({ path: p, from: from || undefined })),
      groups: [...groups].map(([id, roms]) => {
        const fresh = roms.filter((x) => !have(x))
        return { system: id, name: systemName(id), ...this.choice(id, fresh), already: roms.length - fresh.length, games: fresh.map((x) => ({ key: x.rom, title: x.title, tags: x.tags, extra: !!x.extra || this.s.skip.includes(keyOf(x)), discs: x.discs?.length ?? 1 })) }
      }).sort((a, b) => a.name.localeCompare(b.name)),
      unsure: r.unsure, emulators: [...new Set(this.apps.map((a) => a.def.name))],
    }
  }

  /** Is this ROM in the library? The same file, or the same game whose file moved. */
  private have() {
    const paths = new Set(this.games().map((g) => pathKey(g.emu.rom, this.win))), gone = new Set(this.games().filter((g) => g.missing).map((g) => keyOf(g.emu)))
    return (r: Rom) => paths.has(pathKey(r.rom, this.win)) || gone.has(keyOf(r))
  }

  async add(c: RomChoice): Promise<number> {
    const f = this.found
    if (!f) return 0
    const off = new Set(c.off), skipSystems = new Set(c.skip), have = this.have()
    const wanted = f.roms.filter((r) => !have(r) && !skipSystems.has(r.system) && !off.has(r.rom))
    for (const r of f.roms) {
      const k = keyOf(r), i = this.s.skip.indexOf(k)
      if (off.has(r.rom) || skipSystems.has(r.system)) { if (i < 0 && !r.extra) this.s.skip.push(k) } else if (i >= 0 && wanted.includes(r)) this.s.skip.splice(i, 1)
    }
    for (const d of f.folders) if (!this.s.folders.some((x) => pathKey(x, this.win) === pathKey(d.path, this.win)) && f.roms.some((r) => isInside(r.rom, d.path, this.win))) { this.s.folders.push(d.path); if (d.hint) this.s.hint[d.path] = d.hint }
    this.s.assign = f.assign
    for (const [sys, p] of Object.entries(c.players)) if (system(sys) && p) this.s.defaults[sys] = p
    await this.put(wanted)
    await this.save()
    return wanted.length
  }

  private async put(roms: Rom[]) {
    const lib = this.o.library, names = new Set(this.games().map((g) => `${g.emu.system}/${g.emu.saveName}`))
    let next = 0
    const one = async () => { for (let r; (r = roms[next++]); ) {
      r.titleId ??= r.packed ? undefined : await titleIdOf(r.system, r.discs?.[0] ?? r.rom).catch(() => undefined)
      let id = `emulator:${keyOf(r)}`
      for (let n = 2; lib.games.has(id); n++) id = `emulator:${keyOf(r)} ${n}`
      let saveName = saveNameOf(r.title, r.tags)
      for (let n = 2, base = saveName; names.has(`${r.system}/${saveName}`); n++) saveName = `${base}-${n}`
      names.add(`${r.system}/${saveName}`)
      lib.games.set(id, { id, source: 'emulator', sourceId: id.slice(9), title: r.title, installDir: path.dirname(r.rom), addedAt: Date.now(), trackedMinutes: 0, emu: { system: r.system, rom: r.rom, name: r.name, tags: r.tags || undefined, discs: r.discs, titleId: r.titleId, packed: r.packed, saveName } })
    } }
    await Promise.all([one(), one(), one(), one()])
    await lib.save()
  }

  /** Brings the library in line with the ROM folders: new games in, moved ones found again. */
  async rescan(): Promise<number> {
    if (!this.s.folders.length && !this.games().length) return 0
    await this.look()
    const here: string[] = []
    for (const d of this.s.folders) if (await isDir(d)) here.push(d)
    const { roms } = await this.scan(here, this.s.assign, this.s.hint)
    const byPath = new Map(roms.map((r) => [pathKey(r.rom, this.win), r])), used = new Set<Rom>()
    const lost: (Game & { emu: EmuGame })[] = []
    for (const g of this.games()) {
      const r = byPath.get(pathKey(g.emu.rom, this.win))
      if (r) { used.add(r); g.missing = false; g.emu.discs = r.discs; continue }
      if (await exists(g.emu.rom)) g.missing = false; else lost.push(g)
    }
    for (const g of lost) {
      const r = roms.find((x) => !used.has(x) && keyOf(x) === keyOf(g.emu))
      if (r) { used.add(r); g.emu.rom = r.rom; g.emu.discs = r.discs; g.installDir = path.dirname(r.rom); g.missing = false } else g.missing = true
    }
    const skip = new Set(this.s.skip), had = new Set(this.games().map((g) => keyOf(g.emu)))
    // Another version of a game that is here already isn't news.
    const fresh = roms.filter((r) => !used.has(r) && !r.extra && !skip.has(keyOf(r)) && !had.has(keyOf(r)))
    await this.put(fresh)
    return fresh.length
  }

  async forgetFolder(dir: string) {
    this.s.folders = this.s.folders.filter((f) => f !== dir)
    delete this.s.hint[dir]
    for (const g of this.games()) if (isInside(g.emu.rom, dir, this.win) && !this.s.folders.some((f) => isInside(g.emu.rom, f, this.win))) this.o.library.games.delete(g.id)
    await this.save()
    await this.o.library.save()
  }
  /** Taken out of the library by hand: the next scan leaves it out as well. */
  async skip(g: Game) { if (g.emu && !this.s.skip.includes(keyOf(g.emu))) { this.s.skip.push(keyOf(g.emu)); await this.save() } }

  // ------------------------------------------------------------ choosing what plays

  /** RetroArch opens zipped games, many others don't. */
  private fits(p: Player, g: Pick<EmuGame, 'rom' | 'packed'>) {
    const ext = path.extname(g.rom).slice(1).toLowerCase()
    return !p.app.def.not?.includes(ext) && (!p.app.def.only || p.app.def.only.test(g.rom)) && !(g.packed && !['retroarch', 'retrodeck', 'other'].includes(p.app.def.id))
  }
  private memo = new Map<string, Player[]>()
  private memoFor: EmulatorApp[] = []
  players(sys: string): Player[] {
    if (this.memoFor !== this.apps) { this.memo.clear(); this.memoFor = this.apps }
    let p = this.memo.get(sys)
    if (!p) this.memo.set(sys, (p = playersFor(sys, this.apps)))
    return p
  }

  private choice(sys: string, roms: Pick<EmuGame, 'rom' | 'packed'>[]): { players: PlayerOption[]; chosen?: string } {
    const all = this.players(sys), said = all.find((p) => p.value === this.s.defaults[sys])
    // The one that can open the most of these files comes first.
    const count = (p: Player) => roms.filter((r) => this.fits(p, r)).length
    const best = said ?? [...all].sort((a, b) => count(b) - count(a))[0]
    return { players: all.map(({ value, label }) => ({ value, label })), chosen: best?.value }
  }

  playerOf(g: Pick<EmuGame, 'system' | 'rom' | 'packed' | 'player'>): Player | undefined {
    const all = this.players(g.system), own = all.find((p) => p.value === g.player)
    if (own) return own
    const said = all.find((p) => p.value === this.s.defaults[g.system])
    if (said && this.fits(said, g)) return said
    return all.find((p) => this.fits(p, g)) ?? said ?? all[0]
  }

  async setDefault(sys: string, value: string) { if (value) this.s.defaults[sys] = value; else delete this.s.defaults[sys]; await this.save() }

  /** Adds a program by hand. For one that isn't known, the system tells what it plays. */
  async addOwn(exe: string, sys?: string): Promise<string | null> {
    if (!(await isFile(exe))) throw new Error('That program doesn’t exist.')
    const k = pathKey(exe, this.win), old = this.s.own.find((o) => pathKey(o.exe, this.win) === k)
    if (old) { if (sys && !old.systems.includes(sys)) old.systems.push(sys) } else this.s.own.push({ exe, systems: sys ? [sys] : [] })
    await this.save()
    await this.look()
    const app = this.apps.find((a) => pathKey(a.exe, this.win) === k)
    const p = sys && this.players(sys).find((x) => x.app === app)
    if (sys && !p) throw new Error(app?.def.id === 'retroarch' ? `RetroArch is here now, but it has no core for ${systemName(sys)} yet. Install one in RetroArch under “Online Updater”, “Core Downloader”.` : `${app?.def.name ?? 'This program'} doesn’t play ${systemName(sys)} games.`)
    if (!sys && app?.def.id === 'other') throw new Error('The launcher doesn’t know this program. Add it from the list of a console, so it’s clear what it plays.')
    return p ? p.value : app?.key ?? null
  }
  async removeOwn(key: string) { this.s.own = this.s.own.filter((o) => key.split('@').slice(1).join('@') !== o.exe); await this.save(); await this.look() }

  // ------------------------------------------------------------ playing

  /** What the emulator opens: the ROM, or a list of all discs where the emulator can swap them. */
  private listOf(g: EmuGame, p: Player): string | null {
    if (!g.discs || g.discs.length < 2 || /\.m3u$/i.test(g.rom) || !p.app.def.m3u) return null
    // Named like the first disc and in a folder named like its folder, so that saves made without the list are found.
    return path.join(this.o.dir, 'discs', createHash('sha256').update(g.discs.join('\n')).digest('hex').slice(0, 10), path.basename(path.dirname(g.rom)), `${path.parse(g.rom).name}.m3u`)
  }
  private opens(g: EmuGame, p: Player) { return this.listOf(g, p) ?? (/\.m3u$/i.test(g.rom) && p.app.def.not?.includes('m3u') && g.discs?.[0] ? g.discs[0] : g.rom) }

  async command(g: EmuGame, p: Player): Promise<Extract<LaunchSpec, { kind: 'exe' }>> {
    if (!(await exists(g.rom))) throw new Error('The game’s file isn’t there any more. If you moved it, use “Look for new games” in the settings.')
    if (p.core && !(await isFile(p.app.cores.get(p.core)!))) throw new Error('The RetroArch core for this game is gone.')
    const m3u = this.listOf(g, p)
    if (m3u) await writeAtomic(m3u, g.discs!.join('\n') + '\n')
    const opens = this.opens(g, p)
    if (['zip', '7z'].includes(path.extname(opens).slice(1).toLowerCase()) && !this.fits(p, g)) throw new Error(`${p.app.def.name} can’t open packed files. Unpack this game first, or choose RetroArch for it.`)
    const spec = launchSpec(p, { rom: opens, system: g.system, titleId: g.titleId }, !this.win)
    if (p.app.flatpak && m3u) spec.argv!.splice(1, 0, ...new Set(g.discs!.map((d) => `--filesystem=${path.dirname(d)}`)))
    return spec
  }

  plan(g: Pick<Game, 'title'> & { emu: EmuGame }, p = this.playerOf(g.emu)): SavePlan | null {
    const make = p && this.savers.get(p.app.key)
    return make ? make({ ...g.emu, title: g.title, opens: this.opens(g.emu, p), core: p.core }) : null
  }

  /** Notices which files a game saves to, for emulators where nothing says it. */
  async watch(g: Game & { emu: EmuGame }, p: Player): Promise<() => Promise<void>> {
    const plan = this.plan(g, p)
    if (!plan?.watch) return async () => {}
    const before = await lookAt(plan)
    return async () => {
      const now = changedSaves(plan, before, await lookAt(plan))
      if (now.length && now.length <= 40) g.emu.learnt = [...new Set([...(g.emu.learnt ?? []), ...now])]
    }
  }

  view(): EmuState {
    const count = new Map<string, EmuGame[]>()
    for (const g of this.games()) if (!g.missing) { const a = count.get(g.emu.system); if (a) a.push(g.emu); else count.set(g.emu.system, [g.emu]) }
    return {
      folders: this.s.folders,
      systems: SYSTEMS.filter((s) => count.has(s.id)).map((s) => ({ id: s.id, name: s.name, count: count.get(s.id)!.length, ...this.choice(s.id, count.get(s.id)!) })).sort((a, b) => a.name.localeCompare(b.name)),
      apps: this.apps.map((a) => ({ key: a.key, name: a.def.name, path: a.exe, own: !!a.own })),
    }
  }
}
/** Emulators that a person could install for a console. */
export const namesFor = (sys: string) => [...EMULATORS.filter((e) => !e.only && e.systems.includes(sys)).slice(0, 3).map((e) => e.name), ...(system(sys)?.cores ? ['RetroArch'] : [])]
