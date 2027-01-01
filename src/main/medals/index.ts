import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Game, Hears, MedalChoice, MedalSource } from '../../shared/types'
import { normTitle } from '../../shared/util'
import type { Cloud } from '../cloud/types'
import type { Env } from '../env'
import { isDir, list, readJson, readText, subdirs, writeAtomic } from '../fsx'
import { hourKey } from '../online/hours'
import type { Trophy } from '../online/types'
import type { Fetch } from '../saves/manifest'
import { searchSteam } from '../steamweb'
import { openChannel, type Channel } from './channel'
import { readCaught, SteamEars, type EarsHost, type Ended, type Open } from './ears'
import { GalaxyEars, type GalaxyEarsHost, type GalaxyOpen } from './galaxyears'
import type { GalaxyMedal } from './galaxy'
import { readGpd, readList, readPlayStation, readPs3Unlocks, readRex, readRexNames, readStandIn, type Medal, type Unlocks } from './read'

/** Where they lie in the cloud. No game's save folder starts with a line. */
const FOLDER = '_achievements', DAY = 86_400_000
const ICONS = 'https://cdn.steamstatic.com/steamcommunity/public/images/apps'

/** Which list a game has. "none": the person doesn't want one for it. "auto": the launcher looks for one again. */
interface Link { kind: 'steam' | 'retro' | 'file' | 'game' | 'none' | 'auto'; id: string; title?: string; at: number }
/** When it was changed, when it was unlocked (0: taken back), and whether the game said so. */
type Got = [changed: number, at: number, by: 'game' | 'hand']
interface Row { t: string; link?: Link; got?: Record<string, Record<string, Got>>; /** A list that isn't found anywhere else: from the game, or from a file. */ lists?: Record<string, Medal[]> }
interface DeviceFile { v: 1; device: { id: string; name: string }; games: Record<string, Row> }
type Which = Pick<Game, 'source' | 'sourceId' | 'title' | 'emu'>

export interface MedalList { items: Trophy[]; note?: string; page?: string; source: MedalSource; /** Can the launcher hear what the game tells Steam? */ hears?: Hears }
type Found = { file: string; kind: 'steam' | 'rex' | 'heard'; app: string }
export interface MedalHost {
  dir: string
  device: { id: string; name: string }
  fetch: Fetch
  env: Env
  changed(): void
  /** Look for a list by itself. */
  wanted(): boolean
  /** Recompiled games may report to the launcher. */
  recomps(): boolean
  /** Its number at Steam, if that is known. */
  steam(g: Game): string | undefined
  /** The Windows folders that a game sees. On Linux those in its prefix. */
  windows(g: Game): Promise<Env | null>
  emulator(g: Game): { id: string; at: string } | undefined
  retro: { on(): boolean; page(id: number): string; title(id: number): Promise<{ title: string; system?: string } | null>; trophies(id: number): Promise<Trophy[]> }
  /** For games that ask Steam for their achievements, and have no store. */
  ears: Omit<EarsHost, 'dir' | 'env'>
  /** For games that ask GOG Galaxy for them. */
  galaxy: Pick<GalaxyEarsHost, 'files' | 'token' | 'minutes'>
  /** Where a game runs in Proton. */
  prefix(g: Game): Promise<string | undefined>
  /** A game of the person's GOG account: its list, and what is new in it. */
  atGog(g: Game, items: Trophy[], id: string): void
  /** Something was unlocked in a running game. */
  unlocked(g: Game, t: Trophy, l: MedalList): void
}

/** "Fallout 3: Game of the Year Edition" and "Fallout 3" have the same achievements. */
const loose = (t: string) => normTitle(t.replace(/[™®©]/g, '').replace(/\((19|20)\d\d\)/g, ' ').replace(/[-–:,]?\s*\b(the\s+)?(game of the year|goty|definitive|complete|ultimate|gold|deluxe|digital deluxe|premium|standard|special|anniversary|enhanced|director[’']?s cut|platinum|legendary|collector[’']?s)\b(\s+edition)?|\bedition\b/gi, ' '))

/**
 * Achievements for games whose store has none, or that came without a store. The lists come from where the game has
 * them, what is unlocked stays with the launcher. Every PC writes a file of its own, like it does for the hours.
 */
export class Medals {
  private mine: DeviceFile
  private others = new Map<string, DeviceFile>()
  /** What was found by a game's name. Every PC looks for itself. */
  private looked: Record<string, { id: string; title?: string; at: number }> = {}
  private shares = new Map<string, number>()
  private cloud: Cloud | null = null
  private queue: Promise<unknown> = Promise.resolve()
  error?: string
  synced?: number
  readonly ears: SteamEars
  readonly galaxy: GalaxyEars

  constructor(private h: MedalHost) { this.mine = { v: 1, device: h.device, games: {} }; this.ears = new SteamEars({ ...h.ears, dir: path.join(h.dir, 'steam'), env: h.env })
    this.galaxy = new GalaxyEars({
      ...h.galaxy, dir: path.join(h.dir, 'gog'), env: h.env, fetch: h.fetch, on: h.ears.on, player: h.ears.player,
      names: async (g) => { const l = await this.find(g); return l?.source.kind === 'steam' || l?.source.kind === 'game' ? l.items.map((t) => ({ ...t, at: t.done ? t.at ?? 1000 : undefined })) : [] },
      mine: (g, key, at) => this.reported(g, key, at),
      theirs: (g, all, key) => h.atGog(g, atGog(all), key),
    })
  }
  private file(id: string) { return path.join(this.h.dir, `${id}.json`) }
  private get lookedFile() { return path.join(this.h.dir, 'lists', 'found.json') }

  async init() {
    for (const f of await list(this.h.dir)) {
      const j = f.name.endsWith('.json') ? await readJson<DeviceFile>(path.join(this.h.dir, f.name)) : null
      if (j?.v !== 1 || !j.games || !/^[\w-]+$/.test(j.device?.id ?? '')) continue
      if (j.device.id === this.h.device.id) this.mine = { ...j, device: this.h.device }; else this.others.set(j.device.id, j)
    }
    this.looked = (await readJson(this.lookedFile)) ?? {}
    await this.ears.init()
    await this.galaxy.init()
  }
  private save() { return writeAtomic(this.file(this.h.device.id), JSON.stringify(this.mine)) }
  private get all() { return [this.mine, ...this.others.values()] }
  get devices() { return this.all.filter((d) => d === this.mine || Object.keys(d.games).length).length }
  private row(g: Which) { return (this.mine.games[hourKey(g)] ??= { t: g.title }) }

  // ------------------------------------------------------------ what is known

  private link(g: Which): Link | undefined {
    const k = hourKey(g), l = this.all.flatMap((d) => d.games[k]?.link ?? []).sort((a, b) => b.at - a.at)[0]
    return l?.kind === 'auto' ? undefined : l
  }
  private own(g: Which, key: string): Medal[] | undefined { const k = hourKey(g); for (const d of this.all) { const l = d.games[k]?.lists?.[key]; if (l?.length) return l } return undefined }
  /** The newest word on each achievement, from all PCs. */
  private got(g: Which, key: string): Map<string, Got> {
    const k = hourKey(g), out = new Map<string, Got>()
    for (const d of this.all) for (const [id, x] of Object.entries(d.games[k]?.got?.[key] ?? {})) if ((out.get(id)?.[0] ?? -1) < x[0]) out.set(id, x)
    return out
  }
  /** Notes it, unless it is known already. */
  private note(g: Which, key: string, id: string, at: number, by: Got[2], now = Date.now()): boolean {
    const old = this.got(g, key).get(id)
    // What the person took back by hand stays taken back, until it is unlocked anew.
    if (at ? !!old?.[1] || (by === 'game' && !!old && old[0] >= now) : !old?.[1]) return false
    ;((this.row(g).got ??= {})[key] ??= {})[id] = [now, at, by]
    return true
  }

  // ------------------------------------------------------------ lists

  private async steamList(app: string): Promise<{ title?: string; items: Medal[] }> {
    const file = path.join(this.h.dir, 'lists', `steam-${app}.json`), have = await readJson<{ at: number; title?: string; items: Medal[] }>(file)
    if (have && Date.now() - have.at < 30 * DAY) return have
    try {
      const r = await this.h.fetch(`https://api.steampowered.com/IPlayerService/GetGameAchievements/v1/?appid=${app}&language=english`, { signal: AbortSignal.timeout(20_000) })
      if (!r.ok && r.status !== 400 && r.status !== 403) throw new Error(`Steam answered with an error (${r.status}).`)
      const rows: any[] = (r.ok ? ((await r.json().catch(() => null)) as any)?.response?.achievements : null) ?? []
      const icon = (x: unknown) => (typeof x === 'string' && x ? `${ICONS}/${app}/${x}` : undefined)
      const items = rows.map((a): Medal => ({ id: String(a.internal_name), name: a.localized_name || a.internal_name, about: a.localized_desc || undefined, icon: icon(a.icon), gray: icon(a.icon_gray), hidden: !!a.hidden || undefined, rarity: a.player_percent_unlocked ? Number(a.player_percent_unlocked) : undefined }))
      await writeAtomic(file, JSON.stringify({ at: Date.now(), title: have?.title, items }))
      return { title: have?.title, items }
    } catch (e) { if (have) return have; throw e instanceof Error && /^Steam/.test(e.message) ? e : new Error('Steam can’t be reached right now.') }
  }
  /** Finds the list by the game's number or name. Nothing found is remembered for two weeks. */
  private async look(g: Game): Promise<string | undefined> {
    const k = hourKey(g), old = this.looked[k], title = g.customTitle || g.recomp?.game || g.title
    if (old && Date.now() - old.at < (old.id ? 90 : 14) * DAY) return old.id || undefined
    const known = this.h.steam(g) ?? (await this.ears.asks(g))?.app
    let hit = known ? { id: known, title } : undefined
    if (!hit || !(await this.steamList(hit.id)).items.length) {
      const rows = await searchSteam(this.h.fetch, title), exact = rows.filter((x) => normTitle(x.title) === normTitle(title)), near = rows.filter((x) => loose(x.title) === loose(title) && !exact.includes(x))
      hit = undefined
      for (const x of [...exact, ...near].slice(0, 3)) if ((await this.steamList(x.id)).items.length) { hit = x; break }
    }
    this.looked[k] = { id: hit?.id ?? '', title: hit?.title, at: Date.now() }
    await writeAtomic(this.lookedFile, JSON.stringify(this.looked))
    return hit?.id
  }
  picked(g: Game) { return !!this.link(g) }
  get clouded() { return !!this.cloud }
  /** No need to ask the web: nothing was found lately, or the person wants none. */
  settled(g: Game) { const l = this.link(g), x = this.looked[hourKey(g)]; return !!l || (!!x && Date.now() - x.at < 14 * DAY) }

  /** The game's achievements with what is unlocked. Null: there are none. */
  async of(g: Game): Promise<MedalList | null> {
    const l = await this.find(g)
    return l && { ...l, hears: await this.hears(g) }
  }
  /** Who answers when the game asks for its achievements. */
  async hears(g: Game): Promise<Hears | undefined> {
    const gog = await this.galaxy.state(g).catch(() => undefined)
    if (gog) return { by: 'gog', now: gog }
    const steam = await this.ears.state(g).catch(() => undefined)
    return steam && { by: 'steam', now: steam }
  }
  /** The list of a game of the person's GOG account, as the game itself got it. */
  async atGog(g: Game): Promise<Trophy[]> {
    const info = (await list(g.installDir)).map((x) => x.name).find((n) => /^goggame-\d+\.info$/i.test(n)), client = info && (await readJson<{ clientId?: string }>(path.join(g.installDir, info)))?.clientId
    return client ? atGog(await this.galaxy.theirs(String(client))) : []
  }
  /** The game named an achievement, by the name that its makers use. */
  private async reported(g: Game, name: string, at: number) {
    const l = await this.find(g), plain = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, ''), same = l?.items.find((t) => t.id === name) ?? l?.items.find((t) => plain(t.id) === plain(name)), key = (l && this.keyOf(g, l.source)) || 'game', id = same?.id ?? name
    if (key === 'game' && !this.own(g, 'game')?.some((m) => m.id === id)) (this.row(g).lists ??= {}).game = [...(this.own(g, 'game') ?? []), { id, name: spoken(id) }]
    if (!this.note(g, key, id, at, 'game')) return
    await this.save()
    const now = await this.of(g), t = now?.items.find((x) => x.id === id)
    if (now && t) this.h.unlocked(g, t, now)
    this.soon()
  }
  private async find(g: Game): Promise<MedalList | null> {
    if (g.emu) { const e = await this.emulator(g).catch(() => null); if (e) return e }
    const link = this.link(g)
    if (link?.kind === 'none') return null
    if (link?.kind === 'retro') {
      if (!this.h.retro.on()) return null
      return { items: await this.h.retro.trophies(Number(link.id)), page: this.h.retro.page(Number(link.id)), source: { kind: 'retro', name: link.title ?? 'RetroAchievements', hand: false, picked: true } }
    }
    await this.fromFiles(g).catch(() => {})
    await this.told(g).catch(() => {})
    const made = this.own(g, 'game')
    if (made && !link) return this.show(g, 'game', made, { kind: 'game', name: 'The game’s own list', hand: false, picked: false })
    if (link?.kind === 'file') return this.show(g, `file:${link.id}`, this.own(g, `file:${link.id}`) ?? [], { kind: 'file', name: link.title ?? 'A list from a file', hand: true, picked: true })
    const app = link?.kind === 'steam' ? link.id : g.emu || !this.h.wanted() ? undefined : await this.look(g)
    if (!app) return null
    const l = await this.steamList(app), key = `steam:${app}`, more = [...this.got(g, key)].filter(([id, x]) => x[1] && x[2] === 'game' && !l.items.some((m) => m.id === id)).map(([id]): Medal => ({ id, name: spoken(id) }))
    // What a game reported counts, also when the list doesn't know it.
    return l.items.length || more.length ? this.show(g, key, [...l.items, ...more], { kind: 'steam', name: link?.title ?? this.looked[hourKey(g)]?.title ?? (g.customTitle || g.recomp?.game || g.title), hand: true, picked: !!link }) : null
  }
  /** The makers of a recompiled game can write its achievements into the file next to it. */
  private async told(g: Game): Promise<void> {
    if (g.emu || g.missing || !g.installDir || g.launch?.kind !== 'exe') return
    const text = await readText(path.join(g.installDir, 'recomplauncher.json'))
    if (!text || text.length > 3_000_000) return
    const items = readList(JSON.parse(text)), have = this.own(g, 'game') ?? [], now = [...items, ...have.filter((m) => !items.some((x) => x.id === m.id))]
    if (!items.length || JSON.stringify(now) === JSON.stringify(have)) return
    ;(this.row(g).lists ??= {}).game = now
    await this.save()
    this.soon()
  }
  private show(g: Which, key: string, medals: Medal[], source: MedalSource): MedalList {
    const got = this.got(g, key), auto = [...got.values()].some((x) => x[2] === 'game')
    return { source: { ...source, auto }, items: medals.map((m): Trophy => { const x = got.get(m.id), done = !!x?.[1]; return { id: m.id, name: m.name, about: m.about, icon: m.icon, gray: m.gray, rarity: m.rarity, points: m.points, done, at: done && x[1] > 1 ? x[1] : undefined, hidden: !!m.hidden && !done, share: done ? undefined : this.shares.get(`${hourKey(g)}/${key}/${m.id}`) } }) }
  }

  // ------------------------------------------------------------ what the person does

  /** Ticked off by hand, or taken back. */
  async tick(g: Game, id: string, on: boolean): Promise<void> {
    const l = await this.of(g), key = l && this.keyOf(g, l.source)
    if (!l?.source.hand || !key || !l.items.some((x) => x.id === id)) throw new Error('This list is kept somewhere else.')
    const now = Date.now()
    ;((this.row(g).got ??= {})[key] ??= {})[id] = [now, on ? now : 0, 'hand']
    await this.save()
    this.soon()
  }
  private keyOf(g: Which, s: MedalSource): string | undefined {
    const l = this.link(g)
    return s.kind === 'file' ? `file:${l?.id}` : s.kind === 'steam' ? `steam:${l?.kind === 'steam' ? l.id : this.looked[hourKey(g)]?.id}` : s.kind === 'game' ? 'game' : undefined
  }
  /** Lists that a game could have. Words can also be a link to a game's page at Steam or RetroAchievements. */
  async choices(g: Game, words?: string): Promise<MedalChoice[]> {
    const t = words?.trim() || g.customTitle || g.recomp?.game || g.title
    const ra = /retroachievements\.org\/game\/(\d+)/i.exec(t)?.[1], app = /steam(?:powered|community)\.com\/(?:app|stats)\/(\d+)/i.exec(t)?.[1]
    if (ra) {
      if (!this.h.retro.on()) throw new Error('Connect RetroAchievements in the settings first.')
      const x = await this.h.retro.title(Number(ra))
      return x ? [{ kind: 'retro', id: ra, title: x.title, note: ['RetroAchievements', x.system].filter(Boolean).join(', ') }] : []
    }
    const rows = app ? [{ id: app, title: `Steam game ${app}` }] : (await searchSteam(this.h.fetch, t)).slice(0, 8), out: MedalChoice[] = []
    for (const r of rows) { const n = (await this.steamList(r.id).catch(() => null))?.items.length; if (n) out.push({ kind: 'steam', id: r.id, title: r.title, note: `Steam, ${n} achievements` }) }
    if (this.own(g, 'game')) out.unshift({ kind: 'game', id: '', title: 'The game’s own list', note: 'Unlocked by the game itself' })
    return out
  }
  /** Undefined: look by itself again. */
  async pick(g: Game, c?: { kind: Exclude<Link['kind'], 'auto'>; id: string; title?: string }): Promise<void> {
    const r = this.row(g)
    if (c && !['steam', 'retro', 'file', 'game', 'none'].includes(c.kind)) throw new Error('Unknown list.')
    if (c && (c.kind === 'steam' || c.kind === 'retro') && !/^\d{1,10}$/.test(c.id)) throw new Error('Unknown list.')
    r.link = c ? { kind: c.kind, id: c.id, title: c.title?.slice(0, 200), at: Date.now() } : { kind: 'auto', id: '', at: Date.now() }
    if (!c) delete this.looked[hourKey(g)]
    await this.save()
    this.soon()
  }
  /** A list from a file on this PC. */
  async pickFile(g: Game, file: string): Promise<void> {
    const text = await readText(file)
    let items: Medal[] = []
    try { items = text && text.length < 5_000_000 ? readList(JSON.parse(text)) : [] } catch { /* said below */ }
    if (!items.length) throw new Error('There is no list of achievements in this file. It has to be a JSON file with an “id” and a “title” for each of them.')
    const id = createHash('sha256').update(JSON.stringify(items)).digest('hex').slice(0, 12)
    ;(this.row(g).lists ??= {})[`file:${id}`] = items
    await this.pick(g, { kind: 'file', id, title: path.basename(file) })
  }

  // ------------------------------------------------------------ what games and emulators write down

  /** Files with unlocked achievements next to the game, or in the folders that it sees. */
  private async sources(g: Game): Promise<Found[]> {
    if (g.emu || !g.installDir) return []
    const heard = this.ears.caught(g), out: Found[] = heard ? [{ ...heard, kind: 'heard' }] : [], w = await this.h.windows(g).catch(() => null), native = this.h.env.platform === 'linux' ? this.h.env.xdgData : undefined
    const apps = new Set<string>(), roots = new Set<string>()
    for (const dir of await within(g.installDir, 3)) {
      const id = async (f: string) => { const n = /^\s*(\d{2,10})\s*$/.exec((await readText(f)) ?? '')?.[1]; if (n && n !== '480') apps.add(n) }
      await id(path.join(dir, 'steam_appid.txt'))
      const conf = path.join(dir, 'steam_settings')
      if (await isDir(conf)) {
        await id(path.join(conf, 'steam_appid.txt'))
        const said = /^\s*local_save_path\s*=\s*(\S.*?)\s*$/m.exec((await readText(path.join(conf, 'configs.user.ini'))) ?? '')?.[1]
        if (said && !/^([a-z]:|[\\/])/i.test(said)) roots.add(path.resolve(dir, ...said.split(/[\\/]/)))
      }
      if (path.basename(dir).toLowerCase() === 'achievements') for (const f of await list(dir)) if (/^[0-9a-f]{8}\.toml$/i.test(f.name)) out.push({ file: path.join(dir, f.name), kind: 'rex', app: '' })
    }
    const known = this.h.steam(g)
    if (known) apps.add(known)
    for (const r of [w?.appData, native]) if (r) for (const n of ['GSE Saves', 'Goldberg SteamEmu Saves']) roots.add(path.join(r, n))
    for (const r of roots) for (const a of apps) out.push({ file: path.join(r, a, 'achievements.json'), kind: 'steam', app: a })
    return out
  }
  private async read(s: Found): Promise<Unlocks> { return s.kind === 'steam' ? readStandIn(await readJson(s.file)) : s.kind === 'heard' ? readCaught((await readText(s.file)) ?? '') : readRex((await readText(s.file)) ?? '') }

  /** Takes over what isn't known yet, and returns it. */
  private async fromFiles(g: Game, list?: Awaited<ReturnType<Medals['sources']>>): Promise<{ key: string; id: string }[]> {
    const fresh: { key: string; id: string }[] = []
    let named = false
    for (const s of list ?? (await this.sources(g))) {
      const got = await this.read(s), key = s.kind === 'rex' ? 'game' : `steam:${s.app}`
      if (s.kind === 'heard') for (const [id, share] of await this.ears.progress(g)) this.shares.set(`${hourKey(g)}/${key}/${id}`, share)
      if (!got.size) continue
      if (s.kind !== 'rex' && this.looked[hourKey(g)]?.id !== s.app && !this.link(g)) { this.looked[hourKey(g)] = { id: s.app, title: g.customTitle || g.title, at: Date.now() }; await writeAtomic(this.lookedFile, JSON.stringify(this.looked)) }
      if (s.kind === 'rex') named = await this.rexNames(g, path.dirname(path.dirname(s.file)), got) || named
      for (const [id, at] of got) if (this.note(g, key, id, at ?? Date.now(), 'game', at ?? 1)) fresh.push({ key, id })
    }
    if (fresh.length || named) { await this.save(); this.soon() }
    return fresh
  }
  /** The names lie next to some recompiled games. Without them the numbers have to do. */
  private async rexNames(g: Game, near: string, got: Unlocks): Promise<boolean> {
    const have = this.own(g, 'game') ?? []
    if ([...got.keys()].every((id) => have.some((m) => m.id === id))) return false
    let items = have
    for (const dir of [near, ...(await within(g.installDir, 3))]) { const l = readRexNames((await readText(path.join(dir, 'achievements.toml'))) ?? ''); if (l.length > items.length) items = l }
    items = [...items, ...[...got.keys()].filter((id) => !items.some((m) => m.id === id)).map((id) => ({ id, name: `Achievement ${id}` }))]
    ;(this.row(g).lists ??= {}).game = items
    return true
  }

  private async picture(b: Buffer | null): Promise<string | undefined> {
    if (!b || b.length > 2_000_000) return undefined
    const name = createHash('sha256').update(b).digest('hex').slice(0, 24), file = path.join(this.h.dir, 'icons', name)
    if (!(await fs.stat(file).catch(() => null))) await writeAtomic(file, b)
    return `art://medal/${name}`
  }
  icon(name: string) { return /^[0-9a-f]{24}$/.test(name) ? fs.readFile(path.join(this.h.dir, 'icons', name)).catch(() => null) : Promise.resolve(null) }

  /** Trophies and achievements that an emulator keeps itself: RPCS3, shadPS4 and Xenia. */
  private async emulator(g: Game): Promise<MedalList | null> {
    const e = this.h.emulator(g), title = g.customTitle || g.title
    if (!e || !g.emu) return null
    const source = (name: string): MedalSource => ({ kind: 'emulator', name, hand: false, picked: false, auto: true })
    if (e.id === 'rpcs3') {
      const hdd = await rpcs3Drive(e.at), sets = await subdirs(path.join(hdd, 'home', '00000001', 'trophy')), ids: string[] = []
      for (let d = g.emu.rom, i = 0; i < 4; i++, d = path.dirname(d)) for (const t of ['TROPDIR', 'PS3_GAME/TROPDIR']) for (const x of await subdirs(path.join(d, ...t.split('/')))) ids.push(path.basename(x))
      for (const dir of sets) {
        const l = readPlayStation((await readText(path.join(dir, 'TROPCONF.SFM'))) ?? '')
        if (!l.items.length || !(ids.includes(path.basename(dir)) || (!ids.length && sameGame(l.title, title)))) continue
        const got = readPs3Unlocks((await fs.readFile(path.join(dir, 'TROPUSR.DAT')).catch(() => null)) ?? Buffer.alloc(0))
        const items: Trophy[] = []
        for (const { grade, ...m } of l.items) items.push({ ...m, done: got.has(m.id), at: got.get(m.id), hidden: !!m.hidden && !got.has(m.id), icon: await this.picture(await fs.readFile(path.join(dir, `TROP${m.id.padStart(3, '0')}.PNG`)).catch(() => null)) })
        return { items, source: source('RPCS3') }
      }
    }
    if (e.id === 'shadps4') {
      const got = new Map<string, Unlocks>()
      for (const u of await subdirs(path.join(e.at, 'home'))) for (const f of await list(path.join(u, 'trophy'))) if (/\.xml$/i.test(f.name)) got.set(f.name.slice(0, -4), new Map(readPlayStation((await readText(path.join(u, 'trophy', f.name))) ?? '').items.filter((x) => x.done).map((x) => [x.id, x.at])))
      const old = g.emu.titleId ? path.join(e.at, 'game_data', g.emu.titleId, 'TrophyFiles') : ''
      for (const dir of [...(old ? await subdirs(old) : []), ...(await subdirs(path.join(e.at, 'trophy')))]) {
        const xml = path.join(dir, 'Xml'), l = readPlayStation((await readText(path.join(xml, 'TROP_01.XML'))) ?? (await readText(path.join(xml, 'TROP.XML'))) ?? '')
        if (!l.items.length || !(dir.startsWith(old || '\0') || sameGame(l.title, title))) continue
        const mine = got.get(path.basename(dir)) ?? new Map(readPlayStation((await readText(path.join(xml, 'TROP.XML'))) ?? '').items.filter((x) => x.done).map((x) => [x.id, x.at]))
        const items: Trophy[] = []
        for (const { grade, ...m } of l.items) items.push({ ...m, done: mine.has(m.id), at: mine.get(m.id), hidden: !!m.hidden && !mine.has(m.id), icon: await this.picture(await fs.readFile(path.join(dir, 'Icons', `TROP${m.id.padStart(3, '0')}.PNG`)).catch(() => null)) })
        return { items, source: source('shadPS4') }
      }
    }
    if (e.id === 'xenia') {
      const id = g.emu.titleId?.toUpperCase()
      for (const d of await subdirs(path.join(e.at, 'content'))) {
        const xuid = path.basename(d)
        if (!/^[0-9A-F]{16}$/i.test(xuid) || /^0+$/.test(xuid)) continue
        const at = path.join(d, 'FFFE07D1', '00010000', xuid)
        for (const f of await list(at)) {
          const n = /^([0-9A-F]{8})\.gpd$/i.exec(f.name)?.[1]?.toUpperCase()
          if (!n || n === 'FFFE07D1' || (id && n !== id)) continue
          const l = readGpd(await fs.readFile(path.join(at, f.name)).catch(() => Buffer.alloc(0)))
          if (!l?.items.length || (!id && !sameGame(l.title, title))) continue
          const items: Trophy[] = []
          for (const m of l.items) items.push({ ...m, icon: m.icon ? await this.picture(Buffer.from(m.icon.slice(m.icon.indexOf(',') + 1), 'base64')) : undefined })
          return { items, source: source('Xenia') }
        }
      }
    }
    return null
  }

  // ------------------------------------------------------------ while a game runs

  /** Follows a game. Call it right before the start; the game needs the variables it returns. */
  async watch(g: Game): Promise<Watch> {
    if (g.emu) return { env: {}, async stop() { return undefined } }
    const tell = async (key: string, id: string) => {
      const l = await this.of(g).catch(() => null), t = l?.items.find((x) => x.id === id)
      if (l && t && this.keyOf(g, l.source) === key) this.h.unlocked(g, t, l)
    }
    let channel: Channel | null = null, busy: Promise<unknown> = Promise.resolve()
    const later = (f: () => Promise<unknown>) => { busy = busy.then(f).catch(() => {}) }
    // A Windows program in Proton can't open a socket of Linux.
    if (this.h.recomps() && g.launch?.kind === 'exe' && !(this.h.env.platform === 'linux' && /\.(exe|bat|msi)$/i.test(g.launch.exe))) {
      const file = () => { const l = this.link(g); return l?.kind === 'file' ? { key: `file:${l.id}`, items: this.own(g, `file:${l.id}`) ?? [] } : undefined }
      channel = await openChannel({
        list: (items) => later(async () => { if (JSON.stringify(this.own(g, 'game')) !== JSON.stringify(items)) { (this.row(g).lists ??= {}).game = items; await this.save() } }),
        rules: () => { const f = file(), got = f && this.got(g, f.key); return f && { achievements: f.items.filter((m) => m.trigger && !got!.get(m.id)?.[1]).map((m) => ({ id: m.id, trigger: m.trigger! })), unlocked: [...got!].filter(([, x]) => x[1]).map(([id]) => id) } },
        got: (x, earlier) => later(async () => {
          const f = file(), m = f?.items.find((i) => (x.event !== undefined ? i.event === x.event : x.native !== undefined ? (i.native ?? i.id) === x.native : i.id === x.id))
          const key = f && m ? f.key : 'game', id = f && m ? m.id : x.native ?? x.event ?? x.id!
          if (key === 'game' && !this.own(g, 'game')?.some((i) => i.id === id)) (this.row(g).lists ??= {}).game = [...(this.own(g, 'game') ?? []), { id, name: x.event ? x.event.replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase()) : `Achievement ${id}` }]
          if (!this.note(g, key, id, Date.now(), 'game')) return
          await this.save()
          if (!earlier) await tell(key, id)
          this.soon()
        }),
        progress: (id, share) => { const f = file(); this.shares.set(`${hourKey(g)}/${f ? f.key : 'game'}/${id}`, share) },
      }).catch(() => null)
    }
    await this.fromFiles(g).catch(() => {}) // what was there before isn't news
    const open = await this.listen(g).catch((e): Open | null => { console.error('ears', e instanceof Error ? e.message : e); return null }), alone = !(await this.steamHas(g).catch(() => true))
    const gog = await this.galaxy.open(g, await this.h.prefix(g).catch(() => undefined)).catch((e): GalaxyOpen | null => { console.error('galaxy', e instanceof Error ? e.message : e); return null })
    let files: Found[] = [...(open ? [{ app: open.app, file: path.join(open.dir, 'unlocked.txt'), kind: 'heard' as const }] : []), ...(await this.sources(g).catch(() => [])).filter((x) => !open || x.kind !== 'heard')], over = false, round = 0
    const look = async () => { if (++round % 40 === 0 && !open) files = await this.sources(g).catch(() => files); for (const x of await this.fromFiles(g, files)) await tell(x.key, x.id) }
    const timer = setInterval(() => { if (!over) later(look) }, 1500)
    timer.unref?.()
    return {
      env: { ...(channel ? { RL_SESSION: channel.address } : {}), ...open?.env, ...gog?.env }, starter: open?.starter ?? (gog?.starter && (await this.ears.piece(gog.starter))),
      stop: async (minutes) => {
        over = true; clearInterval(timer)
        later(async () => { if (!open) files = await this.sources(g).catch(() => files); await look() })
        await busy; await channel?.close()
        const quit = await gog?.stop(minutes)
        return quit ?? this.ears.ended(g, open, minutes, alone && !(await this.steamHas(g).catch(() => true)))
      },
    }
  }
  /** Is Steam there, and counts this game itself? Without knowing the game's number that can't be told. */
  private async steamHas(g: Game) { if (!(await this.h.ears.steam())) return false; const app = this.appOf(g, (await this.ears.asks(g))?.app); return !app || this.h.ears.owned(app) }
  private appOf(g: Game, said?: string) { const l = this.link(g); return (l?.kind === 'steam' ? l.id : undefined) ?? said ?? this.h.steam(g) ?? (this.looked[hourKey(g)]?.id || undefined) }
  /** Gets everything ready to hear the game, when that is possible. */
  private async listen(g: Game): Promise<Open | null> {
    if ((await this.ears.state(g)) !== 'on') return null
    if (this.h.wanted() && !this.link(g)) await this.look(g).catch(() => {})
    const app = this.appOf(g, (await this.ears.asks(g))?.app)
    if (!app) return null
    return this.ears.open(g, app, (await this.steamList(app).catch(() => ({ items: [] }))).items, new Map([...this.got(g, `steam:${app}`)].filter(([, x]) => x[1]).map(([id, x]) => [id, x[1]])))
  }

  // ------------------------------------------------------------ the cloud

  setCloud(c: Cloud | null) { this.cloud = c; this.error = undefined; if (c) void this.sync() }
  private timer: NodeJS.Timeout | null = null
  /** Several ticks in a row are sent at once. */
  private soon() { if (this.timer || !this.cloud) return; this.timer = setTimeout(() => { this.timer = null; void this.sync() }, 5000); this.timer.unref?.() }

  sync(): Promise<void> {
    const go = async () => {
      const c = this.cloud
      if (!c) return
      try {
        const there = await c.list(FOLDER, false)
        let sent = ''
        for (const f of there) {
          const id = /^([\w-]+)\.json$/.exec(f.path)?.[1]
          if (!id) continue
          const tmp = path.join(this.h.dir, 'in', `${id}.json`)
          await c.download(`${FOLDER}/${id}.json`, tmp)
          const text = (await readText(tmp)) ?? '', j = await readJson<DeviceFile>(tmp)
          await fs.rm(tmp, { force: true })
          if (id === this.h.device.id) sent = text
          if (j?.v !== 1 || !j.games) continue
          if (id !== this.h.device.id) { this.others.set(id, j); await writeAtomic(this.file(id), JSON.stringify(j)); continue }
          this.mine = blend(this.mine, j) // after losing its data, the cloud still knows more
        }
        await this.save()
        let text = JSON.stringify(this.mine)
        if (text !== sent.trim() && (Object.keys(this.mine.games).length || sent)) {
          // Some clouds only notice a change when the size is another one.
          if (Buffer.byteLength(text) === there.find((f) => f.path === `${this.h.device.id}.json`)?.size) text += '\n'
          const out = path.join(this.h.dir, 'out', `${this.h.device.id}.json`)
          await writeAtomic(out, text)
          await c.upload(out, `${FOLDER}/${this.h.device.id}.json`)
        }
        this.error = undefined
        this.synced = Date.now()
      } catch (e) { this.error = e instanceof Error ? e.message : String(e) }
      this.h.changed()
    }
    const p = this.queue.then(go, go)
    this.queue = p
    return p
  }
  async idle() { if (this.timer) { clearTimeout(this.timer); this.timer = null; await this.sync() } await this.queue }
}

export interface Watch { env: Record<string, string>; /** Goes in front of the game in Proton. */ starter?: string; stop(minutes: number): Promise<Ended> }
/** "ACH_WIN_ONE_GAME" as words, when nobody knows its real name. */
const spoken = (id: string) => id.replace(/^(ach(ievement)?s?|trophy)[_\-. ]+/i, '').replace(/[_\-.]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim().toLowerCase().replace(/^./, (c) => c.toUpperCase()) || id

const atGog = (all: GalaxyMedal[]): Trophy[] => all.map((m) => ({ id: m.key, name: m.name || spoken(m.key), about: m.about || undefined, icon: m.icon || undefined, gray: m.gray || undefined, done: !!m.at, at: m.at, hidden: !m.visible && !m.at, rarity: m.rarity || undefined }))

const sameGame = (a: string | undefined, b: string) => !!a && (normTitle(a) === normTitle(b) || loose(a) === loose(b))

/** The newer word on everything counts. */
function blend(a: DeviceFile, b: DeviceFile): DeviceFile {
  const games = { ...a.games }
  for (const [k, r] of Object.entries(b.games)) {
    const m = games[k]
    if (!m) { games[k] = r; continue }
    const got: Row['got'] = { ...m.got }
    for (const [key, ids] of Object.entries(r.got ?? {})) { const mine = { ...got[key] }; for (const [id, x] of Object.entries(ids)) if ((mine[id]?.[0] ?? -1) < x[0]) mine[id] = x; got[key] = mine }
    games[k] = { ...m, link: (r.link?.at ?? 0) > (m.link?.at ?? 0) ? r.link : m.link, ...(Object.keys(got).length ? { got } : {}), ...(m.lists || r.lists ? { lists: { ...r.lists, ...m.lists } } : {}) }
  }
  return { ...a, games }
}

/** A folder with those below it. Never so many that a large game takes long. */
async function within(dir: string, depth: number, out: string[] = []): Promise<string[]> {
  out.push(dir)
  if (depth > 0) for (const d of await list(dir)) { if (out.length > 400) break; if (d.isDirectory() && !/^(\.|node_modules$|content$|data$|paks?$|movies?$|sound|audio|textures?|_commonredist$|redist)/i.test(d.name)) await within(path.join(dir, d.name), depth - 1, out) }
  return out
}

async function rpcs3Drive(at: string): Promise<string> {
  const said = /^\/dev_hdd0\/:\s*"?(.+?)"?\s*$/m.exec((await readText(path.join(at, 'config', 'vfs.yml'))) ?? (await readText(path.join(at, 'vfs.yml'))) ?? '')?.[1]
  return said && !said.startsWith('$(') ? said : path.join(at, 'dev_hdd0')
}
