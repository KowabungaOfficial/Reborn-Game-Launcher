import type { OwnInstall, TrophyView } from '../../shared/types'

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
export interface Plan { download?: number; disk?: number; folder?: string; version?: string }
export interface Meterable { share?: number; got?: number; total?: number; speed?: number; left?: number; note?: string; /** Where the files go, as soon as that is known. */ folder?: string }
export interface Work {
  id: string
  title: string
  /** The folder that game folders go into. */
  base: string
  /** Where the game is already: for updates and checks. */
  dir?: string
  target: Target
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
  state: 'playing' | 'online' | 'away' | 'offline'
  /** Title of the game, and its id in that store. */
  game?: string
  ref?: string
  note?: string
  last?: number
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
}
export type AskSignIn = (p: SignInPage) => Promise<string>
