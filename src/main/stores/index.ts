import type { FoundGame, StoreId } from '../../shared/types'
import type { Env } from '../env'
import { amazon, battlenet, epic, gog, gogOffline, humble, itch, rockstar, ubisoft, xbox } from './windows'
import { ea, origin } from './ea'
import { heroic, lutris } from './linux'
import { steam } from './steam'

export interface Store {
  id: StoreId
  name: string
  platforms: ('win32' | 'linux')[]
  /** Is the store app (or anything it installed) on this PC? */
  detect(env: Env): Promise<boolean>
  /** `owned`: numbers of the games that belong to the person's account at this store. */
  scan(env: Env, owned?: string[]): Promise<FoundGame[]>
}

/** Order matters: when two stores report the same folder, the first one keeps the game. */
export const STORES: Store[] = [
  steam, epic, gog, gogOffline, ea, origin, ubisoft, battlenet, xbox, rockstar, amazon, itch, humble, heroic, lutris,
]
