/** What every game is worth in total, unless its store has points of its own. */
export const FULL = 1000

interface Item { id: string; rarity?: number; points?: number }

/** 1 for what everybody has, 10 for what one in a hundred has. */
const byRarity = (r: number) => 1 + 4.5 * (2 - Math.log10(Math.min(100, Math.max(1, r))))

/**
 * How many Achievement Points each achievement of a game is worth.
 *
 * `real`: the store gives points itself, and they count as they are. All others share 1,000 points per game: by the
 * points they have elsewhere, or by how few players have them. `old`: what was given out before. It never changes,
 * so nobody loses points when more players catch up; only achievements that came in later are added on top.
 */
export function award(items: Item[], real = false, old: Record<string, number> = {}): Record<string, number> {
  const out: Record<string, number> = {}, own = items.reduce((n, t) => n + (t.points ?? 0), 0)
  if (real && own > 0 && own <= FULL * 5) { for (const t of items) out[t.id] = t.points ?? 0; return out }
  const known = items.length > 0 && items.every((t) => old[t.id] !== undefined)
  if (!known) {
    const weight = items.map((t) => (own > 0 ? Math.max(t.points ?? 0, 0.1) : t.rarity !== undefined ? byRarity(t.rarity) : 5)), all = weight.reduce((n, w) => n + w, 0)
    // Steps of five, like it was on consoles, as long as everything gets something.
    const step = items.length <= FULL / 10 ? 5 : 1, spare = Math.max(0, FULL / step - items.length)
    const exact = weight.map((w) => (w / all) * spare), parts = exact.map(Math.floor)
    let left = spare - parts.reduce((n, p) => n + p, 0)
    for (const i of exact.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map((x) => x[1])) { if (left <= 0) break; parts[i]!++; left-- }
    items.forEach((t, i) => { out[t.id] = (1 + parts[i]!) * step })
  }
  for (const t of items) if (old[t.id] !== undefined) out[t.id] = old[t.id]!
  return out
}
