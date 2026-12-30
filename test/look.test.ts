import { describe, expect, it } from 'vitest'
import { cleanColors, contrast, fromLch, lchOf, palette, SETS, setOf, USUAL, type Colors, type Look } from '../src/shared/colors'
import { BTN, eastConfirms, faceOf, kindOf, mapLine, pressedPart, type RawState } from '../src/shared/pad'

describe('colors', () => {
  const check = (look: Look, c: Colors) => {
    const p = palette(look, c)
    if (!p) return
    const bg = p['--bg']!, pop = p['--pop']!, what = `${look} ${JSON.stringify(c)}`
    for (const g of [bg, pop]) {
      expect(contrast(p['--text']!, g), `text ${what}`).toBeGreaterThan(8); expect(contrast(p['--soft']!, g), `soft ${what}`).toBeGreaterThan(5); expect(contrast(p['--faint']!, g), `faint ${what}`).toBeGreaterThan(4.4)
      expect(contrast(p['--blue-text']!, g), `links ${what}`).toBeGreaterThan(4.4); expect(contrast(p['--bad']!, g), `bad ${what}`).toBeGreaterThan(4.4); expect(contrast(p['--warn']!, g), `warn ${what}`).toBeGreaterThan(4.4)
    }
    expect(contrast(p['--on-blue']!, p['--blue']!), `on buttons ${what}`).toBeGreaterThan(4.4)
    if (look === 'dark') expect(contrast(p['--blue']!, bg), `buttons ${what}`).toBeGreaterThan(2.9)
  }
  it('come back from the other way of counting', () => { for (const c of ['#8fd2ff', '#000000', '#ffffff', '#ff7b84', '#123456']) expect(fromLch(lchOf(c))).toBe(c) })
  it('can be read in every ready-made set', () => { for (const s of SETS) { check('dark', s.dark); check('light', s.light) } })
  it('can be read whatever someone picks', () => {
    const some = ['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#808080', '#3a1052', '#fdf0c2']
    for (const main of some) for (const back of some) for (const more of [{}, { glow: '#ff00ff' }, { text: back }, { glow: main, text: main }]) for (const look of ['dark', 'light'] as const) check(look, { main, back, ...more })
  })
  it('stay as they are without a pick', () => {
    expect(palette('dark', undefined)).toBeNull(); expect(palette('light', { main: USUAL.light.main })).toBeNull()
    expect(cleanColors({ dark: { main: '#8FD2FF', back: 'red; }' }, light: { text: '#123' } })).toBeUndefined()
    expect(cleanColors({ dark: { main: '#FF0000' }, other: 1 })).toEqual({ dark: { main: '#ff0000' } })
  })
  it('know which set is on', () => { expect(setOf(undefined)?.id).toBe('blue'); for (const s of SETS) expect(setOf(cleanColors(s))?.id).toBe(s.id); expect(setOf({ dark: { main: '#010203' } })).toBeUndefined() })
})

describe('controllers', () => {
  it('are told apart', () => {
    expect([[3, 0x045e, 0x0b12], [6, 0x054c, 0x0ce6], [5, 0x054c, 0x09cc], [7, 0x057e, 0x2009], [11, 0x057e, 0x0337], [12, 0x28de, 0x1102], [12, 0x28de, 0x1302], [1, 0x28de, 0x1205], [1, 0x18d1, 0x9400], [1, 0x0079, 0x0006]].map(([t, v, p]) => kindOf(t!, v!, p!))).toEqual(['xbox', 'ps5', 'ps4', 'switch', 'gamecube', 'steam', 'deck', 'deck', 'stadia', 'other'])
    // Steam's stand-in: SDL knows what it is, or it is the Steam Deck itself.
    expect([kindOf(6, 0x28de, 0x11ff, 'DualSense', 'deck'), kindOf(2, 0x28de, 0x11ff, 'Steam Virtual Gamepad', 'deck'), kindOf(2, 0x28de, 0x11ff, ''), kindOf(2, 0x28de, 0x11ff, 'Xbox Wireless Controller', 'deck'), kindOf(2, 0x045e, 0x028e, '', 'handheld'), kindOf(2, 0x045e, 0x028e)]).toEqual(['ps5', 'deck', 'xbox', 'xbox', 'xbox', 'xbox360'])
    expect([5, 6, 7, 8, 1, 0].map(faceOf)).toEqual(['cross', 'circle', 'square', 'triangle', 'A', ''])
    expect(BTN.right).toBe(14)
  })
  it('say yes with the button that is usual for them', () => { expect([eastConfirms('switch'), eastConfirms('ps5'), eastConfirms('ps5', 'east'), eastConfirms('switch', 'south')]).toEqual([true, false, true, false]) })
  it('can be set up by hand', () => {
    const rest: RawState = { id: 1, buttons: [false, false, false], axes: [0, .1, -1], hats: [0] }, now = (x: Partial<RawState>) => ({ ...rest, ...x })
    expect(pressedPart(rest, now({ buttons: [false, true, false] }), 'a')).toBe('b1')
    expect(pressedPart(rest, now({ hats: [4] }), 'dpdown')).toBe('h0.4')
    expect(pressedPart(rest, now({ hats: [6] }), 'dpdown')).toBeUndefined() // two directions at once
    expect(pressedPart(rest, now({ axes: [0, .1, 1] }), 'lefttrigger')).toBe('a2') // rests at one end: the whole way
    expect(pressedPart(rest, now({ axes: [-1, .1, -1] }), 'dpleft')).toBe('-a0')
    expect(pressedPart(rest, now({ axes: [.3, 1, -1] }), 'lefty')).toBe('a1'); expect(pressedPart(rest, now({ axes: [.3, -1, -1] }), 'lefty')).toBe('a1~')
    expect(pressedPart(rest, now({ buttons: [true, false, false] }), 'leftx')).toBeUndefined()
    expect(pressedPart(rest, now({ axes: [.4, .1, -1] }), 'leftx')).toBeUndefined()
    expect(mapLine('00ff', 'My, pad\n', { a: 'b0', leftx: 'a0' }, true)).toBe('00ff,My  pad,a:b0,leftx:a0,platform:Windows,')
  })
})
