import type { Fetch } from './saves/manifest'

/** What Steam's store tells everybody, without an account. */
const ASSETS = 'https://shared.steamstatic.com/store_item_assets/'

export async function searchSteam(fetch: Fetch, words: string): Promise<{ id: string; title: string }[]> {
  const r = await fetch(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(words.replace(/[™®©]/g, '').trim().slice(0, 100))}&cc=us&l=english`, { signal: AbortSignal.timeout(20_000) }).catch(() => null)
  if (!r?.ok) throw new Error('Steam can’t be reached right now.')
  return (((await r.json().catch(() => null)) as any)?.items ?? []).filter((x: any) => x?.type === 'app' && x.id && x.name).map((x: any) => ({ id: String(x.id), title: String(x.name) }))
}

export interface SteamArt { title?: string; covers: string[]; heroes: string[]; shots: { url: string; thumb: string }[] }
/** Its pictures. Newer games have them in folders with names that nobody can guess. */
export async function steamArt(fetch: Fetch, app: string): Promise<SteamArt | null> {
  const ask = { ids: [{ appid: Number(app) }], context: { language: 'english', country_code: 'US' }, data_request: { include_assets: true, include_screenshots: true } }
  const r = await fetch(`https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=${encodeURIComponent(JSON.stringify(ask))}`, { signal: AbortSignal.timeout(20_000) }).catch(() => null)
  if (!r?.ok) throw new Error('Steam can’t be reached right now.')
  const x = ((await r.json().catch(() => null)) as any)?.response?.store_items?.[0], a = x?.assets
  if (!x || x.success !== 1) return null
  const at = (f: unknown) => (typeof f === 'string' && f && typeof a?.asset_url_format === 'string' ? [ASSETS + a.asset_url_format.replace('${FILENAME}', f)] : [])
  return {
    title: x.name, covers: [...at(a?.library_capsule_2x), ...at(a?.library_capsule), ...at(a?.hero_capsule_2x)], heroes: [...at(a?.library_hero_2x), ...at(a?.library_hero), ...at(a?.raw_page_background)],
    shots: (x.screenshots?.all_ages_screenshots ?? []).slice(0, 12).flatMap((s: any) => (typeof s?.filename === 'string' ? [{ url: ASSETS + s.filename, thumb: ASSETS + s.filename.replace(/\.jpg/, '.600x338.jpg') }] : [])),
  }
}
