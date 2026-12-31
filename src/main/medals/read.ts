import type { Trophy } from '../online/types'

/** One entry of a list. What was unlocked is kept apart from it. */
export interface Medal { id: string; name: string; about?: string; icon?: string; gray?: string; hidden?: boolean; rarity?: number; points?: number; /** What a recompiled game calls it. */ event?: string; native?: string; /** A rule on the console's memory, which the game itself checks. */ trigger?: string }
export type Unlocks = Map<string, number | undefined>

/** Windows counts in steps of 100 ns since 1601. */
export const fromFiletime = (n: bigint | number): number | undefined => { const ms = Number(BigInt(n) / 10_000n) - 11_644_473_600_000; return ms > 946_684_800_000 && ms < Date.now() + 86_400_000 ? ms : undefined }
/** The PlayStation counts microseconds since the year 1. */
const fromPlayStation = (n: bigint): number | undefined => { const ms = Number(n / 1000n) - 62_135_596_800_000; return ms > 946_684_800_000 && ms < Date.now() + 86_400_000 ? ms : undefined }
const plain = (s: string) => s.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e.toLowerCase()] ?? String.fromCodePoint(parseInt(e.replace(/^#x?/i, ''), /^#x/i.test(e) ? 16 : 10) || 63)).trim()

/** achievements.json of Goldberg's open-source stand-in for Steam's library, which some games without a store come with. */
export function readStandIn(j: unknown): Unlocks {
  const out: Unlocks = new Map()
  if (j && typeof j === 'object' && !Array.isArray(j)) for (const [id, v] of Object.entries(j as Record<string, any>)) if (v && typeof v === 'object' && v.earned) out.set(id, Number(v.earned_time) > 1 ? Number(v.earned_time) * 1000 : undefined)
  return out
}

/** achievements/<number>.toml of ReXGlue, which recompiled Xbox 360 games run on. */
export function readRex(toml: string): Unlocks {
  const out: Unlocks = new Map()
  for (const m of toml.matchAll(/^\[unlocked\."?(\d+)"?\][ \t]*(?:\r?\n\s*filetime\s*=\s*(\d+))?/gm)) out.set(m[1]!, m[2] ? fromFiletime(BigInt(m[2])) : undefined)
  for (const id of /^unlocked\s*=\s*\[([\d,\s]*)\]/m.exec(toml)?.[1]?.match(/\d+/g) ?? []) out.set(id, undefined)
  return out
}
/** Its achievements.toml with the names. */
export function readRexNames(toml: string): Medal[] {
  return toml.split(/^\[\[achievements\]\]\s*$/m).slice(1).flatMap((part): Medal[] => {
    const text = (k: string) => { const m = new RegExp(`^${k}\\s*=\\s*("(?:[^"\\\\]|\\\\.)*"|'[^']*'|\\d+)`, 'm').exec(part)?.[1]; if (!m) return undefined; try { return m[0] === '"' ? String(JSON.parse(m)) : m.replace(/^'|'$/g, '') } catch { return m.slice(1, -1) } }
    const id = text('id'), name = text('label')
    return id && name ? [{ id, name, about: text('unachieved_description') || text('description') || undefined, points: Number(text('gamerscore')) || undefined }] : []
  })
}

/** An Xbox 360 profile's file about one game, as Xenia keeps it. */
export function readGpd(b: Buffer): { title?: string; items: Trophy[] } | null {
  if (b.length < 24 || b.toString('latin1', 0, 4) !== 'XDBF') return null
  const slots = b.readUInt32BE(8), used = b.readUInt32BE(12), free = b.readUInt32BE(16), start = 24 + slots * 18 + free * 8
  if (used > slots || start > b.length) return null
  const parts = Array.from({ length: used }, (_, i) => { const at = 24 + i * 18; return { kind: b.readUInt16BE(at), id: b.readBigUInt64BE(at + 2), from: start + b.readUInt32BE(at + 10), size: b.readUInt32BE(at + 14) } }).filter((p) => p.from + p.size <= b.length)
  const words = (from: number, end: number, n: number) => { const out: string[] = []; let s = ''; for (let i = from; i + 1 < end && out.length < n; i += 2) { const c = b.readUInt16BE(i); if (c) s += String.fromCharCode(c); else { out.push(s); s = '' } } return out }
  const picture = (id: number) => { const p = parts.find((x) => x.kind === 2 && x.id === BigInt(id)); return p && p.size < 200_000 && b.toString('latin1', p.from + 1, p.from + 4) === 'PNG' ? `data:image/png;base64,${b.toString('base64', p.from, p.from + p.size)}` : undefined }
  const title = parts.find((p) => p.kind === 5 && p.id === 0x8000n)
  const items = parts.filter((p) => p.kind === 1 && p.size >= 28 && p.id < 0x1_0000_0000n && b.readUInt32BE(p.from) === 0x1c).map((p): Trophy => {
    const flags = b.readUInt32BE(p.from + 16), done = !!(flags & 0x20000), [name, got, how] = words(p.from + 28, p.from + p.size, 3)
    return { id: String(b.readUInt32BE(p.from + 4)), name: name || 'Achievement', about: (done ? got : how || got) || undefined, icon: picture(b.readUInt32BE(p.from + 8)), points: b.readUInt32BE(p.from + 12), done, at: done ? fromFiletime(b.readBigUInt64BE(p.from + 20)) : undefined, hidden: !done && !(flags & 8) }
  })
  return { title: title && words(title.from, title.from + title.size + 2, 1)[0], items }
}

/** The list of a PlayStation game: TROPCONF.SFM of RPCS3 and the XML files of shadPS4. */
export function readPlayStation(xml: string): { title?: string; set?: string; items: (Medal & { done: boolean; at?: number; grade: string })[] } {
  const items = [...xml.matchAll(/<trophy\s([^>]*)>([\s\S]*?)<\/trophy>/g)].map((m) => {
    const at = (k: string) => new RegExp(`\\b${k}="([^"]*)"`).exec(m[1]!)?.[1], word = (k: string) => { const x = new RegExp(`<${k}[^>]*>([\\s\\S]*?)</${k}>`).exec(m[2]!)?.[1]; return x && plain(x) }
    const t = Number(at('timestamp') ?? 0)
    return { id: String(Number(at('id') ?? 0)), name: word('name') || 'Trophy', about: word('detail') || undefined, hidden: at('hidden') === 'yes', grade: at('ttype') ?? 'B', points: { P: 300, G: 90, S: 30, B: 15 }[at('ttype') ?? 'B'], done: /^(true|1)$/.test(at('unlockstate') ?? ''), at: t > 1e9 ? (t > 1e12 ? t : t * 1000) : undefined }
  })
  return { title: plain(/<title-name>([\s\S]*?)<\/title-name>/.exec(xml)?.[1] ?? '') || undefined, set: /<npcommid>\s*([A-Z0-9_]+)\s*</.exec(xml)?.[1], items }
}
/** TROPUSR.DAT of RPCS3: which of them the player has. */
export function readPs3Unlocks(b: Buffer): Unlocks {
  const out: Unlocks = new Map()
  if (b.length < 48 || b.readUInt32BE(0) !== 0x818f54ad) return out
  for (let i = 0, at = 48; i < b.readUInt32BE(8) && at + 32 <= b.length; i++, at += 32) {
    if (b.readUInt32BE(at) !== 6) continue
    const count = b.readUInt32BE(at + 12), from = Number(b.readBigUInt64BE(at + 16)), size = b.readUInt32BE(at + 4) + 16
    for (let n = 0; n < count && from + (n + 1) * size <= b.length; n++) { const e = from + n * size; if (b.readUInt32BE(e + 20) === 1) out.set(String(b.readUInt32BE(e + 16)), fromPlayStation(b.readBigUInt64BE(e + 40))) }
  }
  return out
}

/** A list from a file: the format of Recomp Achievements, or a plain array with names. */
export function readList(j: any): Medal[] {
  const rows: any[] = Array.isArray(j) ? j : Array.isArray(j?.achievements) ? j.achievements : []
  const word = (v: any) => (typeof v === 'string' ? v : typeof v?.english === 'string' ? v.english : undefined)?.trim().slice(0, 400) || undefined
  const seen = new Set<string>()
  return rows.slice(0, 2000).flatMap((a, i): Medal[] => {
    const name = word(a?.title) ?? word(a?.displayName) ?? word(a?.name), id = String(a?.id ?? (typeof a?.name === 'string' ? a.name : i + 1)).slice(0, 200)
    if (!name || seen.has(id)) return []
    seen.add(id)
    return [{ id, name, about: word(a.description), hidden: a.hidden === true || a.hidden === 1 || a.hidden === '1' || undefined, points: Number(a.points ?? a.gamerscore) || undefined, event: word(a.event), native: a.native === undefined ? undefined : String(a.native), trigger: typeof a.trigger === 'string' ? a.trigger : undefined }]
  })
}
