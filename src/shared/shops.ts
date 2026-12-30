import type { AccountId, StoreId } from './types'

/** A storefront that can be browsed inside the launcher. */
export interface Shop {
  id: StoreId
  name: string
  home: string
  /** The page that lists what matches. `at` is the page that is open: some shops keep the country in their addresses. */
  search?(words: string, at?: string): string
  /** The account that the launcher knows for it. Both share one sign-in, where the store allows that. */
  account?: AccountId
  /** Cookies of its own, for shops without an account here, and for those whose sign-in isn't kept on the drive. */
  partition: string
}

const q = encodeURIComponent
/** "https://store.ubisoft.com/us/..." is the shop for "us". */
const country = (at: string | undefined, host: RegExp, form: RegExp, other: string) => { try { const u = new URL(at!); return host.test(u.host) ? form.exec(u.pathname)?.[1] ?? other : other } catch { return other } }

export const SHOPS: Shop[] = [
  { id: 'steam', name: 'Steam', account: 'steam', partition: 'persist:signin-steam', home: 'https://store.steampowered.com/', search: (w) => `https://store.steampowered.com/search/?term=${q(w)}` },
  { id: 'epic', name: 'Epic Games', account: 'epic', partition: 'persist:signin-epic', home: 'https://store.epicgames.com/', search: (w) => `https://store.epicgames.com/browse?q=${q(w)}&sortBy=relevancy&sortDir=DESC` },
  { id: 'gog', name: 'GOG', account: 'gog', partition: 'persist:signin-gog', home: 'https://www.gog.com/', search: (w, at) => `https://www.gog.com/${country(at, /gog\.com$/, /^\/([a-z]{2})(\/|$)/, 'en')}/games?query=${q(w)}` },
  { id: 'ea', name: 'EA', account: 'ea', partition: 'persist:signin-ea', home: 'https://www.ea.com/games/library/pc-download' },
  { id: 'ubisoft', name: 'Ubisoft', account: 'ubisoft', partition: 'persist:shop-ubisoft', home: 'https://store.ubisoft.com/', search: (w, at) => `https://store.ubisoft.com/${country(at, /^store\.ubisoft\.com$/, /^\/([a-z]{2}(?:-[a-z]{2})?)(\/|$)/, 'us')}/search?q=${q(w)}` },
  { id: 'battlenet', name: 'Battle.net', account: 'battlenet', partition: 'persist:signin-battlenet', home: 'https://shop.battle.net/' },
  { id: 'xbox', name: 'Xbox', account: 'xbox', partition: 'persist:shop-xbox', home: 'https://www.xbox.com/games/all-games/pc', search: (w, at) => `https://www.xbox.com/${country(at, /^www\.xbox\.com$/, /^\/([a-z]{2}-[a-z]{2})(\/|$)/i, 'en-US')}/search/results/games?q=${q(w)}` },
  { id: 'amazon', name: 'Amazon Luna', account: 'amazon', partition: 'persist:signin-amazon', home: 'https://luna.amazon.com/claims/home' },
  { id: 'zoom', name: 'ZOOM Platform', account: 'zoom', partition: 'persist:signin-zoom', home: 'https://www.zoom-platform.com/', search: (w) => `https://www.zoom-platform.com/search/${'any/'.repeat(8)}${q(w)}` },
  { id: 'gamejolt', name: 'Game Jolt', account: 'gamejolt', partition: 'persist:signin-gamejolt', home: 'https://gamejolt.com/games', search: (w) => `https://gamejolt.com/search/games?q=${q(w)}` },
  { id: 'itch', name: 'itch.io', account: 'itch', partition: 'persist:signin-itch', home: 'https://itch.io/games', search: (w) => `https://itch.io/search?q=${q(w)}` },
  { id: 'humble', name: 'Humble', partition: 'persist:shop-humble', home: 'https://www.humblebundle.com/store', search: (w) => `https://www.humblebundle.com/store/search?search=${q(w)}` },
  { id: 'rockstar', name: 'Rockstar Games', account: 'rockstar', partition: 'persist:shop-rockstar', home: 'https://store.rockstargames.com/' },
  { id: 'riot', name: 'Riot Games', account: 'riot', partition: 'persist:shop-riot', home: 'https://www.riotgames.com/' },
]
export const shopById = (id: string) => SHOPS.find((s) => s.id === id)

/** What a shop's page is about: the game's number there, and the name in its address. */
export function pageGame(shop: StoreId, url: string): { ref?: string; slug?: string } | null {
  let u: URL
  try { u = new URL(url) } catch { return null }
  const p = u.pathname, words = (s?: string) => { try { return s && decodeURIComponent(s) } catch { return s } }
  const m = (re: RegExp) => re.exec(p)
  if (shop === 'steam') { const x = /(^|\.)steampowered\.com$/.test(u.host) ? m(/^\/(?:agecheck\/)?app\/(\d+)(?:\/([^/]+))?/) : null; return x && { ref: x[1], slug: words(x[2]) } }
  if (shop === 'gamejolt') { const x = m(/^\/games\/([^/]+)\/(\d+)(\/|$)/); return x && { ref: x[2], slug: words(x[1]) } }
  const slug = shop === 'epic' ? m(/^\/(?:[a-z]{2}(?:-[A-Z]{2})?\/)?p\/([^/]+)/)?.[1]?.replace(/-[0-9a-f]{6}$/, '')
    : shop === 'gog' ? m(/^\/(?:[a-z]{2}\/)?game\/([^/]+)/)?.[1]
    : shop === 'zoom' ? m(/^\/product\/([^/]+)/)?.[1]
    : shop === 'xbox' ? m(/^\/(?:[a-z]{2}-[a-z]{2}\/)?games\/store\/([^/]+)\/\w+/i)?.[1]
    : shop === 'ubisoft' ? m(/^\/[a-z-]{2,5}\/([^/]+)\/[^/]+\.html$/)?.[1]
    : shop === 'humble' ? m(/^\/store\/(?!search|promo)([^/]+)/)?.[1]
    : shop === 'ea' ? m(/^\/(?:[a-z]{2}-[a-z]{2}\/)?games\/(?!library)(?:[^/]+\/)?([^/]+)/)?.[1]
    : shop === 'battlenet' ? m(/\/(?:product|family)\/([^/]+)/)?.[1]
    : shop === 'itch' ? (/^[\w-]+\.itch\.io$/.test(u.host) ? m(/^\/([^/]+)\/?$/)?.[1] : undefined)
    : undefined
  return slug ? { slug: words(slug) } : null
}
