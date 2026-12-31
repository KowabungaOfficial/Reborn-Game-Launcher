import { describe, expect, it } from 'vitest'
import { award } from '../src/shared/points'
import { cardBounds, together } from '../src/main/cards'

const sum = (r: Record<string, number>) => Object.values(r).reduce((n, x) => n + x, 0)
const list = (n: number, f: (i: number) => object = () => ({})) => Array.from({ length: n }, (_, i) => ({ id: `a${i}`, ...f(i) }))

describe('Achievement Points', () => {
  it('are 1,000 for a whole game, in steps of five', () => {
    for (const n of [1, 3, 7, 12, 50, 77, 100]) { const r = award(list(n, (i) => ({ rarity: 100 / (i + 1) }))); expect(sum(r)).toBe(1000); expect(Object.values(r).every((x) => x >= 5 && x % 5 === 0)).toBe(true) }
    for (const n of [101, 640, 1000]) { const r = award(list(n)); expect(sum(r)).toBe(1000); expect(Math.min(...Object.values(r))).toBeGreaterThanOrEqual(1) }
    expect(sum(award(list(4000)))).toBe(4000)
    expect(award([])).toEqual({})
  })
  it('are more for what few players have', () => {
    const r = award([{ id: 'start', rarity: 96 }, { id: 'half', rarity: 40 }, { id: 'hard', rarity: 4 }, { id: 'all', rarity: 0.3 }])
    expect(r.start!).toBeLessThan(r.half!); expect(r.half!).toBeLessThan(r.hard!); expect(r.hard!).toBeLessThan(r.all!)
  })
  it('stay what they are on Xbox and at Epic', () => {
    expect(award([{ id: 'a', points: 15 }, { id: 'b', points: 0 }, { id: 'c', points: 85 }], true)).toEqual({ a: 15, b: 0, c: 85 })
    // Elsewhere they only say which one is worth more.
    expect(award([{ id: 'a', points: 15 }, { id: 'b', points: 85 }])).toEqual({ a: 155, b: 845 })
    // Something that hands out points without end is measured like all others.
    expect(sum(award(list(20, () => ({ points: 5000 })), true))).toBe(1000)
  })
  it('never change afterwards, and add-ons come on top', () => {
    const old = award(list(10, (i) => ({ rarity: 5 + i }))), now = award(list(10, (i) => ({ rarity: 60 - i * 5 })), false, old)
    expect(now).toEqual(old)
    const more = award(list(12, (i) => ({ rarity: 5 + i })), false, old)
    expect(Object.fromEntries(Object.entries(more).slice(0, 10))).toEqual(old); expect(sum(more)).toBeGreaterThan(1000); expect(more.a11! % 5).toBe(0)
  })
})

describe('the pop-up', () => {
  it('stands where the person wants it, larger on large screens', () => {
    const hd = { x: 0, y: 0, width: 1920, height: 1080 }, uhd = { x: 1920, y: 0, width: 3840, height: 2160 }
    const b = cardBounds(hd, 'bottom')
    expect([b.zoom, b.x + b.width / 2]).toEqual([1, 960]); expect(b.y + b.height).toBeLessThan(1080)
    const t = cardBounds(uhd, 'top-right')
    expect(t.zoom).toBe(2); expect(t.x + t.width).toBeLessThanOrEqual(1920 + 3840); expect(t.x).toBeGreaterThan(1920 + 1920); expect(t.y).toBeLessThan(100)
  })
})
it('several at once come as one', () => {
  expect(together([{ name: 'A', game: 'Sky', points: 10, sound: true }, { name: 'B', game: 'Sky', points: 25, sound: true }])).toEqual({ name: 'Sky', game: 'Sky', count: 2, points: 35, sound: true })
  expect(together([{ name: 'A', game: 'Sky', points: 10, sound: false }, { name: 'B', game: 'Sea', sound: false }, { name: 'C', game: 'Sea', count: 4, sound: false }])).toMatchObject({ name: 'In several games', count: 6, points: 10 })
})
