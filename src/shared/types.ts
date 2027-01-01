import type { CardPlace } from './card'
import type { Colors, Look } from './colors'
import type { PadInfo, PadKind, PadState, RawState } from './pad'
import type { Distro } from './linux'

import type { LaunchTool } from './launch'

export type StoreId =
  | 'steam' | 'epic' | 'gog' | 'gog-offline' | 'ea' | 'origin' | 'ubisoft' | 'battlenet' | 'xbox'
  | 'rockstar' | 'amazon' | 'zoom' | 'gamejolt' | 'itch' | 'riot' | 'humble'
  /** Not a store: recompiled console games, wherever they are on this PC. */
  | 'recomp'

/** A PC version of a console game. */
export interface RecompInfo {
  /** What the game is called on its console. */
  game?: string
  system?: string
  /** Its project on GitHub. */
  repo?: string
  /** Where its makers say that the saves are: {install}, {data}, {config} and so on. */
  saves?: string[]
}

/** "mystore": the person's own store, made of folders with installers. */
export type GameSource = StoreId | 'folder' | 'manual' | 'emulator' | 'mystore'

export type LaunchSpec =
  /** Hand a link such as steam://rungameid/1 to the store app. */
  | { kind: 'url'; url: string }
  /** Start a program directly. */
  | { kind: 'exe'; exe: string; args?: string; cwd?: string; /** Exact arguments, one by one. */ argv?: string[]; env?: Record<string, string> }
  /** Start a Microsoft Store / Xbox app by its app id. */
  | { kind: 'appx'; aumid: string }

/** What a store scanner returns. */
export interface FoundGame {
  source: GameSource
  sourceId: string
  title: string
  installDir: string
  /** Missing when the scanner could not tell which program starts the game: the person picks it. */
  launch?: LaunchSpec
  steamAppId?: string
  /** Wine/Proton prefix (the folder that holds drive_c), on Linux. */
  prefix?: string
  /** Installed by a Windows store app inside a Wine prefix: runs through Proton, in that prefix. */
  inPrefix?: boolean
  /** Folder of the store app itself; some games keep saves in there. */
  storeRoot?: string
  coverUrl?: string
  coverFile?: string
  heroFile?: string
  /** Other numbers that the store knows this game by. */
  ids?: string[]
  recomp?: RecompInfo
  /** Minutes and time reported by the store. */
  playedMinutes?: number
  lastPlayed?: number
}

/** What makes a game run in an emulator. */
export interface EmuGame {
  system: string
  /** What the emulator opens. */
  rom: string
  /** File name without its ending: box art and many saves are filed under it. */
  name: string
  tags?: string
  discs?: string[]
  /** The number of the game, as the console knows it. */
  titleId?: string
  packed?: boolean
  /** "<emulator>" or "<emulator>#<core>". Unset means: the one chosen for the system. */
  player?: string
  /** Names its saves, the same on every PC. */
  saveName: string
  /** Save files that were seen changing while it ran. */
  learnt?: string[]
}

/** Services with an account: for games, friends and achievements. */
export type AccountId = 'steam' | 'epic' | 'gog' | 'amazon' | 'ea' | 'ubisoft' | 'battlenet' | 'xbox' | 'zoom' | 'gamejolt' | 'itch' | 'rockstar' | 'riot' | 'retro'

/** Installed by the launcher itself, without the store's app. */
export interface OwnInstall {
  store: AccountId | 'mystore'
  id: string
  dir: string
  target: 'windows' | 'linux'
  version?: string
  /** Which edition of the game, where a store has several. */
  choice?: string
  exe?: string
  args?: string
  cwd?: string
  /** How it starts, when that isn't simply its program. */
  launch?: LaunchSpec
  /** `own`: belongs to this game and version alone, so it isn't skipped because another game had the same file. */
  setup?: { name: string; exe: string; args: string[]; own?: string }[]
  size?: number
  /** The game's entries in the start menu, the one that starts it first. Old games have others for their settings or an editor. */
  starts?: { name: string; exe: string; args?: string; cwd?: string }[]
  /** Its setup, or the person, chose this folder. The launcher never deletes it as a whole. */
  elsewhere?: boolean
}

export interface Game extends FoundGame {
  id: string
  emu?: EmuGame
  /** Belongs to an account the person signed in to. */
  owned?: boolean
  /** Another store's own app has to install it. */
  needs?: string
  /** There is a version made for Linux. */
  linux?: boolean
  heroUrl?: string
  own?: OwnInstall
  /** The newest version in the store, when it differs from the one that is installed. */
  newer?: string
  addedAt: number
  /** Play time measured here. */
  trackedMinutes: number
  trackedLast?: number
  favorite?: boolean
  hidden?: boolean
  /** The store no longer reports it as installed. */
  missing?: boolean
  customTitle?: string
  /** Linux: which fixes of umu's list are for this game, when its source doesn't say it. */
  umu?: { store: string; code: string }
  /** Steam-style launch options, for games started directly. */
  launchOptions?: string
  /** The person chose the program themselves; scans leave it alone. */
  launchPicked?: boolean
  winePrefix?: string
  /** Proton choice for this game (Linux). Unset means the default. */
  proton?: string
  /** Linux: not through umu, whatever the settings say. */
  noUmu?: boolean
  /** Prerequisites to have in the prefix (Linux). Unset means: the ones that came with the game. */
  parts?: string[]
  /** What the game's own files ask Windows for, and what they looked like then. */
  needed?: { stamp: string; parts: Record<string, (32 | 64)[]> }
  /** Which Proton build each prerequisite was last installed with. A "!" in front: it didn't work, and is tried once more. */
  partsDone?: Record<string, string>
  /** Extra save folders or files the person added. */
  savePaths?: string[]
  /** Those of them that the launcher found after the game was played. */
  savesFound?: string[]
  /** Found, and then taken off by the person. */
  savesNot?: string[]
  /** Small saves that Unity keeps in Windows' registry. */
  saveKeys?: string[]
  /** Not certain enough yet, and how often it was looked for. */
  saveHints?: Record<string, number>
  saveLooked?: number
  /** Back up and upload after playing. */
  saveAuto?: boolean
  /** Fetch a newer cloud save before playing. Unset means: decide per game. */
  savePull?: boolean
  cover?: number
  hero?: number
  customCover?: boolean
  customHero?: boolean
}

export type SaveState = 'none' | 'unknown-location' | 'local' | 'pending' | 'synced' | 'conflict' | 'working' | 'error'

export interface SaveBlock { id: string; cloud: boolean; at: number }

export interface SaveSummary {
  state: SaveState
  message?: string
  lastSavedAt?: number
  blocks: SaveBlock[]
}

export interface GameView {
  id: string
  title: string
  source: GameSource
  recomp?: RecompInfo
  /** Emulator games: the console, and what plays them. */
  system?: string
  rom?: string
  player?: string
  /** All games of its emulator share these saves, such as a memory card. */
  sharedSave?: string
  /** Its saves were looked for after playing, and weren't found yet. */
  saveLooked?: boolean
  /** Why saves can't be backed up. */
  noSaves?: string
  installDir: string
  minutes: number
  lastPlayed?: number
  addedAt: number
  favorite: boolean
  hidden: boolean
  /** Gone from this PC, and nothing here can bring it back. */
  missing: boolean
  /** Owned, but not installed. */
  away: boolean
  /** Can be downloaded inside the launcher. */
  canInstall: boolean
  /** What has to install it instead. */
  /** This store's own app can show the game too, for example "Battle.net". */
  opensIn?: string
  needs?: string
  /** Installed by the launcher: it can also update, check and uninstall it. */
  own: boolean
  outdated: boolean
  uninstalls: boolean
  trophies?: { unlocked: number; total: number; points?: number; max?: number }
  needsExe: boolean
  directExe?: string
  /** What the game's setup put into the start menu, and which of it Play starts. */
  starts?: string[]
  start?: number
  launchOptions: string
  winePrefix?: string
  /** How a Windows game gets to run on Linux: with a Proton chosen here, or one chosen in Steam. */
  runner?: 'proton' | 'steam'
  proton?: string
  noUmu?: boolean
  steamTool?: string
  saveAuto: boolean
  savePull: boolean
  steamCloud: boolean
  /** Linux: how Valve rated it for the Steam Deck. */
  deck?: 'verified' | 'playable' | 'unsupported'
  /** Linux: Steam's library has an entry that starts it here. */
  inSteam?: boolean
  cover?: string
  hero?: string
  save: SaveSummary
  /** It has an installer in the person's own store. `more`: patches and add-ons. `far`: on a network drive. `away`: that isn't connected. */
  shelf?: { size: number; at: number; more: number; far: boolean; away: boolean }
}

export type SnapshotReason = 'after-play' | 'manual' | 'changed' | 'before-restore' | 'kept'

export interface SnapshotMeta {
  v: 1
  id: string
  game: { title: string; slug: string; source: GameSource; steamAppId?: string }
  createdAt: number
  /** Newest change among the save files; decides which save is the latest. */
  savedAt: number
  device: { id: string; name: string; os: string }
  hash: string
  size: number
  files: { p: string; s: number; m: number }[]
  reason: SnapshotReason
  /** Uploaded while another PC had newer progress. Never treated as the latest save. */
  diverged?: boolean
  minutes?: number
  /** Where the launcher found them, so that other PCs don't have to look. */
  places?: string[]
}

export interface SnapshotView {
  id: string
  savedAt: number
  createdAt: number
  size: number
  fileCount: number
  device: string
  thisDevice: boolean
  local: boolean
  cloud: boolean
  current: boolean
  reason: SnapshotReason
  diverged: boolean
}

export interface SaveLocation { path: string; files: number; size: number; custom: boolean; found?: boolean }

export interface ConflictInfo {
  gameId: string
  title: string
  local: { savedAt?: number; size: number; files: number }
  cloud: { id: string; savedAt: number; size: number; files: number; device: string }
}

export interface StoreView {
  id: StoreId
  name: string
  found: boolean
  enabled: boolean
  count: number
  error?: string
}

export interface FolderCandidate {
  dir: string
  title: string
  exes: { path: string; label: string; size: number; likely: boolean }[]
  alreadyAdded: boolean
  /** A PC version of a console game: its program is picked already. */
  recomp?: RecompInfo
  /** One of several games in the same folder. */
  alone?: boolean
}

export interface FolderPick { dir: string; title: string; exe: string; alone?: boolean }

export type ConnectMethod = 'signin' | 'folder'

export interface CloudPrompt { label: string; help?: string; options?: { value: string; label: string }[]; secret?: boolean }

export interface CloudView {
  status: 'off' | 'connecting' | 'ready' | 'error'
  provider?: string
  method?: ConnectMethod
  account?: string
  folder: string
  used?: number
  total?: number
  /** What is happening, or what went wrong. */
  message?: string
  /** A sign-in page that can be opened again. */
  link?: string
  prompt?: CloudPrompt
  lastSync?: number
}

export type BatteryKind = 'controller' | 'headphones' | 'speaker' | 'mouse' | 'keyboard' | 'pen' | 'phone' | 'watch' | 'pc' | 'other'
export interface BatteryView {
  id: string
  name: string
  kind: BatteryKind
  percent: number
  /** The device only knows steps such as "low" or "full". */
  rough?: boolean
  charging?: boolean
  /** Earbuds: each of them, and their case. */
  parts?: BatteryPart[]
}
/** What is in the cloud besides saves. */
export interface BackupView {
  at?: number
  error?: string
  /** Pictures on their way, or how many there are. */
  art?: { done: number; total: number }
  /** Other PCs whose settings can be used here. */
  pcs: { id: string; name: string; at: number }[]
  /** A new launcher: ask if the settings of this PC should be used. */
  offer?: string
  /** Settings were taken over, and the ones from before are still there. */
  undo?: boolean
}
export interface BatteryPart { part?: 'left' | 'right' | 'case'; percent: number; charging?: boolean; /** When it was told. Only for the main process. */ at?: number }
export interface Settings {
  theme: 'system' | 'dark' | 'light'
  /** How surfaces look: the launcher's own way, glossy with a sky and bubbles, or clear glass. */
  style: 'usual' | 'aero' | 'glass'
  /** Glass: from 0, clear, to 100, tinted. */
  tint: number
  stores: StoreId[] | null
  /** Store apps the person has already been asked about. */
  askedStores: StoreId[]
  gameFolders: string[]
  /** The person's own store. Passwords for servers aren't in here. */
  ownStore?: { name?: string; places: { id: string; path: string; user?: string }[] }
  uploadAfterPlay: boolean
  fetchBeforePlay: boolean
  /** Keep copies of the last saves on this PC, and how many of each game. */
  copies: boolean
  keep: number
  minimizeOnPlay: boolean
  closeToTray: boolean
  openAtLogin: boolean
  cloudFolder: string
  /** A build's id, or "latest:<family>" for the newest release of a family. */
  proton: string
  /** Linux: start Windows games through umu, which brings Steam's runtime and the ready-made fixes. Otherwise Proton is started directly. */
  umu: boolean
  /** Look for new versions of Reborn Game Launcher. */
  updateNotices: boolean
  /** Install them without asking. Unset: ask, the way the Reborn mods do. */
  updateAuto?: boolean
  /** Start in the big view for a TV or handheld. */
  startFullscreen: boolean
  /** A Play button under each cover. Clicking the cover plays either way. */
  playButtons: boolean
  /** The button in the middle of a controller, LB, RB and View, or a key bring the launcher over a game. Unset: yes. */
  overGame?: boolean
  /** Which of the lower and the right button says yes. Unset: the right one on Nintendo's controllers. */
  padConfirm?: 'auto' | 'south' | 'east'
  /** The buttons that are drawn. Unset: those of whatever is in use. */
  padLook?: 'auto' | 'keys' | PadKind
  /** Controllers that the person set up, in SDL's format. */
  padMaps?: string[]
  /** Unset: the usual light blue. */
  colors?: Partial<Record<Look, Colors>>
  /** Battery icons of wireless devices, at the top right. */
  batteries: boolean
  /** Switch PlayStation controllers to full Bluetooth reports, which hold their battery. */
  padFullReports: boolean
  /** Offer the Reborn and Revived mods. */
  modOffers: boolean
  /** Mods the person never wants to be asked about. */
  modsMuted: string[]
  /** Where downloaded games go, unless another folder is picked. */
  installDir: string
  /** Show the folder and size before every download. */
  askInstall: boolean
  autoUpdateGames: boolean
  /** Messages and invites from the stores' chats. */
  chat: boolean
  /** Friends on GOG and Epic can see what is played here. */
  sharePlaying: boolean
  /** List everything in PC Game Pass, not only what was played already. */
  gamePass: boolean
  /** Friends and League's challenges, read from the Riot Client while it is open. Off until the person turns it on. */
  riotLocal: boolean
  /** Look for achievements of games whose store has none, and keep them here. */
  medals: boolean
  /** Answer games without a store that ask Steam or GOG Galaxy for their achievements. */
  hear: boolean
  /** Say so when something is unlocked in a running game. */
  medalNotes: boolean
  medalSound: boolean
  /** Where on the screen. */
  medalPlace: CardPlace
  /** Look for the saves of games that nobody has listed, after they were played. */
  findSaves: boolean
  /** Recompiled games may report their achievements to the launcher. */
  recomps: boolean
  /** Whose achievements in World of Warcraft are shown. */
  wow?: { region: string; realm: string; name: string }
  /** Name and picture come from this account, as long as the person hasn't chosen their own. */
  profileFrom?: AccountId
  /** What the person calls themselves here. */
  profileName?: string
  /** A picture of their own (the number is its age), none at all, or the one of an account. */
  profilePicture?: number | 'none' | AccountId
  /** The button next to the name was used. It only shows once; afterwards the settings have it. */
  nameAsked: boolean
}

export interface AccountView {
  id: AccountId
  name: string
  /** On the store's page, with a key from it, or not at all, because the store's own app has the account. */
  how: 'page' | 'key' | 'app'
  status: 'off' | 'working' | 'on' | 'over'
  user?: string
  avatar?: string
  games?: number
  message?: string
  /** Rockstar: signed in on its site as well, for friends and achievements. */
  web?: string
}
/** "unknown": the store has friends, but doesn't say who is there. */
export type Presence = 'playing' | 'online' | 'away' | 'offline' | 'unknown'
/** A store's own app. */
export interface LauncherView { id: StoreId; name: string; about: string; state: 'here' | 'away' | 'busy' | 'never'; note?: string; share?: number; /** Linux: the Windows version runs with Proton. */ proton?: boolean }
export interface LaunchersView { apps: LauncherView[]; distro?: Distro; native?: { id: string; name: string; about: string; here: boolean }[] }
export interface FriendView {
  id: string
  from: AccountId
  name: string
  avatar?: string
  state: Presence
  game?: string
  /** The same game in this library. */
  gameId?: string
  note?: string
  last?: number
  /** Can be joined in their game right now. */
  join?: boolean
}
/** A conversation in the list. `id` is the friend's. */
export interface ChatHead { id: string; unread: number; at: number; last?: string; mine?: boolean; typing?: boolean }
export interface ChatMessage { id: string; mine: boolean; text: string; at: number; state?: 'sending' | 'failed'; why?: string; /** `joins`: leads right into the friend's game. */ invite?: { title: string; gameId?: string; joins: boolean } }
export interface ChatView {
  id: string
  /** Messages in the launcher, on the store's own page (shown in the launcher), or only in the store's own app. */
  how: 'here' | 'page' | 'app'
  messages: ChatMessage[]
  more: boolean
  loading: boolean
  typing: boolean
  error?: string
  limit: number
  page?: { url: string; partition: string; note: string }
  app?: { name: string; why: string }
}
/** A sign-in page that is shown in the launcher's own window. `depth`: more than one lie on top of each other. */
export interface StageView { store: string; host: string; back: boolean; depth: number }
/** What a controller does there. */
export interface SignPad { move?: [number, number]; wheel?: number; click?: boolean; back?: boolean; keys?: string; erase?: boolean; enter?: boolean }
/** Choosing files inside the launcher, where a second window has no place. */
export interface ChooserView { title: string; folder: boolean; many: boolean; at: string }
export interface ChooserList { path: string; up?: string; places: { name: string; path: string }[]; rows: { name: string; dir: boolean; size?: number }[] }
/** An invite that just came in. */
export interface InviteNotice { id: string; friend: string; name: string; avatar?: string; title: string; gameId?: string; joins: boolean; line?: string; at: number }
export interface MeView { name: string; /** Achievement Points. */ points: number; /** What stands there without a name of one's own. */ usual: string; avatar?: string; from?: AccountId; playing?: string; since?: number }

export interface TrophyView { id: string; name: string; about?: string; icon?: string; gray?: string; at?: number; done: boolean; hidden?: boolean; rarity?: number; points?: number; share?: number }
/** "own": kept by the launcher itself. */
export type TrophyFrom = AccountId | 'own'
export interface TrophyList { from: TrophyFrom; at: number; items: TrophyView[]; note?: string; page?: string; source?: MedalSource; hears?: Hears }
/** What the main process wants the page to open. */
export interface Ask { get?: string; installers?: boolean; chat?: string; play?: string; game?: string; /** The achievements of this game. */ medals?: string; /** The launcher listened to this game for the first time. */ heard?: string; /** Over a game: from the beginning. */ over?: boolean; /** It was a button on a controller. */ pad?: boolean; /** A place in the launcher, as the page names it. */ page?: unknown }
/**
 * A game that asks Steam or GOG Galaxy for its achievements, and the launcher answers. wait: it has to run once without Steam first.
 * setup: Windows has to know Galaxy's service for some games.
 */
export interface Hears { by: 'steam' | 'gog'; now: 'on' | 'wait' | 'off' | 'setup' }
/** Where the list of a game comes from that has none at its store. `hand`: can be ticked off by hand. `auto`: the game or its emulator says what is unlocked. */
export interface MedalSource { kind: 'steam' | 'retro' | 'file' | 'game' | 'emulator'; name: string; hand: boolean; picked: boolean; auto?: boolean }
export interface MedalChoice { kind: 'steam' | 'retro' | 'game'; id: string; title: string; note: string }
/** The page with all achievements. */
export interface TrophyPage {
  /** Achievement Points, also of games that aren't here any more. */
  points: number
  unlocked: number
  total: number
  perfect: number
  games: { id: string; title: string; unlocked: number; total: number; last?: number; from?: TrophyFrom; points?: number; max?: number }[]
  recent: { gameId: string; game: string; name: string; about?: string; icon?: string; at: number; rarity?: number; points?: number }[]
  /** Those that only the launcher knows, in the cloud. */
  own: number
  devices: number
  backedUp?: number
  backupError?: string
}

export interface DownloadView {
  gameId: string
  title: string
  from: AccountId | 'mystore'
  kind: 'install' | 'update' | 'repair'
  status: 'waiting' | 'running' | 'paused' | 'failed' | 'done'
  dir: string
  message?: string
  share?: number
  done?: number
  total?: number
  speed?: number
  /** Seconds. */
  left?: number
}
/** A file that a store's page handed out. It goes into the Downloads folder. */
export interface FetchView { id: string; name: string; file: string; state: 'running' | 'done' | 'failed'; got: number; total?: number }
/** What the launcher knows about the game on a store's page. */
export interface ShopLook {
  /** It is in the library, `here`: from this same store. */
  game?: string
  here?: boolean
  /** Free, and can be put into the library right away: its number in the store. */
  take?: string
}
/** Everything the download dialog shows. */
export interface InstallPlan {
  dir: string
  download?: number
  disk?: number
  free?: number
  targets: ('windows' | 'linux')[]
  target: 'windows' | 'linux'
  /** Editions of the game to choose from, such as the full game and a demo. */
  choices?: { value: string; label: string; note?: string }[]
  choice?: string
  /** Folders to choose from: the default, and Steam's own. */
  folders: string[]
  problem?: string
  note?: string
  /** The store's own app asks for the folder itself. */
  asks?: string
  /** Only a drive can be chosen, the folder is up to Windows. */
  drives?: { path: string; free?: number }[]
  /** The store's own app, which has to be there for the game to start. */
  helper?: { name: string; missing: boolean; must?: boolean }
  /** The store's own app can take over when the launcher can't do it. */
  elsewhere?: string
  /** The sizes are a guess: only the setup knows them. */
  rough?: boolean
  /** Patches and add-ons that can come along. */
  addons?: { id: string; title: string; patch: boolean; size: number }[]
  /** The archive has a password. */
  locked?: boolean
  /** There is a setup, which could also be clicked through. */
  setup?: boolean
}
/** The person's own store. */
export interface OwnStoreView {
  name: string
  looking: boolean
  /** `net`: a server that the launcher signs in to itself. "locked": it wants another password. */
  places: { id: string; path: string; net: boolean; user?: string; games: number; state: 'ok' | 'looking' | 'away' | 'locked' | 'failed'; note?: string }[]
}
export interface ProfileView {
  minutes: number
  games: number
  /** The last eight weeks, oldest first. */
  weeks: { from: number; minutes: number }[]
  top: { id?: string; title: string; minutes: number }[]
  /** Hours are added up from this many PCs. */
  devices: number
  backedUp?: number
  backupError?: string
}

export interface ModView {
  id: string
  gameId: string
  name: string
  game: string
  repo: string
  fixes: string[]
  adds: string[]
  note?: string
  state: 'offer' | 'busy' | 'installed' | 'update'
  version?: string
  installed?: string
  size?: number
  share?: number
  error?: string
  /** Has to be installed by hand on this system. */
  manual: boolean
  removal?: string
  muted: boolean
  /** Linux: what the launcher tells Proton for this mod. */
  sets?: string[]
  /** Linux, a game that Steam starts: the launch options that belong there, and whether they are. */
  steam?: { line: string; done: boolean }
}

export interface UpdateView {
  current: string
  version?: string
  /** What is new in every version since the one that is installed, the newest first. */
  changes?: { version: string; notes: string; at?: number }[]
  size?: number
  page?: string
  status: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'unpacking' | 'restarting' | 'failed'
  share?: number
  error?: string
  /** The question is on screen. */
  asking?: boolean
  /** Installed by a package manager, which has to update it; the button opens the release page. */
  manual?: boolean
}

export interface ProtonBuild {
  id: string
  name: string
  path: string
  from: 'Steam' | 'Steam folder' | 'System' | 'Launcher'
  family?: string
  /** What Steam calls this build in its own settings. */
  steamName?: string
  removable: boolean
}

export interface ProtonFamily { id: string; name: string; by: string; about: string }

export interface ProtonRelease { family: string; name: string; url: string; sum?: string; size: number; date: number; preview: boolean }

/** A prerequisite such as a Visual C++ runtime. */
export interface PartView {
  id: string
  name: string
  /** From the game's own folder, or downloaded with Winetricks. */
  from: 'game' | 'download'
  on: boolean
  /** Installed with the Proton version that the game uses now. */
  ready: boolean
  /** The game's files ask for it. */
  needed?: boolean
}

export type InstallStatus = 'reading' | 'password' | 'ready' | 'waiting' | 'unpacking' | 'running' | 'pick' | 'done' | 'failed'

export interface InstallItem {
  id: string
  /** The file that was picked: a setup program, an archive or a disc image. */
  file: string
  title: string
  kind: 'setup' | 'archive'
  /** Programs inside the archive or image. */
  setups: { path: string; likely: boolean }[]
  setup?: string
  /** Unpack only: the archive holds the game itself. */
  portable?: boolean
  /** Add-on or patch for this game (game id) or for an earlier item in the list. */
  into?: string
  status: InstallStatus
  message?: string
  dir?: string
  exes?: FolderCandidate['exes']
  exe?: string
  gameId?: string
}

export interface InstallState { items: InstallItem[]; busy: boolean; drives: { letter: string; path: string }[] }

export interface ProtonState {
  builds: ProtonBuild[]
  families: ProtonFamily[]
  /** Share done (0 to 1) per version being downloaded. */
  downloads: Record<string, number>
}

export interface RunView { gameId: string; phase: 'checking' | 'starting' | 'running' | 'saving'; since: number; note?: string }

export interface AppState {
  platform: string
  version: string
  /** The portable version: the folder that holds everything. */
  portable?: string
  /** Portable: a cloud was used on another PC, but this one isn't signed in yet. */
  cloudBefore?: string
  deviceName: string
  setupDone: boolean
  settings: Settings
  stores: StoreView[]
  /** Installed store apps found since the person was last asked. */
  newStores: StoreId[]
  games: GameView[]
  cloud: CloudView
  scanning: boolean
  run: RunView | null
  bulk?: { done: number; total: number; label: string }
  saveData: { ready: boolean; message?: string }
  emu: EmuState
  proton?: ProtonState
  install?: InstallState
  mods: ModView[]
  /** The mod to ask about right now, as "<game id> <mod id>". */
  modAsk?: string
  update: UpdateView
  /** An update came by itself: what is new since the version before. */
  news?: { from: string; changes: { version: string; notes: string; at?: number }[] }
  batteries: BatteryView[]
  backup: BackupView
  /** `version`: SDL reads the controllers. Without it, the window does that itself. */
  pads: { version?: string; failed?: boolean; list: PadInfo[] }
  fullscreen: boolean
  me: MeView
  /** Where games go when no other folder was chosen. */
  gamesDir: string
  accounts: AccountView[]
  friends: FriendView[]
  chats: ChatHead[]
  stage: StageView | null
  chooser: ChooserView | null
  /** `name`: a Steam Deck or something like it. `gaming`: Steam's fullscreen session, without a desktop. `steam`: the launcher is in Steam's library. */
  /** `handheld`: a Windows PC with a small screen and a controller built in. `xboxMode`: Windows shows no desktop right now. */
  device: { name?: string; gaming: boolean; steam?: boolean; handheld?: boolean; xboxMode?: boolean; /** A key opens the launcher over a game. */ overKey?: boolean }
  /** Where artwork can come from, in the order that it is shown. */
  art: ArtSourceView[]
  invites: InviteNotice[]
  ownStore: OwnStoreView
  downloads: DownloadView[]
  fetches: FetchView[]
  /** Counts up whenever a store's own app comes, goes or gets further. */
  launchersRev: number
}

export interface PlayerOption { value: string; label: string }
export interface EmuSystemView { id: string; name: string; count: number; players: PlayerOption[]; chosen?: string }
/** Emulators and ROM folders, for the settings. */
export interface EmuState {
  folders: string[]
  /** Systems with games in the library. */
  systems: EmuSystemView[]
  apps: { key: string; name: string; path: string; own: boolean }[]
}

export interface RomRow { key: string; title: string; tags: string; extra: boolean; discs: number }
export interface RomGroup { system: string; name: string; players: PlayerOption[]; chosen?: string; games: RomRow[]; already: number }
/** What the import found, before anything is added. */
export interface RomFind {
  folders: { path: string; from?: string }[]
  groups: RomGroup[]
  /** Folders whose console nobody can tell from the files. */
  unsure: { dir: string; count: number; examples: string[] }[]
  emulators: string[]
}
export interface RomChoice { off: string[]; players: Record<string, string>; skip: string[] }

export type PlayResult = { ok: true } | { ok: false; error: string } | { ok: false; conflict: ConflictInfo } | { ok: false; needsExe: true } | { ok: false; needsEmulator: string; names: string[] } | { ok: false; needsInstall: true } | { ok: false; needsHelper: string }

export interface LinuxTools {
  tools: LaunchTool[]
  /** Only on a PC that can run Steam's Gaming Mode. `zip`: the version of the plugin in this launcher. */
  decky?: { here: boolean; version?: string; plugin?: string; zip: string }
  /** Ready-made emulator setups with games in them. */
  emulation: { name: string; path: string; added: boolean }[]
}
export type ArtId = 'steamgriddb' | 'igdb' | 'screenscraper' | 'gametdb' | 'steam' | 'gog' | 'libretro' | 'thegamesdb' | 'wikipedia'
/** `needs`: a key from its page, or a form. `own`: it is the person's key, so it can be taken out again. `developer`: also asks for a developer's id. */
export interface ArtSourceView { id: ArtId; name: string; about: string; on: boolean; needs?: 'page' | 'form'; own?: boolean; developer?: boolean }
export interface ArtLook { games: { id: string; name: string; year?: number }[]; game?: string; pictures: { id: string; url: string; thumb: string; by?: string; note?: string; width: number; height: number }[] }

export interface Toast { id: number; kind: 'info' | 'good' | 'bad'; text: string }

export interface Api {
  state(): Promise<AppState>
  detectStores(): Promise<StoreView[]>
  chooseStores(ids: StoreId[]): Promise<void>
  finishSetup(): Promise<void>
  dismissNewStores(): Promise<void>
  rescan(): Promise<void>
  pickFolder(title: string, start?: string): Promise<string | null>
  pickExe(dir?: string): Promise<string | null>
  scanFolder(dir: string): Promise<FolderCandidate[]>
  addFolderGames(dir: string, picks: FolderPick[]): Promise<number>
  forgetFolder(dir: string): Promise<void>
  /** Looks for ROMs: in these folders, or without them wherever emulators keep theirs. */
  romFind(folders?: string[], assign?: Record<string, string>): Promise<RomFind>
  romAdd(choice: RomChoice): Promise<number>
  romForget(dir: string): Promise<void>
  /** The default emulator of a system, or of one game. An empty text goes back to automatic. */
  setPlayer(system: string, player: string, gameId?: string): Promise<void>
  /** The person picks an emulator's program. Returns the choice for this system. */
  addEmulator(system?: string): Promise<string | null>
  removeEmulator(key: string): Promise<void>
  addGame(title: string, exe: string): Promise<string>
  /** Is this program a PC version of a console game? */
  recompOf(exe: string): Promise<{ title: string; recomp: RecompInfo } | null>
  listExes(gameId: string): Promise<FolderCandidate['exes']>
  updateGame(id: string, patch: Partial<Pick<Game, 'customTitle' | 'favorite' | 'hidden' | 'launchOptions' | 'winePrefix' | 'proton' | 'noUmu' | 'saveAuto' | 'savePull'>>): Promise<void>
  setExe(id: string, exe: string): Promise<void>
  /** Play starts another entry of the game's start menu. */
  setStart(id: string, n: number): Promise<void>
  /** From a file on this PC. */
  setCover(id: string, kind?: 'cover' | 'hero'): Promise<void>
  removeGame(id: string): Promise<void>
  play(id: string, choice?: 'local' | 'cloud' | 'skip'): Promise<PlayResult>
  endSession(): Promise<void>
  /** Asks the running game to close. `force`: ends it. */
  closeGame(force?: boolean): Promise<void>
  /** Over a game: back to it, or to the launcher's own window. */
  overLeave(to?: 'launcher', ask?: Ask): Promise<void>
  overShow(): Promise<void>
  /** Does Windows open its Game Bar with the button in the middle of the controller? `take`: turns that off. Null: it can't here. */
  gameBar(take?: boolean): Promise<boolean | null>
  backup(id: string): Promise<void>
  backupAll(): Promise<void>
  copiesUsed(): Promise<{ copies: number; bytes: number }>
  saves(id: string): Promise<SnapshotView[]>
  locations(id: string): Promise<SaveLocation[]>
  addSavePath(id: string, kind: 'folder' | 'file'): Promise<void>
  removeSavePath(id: string, path: string): Promise<void>
  restore(id: string, snapshot: string): Promise<{ restored: number; skipped: number }>
  conflict(id: string): Promise<ConflictInfo | null>
  resolve(id: string, choice: 'local' | 'cloud'): Promise<void>
  openPath(path: string): Promise<void>
  openLink(url: string): Promise<void>
  setSettings(patch: Partial<Settings>): Promise<void>
  cloudConnect(provider: string, method: ConnectMethod, values: Record<string, string>): Promise<void>
  cloudAnswer(value: string): Promise<void>
  cloudCancel(): Promise<void>
  cloudDisconnect(): Promise<void>
  cloudGuessFolder(provider: string): Promise<string | null>
  protonVersions(family: string, fresh?: boolean): Promise<ProtonRelease[]>
  protonDownload(family: string, name: string): Promise<void>
  protonRemove(id: string): Promise<void>
  setSteamTool(gameId: string, tool: string): Promise<void>
  parts(gameId: string): Promise<PartView[]>
  setPart(gameId: string, part: string, on: boolean): Promise<void>
  installParts(gameId: string): Promise<void>
  addInstallers(): Promise<void>
  changeInstaller(id: string, patch: { title?: string; into?: string | null; setup?: string; password?: string; portable?: boolean; remove?: boolean; move?: -1 | 1 }): Promise<void>
  startInstalls(proton?: string): Promise<void>
  skipInstall(id: string): Promise<void>
  pickInstalled(id: string, exe: string): Promise<void>
  pickInstalledDir(id: string): Promise<void>
  finishInstalls(): Promise<void>
  modAnswer(gameId: string, mod: string, answer: 'yes' | 'no' | 'never'): Promise<void>
  modInstall(gameId: string, mod: string): Promise<void>
  modRemove(gameId: string): Promise<void>
  /** Linux: writes what the mod needs into Steam's launch options. Steam restarts once for it. */
  modSteam(gameId: string): Promise<void>
  modAskAgain(mod: string): Promise<void>
  updateCheck(): Promise<void>
  updateAnswer(answer: 'yes' | 'no' | 'never'): Promise<void>
  updateCancel(): Promise<void>
  /** The person has read what is new after an update. */
  newsRead(): Promise<void>
  copyText(text: string): Promise<void>
  /** A dialog is open: dim the window's own buttons with the page. */
  shade(on: boolean): Promise<void>
  fullscreen(on: boolean): Promise<void>
  /** Levels that only the window can read. */
  batteryReport(list: BatteryView[]): Promise<void>
  batteryRefresh(): Promise<void>
  /** Settings of another PC from the backup. "back": those from before. Null: not now. */
  useSettings(id: string | null): Promise<void>
  /** HeadsetControl, for headsets with a USB receiver. `command`: what Linux needs once. */
  headsets(what?: 'get' | 'remove'): Promise<{ there: boolean; own: boolean; found: number; command?: string }>
  /** Hands on one controller as it is, for setting it up. Without an id it stops. */
  padLearn(id?: number): Promise<void>
  /** Keeps how a controller's buttons are laid out, or forgets it. */
  padMap(guid: string, line?: string): Promise<void>
  /** Shakes a controller, to see which one it is. */
  padRumble(id: number): Promise<void>
  signIn(id: AccountId, values?: { user: string; key: string }): Promise<void>
  signOut(id: AccountId): Promise<void>
  refreshAccounts(): Promise<void>
  installPlan(id: string, choice?: { dir?: string; target?: 'windows' | 'linux'; choice?: string }): Promise<InstallPlan>
  install(id: string, choice: { dir: string; target: 'windows' | 'linux'; helper?: boolean; choice?: string; /** Own store: add-ons to leave out, and whether the setup shows its windows. */ more?: { skip?: string[]; show?: boolean } }): Promise<void>
  /** The person's own store: adds a folder, chosen by the person. False: nothing was chosen. */
  storeFolder(): Promise<boolean>
  /** Signs in to a server and lists its folders. */
  storeBrowse(address: string, user: string, password: string): Promise<{ address: string; folders: string[] }>
  storeNet(address: string, user: string, password: string): Promise<void>
  storeForget(id: string): Promise<void>
  storeName(name: string): Promise<void>
  storeLook(now: boolean): Promise<void>
  /** The password of an archive. It isn't kept. */
  storePassword(id: string, password: string): Promise<void>
  /** The game is on this PC already: the person shows where. False: nothing was chosen. */
  storeHere(id: string): Promise<boolean>
  /** Installs the store's app that this game needs to start. */
  getHelper(id: string): Promise<void>
  /** Shows the game in its store's own app. */
  openElsewhere(id: string): Promise<void>
  /** Update, or check and repair, a game that the launcher installed. */
  refreshGame(id: string, kind: 'update' | 'repair'): Promise<void>
  /** Backs up the saves first and stops if that fails, unless `anyway`. */
  uninstall(id: string, anyway?: boolean): Promise<void>
  download(id: string, what: 'pause' | 'resume' | 'cancel' | 'first' | 'clear'): Promise<void>
  /** What the launcher knows about the game on this page of a store. */
  shopLook(shop: StoreId, url: string): Promise<ShopLook | null>
  /** Puts a free game into the library. Returns its id there. */
  shopTake(shop: StoreId, ref: string): Promise<string>
  /** The stores' own apps. */
  launchers(): Promise<LaunchersView>
  launcherGet(id: string): Promise<void>
  launcherOpen(id: string): Promise<void>
  /** Signs in or out on Rockstar's site, which has friends and achievements. */
  rockstarSite(on: boolean): Promise<void>
  /** The person looked around in a store: something may be new in their account. */
  shopLeft(shop: StoreId, moved: boolean): Promise<void>
  /** Opens a conversation, and marks it as read. Later messages come through `onChat`. */
  chatOpen(friend: string): Promise<ChatView>
  chatClose(friend?: string): Promise<void>
  chatOlder(friend: string): Promise<void>
  chatSend(friend: string, text: string): Promise<void>
  /** A message that didn't get through: try again, or drop it. */
  chatAgain(friend: string, message: string, retry: boolean): Promise<void>
  /** Fullscreen: the store's own page for messages, in the launcher's window. */
  chatPage(friend: string): Promise<void>
  /** Without a game: the one that runs. "copy": this store's chat is a page, so the words are in the clipboard. */
  invite(friend: string, game?: string): Promise<{ how: 'real' | 'text' | 'copy'; title: string }>
  /** False: there is nothing to join, only a game to start. */
  join(friend: string, message?: string): Promise<boolean>
  answerInvite(id: string, yes: boolean): Promise<{ joined: boolean; gameId?: string }>
  /** Where the page of `stage` goes, and what a controller does on it. */
  stagePlace(box: { x: number; y: number; width: number; height: number }): Promise<void>
  stagePad(p: SignPad): Promise<void>
  stageClose(): Promise<void>
  chooserList(dir: string, make?: string): Promise<ChooserList>
  /** Nothing chosen: closed without an answer. */
  chooserDone(paths: string[]): Promise<void>
  /** Gaming Mode: shows or hides Steam's keyboard. */
  keyboard(on: boolean): Promise<void>
  /** Puts a game, or the launcher itself, into Steam's library. */
  steamAdd(game?: string): Promise<void>
  steamRemove(game?: string): Promise<void>
  /** Cancels a file from a store's page, or takes it off the list. */
  fetchClear(id: string): Promise<void>
  trophies(id: string, fresh?: boolean): Promise<TrophyList | null>
  trophyPage(): Promise<TrophyPage>
  /** Ticks an achievement off that the launcher keeps, or takes that back. */
  medalTick(id: string, medal: string, on: boolean): Promise<TrophyList | null>
  /** Lists that fit a game, by name or by a link to its page. */
  medalLists(id: string, words?: string): Promise<MedalChoice[]>
  /** Undefined: the launcher looks by itself again. Null: none for this game. */
  medalPick(id: string, choice?: MedalChoice | null): Promise<TrophyList | null>
  /** A list from a file. */
  medalFile(id: string): Promise<TrophyList | null>
  /** Shows what an unlocked achievement looks like. */
  medalTry(): Promise<void>
  /** Whether the launcher answers this game when it asks Steam for its achievements. */
  medalHear(id: string, on: boolean): Promise<TrophyList | null>
  /** Windows: puts the small service for GOG games in place. */
  galaxySetup(id: string): Promise<TrophyList | null>
  /** Windows: is the small service for GOG games there? `remove` takes it away. */
  galaxyService(remove?: boolean): Promise<boolean>
  profile(): Promise<ProfileView>
  /** An empty name goes back to the usual one. */
  setProfile(p: { name?: string; picture?: AccountId | 'none' }): Promise<void>
  /** The person picks a picture of their own. */
  /** False: nothing was chosen. */
  pickPicture(): Promise<boolean>
  /** What other PCs call this one, for example in the list of saves. */
  setDeviceName(name: string): Promise<void>
  /** Linux: how well the game runs with Proton, from protondb.com. */
  protonDb(id: string): Promise<{ app: string; tier: 'platinum' | 'gold' | 'silver' | 'bronze' | 'borked' | 'native' | 'pending'; now?: string; total: number } | null>
  /** Linux: what games can be started with here, and what belongs to a Steam Deck. */
  linuxTools(): Promise<LinuxTools>
  /** Desktop Mode: runs Decky Loader's own installer, which asks for the password itself. */
  deckyGet(): Promise<void>
  /** Puts the launcher's plugin into Downloads, where Decky can pick it up. Returns the file. */
  deckyZip(): Promise<string>
  /** Connects a source of artwork. SteamGridDB without a key: the person gets one on its page, in a small window. */
  artConnect(source: ArtId, values?: Record<string, string>): Promise<void>
  artForget(source: ArtId): Promise<void>
  /** Sources that can have such a picture for this game. */
  artFor(id: string, kind: 'cover' | 'hero'): Promise<ArtId[]>
  /** Games there with this name, and the pictures of the first one, or of `game`. */
  artLook(id: string, kind: 'cover' | 'hero', source: ArtId, game?: string, words?: string): Promise<ArtLook>
  artUse(id: string, kind: 'cover' | 'hero', source: ArtId, url: string): Promise<void>
  /** Windows handhelds: finishes saving, closes the launcher and turns the PC off. */
  power(how: 'off' | 'restart'): Promise<void>
  quit(): Promise<void>
  /** `games` is null when they are the same as before. */
  onState(cb: (s: Omit<AppState, 'games' | 'friends'> & { games: GameView[] | null; friends: FriendView[] | null }) => void): () => void
  onToast(cb: (t: Toast) => void): () => void
  /** The open conversation has something new. */
  onChat(cb: (v: ChatView) => void): () => void
  onPad(cb: (s: PadState) => void): () => void
  onPadRaw(cb: (s: RawState) => void): () => void
  /** The launcher's window came to the front, or another one did. */
  onFront(cb: (front: boolean) => void): () => void
  /** The launcher itself opens something: a game to download, or the list of installers. */
  onAsk(cb: (a: Ask) => void): () => void
}
