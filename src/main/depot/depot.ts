import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { OwnStoreView } from '../../shared/types'
import { errorText, normTitle } from '../../shared/util'
import { ARCHIVE, mountDisc, PasswordNeeded, rankSetups, type SevenZip, walkFiles } from '../archives'
import type { Rclone } from '../cloud/rclone'
import { cleanEnv, type Env } from '../env'
import { exists, isDir, isFile, list, pathKey, readJson, writeAtomic } from '../fsx'
import { FETCHED, folderFor, moveInto, onlyFolder, sameVersion } from '../online/place'
import { Gauge, unpackAll } from '../online/pull'
import { startOf } from '../online/start'
import type { Own, Owned, Plan, Target, Work } from '../online/types'
import { inventory } from '../installs'
import { type AddOn, findOffers, type Known, markOf, type Offer, type Pack } from './find'
import { judge, plainDisc, quietArgs, setupKind, shownArgs } from './look'
import { Away, Denied, FolderPlace, isFar, NetPlace, netError, newId, type Place, type PlaceConf, readAddress, shownAddress, signInto, signOutOf } from './places'

/** Lies in the folder of a game that was installed from here, so that the launcher knows its own work again. */
export const MARK = '.from-my-store'
export interface DepotHost {
  env: Env
  file: string
  rc: Rclone
  seven: SevenZip
  known: Known
  /** Runs a setup of a game and waits for it. `quiet`: it won't show a window. */
  run(w: Work, file: string, args: string[], quiet: boolean): Promise<void>
  /** Windows as this game's setups see it: this PC, or the game's own Proton environment once there is one. */
  windows(game: string): Promise<Env | null>
  settings(): { name?: string; places: PlaceConf[] }
  save(s: { name?: string; places: PlaceConf[] }): Promise<void>
  /** Which version of a game was installed from here. */
  installed(id: string): Own | undefined
  changed(): void
}

interface Shelf { offers: Offer[]; at: number }
type Here = Offer & { place: Place }

/**
 * The person's own store: folders with installers, archives and disc images, on this PC or on a network drive.
 * The launcher shows the games in them like any other store does, and installs them.
 */
export class Depot {
  readonly id = 'mystore' as const
  private places = new Map<string, Place>()
  private shelves: Record<string, Shelf> = {}
  private states = new Map<string, { state: OwnStoreView['places'][number]['state']; note?: string }>()
  private looking: Promise<void> | null = null
  private last = 0
  /** Only kept while the launcher runs. */
  private passwords = new Map<string, string>()

  constructor(private h: DepotHost) {}

  async init() {
    this.shelves = (await readJson(this.h.file)) ?? {}
    for (const c of this.h.settings().places) await this.open(c)
  }
  get name() { return this.h.settings().name || 'My store' }
  get on() { return this.h.settings().places.length > 0 }

  private async open(c: PlaceConf): Promise<Place> {
    const p = readAddress(c.path) && !(this.h.env.platform === 'win32' && /^\\\\/.test(c.path)) ? new NetPlace(c, this.h.rc) : new FolderPlace(c, await isFar(c.path, this.h.env))
    this.places.set(c.id, p)
    return p
  }

  view(): OwnStoreView {
    return {
      name: this.name, looking: !!this.looking,
      places: this.h.settings().places.map((c) => { const a = this.places.get(c.id) instanceof NetPlace ? readAddress(c.path) : null, s = this.states.get(c.id); return { id: c.id, path: a ? shownAddress(a) : c.path, net: !!a, user: c.user, games: this.shelves[c.id]?.offers.length ?? 0, state: s?.state ?? 'ok', note: s?.note } }),
    }
  }

  // ------------------------------------------------------------ folders

  async addFolder(dir: string) {
    const s = this.h.settings(), win = this.h.env.platform === 'win32'
    if (s.places.some((p) => pathKey(p.path, win) === pathKey(dir, win))) return void (await this.look(true))
    if (!(await isDir(dir))) throw new Error('This folder isn’t there.')
    await this.keep({ id: newId(), path: path.normalize(dir) })
  }
  private async keep(c: PlaceConf) {
    const s = this.h.settings()
    await this.h.save({ ...s, places: [...s.places, c] })
    await this.open(c)
    await this.look(true)
  }

  /** Signs in to a server and lists the folders below an address. What is found out is only kept when the person says so. */
  async browse(address: string, user: string, password: string): Promise<{ address: string; folders: string[] }> {
    const { place, a } = await this.reach(address, user, password, 'look')
    if (!place) return { address: shownAddress(a), folders: (await list(shownAddress(a))).filter((e) => e.isDirectory()).map((e) => e.name) }
    return { address: shownAddress(a), folders: await place.folders('') }
  }
  private async reach(address: string, user: string, password: string, id: string): Promise<{ place?: NetPlace; a: NonNullable<ReturnType<typeof readAddress>> }> {
    const a = readAddress(address)
    if (!a) throw new Error('This isn’t an address. Write it like \\\\NAS\\Games, or like sftp://nas/games.')
    // Windows may know this drive already, with its password.
    if (this.h.env.platform === 'win32' && a.type === 'smb' && !user && !password && !a.port && a.dir && (await isDir(shownAddress(a)))) return { a }
    await signInto(this.h.rc, id, a, user || a.user || '', password)
    return { place: new NetPlace({ id, path: a.text }, this.h.rc), a }
  }
  async addNet(address: string, user: string, password: string) {
    const id = newId()
    const { place, a } = await this.reach(address, user, password, id)
    if (!place) return this.addFolder(shownAddress(a))
    if (a.type === 'smb' && !a.dir) { await signOutOf(this.h.rc, id); throw new Error('Choose one of the shared folders first.') }
    try { await place.folders('') } catch (e) { await signOutOf(this.h.rc, id); throw e }
    await signOutOf(this.h.rc, 'look')
    const same = this.h.settings().places.find((p) => p.path === a.text)
    if (same) { await this.forget(same.id) }
    await this.keep({ id, path: a.text, user: user || a.user || undefined })
  }
  private async forget(id: string) {
    const s = this.h.settings()
    await this.h.save({ ...s, places: s.places.filter((p) => p.id !== id) })
    this.places.delete(id)
    this.states.delete(id)
    delete this.shelves[id]
    await signOutOf(this.h.rc, id)
  }
  /** Takes a folder out of the store. Nothing in it is touched. */
  async remove(id: string) { await this.forget(id); await this.store(); this.h.changed() }
  async rename(name: string) { await this.h.save({ ...this.h.settings(), name: name || undefined }); this.h.changed() }

  // ------------------------------------------------------------ what is there

  private store() { return writeAtomic(this.h.file, JSON.stringify(this.shelves)) }

  /** Looks through all folders again. Without `now` only when the last time is a while ago. */
  look(now = false): Promise<void> {
    if (this.looking) return now ? this.looking.then(() => this.look(true)) : this.looking
    if (!now && Date.now() - this.last < 2 * 60_000) return Promise.resolve()
    this.last = Date.now()
    this.looking = (async () => {
      this.h.changed()
      await Promise.all(this.h.settings().places.map((c) => this.lookIn(c)))
      await this.store()
    })().finally(() => { this.looking = null; this.h.changed() })
    return this.looking
  }
  private async lookIn(c: PlaceConf) {
    const p = this.places.get(c.id) ?? (await this.open(c))
    this.states.set(c.id, { state: 'looking' })
    this.h.changed()
    try {
      const entries = await p.walk(), sizes = new Map(entries.map((e) => [e.path, e.size])), a = readAddress(c.path)
      let peeks = 0
      const offers = await findOffers(entries, {
        name: p instanceof NetPlace ? a!.dir.split('/').pop() || a!.host : path.basename(c.path) || this.name, known: this.h.known, linux: this.h.env.platform === 'linux',
        peek: async (f) => (peeks++ < 60 ? judge(await p.head(f, p.far ? 1_500_000 : 6_000_000), f, sizes.get(f) ?? 0) : undefined),
      })
      this.shelves[c.id] = { offers, at: Date.now() }
      this.states.set(c.id, { state: 'ok' })
    } catch (e) { this.states.set(c.id, { state: e instanceof Denied ? 'locked' : e instanceof Away ? 'away' : 'failed', note: errorText(e) }) }
    this.h.changed()
  }

  /** The same game can lie in several folders. A folder on this PC is quicker than a network drive. */
  private find(id: string): Here | undefined {
    let best: Here | undefined
    const rank = (p: Place) => (this.states.get(p.conf.id)?.state === 'ok' || !this.states.has(p.conf.id) ? 0 : 2) + (p.far ? 1 : 0)
    for (const [k, s] of Object.entries(this.shelves)) { const o = s.offers.find((x) => x.id === id), place = this.places.get(k); if (o && place && (!best || rank(place) < rank(best.place))) best = { ...o, place } }
    return best
  }
  private offer(id: string): Here { const o = this.find(id); if (!o) throw new Error('This game isn’t in your store’s folders any more.'); return o }
  private packOf(o: Offer, target: Target): Pack { const p = o[target] ?? o.windows ?? o.linux; if (!p) throw new Error('There is no installer for this game any more.'); return p }

  owned(): Owned[] {
    const ids = new Set(Object.entries(this.shelves).filter(([k]) => this.places.has(k)).flatMap(([, s]) => s.offers.map((o) => o.id))), linux = this.h.env.platform === 'linux'
    return [...ids].flatMap((id): Owned[] => {
      const o = this.find(id)
      if (!o || (!o.windows && !linux)) return []
      const mine = this.h.installed(id), p = this.packOf(o, mine?.target ?? 'windows')
      return [{ id, title: o.title, linux: !!o.linux || undefined, version: markOf(p) }]
    })
  }
  /** What the store's page shows about a game. */
  shelf(id: string): { size: number; at: number; more: number; far: boolean; away: boolean } | undefined {
    const o = this.find(id), p = o && (o.windows ?? o.linux)
    return p && { size: p.size, at: p.at, more: o.addons.length, far: o.place.far, away: ['away', 'locked', 'failed'].includes(this.states.get(o.place.conf.id)?.state ?? 'ok') }
  }
  targets(id: string): Target[] { const o = this.find(id); return o ? (['linux', 'windows'] as const).filter((t) => o[t] && (t === 'windows' || this.h.env.platform === 'linux')) : ['windows'] }

  // ------------------------------------------------------------ installing

  setPassword(id: string, p: string) { if (p) this.passwords.set(id, p); else this.passwords.delete(id) }

  async plan(id: string, target: Target): Promise<Plan> {
    const o = this.offer(id), pack = this.packOf(o, target), gone = this.states.get(o.place.conf.id), addons = o.addons.filter((x) => x.target === pack.target)
    if (gone && ['away', 'locked', 'failed'].includes(gone.state)) return { problem: gone.note ?? 'Your store’s folder isn’t connected right now.' }
    const parts = pack.kind === 'folder' ? await this.everything(o.place, pack) : pack.parts, size = parts.reduce((n, p) => n + p.size, 0)
    const out: Plan = { version: markOf(pack), rough: pack.kind !== 'folder', addons: addons.map((x) => ({ id: x.id, title: x.title, patch: x.patch, size: x.size })), download: o.place.far ? size : undefined }
    let game = pack.kind === 'folder' ? size : Math.round(size * 1.6)
    const file = o.place.local(pack.file)
    if (pack.kind === 'archive' && file && !o.place.far && !pack.discs) {
      // What is inside tells how much it will be, and whether it is locked.
      const inside = await Promise.race([this.h.seven.files(file, this.passwords.get(id)).catch((e) => e as Error), new Promise<null>((ok) => setTimeout(() => ok(null), 15_000))])
      if (inside instanceof PasswordNeeded) out.locked = true
      else if (Array.isArray(inside)) game = Math.max(inside.reduce((n, f) => n + f.size, 0), 1)
    }
    out.disk = game + (o.place.far ? size : 0)
    if (pack.kind !== 'folder' && pack.kind !== 'archive') out.setup = true
    return out
  }
  /** Lists only go so deep. A game that is copied as it is needs every file. */
  private async everything(place: Place, pack: Pack) { return pack.file && pack.parts.some((p) => p.path !== pack.file) ? (await place.walk(pack.file, 40)).map(({ path: p, size }) => ({ path: p, size })) : pack.parts }

  async work(w: Work): Promise<Own> {
    const o = this.offer(w.id), pack = this.packOf(o, w.target), dir = w.dir ?? path.join(w.base, folderFor(w.title)), at = path.join(dir, FETCHED), skip = new Set(w.more?.skip ?? [])
    const packs: Pack[] = [pack, ...o.addons.filter((x: AddOn) => x.target === pack.target && !skip.has(x.id))]
    w.tell({ folder: dir })
    const news = !(await isDir(dir)) || !(await list(dir)).some((e) => e.name !== FETCHED)
    if (!w.dir && !news && !(await exists(at))) throw new Error('There is a folder with this name already, and it has something in it. Pick another folder.')
    await sameVersion(at, packs.map(markOf).join('|'))
    // First everything comes to this PC, then it is set up. So a lost connection never leaves half a game.
    const want = await Promise.all(packs.map(async (p) => ({ p, parts: p.kind === 'folder' ? await this.everything(o.place, p) : p.parts }))), copies = want.filter((x) => o.place.far || x.p.kind === 'folder')
    const gauge = new Gauge(copies.reduce((n, x) => n + x.parts.reduce((k, p) => k + p.size, 0), 0), 0, w.tell), here = path.join(at, 'files')
    for (const { p, parts } of copies) for (const f of parts) { if (w.signal.aborted) throw new Error('stopped'); await o.place.copy(f.path, path.join(here, ...f.path.split('/')), { signal: w.signal, gauge, size: f.size }).catch((e) => { throw w.signal.aborted ? new Error('stopped') : o.place instanceof NetPlace && !(e instanceof Error) ? netError(e, 'The drive') : e }) }
    const fileOf = (p: Pack, rel: string) => (o.place.far || p.kind === 'folder' ? path.join(here, ...rel.split('/')) : o.place.local(rel)!)

    let landed = dir
    for (const [i, { p }] of want.entries()) {
      const to = await this.put(w, p, (rel) => fileOf(p, rel), landed, at, { first: !i, name: i ? (p as AddOn).title : w.title })
      if (!i) landed = to
    }
    await fs.rm(at, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 }).catch(() => {})
    const elsewhere = pathKey(landed, this.h.env.platform === 'win32') !== pathKey(dir, this.h.env.platform === 'win32')
    // The setup went to a folder of its own choice, so this one was only for the files on their way.
    if (elsewhere && !(await list(dir)).length) await fs.rmdir(dir).catch(() => {})
    if (!elsewhere) await fs.writeFile(path.join(dir, MARK), `${w.title}\n`).catch(() => {})
    return { store: 'mystore', id: w.id, dir: landed, target: pack.target, version: markOf(pack), elsewhere: elsewhere || undefined, ...(await startOf(landed, w.title, pack.target)) }
  }

  /** Puts one installer, archive or ready game into the game's folder. Returns where it ended up. */
  private async put(w: Work, p: Pack, file: (rel: string) => string, dir: string, at: string, o: { first: boolean; name: string }): Promise<string> {
    const stop = () => { if (w.signal.aborted) throw new Error('stopped') }, busy = (note: string) => w.tell({ note, share: undefined, speed: undefined, left: undefined, got: undefined })
    stop()
    if (p.kind === 'folder') {
      const single = p.parts.length === 1 && p.parts[0]!.path === p.file, from = file(p.file)
      if (single) { await fs.mkdir(dir, { recursive: true }); await fs.rename(from, path.join(dir, path.basename(from))); if (p.target === 'linux') await fs.chmod(path.join(dir, path.basename(from)), 0o755) } else await moveInto(await onlyFolder(from), dir)
      return dir
    }
    if (p.kind === 'setup') return this.setup(w, file(p.file), p.target, dir, o)

    const cleanup: (() => Promise<void>)[] = []
    try {
      const open = await this.openUp(w, (p.discs ?? [p.file]).map(file), at, cleanup)
      stop()
      if (open.setup) return await this.setup(w, open.setup, p.target, dir, o)
      busy('Moving it into place')
      if (open.ours) await moveInto(await onlyFolder(open.dir), dir); else await fs.cp(open.dir, dir, { recursive: true })
      return dir
    } finally { for (const c of cleanup.reverse()) await c().catch(() => {}) }
  }

  /** Opens archives and disc images, also one inside of another, until there is a setup or the game itself. */
  private async openUp(w: Work, files: string[], at: string, cleanup: (() => Promise<void>)[]): Promise<{ dir: string; setup?: string; ours: boolean }> {
    let todo = files
    for (let depth = 0; depth < 4; depth++) {
      let dir = '', ours = true
      for (const [n, f] of todo.entries()) {
        const image = /\.(bin|mdf|nrg|img|iso|udf)$/i.test(f), name = todo.length > 1 ? `Opening disc ${n + 1} of ${todo.length}` : 'Opening it'
        w.tell({ note: name, share: undefined, speed: undefined, left: undefined, got: undefined })
        const real = image ? await plainDisc(f, path.join(at, `disc-${depth}-${n}.iso`), (s) => w.tell({ note: name, share: s }), w.signal) : f
        if (real !== f) cleanup.push(() => fs.rm(real, { force: true }))
        const disc = todo.length === 1 && image ? await mountDisc(real, this.h.env) : null
        if (disc) { dir = disc.dir; ours = false; cleanup.push(disc.release); break }
        // All discs go into one folder. The setup finds what it would ask the next disc for.
        dir = path.join(at, `open-${depth}`)
        if (!n) await fs.rm(dir, { recursive: true, force: true })
        await this.unpack(w, real, dir)
      }
      if (w.signal.aborted) throw new Error('stopped')
      const inside = await walkFiles(dir), setups = rankSetups(inside).map((s) => s.path), first = setups[0]
      const setup = setups.find((s) => /(^|\/)(setup|install|autorun)[^/]*\.(exe|msi|sh)$/i.test(s)) ?? setups.find((s) => /\.msi$/i.test(s))
      if (setup && inside.filter((f) => /\.dll$/i.test(f.path) && !f.path.includes('/')).length < 8 && !inside.some((f) => /(^|\/)(UnityPlayer\.dll|[^/]+-Win64-Shipping\.exe)$/i.test(f.path))) return { dir, setup: path.join(dir, ...setup.split('/')), ours }
      if (first && inside.filter((f) => /\.(exe|msi)$/i.test(f.path)).length === 1 && (await setupKind(path.join(dir, ...first.split('/'))).catch(() => undefined))) return { dir, setup: path.join(dir, ...first.split('/')), ours }
      // Without a program there is another archive in it, or the game is made for Linux.
      const inner = inside.filter((f) => ARCHIVE.test(f.path) || /\.(bin|mdf|nrg)$/i.test(f.path) && f.path.split('/').length < 3).sort((a, b) => b.size - a.size)
      if (first || !inner.length || inner[0]!.size < inside.reduce((n, f) => n + f.size, 0) * 0.5 && !inner.some((f) => /\.(iso|part0*1\.rar)$/i.test(f.path))) return { dir, ours }
      const images = inner.filter((f) => /\.iso$/i.test(f.path)), one = inner.find((f) => /\.part0*1\.rar$|\.0*1$/i.test(f.path)) ?? inner[0]!
      todo = (images.length > 1 ? images.sort((a, b) => a.path.localeCompare(b.path)) : [one]).map((f) => path.join(dir, ...f.path.split('/')))
    }
    throw new Error('There is no game in this file.')
  }
  private async unpack(w: Work, file: string, dir: string) {
    const password = this.passwords.get(w.id), tell = (n: number) => w.tell({ note: 'Unpacking', share: n })
    try {
      if (/\.(tar|tgz|txz|tbz2|tar\.\w+)$/i.test(file)) await unpackAll(this.h.seven, file, dir, tell, w.signal)
      else await this.h.seven.unpack(file, dir, password, tell, w.signal)
    } catch (e) {
      if (w.signal.aborted) throw new Error('stopped')
      if (e instanceof PasswordNeeded) { this.passwords.delete(w.id); throw new Error(password ? 'That password didn’t work. Start the download again to give another one.' : 'This archive has a password. Start the download again and type it in.') }
      throw e
    }
  }

  /** Runs a setup: without questions where that works, and with its own windows where it doesn't. */
  private async setup(w: Work, file: string, target: Target, dir: string, o: { first: boolean; name: string }): Promise<string> {
    if (!(await isFile(file))) throw new Error('The setup program is gone.')
    const win = this.h.env.platform === 'win32', kind = await setupKind(file), quiet = w.more?.show ? undefined : quietArgs(kind, dir, win), what = o.first ? 'Setting up' : `Setting up ${o.name}`
    const seen = async () => { const e = await this.h.windows(w.game!); return e ? inventory(e) : [] }, before = await seen(), was = await weigh(dir), native = target === 'linux'
    const run = async (args: string[], silent: boolean) => {
      w.tell({ note: silent ? what : `Follow the window of the setup${o.first ? '' : ` for ${o.name}`}`, share: undefined, speed: undefined, left: undefined, got: undefined })
      const gone = new Promise<void>((ok) => w.signal.addEventListener('abort', () => ok(), { once: true }))
      await Promise.race([native ? shell(file, args) : this.h.run(w, file, args, silent), gone])
      if (w.signal.aborted) throw new Error('stopped')
    }
    const place = async (): Promise<string | undefined> => {
      if ((await weigh(dir)) !== was) return dir
      const old = new Map(before.map((e) => [e.key, e.dir])), fresh = (await seen()).filter((e) => old.get(e.key) !== e.dir && !/redist|runtime|directx|\.net|physx|webview/i.test(e.title))
      const near = (e: { title: string }) => Number(!(normTitle(e.title).includes(normTitle(w.title)) || normTitle(w.title).includes(normTitle(e.title))))
      return fresh.sort((a, b) => near(a) - near(b))[0]?.dir
    }
    if (quiet) {
      await run(quiet, true)
      const at = await place()
      if (at) return at
      // An add-on may only change a file or two, which looks like nothing.
      if (!o.first && kind === 'inno') return dir
    }
    await run(native ? [] : shownArgs(kind, dir, win), false)
    const at = await place()
    if (at) return at
    if (!o.first) return dir
    throw new Error('The setup ended, but the game isn’t where the launcher looked. Try again, or use “It’s on this PC already” on the game’s page if it is installed.')
  }

  /** Uninstalls with the game's own uninstaller, which also tidies up what Windows knows about it. */
  async uninstall(own: Own, run: (exe: string, args: string[]) => Promise<void>) {
    if (own.target !== 'windows') return
    const un = (await list(own.dir)).find((f) => f.isFile() && /^(unins\d+|uninst(all)?|uninstaller)\.exe$/i.test(f.name))
    if (!un) return
    const exe = path.join(own.dir, un.name), nsis = !/^unins\d/i.test(un.name)
    // NSIS copies itself elsewhere and returns at once, unless it is told where it is.
    await run(exe, nsis ? ['/S', `_?=${own.dir}`] : ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART']).catch(() => {})
  }
}

/** Linux: a setup made for it. */
const shell = (file: string, args: string[]) => new Promise<void>((ok, no) => { const p = spawn('sh', [file, ...args], { cwd: path.dirname(file), env: cleanEnv(), stdio: 'ignore' }); p.once('error', no); p.once('exit', () => ok()) })

/** Tells whether a setup did something to a folder: how many files, how large, and the newest of them. */
async function weigh(dir: string): Promise<string> {
  let n = 0, size = 0, at = 0
  const go = async (d: string, depth: number): Promise<void> => {
    for (const e of await list(d)) {
      if (e.name === FETCHED || /^unins\d+\.(dat|msg)$/i.test(e.name)) continue
      const p = path.join(d, e.name)
      if (e.isDirectory()) { if (depth < 5) await go(p, depth + 1); continue }
      const s = await fs.stat(p).catch(() => null)
      if (s) { n++; size += s.size; at = Math.max(at, s.mtimeMs) }
    }
  }
  await go(dir, 0)
  return `${n}/${size}/${n ? at : 0}`
}

