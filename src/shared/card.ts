/** An unlocked achievement, as it is shown over a game. */
export interface Card { name: string; game: string; /** The game's number, for a click. */ id?: string; points?: number; /** A data URL. */ icon?: string; /** Percent of players who have it. */ rarity?: number; /** Several at once, as one. */ count?: number; sound: boolean }
export const CARD_PLACES = ['bottom', 'top', 'bottom-right', 'top-right'] as const
export type CardPlace = (typeof CARD_PLACES)[number]
/** What the pop-up looks like: the launcher's colors, and where it stands. */
export interface CardLook { theme: 'dark' | 'light'; colors?: unknown; style?: 'usual' | 'aero' | 'glass'; place: CardPlace }
