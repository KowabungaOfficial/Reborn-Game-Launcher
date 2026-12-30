import type { Fetch } from '../saves/manifest'
import type { Trophy } from './types'
import { each, HttpError, Web } from './web'

export interface Character { region: string; realm: string; name: string }
const PARTS = ['characters', 'player-vs-player', 'quests', 'exploration', 'world-events', 'dungeons-raids', 'professions', 'reputation', 'pet-battles', 'collections', 'expansion-features', 'delves', 'housing', 'feats-of-strength', 'legacy']

/** "Area 52" is area-52 in the site's addresses, "Kel'Thuzad" is kelthuzad. */
export const realmSlug = (t: string) => t.trim().toLowerCase().replace(/['’`]/g, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')
const home = (c: Character) => `https://worldofwarcraft.blizzard.com/en-us/character/${encodeURIComponent(c.region)}/${encodeURIComponent(realmSlug(c.realm))}/${encodeURIComponent(c.name.trim().toLowerCase())}`

/** World of Warcraft's achievements belong to a character. Blizzard shows every character's list on its site. */
export async function wowTrophies(fetch: Fetch, c: Character): Promise<Trophy[]> {
  const web = new Web(fetch, 'World of Warcraft’s site'), out = new Map<string, Trophy>()
  let missing = 0
  await each(PARTS, 3, async (part) => {
    const r = await web.json<any>(`${home(c)}/achievements/${part}/model.json`, { headers: { Accept: 'application/json' } }).catch((e) => { if (e instanceof HttpError && e.status === 404) { missing++; return null } throw e })
    for (const s of Object.values<any>(r?.subcategories ?? {})) for (const a of s?.achievements ?? []) {
      if (!a?.id || !a.name) continue
      const at = a.time ? Date.parse(a.time) || undefined : undefined
      out.set(String(a.id), { id: String(a.id), name: String(a.name), about: a.description || undefined, icon: a.icon?.url || undefined, done: !!a.time, at, points: Number(a.point) || undefined })
    }
  })
  if (missing === PARTS.length) throw new Error(`Blizzard’s site doesn’t show ${c.name} on ${c.realm}. Check the name, or play the character once.`)
  return [...out.values()]
}
