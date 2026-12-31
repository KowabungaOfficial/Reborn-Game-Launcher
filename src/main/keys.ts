/**
 * Keys that belong to the launcher itself, put in while building from "keys.json" (which isn't in the repository).
 * Without them, people use a key of their own.
 */
declare const __KEYS__: { screenscraper?: { id: string; password: string }; igdb?: { id: string; secret: string }; thegamesdb?: string } | undefined
export const KEYS = (typeof __KEYS__ === 'undefined' ? undefined : __KEYS__) ?? {}
