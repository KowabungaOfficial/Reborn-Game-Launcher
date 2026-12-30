import { load } from 'js-yaml'
import { normTitle } from '../../shared/util'

/** One place where a game keeps something. */
export interface SavePattern {
  /** Path with <placeholders>, forward slashes. */
  p: string
  /** s = save, c = settings only, u = not said */
  t: 's' | 'c' | 'u'
  /** Conditions as "os/store"; empty parts mean any. */
  w?: string[]
}

export interface ManifestGame {
  title: string
  files: SavePattern[]
  registry: SavePattern[]
  steam?: string
  /** Stores whose own cloud covers this game. */
  cloud?: string[]
}

export interface ManifestIndex {
  games: ManifestGame[]
  byTitle: Record<string, number>
  bySteam: Record<string, number>
  byGog: Record<string, number>
}

const kind = (tags: string[] | undefined): SavePattern['t'] => (!tags?.length ? 'u' : tags.includes('save') ? 's' : 'c')

function patterns(group: any): SavePattern[] {
  const out: SavePattern[] = []
  for (const [p, v] of Object.entries<any>(group ?? {})) {
    let w: string[] | undefined = v?.when?.map((c: any) => `${c.os ?? ''}/${c.store ?? ''}`)
    if (w?.length) {
      w = w.filter((x) => !/^(mac|dos)\//.test(x))
      if (!w.length) continue // other systems only
      if (w.includes('/')) w = undefined
    } else w = undefined
    out.push({ p: p.replace(/\\/g, '/'), t: kind(v?.tags), ...(w ? { w } : {}) })
  }
  return out
}

export function buildIndex(yamlText: string): ManifestIndex {
  const src = load(yamlText) as Record<string, any>
  const ix: ManifestIndex = { games: [], byTitle: {}, bySteam: {}, byGog: {} }
  const aliases: [string, string][] = []
  const at: Record<string, number> = {}
  for (const [title, g] of Object.entries(src ?? {})) {
    if (g?.alias) { aliases.push([title, g.alias]); continue }
    const files = patterns(g?.files), registry = patterns(g?.registry)
    const steam = g?.steam?.id ? String(g.steam.id) : undefined
    if (!files.length && !registry.length && !steam) continue
    const cloud = Object.entries(g?.cloud ?? {}).filter(([, v]) => v).map(([k]) => k)
    const i = ix.games.push({ title, files, registry, ...(steam ? { steam } : {}), ...(cloud.length ? { cloud } : {}) }) - 1
    at[title] = i
    const n = normTitle(title)
    const had = ix.byTitle[n]
    // Two entries can share a simplified title; keep the one that knows more.
    if (had === undefined || (ix.games[had]!.files.length === 0 && files.length)) ix.byTitle[n] = i
    for (const id of [g?.steam?.id, ...(g?.id?.steamExtra ?? [])]) if (id) ix.bySteam[String(id)] ??= i
    for (const id of [g?.gog?.id, ...(g?.id?.gogExtra ?? [])]) if (id) ix.byGog[String(id)] ??= i
  }
  for (const [name, target] of aliases) if (at[target] !== undefined) ix.byTitle[normTitle(name)] ??= at[target]!
  return ix
}

const EDITION = /[\s:\-–—(]*(game of the year|goty|definitive|complete|enhanced|deluxe|ultimate|gold|remastered|special|anniversary|standard|digital)(\s+(edition|version))?\)?\s*$/i

export function findGame(ix: ManifestIndex, g: { title: string; steamAppId?: string; gogId?: string }): ManifestGame | null {
  const pick = (i: number | undefined) => (i === undefined ? null : ix.games[i]!)
  const byId = pick(g.steamAppId ? ix.bySteam[g.steamAppId] : undefined) ?? pick(g.gogId ? ix.byGog[g.gogId] : undefined)
  if (byId?.files.length || byId?.registry.length) return byId
  const own = Object.hasOwn(ix.byTitle, normTitle(g.title)) ? ix.byTitle[normTitle(g.title)] : undefined
  const short = g.title.replace(EDITION, '')
  const alt = short !== g.title && short && Object.hasOwn(ix.byTitle, normTitle(short)) ? ix.byTitle[normTitle(short)] : undefined
  const a = pick(own)
  if (a && (a.files.length || a.registry.length)) return a
  const b = pick(alt)
  return (b?.files.length ? b : null) ?? a ?? byId
}
