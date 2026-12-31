import fs from 'node:fs/promises'
import path from 'node:path'
import type { AccountId, AccountView, FriendView, Game, InstallPlan, LaunchSpec, MeView, ProfileView, Settings, StoreId, TrophyFrom, Hears, TrophyList, TrophyPage } from '../../shared/types'
import { errorText, normTitle } from '../../shared/util'
import type { SevenZip } from '../archives'
import type { Env } from '../env'
import { steamRoot } from '../stores/steam'
import { exists, isDir, isFile, isInside, list, pathKey, readJson, writeAtomic } from '../fsx'
import { toWine } from '../parts'
import type { Library } from '../library'
import { Retro } from '../retro'
import type { Fetch } from '../saves/manifest'
import { rockstar as rockstarStore, uninstallEntries } from '../stores/windows'
import { Amazon } from './amazon'
import { Agent, BattleNet, BNET_PARTITION, here, launchCode } from './battlenet'
import { Downloads, freeSpace, HandedOver, YourTurn, type Job } from './downloads'
import { Ea, EA_PARTITION, folderName } from './ea'
import { Epic } from './epic'
import { EpicStatus } from './epicstatus'
import { GameJolt, JOLT_PARTITION } from './gamejolt'
import { Gog } from './gog'
import { Itch } from './itch'
import { fetchHelper, findHelper, HELPERS, isHelper, type HelperId } from './helpers'
import { wowTrophies } from './wow'
import { hourKey, Hours } from './hours'
import { elevated, forgetInWindows, forgetSetup, setupScript, setUpOnce } from './setup'
import { FETCHED, SetupOnly } from './place'
import { askLocal, PRODUCTS, Riot, riotArgs, riotClient, riotInstalled, RIOT_SIGNER } from './riot'
import { ROCKSTAR_PARTITION, Rockstar, TITLES } from './rockstar'
import { Depot, MARK, type DepotHost } from '../depot/depot'
import { startOf } from './start'
import { startsOf } from '../lnk'
import { Steam, STEAM_PARTITION } from './steam'
import { SteamClient } from './steamclient'
import { Tool } from './tool'
import { Trophies } from './trophies'
import { Medals, type MedalHost, type MedalList } from '../medals'
import type { AskSignIn, Friend, Meterable, Own, Plan, Target, Trophy, Work } from './types'
import { Ubisoft } from './ubisoft'
import { Vault } from './vault'
import { HttpError, SignInOver } from './web'
import { APPS, Chats, PAGES, type Line, type Talk } from './chat'
import { EpicChat } from './epicchat'
import { RiotChat } from './riotchat'
import { joinLink, SteamChat } from './steamchat'
import { XboxChat } from './xboxchat'
import { inviteText } from '../../shared/invite'
import { Xbox } from './xbox'
import { Zoom } from './zoom'

type ShopId = Exclude<AccountId, 'retro'>
const SHOPS: ShopId[] = ['steam', 'epic', 'gog', 'ea', 'ubisoft', 'battlenet', 'xbox', 'rockstar', 'riot', 'amazon', 'itch', 'zoom', 'gamejolt']
/** These need no account here: their own app on this PC has it. */
const BY_APP: AccountId[] = ['rockstar', 'riot']
type TrophyShop = 'steam' | 'epic' | 'gog' | 'ea' | 'ubisoft' | 'xbox' | 'gamejolt'
const TROPHY_SHOPS: ShopId[] = ['steam', 'epic', 'gog', 'ea', 'ubisoft', 'battlenet', 'xbox', 'rockstar', 'riot', 'gamejolt']
/** Everybody who has a list of friends that the launcher can read, and how often it asks, in minutes. */
const FRIENDS = { steam: 1, epic: 1, gog: 1, xbox: 1, retro: 1, riot: 1, gamejolt: 1, ubisoft: 2, ea: 30, rockstar: 30 } as const
const HOUR = 3600_000

export interface OnlineHost {
  dir: string
  pcDir: string
  env: Env
  library: Library
  seven: SevenZip
  secret: string
  device: { id: string; name: string }
  fetch: Fetch
  /** Fetches with the cookies of a sign-in window. */
  pageFetch(partition: string): Fetch
  /** What a store's page noted under a name. */
  cookie(partition: string, url: string, name: string): Promise<string | undefined>
  ask: AskSignIn
  /** Makes a sign-in window's cookies last until the person signs out. */
  keep(partition: string): Promise<void>
  /** Linux: a store's app and its games share one prefix, so the person signs in to it only once. */
  shared?: {
    prefix(store: StoreId): string
    /** The prefix as it is now. Nothing, when it wasn't made yet. */
    env(store: StoreId): Promise<Env | null>
    /** Runs a program in it, and makes it first when needed. */
    run(store: StoreId, exe: string, args: string[], wait: boolean): Promise<void>
  }
  /** Linux: runs Windows setups in a game's own prefix, and waits for them. */
  inPrefix?(game: string, exe: string, args: string[], note: (s: string) => void): Promise<void>
  /** The person's own store. */
  depot: Pick<DepotHost, 'rc' | 'known' | 'settings' | 'save' | 'windows'>
  /** Linux: installs what a game needs and doesn't have yet. */
  parts?(g: Game, note: (s: string) => void): Promise<void>
  /** Achievements that the launcher keeps itself. */
  medals: Pick<MedalHost, 'steam' | 'windows' | 'emulator' | 'ears' | 'prefix'> & { galaxy: string }
  /** Something was unlocked in the running game. */
  medal(g: Game, t: Trophy): void
  /** Puts a setup program on the launcher's list of installers. */
  installer(file: string, title: string): Promise<void>
  openUrl(url: string): Promise<void>
  /** Linux: folders for games on other drives, such as an SD card. */
  drives?(): Promise<string[]>
  /** Forgets a sign-in window's cookies. */
  forget(partition: string): Promise<void>
  tool(folder: string, name: string): string
  worker: string
  wasm: string
  settings(): Settings
  saveSettings(): Promise<void>
  defaultFolder: string
  visible(): boolean
  /** The person is looking at the launcher, not at a game or another program. */
  inFront(): boolean
  /** This conversation has something new. */
  chat(friend: string): void
  /** Somebody wrote. */
  notify(f: FriendView, text: string): void
  changed(): void
  toast(kind: 'info' | 'good' | 'bad', text: string): void
  rescan(): Promise<void>
  /** A game is ready: get its artwork and look for mods. */
  arrived(g?: Game): void
}

interface Account { status: AccountView['status']; message?: string; games?: number; at?: number }

/** Accounts, friends, achievements, hours and downloads. */
export class Online {
  readonly vault: Vault
  readonly steam: Steam
  readonly epic: Epic
  readonly gog: Gog
  readonly amazon: Amazon
  readonly ea: Ea
  readonly ubisoft: Ubisoft
  readonly battlenet: BattleNet
  readonly xbox: Xbox
  readonly zoom: Zoom
  readonly gamejolt: GameJolt
  readonly itch: Itch
  readonly rockstar: Rockstar
  readonly riot: Riot
  readonly retro: Retro
  readonly client: SteamClient
  readonly hours: Hours
  readonly trophies: Trophies
  readonly medals: Medals
  readonly downloads: Downloads
  readonly depot: Depot
  readonly chats: Chats
  private steamChat: SteamChat
  private epicChat: EpicChat
  private xboxChat: XboxChat
  private riotChat: RiotChat
  private epicStatus: EpicStatus
  private accounts = Object.fromEntries([...SHOPS, 'retro'].map((id) => [id, { status: 'off' }])) as Record<AccountId, Account>
  /** The Xbox app and its games only exist on Windows. */
  private shops: ShopId[]
  friends: FriendView[] = []
  private friendsBy = new Map<AccountId, Friend[]>()
  private playing: { id: string; title: string; since: number; ref?: string; store?: AccountId } | null = null
  private timer: NodeJS.Timeout | undefined
  private polled = 0
  private presented = 0
  private plans = new Map<string, { at: number; plan: Promise<Plan> }>()
  private unsent: { store: 'epic' | 'gog'; id: string; from: number; to: number }[] = []
  private stopped = false

  constructor(private h: OnlineHost) {
    const f = h.fetch, stores = path.join(h.dir, 'stores'), pc = path.join(h.pcDir, 'stores')
    this.shops = SHOPS.filter((s) => (s !== 'xbox' && s !== 'riot') || h.env.platform === 'win32')
    this.vault = new Vault(path.join(h.pcDir, 'accounts.bin'), h.secret)
    this.steam = new Steam(this.vault, f, h.pageFetch(STEAM_PARTITION))
    const legendary = path.join(stores, 'legendary'), gogdl = path.join(stores, 'gogdl'), nile = path.join(h.pcDir, 'stores', 'nile')
    this.epic = new Epic(this.vault, f, new Tool(h.tool('legendary', 'legendary'), 'legendary', { LEGENDARY_CONFIG_PATH: legendary }), legendary)
    this.gog = new Gog(this.vault, f, new Tool(h.tool('gogdl', 'gogdl'), 'gogdl', { GOGDL_CONFIG_PATH: gogdl }), gogdl)
    this.amazon = new Amazon(this.vault, new Tool(h.tool('nile', 'nile'), 'nile', { NILE_CONFIG_PATH: nile }), nile)
    this.ea = new Ea(this.vault, f, h.pageFetch(EA_PARTITION), () => h.keep(EA_PARTITION), path.join(pc, 'ea'))
    this.ubisoft = new Ubisoft(this.vault, f, path.join(pc, 'ubisoft'), async () => (h.env.platform === 'win32' ? findHelper('ubisoft', h.env).then((x) => x && path.dirname(x)) : 'C:\\Program Files (x86)\\Ubisoft\\Ubisoft Game Launcher'))
    this.battlenet = new BattleNet(this.vault, h.pageFetch(BNET_PARTITION), () => h.keep(BNET_PARTITION))
    this.xbox = new Xbox(this.vault, f, h.env, { elevated: (t) => elevated(t, h.pcDir, h.env) })
    this.zoom = new Zoom(this.vault, f, h.seven, (w, files, dir, quiet) => this.runSetups(w, files, dir, quiet))
    this.gamejolt = new GameJolt(this.vault, f, h.pageFetch(JOLT_PARTITION), () => h.keep(JOLT_PARTITION), h.seven, path.join(h.dir, 'stores', 'gamejolt'), (url, name) => h.cookie(JOLT_PARTITION, url, name), () => { const now = this.gamejolt.present; if (now && this.has('gamejolt')) { this.friendsBy.set('gamejolt', now); this.mixFriends() } }, { heard: (x, l) => this.gridEars?.heard?.(x, l), waiting: (x, n) => this.gridEars?.waiting?.(x, n) })
    this.itch = new Itch(this.vault, f, h.seven, path.join(h.dir, 'stores', 'itch'))
    this.rockstar = new Rockstar(this.vault, () => this.ground('rockstar'), h.pageFetch(ROCKSTAR_PARTITION), (url, name) => h.cookie(ROCKSTAR_PARTITION, url, name), () => h.keep(ROCKSTAR_PARTITION))
    this.riot = new Riot(this.vault, h.env)
    this.retro = new Retro(this.vault, f, { dir: path.join(h.dir, 'retro'), worker: h.worker, wasm: h.wasm, seven: h.seven })
    this.client = new SteamClient(h.env)
    this.hours = new Hours(path.join(h.dir, 'hours'), h.device, h.changed, () => this.games.values())
    this.trophies = new Trophies(path.join(h.dir, 'trophies'))
    this.medals = new Medals({
      ...h.medals, dir: path.join(h.dir, 'medals'), device: h.device, fetch: f, env: h.env, changed: h.changed, wanted: () => h.settings().medals, recomps: () => h.settings().recomps,
      galaxy: { files: h.medals.galaxy, minutes: (g) => this.minutes(g).minutes, token: (client, secret) => this.gog.forGame(client, secret) },
      atGog: (g, items, id) => void this.took(g, { from: 'gog', items }, [id]).catch(() => {}),
      retro: { on: () => this.has('retro'), page: (id) => this.retro.page(id), title: (id) => this.retro.about(id), trophies: (id) => this.retro.trophies(id) },
      unlocked: (g, t, l) => void this.took(g, this.asOwn(g, l), [t.id]),
    })
    this.epicStatus = new EpicStatus(() => this.epic.key(), () => this.mixFriends())
    const ears = (from: AccountId) => ({ heard: (friend: string, l: Line) => this.chats.heard(from, friend, l), waiting: (friend: string, unread: number, at = Date.now(), hint?: string) => this.chats.waiting(from, friend, unread, at, hint) })
    this.chats = new Chats({
      talk: (from) => this.talk(from), trouble: (from) => this.trouble(from), friend: (id) => this.friends.find((x) => x.id === id), changed: h.changed, tell: (id) => h.chat(id), notify: h.notify, inFront: h.inFront,
      gameOf: (from, ref, title) => { const g = (ref && this.games.get(`${from}:${ref}`)) || (title && [...this.games.values()].find((x) => !x.emu && normTitle(x.title) === normTitle(title))) || undefined; return g && { id: g.id, title: g.customTitle || g.title } },
    })
    const steamGame = (app: string) => { const g = this.games.get(`steam:${app}`); return g?.customTitle || g?.title || this.friendsBy.get('steam')?.find((x) => x.ref === app)?.game }
    this.steamChat = new SteamChat({ ...ears('steam'), key: () => this.steam.chatKey(), servers: () => this.steam.chatServers(), presence: () => this.steam.presence(), typing: (friend) => this.chats.typing('steam', friend), moved: () => this.mixSoon(), title: steamGame, changed: () => this.chatMoved('steam') })
    this.epicChat = new EpicChat(f, { heard: ears('epic').heard, code: () => this.epic.code(), key: () => this.epic.key(), changed: () => this.chatMoved('epic') })
    this.xboxChat = new XboxChat(this.xbox.chat, () => this.xbox.xid, ears('xbox'))
    this.riotChat = new RiotChat(h.env, askLocal, ears('riot'))
    this.gridEars = ears('gamejolt')
    this.depot = new Depot({
      ...h.depot, env: h.env, file: path.join(h.dir, 'own-store.json'), seven: h.seven, changed: () => { if (!this.stopped) this.stockUp() }, installed: (id) => { const g = this.games.get(`mystore:${id}`); return g && !g.missing ? g.own : undefined },
      run: (w, file, args, quiet) => this.runSetup(w, file, args, quiet),
    })
    this.downloads = new Downloads({
      file: path.join(h.pcDir, 'downloads.json'), changed: h.changed,
      work: (j, signal, tell) => this.work(j, signal, tell), finished: (j, r) => this.finished(j, r), dropped: (j) => this.dropped(j), paused: (j) => (j.store === 'steam' ? this.client.pause() : j.store === 'xbox' ? this.xbox.pause(j.ref) : Promise.resolve()),
    })
  }

  private get games() { return this.h.library.games }
  private shop<K extends AccountId>(id: K): { steam: Steam; epic: Epic; gog: Gog; amazon: Amazon; ea: Ea; ubisoft: Ubisoft; battlenet: BattleNet; xbox: Xbox; zoom: Zoom; gamejolt: GameJolt; itch: Itch; rockstar: Rockstar; riot: Riot; retro: Retro }[K] { return this[id] as any }
  signedIn(id: AccountId) { return this.accounts[id].status === 'on' || this.accounts[id].status === 'working' && !!this.shop(id).who() }
  /** Accounts that are signed in, including those whose sign-in has to be renewed: their games stay listed. */
  has(id: AccountId) { return this.accounts[id].status !== 'off' }

  async init() {
    await this.vault.load()
    await Promise.all([this.retro.init(), this.trophies.init(), this.downloads.init(), this.depot.init(), this.medals.init(), this.hours.init(this.games.values())])
    await this.trophies.upgrade((id) => { const g = this.games.get(id); return g && hourKey(g) }).catch(() => {})
    this.unsent = (await readJson(this.unsentFile)) ?? []
    for (const id of [...this.shops, 'retro'] as AccountId[]) if (this.shop(id).who()) this.accounts[id] = { status: 'on', games: id === 'retro' ? undefined : this.count(id) }
    this.friends = ((await readJson<FriendView[]>(this.friendsFile)) ?? []).filter((f) => this.has(f.from)).map((f) => ({ ...f, state: 'offline', game: undefined, gameId: undefined, note: undefined }))
  }
  private get unsentFile() { return path.join(this.h.pcDir, 'unsent.json') }
  private get setupFile() { return path.join(this.h.pcDir, 'setup-done.json') }
  private get friendsFile() { return path.join(this.h.pcDir, 'friends.json') }
  private count(id: ShopId) { let n = 0; for (const g of this.games.values()) if (g.source === id && g.owned) n++; return n }

  /** Everything that needs a connection. Called once the window is there. */
  start() {
    this.downloads.resume()
    if (this.has('epic')) this.epicStatus.start()
    this.syncChats()
    this.chatTimer = setInterval(() => void this.lookForMessages(), 5000)
    const tick = () => {
      if (this.stopped) return
      this.timer = setTimeout(tick, 15_000)
      const now = Date.now()
      if (now - this.polled > (this.h.visible() ? 60_000 : 5 * 60_000)) void this.pollFriends()
      if (now - this.presented > 4.5 * 60_000) void this.present()
      if (now - this.looked > 6 * HOUR) void this.refresh().catch(() => {})
    }
    tick()
  }
  private looked = 0

  async stop() {
    this.stopped = true
    clearTimeout(this.timer)
    clearInterval(this.chatTimer)
    this.steamChat.stop()
    this.epicChat.stop()
    this.epicStatus.stop()
    this.gamejolt.hangUp()
    await Promise.all([this.downloads.close(), Promise.race([Promise.all([this.hours.idle(), this.medals.idle()]), new Promise((r) => setTimeout(r, 15_000))]), this.has('gog') && this.h.settings().sharePlaying ? Promise.race([this.gog.leave().catch(() => {}), new Promise((r) => setTimeout(r, 2000))]) : undefined])
  }

  // ------------------------------------------------------------ accounts

  views(): AccountView[] {
    return ([...this.shops, 'retro'] as AccountId[]).map((id) => {
      const a = this.accounts[id], who = this.shop(id).who()
      return { id, name: this.shop(id).name, how: BY_APP.includes(id) ? 'app' : id === 'itch' || id === 'retro' ? 'key' : 'page', status: a.status, message: a.message, games: a.games, user: who?.name, avatar: who?.avatar, web: id === 'rockstar' ? this.rockstar.person()?.name : undefined }
    })
  }
  me(): MeView {
    const all = this.views().filter((a) => a.user && !BY_APP.includes(a.id)), a = all.find((x) => x.id === this.h.settings().profileFrom) ?? all[0]
    // Never the name of the Windows or Linux account: that is often a person's real one.
    const { profileName, profilePicture: pic } = this.h.settings(), usual = a?.user ?? 'Player'
    const avatar = typeof pic === 'number' ? `art://me/${pic}` : pic === 'none' ? undefined : ((pic && all.find((x) => x.id === pic)) || a)?.avatar
    return { name: profileName || usual, usual, avatar, from: a?.id, points: this.trophies.score, playing: this.playing?.title, since: this.playing?.since }
  }

  /** Rockstar's site has the friends and the achievements, its launcher has the games. */
  async signInRockstar() {
    try { await this.rockstar.signInWeb(this.h.ask) } catch (e) { if ((e as Error).message === 'closed') return; throw e }
    this.h.changed()
    this.asked.delete('rockstar')
    void this.pollFriends()
    void this.loadTrophies(['rockstar'], true)
  }
  async signOutRockstar() { await this.rockstar.signOutWeb(); await this.h.forget(ROCKSTAR_PARTITION); this.friendsBy.delete('rockstar'); this.friends = this.friends.filter((f) => f.from !== 'rockstar'); this.mixFriends() }

  async signIn(id: AccountId, v?: { user: string; key: string }) {
    const before = this.accounts[id]
    this.accounts[id] = { ...before, status: 'working', message: undefined }
    this.h.changed()
    try {
      if (id === 'retro') await this.retro.signIn(String(v?.user ?? ''), String(v?.key ?? ''))
      else if (id === 'itch' && v?.key) await this.itch.connect(v.key)
      else if (id === 'rockstar') { await this.rockstarHere(); await this.rockstar.signIn() }
      else await this.shop(id as ShopId).signIn(this.h.ask)
    } catch (e) {
      this.accounts[id] = before
      this.h.changed()
      if ((e as Error).message === 'closed') return
      throw e
    }
    this.accounts[id] = { status: 'on' }
    const s = this.h.settings()
    if (id !== 'retro' && s.stores && !s.stores.includes(id as StoreId)) { s.stores.push(id as StoreId); await this.h.saveSettings() }
    this.h.changed()
    if (id === 'epic') this.epicStatus.start()
    this.syncChats()
    void this.pollFriends()
    if (id === 'retro') { this.h.toast('good', 'RetroAchievements is connected.'); void this.lookAtRoms(); return }
    const n = await this.loadOwned(id)
    if (id === 'rockstar' && !n) { this.h.toast('info', 'Sign in to the Rockstar Games Launcher once. Your games show up here afterwards.'); this.waitForRockstar(); return }
    if (n !== null) this.h.toast('good', `${n} ${n === 1 ? 'game' : 'games'} from ${this.shop(id).name} ${n === 1 ? 'is' : 'are'} in your library.`)
    void this.loadTrophies([id], true)
    void this.hours.sync()
  }

  async signOut(id: AccountId) {
    const mine = [...this.games.values()].filter((g) => (id === 'retro' ? !!g.emu : g.source === id)).map((g) => g.id)
    await this.shop(id).signOut()
    this.accounts[id] = { status: 'off' }
    if (id === 'epic') this.epicStatus.stop()
    if (id !== 'retro') { this.h.library.dropOwned(id); await this.h.library.save(); await this.h.forget(`persist:signin-${id}`); await this.h.forget(`signin-${id}`); if (id === 'rockstar') await this.h.forget(ROCKSTAR_PARTITION) }
    // What was taken from its pages without an account stays.
    if (id === 'gamejolt') await this.h.library.setOwned(id, await this.gamejolt.added())
    await this.trophies.drop(mine)
    this.friendsBy.delete(id)
    this.asked.delete(id)
    this.chats.drop(id)
    this.syncChats()
    this.mixFriends()
    this.h.changed()
  }

  /** An answer that says "sign in again" is shown at the account, and nothing else asks that store until then. */
  private async guard<T>(id: AccountId, fn: () => Promise<T>): Promise<T | null> {
    try { const r = await fn(); if (this.accounts[id].message) { this.accounts[id].message = undefined; this.h.changed() } return r } catch (e) {
      if (e instanceof SignInOver) { this.accounts[id] = { ...this.accounts[id], status: 'over', message: e.message }; if (id === 'epic') this.epicStatus.stop() } else if (this.accounts[id].status !== 'over') this.accounts[id].message = errorText(e)
      this.h.changed()
      return null
    }
  }

  async reload(id: ShopId) { await this.loadOwned(id) }

  /** The person was in a store's shop, and may have bought or claimed something. */
  visited(id: string) {
    const a = this.shops.includes(id as ShopId) ? this.accounts[id as ShopId] : undefined
    if (a?.status === 'on' && Date.now() - (a.at ?? 0) > 60_000) void this.loadOwned(id as ShopId)
  }

  private async loadOwned(id: ShopId): Promise<number | null> {
    this.accounts[id] = { ...this.accounts[id], status: 'working' }
    this.h.changed()
    const rows = await this.guard(id, () => (id === 'xbox' ? this.xbox.owned(this.h.settings().gamePass) : id === 'gamejolt' || id === 'itch' ? this[id].owned(this.h.env.platform) : this.shop(id).owned()))
    if (this.accounts[id].status === 'working') this.accounts[id].status = 'on'
    if (rows && this.has(id)) {
      // Everything that only one store's own app can install says so.
      await this.h.library.setOwned(id, rows)
      this.accounts[id].games = this.count(id)
      this.accounts[id].at = Date.now()
      if (id === 'epic' || id === 'gog' || id === 'ea' || id === 'xbox') await this.loadMinutes(id)
    }
    // What friends play may be one of these.
    if (rows) this.mixFriends()
    this.h.changed()
    return rows ? this.accounts[id].games ?? rows.length : null
  }

  private async loadMinutes(id: 'epic' | 'gog' | 'ea' | 'xbox') {
    const mine = [...this.games.values()].filter((g) => g.source === id && g.owned)
    // GOG only tells it game by game: ask once for each, and later for those that were played or are installed.
    const some = id === 'gog' ? mine.filter((g) => !g.missing || g.playedMinutes || g.playedMinutes === undefined || this.hours.of(g).minutes).slice(0, 400) : mine
    const m = id === 'epic' ? await this.epic.minutes().catch(() => null) : await this[id].minutes(some.map((g) => g.sourceId)).catch(() => null)
    if (!m) return
    for (const g of mine) { const x = m.get(g.sourceId) as { minutes: number; last?: number } | undefined; if (x) { g.playedMinutes = Math.max(g.playedMinutes ?? 0, x.minutes); if (x.last) g.lastPlayed = Math.max(g.lastPlayed ?? 0, x.last) } }
    if (id === 'gog') for (const g of some) g.playedMinutes ??= 0
    await this.h.library.save()
  }

  /** Looks at everything again: games, hours, achievements, updates. */
  async refresh(): Promise<void> {
    this.looked = Date.now()
    void this.pollFriends()
    void this.flush()
    const on = this.shops.filter((id) => this.accounts[id].status === 'on')
    await Promise.all(on.map((id) => this.loadOwned(id)))
    await this.checkUpdates().catch(() => {})
    this.h.changed()
    void this.loadTrophies(on).then(() => this.loadMedals())
    void this.lookAtRoms()
    void this.hours.sync()
    void this.medals.sync()
  }

  // ------------------------------------------------------------ hours

  minutes(g: Game) { return this.hours.of(g) }

  /** A game was closed. */
  async ended(g: Game, start: number, minutes: number) {
    await this.hours.add(g, start, minutes)
    const store = this.storeOf(g)
    // The store only hears of it when its own app wasn't there.
    if (g.own && store && (store.id === 'epic' || store.id === 'gog') && minutes >= 1) {
      this.unsent.push({ store: store.id, id: store.ref, from: start, to: start + minutes * 60_000 })
      await writeAtomic(this.unsentFile, JSON.stringify(this.unsent))
      void this.flush()
    }
    void this.newTrophies(g)
  }

  private flushing = false
  private async flush() {
    if (this.flushing) return
    this.flushing = true
    try {
      for (const x of [...this.unsent]) {
        if (this.accounts[x.store].status !== 'on') continue
        try { await (x.store === 'epic' ? this.epic.report(x.id, x.from, x.to, this.machine) : this.gog.report(x.id, x.from, x.to)) } catch (e) { if (!(e instanceof HttpError) || e.status === 0 || e.status === 429 || e.status >= 500) continue }
        this.unsent = this.unsent.filter((y) => y !== x)
      }
      await writeAtomic(this.unsentFile, JSON.stringify(this.unsent.slice(-200)))
    } finally { this.flushing = false }
  }
  private get machine() { return (this.h.device.id + '0'.repeat(32)).slice(0, 32).toUpperCase() }

  // ------------------------------------------------------------ achievements

  /** Which account knows this game, and under which number. */
  private storeOf(g: Game): { id: ShopId; ref: string } | null {
    // Hours of EA's games are kept by title, because its app and its account number them differently.
    if (g.source === 'ea') return { id: 'ea', ref: g.sourceId.replace(/@[0-9a-f]{6}$/, '') }
    if (g.source === 'rockstar') return g.ids?.[0] ? { id: 'rockstar', ref: g.ids[0] } : null
    const [store, ref] = hourKey(g).split(/:(.*)/s) as [string, string]
    return SHOPS.includes(store as ShopId) && !g.emu ? { id: store as ShopId, ref } : null
  }

  /** What the store has. If it has none, or isn't signed in, what the launcher keeps itself. */
  private async fetchTrophies(g: Game): Promise<(Omit<TrophyList, 'at'> & { real?: boolean }) | null> {
    const r = await this.storeTrophies(g)
    // Xbox and Epic give points themselves.
    if (r?.items.length) return { ...r, real: r.from === 'xbox' || r.from === 'epic' }
    // A copy from GOG that isn't in the library as one, but counts there.
    const there = g.emu || g.missing || !this.has('gog') ? [] : await this.medals.atGog(g).catch(() => [])
    if (there.length) return { from: 'gog', items: there, hears: await this.medals.hears(g).catch(() => undefined) }
    const own = await this.medals.of(g)
    return own ? this.asOwn(g, own) : r
  }
  private asOwn(g: Game, l: MedalList): Omit<TrophyList, 'at'> & { real?: boolean } {
    const s = this.storeOf(g), k = l.source, store = s && TROPHY_SHOPS.includes(s.id) && !this.has(s.id) && !['battlenet', 'riot'].includes(s.id) ? this.shop(s.id).name : undefined
    const note = k.kind === 'retro' ? undefined : k.kind === 'emulator' ? `Read from ${k.name}, which keeps them on this PC.` : [
      store ? `Sign in to ${store} to see what you unlocked there.` : k.kind === 'steam' ? `The list comes from Steam${normTitle(k.name) === normTitle(g.customTitle || g.title) ? '' : `, for “${k.name}”`}.` : undefined,
      k.kind === 'game' ? 'The game itself reports what you unlock.' : k.auto || l.hears?.now === 'on' ? 'The game reports what you unlock. You can also tick them off yourself.' : l.hears ? 'You can tick them off yourself.' : 'This game doesn’t report what you unlock, so tick them off yourself.', `What you unlock is only kept in this launcher${this.medals.clouded ? ' and backed up to your cloud' : ''}.`,
    ].filter(Boolean).join(' ')
    // Games of the Xbox 360 bring their points along, also as recompiled ones.
    return { from: k.kind === 'retro' ? 'retro' : 'own', items: l.items, note, page: l.page, source: k, hears: l.hears, real: (k.kind === 'emulator' && k.name === 'Xenia') || (k.kind === 'game' && l.items.every((t) => t.points !== undefined)) || undefined }
  }
  private async storeTrophies(g: Game): Promise<{ from: AccountId; items: Trophy[]; note?: string; page?: string; hears?: Hears } | null> {
    if (g.emu) {
      if (!this.has('retro') || !this.retro.covers(g.emu)) return null
      const m = await this.retro.match({ ...g.emu, title: g.customTitle || g.title })
      return m && { from: 'retro', items: await this.retro.trophies(m.id), ...this.about(g) }
    }
    const s = this.storeOf(g)
    if (!s || !TROPHY_SHOPS.includes(s.id) || !this.has(s.id)) return null
    if (s.id === 'battlenet') {
      const who = this.h.settings().wow
      return s.ref === 'wow' && who ? { from: 'battlenet', items: await wowTrophies(this.h.fetch, who), ...this.about(g) } : null
    }
    if (s.id === 'riot') { const items = this.h.settings().riotLocal ? await this.riot.trophies(s.ref) : null; return items && { from: 'riot', items, ...this.about(g) } }
    if (s.id === 'rockstar') { const items = await this.onRockstar(() => this.rockstar.trophies(s.ref)); return items?.length ? { from: 'rockstar', items } : null }
    let items = await this.shop(s.id as TrophyShop).trophies(s.ref)
    if (s.id === 'gog' && !items.length && !g.missing) items = await this.medals.atGog(g).catch(() => [])
    const hears = s.id === 'gog' && !g.missing ? await this.medals.hears(g).catch(() => undefined) : undefined
    return { from: s.id, items, ...this.about(g), ...(hears ? { hears, note: undefined } : {}) }
  }
  /** What one should know about a game's achievements. */
  private about(g: Game): { note?: string; page?: string } {
    const m = g.emu && this.retro.known(g.emu)
    if (m) return { page: this.retro.page(m.id), note: m.by === 'name' ? 'Matched by name. RetroAchievements may know another version of this game than the file you have.' : undefined }
    if (g.source === 'riot') return { note: 'League’s challenges, as of the last time its client was open.' }
    if (g.source === 'battlenet') { const w = this.h.settings().wow; return w ? { note: `The achievements of ${w.name} on ${w.realm}. You can choose another character in the settings, under Achievements.` } : {} }
    // GOG's part inside a game only talks to Galaxy on the same PC, not to GOG itself.
    if (!g.missing && (g.source === 'gog' || g.source === 'gog-offline')) return { note: this.h.env.platform === 'win32' ? 'GOG games only unlock new ones while GOG Galaxy is running.' : 'GOG games only unlock new ones while GOG Galaxy is running, which exists for Windows only.' }
    return {}
  }

  async trophyList(id: string, fresh: boolean): Promise<TrophyList | null> {
    const g = this.games.get(id)
    if (!g) return null
    const kept = await this.trophies.list(id)
    if (kept?.from !== 'own' && !this.medals.picked(g) && (!fresh || (kept && Date.now() - kept.at < 5 * 60_000))) return kept && { ...kept, ...this.about(g), ...(kept.from === 'gog' ? await this.medals.hears(g).then((hears) => (hears ? { hears, note: undefined } : {}), () => ({})) : {}) }
    if (!fresh) return kept
    return this.keep(g)
  }
  /** Fetches a game's list and notes it. */
  private async keep(g: Game): Promise<TrophyList | null> {
    const kept = await this.trophies.list(g.id), r = await this.fetchTrophies(g)
    if (!r) { if (kept?.from !== 'own') return kept; await this.trophies.put(g.id, 'own', []); this.h.changed(); return null }
    await this.store(g, r)
    this.h.changed()
    const { real: _real, ...list } = r
    return { ...list, items: (await this.trophies.list(g.id))!.items, at: Date.now() }
  }
  private store(g: Game, r: { from: TrophyFrom; items: Trophy[]; real?: boolean }) { return this.trophies.put(g.id, r.from, r.items, { key: hourKey(g), real: r.real }) }
  /** Notes what was unlocked a moment ago, and shows it. */
  private async took(g: Game, r: { from: TrophyFrom; items: Trophy[]; real?: boolean }, ids: string[]) {
    await this.store(g, r)
    this.h.changed()
    if (!this.h.settings().medalNotes) return
    for (const t of (await this.trophies.list(g.id))!.items) if (ids.includes(t.id)) this.h.medal(g, t)
  }
  async tick(id: string, medal: string, on: boolean) {
    const g = this.games.get(id)
    if (!g) return null
    await this.medals.tick(g, medal, on)
    const l = await this.keep(g), t = on && l?.items.find((x) => x.id === medal)
    if (t && this.h.settings().medalNotes) this.h.medal(g, t)
    return l
  }
  async pickMedals(id: string, choice?: { kind: 'steam' | 'retro' | 'game' | 'none'; id: string; title?: string }) { const g = this.games.get(id); if (!g) return null; await this.medals.pick(g, choice); return this.keep(g) }
  async hear(id: string, on: boolean) { const g = this.games.get(id); if (!g) return null; if ((await this.medals.hears(g))?.by === 'gog') await this.medals.galaxy.set(g, on); else await this.medals.ears.set(g, on); return this.keep(g) }
  async galaxySetup(id: string) { const g = this.games.get(id); if (!g) return null; if (!(await this.medals.galaxy.setUp())) throw new Error('Windows didn’t put it in place.'); return this.keep(g) }
  async medalFile(id: string, file: string) { const g = this.games.get(id); if (!g) return null; await this.medals.pickFile(g, file); return this.keep(g) }

  private looking = false
  private lookAgain = false
  /** Emulators whose files were read since the start. After playing they are read again. */
  private seenEmu = new Set<string>()
  /** Achievements for installed games that have none at their store, one after the other. */
  async loadMedals(): Promise<void> {
    if (!this.h.settings().medals || !this.h.settings().stores || this.stopped) return
    if (this.looking) { this.lookAgain = true; return } // games came in meanwhile
    this.looking = true
    try {
      for (const g of [...this.games.values()]) {
        if (this.stopped || !this.h.settings().medals) return
        const s = this.storeOf(g), theirs = s && TROPHY_SHOPS.includes(s.id) && this.has(s.id)
        if (g.missing || g.hidden || (g.emu ? !['ps3', 'ps4', 'xbox360'].includes(g.emu.system) || this.seenEmu.has(g.id) : this.medals.settled(g)) || (theirs && !(await this.trophies.list(g.id)))) continue
        const kept = await this.trophies.list(g.id)
        if (kept?.items.length && kept.from !== 'own') continue
        const own = await this.medals.of(g).catch(() => undefined)
        if (own === undefined) return // no connection: another time
        if (g.emu) this.seenEmu.add(g.id)
        if (own) { await this.store(g, this.asOwn(g, own)); this.h.changed() }
        await new Promise((r) => setTimeout(r, own?.source.kind === 'emulator' ? 5 : 1500))
      }
    } finally { this.looking = false }
    if (this.lookAgain) { this.lookAgain = false; return this.loadMedals() }
  }

  /** What was unlocked while playing. The stores need a moment to hear of it. */
  private async newTrophies(g: Game) { await new Promise((r) => setTimeout(r, 8000)); await this.freshTrophies(g) }
  private async freshTrophies(g: Game) {
    const had = await this.trophies.list(g.id), r = await this.fetchTrophies(g).catch(() => null)
    if (!r) return
    const fresh = await this.store(g, r)
    if (fresh.length || had?.items.length !== r.items.length) this.h.changed()
    if (had && this.h.settings().medalNotes) for (const t of fresh.sort((a, b) => (a.at ?? 0) - (b.at ?? 0)).slice(-8)) this.h.medal(g, t)
  }
  /** While a game of a store runs, its service is asked now and then. Steam's app writes a file as soon as something is unlocked. */
  follow(g: Game): () => void {
    const s = this.storeOf(g), retro = !!g.emu && this.has('retro') && this.retro.covers(g.emu)
    if (!this.h.settings().medalNotes || !(retro || (s && TROPHY_SHOPS.includes(s.id) && this.has(s.id) && !['battlenet', 'riot', 'rockstar'].includes(s.id)))) return () => {}
    let over = false, asked = Date.now(), seen: number | undefined, busy = false
    const every = retro || s?.id === 'steam' ? 45_000 : 90_000
    const first = this.trophies.list(g.id).then((l) => (l ? undefined : this.freshTrophies(g))).catch(() => {}) // what was there before isn't news
    const timer = setInterval(() => void (async () => {
      if (over || busy) return
      busy = true
      try {
        await first
        const file = s?.id === 'steam' ? await this.steamStats(s.ref) : undefined, moved = file !== undefined && seen !== undefined && file !== seen
        seen = file ?? seen
        if (!moved && Date.now() - asked < every) return
        if (moved) await new Promise((r) => setTimeout(r, 1500))
        asked = Date.now()
        if (!over) await this.freshTrophies(g)
      } catch { /* the next time */ } finally { busy = false }
    })(), 3000)
    timer.unref?.()
    return () => { over = true; clearInterval(timer) }
  }
  /** When Steam's app last noted something about the player in this game. */
  private async steamStats(app: string): Promise<number | undefined> {
    const root = await steamRoot(this.h.env), dir = root && path.join(root, 'appcache', 'stats')
    if (!dir) return undefined
    let last: number | undefined
    for (const f of await list(dir)) if (f.name.startsWith('UserGameStats_') && f.name.endsWith(`_${app}.bin`)) last = Math.max(last ?? 0, (await fs.stat(path.join(dir, f.name)).catch(() => null))?.mtimeMs ?? 0)
    return last
  }

  /** `anew`: right after signing in. Then the store's own lists take the place of those that the launcher found. */
  private async loadTrophies(ids: ShopId[], anew = false) {
    if (ids.includes('steam') && this.accounts.steam.status === 'on') await this.guard('steam', async () => {
      const played = [...this.games.values()].filter((g) => g.source === 'steam' && (g.owned || !g.missing) && (g.playedMinutes || !g.missing))
      const m = await this.steam.progress(played.map((g) => g.sourceId))
      for (const g of played) { const x = m.get(g.sourceId); if (x) this.trophies.count(g.id, x.unlocked, x.total, 'steam', hourKey(g)) }
      await this.trophies.save()
      this.h.changed()
    })
    // The whole list, for what was played lately. The others follow when their page is opened.
    const when = (g: Game) => Math.max(g.lastPlayed ?? 0, this.hours.of(g).last ?? 0)
    const all = [...this.games.values()].filter((g) => { const s = this.storeOf(g); return s && TROPHY_SHOPS.includes(s.id) && ids.includes(s.id) && (g.owned || !g.missing) && (when(g) || g.playedMinutes || (!g.missing && s.id !== 'steam')) }).sort((a, b) => when(b) - when(a))
    for (const g of all.slice(0, 40)) {
      if (this.stopped) return
      const kept = await this.trophies.list(g.id)
      const own = kept?.from === 'own' && (anew || this.trophies.counts[g.id]?.from !== 'own')
      if (kept && !own && kept.at > Math.max(when(g), Date.now() - 7 * 24 * HOUR)) continue
      await this.quietly(g)
    }
    void this.fill(all.slice(40))
  }
  private async quietly(g: Game) { const r = await this.fetchTrophies(g).catch(() => null); if (r) await this.store(g, r); this.h.changed(); return !!r }

  private filling = new Map<string, Game>()
  /** All other games, slowly and only once: their points count too. */
  private async fill(games: Game[]) {
    const going = this.filling.size > 0
    for (const g of games) this.filling.set(g.id, g)
    if (going) return
    let bad = 0
    for (const [id, g] of this.filling) {
      if (this.stopped || bad > 5) break
      const c = this.trophies.counts[id]
      // Nothing is unlocked there, or everything about it is known.
      if (!this.games.has(id) || (c ? !c.unlocked || !(await this.trophies.behind(id)) : !!(await this.trophies.list(id)))) { this.filling.delete(id); continue }
      bad = (await this.quietly(g)) ? 0 : bad + 1
      this.filling.delete(id)
      await new Promise((r) => setTimeout(r, 1500))
    }
    this.filling.clear()
  }

  private reading = false
  private again = false
  /** Finds out which games of RetroAchievements the ROMs are, one after the other. */
  async lookAtRoms(): Promise<void> {
    if (!this.signedIn('retro')) return
    if (this.reading) { this.again = true; return } // games came in meanwhile
    this.reading = true
    try {
      const by = new Map<number, Game[]>()
      let n = 0
      const through = await this.guard('retro', async () => {
        for (const g of [...this.games.values()]) {
          if (this.stopped || !this.has('retro')) return false
          if (!g.emu || g.missing || !this.retro.covers(g.emu)) continue
          // A broken file only costs this game its match. No connection ends the search until the next time.
          const m = await this.retro.match({ ...g.emu, title: g.customTitle || g.title }).catch((e) => { if (e instanceof HttpError || e instanceof SignInOver) throw e; return null })
          if (m) { by.set(m.id, [...(by.get(m.id) ?? []), g]); if (!this.trophies.counts[g.id]) this.trophies.count(g.id, 0, m.total, 'retro', hourKey(g)) }
          if (++n % 25 === 0) this.h.changed()
        }
        return true
      })
      if (!through) return
      const mine = await this.guard('retro', () => this.retro.progress())
      for (const p of mine ?? []) for (const g of by.get(p.id) ?? []) this.trophies.count(g.id, p.unlocked, p.total, 'retro', hourKey(g))
      await this.trophies.save()
      this.h.changed()
      void this.fill([...by.values()].flat())
    } finally { this.reading = false }
    if (this.again && !this.stopped) { this.again = false; return this.lookAtRoms() }
  }

  async profile(): Promise<ProfileView> {
    const seen = new Map<string, { id?: string; title: string; minutes: number }>()
    const here = [...this.games.values()].filter((g) => !g.hidden && (!g.missing || g.owned))
    for (const g of here) {
      const minutes = Math.round(Math.max(g.playedMinutes ?? 0, this.hours.of(g).minutes, g.trackedMinutes)), k = hourKey(g), old = seen.get(k)
      if (minutes > (old?.minutes ?? 0)) seen.set(k, { id: g.id, title: g.customTitle || g.title, minutes })
    }
    // Also what was played on another PC, or in a store that isn't signed in here.
    const hidden = new Set([...this.games.values()].filter((g) => g.hidden).map(hourKey))
    for (const [k, r] of this.hours.everything()) if (!seen.has(k) && !hidden.has(k) && r.minutes >= 1) seen.set(k, { title: r.title, minutes: Math.round(r.minutes) })
    const start = new Date(); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - ((start.getDay() + 6) % 7) - 7 * 7)
    const weeks = Array.from({ length: 8 }, (_, i) => { const d = new Date(start); d.setDate(d.getDate() + i * 7); return { from: d.getTime(), minutes: 0 } })
    for (const s of this.hours.days(start.getTime())) weeks.findLast((w) => w.from <= s.at)!.minutes += s.minutes
    return {
      minutes: [...seen.values()].reduce((n, x) => n + x.minutes, 0), games: seen.size, top: [...seen.values()].sort((a, b) => b.minutes - a.minutes).slice(0, 6), weeks,
      devices: this.hours.devices, backedUp: this.hours.synced, backupError: this.hours.error,
    }
  }

  trophyPage(): TrophyPage {
    const here = new Map([...this.games.values()].filter((g) => !g.hidden && (!g.missing || g.owned)).map((g) => [g.id, g.customTitle || g.title]))
    const games = Object.entries(this.trophies.counts).filter(([id, c]) => here.has(id) && c.total > 0).map(([id, c]) => ({ id, title: here.get(id)!, unlocked: c.unlocked, total: c.total, last: c.last, from: c.from, points: c.points, max: c.max }))
    return {
      points: this.trophies.score, unlocked: games.reduce((n, c) => n + c.unlocked, 0), total: games.reduce((n, c) => n + c.total, 0), perfect: games.filter((c) => c.unlocked === c.total).length, games,
      recent: this.trophies.recent.filter((r) => here.has(r.game)).slice(0, 12).map((r) => ({ ...r, gameId: r.game, game: here.get(r.game)! })),
      own: games.filter((c) => c.from === 'own').length, devices: this.medals.devices, backedUp: this.medals.synced, backupError: this.medals.error,
    }
  }

  // ------------------------------------------------------------ friends

  private polling: Promise<void> | null = null
  pollFriends() {
    this.polled = Date.now()
    // Somebody who signed in while the others were being asked gets a turn right afterwards.
    if (this.polling) { this.pollAgain = true; return this.polling }
    this.polling = (async () => {
      await Promise.all((Object.keys(FRIENDS) as (keyof typeof FRIENDS)[]).map(async (id) => {
        if (this.accounts[id].status !== 'on' && this.accounts[id].status !== 'working') return
        if (Date.now() - (this.asked.get(id) ?? 0) < FRIENDS[id] * 60_000 - 5000) return
        this.asked.set(id, Date.now())
        const r = id === 'riot' ? (this.h.settings().riotLocal ? await this.riot.friends() : null) : id === 'rockstar' ? await this.onRockstar(() => this.rockstar.friends())
          // The games of these work without the list of friends, so a "no" here says nothing about the account.
          : id === 'ea' || id === 'ubisoft' || id === 'gamejolt' ? await this[id].friends().catch(() => null)
          : await this.guard(id, () => this[id].friends())
        if (r && this.has(id)) this.friendsBy.set(id, r); else if (id === 'gamejolt') this.asked.delete(id)
      }))
      this.mixFriends()
    })().finally(() => { this.polling = null; if (this.pollAgain) { this.pollAgain = false; void this.pollFriends() } })
    return this.polling
  }

  private pollAgain = false
  private asked = new Map<AccountId, number>()
  /** The sign-in on Rockstar's site can end without anything else changing. */
  private async onRockstar<T>(fn: () => Promise<T>): Promise<T | null> {
    if (!this.rockstar.person()) return null
    try { return await fn() } catch (e) {
      if (!(e instanceof SignInOver)) return null
      await this.rockstar.signOutWeb()
      this.h.toast('info', 'Your sign-in on Rockstar’s site is over. Sign in again in the settings to see friends and achievements.')
      this.h.changed()
      return null
    }
  }
  /** The person allowed or forbade to ask the Riot Client. */
  riotChanged() { this.asked.delete('riot'); this.riotChat.forget(); if (!this.h.settings().riotLocal) { this.friendsBy.delete('riot'); this.friends = this.friends.filter((f) => f.from !== 'riot') } void this.pollFriends().then(() => this.mixFriends()) }

  private saved = ''
  private mixFriends() {
    const titles = new Map<string, string>()
    for (const g of this.games.values()) if (!g.emu && (!g.missing || g.owned)) titles.set(normTitle(g.title), g.id)
    const out: FriendView[] = []
    for (const [from, list] of this.friendsBy) for (const f of list) {
      const s = from === 'epic' ? this.epicStatus.of(f.id) : undefined, x = { ...f, ...s }
      const id = x.ref ? `${from}:${x.ref}` : undefined
      out.push({ id: `${from}:${f.id}`, from, name: f.name, avatar: f.avatar, state: x.state, join: from === 'steam' && x.state === 'playing' && !!this.joinOf(f) || undefined, game: x.game, gameId: x.game ? (id && this.games.has(id) ? id : titles.get(normTitle(x.game))) : undefined, note: x.note, last: x.last })
    }
    // Accounts that didn't answer yet keep the names from last time.
    for (const f of this.friends) if (!this.friendsBy.has(f.from) && this.has(f.from) && f.from in FRIENDS) out.push(f)
    const rank = { playing: 0, online: 1, away: 2, unknown: 3, offline: 4 }, by = new Intl.Collator().compare
    this.friends = out.sort((a, b) => rank[a.state] - rank[b.state] || by(a.name, b.name))
    const names = JSON.stringify(this.friends.map(({ id, from, name, avatar, last }) => ({ id, from, name, avatar, state: 'offline', last })))
    if (names !== this.saved) { this.saved = names; void writeAtomic(this.friendsFile, names).catch(() => {}) }
    this.h.changed()
  }

  // ------------------------------------------------------------ messages and invites

  private gridEars: { heard?(friend: string, l: Line): void; waiting?(friend: string, unread: number): void } | undefined
  private chatTimer: NodeJS.Timeout | undefined
  private chatLook = { xbox: 0, riot: 0, lobby: 0, busy: false }
  private get chatting() { return this.h.settings().chat }
  private talk(from: AccountId): Talk | undefined {
    if (!this.chatting || !this.has(from)) return undefined
    return from === 'steam' ? this.steamChat : from === 'epic' ? this.epicChat : from === 'xbox' ? this.xboxChat : from === 'gamejolt' ? this.gamejolt.grid : from === 'riot' && this.h.settings().riotLocal ? this.riotChat : undefined
  }
  private trouble(from: AccountId): string | undefined {
    if (!this.chatting) return 'The chat is switched off. Settings, Accounts turns it on.'
    if (this.accounts[from].status === 'over') return `Your sign-in to ${this.shop(from).name} is over. Sign in again in the settings.`
    return from === 'steam' ? this.steamChat.trouble : from === 'epic' ? this.epicChat.trouble : undefined
  }
  private chatMoved(from: AccountId) { for (const t of this.chats.heads()) if (t.id.startsWith(`${from}:`)) this.h.chat(t.id); this.h.changed() }
  /** The lines that stay open belong to accounts that are signed in, and only while the person wants the chat. */
  syncChats() {
    const on = (id: AccountId) => this.chatting && this.has(id) && this.accounts[id].status !== 'over'
    if (on('steam')) this.steamChat.start(); else this.steamChat.stop()
    if (on('epic')) this.epicChat.start(); else this.epicChat.stop()
    if (!on('xbox')) this.xboxChat.forget()
    if (!on('riot')) this.riotChat.forget()
    if (!this.chatting) for (const id of SHOPS) this.chats.drop(id)
    this.h.changed()
  }
  /** The PC slept. Lines that were open are dead now, often without knowing it. */
  woke() {
    this.steamChat.stop(); this.epicChat.stop(); this.gamejolt.hangUp()
    this.asked.delete('gamejolt')
    if (this.has('epic')) { this.epicStatus.stop(); this.epicStatus.start() }
    this.syncChats()
    this.downloads.woke()
    void this.pollFriends()
  }
  /** Xbox and Riot don't call by themselves. They are asked often while the launcher is in front, and seldom otherwise. */
  private async lookForMessages() {
    const now = Date.now(), l = this.chatLook, near = this.h.inFront()
    this.chats.seen()
    if (l.busy || !this.chatting) return
    l.busy = true
    try {
      if (this.accounts.xbox.status === 'on' && now - l.xbox >= (near ? 14_000 : 60_000)) { l.xbox = now; await this.xboxChat.look().catch(() => {}) }
      if (this.accounts.riot.status === 'on' && this.h.settings().riotLocal && now - l.riot >= (near ? 4500 : 15_000)) { l.riot = now; await this.riotChat.look().catch(() => {}); await this.riotChat.lookForInvites().catch(() => {}) }
    } finally { l.busy = false }
  }
  private mixing: NodeJS.Timeout | undefined
  private mixSoon() { this.mixing ??= setTimeout(() => { this.mixing = undefined; this.mixFriends() }, 1500) }
  private joinOf(f: Friend): string | undefined { const j = this.steamChat.joins.get(f.id) ?? f.join; return j && joinLink(j, f.id) }

  /** Where to go for a chat that isn't in the launcher. */
  chatPage(id: string) { const p = this.chats.view(id).page; return p && { ...p, store: id.startsWith('retro:') ? 'RetroAchievements' : this.shop(id.slice(0, id.indexOf(':')) as AccountId).name } }

  /** Asks a friend to play along: with the store's own invite when there is a game to join, in plain words otherwise. */
  async invite(id: string, gameId?: string): Promise<{ how: 'real' | 'text' | 'copy'; title: string; text?: string }> {
    const from = id.slice(0, id.indexOf(':')) as AccountId, wanted = gameId ?? this.playing?.id, g = wanted ? this.game(wanted) : undefined
    if (!g) throw new Error('Choose a game first.')
    const title = g.customTitle || g.title, s = this.storeOf(g), now = this.playing?.id === g.id
    if (APPS[from]) throw new Error(`${APPS[from]!.why} Invite this friend there, or in the game.`)
    if (((now && from === 'steam' && s?.id === 'steam') || (from === 'riot' && s?.ref === 'league_of_legends')) && (await this.chats.invite(id, title).catch(() => false))) return { how: 'real', title }
    const app = s?.id === 'steam' ? s.ref : g.steamAppId, text = inviteText(title, app ? `https://store.steampowered.com/app/${app}/` : s?.id === 'gamejolt' ? `https://gamejolt.com/games/game/${s.ref}` : undefined)
    if (!this.talk(from)) { if (PAGES[from]) return { how: 'copy', title, text }; throw new Error(this.trouble(from) ?? 'This store’s chat isn’t connected right now.') }
    const short = text.length > this.talk(from)!.limit ? inviteText(title) : text
    await this.chats.say(id, short)
    return { how: 'text', title }
  }
  /** Goes to where a friend plays: from their invite, or because Steam says that they can be joined. */
  async join(id: string, line?: string): Promise<boolean> {
    const from = id.slice(0, id.indexOf(':')), i = line ? this.chats.find(id, line) : undefined, f = this.friendsBy.get(from as AccountId)?.find((x) => `${from}:${x.id}` === id)
    if (i?.key) { await this.riotChat.answer(i.key, true); return true }
    const link = i?.link ?? (f && (!line || i?.ref) ? this.joinOf(f) : undefined)
    if (!link) return false
    await this.h.openUrl(link)
    return true
  }
  async answerInvite(id: string, yes: boolean): Promise<{ joined: boolean; gameId?: string }> {
    const n = this.chats.notices.find((x) => x.id === id)
    if (!n) return { joined: false }
    this.chats.dismiss(id)
    if (yes) return { joined: n.joins ? await this.join(n.friend, n.line) : false, gameId: n.gameId }
    const key = this.chats.find(n.friend, n.line)?.key
    if (key) await this.riotChat.answer(key, false)
    return { joined: false }
  }

  private goodbye: (() => Promise<void>) | undefined
  setPlaying(g: Game | null) {
    // Game Jolt's note with the sign-in only lies there while the game runs.
    if (!g) { void this.goodbye?.(); this.goodbye = undefined }
    const s = g && this.storeOf(g)
    this.playing = g && { id: g.id, title: g.customTitle || g.title, since: Date.now(), ref: s?.ref, store: s?.id }
    this.h.changed()
    void this.present()
  }

  /** Friends elsewhere see what is played here, unless the person turned that off. */
  async present() {
    this.presented = Date.now()
    const share = this.h.settings().sharePlaying
    this.epicStatus.play(share ? this.playing?.title : undefined)
    if (this.accounts.gog.status === 'on' && share) await this.gog.present(this.playing?.store === 'gog' ? this.playing.ref : undefined).catch(() => {})
    else if (this.accounts.gog.status === 'on') await this.gog.leave().catch(() => {})
  }

  // ------------------------------------------------------------ the person's own store

  private stocking: Promise<unknown> = Promise.resolve()
  /** Puts what lies in the store's folders into the library. A game that was installed by hand already has its place there. */
  private stockUp() {
    this.h.changed()
    if (this.depot.view().looking) return
    this.stocking = this.stocking.then(async () => {
      const rows = this.depot.owned().filter((r) => !this.byHand(r.id) || this.games.get(`mystore:${r.id}`)?.missing === false), before = this.games.size
      await this.h.library.setOwned('mystore', rows)
      if (this.games.size !== before) this.h.arrived()
      this.h.changed()
    }).catch(() => {})
  }
  private byHand(id: string) { return [...this.games.values()].some((g) => !g.missing && !g.emu && ['folder', 'manual', 'gog-offline'].includes(g.source) && normTitle(g.title) === id) }
  /** What the store's page says about a game: its own, or one that was installed by hand from the same installer. */
  shelf(g: Game) { return !this.depot.on || g.emu ? undefined : g.source === 'mystore' ? this.depot.shelf(g.sourceId) : !g.missing && ['folder', 'manual', 'gog-offline'].includes(g.source) ? this.depot.shelf(normTitle(g.title)) : undefined }
  /** The person says where the game is: it was installed before. */
  async isHere(id: string, dir: string) {
    const g = this.game(id), target: Target = this.h.env.platform === 'win32' || (await list(dir)).some((f) => /\.exe$/i.test(f.name)) ? 'windows' : 'linux'
    const own: Own = { store: 'mystore', id: g.sourceId, dir: path.normalize(dir), target, elsewhere: true, version: this.depot.owned().find((r) => r.id === g.sourceId)?.version, ...(await startOf(dir, g.title, target)) }
    Object.assign(g, { own, installDir: own.dir, missing: false, newer: undefined, launch: own.exe ? { kind: 'exe', exe: own.exe, args: own.args, cwd: own.cwd } : undefined })
    await this.h.library.save()
    this.h.arrived(g)
    this.h.changed()
  }

  // ------------------------------------------------------------ downloads

  private target(g: Game, want?: Target): { target: Target; targets: Target[] } {
    if (this.h.env.platform === 'win32') return { target: 'windows', targets: ['windows'] }
    if (g.source === 'mystore') { const targets = this.depot.targets(g.sourceId); return { targets, target: want && targets.includes(want) ? want : targets[0]! } }
    const targets: Target[] = ['gog', 'zoom', 'gamejolt', 'itch'].includes(g.source) && g.linux ? ['linux', 'windows'] : g.source === 'steam' ? ['linux'] : ['windows']
    return { targets, target: want && targets.includes(want) ? want : targets[0]! }
  }

  canInstall(g: Game) { return !!g.missing && !!g.owned && !g.needs && (g.source === 'mystore' || this.shops.includes(g.source as ShopId)) }

  /** Where Windows programs of a store live: here, or in the prefix that they share. */
  private async ground(id: HelperId): Promise<Env | null> { return this.h.env.platform === 'win32' ? this.h.env : (await this.h.shared?.env(id)) ?? null }
  private async helperAt(id: HelperId): Promise<string | undefined> { const e = await this.ground(id); return e ? findHelper(id, e).catch(() => undefined) : undefined }

  async plan(id: string, c: { dir?: string; target?: Target; choice?: string } = {}): Promise<InstallPlan> {
    const g = this.game(id), store = g.source as ShopId
    let { target, targets } = this.target(g, c.target)
    // Not every game there has a version for both.
    if ((store === 'gamejolt' || store === 'itch') && targets.length > 1) { targets = await this[store].targets(g.sourceId).then((t) => (t.length ? t : targets)); if (!targets.includes(target)) target = targets[0]! }
    const set = this.h.settings().installDir, base = set || this.h.defaultFolder
    const libs = store === 'steam' ? await this.client.libraries() : [], drives = store === 'xbox' ? await this.xbox.drives() : undefined
    const at = (p: string) => drives?.find((d) => d.path.toLowerCase() === path.win32.parse(p).root.toLowerCase())?.path
    const dir = drives ? (c.dir && at(c.dir)) || at(base) || drives[0]?.path || 'C:\\' : c.dir || (store === 'steam' && !set && libs[0]) || base
    const out: InstallPlan = { dir, targets, target, folders: drives ? [] : [...new Set([...(store === 'steam' ? libs : []), base, ...(store === 'steam' ? [] : (await this.h.drives?.().catch(() => [])) ?? [])])], drives, free: drives?.find((d) => d.path === dir)?.free ?? (await freeSpace(dir)) }
    if (store === 'steam') { out.problem = await this.client.problem(); out.note = 'Steam downloads this in the background, because its games only run with Steam. If Steam is open, it restarts once.' }
    if (store === 'xbox') { out.note = 'Windows itself downloads this in the background and puts it in a folder of its own on the drive you choose. It has to be yours, or part of an active Game Pass.'; out.elsewhere = 'the Xbox app' }
    if (isHelper(store)) {
      const missing = !(await this.helperAt(store))
      out.helper = { name: HELPERS[store].name, missing, must: store === 'battlenet' || store === 'rockstar' }
      if (!missing) out.elsewhere = HELPERS[store].name
      if (store === 'battlenet') out.note = missing ? 'Blizzard’s games come through a small service that belongs to Battle.net. The launcher gets Battle.net for you. Sign in there once, then the download goes on here.' : 'Battle.net’s own service downloads this in the background. If it asks for a sign-in, open Battle.net once.'
      else if (store === 'rockstar') { out.asks = 'the Rockstar Games Launcher'; out.note = missing ? 'Rockstar’s games only come through the Rockstar Games Launcher. It is installed first. Sign in there once, then the download goes on.' : 'The Rockstar Games Launcher opens and asks for the folder. The game shows up here once it is there.' }
      else {
        const n = HELPERS[store].name, from = `It comes straight from ${store === 'ea' ? 'EA' : 'Ubisoft'}.`
        out.note = !missing ? `${from} ${n.replace(/^the /, 'The ')} starts it, because it checks that the game is yours.` : this.h.env.platform === 'win32' ? undefined : `${from} To start it, ${n} is needed: the launcher installs it before the first start, and you sign in there once.`
      }
    }
    if (store === 'riot') {
      const client = await riotClient(this.h.env), p = PRODUCTS.find((x) => x.id === g.sourceId)
      out.asks = 'the Riot Client'
      out.note = client ? 'The Riot Client opens with this game. Press Install there; it also asks for the folder. The game shows up here once it is there.' : 'Riot’s own setup opens and brings the Riot Client along. It also asks for the folder. The game shows up here once it is there.'
      if (!client && !p?.setup) out.problem = 'Get another Riot game first: that brings the Riot Client, which has this one too.'
    }
    if (g.source === 'mystore') {
      const p = await this.depot.plan(g.sourceId, target), tight = p.disk !== undefined && out.free !== undefined && p.disk > out.free
      return { ...out, ...p, problem: p.problem ?? (tight && !p.rough ? 'There isn’t enough free space in this folder.' : undefined), note: tight && p.rough ? 'This may not fit: the game could need more than there is free.' : undefined }
    }
    if (out.problem || store === 'riot' || store === 'rockstar') return out
    const key = `${id}/${target}/${c.choice ?? ''}`
    let p = this.plans.get(key)
    if (!p || Date.now() - p.at > 15 * 60_000) {
      const plan = store === 'steam' ? this.client.info([g.sourceId]).then((m): Plan => { const i = m.get(g.sourceId); return { download: i?.download, disk: i?.disk } }) : store === 'gog' ? this.gog.plan(g.sourceId, target) : store === 'zoom' ? this.zoom.plan(g.sourceId, target) : store === 'gamejolt' || store === 'itch' ? this[store].plan(g.sourceId, target, c.choice) : store === 'battlenet' ? Promise.resolve<Plan>({}) : this.shop(store as 'epic' | 'amazon' | 'ea' | 'ubisoft' | 'xbox').plan(g.sourceId)
      plan.catch(() => this.plans.delete(key))
      this.plans.set(key, (p = { at: Date.now(), plan }))
    }
    let size: Plan
    try { size = await p.plan } catch (e) {
      // Without an answer about the size nothing can be downloaded here, but the store's own app may still manage.
      if (!out.elsewhere || e instanceof SignInOver) throw e
      return { ...out, problem: errorText(e) }
    }
    return { ...out, download: size.download, disk: size.disk, choices: size.choices, choice: size.choice, note: out.note ?? size.note, problem: size.problem ?? (size.disk && out.free !== undefined && size.disk > out.free ? `There isn’t enough free space ${drives ? 'on this drive' : 'in this folder'}.` : undefined) }
  }

  /** The way out: the store's own app shows the game, and installs it there. */
  async openElsewhere(id: string) {
    const g = this.game(id), ref = g.sourceId.replace(/@[0-9a-f]{6}$/, ''), store = g.source
    const url = store === 'ubisoft' ? `uplay://install/${ref}` : store === 'ea' ? 'origin2://library/open' : store === 'battlenet' ? `battlenet://${launchCode(ref) ?? ''}` : store === 'xbox' ? await this.xbox.page(ref) : ''
    if (store === 'rockstar') return this.openRockstar([])
    if (!url) return
    if (this.h.env.platform === 'win32') return this.h.openUrl(url)
    const exe = isHelper(store) && (await this.helperAt(store))
    if (!exe) throw new Error('This store’s app isn’t on this PC.')
    await this.h.shared!.run(store as HelperId, exe, [url], false)
  }
  private game(id: string) { const g = this.games.get(id); if (!g) throw new Error('This game is no longer in your library.'); return g }

  async install(id: string, c: { dir: string; target?: Target; helper?: boolean; choice?: string; more?: { skip?: string[]; show?: boolean } }) {
    const g = this.game(id)
    if (g.needs) throw new Error(`${g.title} has to be installed with ${g.needs}.`)
    if (!this.canInstall(g)) throw new Error(`${g.title} is installed already.`)
    if (!path.isAbsolute(c.dir)) throw new Error('Choose a folder first.')
    await this.downloads.add({ game: id, store: g.source as ShopId, ref: g.sourceId, title: g.customTitle || g.title, kind: 'install', base: path.normalize(c.dir), target: this.target(g, c.target).target, helper: c.helper || undefined, choice: c.choice || undefined, more: c.more && { skip: c.more.skip?.map(String), show: !!c.more.show || undefined } })
  }

  async refreshGame(id: string, kind: 'update' | 'repair') {
    const g = this.game(id)
    if (!g.own) throw new Error('This game is looked after by its own app.')
    await this.downloads.add({ game: id, store: g.own.store, ref: g.own.id, title: g.customTitle || g.title, kind, base: path.dirname(g.own.dir), dir: g.own.dir, target: g.own.target, choice: g.own.choice })
  }

  private async work(j: Job, signal: AbortSignal, tell: Parameters<ConstructorParameters<typeof Downloads>[0]['work']>[2]): Promise<Own | string> {
    if (this.playing?.id === j.game) throw new Error('Close the game first.')
    if (j.store === 'steam') return this.client.install({ id: j.ref, title: j.title, base: j.base, owner: this.steam.who()?.id, signal, tell })
    if (j.store === 'xbox') { await this.xbox.install({ pfn: j.ref, title: j.title, base: j.base, kind: j.kind, signal, tell }); return '' }
    await fs.mkdir(j.base, { recursive: true }).catch((e) => { throw new Error(['EACCES', 'EPERM', 'EROFS'].includes(e.code) ? 'The launcher may not write in this folder. Pick another one.' : 'This folder can’t be made. Is its drive connected?') })
    if (j.store === 'battlenet') return this.blizzard(j, signal, tell)
    if (j.store === 'rockstar') return this.rockstarGame(j, signal, tell)
    if (j.store === 'riot') return this.riotGame(j, signal, tell)
    let own: Own
    try { own = await (j.store === 'mystore' ? this.depot : this[j.store as 'epic' | 'gog' | 'amazon' | 'ea' | 'ubisoft' | 'zoom' | 'gamejolt' | 'itch']).work({ id: j.ref, game: j.game, title: j.title, base: j.base, dir: j.dir, target: j.target, choice: j.choice, more: j.more, kind: j.kind, signal, tell }) } catch (e) {
      if (!(e instanceof SetupOnly)) throw e
      const to = path.join(j.base, 'Setups', path.basename(e.file)), made = path.dirname(path.dirname(e.file))
      await fs.mkdir(path.dirname(to), { recursive: true })
      await fs.rm(to, { force: true })
      await fs.rename(e.file, to)
      await fs.rm(path.dirname(e.file), { recursive: true, force: true })
      if (!(await fs.readdir(made).catch(() => ['?'])).length) await fs.rmdir(made).catch(() => {})
      await this.h.installer(to, j.title)
      throw new HandedOver()
    }
    if (j.store === 'zoom' || j.store === 'mystore') await this.byStartMenu(j.game, own, j.title)
    if (isHelper(j.store) && j.helper && this.h.env.platform === 'win32' && !(await this.helperAt(j.store))) try { own.setup = [await this.helperStep(j.store, signal, tell), ...(own.setup ?? [])] } catch (e) { if (signal.aborted) throw e; this.h.toast('info', `${j.title} is here, but ${errorText(e)}`) }
    return own
  }
  /** ZOOM Platform's setups. They run without questions where they can. */
  private async runSetups(w: Work, files: string[], dir: string, quiet: boolean) {
    const at = this.h.env.platform === 'win32' ? dir : toWine(dir)
    if (quiet) return this.runThem(w, files, dir, ['/SP-', '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOGUI', '/MERGETASKS=!desktopicon', `/DIR=${at}`])
    // Only what the person has to decide is shown, the way ZOOM Platform's own zoom-platform.sh does it.
    const inf = path.join(path.dirname(files[0]!), 'answers.inf')
    await fs.writeFile(inf, `[Setup]\r\nLang=english\r\nDisableWelcomePage=yes\r\nDisableDirPage=yes\r\nDisableProgramGroupPage=yes\r\nDisableReadyPage=yes\r\n`)
    return this.runThem(w, files, dir, ['/SP-', '/NORESTART', `/DIR=${at}`, `/LOADINF=${this.h.env.platform === 'win32' ? inf : toWine(inf)}`])
  }
  /** The start menu knows best how a game starts: old ones need a certain folder and words for their emulator. */
  private async byStartMenu(game: string, own: Own, title: string) {
    const env = own.target === 'windows' ? await this.h.depot.windows(game).catch(() => null) : null, starts = env ? await startsOf(env, own.dir, title).catch(() => []) : []
    if (starts.length) Object.assign(own, { exe: starts[0]!.exe, args: starts[0]!.args, cwd: starts[0]!.cwd, starts: starts.length > 1 ? starts.slice(0, 12) : undefined })
  }
  private runSetup(w: Work, file: string, args: string[], _quiet: boolean) { return this.runThem(w, [file], w.dir ?? w.base, args) }
  private async runThem(w: Work, files: string[], dir: string, args: string[]) {
    const win = this.h.env.platform === 'win32'
    // A large setup can work for a long time without a word: what it wrote shows that it does.
    const before = await freeSpace(dir), beat = setInterval(() => void freeSpace(dir).then((n) => { if (n !== undefined && before !== undefined) w.tell({ got: Math.max(0, before - n) }) }), 5000)
    try {
      if (!win) { for (const f of files) await this.h.inPrefix!(w.game!, f, args, (note) => w.tell({ note })); return }
      const log = path.join(this.h.pcDir, 'setup-game.log')
      await fs.rm(log, { force: true })
      await elevated(`Set-Content -LiteralPath '${log.replace(/'/g, "''")}' -Value 'started'\r\n${setupScript(files.map((exe) => ({ exe, args, key: exe })), log)}`, this.h.pcDir, this.h.env)
      if (w.signal.aborted) throw new Error('stopped')
      if (!(await exists(log))) throw new YourTurn(`Windows asks whether the setup of ${w.title} may run. Go on with this download, and answer with Yes.`)
      await fs.rm(log, { force: true })
    } finally { clearInterval(beat) }
  }

  /** Puts a free game into the library, straight from its page in the store. */
  async take(store: 'gamejolt' | 'itch', ref: string): Promise<string> {
    const row = await this[store].take(ref, this.h.env.platform), s = this.h.settings(), twin = this.h.library.twin(store, row.id, row.ids)
    if (twin) return twin.id
    if (s.stores && !s.stores.includes(store)) { s.stores.push(store); await this.h.saveSettings() }
    await this.h.library.setOwned(store, [row], false)
    this.h.changed()
    return `${store}:${row.id}`
  }
  /** The person takes a game out of the library. */
  async letGo(g: Game) { if (g.source === 'gamejolt' || g.source === 'itch') await this[g.source].letGo(g.sourceId) }

  private async helperStep(id: HelperId, signal?: AbortSignal, tell?: (m: Meterable) => void) {
    const h = HELPERS[id]
    return { name: h.name.replace(/^the /, ''), exe: await fetchHelper(id, { dir: path.join(this.h.pcDir, 'helpers'), fetch: this.h.fetch, env: this.h.env, signal, tell }), args: h.args, own: `helper/${Date.now()}` }
  }

  /** Starts a store's program or its setup, on Windows through the shell, which may ask for permission. */
  private async runApp(id: HelperId, exe: string, args: string[], wait: boolean) {
    if (this.h.env.platform !== 'win32') return this.h.shared!.run(id, exe, args, wait)
    const q = (t: string) => t.replace(/'/g, "''"), line = args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')
    await this.h.env.powershell(`Start-Process -FilePath '${q(exe)}' -WorkingDirectory '${q(path.dirname(exe))}'${line ? ` -ArgumentList '${q(line)}'` : ''}${wait ? ' -Wait' : ''}`, wait ? 60 * 60_000 : 60_000).catch(() => {})
  }

  /** Waits while a store's own app downloads a game: until it is there, and nothing in its folder grows any more. */
  private async whileAppWorks(app: string, find: () => Promise<{ dir: string; ready: boolean } | undefined>, signal: AbortSignal, tell: (m: Meterable) => void): Promise<string> {
    const nap = (ms: number) => new Promise<void>((ok) => { const t = setTimeout(ok, ms); signal.addEventListener('abort', () => { clearTimeout(t); ok() }, { once: true }) }), step = Number(process.env.RGL_APP_STEP) || 5000
    let size = -1, still = 0
    for (;;) {
      if (signal.aborted) throw new Error('stopped')
      const at = await find().catch(() => undefined)
      if (at) {
        const n = await folderSize(at.dir)
        still = n === size && at.ready ? still + 1 : 0
        size = n
        if (still >= 6) return at.dir
        tell({ note: `${app.replace(/^the /, 'The ')} is downloading it, ${bytesText(n)} so far`, folder: undefined })
      } else tell({ note: `Go on in ${app}` })
      await nap(step)
    }
  }

  private async openRockstar(args: string[]) {
    const exe = await this.helperAt('rockstar')
    if (!exe) throw new Error('The Rockstar Games Launcher isn’t on this PC.')
    await this.runApp('rockstar', exe, args, false)
  }
  /** Gets Rockstar's launcher when it isn't there, and opens it for the sign-in. */
  private async rockstarHere(signal?: AbortSignal, tell?: (m: Meterable) => void): Promise<boolean> {
    if (await this.helperAt('rockstar')) return false
    if (!tell) this.h.toast('info', 'Getting the Rockstar Games Launcher. This takes a few minutes.')
    const s = await this.helperStep('rockstar', signal, tell)
    tell?.({ note: 'Installing the Rockstar Games Launcher', share: undefined })
    await this.runApp('rockstar', s.exe, s.args, true)
    if (!(await this.helperAt('rockstar'))) throw new Error('The Rockstar Games Launcher wasn’t installed. Try again, and answer Windows’ question with Yes.')
    await this.openRockstar([])
    return true
  }
  private waiting = false
  /** After the first sign-in there, its notes say which games the account has. */
  private waitForRockstar() {
    if (this.waiting) return
    this.waiting = true
    void (async () => { for (let i = 0; i < 60 && !this.stopped && this.has('rockstar'); i++) { await new Promise((ok) => setTimeout(ok, 15_000)); if ((await this.rockstar.owned().catch(() => [])).length) { const n = await this.loadOwned('rockstar'); if (n) this.h.toast('good', `${n} ${n === 1 ? 'game' : 'games'} from Rockstar Games ${n === 1 ? 'is' : 'are'} in your library.`); return } } })().finally(() => { this.waiting = false })
  }
  /** Rockstar's games: only its own launcher can download them. */
  private async rockstarGame(j: Job, signal: AbortSignal, tell: (m: Meterable) => void): Promise<string> {
    if (await this.rockstarHere(signal, tell)) throw new YourTurn('The Rockstar Games Launcher is on this PC now. Sign in there once, then go on with this download.')
    await this.openRockstar(['-enableFullMode', `-install=${j.ref}`])
    const t = TITLES.find((x) => x.id === j.ref)
    return this.whileAppWorks('the Rockstar Games Launcher', async () => {
      const env = await this.ground('rockstar'), g = env && (await rockstarStore.scan(env)).find((x) => x.ids?.includes(j.ref))
      return g ? { dir: g.installDir, ready: !t || (await isFile(path.join(g.installDir, ...t.exe.split('/')))) } : undefined
    }, signal, tell)
  }

  /** Riot's games: the Riot Client installs them, or comes along with the first one. */
  private async riotGame(j: Job, signal: AbortSignal, tell: (m: Meterable) => void): Promise<string> {
    const env = this.h.env, p = PRODUCTS.find((x) => x.id === j.ref), client = await riotClient(env)
    if (client) await this.runApp('rockstar', client, riotArgs(j.ref).split(' '), false)
    else {
      if (!p?.setup) throw new Error('Get another Riot game first: that brings the Riot Client, which has this one too.')
      const exe = await fetchHelper({ name: 'Riot’s setup', url: p.setup, file: `Install ${p.title}.exe`, args: [], signer: RIOT_SIGNER }, { dir: path.join(this.h.pcDir, 'helpers'), fetch: this.h.fetch, env, signal, tell })
      tell({ share: undefined })
      await this.runApp('rockstar', exe, [], false)
    }
    return this.whileAppWorks('the Riot Client', async () => (await riotInstalled(env)).find((x) => x.id === j.ref), signal, tell)
  }

  /** Blizzard's games: Battle.net's own service does the work. */
  private async blizzard(j: Job, signal: AbortSignal, tell: (m: Meterable) => void): Promise<string> {
    const win = this.h.env.platform === 'win32'
    if (!(await this.helperAt('battlenet'))) {
      if (!j.helper) throw new Error('Battle.net has to be on this PC for this. Start the download again to get it.')
      const s = await this.helperStep('battlenet', signal, tell)
      tell({ note: 'Follow the window of Battle.net’s setup', share: 0 })
      await Promise.race([this.runApp('battlenet', s.exe, s.args, true), new Promise<void>((ok) => signal.addEventListener('abort', () => ok(), { once: true }))])
      if (signal.aborted) throw new Error('stopped')
      if (!(await this.helperAt('battlenet'))) throw new Error('Battle.net wasn’t installed. Try again.')
      throw new YourTurn('Battle.net is on this PC now. Sign in there once, then go on with this download.')
    }
    const env = (await this.ground('battlenet'))!, dir = path.join(j.base, folderName(j.title)), agent = new Agent(win ? here(env) : { env, path: toWine, start: async (exe, args) => { await this.h.shared!.run('battlenet', exe, args, false); return null } })
    tell({ note: 'Starting Battle.net’s download service', folder: dir })
    try { await agent.open(signal); await agent.install({ uid: j.ref, dir, kind: j.kind === 'repair' ? 'repair' : 'install', signal, tell }) } finally { await agent.close().catch(() => {}) }
    return dir
  }

  /** Windows: the store's app was never installed, or is gone. */
  async helperMissing(g: Game): Promise<string | undefined> { const id = g.own?.store; return id && isHelper(id) && !(await this.helperAt(id)) ? HELPERS[id].name : undefined }
  async getHelper(id: string) {
    const store = this.game(id).own?.store
    if (!store || !isHelper(store)) return
    const h = HELPERS[store], The = h.name.replace(/^the /, 'The ')
    await setUpOnce([await this.helperStep(store)], this.setupFile, this.h.env)
    if (!(await this.helperAt(store))) throw new Error(`${The} wasn’t installed. Try again, and answer Windows’ question with Yes.`)
    this.h.toast('good', `${The} is installed. Sign in there once.`)
  }

  /** Linux: before a game starts, the store's app has to be in its prefix. */
  async helperReady(g: Game, note: (s: string) => void) {
    const id = g.own?.store
    if (!id || !isHelper(id) || !this.h.shared || (await this.helperAt(id))) return
    const h = HELPERS[id]
    note(`Getting ${h.name}`)
    const s = await this.helperStep(id, undefined, (m) => { if (m.share !== undefined) note(`Getting ${h.name}: ${Math.round(m.share * 100)}%`) })
    note(`Installing ${h.name}. Sign in there when it opens`)
    await this.h.shared.run(id, s.exe, s.args, true)
    if (!(await this.helperAt(id))) throw new Error(`${h.name.replace(/^the /, 'The ')} couldn’t be installed. Try again, or choose another Proton version in the settings.`)
  }

  private async finished(j: Job, r: Own | string) {
    const g = this.games.get(j.game)
    if (typeof r === 'string') {
      await this.h.rescan()
      // Wine writes down what was installed only every now and then.
      if (j.store === 'battlenet' && this.h.shared) for (let i = 0; g?.missing && i < 20; i++) { await new Promise((ok) => setTimeout(ok, 3000)); await this.h.rescan() }
      if (g?.missing && ['xbox', 'battlenet', 'rockstar', 'riot'].includes(j.store)) { this.h.toast('info', `${j.title} is installed, but the launcher can’t find it yet. Look for games again in a moment.`); return }
      if (g) this.h.arrived(g)
    } else if (g) {
      Object.assign(g, { own: r, installDir: r.dir, missing: false, newer: undefined })
      if (isHelper(r.store) && this.h.shared) g.winePrefix ??= this.h.shared.prefix(r.store)
      if (!g.launchPicked) g.launch = r.launch ? this.hand(r) : r.exe ? { kind: 'exe', exe: r.exe, args: r.args, cwd: r.cwd ?? path.dirname(r.exe) } : undefined
      await this.h.library.save()
      if (r.setup?.length && this.h.env.platform === 'win32') {
        const left = await setUpOnce(r.setup, this.setupFile, this.h.env)
        if (left) this.h.toast('info', `${j.title}: ${left}`)
      }
      if (r.target === 'windows') await this.h.parts?.(g, (t) => this.downloads.note(j, t)).catch(() => {})
      this.h.arrived(g)
      if (!g.launch) { this.h.toast('info', `${j.title} is installed. Choose the program that starts it on its page.`); return }
    }
    this.h.toast('good', j.kind === 'install' ? `${j.title} is ready to play.` : j.kind === 'update' ? `${j.title} is up to date.` : `${j.title}: all files are in order.`)
  }

  /** A link for the store's app. On Linux that app gets it directly, in its own prefix. */
  private hand(r: Own): LaunchSpec {
    if (!this.h.shared || r.launch?.kind !== 'url' || r.store !== 'ubisoft') return r.launch!
    return { kind: 'exe', exe: path.join(this.h.shared.prefix('ubisoft'), 'pfx', 'drive_c', 'Program Files (x86)', 'Ubisoft', 'Ubisoft Game Launcher', 'UbisoftConnect.exe'), args: r.launch.url, cwd: r.dir }
  }

  /** Cancelled: takes away what was downloaded so far. Only ever the one folder that this download made. */
  private async dropped(j: Job) {
    if (j.store === 'steam') { if (j.kind === 'install') await this.client.remove(j.ref); return }
    if (j.store === 'xbox') { if (j.kind === 'install') await this.xbox.cancel(j.ref); return }
    if (j.kind === 'install' && (j.store === 'ea' || j.store === 'ubisoft')) await this[j.store].remove(j.ref)
    // An update that isn't wanted any more: only what it fetched goes away.
    if (j.dir && ['zoom', 'gamejolt', 'itch', 'mystore'].includes(j.store)) await fs.rm(path.join(j.dir, FETCHED), { recursive: true, force: true })
    if (j.kind === 'install' && j.made && pathKey(path.dirname(j.made), true) === pathKey(j.base, true) && path.basename(j.made)) await fs.rm(j.made, { recursive: true, force: true })
  }

  async uninstall(id: string) {
    const g = this.game(id)
    if (this.playing?.id === id) throw new Error('Close the game first.')
    await this.downloads.act(id, 'cancel')
    if (g.own) {
      const { store, dir } = g.own
      if (!(await this.isGameFolder(g))) throw new Error(`The folder ${dir} doesn’t look like this game any more, so nothing was deleted.`)
      const ref = g.own.id, away = (exe: string, args: string[]) => (this.h.env.platform === 'win32' ? elevated(setupScript([{ exe, args, key: exe }], path.join(this.h.pcDir, 'setup-game.log')), this.h.pcDir, this.h.env) : this.h.inPrefix!(id, exe, args, () => {}))
      if (store === 'mystore') await this.depot.uninstall(g.own, away)
      else await (store === 'gog' ? this.gog.remove(g.own) : store === 'zoom' ? this.zoom.remove(g.own, (exe) => (this.h.env.platform === 'win32' ? elevated(setupScript([{ exe, args: ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'], key: exe }], path.join(this.h.pcDir, 'setup-zoom.log')), this.h.pcDir, this.h.env) : Promise.resolve())) : this.shop(store as 'epic' | 'amazon' | 'ea' | 'ubisoft' | 'gamejolt' | 'itch').remove(ref))
      // Also what the game wrote there itself, which the stores' own lists don't name.
      if (!g.own.elsewhere || (this.h.env.platform === 'linux' && g.prefix && isInside(dir, path.join(g.prefix, 'drive_c'), false) && path.dirname(dir) !== path.join(g.prefix, 'drive_c'))) await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 })
      // A folder that the launcher didn't make is only the uninstaller's business.
      else if (g.launch?.kind === 'exe' && (await isFile(g.launch.exe))) throw new Error(this.h.env.platform === 'win32' ? 'This game has no uninstaller that the launcher knows. Uninstall it in Windows’ settings, under Apps.' : `This game has no uninstaller. Delete its folder yourself: ${dir}`)
      Object.assign(g, { own: undefined, launch: undefined, launchPicked: undefined, newer: undefined, missing: true })
      if (isHelper(store)) { g.partsDone = undefined; await forgetSetup(dir, this.setupFile) }
      if ((isHelper(store) || store === 'mystore') && this.h.env.platform === 'win32') void forgetInWindows(dir, store === 'ubisoft' ? [`HKLM:\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs\\${ref}`, `HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Uplay Install ${ref}`] : [], this.h.pcDir, this.h.env).catch(() => {})
    } else if (g.source === 'steam') { await this.client.remove(g.sourceId); g.missing = true } else if (g.source === 'xbox' && this.h.env.platform === 'win32') { await this.xbox.remove(g.sourceId); g.missing = true } else if (g.source === 'battlenet' && this.h.env.platform === 'win32') {
      // Blizzard's own uninstaller asks once more and tidies up after itself.
      const line = (await uninstallEntries(this.h.env)).map((e) => e.values.uninstallstring ?? '').find((u) => g.ids?.some((i) => new RegExp(`--uid=${i}(\\s|$)`, 'i').test(u))), m = /^"?([^"]+?\.exe)"?\s*(.*)$/i.exec(line ?? '')
      if (!m) throw new Error('Battle.net doesn’t know this game any more. Look for it in the Battle.net app.')
      await this.h.env.powershell(`Start-Process -FilePath '${m[1]!.replace(/'/g, "''")}' -ArgumentList '${m[2]!.replace(/'/g, "''")}' -Wait`, 30 * 60_000).catch(() => {})
      await this.h.rescan()
      if (!g.missing) throw new Error('The game is still there. Follow Battle.net’s own window to uninstall it.')
    } else if (g.source === 'rockstar') {
      const id = g.ids?.[0]
      if (!id) throw new Error('Uninstall this game in the Rockstar Games Launcher.')
      await this.openRockstar(['-enableFullMode', `-uninstall=${id}`])
      await this.untilGone(g, 'the Rockstar Games Launcher')
    } else if (g.source === 'riot' && this.h.env.platform === 'win32') {
      const client = await riotClient(this.h.env)
      if (!client) throw new Error('The Riot Client isn’t on this PC any more.')
      await this.runApp('rockstar', client, [`--uninstall-product=${g.sourceId}`, '--uninstall-patchline=live'], false)
      await this.untilGone(g, 'the Riot Client')
    } else throw new Error('This game was installed by its own app, which also uninstalls it.')
    await this.h.library.save()
    this.h.changed()
  }
  /** Another app uninstalls it, and asks first. */
  private async untilGone(g: Game, app: string) {
    this.h.toast('info', `Go on in ${app} to uninstall ${g.customTitle || g.title}.`)
    for (let i = 0; i < 60 && !g.missing; i++) { await new Promise((ok) => setTimeout(ok, Number(process.env.RGL_APP_STEP) || 5000)); await this.h.rescan() }
    if (!g.missing) throw new Error(`The game is still there. Uninstall it in ${app}.`)
  }
  /** The folder is deleted with everything in it, so it must be the one this game was put into, and hold nothing else. */
  private async isGameFolder(g: Game) {
    const { dir, id, store } = g.own!, win = this.h.env.platform === 'win32'
    if (!(await isDir(dir))) return true
    if (path.dirname(dir) === dir || [this.h.env.home, this.h.dir, this.h.pcDir, this.h.settings().installDir, this.h.defaultFolder].some((p) => p && isInside(p, dir, win))) return false
    if ([...this.games.values()].some((o) => o !== g && !o.missing && o.installDir && isInside(o.installDir, dir, win))) return false
    const marks = store === 'gog' ? [`goggame-${id}.info`, 'gameinfo', 'start.sh', '.gogdl-linux-manifest'] : store === 'amazon' ? ['fuel.json'] : store === 'ea' ? ['__Installer'] : store === 'ubisoft' ? ['uplay_install.manifest', 'uplay_install.state'] : store === 'zoom' ? ['unins000.exe', 'unins000.dat', 'start.sh'] : store === 'mystore' ? [MARK, 'unins000.exe'] : store === 'gamejolt' || store === 'itch' ? await this[store].marks(id) : ['.egstore']
    if (g.launch?.kind === 'exe' && isInside(g.launch.exe, dir, win) && (await isFile(g.launch.exe))) return true
    return (await Promise.all(marks.map((f) => exists(path.join(dir, f))))).some(Boolean) || !(await fs.readdir(dir)).length
  }

  private async checkUpdates() {
    const own = [...this.games.values()].filter((g) => g.own && !g.missing)
    const amazon = own.some((g) => g.source === 'amazon') && this.accounts.amazon.status === 'on' ? await this.amazon.outdated().catch(() => []) : []
    for (const g of own) {
      if (g.own!.store === 'mystore') continue // its folders say it themselves
      if (g.own!.store === 'gog' && g.own!.version) { const v = await this.gog.latest(g.own!.id, g.own!.target).catch(() => undefined); g.newer = v && v !== g.own!.version ? v : undefined } else if (g.own!.store === 'ea' && g.own!.version && this.accounts.ea.status === 'on') { const v = await this.ea.latest(g.own!.id).catch(() => undefined); g.newer = v && v !== g.own!.version ? v : undefined } else if (g.own!.store === 'amazon') g.newer = amazon.includes(g.own!.id) ? 'new' : undefined
      else if (g.own!.version && (g.own!.store === 'gamejolt' || ((g.own!.store === 'zoom' || g.own!.store === 'itch') && this.accounts[g.own!.store].status === 'on'))) { const v = await (g.own!.store === 'zoom' ? this.zoom.latest(g.own!.id, g.own!.target) : this[g.own!.store as 'gamejolt' | 'itch'].latest(g.own!.id, g.own!.target, g.own!.choice)).catch(() => undefined); g.newer = v && v !== g.own!.version ? v : undefined }
      if (g.newer && this.h.settings().autoUpdateGames && this.playing?.id !== g.id && (this.signedIn(g.own!.store) || g.own!.store === 'gamejolt')) await this.refreshGame(g.id, 'update')
    }
    await this.h.library.save()
  }

  /** How a game starts that needs its store's word that the person owns it. */
  async launchOf(g: Game): Promise<LaunchSpec | undefined> {
    if (g.own?.store === 'gamejolt') { this.goodbye = await this.gamejolt.greet(g.own).catch(() => undefined); return g.launch }
    if (!g.own || g.launchPicked || (g.own.store !== 'epic' && g.own.store !== 'amazon')) return g.launch
    const l = await this[g.own.store].launch(g.own.id)
    if (l.offline) this.h.toast('info', 'Epic Games can’t be reached, so the game starts offline.')
    return { kind: 'exe', exe: l.exe, argv: l.argv, cwd: l.cwd, env: l.env }
  }
}

/** How much is in a folder. */
async function folderSize(dir: string): Promise<number> {
  let n = 0
  const go = async (d: string): Promise<void> => { for (const e of await fs.readdir(d, { withFileTypes: true }).catch(() => [])) { const p = path.join(d, e.name); if (e.isDirectory()) await go(p); else if (e.isFile()) n += (await fs.stat(p).catch(() => ({ size: 0 }))).size } }
  await go(dir)
  return n
}
const bytesText = (n: number) => (n >= 1e9 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1024 ** 2))} MB`)
