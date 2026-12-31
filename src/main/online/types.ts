import type { InstallPlan, OwnInstall, TrophyView } from '../../shared/types'

export interface Who { id: string; name: string; avatar?: string }

/** A game that belongs to an account, installed or not. */
export interface Owned {
  id: string
  /** Other numbers of the same game, to recognise it when it was installed by the store's own app. */
  ids?: string[]
  title: string
  cover?: string
  hero?: string
  /** Another store's own app has to install it, for example "the EA app". */
  needs?: string
  /** There is a version made for Linux. */
  linux?: boolean
  minutes?: number
  last?: number
  version?: string
}

export type Target = 'windows' | 'linux'
export interface Plan { download?: number; disk?: number; folder?: string; version?: string; choices?: { value: string; label: string; note?: string }[]; choice?: string; problem?: string; note?: string; rough?: boolean; addons?: InstallPlan['addons']; locked?: boolean; setup?: boolean }
export interface Meterable { share?: number; got?: number; total?: number; speed?: number; left?: number; note?: string; /** Where the files go, as soon as that is known. */ folder?: string }
export interface Work {
  id: string
  /** The game's id in the library. */
  game?: string
  title: string
  /** The folder that game folders go into. */
  base: string
  /** Where the game is already: for updates and checks. */
  dir?: string
  target: Target
  /** Which edition of the game, where a store has several. */
  choice?: string
  /** Own store: add-ons to leave out, and whether the setup shows its windows. */
  more?: { skip?: string[]; show?: boolean }
  kind: 'install' | 'update' | 'repair'
  signal: AbortSignal
  tell(m: Meterable): void
}
/** A game that the launcher put on this PC itself. */
export type Own = OwnInstall
export type SetupStep = NonNullable<OwnInstall['setup']>[number]

export interface Friend {
  id: string
  name: string
  avatar?: string
  /** "unknown": the store has friends, but doesn't say who is there. */
  state: 'playing' | 'online' | 'away' | 'offline' | 'unknown'
  /** Title of the game, and its id in that store. */
  game?: string
  ref?: string
  note?: string
  last?: number
  /** Others can come along right now. */
  join?: { app: string; lobby?: string; server?: string }
}

export type Trophy = TrophyView

/** Asks the person to sign in on the store's own page, and returns what the page handed over. */
export interface SignInPage {
  store: string
  url: string
  partition: string
  agent?: string
  /** Looks at every page on the way; an answer ends the sign-in. `read` gets what the store's page noted for itself. */
  found(url: string, page: () => Promise<string>, read: (keys: string[]) => Promise<Record<string, string | null>>): string | undefined | Promise<string | undefined>
  /** The person is signed in, but the page that hands it over didn't come: where to go once more. */
  again?(url: string): string | undefined
  /** What it waits for can appear without another page: look every so many milliseconds. */
  every?: number
}
export type AskSignIn = (p: SignInPage) => Promise<string>
