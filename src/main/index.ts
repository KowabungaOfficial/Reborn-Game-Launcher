import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, powerMonitor, powerSaveBlocker, protocol, safeStorage, screen, session as webSession, shell, Tray, type WebContents } from 'electron'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { METHODS, type Handlers } from '../shared/methods'
import type { AppState, Ask, ChooserView, CloudView, ConflictInfo, EmuGame, Game, GameView, PartView, PlayResult, ProtonBuild, RecompInfo, RunView, Settings, StoreId, Toast, TrophyView } from '../shared/types'
import { providerById } from '../shared/providers'
import { systemName } from '../shared/systems'
import { errorText, normTitle } from '../shared/util'
import { ARCHIVE, SevenZip } from './archives'
import { connect, guessFolder, openCloud, type CloudConfig, type ConnectUi } from './cloud/connect'
import { Rclone } from './cloud/rclone'
import { Covers } from './covers'
import { Emulators, namesFor, type Player } from './emu'
import type { SavePlan } from './emu/saves'
import { BoxArt } from './emu/art'
import { findRomFolders } from './emu/folders'
import { deviceOf, hasGamingMode, KEYBOARD, otherDrives, ProtonDb, Ratings } from './deck'
import { cleanEnv, realEnv, run } from './env'
import { findExes, scanGameFolder } from './exes'
import { isDir, isFile, list, pathKey, readJson, readText, samePath, writeAtomic } from './fsx'
import { zoom as zoomStore } from './stores/windows'
import { gameNeeds, isThere, verbOf, type Needed } from './needs'
import { addOptions, changeOptions, dropOptions, hasOptions, localConfig, overrides, readOptions } from './modlinux'
import { UmuIds, umuKey, type UmuKey } from './umu'
import { Installs, linuxDrives, mapDrives } from './installs'
import { padModel } from '../shared/pads'
import { Batteries } from './batteries'
import { Carry } from './carry'
import { Library } from './library'
import { Mods } from './mods'
import { Recomps, savePlaces } from './recomps'
import { Online } from './online'
import { askSignIn, forgetSignIn, keepSignIn, plainAgent } from './online/window'
import { kind as pictureKind, WebPictures } from './pictures'
import { bundledParts, downloadParts, fromWine, makeSkeleton, PartInstaller, preparePrefix, runInPrefix, toWine, type Part } from './parts'
import { follow, linuxProcesses, lone, needsProton, parseLaunchOptions, start, type Session } from './play'
import { prefixEnv } from './prefix'
import { FAMILIES, prefixRoot, Protons, setSteamTool, steamTool } from './proton'
import { compareVersions, Releases } from './releases'
import { Launchers } from './launchers'
import { listFolder } from './chooser'
import { Stage } from './stage'
import { Shops } from './shops'
import { argGame, Shortcuts, steamRuns, tellSteam, type InSteam } from './shortcuts'
import { cleanColors, palette, USUAL } from '../shared/colors'
import { Pads } from './pads'
import type { RegTree } from './reg'
import { BTN, mapGuid, type PadMode } from '../shared/pad'
import { DeckLink, linkDir, type LinkHost } from './link'
import { CardHelper, CardWindow, type CardEvent, seeThrough } from './cards'
import { steamLanguage, type Ended } from './medals/ears'
import type { Watch } from './medals'
import { Guide, Over, type Pane, type Picture } from './over'
import { Elsewhere, linuxLook, windowsLook } from './elsewhere'
import { CARD_PLACES, type Card } from '../shared/card'
import { Combo, handheldOf, openDesk, readPc, windowsDrives, type Desk } from './handheld'
import { decky, launchTools, PLUGIN_ZIP } from './tools'
import { Artwork, fromSource } from './artwork'
import { GRIDDB_PARTITION, GridDb } from './griddb'
import type { LinkChat, LinkState } from '../shared/link'
import { raw, there, workDir } from './swap'
import { Updater, type Kind } from './updater'
import { OLD_NAME, prepareData } from './takeover'
import { SaveEngine, type EngineGame } from './saves/engine'
import { engineNames, findSaves, MAYBE, SURE } from './saves/finder'
import { savePathProblem } from './saves/locate'
import type { ManifestGame } from './saves/manifest-index'
import { SaveDatabase } from './saves/manifest'
import { steamLibraries, steamRoot } from './stores/steam'

const DEV = !app.isPackaged
const { dataDir, pcDir, portable, tookOver } = prepareData()
/** A Steam Deck, and whether Steam's fullscreen session is all there is on the screen. */
const device: ReturnType<typeof deviceOf> & { handheld?: boolean; xboxMode?: boolean } = deviceOf()
/** Steam (or a shortcut) started the launcher just for this game. */
let solo = argGame(process.argv)
const playingFile = path.join(pcDir, 'playing.json')
const first = app.requestSingleInstanceLock()
if (!first && !solo) app.exit(0)
// Steam follows the program that it started. When the launcher is open already, that one plays the game, and this one waits until it is over.
if (!first) void (async () => {
  let seen = false
  for (let n = 0; ; n++) {
    await new Promise((r) => setTimeout(r, 2000))
    const p = await readJson<{ id: string; pid: number }>(playingFile), on = !!p && p.id === solo && (() => { try { process.kill(p.pid, 0); return true } catch { return false } })()
    seen ||= on
    if (!on && (seen || n > 45)) app.exit(0)
  }
})()
// Steam's session has no keyring. What the desktop's keyring locks couldn't be opened there, and every change between the two would end
// all sign-ins. So such a PC keeps the key in a file that only this user can read, in both.
if (process.platform === 'linux' && (device.gaming || hasGamingMode())) app.commandLine.appendSwitch('password-store', 'basic')
// In that session Steam finds windows through X11 alone.
if (device.gaming) app.commandLine.appendSwitch('ozone-platform', 'x11')
app.setAppUserModelId('io.github.kowabungaofficial.RebornGameLauncher')
protocol.registerSchemesAsPrivileged([{ scheme: 'art', privileges: { standard: true, secure: true } }])

const DEFAULTS: Settings = {
  theme: 'dark', style: 'usual', tint: 40, stores: null, askedStores: [], gameFolders: [], uploadAfterPlay: true, fetchBeforePlay: true, copies: true, keep: 5,
  minimizeOnPlay: true, closeToTray: false, openAtLogin: false, cloudFolder: 'Reborn Game Launcher', proton: 'latest:ge', umu: true,
  updateNotices: true, modOffers: true, modsMuted: [], startFullscreen: false, playButtons: false, batteries: true, padFullReports: true,
  nameAsked: false, installDir: '', askInstall: true, autoUpdateGames: true, sharePlaying: true, chat: true, gamePass: false, riotLocal: false, medals: true, hear: true, medalNotes: true, medalSound: true, medalPlace: 'bottom', findSaves: true, recomps: true,
}

interface Stored { look?: number; settings: Settings; setupDone: boolean; device: { id: string; name: string }; cloud: CloudConfig | null; lastSync?: number; /** Portable: the cloud that was used last, on whichever PC. */ cloudName?: string; /** When name or picture were changed last. */ profileAt?: number; /** Asked about settings from another PC. */ carried?: boolean; window?: { x: number; y: number; width: number; height: number; max?: boolean }; /** What an update without a question brought. */ news?: AppState['news'] }

const LINUX = process.platform === 'linux'
const exe = (n: string) => (process.platform === 'win32' ? `${n}.exe` : n)
/** Helper programs sit next to the app when packaged, and in vendor/ during development. */
/** The folder this launcher runs from. */
const appDir = path.dirname(process.execPath)
const tool = (folder: string, name: string) => (DEV ? path.join(app.getAppPath(), 'vendor', process.platform, folder, exe(name)) : path.join(process.resourcesPath, 'tools', folder, exe(name)))

/** The same for a file that isn't a program. */
const toolFile = (folder: string, name: string) => (DEV ? path.join(app.getAppPath(), 'vendor', process.platform, folder, name) : path.join(process.resourcesPath, 'tools', folder, name))

let win: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
let stored: Stored
let rc: Rclone
let env: ReturnType<typeof realEnv>
let library: Library
let recomps: Recomps
let batteries: Batteries
let carry: Carry
let db: SaveDatabase
let engine: SaveEngine
let covers: Covers
let emus: Emulators
let boxArt: BoxArt
let protons: Protons | null = null
let umuIds: UmuIds
let partInstaller: PartInstaller | null = null
let installs: Installs
let mods: Mods
let updater: Updater
let online: Online
let shops: Shops
let launchers: Launchers
let launchersRev = 0
let pictures: WebPictures
let ratings: Ratings
let shortcuts: Shortcuts | null = null
/** Steam's session has no windows, so it is only noted here whether the fullscreen view is on. */
let bigView = true
const stage = new Stage(() => win, () => push())
/** What Steam's library has of ours. */
let inSteam: InSteam = { launcher: false, games: new Map() }
let protonDb: ProtonDb
let artwork: Artwork
/** The line to the launcher's plugin in Decky Loader, once that is installed. */
let link: DeckLink | null = null
/** Windows: controllers and windows, as the system itself sees them. */
let desk: Desk | null = null
let pads: Pads | null = null
/** Mods answered with "No" are asked about again at the next start. */
const modsAsked = new Set<string>()
let cloud: CloudView = { status: 'off', folder: 'Reborn Game Launcher' }
let scanning = false
let runView: RunView | null = null
let session: Session | null = null
let bulk: AppState['bulk']
let newStores: StoreId[] = []
let saveData: AppState['saveData'] = { ready: false }
const downloads: Record<string, number> = {}
const steamTools = new Map<string, string>()
const fetchNet = (url: string, init?: any) => net.fetch(url, init) as unknown as Promise<Response>

// ---------------------------------------------------------------- telling the window

let pushTimer: NodeJS.Timeout | null = null
let pushTook = 0
/** The games as each window has them. A large library is only sent again when something in it changed. */
const sent = new WeakMap<object, { games: string; friends: string }>()
/** The launcher over a running game. */
let over: Over | undefined
function push() {
  link?.changed()
  pushTimer ??= setTimeout(() => {
    pushTimer = null
    const to: (WebContents | Pane)[] = [...(win && !win.isDestroyed() ? [win.webContents] : []), ...(over?.open && over.pane ? [over.pane] : [])]
    if (!to.length) return
    const t = performance.now()
    tellState(to)
    pushTook = performance.now() - t
  }, Math.max(60, Math.min(1000, pushTook * 4)))
}
/** Right away: the window opens the page of a game that it doesn't know yet. */
function pushNow() { if (win && !win.isDestroyed()) tellState([win.webContents]) }
function tellState(to: (WebContents | Pane)[]) {
  const s = state(), games = JSON.stringify(s.games), friends = JSON.stringify(s.friends)
  for (const w of to) {
    const had = sent.get(w)
    w.send('state', { ...s, games: games === had?.games ? null : s.games, friends: friends === had?.friends ? null : s.friends })
    sent.set(w, { games, friends })
  }
}
let toastId = 0
const ask = (a: Ask) => { if (win?.isMinimized()) win.restore(); win?.webContents.send('ask', a) }
function toast(kind: Toast['kind'], text: string) {
  const x: Toast = { id: ++toastId, kind, text }
  if (over?.open) over.send('toast', x); else win?.webContents.send('toast', x)
  // Over a game in Gaming Mode, only Steam can show something.
  if (device.gaming && runView?.phase === 'running') link?.note({ title: 'Reborn Game Launcher', text, kind })
}

const isEmu = (g: Game): g is Game & { emu: EmuGame } => !!g.emu
const NO_PLAN: SavePlan = { slug: '', dirs: {}, hits: async () => [] }
function emuGame(g: Game & { emu: EmuGame }): EngineGame {
  const p: SavePlan = emus.plan(g) ?? { ...NO_PLAN, slug: `${g.emu.saveName}-${g.emu.system}` }
  // With folders of its own added, a game no longer has exactly the same files as the others on its memory card.
  const alone = !p.shared || !!g.savePaths?.length
  const slug = p.shared && alone ? `${g.emu.saveName}-${p.slug}` : p.slug
  return { id: `emulator-save:${slug}`, title: alone ? g.title : p.shared!, source: g.source, sourceId: g.sourceId, installDir: g.installDir, savePaths: g.savePaths, minutes: Math.round(g.trackedMinutes), spots: { slug, dirs: p.dirs, stem: p.stem, hits: p.hits } }
}
const engineGame = (g: Game): EngineGame => isEmu(g) ? emuGame(g) : ({
  id: g.id, title: g.title, source: g.source, sourceId: g.sourceId.replace(/@[0-9a-f]{6}$/, ''), installDir: g.installDir, steamAppId: g.steamAppId, prefix: g.prefix, storeRoot: g.storeRoot,
  savePaths: g.savePaths, savesFound: g.savesFound, minutes: Math.round(g.playedMinutes ?? g.trackedMinutes), backupOnly: !g.savePull && steamCloud(g),
})
/** What the community's list says about a game, and what was found on this PC. */
const knownSaves = (g: EngineGame): ManifestGame | null => {
  if (g.spots) return null
  const m = withRecomp(g, db.find(g)), keys = library.games.get(g.id)?.saveKeys
  return keys?.length ? { title: g.title, files: [], ...m, registry: [...(m?.registry ?? []), ...keys.map((k) => ({ p: k.replace(/\\/g, '/'), t: 's' as const }))] } : m
}
const withRecomp = (g: EngineGame, m: ManifestGame | null): ManifestGame | null => {
  const own = savePlaces(library.games.get(g.id)?.recomp?.saves)
  return own.length ? { title: g.title, registry: [], ...m, files: [...own, ...(m?.files ?? [])] } : m
}
const noSavesYet = (g: Game) => !g.emu && !g.missing && !g.savePaths?.length && !g.saveKeys?.length
/** Games whose saves another PC found already. */
async function adoptSaves(games: Game[]): Promise<void> {
  let any = false
  for (const g of games) if (noSavesYet(g)) { const p = await engine.placesFrom(engineGame(g)).catch(() => []); if (p.length) { g.savePaths = p; g.savesFound = p; any = true } }
  if (any) { await library.save(); push() }
}
/** After playing a game whose saves nobody has listed: what did it write? Once they are found, this never looks again. */
async function learnSaves(g: Game, since: number): Promise<void> {
  if (!stored.settings.findSaves || !noSavesYet(g)) return
  const e = engineGame(g), known = await engine.locations(e)
  if (known.some((p) => p.files || p.path.startsWith('HKEY'))) return
  const exe = g.launch?.kind === 'exe' ? [g.launch.exe] : [], said = await engineNames(lone(g) ? '' : g.installDir, [...exe, ...(lone(g) ? [] : await findExes(g.installDir, g.title, env.platform, 6)).map((x) => x.path)])
  const guesses = await findSaves({ g: lone(g) ? { ...e, installDir: '' } : e, env, since, names: said.names, others: [...library.games.values()].filter((x) => x.id !== g.id && !x.emu).map((x) => x.title), not: g.savesNot, away: [dataDir, pcDir], hints: g.saveHints, shared: !!g.inPrefix })
  // Where the list knows a place, only something very certain counts: maybe nothing was saved yet.
  const sure = guesses.filter((x) => x.score >= SURE + (db.find(e)?.files.some((f) => f.t !== 'c') ? 2 : 0)).slice(0, 3).map((x) => x.path)
  if (sure.length) { g.savePaths = sure; g.savesFound = sure }
  else if (!LINUX) for (const k of said.keys) {
    const at = (await env.reg(k.replace('HKEY_CURRENT_USER', 'HKCU')).catch(() => ({}) as Awaited<ReturnType<typeof env.reg>>))[k.toUpperCase()]?.values ?? {}
    if (Object.keys(at).some((v) => !/^(screenmanager|unity|addressables)/i.test(v))) { g.saveKeys = [k]; break }
  }
  if (g.savePaths?.length || g.saveKeys?.length) { delete g.saveHints; delete g.saveLooked; toast('good', `Found where ${g.customTitle || g.title} keeps its saves. They are backed up from now on.`) }
  else { g.saveLooked = (g.saveLooked ?? 0) + 1; g.saveHints = Object.fromEntries(guesses.filter((x) => x.score >= MAYBE).slice(0, 12).map((x) => [x.path, x.score])) }
  await library.save()
}
/** Steam keeps these games' saves in step by itself; restoring underneath it would make the two fight. */
const steamCloud = (g: Game) => g.source === 'steam' && !!db.find(g)?.cloud?.includes('steam')
const wantsPull = (g: Game) => g.savePull ?? (stored.settings.fetchBeforePlay && !steamCloud(g))
const wantsAuto = (g: Game) => g.saveAuto ?? true
/** All games of one Windows emulator share its prefix, with its settings and profiles. */
const ownPrefix = (g: Game) => g.winePrefix || (g.emu && path.join(dataDir, 'prefixes', `emulator-${emus.playerOf(g.emu)?.app.def.id ?? 'none'}`)) || path.join(dataDir, 'prefixes', g.id.replace(/[^\w-]+/g, '_').slice(-60))

/** Linux: the EA app, Ubisoft Connect and Battle.net each have one prefix, together with their games. */
const sharedPrefixes: NonNullable<ConstructorParameters<typeof Online>[0]['shared']> = {
  prefix: (s) => path.join(dataDir, 'prefixes', `store-${s}`),
  async env(s) { const root = await prefixRoot(this.prefix(s)); return root ? prefixEnv(env, root) : null },
  async run(s, file, args, wait) {
    const prefix = this.prefix(s), build = await protons!.pick(stored.settings.proton)
    await preparePrefix(protons!, build, prefix)
    if (wait) { await runInPrefix(protons!, build, prefix, file, args, path.dirname(file), { along: true }); return }
    const c = await protons!.command(build, prefix, { along: true })
    await new Promise<void>((ok, no) => {
      const p = spawn(c.cmd[0]!, [...c.cmd.slice(1), file, ...args], { cwd: path.dirname(file), env: cleanEnv(c.env), detached: true, stdio: 'ignore' })
      p.once('spawn', () => { p.unref(); ok() })
      p.once('error', no)
    })
  },
}

function gameView(g: Game): GameView {
  const emu = g.emu && emus.plan(g as Game & { emu: EmuGame })
  const art = (k: 'cover' | 'hero') => (g[k] ? `art://${k}/${encodeURIComponent(g.id)}?v=${g[k]}` : undefined)
  const steamWindows = LINUX && g.source === 'steam' && (!!g.prefix || steamTools.has(g.id))
  const time = online.minutes(g), away = !!g.missing && !!g.owned && (g.source === 'mystore' || !!stored.settings.stores?.includes(g.source as StoreId)), web = online.trophies.counts[g.id]
  return {
    id: g.id, title: g.customTitle || g.title, source: g.source, recomp: g.recomp && { game: g.recomp.game, system: g.recomp.system }, installDir: g.installDir, minutes: Math.round(Math.max(g.playedMinutes ?? 0, g.trackedMinutes, time.minutes)),
    lastPlayed: Math.max(g.lastPlayed ?? 0, g.trackedLast ?? 0, time.last ?? 0) || undefined, addedAt: g.addedAt, favorite: !!g.favorite, hidden: !!g.hidden, missing: !!g.missing && !away,
    away, canInstall: away && !g.needs, needs: g.needs, opensIn: away ? ({ ea: 'the EA app', ubisoft: 'Ubisoft Connect', battlenet: 'Battle.net', xbox: 'the Xbox app', rockstar: 'the Rockstar Games Launcher' } as Record<string, string>)[g.source] : undefined, own: !!g.own && !g.missing, outdated: !!g.newer && !g.missing, uninstalls: !g.missing && (!!g.own || g.source === 'steam' || (g.source === 'rockstar' && !!g.ids?.length) || (!LINUX && ['xbox', 'battlenet', 'riot'].includes(g.source))), trophies: web && { unlocked: web.unlocked, total: web.total, points: web.points, max: web.max },
    needsExe: !g.launch && !g.emu && !g.missing, system: g.emu?.system, rom: g.emu?.rom, player: g.emu?.player, noSaves: emu?.none, saveLooked: !!g.saveLooked || undefined, sharedSave: g.savePaths?.length ? undefined : emu?.shared, directExe: g.launch?.kind === 'exe' && !/galaxyclient|battle\.net\.exe/i.test(g.launch.exe) ? g.launch.exe : undefined, starts: g.own?.starts?.map((x) => x.name), start: g.own?.starts && Math.max(-1, g.own.starts.findIndex((x) => g.launch?.kind === 'exe' && g.launch.exe === x.exe && (g.launch.args ?? '') === (x.args ?? ''))), launchOptions: g.launchOptions ?? '', winePrefix: g.winePrefix,
    runner: needsProton(g, env) ? 'proton' : steamWindows ? 'steam' : undefined, proton: g.proton, noUmu: g.noUmu, steamTool: steamTools.get(g.id),
    saveAuto: wantsAuto(g), savePull: wantsPull(g), steamCloud: steamCloud(g), deck: (LINUX || device.handheld) && !g.emu ? ratings.of(g.steamAppId ?? db.find(engineGame(g))?.steam) : undefined, inSteam: inSteam.games.has(g.id) || undefined, cover: g.emu || away || boxed(g) ? `art://cover/${encodeURIComponent(g.id)}?v=${g.cover ?? 0}` : art('cover'), hero: art('hero'), save: engine.summary(engineGame(g)), shelf: online.shelf(g),
  }
}

/** One question at a time, and never while a game or a setup needs attention. */
function modAsk(views: ReturnType<Mods['views']>): string | undefined {
  if (!stored.setupDone || !stored.settings.modOffers || runView || scanning || installs.busy || updater.view.asking) return undefined
  const m = views.find((v) => v.state === 'offer' && !v.muted && !modsAsked.has(`${v.gameId} ${v.id}`))
  return m && `${m.gameId} ${m.id}`
}

function state(): AppState {
  const modViews = mods.views(stored.settings.modsMuted)
  return {
    mods: modViews, modAsk: modAsk(modViews), update: updater.view, news: stored.news && compareVersions(app.getVersion(), stored.news.from) > 0 ? stored.news : undefined,
    platform: process.platform, version: app.getVersion(), portable: portable ? dataDir : undefined, cloudBefore: portable && !stored.cloud ? stored.cloudName : undefined, deviceName: stored.device.name, setupDone: stored.setupDone, settings: stored.settings,
    stores: library.stores.map((s) => ({ ...s, enabled: !!stored.settings.stores?.includes(s.id), count: stored.settings.stores?.includes(s.id) ? [...library.games.values()].filter((g) => g.source === s.id && !g.missing).length : s.count })), newStores,
    games: [...library.games.values()].map(gameView), cloud: { ...cloud, folder: stored.settings.cloudFolder, lastSync: stored.lastSync }, scanning, run: runView, bulk, saveData, emu: emus.view(),
    proton: protons ? { builds: protons.builds, families: FAMILIES.map(({ id, name, by, about }) => ({ id, name, by, about })), downloads: { ...downloads } } : undefined,
    install: installs.view(), batteries: stored.settings.batteries ? batteries.list : [], backup: carry?.view() ?? { pcs: [] }, pads: { version: pads?.version, failed: pads?.failed || process.env.RGL_PADS === 'window' || undefined, list: pads?.list ?? [] }, fullscreen: device.gaming ? bigView : win?.isFullScreen() ?? false, stage: stage.view(), chooser: choosing?.view ?? null,
    me: online.me(), gamesDir: gamesDir(), art: artwork.views(), accounts: online.views(), friends: online.friends, chats: online.chats.heads(), invites: online.chats.notices, device: { ...device, steam: shortcuts ? inSteam.launcher : undefined, overKey: !!over?.hasKey }, ownStore: online.depot.view(), downloads: online.downloads.view(), fetches: shops?.views() ?? [], launchersRev,
  }
}

const gamesDir = () => (portable ? path.join(path.dirname(dataDir), 'Games') : path.join(env.home, 'Games'))

async function saveStored() {
  if (!portable) return writeAtomic(path.join(dataDir, 'settings.json'), JSON.stringify(stored, null, 1))
  const { device, cloud: signedIn, lastSync, window, ...shared } = stored
  if (signedIn) shared.cloudName = stored.cloudName = providerById(signedIn.provider)?.name
  await writeAtomic(path.join(pcDir, 'pc.json'), JSON.stringify({ device, cloud: signedIn, lastSync, window }, null, 1))
  await writeAtomic(path.join(dataDir, 'settings.json'), JSON.stringify(shared, null, 1))
}
const game = (id: string) => { const g = library.games.get(id); if (!g) throw new Error('This game is no longer in your library.'); return g }

// ---------------------------------------------------------------- library

/** What is known about a PC version of a console game. */
async function recompOf(dir: string, exe: string): Promise<RecompInfo | undefined> {
  const r = await recomps.identify(dir, [exe]).catch(() => null)
  return r ? { game: r.game, system: r.system, repo: r.repo, saves: r.saves } : undefined
}
/** Its box is the one of the console game. */
const boxed = (g: Game): EmuGame | undefined => (!g.emu && g.recomp?.game && g.recomp.system ? { system: g.recomp.system, rom: '', name: g.recomp.game, saveName: '' } : undefined)
const asConsole = (g: Game): Game => { const emu = boxed(g); return emu ? { ...g, emu, title: emu.name, customTitle: undefined } : g }
/** The box in the game's article at Wikipedia, for consoles that the collection of boxes doesn't have. */
async function articleBox(title: string): Promise<Buffer | null> {
  const bare = (t: string) => normTitle(t.replace(/ \([^)]*\)$/, '')), year = /\((\d{4})\)$/.exec(title)?.[1]
  const same = (await artwork.look({ title } as Game, 'cover', 'wikipedia', undefined, title)).pictures.filter((p) => p.note && bare(p.note) === bare(title)), hit = same.find((p) => year && p.note!.includes(year)) ?? same[0]
  return hit ? artwork.get('wikipedia', hit.url) : null
}
/** The number of a game at Steam, by its own name or by the one of the game that it was made from. */
const atSteam = (g: Game): string | undefined => db.find(engineGame(g))?.steam ?? (g.recomp?.game && (!g.recomp.system || ALSO_ON_STEAM.includes(g.recomp.system)) ? db.find({ title: g.recomp.game, source: 'manual', sourceId: '' })?.steam : undefined)
const ALSO_ON_STEAM = ['switch', 'ps4', 'ps3', 'xbox360', 'vita', 'wiiu', '3ds']

async function rescan() {
  if (scanning) return
  scanning = true
  push()
  try {
    let { added } = await library.scan(stored.settings.stores ?? [])
    // Added from a folder before the launcher knew this game.
    for (const g of library.games.values()) if ((g.source === 'folder' || g.source === 'manual') && !g.recomp && !g.missing && g.launch?.kind === 'exe') g.recomp = await recompOf(g.installDir, g.launch.exe)
    added += await emus.rescan()
    await library.save()
    if (stored.setupDone) newStores = library.stores.filter((s) => s.found && !s.enabled && !stored.settings.askedStores.includes(s.id)).map((s) => s.id)
    await refreshLinux()
    if (added && stored.setupDone) toast('good', added === 1 ? '1 new game found.' : `${added} new games found.`)
  } catch (e) { toast('bad', errorText(e)) } finally { scanning = false; push() }
  void fetchCovers()
  void online.lookAtRoms().catch(() => {})
  void online.depot.look().catch(() => {})
}

/** Prefixes appear after a game's first start, and Steam's choices change behind our back. */
async function refreshLinux() {
  if (!LINUX) return
  await protons!.scan().catch(() => {})
  steamTools.clear()
  const root = await steamRoot(env)
  const conf = root ? await readText(path.join(root, 'config', 'config.vdf')) : null
  for (const g of library.games.values()) {
    if (g.source === 'steam' && conf) {
      const t = steamTool(conf, g.steamAppId!)
      if (t || (await list(g.installDir)).some((f) => /\.exe$/i.test(f.name))) steamTools.set(g.id, t)
    } else if (needsProton(g, env) && !g.inPrefix) g.prefix = await prefixRoot(ownPrefix(g))
  }
}

let coverRun: Promise<void> | null = null
function fetchCovers() {
  // New games: maybe there are achievements and mods for them.
  if (online) void online.loadMedals().catch(() => {})
  if (mods) void mods.match([...library.games.values()].filter((g) => !g.emu)).catch(() => {})
  rate()
  coverRun ??= (async () => {
    let dirty = false
    const todo = [...library.games.values()].filter((g) => !g.missing && !g.emu)
    const next = async () => { for (let g; (g = todo.shift()); ) if (await covers.ensure(g).catch(() => false)) { dirty = true; push() } }
    await Promise.all([next(), next(), next(), next()])
    if (dirty) await library.save()
  })().finally(() => { coverRun = null })
  return coverRun
}

async function updateSaveData() {
  const knew = db.ready
  try {
    saveData = { ready: db.ready, message: db.ready ? undefined : 'Getting the list of save locations…' }
    push()
    if (await db.update()) void fetchCovers()
    saveData = { ready: db.ready }
    // Now the games in the person's own store can be told apart by their names.
    if (!knew && db.ready && online.depot.on) void online.depot.look(true).catch(() => {})
  } catch (e) { saveData = { ready: db.ready, message: db.ready ? undefined : `Save locations aren’t known yet. ${errorText(e)}` } }
  push()
}

// ---------------------------------------------------------------- cloud

let answer: ((v: string) => void) | null = null
let cancelConnect = false

async function useCloud(c: CloudConfig | null, fresh: boolean) {
  if (!c) { cloud = { status: 'off', folder: stored.settings.cloudFolder }; await engine.setCloud(null, fresh); online.hours.setCloud(null); online.medals.setCloud(null); carry.setCloud(null); push(); return }
  const rcloud = openCloud(rc, c, stored.settings.cloudFolder)
  cloud = { status: 'ready', provider: c.provider, method: c.method, account: c.account, folder: stored.settings.cloudFolder }
  await engine.setCloud(rcloud, fresh)
  online.hours.setCloud(rcloud)
  online.medals.setCloud(rcloud)
  carry.setCloud(rcloud, fresh)
  push()
  try {
    await reachCloud()
    void rcloud.about().then((a) => { cloud = { ...cloud, ...a }; push() })
  } catch (e) { cloud = { ...cloud, status: 'error', message: errorText(e) }; push(); tryLater() }
}
async function reachCloud() {
  await engine.refreshAll()
  await adoptSaves([...library.games.values()])
  if (cloud.status === 'error') cloud = { ...cloud, status: 'ready', message: undefined }
  push()
}

/** Saves that couldn't be sent, by the id of their game. They are safe on this PC, and the launcher tries again by itself. */
const owed = new Set<string>()
let owedTimer: NodeJS.Timeout | undefined, owedTries = 0
const OWED = (process.env.RGL_RETRY ?? '60,180,600,1800').split(',').map((n) => Number(n) * 1000)
function tryLater(soon = false) {
  clearTimeout(owedTimer)
  owedTimer = setTimeout(() => void sendOwed().catch(() => tryLater()), soon ? 5000 : OWED[Math.min(owedTries++, OWED.length - 1)])
  owedTimer.unref()
}
async function sendOwed() {
  if (!stored.cloud || quitting || (!owed.size && cloud.status !== 'error')) { owedTries = 0; return }
  if (cloud.status === 'error') {
    await reachCloud()
    // It was away since the start, so other games may wait as well.
    if (stored.settings.uploadAfterPlay && !bulk) { owed.clear(); await backupAll(true) }
  }
  for (const id of [...owed]) {
    const g = library.games.get(id)
    if (g && !g.missing && wantsAuto(g) && id !== runView?.gameId) {
      const r = await engine.backup(engineGame(g), 'changed')
      if (r.uploaded) { stored.lastSync = Date.now(); await saveStored(); toast('good', `${g.customTitle || g.title}: save uploaded.`) }
    }
    owed.delete(id)
  }
  push()
  if (owed.size) tryLater(); else owedTries = 0
}

/** Thousands of ROMs can be in the library, but only what was played has saves. */
async function emusWithSaves(games: (Game & { emu: EmuGame })[]): Promise<Game[]> {
  const memo = new Map<string, ReturnType<typeof list>>(), seen = new Set<string>(), out: Game[] = []
  const ls: typeof list = (d) => { let p = memo.get(d); if (!p) memo.set(d, (p = list(d))); return p }
  for (const [i, g] of games.entries()) {
    if (i % 40 === 0) await new Promise((r) => setImmediate(r))
    const e = engineGame(g)
    if (seen.has(e.id)) continue
    seen.add(e.id)
    if (g.savePaths?.length || engine.summary(e).blocks.length || (await emus.plan(g)?.hits(ls))?.length) out.push(g)
  }
  return out
}

/** `here`: only copies on this PC. */
async function backupAll(quiet: boolean, only: (g: Game) => boolean = () => true, here = false): Promise<{ made: number; uploaded: number }> {
  if (bulk) return { made: 0, uploaded: 0 }
  const all = [...library.games.values()].filter((g) => !g.missing && wantsAuto(g) && g.id !== runView?.gameId && only(g))
  const games = [...all.filter((g) => !g.emu), ...(await emusWithSaves(all.filter(isEmu)))]
  let made = 0, failed = 0, conflicts = 0, uploaded = 0
  bulk = { done: 0, total: games.length, label: '' }
  try {
    for (const g of games) {
      bulk = { ...bulk, label: g.customTitle || g.title }
      push()
      try {
        const r = await engine.backup(engineGame(g), quiet ? 'changed' : 'manual', quiet, here)
        if (r.made) made++
        if (r.uploaded) uploaded++
        if (r.conflict) conflicts++
      } catch { failed++; if (stored.cloud) owed.add(g.id) }
      bulk = { ...bulk, done: bulk.done + 1 }
    }
  } finally { bulk = undefined }
  if (uploaded) { stored.lastSync = Date.now(); await saveStored() }
  if (owed.size) tryLater()
  push()
  if (conflicts) toast('info', conflicts === 1 ? 'One game has two different saves. Choose one on the Saves page.' : `${conflicts} games have two different saves. Choose on the Saves page.`)
  else if (!quiet) toast(failed ? 'bad' : 'good', failed ? `${failed} ${failed === 1 ? 'game' : 'games'} could not be backed up. See the Saves page.` : made ? `${made} new ${made === 1 ? 'save' : 'saves'} backed up.` : 'Everything is already backed up.')
  return { made, uploaded }
}

// ---------------------------------------------------------------- playing

/** When a game ends: with a cloud its save goes there, and copies stay on this PC. */
const uploads = () => !!stored.cloud && stored.settings.uploadAfterPlay
const afterPlay = () => uploads() || stored.settings.copies
async function backupAfter(g: Game) {
  try {
    const r = await engine.backup(engineGame(g), 'after-play', false, !uploads())
    if (r.uploaded) { stored.lastSync = Date.now(); await saveStored() }
    if (r.conflict) toast('info', `${g.title}: another PC has newer progress. Choose which save to keep.`)
    else if (r.made) toast('good', r.uploaded ? `${g.title}: save uploaded.` : `${g.title}: save backed up on this PC.`)
    owed.delete(g.id)
  } catch (e) {
    const safe = !!stored.cloud && engine.summary(engineGame(g)).blocks[0]?.cloud === false
    if (stored.cloud) { owed.add(g.id); owedTries = 0; tryLater() }
    toast('bad', `${g.title}: ${errorText(e)}${safe ? ' The save is safe on this PC, and the launcher uploads it as soon as it can.' : ''}`)
  }
}

/** A game that was started without the launcher, such as from Steam or the desktop, has ended. */
async function endedElsewhere(what: { game: Game } | { emulator: string }, began: number) {
  await new Promise((r) => setTimeout(r, 1500)) // the last writes of a closing game
  if ('emulator' in what) {
    const app = emus.apps.find((a) => a.key === what.emulator)
    if (!app) return
    await emus.reread(app).catch(() => {})
    const r = await backupAll(true, (g) => isEmu(g) && emus.playerOf(g.emu)?.app.key === app.key, !uploads()), n = r.uploaded || r.made
    if (n) toast('good', `${app.def.name}: ${n === 1 ? 'one save' : `${n} saves`} ${r.uploaded ? 'uploaded' : 'backed up on this PC'}.`)
    return
  }
  const g = library.games.get(what.game.id)
  if (!g || g.missing || runView?.gameId === g.id) return
  if (LINUX && g.source === 'steam' && !g.prefix) await rescan()
  await learnSaves(g, began).catch((e) => console.error('saves', errorText(e)))
  if (wantsAuto(g)) await backupAfter(g)
  push()
}

/** What a game should have in its prefix: what the person chose, or whatever came with the game. */
async function wantedParts(g: Game): Promise<{ part: Part; on: boolean; needed: boolean }[]> {
  const own = await bundledParts(g.installDir)
  // What the store lists for a game that the launcher downloaded, unless it is one of the files above.
  for (const s of g.own?.target === 'windows' ? g.own.setup ?? [] : []) if (!own.some((p) => p.file === s.exe || p.name === s.name)) own.push({ id: `own:${s.name}${s.own ? `/${s.own}` : ''}`, name: s.name, from: 'game', file: s.exe, args: /scriptinterpreter/i.test(s.exe) ? s.args.map((a) => a.replace(/^(\/(?:DIR|supportDir)=)(\/.*)$/, (_, k, p) => k + toWine(p))) : s.args })
  const asked = await neededBy(g), all = [...own, ...downloadParts(Object.keys(asked))]
  return all.map((part) => { const needed = !!part.verb && !!asked[part.verb]; return { part, needed, on: g.parts ? g.parts.includes(part.id) : part.from === 'game' || needed } })
}
/** What a game's files ask Windows for. They are only read again when the game changed. */
async function neededBy(g: Game): Promise<Needed> {
  const exe = g.launch?.kind === 'exe' && !g.emu ? g.launch.exe : undefined, s = await fs.stat(exe ?? g.installDir).catch(() => null)
  if (!s || !g.installDir) return {}
  const stamp = `${g.installDir}/${g.own?.version ?? ''}/${s.size}/${Math.round(s.mtimeMs)}`
  if (g.needed?.stamp !== stamp) { g.needed = { stamp, parts: await gameNeeds(g.installDir, exe) }; void library.save() }
  return { ...g.needed.parts, ...Object.fromEntries(mods.linux(g.id).parts.map((v) => [v, g.needed!.parts[v] ?? [32, 64] as (32 | 64)[]])) }
}

/** Prerequisites live in the prefix and a different Proton can undo them, so they are put back after a switch. */
async function ensureParts(g: Game, build: ProtonBuild, note: (s: string) => void, force = false) {
  const todo = (await wantedParts(g)).filter((x) => x.on && (force || g.partsDone?.[x.part.id] !== build.id)).map((x) => x.part)
  const failed: string[] = [], root = await prefixRoot(ownPrefix(g))
  for (const [i, p] of todo.entries()) {
    // The game's own setup, or somebody else, put it there already: nothing to do.
    const as = p.verb ? { verb: p.verb, bits: g.needed?.parts[p.verb] ?? [32 as const] } : verbOf(p.name)
    if (!force && root && as && (await isThere(as.verb, root, as.bits))) { g.partsDone = { ...g.partsDone, [p.id]: build.id }; continue }
    note(`Installing ${p.name}${todo.length > 1 ? ` (${i + 1} of ${todo.length})` : ''}`)
    let again = false
    try {
      await partInstaller!.install(p, build, ownPrefix(g), g.steamAppId)
      const at = root ?? (await prefixRoot(ownPrefix(g)))
      if (p.verb && at && (await isThere(p.verb, at, [32])) === false && (await isThere(p.verb, at, [64])) === false) throw new Error(`${p.name} did not install. Winetricks needs “cabextract” and an internet connection.`)
    } catch (e) { failed.push(errorText(e)); again = p.from === 'download' && g.partsDone?.[p.id] !== `!${build.id}` }
    // Without internet it is worth another try at the next start. After that it is noted all the same, so one broken installer doesn't delay every start. It can be repeated by hand.
    g.partsDone = { ...g.partsDone, [p.id]: again ? `!${build.id}` : build.id }
  }
  if (todo.length) await library.save()
  return failed
}

/** For the plugin in Decky: games whose launch options have to change while Steam runs. */
const inSteamSoon = new Map<string, { gameId: string; on: boolean }>()
/** Steam starts its games itself, so what a mod needs has to stand in Steam's own launch options. */
async function modInSteam(gameId: string, on: boolean): Promise<void> {
  const g = game(gameId), n = g.source === 'steam' ? mods.needs(gameId) : undefined
  if (!LINUX || !n || (!Object.keys(n.needs.env).length && !n.needs.start)) return
  const file = await localConfig(env), how = (now: string) => (on ? addOptions(now, n.needs) : dropOptions(now, n.needs)), title = g.customTitle || g.title
  if (!file) throw new Error('Steam isn’t set up on this PC yet.')
  const now = readOptions((await readText(file)) ?? '', n.app)
  if (on ? !hasOptions(now, n.needs) : how(now) !== now.trim()) {
    if (link?.heard && (await steamRuns(linuxProcesses, env))) {
      // Steam takes it from the plugin right away, without a restart.
      inSteamSoon.set(n.app, { gameId, on })
      link.changed()
      for (let i = 0; i < 20 && inSteamSoon.has(n.app); i++) await new Promise((r) => setTimeout(r, 500))
      if (!inSteamSoon.delete(n.app)) { toast('good', on ? `Steam starts ${title} with the mod now.` : `Steam starts ${title} without the mod again.`); return }
    }
    if (device.gaming) throw new Error(`Steam can’t change ${title}’s launch options from here in Gaming Mode. Open the launcher once in Desktop Mode, or install its plugin for Decky.`)
    const was = await online.client.close()
    try { await changeOptions(file, n.app, how) } finally { if (was) await online.client.open().catch(() => {}) }
    toast('good', on ? `Steam starts ${title} with the mod now.` : `Steam starts ${title} without the mod again.`)
  }
  await mods.lookAtSteam()
}

let cards: CardWindow | CardHelper | undefined
/** The game whose achievement is on the screen right now, and a moment longer. */
let cardNow: { id?: string; until: number } | undefined
const onCard: CardEvent = (what, c) => {
  if (what === 'here') cardNow = { id: c.id, until: Infinity }
  else if (what === 'gone') { if (cardNow) cardNow.until = Date.now() + 900 } else if (c.id) openMedals(c.id)
}
/** Over the game while one runs, otherwise in the launcher's own window. */
function openMedals(id: string, pad = false) {
  cardNow = undefined
  if (!library.games.has(id)) return
  if (runView?.phase === 'running' && canCover() && !win?.isFocused()) return void over!.show({ medals: id, pad })
  show()
  ask({ medals: id })
}
/** Over the game: a window of the launcher's own. In Gaming Mode its plugin for Decky does it, when that is installed. */
async function tellMedal(game: string, t: Pick<TrophyView, 'name' | 'about' | 'icon' | 'points' | 'rarity'>, id?: string) {
  if (device.gaming && link?.note({ title: `${t.name}${t.points ? `, ${t.points} ${t.points === 1 ? 'point' : 'points'}` : ''}`, text: t.about || game, kind: 'medal' })) return
  const raw = t.icon?.startsWith('https:') ? (await pictures.get(t.icon).catch(() => null))?.data : t.icon?.startsWith('art://medal/') ? await online.medals.icon(t.icon.slice(12)) : null, picture = raw ? nativeImage.createFromBuffer(raw) : undefined
  const card: Card = { name: t.name, game, id, points: t.points || undefined, rarity: t.rarity, sound: stored.settings.medalSound, icon: picture && !picture.isEmpty() ? picture.resize({ width: 128, height: 128, quality: 'best' }).toDataURL() : undefined }
  // Steam's session and X11 let a window lie over the game. On Wayland only a second process can do that, through X11.
  const wayland = LINUX && !device.gaming && !!process.env.WAYLAND_DISPLAY && app.commandLine.getSwitchValue('ozone-platform') !== 'x11'
  if (wayland && !process.env.DISPLAY) { if (Notification.isSupported()) new Notification({ title: `${t.name}${t.points ? `, ${t.points} points` : ''}`, body: t.about || game, icon: picture && !picture.isEmpty() ? picture : iconPath() }).on('click', () => { if (id) openMedals(id) }).show(); return }
  cards ??= wayland ? new CardHelper(onCard) : new CardWindow({ event: onCard, gamescope: device.gaming, solid: () => LINUX && !seeThrough(toolFile('koffi', 'koffi.node')), on: () => { const r = desk?.rect(); return r && screen.getDisplayMatching(screen.screenToDipRect(null, r)).bounds } })
  cards.show(card, { theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light', colors: stored.settings.colors, style: stored.settings.style, place: stored.settings.medalPlace })
}

/** Right after a game was installed: what it needs and doesn't have yet. */
async function readyParts(id: string, note: (s: string) => void) {
  const g = game(id)
  if (!LINUX || !needsProton(g, env) || g.inPrefix || g.emu || !(await wantedParts(g)).some((x) => x.on && !g.partsDone?.[x.part.id])) return
  note('Getting Proton ready')
  const build = await protons!.pick(g.proton ?? stored.settings.proton)
  await preparePrefix(protons!, build, ownPrefix(g))
  for (const f of await ensureParts(g, build, note)) toast('bad', `${g.customTitle || g.title}: ${f}`)
  g.prefix = await prefixRoot(ownPrefix(g))
  push()
}

/** Gaming Mode has no browser and no desktop: Steam opens links there, in the browser of its own menu. */
const openUrl = (u: string): Promise<void> => (!device.gaming ? shell.openExternal(u) : tellSteam(/^https?:/i.test(u) ? `steam://openurl/${u}` : u, () => shell.openExternal(u)))

/** Which of umu's fixes belong to a game. Setups of GOG and ZOOM Platform also leave their number when they came from somewhere else. */
async function fixesFor(g: Game): Promise<UmuKey | undefined> {
  const known = umuKey(g)
  if (known || !['folder', 'manual', 'mystore'].includes(g.source)) return known
  const gog = (await list(g.installDir)).map((f) => /^goggame-(\d+)\.info$/i.exec(f.name)?.[1]).find(Boolean)
  const root = gog ? undefined : await prefixRoot(ownPrefix(g)), zoom = root ? (await zoomStore.scan(await prefixEnv(env, root)).catch(() => [])).find((z) => samePath(z.installDir, g.installDir, false)) : undefined
  if (gog || zoom) { g.umu = gog ? { store: 'gog', code: gog } : { store: 'zoomplatform', code: zoom!.sourceId }; void library.save() }
  return g.umu
}

/** What a game's first rounds with the launcher in Steam's place were like. */
function tellHeard(g: Game, what: NonNullable<Ended>) {
  const title = g.customTitle || g.title
  if (what === 'ready') toast('good', `${title} runs without Steam. From its next start on, what you unlock in it counts here.`)
  else if (what === 'quit') toast('bad', `${title} closed right away while the launcher listened to its achievements. That is off for this game now.`)
  else ask({ heard: g.id })
}

async function play(id: string, choice?: 'local' | 'cloud' | 'skip'): Promise<PlayResult> {
  const g = game(id)
  if (runView) return { ok: false, error: 'Another game is still running.' }
  let player = g.emu && emus.playerOf(g.emu)
  if (g.emu && !player) { await emus.look(); player = emus.playerOf(g.emu) } // installed a moment ago?
  if (g.emu && !player) return { ok: false, needsEmulator: g.emu.system, names: namesFor(g.emu.system) }
  if (g.missing && g.owned) return { ok: false, needsInstall: true }
  if (online.downloads.of(id)?.status === 'running') return { ok: false, error: `${g.customTitle || g.title} is being updated right now.` }
  const lacks = g.own && !LINUX ? await online.helperMissing(g) : undefined
  if (lacks) return { ok: false, needsHelper: lacks }
  if (!g.launch && !g.emu) return { ok: false, needsExe: true }
  /** What is started: the game itself, or its emulator. */
  let run = g
  if (isEmu(g)) try {
    await emus.reread(player!.app)
    const launch = await emus.command(g.emu, player!)
    // Its emulator is followed by the program on Windows, and by the ROM it was given on Linux.
    run = { ...g, launch, installDir: LINUX ? launch.argv!.find((a) => a.startsWith('/') && a.includes(path.parse(g.emu.rom).name)) ?? g.emu.rom : launch.exe }
  } catch (e) { return { ok: false, error: errorText(e) } }
  const windows = needsProton(run, env)
  runView = { gameId: id, phase: 'checking', since: Date.now(), note: 'Checking saves' }
  push()
  if (LINUX) await writeAtomic(playingFile, JSON.stringify({ id, pid: process.pid })).catch(() => {})
  const notNow = () => { void fs.rm(playingFile, { force: true }).catch(() => {}) }
  const note = (s: string) => { if (runView) { runView = { ...runView, note: s }; push() } }
  let medals: Watch | null = null
  try {
    if (windows && !g.inPrefix && !g.prefix) {
      if (!(await prefixRoot(ownPrefix(g)))) await makeSkeleton(ownPrefix(g))
      g.prefix = await prefixRoot(ownPrefix(g))
    }
    if (choice === 'local' || choice === 'cloud') await engine.resolve(engineGame(g), choice)
    else if (choice !== 'skip' && cloud.status !== 'off' && wantsPull(g)) {
      await adoptSaves([g])
      const r = await engine.prepare(engineGame(g))
      if (r.action === 'conflict') { runView = null; push(); notNow(); return { ok: false, conflict: { ...r.info, gameId: id, title: g.customTitle || g.title } } }
      if (r.action === 'offline') toast('info', `${r.error} Playing with the saves on this PC.`)
      if (r.action === 'fetched') toast('good', `Got your newer save from ${r.from}.`)
    }
    let command = null
    if (windows) {
      note('Getting Proton ready')
      const build = await protons!.pick(g.proton ?? stored.settings.proton)
      if (g.own && !g.inPrefix) await online.helperReady(g, note)
      const failed = g.inPrefix || g.emu ? [] : await ensureParts(g, build, note)
      for (const f of failed) toast('bad', f)
      const fixes = g.emu ? undefined : await fixesFor(g)
      command = await protons!.command(build, g.inPrefix ? g.prefix! : ownPrefix(g), { steamId: g.emu ? undefined : g.steamAppId ?? db.find(engineGame(g))?.steam, umu: await umuIds.of(fixes), store: fixes?.store, along: g.inPrefix || path.basename(ownPrefix(g)).startsWith('store-'), direct: g.noUmu })
    }
    // What the mod's page on GitHub asks for on Linux. The person's own launch options stay, and only lists of libraries are put together.
    const own = windows ? mods.linux(g.id) : undefined, theirs = parseLaunchOptions(g.launchOptions ?? '').env, dlls = own?.env.WINEDLLOVERRIDES
    if (command && own) command = { ...command, env: { ...command.env, ...own.env, ...(dlls ? { WINEDLLOVERRIDES: overrides(dlls, theirs.WINEDLLOVERRIDES, process.env.WINEDLLOVERRIDES) } : {}) } }
    if (dlls && theirs.WINEDLLOVERRIDES) run = { ...run, launchOptions: (run.launchOptions ?? '').replace(/(^|\s)WINEDLLOVERRIDES=("[^"]*"|'[^']*'|\S*)/, '').trim() }
    if (own?.start && run.launch?.kind === 'exe' && path.basename(run.launch.exe).toLowerCase() === own.start[0].toLowerCase()) { const better = path.join(path.dirname(run.launch.exe), own.start[1]); if (await isFile(better)) run = { ...run, launch: { ...run.launch, exe: better } } }
    runView = { gameId: id, phase: 'starting', since: Date.now(), note: windows && command ? 'Starting with Proton' : undefined }
    push()
    const noticed = isEmu(g) ? await emus.watch(g, player as Player) : null
    if (g.own) { note('Signing in to the game'); run = { ...run, launch: await online.launchOf(g) } }
    // Recompiled games and a few others say what the player unlocks.
    medals = await online.medals.watch(run).catch(() => null)
    let unfollow = () => {}
    if (medals && run.launch?.kind === 'exe' && Object.keys(medals.env).length) run = { ...run, launch: { ...run.launch, env: { ...run.launch.env, ...medals.env } } }
    // Many games made with SDL minimize themselves when something else gets the keyboard, such as the launcher over them.
    if (LINUX && canCover() && run.launch?.kind === 'exe') run = { ...run, launch: { ...run.launch, env: { SDL_VIDEO_MINIMIZE_ON_FOCUS_LOSS: process.env.SDL_VIDEO_MINIMIZE_ON_FOCUS_LOSS ?? '0', ...run.launch.env } } }
    if (medals?.starter && command && run.launch?.kind === 'exe') {
      const { exe } = run.launch, dir = run.launch.cwd || path.dirname(exe)
      run = { ...run, launch: { ...run.launch, exe: toWine(exe), cwd: dir } }
      command = { ...command, cmd: [...command.cmd, medals.starter], env: { ...command.env, STEAM_COMPAT_INSTALL_PATH: g.installDir, STEAM_COMPAT_MOUNTS: [g.installDir, process.env.STEAM_COMPAT_MOUNTS].filter(Boolean).join(':') } }
    }
    if (g.source === 'riot') toast('info', 'Press Play in the Riot Client. Riot wants that for every start.')
    const began = Date.now()
    desk?.allow()
    const child = await start(run, run.launch!, env, { url: openUrl, file: (p) => shell.openPath(p) }, command)
    const names = new Set(g.emu ? [path.basename((run.launch as { exe: string }).exe).toLowerCase()] : (await findExes(g.installDir, g.title, env.platform, 6)).map((e) => path.basename(e.path).toLowerCase()))
    session = follow(run, child, env, names, () => {
      runView = { gameId: id, phase: 'running', since: Date.now() }
      padsFor(padFront)
      coverReady(true)
      online.setPlaying(g)
      unfollow = online.follow(g)
      push()
      if (stored.settings.minimizeOnPlay && !device.gaming) win?.minimize()
    })
    void session.done.then(async ({ minutes, seen }) => {
      session = null
      coverReady(false)
      online.setPlaying(null)
      unfollow()
      const heard = await medals?.stop(seen ? minutes : 0).catch(() => undefined)
      if (seen) {
        await online.ended(g, began, minutes).catch(() => {})
        g.trackedMinutes += minutes
        g.trackedLast = Date.now()
        if (g.playedMinutes !== undefined) g.playedMinutes += Math.round(minutes)
      } else toast('info', `${g.title} did not start, or could not be followed.`)
      if (windows && !g.inPrefix) g.prefix = await prefixRoot(ownPrefix(g))
      else if (LINUX && g.source === 'steam' && !g.prefix) await rescan()
      if (g.emu) await emus.reread(player!.app).catch(() => {})
      if (seen) await noticed?.()
      // Some games give their save to Steam's cloud. That folder is the launcher's own then, and gets backed up like others.
      const kept = await online.medals.ears.keeps(g)
      if (kept && !g.savePaths?.includes(kept)) { g.savePaths = [...(g.savePaths ?? []), kept]; g.savesFound = [...(g.savesFound ?? []), kept] }
      await library.save()
      // First the window over the game goes, so that it doesn't take the keyboard along when the launcher already has it.
      if (over?.alive) { await over.hide(false); over.drop() }
      if (seen && !device.gaming && !solo && win && !quitting) {
        // In fullscreen the controller has to work again right away. A window only comes back where it was.
        if (!LINUX && win.isFullScreen()) void toFront(win).catch(() => {}); else if (stored.settings.minimizeOnPlay) win.restore()
      }
      if (seen && noSavesYet(g) && stored.settings.findSaves) {
        runView = { gameId: id, phase: 'saving', since: Date.now(), note: 'Looking for its saves' }
        push()
        await new Promise((r) => setTimeout(r, 1500)) // the last writes of a closing game
        await learnSaves(g, began).catch((e) => console.error('saves', errorText(e)))
      }
      if (wantsAuto(g) && afterPlay()) {
        runView = { gameId: id, phase: 'saving', since: Date.now() }
        push()
        await new Promise((r) => setTimeout(r, 1500)) // the last writes of a closing game
        await backupAfter(g)
      }
      runView = null
      padsFor(padFront)
      push()
      notNow()
      if (heard) tellHeard(g, heard)
      if (quitting || (solo === id && seen)) void quitWhenIdle()
    })
    return { ok: true }
  } catch (e) {
    await medals?.stop(0).catch(() => {})
    online.setPlaying(null)
    runView = null
    push()
    notNow()
    return { ok: false, error: errorText(e) }
  }
}

/** A setup or an archive that came from a store: it waits on the list of installers, which opens. */
async function addSetup(file: string) {
  await installs.add([file])
  toast('good', `${path.basename(file)} is here. Start it from the list of installers.`)
  ask({ installers: true })
}
/** Runs a Windows setup in the prefix that a game has, or will have. */
async function runInOwnPrefix(id: string, file: string, args: string[], note: (s: string) => void) {
  const g = game(id), prefix = ownPrefix(g)
  note('Getting Proton ready')
  const build = await protons!.pick(g.proton ?? stored.settings.proton)
  await preparePrefix(protons!, build, prefix)
  note('Setting up')
  const root = await prefixRoot(prefix), drives = await linuxDrives(env)
  if (root) await mapDrives(root, drives)
  await runInPrefix(protons!, build, prefix, file, await Promise.all(args.map((a) => (root && /^(\/D|_\?)=.*\s/.test(a) ? withoutSpaces(root, a) : a))), path.dirname(file))
  g.prefix = await prefixRoot(prefix)
}
/** NSIS takes its folder without quotes only, which Wine adds when there is a space in it. So it gets a link without one. */
async function withoutSpaces(root: string, arg: string): Promise<string> {
  const at = arg.indexOf('=') + 1, dir = fromWine(arg.slice(at)), name = path.basename(dir).replace(/[^\w.-]+/g, '') || 'Game', link = path.join(root, 'drive_c', 'Games', name)
  await fs.mkdir(path.dirname(link), { recursive: true })
  await fs.mkdir(dir, { recursive: true })
  if ((await fs.readlink(link).catch(() => '')) !== dir) { await fs.rm(link, { force: true, recursive: false }).catch(() => {}); await fs.symlink(dir, link).catch(() => {}) }
  return `${arg.slice(0, at)}C:\\Games\\${name}`
}

// ---------------------------------------------------------------- everything the window can ask for

/** Fullscreen has no place for a second window, and a controller couldn't use it. */
const alone = () => device.gaming || !!win?.isFullScreen()
let choosing: { view: ChooserView; exts?: string[]; done(paths: string[]): void } | undefined
const pick = async (o: Electron.OpenDialogOptions): Promise<string[]> => {
  if (!alone()) { const r = await dialog.showOpenDialog(win!, o); return r.canceled ? [] : r.filePaths }
  choosing?.done([])
  const exts = o.filters?.[0]?.extensions
  return new Promise((ok) => {
    choosing = { view: { title: o.title ?? 'Choose a file', folder: !!o.properties?.includes('openDirectory'), many: !!o.properties?.includes('multiSelections'), at: o.defaultPath || env.home }, exts: exts?.includes('*') ? undefined : exts, done: (p) => { choosing = undefined; ok(p); push() } }
    push()
  })
}
const exeFilter = LINUX ? [] : [{ name: 'Programs', extensions: ['exe', 'bat', 'cmd'] }]

const handlers: Handlers = {
  state: async () => state(),
  detectStores: async () => { const { views } = await library.detect(stored.settings.stores); push(); return views },
  async chooseStores(ids) {
    // The next step of the setup asks about achievements for old games, if there are emulators.
    if (!stored.setupDone) void emus.look().then(push).catch(() => {})
    const known = new Set(library.stores.map((s) => s.id))
    stored.settings.stores = ids.filter((i) => known.has(i))
    stored.settings.askedStores = [...new Set([...stored.settings.askedStores, ...library.stores.filter((s) => s.found).map((s) => s.id)])]
    newStores = []
    for (const g of [...library.games.values()]) if (known.has(g.source as StoreId) && !stored.settings.stores.includes(g.source as StoreId)) g.missing = true
    await saveStored()
    void rescan()
  },
  async finishSetup() { stored.setupDone = true; await saveStored(); push() },
  async dismissNewStores() { stored.settings.askedStores = [...new Set([...stored.settings.askedStores, ...newStores])]; newStores = []; await saveStored(); push() },
  rescan,
  pickFolder: async (title, startAt) => (await pick({ title, defaultPath: startAt, properties: ['openDirectory', 'createDirectory'] }))[0] ?? null,
  pickExe: async (dir) => (await pick({ title: 'Choose the program that starts the game', defaultPath: dir, properties: ['openFile'], filters: exeFilter }))[0] ?? null,
  scanFolder: async (dir) => { if (!(await isDir(dir))) throw new Error('That folder doesn’t exist.'); return recomps.candidates(await scanGameFolder(dir, env.platform, (d) => library.hasDir(d)), (d, exe) => (exe ? library.hasProgram(exe) : library.hasDir(d))) },
  async addFolderGames(dir, picks) {
    const ok = []
    for (const p of picks) if (p?.exe && (await isFile(p.exe)) && (await isDir(p.dir))) ok.push({ ...p, recomp: await recompOf(p.dir, p.exe) })
    await library.addPicks(ok.filter((p) => !p.alone))
    await library.addPicks(ok.filter((p) => p.alone), 'manual')
    if (!stored.settings.gameFolders.some((f) => pathKey(f, !LINUX) === pathKey(dir, !LINUX))) stored.settings.gameFolders.push(dir)
    await saveStored()
    await refreshLinux()
    push()
    void fetchCovers()
    return ok.length
  },
  async forgetFolder(dir) { stored.settings.gameFolders = stored.settings.gameFolders.filter((f) => f !== dir); await saveStored(); push() },
  async addGame(title, file) {
    if (!(await isFile(file))) throw new Error('That program doesn’t exist.')
    const [id] = await library.addPicks([{ dir: path.dirname(file), title, exe: file, recomp: await recompOf(path.dirname(file), file) }], 'manual')
    await refreshLinux()
    pushNow()
    void fetchCovers()
    return id!
  },
  async recompOf(file) {
    const r = (await isFile(file)) ? await recomps.identify(path.dirname(file), [file]).catch(() => null) : null
    return r && { title: r.name, recomp: { game: r.game, system: r.system } }
  },
  listExes: async (id) => findExes(game(id).installDir, game(id).title, env.platform, 6),
  async updateGame(id, p) {
    const g = game(id)
    for (const k of ['customTitle', 'launchOptions', 'winePrefix', 'proton'] as const) if (k in p) g[k] = p[k] ? String(p[k]) : undefined
    for (const k of ['favorite', 'hidden', 'saveAuto', 'savePull', 'noUmu'] as const) if (k in p) g[k] = !!p[k]
    if ('winePrefix' in p) await refreshLinux()
    // The new name may be the one that box art is filed under.
    if ('customTitle' in p && g.emu && !g.customCover) { await covers.forget(id, true); boxArt.forget(id); g.cover = Date.now() }
    await library.save()
    push()
  },
  async setStart(id, n) {
    const g = game(id), s = g.own?.starts?.[Number(n)]
    if (!s) return
    g.launch = { kind: 'exe', exe: s.exe, args: s.args, cwd: s.cwd }
    await library.save()
    push()
  },
  async setExe(id, file) {
    if (!(await isFile(file))) throw new Error('That program doesn’t exist.')
    const g = game(id)
    g.launch = { kind: 'exe', exe: file, cwd: path.dirname(file) }
    g.launchPicked = true
    await library.save()
    push()
  },
  async setCover(id, kind) {
    const f = (await pick({ title: kind === 'hero' ? 'Choose a background' : 'Choose a cover', properties: ['openFile'], filters: [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif'] }] }))[0]
    if (!f) return
    await covers.setCustom(game(id), f, kind === 'hero' ? 'hero' : 'cover')
    await library.save()
    push()
  },
  romFind: (folders, assign) => emus.find(folders?.map(String), assign),
  async romAdd(choice) {
    const n = await emus.add({ off: choice.off ?? [], players: choice.players ?? {}, skip: choice.skip ?? [] })
    push()
    void online.lookAtRoms().catch(() => {})
    return n
  },
  async romForget(dir) { await emus.forgetFolder(dir); push() },
  async setPlayer(system, player, id) {
    if (id) { const g = game(id); if (g.emu) g.emu.player = player || undefined; await library.save() } else await emus.setDefault(system, player)
    push()
  },
  async addEmulator(system) {
    const f = (await pick({ title: system ? `Choose the emulator for ${systemName(system)}` : 'Choose an emulator', properties: ['openFile'], filters: exeFilter }))[0]
    if (!f) return null
    try { return await emus.addOwn(f, system) } finally { push() }
  },
  async removeEmulator(key) { await emus.removeOwn(key); push() },
  async removeGame(id) { const g = game(id); await online.letGo(g); library.games.delete(g.id); await emus.skip(g); await covers.forget(id); await library.save(); push() },
  play,
  async endSession() { session?.end() },
  async closeGame(force) { await over?.hide(false); await session?.close(!!force) },
  async overLeave(to, a) {
    await over?.hide(to !== 'launcher')
    if (to === 'launcher') { show(); if (win) await toFront(win); if (a) ask(a) }
  },
  async overShow() { if (runView?.phase === 'running' && canCover()) await over!.show() },
  async gameBar(take) {
    if (LINUX) return null
    const key = 'HKCU\\Software\\Microsoft\\GameBar', name = 'UseNexusForGameBarEnabled'
    if (take !== undefined) await run('reg.exe', ['add', key, '/v', name, '/t', 'REG_DWORD', '/d', take ? '0' : '1', '/f'])
    return Object.values(await env.reg(key).catch(() => ({}) as RegTree))[0]?.values[name.toLowerCase()] !== '0'
  },
  async backup(id) {
    const g = game(id)
    const r = await engine.backup(engineGame(g), 'manual')
    if (r.uploaded) { stored.lastSync = Date.now(); await saveStored() }
    toast(r.conflict ? 'info' : 'good', r.conflict ? 'Another PC has newer progress. Choose which save to keep.' : r.uploaded ? 'Save uploaded.' : r.made ? 'Save backed up on this PC.' : 'Nothing changed since the last save.')
  },
  backupAll: async () => { await backupAll(false) },
  copiesUsed: () => engine.used(),
  saves: (id) => engine.snapshots(engineGame(game(id))),
  locations: (id) => engine.locations(engineGame(game(id))),
  async addSavePath(id, kind) {
    const g = game(id)
    const p = (await pick({ title: kind === 'folder' ? 'Choose the save folder' : 'Choose the save file', defaultPath: g.prefix ? path.join(g.prefix, 'drive_c', 'users') : undefined, properties: [kind === 'folder' ? 'openDirectory' : 'openFile', 'showHiddenFiles'] }))[0]
    if (!p) return
    const problem = await savePathProblem(p, engineGame(g), env)
    if (problem) throw new Error(problem)
    g.savePaths = [...new Set([...(g.savePaths ?? []), p])]
    await library.save()
    push()
  },
  async removeSavePath(id, p) {
    const g = game(id)
    // Found by the launcher, but wrong: it won't suggest this one again.
    if (g.savesFound?.includes(p)) { g.savesNot = [...new Set([...(g.savesNot ?? []), p])].slice(-40); g.savesFound = g.savesFound.filter((x) => x !== p) }
    g.savePaths = g.savePaths?.filter((x) => x !== p)
    await library.save()
    push()
  },
  async restore(id, snap) {
    if (runView?.gameId === id) throw new Error('Close the game first.')
    const g = game(id)
    if (needsProton(g, env) && !g.prefix && !g.inPrefix) { await makeSkeleton(ownPrefix(g)); g.prefix = await prefixRoot(ownPrefix(g)) }
    const r = await engine.restore(engineGame(g), snap)
    toast('good', `${g.customTitle || g.title} goes on from the save you picked.`)
    return r
  },
  conflict: async (id): Promise<ConflictInfo | null> => { const g = game(id); const c = await engine.conflict(engineGame(g)); push(); return c && { ...c, gameId: id, title: g.customTitle || g.title } },
  async resolve(id, choice) { await engine.resolve(engineGame(game(id)), choice); stored.lastSync = Date.now(); await saveStored() },
  async openPath(p) { if (await isDir(p)) await shell.openPath(p); else if (await isFile(p)) shell.showItemInFolder(p) },
  async openLink(u) { if (/^https:\/\//.test(u) || /^http:\/\/(127\.0\.0\.1|localhost):53682\//.test(u) || u === cloud.link) await openUrl(u) },
  async setSettings(p) {
    const s = stored.settings
    const before = s.cloudFolder
    for (const k of ['copies', 'uploadAfterPlay', 'fetchBeforePlay', 'umu', 'minimizeOnPlay', 'closeToTray', 'openAtLogin', 'updateNotices', 'updateAuto', 'modOffers', 'startFullscreen', 'playButtons', 'batteries', 'padFullReports', 'askInstall', 'autoUpdateGames', 'sharePlaying', 'gamePass', 'riotLocal', 'chat', 'medals', 'medalNotes', 'medalSound', 'findSaves', 'recomps', 'nameAsked', 'overGame', 'hear'] as const) if (typeof p[k] === 'boolean') s[k] = p[k]
    if (p.theme && ['system', 'dark', 'light'].includes(p.theme)) { s.theme = p.theme; nativeTheme.themeSource = p.theme; paintTitleBar() }
    if (p.style && ['usual', 'aero', 'glass'].includes(p.style)) { s.style = p.style; paintTitleBar(); win?.setBackgroundColor(backColor()) }
    if (typeof p.tint === 'number') s.tint = Math.min(100, Math.max(0, Math.round(p.tint) || 0))
    if ('colors' in p) { s.colors = cleanColors(p.colors); paintTitleBar(); win?.setBackgroundColor(backColor()) }
    if (p.padConfirm && ['auto', 'south', 'east'].includes(p.padConfirm)) s.padConfirm = p.padConfirm
    if (p.medalPlace && CARD_PLACES.includes(p.medalPlace)) s.medalPlace = p.medalPlace
    if (p.padLook && /^[a-z0-9]{2,9}$/.test(p.padLook)) s.padLook = p.padLook
    if ('padFullReports' in p || 'overGame' in p) { padsFor(padFront); coverReady() }
    if (typeof p.keep === 'number') s.keep = Math.min(500, Math.max(1, Math.round(p.keep) || 1))
    if (typeof p.proton === 'string') s.proton = p.proton
    if (typeof p.installDir === 'string' && (!p.installDir || path.isAbsolute(p.installDir))) s.installDir = p.installDir
    if ('profileFrom' in p) s.profileFrom = p.profileFrom
    if ('wow' in p) s.wow = p.wow && ['us', 'eu', 'kr', 'tw'].includes(p.wow.region) && p.wow.realm.trim() && p.wow.name.trim() ? { region: p.wow.region, realm: p.wow.realm.trim().slice(0, 40), name: p.wow.name.trim().slice(0, 24) } : undefined
    if (typeof p.cloudFolder === 'string' && p.cloudFolder.trim()) s.cloudFolder = p.cloudFolder.trim()
    await saveStored()
    if ('openAtLogin' in p && !portable) await setLogin(s.openAtLogin)
    if ('closeToTray' in p) syncTray()
    if (p.batteries) void batteries.refresh(); else if (p.batteries === false) batteries.stop()
    if ('sharePlaying' in p) void online.present()
    if ('gamePass' in p && online.has('xbox')) void online.reload('xbox')
    if ('riotLocal' in p) online.riotChanged()
    if ('chat' in p) online.syncChats()
    if (p.medals) void online.loadMedals()
    if (before !== s.cloudFolder && stored.cloud) await useCloud(stored.cloud, true)
    carry.soon()
    push()
  },
  async cloudConnect(id, method, values) {
    if (cloud.status === 'connecting') return
    const back = cloud
    cancelConnect = false
    const p = providerById(id)
    cloud = { status: 'connecting', provider: id, method, folder: stored.settings.cloudFolder, message: `Connecting to ${p?.name ?? 'the cloud'}…` }
    push()
    const ui: ConnectUi = {
      deviceName: stored.device.name, cancelled: () => cancelConnect, fetch: fetchNet, open: (u) => void openUrl(u),
      status: (message, link) => { if (!cancelConnect) { cloud = { ...cloud, message, link: link ?? cloud.link, prompt: undefined }; push() } },
      ask: (prompt) => new Promise((ok) => { answer = (v) => { answer = null; cloud = { ...cloud, prompt: undefined, message: 'Checking…' }; push(); ok(v) }; cloud = { ...cloud, prompt }; push() }),
    }
    try {
      const c = await connect(rc, id, method, values, stored.settings.cloudFolder, path.join(dataDir, 'tmp'), ui)
      // Another PC may have stored its saves here when the launcher was still called Savepoint.
      if (stored.settings.cloudFolder === DEFAULTS.cloudFolder) {
        const saves = async (folder: string) => (await openCloud(rc, c, folder).list('', true)).some((f) => f.path.endsWith('.zip'))
        if (!(await saves(DEFAULTS.cloudFolder)) && (await saves(OLD_NAME).catch(() => false))) stored.settings.cloudFolder = OLD_NAME
      }
      const old = stored.cloud
      stored.cloud = c
      await saveStored()
      if (old?.remote) await rc.call('config/delete', { name: old.remote }).catch(() => {})
      await useCloud(c, true)
      toast('good', `Connected to ${p!.name}.`)
      void backupAll(true)
    } catch (e) {
      cloud = back.status === 'connecting' ? { status: 'off', folder: stored.settings.cloudFolder } : back
      push()
      if (!cancelConnect) throw e
    }
  },
  async cloudAnswer(v) { answer?.(String(v)) },
  async cloudCancel() { cancelConnect = true; answer?.(''); await rc.stop() },
  async cloudDisconnect() {
    const old = stored.cloud
    stored.cloud = null
    stored.cloudName = undefined
    await saveStored()
    if (old?.remote) await rc.call('config/delete', { name: old.remote }).catch(() => {})
    await useCloud(null, true)
  },
  cloudGuessFolder: (id) => guessFolder(id, env),

  async protonVersions(f, fresh) { const r = await protons!.check(f, fresh); push(); return r },
  async protonDownload(f, name) {
    const rel = protons!.releases[f]?.find((r) => r.name === name)
    if (!rel) throw new Error('That version is no longer offered.')
    await protons!.download(rel)
    push()
    toast('good', `${name} is ready.`)
  },
  async protonRemove(id) { await protons!.remove(id); if (stored.settings.proton === id) { stored.settings.proton = 'latest:ge'; await saveStored() } push() },
  async setSteamTool(id, name) {
    const g = game(id)
    const root = await steamRoot(env)
    const file = root && path.join(root, 'config', 'config.vdf')
    const text = file && (await readText(file))
    if (!file || !text) throw new Error('Steam’s settings file was not found.')
    if ((await linuxProcesses()).some((p) => p.name === 'steam')) throw new Error('Close Steam first. It would undo the change when it closes.')
    const next = setSteamTool(text, g.steamAppId!, name)
    if (steamTool(next, g.steamAppId!) !== name) throw new Error('Steam’s settings file has a layout that the launcher doesn’t know, so nothing was changed.')
    await writeAtomic(`${file}.rgl-backup`, text)
    await writeAtomic(file, next)
    await refreshLinux()
    push()
  },
  async parts(id): Promise<PartView[]> {
    const g = game(id)
    const choice = g.proton ?? stored.settings.proton
    const now = choice.startsWith('latest:') ? protons?.builds.filter((b) => b.family === choice.slice(7)).map((b) => b.id) ?? [] : [choice]
    return (await wantedParts(g)).map(({ part, on, needed }) => ({ id: part.id, name: part.name, from: part.from, on, needed: needed || undefined, ready: now.includes(g.partsDone?.[part.id] ?? '-') }))
  },
  async setPart(id, part, on) {
    const g = game(id)
    const cur = new Set((await wantedParts(g)).filter((x) => x.on).map((x) => x.part.id))
    if (on) cur.add(part); else cur.delete(part)
    g.parts = [...cur]
    await library.save()
    push()
  },
  async installParts(id) {
    const g = game(id)
    if (runView) throw new Error('A game is running.')
    runView = { gameId: id, phase: 'checking', since: Date.now(), note: 'Getting Proton ready' }
    push()
    try {
      const build = await protons!.pick(g.proton ?? stored.settings.proton)
      const failed = await ensureParts(g, build, (s) => { runView = { ...runView!, note: s }; push() }, true)
      g.prefix = await prefixRoot(ownPrefix(g))
      if (failed.length) throw new Error(failed.join(' '))
      toast('good', 'Prerequisites are installed.')
    } finally { runView = null; push() }
  },

  async addInstallers() {
    const files = await pick({
      title: 'Choose installers, archives or disc images', properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Installers, archives and disc images', extensions: ['exe', 'msi', 'sh', 'zip', '7z', 'rar', 'iso', 'img', 'tar', 'gz', 'xz', 'bz2', 'zst', 'tgz', 'cab', '001'] }, { name: 'All files', extensions: ['*'] }],
    })
    // Leave out the later parts of a split archive; 7-Zip finds them by itself.
    await installs.add(files.filter((f) => !/\.part0*([2-9]|\d{2,})\.rar$/i.test(f) && !/\.(bin|r\d\d)$/i.test(f)).filter((f) => ARCHIVE.test(f) || /\.(exe|msi|sh)$/i.test(f)))
  },
  changeInstaller: (id, p) => installs.change(id, p),
  async startInstalls(p) { void installs.start(p) },
  async skipInstall(id) { installs.skip(id) },
  async pickInstalled(id, file) { await installs.pick(id, file); void fetchCovers() },
  async pickInstalledDir(id) {
    const i = installs.items.find((x) => x.id === id)
    const at = i?.prefix && (await prefixRoot(i.prefix))
    const d = (await pick({ title: 'Choose the folder the game was installed to', defaultPath: at ? path.join(at, 'drive_c') : undefined, properties: ['openDirectory', 'showHiddenFiles'] }))[0]
    if (d) await installs.pickDir(id, d)
  },
  async finishInstalls() { installs.finish() },

  async modAnswer(gameId, mod, a) {
    modsAsked.add(`${gameId} ${mod}`)
    if (a === 'never') { stored.settings.modsMuted = [...new Set([...stored.settings.modsMuted, mod])]; await saveStored() }
    push()
    if (a === 'yes') await handlers.modInstall(gameId, mod)
  },
  modSteam: (gameId) => modInSteam(gameId, true),
  async modInstall(gameId, mod) {
    if (runView?.gameId === gameId) throw new Error('Close the game first.')
    modsAsked.add(`${gameId} ${mod}`)
    const v = mods.views([]).find((m) => m.gameId === gameId && m.id === mod)
    await mods.install(gameId, mod)
    toast('good', `${v?.name ?? 'The mod'} is installed.`)
    if (LINUX) await modInSteam(gameId, true).catch((e) => toast('info', errorText(e)))
  },
  async modRemove(gameId) {
    if (runView?.gameId === gameId) throw new Error('Close the game first.')
    await mods.remove(gameId)
    toast('good', 'The mod is removed.')
    if (LINUX) await modInSteam(gameId, false).catch((e) => toast('info', errorText(e)))
  },
  async modAskAgain(mod) {
    stored.settings.modsMuted = stored.settings.modsMuted.filter((m) => m !== mod)
    for (const k of modsAsked) if (k.endsWith(` ${mod}`)) modsAsked.delete(k)
    await saveStored()
    push()
  },
  async fullscreen(on) { if (device.gaming) bigView = !!on; else win?.setFullScreen(!!on); push() },
  shopLook: async (shop, url) => shops.look(shop, String(url)),
  async shopTake(shop, ref) { if (!(shop === 'gamejolt' && /^\d+$/.test(ref)) && !(shop === 'itch' && /^https:\/\//.test(ref))) throw new Error('This game can’t be added from here.'); const id = await online.take(shop as 'gamejolt' | 'itch', ref); void fetchCovers(); return id },
  async shopLeft(shop, moved) { if (moved) online.visited(shop) },
  async fetchClear(id) { shops.act(id) },
  chatOpen: async (id) => online.chats.enter(String(id)),
  async chatClose(id) { online.chats.hide(id && String(id)) },
  chatOlder: (id) => online.chats.older(String(id)),
  chatSend: (id, text) => online.chats.say(String(id), String(text)),
  chatAgain: (id, m, retry) => online.chats.again(String(id), String(m), !!retry),
  async chatPage(id) {
    const p = online.chatPage(String(id))
    if (!p) return
    const ses = webSession.fromPartition(p.partition), w = stage.open(p.store, { webPreferences: { partition: p.partition, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false } })
    ses.setUserAgent(plainAgent(ses.getUserAgent()))
    ses.setPermissionRequestHandler((_w, _k, ok) => ok(false))
    w.web.on('did-navigate', (_e, url) => w.name(new URL(url).host))
    w.web.setWindowOpenHandler(({ url }) => { if (/^https:/i.test(url)) setImmediate(() => void w.web.loadURL(url).catch(() => {})); return { action: 'deny' } })
    void w.web.loadURL(p.url).catch(() => {})
  },
  async invite(id, g) { const r = await online.invite(String(id), g && String(g)); if (r.how === 'copy') clipboard.writeText(r.text!); return { how: r.how, title: r.title } },
  join: (id, m) => online.join(String(id), m && String(m)),
  answerInvite: (id, yes) => online.answerInvite(String(id), !!yes),
  async stagePlace(b) { stage.place(b) },
  async stagePad(p) { stage.pad(p) },
  async stageClose() { stage.close() },
  chooserList: (dir, make) => listFolder(String(dir), choosing?.view.folder ? undefined : choosing?.exts ?? [], make && String(make), env),
  async chooserDone(p) { choosing?.done(p.map(String)) },
  async keyboard(on) { if (device.gaming) await openUrl(on ? KEYBOARD.open : KEYBOARD.close) },
  async steamAdd(id) {
    if (!shortcuts) throw new Error('This only works on Linux.')
    const g = id ? game(String(id)) : undefined, icon = path.join(dataDir, 'icon.png')
    await fs.copyFile(iconPath(), icon).catch(() => {})
    if (g) await covers.ensure(g).catch(() => {})
    await shortcuts.add(g ? { title: g.customTitle || g.title, game: g.id, cover: covers.file(g.id, 'cover'), hero: covers.file(g.id, 'hero') } : { title: 'Reborn Game Launcher', icon, ...(await steamArt()) })
    inSteam = await shortcuts.have()
    push()
    toast('good', `${g ? g.customTitle || g.title : 'Reborn Game Launcher'} is in your Steam library now${device.gaming || (await steamRuns(linuxProcesses, env)) ? '' : '. Steam shows it the next time it starts'}.`)
  },
  async steamRemove(id) { if (!shortcuts) return; await shortcuts.remove({ game: id ? game(String(id)).id : undefined }); inSteam = await shortcuts.have(); push() },
  async batteryReport(list) {
    batteries.report((Array.isArray(list) ? list : []).slice(0, 8).map((b) => ({ id: String(b.id).slice(0, 80), name: String(b.name).slice(0, 80), kind: b.kind === 'pc' ? 'pc' : 'controller', percent: Math.min(100, Math.max(0, Math.round(Number(b.percent) || 0))), rough: b.rough || undefined, charging: b.charging || undefined })))
  },
  async useSettings(id) {
    const n = await carry.use(id === null ? null : String(id))
    if (n) toast('good', id === 'back' ? 'Your settings from before are back.' : 'Those settings are in use now.')
  },
  async batteryRefresh() { await batteries.refresh() },
  async headsets(what) {
    const h = batteries.headsets
    if (what === 'get') { await h.get(fetchNet, (b, want) => { if (createHash('sha256').update(b).digest('hex') !== want) throw new Error('The download arrived damaged. Try again.') }); await batteries.more(true) }
    if (what === 'remove') { await h.remove(); await batteries.more(true) }
    const p = await h.program()
    return { there: !!p, own: !!p && path.dirname(p).startsWith(path.join(dataDir, 'headsetcontrol')), found: batteries.headsetCount, command: LINUX && p ? `"${p}" -u | sudo tee /etc/udev/rules.d/70-headsets.rules && sudo udevadm control --reload-rules && sudo udevadm trigger` : undefined }
  },
  async padLearn(id) { pads?.learn(typeof id === 'number' ? id : undefined) },
  async padMap(guid, line) {
    const rest = (stored.settings.padMaps ?? []).filter((m) => mapGuid(m) !== guid)
    if (line !== undefined && (!/^[0-9a-f]{32},[^\r\n]{4,900}$/.test(line) || mapGuid(line) !== guid)) throw new Error('This controller couldn’t be saved.')
    stored.settings.padMaps = line ? [...rest, line].slice(-40) : rest
    pads?.maps(stored.settings.padMaps)
    await saveStored(); push()
  },
  async padRumble(id) { pads?.rumble(Number(id)) },
  async signIn(id, v) { await online.signIn(id, v); rate() },
  signOut: (id) => online.signOut(id),
  async protonDb(id) { const g = LINUX ? library.games.get(id) : undefined, app = g && !g.emu ? steamIdOf(g) : undefined; return app ? protonDb.of(app) : null },
  async linuxTools() {
    if (!LINUX) return { tools: [], emulation: [] }
    await lookForDecky()
    const roms = await findRomFolders(env, []), d = device.name || hasGamingMode() || (await isDir(path.join(env.home, 'homebrew'))) ? { ...(await decky(env)), zip: pluginVersion } : undefined
    return { tools: await launchTools(env), decky: d, emulation: roms.filter((r) => /^(EmuDeck|RetroDECK)$/.test(r.from)).map((r) => ({ name: r.from, path: r.path, added: emus.view().folders.some((f) => f === r.path) })) }
  },
  async deckyGet() {
    if (!LINUX) throw new Error('Decky Loader is for Linux.')
    if (device.gaming) throw new Error('Decky’s installer only works in Desktop Mode. Press the Steam button, choose Power, then Switch to Desktop, and open the launcher there.')
    for (const p of ['zenity', 'jq', 'curl']) if (!(await run('which', [p]).catch(() => ''))) throw new Error(`Decky’s installer needs the program ${p}, which isn’t on this PC.`)
    const r = await fetchNet(DECKY_SETUP, { signal: AbortSignal.timeout(60_000) }).catch(() => null), text = r?.ok ? await r.text() : ''
    if (!text.startsWith('#!')) throw new Error('Decky’s installer couldn’t be downloaded. Try again later.')
    const f = path.join(dataDir, 'tmp', 'decky-installer.sh')
    await writeAtomic(f, text)
    await new Promise<void>((ok, no) => { const p = spawn('bash', [f], { env: cleanEnv(), stdio: 'ignore' }); p.once('error', no); p.once('exit', () => ok()) })
    await fs.rm(f, { force: true })
    await lookForDecky()
    if (!(await decky(env)).here) return
    toast('good', 'Decky Loader is installed. You find it in Gaming Mode, behind the … button.')
  },
  async deckyZip() {
    const to = path.join(env.home, 'Downloads', PLUGIN_ZIP)
    await fs.mkdir(path.dirname(to), { recursive: true })
    await writeAtomic(to, await fs.readFile(path.join(pluginDir, 'plugin.zip')))
    return to
  },
  async artConnect(source, values) { await artwork.connect(source, values, (p) => askSignIn(win, p, alone() ? stage : undefined)); push() },
  async artForget(source) { await artwork.forget(source); if (source === 'steamgriddb') await forgetSignIn(GRIDDB_PARTITION); push() },
  async artFor(id, kind) { return artwork.for(asConsole(game(id)), kind === 'hero' ? 'hero' : 'cover') },
  artLook(id, kind, source, want, words) {
    // SteamGridDB knows the PC versions by their own names. The others know the console game.
    const g = game(id), own = source === 'steamgriddb' && g.recomp ? g.customTitle || g.title : undefined
    return artwork.look(own ? g : asConsole(g), kind === 'hero' ? 'hero' : 'cover', source, want ? String(want) : undefined, words ? String(words) : own)
  },
  async artUse(id, kind, source, url) {
    const g = game(id), b = await artwork.get(source, String(url))
    await covers.setCustom(g, (kind === 'cover' && b.length > 900_000 && smallCover(b)) || b, kind === 'hero' ? 'hero' : 'cover')
    await library.save()
    push()
  },
  rockstarSite: (on) => (on ? online.signInRockstar() : online.signOutRockstar()),
  launchers: () => launchers.view(),
  launcherGet: async (id) => launchers.get(id),
  launcherOpen: (id) => launchers.open(id),
  async refreshAccounts() { await online.refresh(); rate() },
  async storeFolder() {
    const d = (await pick({ title: 'Choose a folder with installers, archives or disc images', properties: ['openDirectory'] }))[0]
    if (!d) return false
    await online.depot.addFolder(d)
    return true
  },
  storeBrowse: (a, u, p) => online.depot.browse(String(a), String(u), String(p)),
  storeNet: (a, u, p) => online.depot.addNet(String(a), String(u), String(p)),
  storeForget: (id) => online.depot.remove(String(id)),
  storeName: (n) => online.depot.rename(cleanText(n, 40)),
  storeLook: (now) => online.depot.look(!!now),
  async storePassword(id, p) { online.depot.setPassword(game(id).sourceId, String(p)) },
  async storeHere(id) {
    const g = game(id), d = (await pick({ title: `Where is ${g.customTitle || g.title}?`, defaultPath: LINUX ? (g.prefix ? path.join(g.prefix, 'drive_c') : undefined) : undefined, properties: ['openDirectory'] }))[0]
    if (!d) return false
    await online.isHere(id, d)
    return true
  },
  installPlan: (id, c) => online.plan(id, c),
  install: (id, c) => online.install(id, c),
  openElsewhere: (id) => online.openElsewhere(id),
  getHelper: (id) => online.getHelper(id),
  refreshGame: (id, kind) => online.refreshGame(id, kind),
  async uninstall(id, anyway) {
    if (runView?.gameId === id) throw new Error('Close the game first.')
    // Some games keep their saves in their own folder, so these are put somewhere safe first.
    if (!anyway) await engine.backup(engineGame(game(id)), 'manual').catch((e) => { throw new Error(`Its saves couldn’t be backed up, so nothing was deleted. ${errorText(e)}`) })
    return online.uninstall(id)
  },
  download: (id, what) => online.downloads.act(id, what),
  trophies: (id, fresh) => online.trophyList(id, !!fresh),
  async trophyPage() { return online.trophyPage() },
  async medalTry() { const r = online.trophies.recent[0]; await tellMedal(r ? library.games.get(r.game)?.title ?? '' : 'Reborn Game Launcher', r?.points ? r : { name: 'Hello there', points: 25 }, r?.game) },
  medalTick: (id, medal, on) => online.tick(id, String(medal), !!on),
  medalHear: (id, on) => online.hear(id, !!on),
  galaxySetup: (id) => online.galaxySetup(id),
  galaxyService: (remove) => online.medals.galaxy.service(remove),
  medalLists: (id, words) => online.medals.choices(game(id), words ? String(words).slice(0, 300) : undefined),
  medalPick: (id, c) => online.pickMedals(id, c === undefined ? undefined : c === null ? { kind: 'none', id: '' } : { kind: c.kind, id: String(c.id), title: String(c.title) }),
  async medalFile(id) {
    const g = game(id), [f] = await pick({ title: `Achievements of ${g.customTitle || g.title}`, properties: ['openFile'], filters: [{ name: 'Lists of achievements', extensions: ['json'] }] })
    return f ? online.medalFile(id, f) : online.trophyList(id, false)
  },
  profile: () => online.profile(),
  async setProfile(p) {
    const s = stored.settings
    if (typeof p.name === 'string') s.profileName = cleanText(p.name, 32) || undefined
    if (p.picture === 'none' || online.views().some((a) => a.id === p.picture)) { s.profilePicture = p.picture; await fs.rm(ownPicture(), { force: true }) }
    s.nameAsked = true
    stored.profileAt = Date.now()
    await saveStored()
    carry.soon(4000)
    push()
  },
  async pickPicture() {
    const f = (await pick({ title: 'Choose your picture', properties: ['openFile'], filters: [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif'] }] }))[0]
    if (!f) return false
    const raw = await fs.readFile(f), data = squarePicture(raw) ?? raw
    if (pictureKind(data) === 'application/octet-stream') throw new Error('The launcher can’t read this picture. PNG and JPG files always work.')
    if (data.length > 8_000_000) throw new Error('This picture is too large. Choose one below 8 MB.')
    await writeAtomic(ownPicture(), data)
    stored.settings.profilePicture = Date.now()
    stored.settings.nameAsked = true
    stored.profileAt = Date.now()
    await saveStored()
    carry.soon(4000)
    push()
    return true
  },
  async setDeviceName(name) {
    // The cloud and the saves hold on to this very object.
    stored.device.name = cleanText(name, 40) || usualDevice()
    await saveStored()
    push()
  },
  async power(how) {
    if (LINUX) return
    void quitWhenIdle(() => { spawn('shutdown', [how === 'restart' ? '/r' : '/s', '/t', '0'], { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref() })
  },
  async quit() { void quitWhenIdle() },
  async shade(on) { shaded = !!on; paintTitleBar() },
  async updateCheck() { await updater.check(true) },
  async updateCancel() { updater.cancel() },
  async newsRead() { stored.news = undefined; await saveStored(); push() },
  async updateAnswer(a) {
    if (a === 'yes') return updater.install()
    updater.later()
    if (a === 'never') { stored.settings.updateNotices = false; await saveStored(); toast('info', 'You won’t be asked about new versions. Settings, App turns this back on.'); push() }
  },
  async copyText(t) { clipboard.writeText(String(t).slice(0, 2000)) },
}

// ---------------------------------------------------------------- window, tray, start and end

/** The window's buttons lie on the page's own background; only their signs have a color. */
const SIGNS = { dark: { on: '#b4c5d6', shaded: '#4d5a68' }, light: { on: '#3b566c', shaded: '#2b3f50' } }
const BAR_HEIGHT = 52
/** Seen for a moment, until the picture behind the page is there. */
const STYLES = { aero: { dark: '#04303f', light: '#a9dcf7' }, glass: { dark: '#0a1a33', light: '#dcedff' } }
let shaded = false
const look = () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
const colorsNow = () => palette(look(), stored.settings.colors?.[look()])
const backColor = () => (stored.settings.style !== 'usual' ? STYLES[stored.settings.style][look()] : colorsNow()?.['--bg'] ?? USUAL[look()].back)
const overlay = () => ({ color: '#00000000', symbolColor: (!shaded && colorsNow()?.['--soft']) || SIGNS[look()][shaded ? 'shaded' : 'on'], height: BAR_HEIGHT })
const paintTitleBar = () => { try { win?.setTitleBarOverlay(overlay()) } catch { /* window without overlay */ } }

/** The window opens where it was closed, unless that screen is gone. */
function lastPlace() {
  const w = stored.window
  if (!w || !screen.getAllDisplays().some(({ workArea: a }) => w.x + w.width > a.x + 80 && w.x < a.x + a.width - 80 && w.y >= a.y - 10 && w.y < a.y + a.height - 80)) return {}
  return { x: w.x, y: w.y, width: w.width, height: w.height }
}
let placeTimer: NodeJS.Timeout | undefined
function rememberPlace() {
  clearTimeout(placeTimer)
  placeTimer = setTimeout(() => {
    if (!win || win.isMinimized() || !win.isVisible() || win.isFullScreen()) return
    stored.window = { ...win.getNormalBounds(), max: win.isMaximized() }
    void saveStored()
  }, 600)
}

function createWindow() {
  // A handheld is used with its controller from the first step on. Windows' own windows can't be.
  const big = stored.settings.startFullscreen || device.gaming || device.xboxMode || process.argv.includes('--fullscreen')
  win = new BrowserWindow({
    width: 1240, height: 800, ...(device.gaming ? { x: 0, y: 0, ...screen.getPrimaryDisplay().size } : lastPlace()), minWidth: 860, minHeight: 560, show: false, backgroundColor: backColor(), fullscreen: big && (stored.setupDone || device.gaming || device.handheld), title: 'Reborn Game Launcher', icon: iconPath(),
    titleBarStyle: 'hidden', titleBarOverlay: overlay(),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, webviewTag: true },
  })
  win.once('ready-to-show', () => {
    if (!process.argv.includes('--hidden') || device.gaming) { if (stored.window?.max) win?.maximize(); win?.show() }
    // After an update: tells the helper window that it can close.
    void there(workDir(appDir)).then((x) => { if (x) return raw.writeFile(path.join(workDir(appDir), 'started'), '') }).catch(() => {})
  })
  for (const e of ['show', 'restore', 'enter-full-screen'] as const) win.on(e as 'show', () => void batteries.refresh())
  win.on('enter-full-screen', push)
  const front = (v: boolean) => { if (win && !win.isDestroyed()) win.webContents.send('front', v); padsFor(v || !!over?.focused) }
  win.on('focus', () => { front(true); online?.chats.seen() })
  for (const e of ['blur', 'hide', 'minimize'] as const) win.on(e as 'blur', () => front(false))
  win.webContents.on('did-finish-load', () => front(!!win?.isFocused()))
  win.on('leave-full-screen', () => { paintTitleBar(); push() })
  win.on('resize', rememberPlace)
  win.on('move', rememberPlace)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  shops.watch(win)
  win.on('close', (e) => {
    if (quitting) return
    if (updater.view.status === 'restarting') { e.preventDefault(); return } // the update closes the window itself
    updater.cancel()
    // Without a desktop there is nothing to come back from.
    if (device.gaming) { e.preventDefault(); void quitWhenIdle(); return }
    if ((stored.settings.closeToTray && !desk?.xboxMode()) || runView || bulk || installs.busy || online.downloads.busy || launchers.working || shops.busy) { e.preventDefault(); win?.hide(); syncTray(true) }
  })
  win.on('closed', () => { win = null })
  void win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'))
}
/** Box scans are larger than any cover on screen. */
function smallCover(b: Buffer): Buffer | null {
  const i = nativeImage.createFromBuffer(b), { width, height } = i.getSize()
  if (!width || !height) return null
  const k = Math.min(1, 720 / height, 720 / width)
  return (k < 1 ? i.resize({ width: Math.round(width * k), height: Math.round(height * k), quality: 'best' }) : i).toJPEG(86)
}
/** The middle of a picture, as a square. Other kinds than PNG and JPG are shown as they are. */
function squarePicture(b: Buffer): Buffer | null {
  const i = nativeImage.createFromBuffer(b), { width, height } = i.getSize(), n = Math.min(width, height)
  if (!n) return null
  const cut = i.crop({ x: Math.round((width - n) / 2), y: Math.round((height - n) / 2), width: n, height: n }), small = n > 384 ? cut.resize({ width: 384, height: 384, quality: 'best' }) : cut
  return pictureKind(b) === 'image/png' ? small.toPNG() : small.toJPEG(90)
}
const ownPicture = () => path.join(dataDir, 'me.img')
const cleanText = (t: unknown, most: number) => [...String(t).replace(/[\p{C}\s]+/gu, ' ').trim()].slice(0, most).join('').trim()
const usualDevice = () => (process.env.RGL_DEVICE || os.hostname() || 'This PC') + (portable ? ' (portable)' : '')
/** Pictures for the launcher's own place in Steam's library. */
async function steamArt() { const at = path.join(__dirname, '..', 'renderer'), out: { cover?: string; hero?: string } = {}; for (const k of ['cover', 'hero'] as const) { const to = path.join(dataDir, `steam-${k}.jpg`); await fs.writeFile(to, await fs.readFile(path.join(at, `steam-${k}.jpg`))).then(() => { out[k] = to }, () => {}) } return out }
const iconPath = () => path.join(__dirname, '..', 'renderer', 'icon.png')
function show() { if (!win) createWindow(); else { if (win.isMinimized()) win.restore(); win.show(); win.focus() } }

function syncTray(need = false) {
  const want = !device.gaming && (need || stored.settings.closeToTray)
  if (want && !tray) {
    tray = new Tray(nativeImage.createFromPath(iconPath()).resize({ width: 22, height: 22 }))
    tray.setToolTip('Reborn Game Launcher')
    tray.on('click', show)
    tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open Reborn Game Launcher', click: show }, { type: 'separator' }, { label: 'Quit', click: () => void quitWhenIdle() }]))
  } else if (!want && tray) { tray.destroy(); tray = null }
}

/** Finishes uploads before closing, so a save is never cut off halfway. */
async function quitWhenIdle(last?: () => void) {
  quitting = true
  win?.hide()
  over?.drop()
  pads?.stop()
  await Promise.race([Promise.all([engine?.idle(), online?.stop(), link?.stop(), carry?.idle()]), new Promise((r) => setTimeout(r, 120_000))])
  await rc?.stop()
  if (last) { last(); await new Promise((r) => setTimeout(r, 500)) }
  app.exit(0)
}

async function setLogin(on: boolean) {
  // On a handheld it is what the person wants to see first, not something for the tray.
  if (!LINUX) return app.setLoginItemSettings({ openAtLogin: on, args: device.handheld ? ['--fullscreen'] : ['--hidden'] })
  const f = path.join(env.xdgConfig, 'autostart', 'reborn-game-launcher.desktop')
  if (!on) return fs.rm(f, { force: true })
  await writeAtomic(f, `[Desktop Entry]\nType=Application\nName=Reborn Game Launcher\nExec="${process.env.APPIMAGE || process.execPath}" --hidden\nTerminal=false\n`)
}

/** The key that encrypts cloud sign-ins, itself protected by Windows or the Linux keyring. */
async function secret(): Promise<string> {
  const f = path.join(pcDir, 'key.bin')
  const raw = await fs.readFile(f).catch(() => null)
  const can = safeStorage.isEncryptionAvailable()
  if (raw) {
    try { return raw[0] === 1 ? safeStorage.decryptString(raw.subarray(1)) : raw.subarray(1).toString('utf8') } catch {
      // The keyring was reset: the old sign-in can't be read any more.
      await fs.rm(path.join(pcDir, 'rclone.conf'), { force: true })
      stored.cloud = null
    }
  }
  const key = randomBytes(32).toString('hex')
  await writeAtomic(f, can ? Buffer.concat([Buffer.from([1]), safeStorage.encryptString(key)]) : Buffer.concat([Buffer.from([0]), Buffer.from(key)]))
  await fs.chmod(f, 0o600).catch(() => {})
  return key
}

/** Says how an update went, and removes what is left of it. */
async function afterUpdate() {
  const from = process.argv.find((a) => a.startsWith('--updated-from='))?.slice('--updated-from='.length)
  do await new Promise((r) => setTimeout(r, 1200)); while (win?.webContents.isLoading())
  if (from) toast('good', `Reborn Game Launcher is now version ${app.getVersion()}.`)
  if (process.argv.includes('--update-failed')) toast('bad', `The update could not be put in place, so this is still version ${app.getVersion()}. Try again later.`)
  if (portable && stored.setupDone && !stored.cloud && stored.cloudName) toast('info', `Connect ${stored.cloudName} on this PC too, so your saves come along. The bell at the top takes you there.`)
  if (DEV) return
  if (from && !LINUX && !portable) {
    // Windows' list of installed apps still shows the version that the setup wrote there.
    const root = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
    const mine = Object.values(await env.reg(root)).find((k) => k.values.uninstallstring?.toLowerCase().includes(appDir.toLowerCase()))
    if (mine) for (const [name, value] of [['DisplayVersion', app.getVersion()], ['DisplayName', `Reborn Game Launcher ${app.getVersion()}`]]) await run('reg.exe', ['add', mine.path, '/v', name!, '/t', 'REG_SZ', '/d', value!, '/f']).catch(() => {})
  }
  await updater.tidy()
}

/** Steam, or a shortcut, wants this game. The window asks its questions, if there are any. */
function startGame(id: string) {
  if (!library.games.has(id)) { solo = undefined; toast('bad', 'This game is no longer in your library.'); return }
  ask({ play: id })
}
// ---------------------------------------------------------------- the plugin in Decky Loader

const DECKY_SETUP = 'https://github.com/SteamDeckHomebrew/decky-installer/releases/latest/download/user_install_script.sh'
const pluginDir = path.join(__dirname, '..', 'decky')
let pluginVersion = '', pluginSum = ''
const steamIdOf = (g: Game) => g.steamAppId ?? atSteam(g)
const gameMinutes = (g: Game) => Math.round(Math.max(g.playedMinutes ?? 0, g.trackedMinutes, online.minutes(g).minutes))
const played = (g: Game) => Math.max(g.lastPlayed ?? 0, g.trackedLast ?? 0, online.minutes(g).last ?? 0)

/** The line only opens when there is a plugin that could use it. */
async function lookForDecky() {
  if (!pluginVersion) pluginVersion = (await readJson<{ version: string }>(path.join(pluginDir, 'version.json')))?.version ?? ''
  if (!(await decky(env)).plugin || link) return
  const l = new DeckLink({ home: env.home, state: linkState, act: linkActs })
  try {
    await fs.mkdir(path.join(l.dir, 'art'), { recursive: true, mode: 0o700 })
    const zip = await fs.readFile(path.join(pluginDir, 'plugin.zip'))
    pluginSum = createHash('sha256').update(zip).digest('hex')
    await writeAtomic(path.join(l.dir, PLUGIN_ZIP), zip)
    for (const k of ['cover', 'hero']) await fs.writeFile(path.join(l.dir, 'art', `steam-${k}.jpg`), await fs.readFile(path.join(__dirname, '..', 'renderer', `steam-${k}.jpg`))).catch(() => {})
    await l.start()
    link = l
  } catch (e) { console.error('decky', errorText(e)) }
}

/** Small covers for Steam's side menu. */
const linkArt = new Map<string, string>()
async function drawLinkArt(l: DeckLink, g: Game) {
  const key = `${g.id}/${g.cover ?? 0}`
  linkArt.set(key, '')
  const i = nativeImage.createFromBuffer(await fs.readFile(covers.file(g.id, 'cover')).catch(() => Buffer.alloc(0)))
  if (i.isEmpty()) return
  const name = `${createHash('sha256').update(key).digest('hex').slice(0, 20)}.jpg`
  await writeAtomic(path.join(l.dir, 'art', name), i.resize({ width: 120, quality: 'good' }).toJPEG(82)).catch(() => {})
  linkArt.set(key, name)
  l.changed()
}

function linkState(): Omit<LinkState, 'v' | 'running'> {
  const all = [...library.games.values()], here = all.filter((g) => !g.missing && !g.hidden && (!!g.launch || !!g.emu) && played(g)).sort((a, b) => played(b) - played(a)).slice(0, 8)
  if (link) for (const g of here) if (g.cover && !linkArt.has(`${g.id}/${g.cover}`)) void drawLinkArt(link, g)
  const heads = new Map(online.chats.heads().map((h) => [h.id, h])), run = runView && library.games.get(runView.gameId)
  return {
    color: ((p) => p && [p['--blue']!, p['--on-blue']!] as [string, string])(palette('dark', stored.settings.colors?.dark)) || undefined,
    version: app.getVersion(), exe: process.env.APPIMAGE || process.execPath, steam: inSteam.id, me: online.me().name,
    now: runView && run ? { id: run.id, title: run.customTitle || run.title, phase: runView.phase, since: runView.since, note: runView.note } : undefined,
    games: here.map((g) => ({ id: g.id, title: g.customTitle || g.title, minutes: gameMinutes(g), last: played(g) || undefined, steam: inSteam.games.get(g.id), art: linkArt.get(`${g.id}/${g.cover}`) || undefined })),
    downloads: online.downloads.view().map((d) => ({ id: d.gameId, title: d.title, status: d.status, share: d.share, speed: d.speed, left: d.left, note: d.message })),
    cloud: { status: cloud.status, name: providerById(cloud.provider)?.name, last: stored.lastSync, note: cloud.status === 'error' ? cloud.message : undefined },
    asks: all.filter((g) => !g.missing && engine.summary(engineGame(g)).state === 'conflict').map((g) => ({ id: g.id, title: g.customTitle || g.title })).slice(0, 10),
    friends: online.friends.map((f) => { const h = heads.get(f.id); return { id: f.id, name: f.name, from: f.from, line: f.state === 'playing' ? `Playing ${f.game ?? 'a game'}` : f.state === 'online' ? 'Online' : f.state === 'away' ? 'Away' : '', playing: f.state === 'playing', unread: h?.unread ?? 0, at: h?.at ?? 0, last: h?.last && (h.mine ? `You: ${h.last}` : h.last), chat: online.chats.view(f.id).how === 'here' } }).filter((f) => f.line || f.unread || f.at).sort((a, b) => Number(b.unread > 0) - Number(a.unread > 0) || Number(b.playing) - Number(a.playing) || b.at - a.at || a.name.localeCompare(b.name)).slice(0, 30),
    invites: online.chats.notices.filter((n) => Date.now() - n.at < 30 * 60_000).map((n) => ({ id: n.id, friend: n.friend, name: n.name, title: n.title })),
    options: [...inSteamSoon.keys()].map(Number),
    plugin: { version: pluginVersion, file: path.join(linkDir(env.home), PLUGIN_ZIP), sha256: pluginSum },
  }
}
function linkChat(id: string): LinkChat {
  const v = online.chats.view(id), f = online.friends.find((x) => x.id === id)
  return { id, name: f?.name ?? 'Chat', loading: v.loading, error: v.error, limit: v.limit, messages: v.messages.slice(-30).map((m) => ({ id: m.id, mine: m.mine, text: m.text, at: m.at, state: m.state, invite: m.invite?.title })) }
}
const linkActs: LinkHost['act'] = {
  play(id) { const g = game(String(id)); if (runView) throw new Error(`${library.games.get(runView.gameId)?.title ?? 'Another game'} is still running.`); startGame(g.id) },
  download(id, what) { if (['pause', 'resume', 'cancel', 'clear', 'first'].includes(what)) return online.downloads.act(String(id), what) },
  backup: () => backupAll(false),
  chat(id) { online.chats.glance(String(id)); return linkChat(String(id)) },
  async say(id, text) { await online.chats.say(String(id), String(text)); return linkChat(String(id)) },
  async invite(id, yes) { const r = await online.answerInvite(String(id), !!yes); if (yes && !r.joined && r.gameId && !runView) startGame(r.gameId); return { joined: r.joined, started: !r.joined && !!r.gameId } },
  /** The plugin says what Steam has now, and gets what it should be. */
  options(app, now) { const w = inSteamSoon.get(String(app)), n = w && mods.needs(w.gameId); if (!w || !n) return null; inSteamSoon.delete(String(app)); setTimeout(() => void mods.lookAtSteam(), 4000); return w.on ? addOptions(String(now), n.needs) : dropOptions(String(now), n.needs) },
  open(what, id) { ask(what === 'chat' ? { chat: String(id) } : { game: String(id) }) },
}

// ---------------------------------------------------------------- over a game, on Windows

/** Windows keeps other programs from pushing themselves to the front, which also stops the launcher's own window after a game. */
async function toFront(w: BrowserWindow) {
  const d = desk
  if (!d) { if (w.isMinimized()) w.restore(); w.show(); w.focus(); return }
  const handle = w.getNativeWindowHandle(), me = Number(handle.length === 8 ? handle.readBigInt64LE() : handle.readInt32LE()), nap = (ms: number) => new Promise((r) => setTimeout(r, ms))
  await d.nudge()
  if (w.isMinimized()) w.restore()
  w.show(); w.focus()
  await nap(250)
  if (w.isDestroyed() || d.now() === me || (await d.front(me)) || w.isDestroyed()) return
  // The second way in: a window that comes back from being minimized gets to the front.
  w.minimize(); await nap(80); w.restore(); w.focus()
  await d.front(me)
}

/** What is held on each controller, as SDL counts it. */
const held = new Map<number, number>()
const asXbox = (b: number) => (b & (1 << BTN.lb) ? 0x100 : 0) | (b & (1 << BTN.rb) ? 0x200 : 0) | (b & (1 << BTN.back) ? 0x20 : 0)

/** Does Steam run? It reads its own controllers then. */
async function steamOn(): Promise<boolean> {
  if (LINUX) return device.gaming || steamRuns(linuxProcesses, env)
  const k = Object.values(await env.reg('HKCU\\Software\\Valve\\Steam\\ActiveProcess').catch(() => ({}) as RegTree))[0], pid = Number(k?.values.pid)
  if (!pid || pid === process.pid) return false
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}
/**
 * The controllers belong to whatever is used right now. In front, the launcher reads all of them in full. Over a game on Windows it only
 * looks for the three buttons that open it, and otherwise it lets go of them, so that nothing gets in a game's way.
 */
let padTimer: NodeJS.Timeout | undefined, padFront = false, steamSeen = false
function padsFor(front: boolean) {
  padFront = front
  clearTimeout(padTimer)
  // Changing between two windows shouldn't turn everything off and on.
  padTimer = setTimeout(() => void (async () => {
    if (!pads) return
    if (padFront) steamSeen = await steamOn().catch(() => false)
    const mode: PadMode = padFront ? 'front' : runView?.phase === 'running' && canCover() ? 'watch' : 'off'
    if (mode !== 'front') held.clear()
    pads.mode(mode, stored.settings.padFullReports, steamSeen)
  })(), front ? 0 : 1500)
}

/** In Gaming Mode the button belongs to Steam, and the launcher's plugin is in its menu. */
const canCover = () => !device.gaming && !!over && (stored.settings.overGame ?? true)
/** Gets the window over the game ready some seconds after the start, and removes it after the game. */
let coverTimer: NodeJS.Timeout | undefined
let covering = false
function coverReady(running = covering) {
  clearTimeout(coverTimer)
  covering = running
  const on = running && canCover()
  over?.shortcut(on, () => onGuide())
  if (on) coverTimer = setTimeout(() => { if (covering && canCover()) over!.ready() }, Number(process.env.RGL_COVER) || 8000)
  else if (over?.alive) void over.hide(false).then(() => { if (!covering || !canCover()) over?.drop() })
}
function makeOver() {
  const wayland = LINUX && !!process.env.WAYLAND_DISPLAY && app.commandLine.getSwitchValue('ozone-platform') !== 'x11'
  over = new Over({
    linux: LINUX, wayland, solid: () => LINUX && !wayland && !seeThrough(toolFile('koffi', 'koffi.node')),
    area() { const r = desk?.rect(); return (r ? screen.getDisplayMatching(screen.screenToDipRect(null, r)) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())).bounds },
    now: () => desk?.now() ?? 0, async back(w) { await desk?.front(w) },
    front: (w) => toFront(w), fill: (p) => tellState([p]), changed: push, call: callApi, picture: drawArt,
    focused(p, v) { p.send('front', v); padsFor(v || !!win?.isFocused()); if (v) online?.chats.seen() },
  })
}
/** The button in the middle, or the key: over the game, and back to it. */
function onGuide(pad = false) {
  if (!over) return
  if (over.open) return void over.hide()
  if (cardNow?.id && Date.now() < cardNow.until) { const { id } = cardNow; cards?.dismiss(); return openMedals(id, pad) }
  if (runView?.phase !== 'running' || !canCover()) return
  if (win?.isFocused() && !win.isMinimized()) return void backToGame(win)
  void over.show({ over: true, pad })
}
let gameWindow = 0
async function backToGame(w: BrowserWindow) { await desk?.nudge(); w.minimize(); if (gameWindow) await desk?.front(gameWindow) }

/** While a game runs: holding LB, RB and View brings the launcher in front of it, and once more brings the game back. */
function watchCombo() {
  const combo = new Combo()
  setInterval(() => {
    if (runView?.phase !== 'running' || !canCover()) { gameWindow = 0; return }
    if (desk && !win?.isFocused() && !over!.open) gameWindow = desk.now()
    // SDL sees all controllers. Without it, those that work like an Xbox controller.
    if (!combo.see(pads?.version ? [...held.values()].map(asXbox) : desk?.buttons() ?? [])) return
    if (over!.open) return void over!.hide()
    if (win?.isFocused() && !win.isMinimized()) return void backToGame(win)
    const unread = online.chats.heads().find((h) => h.unread)
    void over!.show({ ...(unread ? { chat: unread.id } : { over: true }), pad: true })
  }, 120).unref()
}

/** Valve's ratings for the games that Steam sells, also for copies from other stores. */
let rating: NodeJS.Timeout | undefined
const rate = () => {
  clearTimeout(rating)
  if (LINUX || device.handheld) rating = setTimeout(() => void ratings.look([...library.games.values()].filter((g) => !g.emu).map((g) => g.steamAppId ?? db.find(engineGame(g))?.steam).filter((a): a is string => !!a)).then((n) => { if (n) push(); if (n === null) rate() }).catch(() => {}), 2500)
}

/** A handheld falls asleep in the middle of everything. */
function watchPower() {
  let hold = -1
  powerMonitor.on('resume', () => setTimeout(() => { online.woke(); void batteries.refresh(); if (owed.size || cloud.status === 'error') tryLater(true) }, 4000))
  // A download keeps the PC awake, a paused one doesn't.
  setInterval(() => {
    const want = online.downloads.busy, on = hold >= 0 && powerSaveBlocker.isStarted(hold)
    if (want && !on) hold = powerSaveBlocker.start('prevent-app-suspension')
    if (!want && on) { powerSaveBlocker.stop(hold); hold = -1 }
  }, 15_000).unref()
}

/** Games that run without the launcher get their save copied or uploaded when they end, like all others. */
function watchElsewhere() {
  try {
    const look = LINUX ? linuxLook() : windowsLook(toolFile('koffi', 'koffi.node'))
    new Elsewhere({ env, look, games: () => library.games.values(), emulators: () => emus.apps, own: () => runView?.gameId, ended: (w, began) => void endedElsewhere(w, began).catch((e) => console.error('elsewhere', errorText(e))) })
      .start(() => afterPlay() && !quitting, Number(process.env.RGL_ELSEWHERE) || undefined)
  } catch (e) { console.error('elsewhere', errorText(e)) }
}

/** Everything that a page of the launcher can ask for. */
async function callApi(m: string, args: unknown[]): Promise<{ value?: unknown; error?: string }> {
  if (!(METHODS as readonly string[]).includes(m)) return { error: 'Not allowed.' }
  try { return { value: await (handlers[m as (typeof METHODS)[number]] as (...a: unknown[]) => unknown)(...args) } } catch (x) { return { error: errorText(x) } }
}
/** The pictures on those pages. */
async function drawArt(url: string): Promise<Picture> {
  const u = new URL(url), none: Picture = { status: 404 }, own = (b: Buffer | null | undefined): Picture => (b ? { status: 200, type: pictureKind(b), data: b } : none)
  if (u.hostname === 'web') { const p = await pictures.get(decodeURIComponent(u.pathname.slice(1))); return p ? { status: 200, type: p.type, data: p.data } : none }
  if (u.hostname === 'medal') return own(await online.medals.icon(u.pathname.slice(1)))
  if (u.hostname === 'me') return own(await fs.readFile(ownPicture()).catch(() => null))
  const kind = u.hostname === 'hero' ? 'hero' : 'cover', id = decodeURIComponent(u.pathname.slice(1)), g = library.games.get(id)
  let data = g ? await fs.readFile(covers.file(id, kind)).catch(() => null) : null
  if (!data && g?.emu && !g.customTitle) { const b = await carry.saved(g, kind); if (b) { await writeAtomic(covers.file(id, kind), b.data); data = await fs.readFile(covers.file(id, kind)).catch(() => null); g[kind] = b.at; if (b.chosen) { if (kind === 'cover') g.customCover = true; else g.customHero = true } void library.save() } }
  // Box art of emulator games is fetched the first time their cover comes on screen.
  const box = g && (g.emu ?? boxed(g)), renamed = g?.emu && g.customTitle
  if (!data && box && kind === 'cover' && (await boxArt.get(id, renamed ? { ...box, name: renamed, tags: undefined } : box, renamed || g.recomp?.game || g.title, covers.file(id, kind)))) data = await fs.readFile(covers.file(id, kind)).catch(() => null)
  // Games that aren't installed get theirs the same way, or a large account would load a thousand pictures at once.
  if (!data && g?.owned && g.missing && (await covers.ensure(g, [kind]).catch(() => false))) { data = await fs.readFile(covers.file(id, kind)).catch(() => null); void library.save(); if (kind === 'hero') push() }
  return data ? { status: 200, type: 'image/jpeg', data } : none
}

async function main() {
  await app.whenReady()
  Menu.setApplicationMenu(null)
  await fs.mkdir(dataDir, { recursive: true })
  await fs.rm(path.join(dataDir, 'tmp'), { recursive: true, force: true }).catch(() => {})
  const j: Partial<Stored> = { ...(await readJson<Partial<Stored>>(path.join(dataDir, 'settings.json'))), ...(portable && (await readJson<Partial<Stored>>(path.join(pcDir, 'pc.json')))) }
  stored = {
    settings: { ...DEFAULTS, ...j?.settings }, setupDone: j?.setupDone ?? false, cloud: j?.cloud ?? null, lastSync: j?.lastSync, window: j?.window, cloudName: j?.cloudName, profileAt: j?.profileAt ?? (j?.settings?.profileName || j?.settings?.profilePicture ? 1 : undefined), carried: j?.carried, news: Array.isArray(j?.news?.changes) ? j.news : undefined,
    device: j?.device ?? { id: randomBytes(3).toString('hex'), name: usualDevice() },
  }
  if (tookOver) {
    // Nothing is in the cloud yet, so the folder there can have the new name too.
    if (!stored.cloud && stored.settings.cloudFolder === OLD_NAME) stored.settings.cloudFolder = DEFAULTS.cloudFolder
    // The entry that starts the launcher at sign-in still names the old program.
    if (LINUX) await fs.rm(path.join(realEnv(app.getPath('documents')).xdgConfig, 'autostart', 'savepoint.desktop'), { force: true })
  }
  // Up to version 1.1.0 it was 15 for everybody who hadn't chosen a number. These two aren't settings any more.
  if ((j?.look ?? 0) < 3 && stored.settings.keep === 15) stored.settings.keep = DEFAULTS.keep
  for (const k of ['cloudCopies', 'includeConfig']) delete (stored.settings as unknown as Record<string, unknown>)[k]
  // The look from version 1.0.0 on is made for dark. Who picks another one afterwards keeps it.
  if ((j?.look ?? 0) < 2 && stored.settings.theme === 'system') stored.settings.theme = 'dark'
  stored.look = 3
  nativeTheme.themeSource = stored.settings.theme
  batteries = new Batteries({
    linux: LINUX, koffi: toolFile('koffi', 'koffi.node'), helper: process.env.RGL_BATTERIES ?? path.join(DEV ? path.join(app.getAppPath(), 'native/batteries/bin', process.platform) : path.join(process.resourcesPath, 'tools', 'batteries'), LINUX ? 'rgl-batteries' : 'rgl-batteries.exe'),
    dir: path.join(dataDir, 'headsetcontrol'), changed: push, wanted: () => stored.settings.batteries && (!!over?.open || !!win?.isVisible() && !win.isMinimized()),
  })
  // Controllers are the only devices the page may read, and only to show their battery.
  webSession.defaultSession.setDevicePermissionHandler((d) => d.deviceType === 'hid' && !!padModel((d.device as any).vendorId, (d.device as any).productId))
  env = realEnv(app.getPath('documents'))
  if (!LINUX) {
    device.name = handheldOf(await readPc(env))
    device.handheld = !!device.name
    try { desk = openDesk(toolFile('koffi', 'koffi.node')) } catch (e) { console.error('desk', errorText(e)) }
    device.xboxMode = desk?.xboxMode() || undefined
    if (device.handheld && !j?.settings) stored.settings.startFullscreen = true
  }
  if (tookOver && stored.settings.openAtLogin) await setLogin(true).catch(() => {})
  const key = await secret()
  rc = new Rclone(process.env.RGL_RCLONE || tool('rclone', 'rclone'), path.join(pcDir, 'rclone.conf'), key)
  await saveStored()
  recomps = new Recomps({ dir: dataDir, env, fetch: fetchNet, mine: (exe) => samePath(exe, process.env.APPIMAGE ?? process.execPath, !LINUX), places: async () => ({ folders: [gamesDir()], drives: [...new Set((LINUX ? await otherDrives() : [env.home.slice(0, 3) + 'Games', ...(await windowsDrives(env.home, isDir))]).map((d) => path.dirname(d)))] }) })
  await recomps.init()
  library = new Library(dataDir, env, [recomps.store(() => emus.view().folders)])
  await library.load()
  if (stored.settings.stores) stored.settings.stores = stored.settings.stores.filter((s) => library.stores.some((x) => x.id === s))
  db = new SaveDatabase(dataDir, path.join(__dirname, 'manifest-worker.cjs'), fetchNet, process.env.RGL_MANIFEST_URL)
  await db.load()
  engine = new SaveEngine({ dir: dataDir, pcDir, env, device: stored.device, lookup: knownSaves, keep: () => (stored.settings.copies ? stored.settings.keep : 1), cloudCopies: () => stored.settings.copies, includeConfig: () => false, changed: push })
  await engine.init()
  covers = new Covers(path.join(dataDir, 'covers'), fetchNet, atSteam, async (g) => (g.source === 'gog' ? online.gog.art(g.sourceId) : { hero: g.heroUrl }), smallCover)
  ratings = new Ratings(path.join(dataDir, 'deck.json'), fetchNet)
  await ratings.init()
  protonDb = new ProtonDb(path.join(dataDir, 'protondb.json'), fetchNet)
  await protonDb.init()
  if (LINUX) shortcuts = new Shortcuts({ env, exe: process.env.APPIMAGE || process.execPath, running: () => (device.gaming ? Promise.resolve(true) : steamRuns(linuxProcesses, env)), open: (u) => tellSteam(u, () => shell.openExternal(u)) })
  pictures = new WebPictures(path.join(dataDir, 'art', 'web'), fetchNet, (url) => (fromSource('libretro', url) ? boxArt.picture(url) : fromSource('screenscraper', url) ? artwork.dress(url) : undefined))
  emus = new Emulators({ dir: dataDir, env, library, fetch: fetchNet })
  boxArt = new BoxArt({
    dir: path.join(dataDir, 'art'), fetch: fetchNet, shrink: smallCover,
    // Games that also came out on Steam have a cover there. The older consoles have their own.
    async other(g, title) {
      const steam = ALSO_ON_STEAM.includes(g.system) ? db.find({ title, source: 'manual', sourceId: '' })?.steam : undefined
      const r = steam ? await fetchNet(`https://shared.steamstatic.com/store_item_assets/steam/apps/${steam}/library_600x900.jpg`).catch(() => null) : null
      if (r?.ok) return Buffer.from(await r.arrayBuffer())
      // A PC version of a console game.
      if (!g.rom) return articleBox(title)
      const icon = ['ps4', 'vita'].includes(g.system) ? path.join(path.dirname(g.rom), 'sce_sys', 'icon0.png') : g.system === 'ps3' ? path.join(path.dirname(path.dirname(g.rom)), 'ICON0.PNG') : ''
      return icon ? fs.readFile(icon).catch(() => null) : null
    },
  })
  await boxArt.init()
  if (LINUX) {
    const steam = async () => { const root = await steamRoot(env); return { root, libraries: root ? await steamLibraries(root) : [] } }
    umuIds = new UmuIds(dataDir, fetchNet)
    protons = new Protons(dataDir, env, fetchNet, steam, (n, s) => { if (s === null) delete downloads[n]; else downloads[n] = s; if (runView && s !== null) runView = { ...runView, note: `Downloading ${n}: ${Math.round(s * 100)}%` }; push() }, () => stored.settings.umu)
    await protons.init()
    partInstaller = new PartInstaller(dataDir, protons, fetchNet)
  }
  const seven = new SevenZip(process.env.RGL_7Z || tool('7zip', LINUX ? '7zz' : '7z'))
  online = new Online({
    dir: dataDir, pcDir, env, library, seven, secret: key, device: stored.device, fetch: fetchNet, tool, worker: path.join(__dirname, 'hash-worker.cjs'), wasm: path.join(__dirname, 'rahash.wasm'),
    pageFetch: (partition) => { const s = webSession.fromPartition(partition); s.setUserAgent(plainAgent(s.getUserAgent())); return (url, init) => s.fetch(url, init as RequestInit) as unknown as Promise<Response> },
    cookie: async (partition, url, name) => (await webSession.fromPartition(partition).cookies.get({ url, name }))[0]?.value,
    ask: (p) => askSignIn(win, p, alone() ? stage : undefined), forget: forgetSignIn, keep: keepSignIn, openUrl, installer: addSetup, drives: LINUX ? otherDrives : () => windowsDrives(env.home, isDir), inPrefix: LINUX ? runInOwnPrefix : undefined, parts: LINUX ? (g, note) => readyParts(g.id, note) : undefined,
    depot: {
      rc: rc!, settings: () => stored.settings.ownStore ?? { places: [] }, save: async (s) => { stored.settings.ownStore = s; await saveStored() },
      known: (title) => { const m = db.find({ title, source: 'mystore', sourceId: '' }); return m && { title: m.title, steam: m.steam } },
      async windows(id) { if (!LINUX) return env; const root = await prefixRoot(ownPrefix(game(id))); return root ? prefixEnv(env, root) : null },
    },
    medals: {
      ears: {
        files: DEV ? path.join(app.getAppPath(), 'native/steam/bin') : path.join(process.resourcesPath, 'tools', 'steam'), koffi: toolFile('koffi', 'koffi.node'), on: () => stored.settings.hear, steam: steamOn,
        owned: (id) => [...library.games.values()].some((g) => g.source === 'steam' && g.steamAppId === id), player: () => stored.settings.profileName?.trim() || 'Player', language: () => steamLanguage(app.getPreferredSystemLanguages()[0] ?? app.getLocale()),
      },
      steam: steamIdOf, galaxy: DEV ? path.join(app.getAppPath(), 'native/galaxy/bin') : path.join(process.resourcesPath, 'tools', 'galaxy'), async prefix(g) { return LINUX ? (g.inPrefix ? g.prefix : g.prefix ?? (await prefixRoot(ownPrefix(g)))) : undefined },
      async windows(g) { if (!LINUX) return env; const root = g.inPrefix ? g.prefix : needsProton(g, env) || g.source === 'steam' ? g.prefix ?? (await prefixRoot(ownPrefix(g))) : undefined; return root ? prefixEnv(env, root) : null },
      emulator(g) { const p = g.emu && emus.playerOf(g.emu); return p ? { id: p.app.def.id, at: p.app.config[0] ?? path.dirname(p.app.exe) } : undefined },
    },
    medal: (g, t) => void tellMedal(g.customTitle || g.title, t, g.id), shared: LINUX ? sharedPrefixes : undefined, settings: () => stored.settings, saveSettings: saveStored, defaultFolder: gamesDir(),
    visible: () => !!win?.isVisible() && !win.isMinimized(), changed: push, rescan,
    inFront: () => !!over?.open || !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && (win.isFocused() || BrowserWindow.getFocusedWindow() === win) && runView?.phase !== 'running',
    chat: (id) => { const v = online.chats.view(id); if (win && !win.isDestroyed()) win.webContents.send('chat', v); if (over?.open) over.send('chat', v); if (link?.heard) link.chat(linkChat(id)) },
    notify(f, text) {
      const near = !!win?.isFocused() && runView?.phase !== 'running'
      if (near) return toast('info', `${f.name}: ${text}`)
      if (device.gaming) return void link?.note({ title: f.name, text, kind: /^Invites you to /.test(text) ? 'invite' : 'chat', friend: f.id })
      if (!Notification.isSupported()) return
      const n = new Notification({ title: f.name, body: text, icon: iconPath() })
      n.on('click', () => { show(); ask({ chat: f.id }) })
      n.show()
    },
    // While setting up, the rows on the page say the same, and a notice would lie over the buttons.
    toast: (kind, text) => { if (stored.setupDone || kind === 'bad') toast(kind, text) },
    arrived(g) { void fetchCovers(); void refreshLinux().then(push); void engine.refreshAll().catch(() => {}); push(); void g },
  })
  await online.init()
  carry = new Carry({
    dir: dataDir, device: stored.device, version: app.getVersion(), settings: () => stored.settings, usual: DEFAULTS, apply: async (p) => { await handlers.setSettings(p); for (const k of ['padMaps', 'modsMuted'] as const) if (p[k]) stored.settings[k] = [...new Set([...(stored.settings[k] ?? []), ...p[k]])]; await saveStored() },
    profile: () => ({ at: stored.profileAt ?? 0, name: stored.settings.profileName, picture: typeof stored.settings.profilePicture === 'number' ? 'own' : stored.settings.profilePicture }), picture: ownPicture(),
    async setProfile(p, own) {
      const s = stored.settings
      stored.profileAt = p.at
      s.profileName = p.name ? cleanText(p.name, 32) || undefined : undefined
      if (own) { await writeAtomic(ownPicture(), own); s.profilePicture = Date.now() } else { s.profilePicture = p.picture === 'none' || (p.picture && p.picture !== 'own' && online.views().some((a) => a.id === p.picture)) ? p.picture : undefined; await fs.rm(ownPicture(), { force: true }) }
      if (p.name) s.nameAsked = true
      await saveStored()
    },
    isPicture: (b) => pictureKind(b) !== 'application/octet-stream', trophies: online.trophies, games: () => library.games.values(), art: covers,
    arrived(g) { void library.save(); push(); void g }, busy: () => !!runView, free: () => (cloud.total && cloud.used !== undefined ? cloud.total - cloud.used : undefined), changed: push,
    asked: () => !!stored.carried, async setAsked() { stored.carried = true; await saveStored() },
  })
  await carry.init()
  covers.backup = (g, kind) => carry.saved(g, kind)
  covers.changed = () => carry.soon(30_000)
  online.trophies.saved = () => carry.soon(60_000)
  artwork = new Artwork({ vault: online.vault, fetch: fetchNet, grid: new GridDb(online.vault, fetchNet), box: boxArt, dir: path.join(dataDir, 'art'), steam: steamIdOf })
  const releases = new Releases(fetchNet)
  mods = new Mods({ dir: dataDir, pcDir, env, seven, releases, fetch: fetchNet, changed: push, options: LINUX ? async (app) => { const f = await localConfig(env), t = f && (await readText(f)); return t ? readOptions(t, app) : undefined } : undefined })
  await mods.init()
  const kind: Kind = LINUX ? (process.env.APPIMAGE ? 'appimage' : 'folder') : 'windows'
  updater = new Updater({
    current: app.getVersion(), kind, portable, dir: dataDir, appDir, exe: process.execPath, releases, seven, changed: push, quit: quitWhenIdle, open: (u) => void openUrl(u),
    // Never in the middle of something.
    auto: () => !!stored.settings.updateAuto && !solo && !runView && !installs?.busy && !online?.downloads.busy && !bulk && !launchers?.working,
    async silently(changes) { stored.news = { from: app.getVersion(), changes: changes.slice(0, 30) }; await saveStored() },
    look: () => ({ bounds: win?.getBounds(), dark: nativeTheme.shouldUseDarkColors, colors: stored.settings.colors }),
  })
  launchers = new Launchers({
    env, dir: pcDir, fetch: fetchNet, shared: LINUX ? { env: (s) => sharedPrefixes.env(s as StoreId), run: (s, ...a) => sharedPrefixes.run(s as StoreId, ...a) } : undefined, toast, changed: () => { launchersRev++; push() },
    async start(exe, args, wait) {
      const q = (t: string) => t.replace(/'/g, "''"), line = args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')
      await env.powershell(`Start-Process -FilePath '${q(exe)}'${path.isAbsolute(exe) ? ` -WorkingDirectory '${q(path.dirname(exe))}'` : ''}${line ? ` -ArgumentList '${q(line)}'` : ''}${wait ? ' -Wait' : ''}`, wait ? 60 * 60_000 : 60_000).catch(() => {})
    },
    async use(store) { const s = stored.settings; if (s.stores && !s.stores.includes(store)) { s.stores.push(store); await saveStored() } await rescan() },
  })
  shops = new Shops({
    library, window: () => win, get: (id) => ask({ get: id }), installer: addSetup, toast, changed: push,
    fullscreen: () => void handlers.fullscreen(!(device.gaming ? bigView : win?.isFullScreen())), stage: () => (alone() ? stage : undefined), open: openUrl,
  })
  installs = new Installs({
    env, dir: dataDir, seven, protons, game: (id) => library.games.get(id), defaultProton: () => stored.settings.proton, changed: push,
    async add({ title, dir, exe: file, prefix, proton }) {
      const [id] = await library.addPicks([{ title, dir, exe: file }])
      const g = game(id!)
      if (prefix) g.winePrefix = prefix
      if (proton) g.proton = proton
      await refreshLinux()
      await library.save()
      return id!
    },
    ready: LINUX ? readyParts : undefined,
  })

  protocol.handle('art', async (req) => { const p = await drawArt(req.url); return new Response(p.data ? new Uint8Array(p.data) : '', { status: p.status, headers: p.type ? { 'Content-Type': p.type, 'Cache-Control': `max-age=${p.type && /^art:\/\/web\//.test(req.url) ? 86400 : 31536000}` } : {} }) })
  for (const m of METHODS) {
    ipcMain.handle(`api:${m}`, async (e, ...args) => {
      if (e.senderFrame !== win?.webContents.mainFrame && !over?.pane?.owns(e.senderFrame)) return { error: 'Not allowed.' }
      return callApi(m, args)
    })
  }
  createWindow()
  watchPower()
  makeOver()
  watchCombo()
  if (process.env.RGL_PADS !== 'window') {
    const guide = new Guide(() => onGuide(true))
    pads = new Pads({
      koffi: toolFile('koffi', 'koffi.node'), sdl: process.env.RGL_SDL || toolFile('sdl', LINUX ? 'libSDL3.so.0' : 'SDL3.dll'), list: toolFile('sdl', 'controllers.txt'), home: device.handheld ? 'handheld' : device.name === 'Steam Deck' ? 'deck' : '',
      changed: () => { for (const id of held.keys()) if (!pads!.list.some((p) => p.id === id)) held.delete(id); guide.gone((id) => pads!.list.some((p) => p.id === id)); batteries.controllers(pads!.list); push() },
      state: (s) => { held.set(s[0], s[1]); guide.see(s); if (!padFront) return; if (over?.open) over.send('pad', s); else if (win && !win.isDestroyed()) win.webContents.send('pad', s) },
      raw: (r) => { if (win && !win.isDestroyed()) win.webContents.send('pad-raw', r) },
    })
    pads.maps(stored.settings.padMaps ?? [])
    pads.start()
    padsFor(!!win?.isFocused())
  }
  batteries.start()
  syncTray()
  nativeTheme.on('updated', paintTitleBar)
  app.on('second-instance', (_e, argv) => { show(); const g = argGame(argv); if (g) startGame(g) })
  app.on('activate', show)
  app.on('window-all-closed', () => { if (!tray) void quitWhenIdle() })
  app.on('before-quit', (e) => { if (!quitting) { e.preventDefault(); void quitWhenIdle() } })

  void afterUpdate()
  await emus.init().catch(() => {})
  await refreshLinux()
  if (shortcuts) inSteam = await shortcuts.have().catch(() => inSteam)
  if (LINUX) { await lookForDecky(); setInterval(() => void lookForDecky(), 60_000).unref() }
  const wish = LINUX && !solo ? await new DeckLink({ home: env.home, state: linkState, act: linkActs }).wish() : undefined
  if (wish && stored.setupDone) { while (win?.webContents.isLoading()) await new Promise((r) => setTimeout(r, 200)); setTimeout(() => startGame(wish), 600) }
  if (solo) { while (win?.webContents.isLoading()) await new Promise((r) => setTimeout(r, 200)); if (stored.setupDone) setTimeout(() => startGame(solo!), 600) }
  const connected = stored.cloud ? useCloud(stored.cloud, false) : undefined
  push()
  if (stored.settings.updateNotices && (!DEV || process.env.RGL_UPDATE_TEST)) void updater.watch()
  await Promise.all([mods.refreshList().catch(() => {}), recomps.refresh().catch(() => {})])
  if (stored.setupDone) await rescan()
  online.start()
  await updateSaveData()
  rate()
  if (protons && stored.settings.proton.startsWith('latest:') && protons.builds.some((b) => b.family === stored.settings.proton.slice(7))) void protons.updateLatest(stored.settings.proton.slice(7)).then((b) => b && push(), () => {})
  // Catches games that were played while the launcher was closed.
  await connected
  if (uploads() && cloud.status === 'ready') await backupAll(true)
  else if (stored.settings.copies) await backupAll(true, (g) => engine.summary(engineGame(g)).blocks.length > 0, true)
  watchElsewhere()
}

if (first) main().catch((e) => { dialog.showErrorBox('Reborn Game Launcher could not start', errorText(e)); app.exit(1) })
