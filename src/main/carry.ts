import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { cleanColors } from '../shared/colors'
import { CARD_PLACES } from '../shared/card'
import type { AccountId, BackupView, Game, Settings } from '../shared/types'
import type { Cloud } from './cloud/types'
import { isFile, readJson, writeAtomic } from './fsx'
import { hourKey } from './online/hours'
import type { Kept, TrophyCount, Trophies } from './online/trophies'

/**
 * What goes to the cloud besides saves, hours and the launcher's own achievements: settings, name and picture, the achievement lists and
 * points of all games, and artwork.
 *
 * Every file is named after its content and never changed, so a look at the list of names says what is new. No game's save folder starts
 * with a line, so these folders can stand next to them.
 */
const HOME = '_launcher', POINTS = '_points', ART = '_artwork'

// ------------------------------------------------------------ settings, and what a version makes of those of another one

const flag = (v: unknown) => typeof v === 'boolean', one = (...of: string[]) => (v: unknown) => typeof v === 'string' && of.includes(v)
/**
 * Settings that come along to another PC, with a check for each. A backup can be from an older or a newer version of the launcher: what isn't
 * in here any more is left out, what the backup doesn't have keeps its usual value, and a value that this version doesn't know is ignored.
 */
export const CARRIED: { [K in keyof Settings]?: (v: unknown) => boolean } = {
  theme: one('system', 'dark', 'light'), style: one('usual', 'aero', 'glass'), tint: (v) => typeof v === 'number' && v >= 0 && v <= 100, colors: (v) => !!v && typeof v === 'object',
  uploadAfterPlay: flag, fetchBeforePlay: flag, copies: flag, keep: (v) => typeof v === 'number' && v >= 1 && v <= 500, findSaves: flag,
  minimizeOnPlay: flag, closeToTray: flag, updateNotices: flag, updateAuto: flag, playButtons: flag, batteries: flag, padFullReports: flag, overGame: flag,
  padConfirm: one('auto', 'south', 'east'), padLook: (v) => typeof v === 'string' && /^[a-z0-9]{2,9}$/.test(v), padMaps: (v) => Array.isArray(v) && v.length <= 60 && v.every((x) => typeof x === 'string' && x.length < 2000 && /^[0-9a-f]{32},/i.test(x)),
  proton: (v) => typeof v === 'string' && /^latest:[\w-]+$/.test(v), umu: flag, modOffers: flag, modsMuted: (v) => Array.isArray(v) && v.length <= 200 && v.every((x) => typeof x === 'string' && x.length < 100),
  askInstall: flag, autoUpdateGames: flag, chat: flag, sharePlaying: flag, gamePass: flag, medals: flag, hear: flag, medalNotes: flag, medalSound: flag,
  medalPlace: (v) => (CARD_PLACES as readonly unknown[]).includes(v), recomps: flag, wow: (v) => !!v && typeof v === 'object' && ['region', 'realm', 'name'].every((k) => typeof (v as Record<string, unknown>)[k] === 'string'),
}
/** These belong to one PC, or have a place of their own in the backup. */
export const STAYS: (keyof Settings)[] = ['stores', 'askedStores', 'gameFolders', 'ownStore', 'openAtLogin', 'cloudFolder', 'startFullscreen', 'installDir', 'riotLocal', 'profileFrom', 'profileName', 'profilePicture', 'nameAsked']
/** Settings that got another name. Old backups have the old one. */
export const RENAMED: Record<string, keyof Settings> = {}

export function pack(s: Settings): Record<string, unknown> { return Object.fromEntries(Object.keys(CARRIED).filter((k) => s[k as keyof Settings] !== undefined).map((k) => [k, s[k as keyof Settings]])) }
/** What this version can use of a backup. Never throws, whatever is in there. */
export function fit(raw: unknown): Partial<Settings> {
  const out: Record<string, unknown> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [key, v] of Object.entries(raw)) {
    const k = Object.hasOwn(RENAMED, key) ? RENAMED[key]! : (key as keyof Settings), check = Object.hasOwn(CARRIED, k) ? CARRIED[k] : undefined
    try { if (check?.(v)) out[k] = k === 'colors' ? cleanColors(v) : v } catch { /* not like this */ }
  }
  return out
}

// ------------------------------------------------------------ the backup

interface SettingsFile { v: 1; app: string; at: number; device: { id: string; name: string }; settings: Record<string, unknown> }
interface ProfileFile { v: 1; at: number; name?: string; picture?: 'own' | 'none' | AccountId; file?: string }
export interface Saved { title: string; count: TrophyCount; list?: Kept }
interface PointsFile { v: 1; at: number; device: { id: string; name: string }; games: Record<string, Saved> }
interface Picture { name: string; chosen: boolean; at: number; hash: string }
type Kind = 'cover' | 'hero'
/** What this PC knows, so that not everything has to be read again at every start. */
interface Note { sent: { settings?: string; points?: string }; /** Hashes of the pictures here, by size and age. */ art: Record<string, { m: number; s: number; h: string; /** What it was when it was the same in the cloud. */ c?: string }>; /** The pictures in the cloud, for games that show up while there is no connection to look. */ there: string[] }

export interface CarryHost {
  dir: string
  device: { id: string; name: string }
  version: string
  settings(): Settings
  /** Usual settings, to see if somebody changed anything yet. */
  usual: Settings
  apply(p: Partial<Settings>): Promise<void>
  /** Name and picture, and when they were changed last. 0: never. */
  profile(): { at: number; name?: string; picture?: 'own' | 'none' | AccountId }
  setProfile(p: { at: number; name?: string; picture?: 'own' | 'none' | AccountId }, own?: Buffer): Promise<void>
  /** The person's own picture. */
  picture: string
  /** Is this a picture at all? */
  isPicture(b: Buffer): boolean
  trophies: Trophies
  games(): Iterable<Game>
  art: { file(id: string, kind: Kind): string; setCustom(g: Game, b: Buffer, kind: Kind): Promise<void> }
  /** A picture arrived for a game. */
  arrived(g: Game): void
  /** Pictures wait while a game runs. */
  busy(): boolean
  /** Space in the cloud, as far as it says. */
  free(): number | undefined
  changed(): void
  /** The person was asked about settings from another PC. */
  asked(): boolean
  setAsked(): Promise<void>
}

const short = (b: Buffer | string) => createHash('sha256').update(b).digest('hex').slice(0, 12)
/** A name for a game that every cloud accepts, and that people can still read. */
const folderOf = (key: string) => `${key.replace(/[^\w.-]+/g, '_').slice(0, 60)}-${short(key).slice(0, 6)}`
const pictureName = (kind: Kind, p: { chosen: boolean; at: number; hash: string }) => `${kind}-${p.chosen ? 'c' : 'a'}-${Math.round(p.at).toString(36)}-${p.hash}.img`
/** All in one folder: some clouds need a question for each folder, whenever the launcher looks what is there. */
const PICTURE = /^([^/]+)\.(cover|hero)-([ac])-([0-9a-z]+)-([0-9a-f]{12})\.img$/
const better = (a: Picture | undefined, b: Picture) => !a || (b.chosen !== a.chosen ? b.chosen : b.at > a.at)

export class Carry {
  private cloud: Cloud | null = null
  private note: Note = { sent: {}, art: {}, there: [] }
  private pcs = new Map<string, SettingsFile>()
  private queue: Promise<unknown> = Promise.resolve()
  private timer: NodeJS.Timeout | undefined
  private due = 0
  private before: Partial<Settings> | null = null
  private art: { done: number; total: number } | undefined
  private at?: number
  private error?: string
  private offered?: string
  constructor(private h: CarryHost) {}
  private get noteFile() { return path.join(this.h.dir, 'carry.json') }
  async init() {
    const j = await readJson<Note>(this.noteFile)
    if (j) this.note = { sent: j.sent ?? {}, art: j.art ?? {}, there: Array.isArray(j.there) ? j.there : [] }
    this.before = await readJson(path.join(this.h.dir, 'settings-before.json'))
  }
  private save() { return writeAtomic(this.noteFile, JSON.stringify(this.note)) }

  setCloud(c: Cloud | null, fresh = false) {
    this.cloud = c
    this.error = undefined
    if (fresh || !c) { this.note.sent = {}; this.note.there = []; this.pcs.clear(); this.offered = undefined; this.art = undefined }
    if (c) this.soon(1500)
  }
  /** Something changed. Several changes in a row go out together. */
  soon(ms = 20_000) {
    if (!this.cloud || (this.timer && this.due <= Date.now() + ms)) return
    clearTimeout(this.timer)
    this.due = Date.now() + ms
    this.timer = setTimeout(() => { this.timer = undefined; void this.sync() }, ms)
    this.timer.unref?.()
  }
  sync(pictures = true): Promise<void> {
    const p = this.queue.then(() => this.go(pictures))
    this.queue = p
    return p
  }
  /** Before the launcher closes: the small things still go out, pictures wait for the next time. */
  async idle() { const open = !!this.timer; clearTimeout(this.timer); this.timer = undefined; this.stopping = true; if (open) await this.sync(false); await this.queue }
  private stopping = false

  view(): BackupView {
    return {
      at: this.at, error: this.error, art: this.art, undo: !!this.before || undefined, offer: this.offered,
      pcs: [...this.pcs.values()].filter((p) => p.device.id !== this.h.device.id).sort((a, b) => b.at - a.at).map((p) => ({ id: p.device.id, name: p.device.name, at: p.at })),
    }
  }

  private async go(pictures: boolean) {
    const c = this.cloud
    if (!c) return
    try {
      const tmp = path.join(this.h.dir, 'tmp', 'carry')
      await fs.rm(tmp, { recursive: true, force: true })
      await fs.mkdir(tmp, { recursive: true })
      const there = await c.list(HOME, false)
      await this.settings(c, there.map((f) => f.path), tmp)
      await this.profile(c, there.map((f) => f.path), tmp)
      await this.points(c, tmp)
      this.at = Date.now()
      this.error = undefined
      this.h.changed()
      if (pictures) await this.pictures(c, tmp)
      await fs.rm(tmp, { recursive: true, force: true })
    } catch (e) { this.error = e instanceof Error ? e.message : String(e) }
    await this.save().catch(() => {})
    this.h.changed()
  }
  private async fetch(c: Cloud, from: string, tmp: string): Promise<Buffer> { const to = path.join(tmp, 'in'); await fs.rm(to, { force: true }); await c.download(from, to); return fs.readFile(to) }
  private async send(c: Cloud, b: Buffer | string, to: string, tmp: string) { const f = path.join(tmp, 'out'); await fs.writeFile(f, b); await c.upload(f, to) }

  // -------------------------------------------------- settings

  private async settings(c: Cloud, there: string[], tmp: string) {
    const me = this.h.device, mine: string[] = []
    for (const f of there) {
      const [, id, hash] = /^settings-([\w-]+)-([0-9a-f]{12})\.json$/.exec(f) ?? []
      if (!id) continue
      if (id === me.id) { mine.push(f); continue }
      const have = this.pcs.get(id)
      if (have && short(JSON.stringify(have)) === hash) continue
      const j = await this.fetch(c, `${HOME}/${f}`, tmp).then((b) => JSON.parse(b.toString()) as SettingsFile).catch(() => null)
      if (j?.v === 1 && j.device?.id && j.settings && (!have || j.at >= have.at)) this.pcs.set(id, j)
    }
    const s = pack(this.h.settings()), sum = short(JSON.stringify([s, me.name]))
    if (sum !== this.note.sent.settings || !mine.length) {
      const text = JSON.stringify({ v: 1, app: this.h.version, at: Date.now(), device: { id: me.id, name: me.name }, settings: s } satisfies SettingsFile), name = `settings-${me.id}-${short(text)}.json`
      await this.send(c, text, `${HOME}/${name}`, tmp)
      for (const f of mine) if (f !== name) await c.remove(`${HOME}/${f}`)
      this.note.sent.settings = sum
    }
    // A new launcher, and the person had one before: it asks once.
    const last = this.view().pcs[0]
    if (last && !this.h.asked() && !this.offered) { if (this.untouched()) this.offered = last.id; else await this.h.setAsked() }
  }
  private untouched() { return JSON.stringify(pack(this.h.settings())) === JSON.stringify(pack(this.h.usual)) }
  /** Takes over the settings of another PC. "back": what was before. Null: not now. */
  async use(id: string | null): Promise<number> {
    this.offered = undefined
    await this.h.setAsked()
    const from = id === 'back' ? this.before : id ? this.pcs.get(id)?.settings : null
    if (!from) { this.h.changed(); return 0 }
    const f = path.join(this.h.dir, 'settings-before.json'), good = fit(from)
    if (id === 'back') { this.before = null; await fs.rm(f, { force: true }) } else { this.before = pack(this.h.settings()) as Partial<Settings>; await writeAtomic(f, JSON.stringify(this.before)) }
    await this.h.apply(good)
    this.h.changed()
    this.soon()
    return Object.keys(good).length
  }

  // -------------------------------------------------- name and picture

  private async profile(c: Cloud, there: string[], tmp: string) {
    const all = there.flatMap((f) => { const m = /^profile-([0-9a-z]+)-[0-9a-f]{12}\.json$/.exec(f); return m ? [{ f, at: parseInt(m[1]!, 36) }] : [] }).sort((a, b) => b.at - a.at), last = all[0], here = this.h.profile()
    for (const last of all) {
      if (last.at <= here.at) break
      const p = await this.fetch(c, `${HOME}/${last.f}`, tmp).then((b) => JSON.parse(b.toString()) as ProfileFile).catch(() => null)
      if (p?.v !== 1) continue
      let own: Buffer | undefined
      if (p.picture === 'own' && p.file && /^picture-[0-9a-f]{12}\.img$/.test(p.file)) { own = await this.fetch(c, `${HOME}/${p.file}`, tmp).catch(() => undefined); if (own && (own.length > 8_000_000 || !this.h.isPicture(own))) own = undefined }
      await this.h.setProfile({ at: last.at, name: typeof p.name === 'string' ? [...p.name].slice(0, 32).join('') : undefined, picture: p.picture === 'own' && !own ? undefined : p.picture }, own)
      return
    }
    if (!here.at || (last && last.at === here.at)) return
    const own = here.picture === 'own' ? await fs.readFile(this.h.picture).catch(() => null) : null, file = own ? `picture-${short(own)}.img` : undefined
    if (own && !there.includes(file!)) await this.send(c, own, `${HOME}/${file}`, tmp)
    const text = JSON.stringify({ v: 1, ...here, file } satisfies ProfileFile)
    await this.send(c, text, `${HOME}/profile-${here.at.toString(36)}-${short(text)}.json`, tmp)
    for (const x of all) await c.remove(`${HOME}/${x.f}`)
    for (const f of there) if (/^picture-/.test(f) && f !== file) await c.remove(`${HOME}/${f}`)
  }

  // -------------------------------------------------- achievements and their points

  private async points(c: Cloud, tmp: string) {
    const t = this.h.trophies, titles = new Map([...this.h.games()].map((g) => [hourKey(g), g.customTitle || g.title])), mine: string[] = []
    for (const { path: f } of await c.list(POINTS, false)) {
      const [, id] = /^([\w-]+)-[0-9a-f]{12}\.gz$/.exec(f) ?? []
      if (!id) continue
      if (id === this.h.device.id) { mine.push(f); continue }
      if (t.knows(f)) continue
      const j = await this.fetch(c, `${POINTS}/${f}`, tmp).then((b) => JSON.parse(gunzipSync(b).toString()) as PointsFile).catch(() => null)
      if (j?.v === 1 && j.games) await t.takeFrom(id, f, j.games)
    }
    await t.adopt([...this.h.games()].map((g) => ({ id: g.id, key: hourKey(g) })))
    const games = await t.all((key) => titles.get(key)), text = JSON.stringify(games), sum = short(text)
    if (!Object.keys(games).length || (sum === this.note.sent.points && mine.length)) return
    const b = gzipSync(JSON.stringify({ v: 1, at: Date.now(), device: { id: this.h.device.id, name: this.h.device.name }, games } satisfies PointsFile)), name = `${this.h.device.id}-${sum}.gz`
    await this.send(c, b, `${POINTS}/${name}`, tmp)
    for (const f of mine) if (f !== name) await c.remove(`${POINTS}/${f}`)
    this.note.sent.points = sum
  }

  // -------------------------------------------------- artwork

  private sorted?: { of: string[]; out: Map<string, Picture> }
  private get shelf(): Map<string, Picture> {
    if (this.sorted?.of === this.note.there) return this.sorted.out
    const out = new Map<string, Picture>()
    this.sorted = { of: this.note.there, out }
    for (const f of this.note.there) {
      const m = PICTURE.exec(f)
      if (!m) continue
      const k = `${m[1]}.${m[2]}`, p: Picture = { name: f, chosen: m[3] === 'c', at: parseInt(m[4]!, 36), hash: m[5]! }
      if (better(out.get(k), p)) out.set(k, p)
    }
    return out
  }
  /** For a game that just showed up: its picture from the backup, before anything from the internet. */
  async saved(g: Game, kind: Kind): Promise<{ data: Buffer; chosen: boolean; at: number } | null> {
    const c = this.cloud, p = this.shelf.get(`${folderOf(hourKey(g))}.${kind}`)
    if (!c || !p) return null
    const tmp = path.join(this.h.dir, 'tmp', `art-${short(g.id + kind)}`)
    try { const data = await this.fetch(c, `${ART}/${p.name}`, tmp); return this.h.isPicture(data) ? { data, chosen: p.chosen, at: p.at } : null } catch { return null } finally { await fs.rm(tmp, { recursive: true, force: true }).catch(() => {}) }
  }

  private async pictures(c: Cloud, tmp: string) {
    this.note.there = (await c.list(ART, false)).map((f) => f.path).filter((f) => PICTURE.test(f))
    const shelf = this.shelf, jobs: (() => Promise<void>)[] = []
    let sending = 0
    for (const g of this.h.games()) for (const kind of ['cover', 'hero'] as const) {
      const chosen = !!(kind === 'cover' ? g.customCover : g.customHero), file = this.h.art.file(g.id, kind)
      // Games that somebody only owns get theirs from the store again. Thousands of them would fill a small cloud.
      if (g.missing && !chosen) continue
      const s = await fs.stat(file).catch(() => null)
      if (!s?.size || s.size > 25_000_000) continue
      const id = `${g.id}/${kind}`, known = this.note.art[id], hash = known?.m === Math.round(s.mtimeMs) && known.s === s.size ? known.h : short(await fs.readFile(file))
      const mine = (this.note.art[id] = { m: Math.round(s.mtimeMs), s: s.size, h: hash, c: known?.c })
      const place = `${folderOf(hourKey(g))}.${kind}`, there = shelf.get(place), here: Picture = { name: '', chosen, at: Math.round((g[kind] ?? 0) > 1 ? g[kind]! : s.mtimeMs), hash }
      if (there?.hash === hash && (there.chosen || !chosen)) { mine.c = hash; continue }
      // The one in the cloud comes first, unless the person picked another one here, or it was changed here since both were the same.
      if (there && !(chosen && better(there, here)) && !(mine.c === there.hash && !there.chosen)) {
        jobs.push(async () => { const b = await this.fetch(c, `${ART}/${there.name}`, path.join(tmp, short(id))); if (!this.h.isPicture(b)) return; await this.h.art.setCustom(g, b, kind); g[kind] = there.at; if (kind === 'cover') g.customCover = there.chosen || undefined; else g.customHero = there.chosen || undefined; mine.c = there.hash; this.h.arrived(g) })
        continue
      }
      sending += s.size
      jobs.push(async () => {
        const name = `${folderOf(hourKey(g))}.${pictureName(kind, here)}`
        await c.upload(file, `${ART}/${name}`)
        for (const f of this.note.there.filter((f) => f.startsWith(`${place}-`) && f !== name)) await c.remove(`${ART}/${f}`)
        this.note.there = [...this.note.there.filter((f) => !f.startsWith(`${place}-`)), name]
        mine.c = hash
      })
    }
    const free = this.h.free()
    // Saves matter more than pictures.
    if (sending && free !== undefined && free < sending + 200_000_000) throw new Error('There isn’t enough space in your cloud for the artwork. Everything else is backed up.')
    this.art = { done: 0, total: jobs.length }
    const next = async () => {
      for (let j; !this.stopping && this.cloud === c && (j = jobs.shift()); ) {
        while (this.h.busy() && !this.stopping) await new Promise((r) => setTimeout(r, 2000))
        if (this.stopping) return
        await j()
        this.art = { ...this.art!, done: this.art!.done + 1 }
        if (this.art.done % 5 === 0) { this.h.changed(); await this.save().catch(() => {}) }
      }
    }
    await Promise.all([next(), next(), next()])
    this.art = { done: this.note.there.length, total: this.note.there.length }
    for (const id of Object.keys(this.note.art)) if (!(await isFile(this.h.art.file(id.slice(0, id.lastIndexOf('/')), id.slice(id.lastIndexOf('/') + 1) as Kind)))) delete this.note.art[id]
  }
}
