/** The launcher's colors. The usual ones are in style.css; this makes a full set out of the few that a person picks. */
export type Look = 'dark' | 'light'
/** All optional: what isn't there stays as usual. */
export interface Colors {
  /** Buttons, highlights and what is chosen. */
  main?: string
  back?: string
  /** The soft light behind everything. */
  glow?: string
  text?: string
}
export const COLOR_KEYS = ['main', 'back', 'glow', 'text'] as const
export const USUAL: Record<Look, Required<Colors>> = {
  dark: { main: '#8fd2ff', back: '#03060b', glow: '#1c68ac', text: '#f1f7fd' },
  light: { main: '#7ccaff', back: '#edf7ff', glow: '#7ecbff', text: '#0a1d2e' },
}

export interface ColorSet { id: string; name: string; dark: Colors; light: Colors }
export const SETS: ColorSet[] = [
  { id: 'blue', name: 'Light blue', dark: {}, light: {} },
  { id: 'teal', name: 'Lagoon', dark: { main: '#5fe3d0', back: '#030b0b', glow: '#0f7d78' }, light: { main: '#4fd6c4', back: '#ecfaf8', glow: '#7fe3d6' } },
  { id: 'green', name: 'Moss', dark: { main: '#a5dd7e', back: '#060b05', glow: '#3f7a2c' }, light: { main: '#9bd774', back: '#f3faee', glow: '#b5e59a' } },
  { id: 'yellow', name: 'Honey', dark: { main: '#ffd166', back: '#0c0904', glow: '#8a6212' }, light: { main: '#ffcb54', back: '#fff9ea', glow: '#ffdf94' } },
  { id: 'orange', name: 'Ember', dark: { main: '#ff9d5c', back: '#0d0704', glow: '#93400f' }, light: { main: '#ff9f61', back: '#fff4ec', glow: '#ffc39c' } },
  { id: 'red', name: 'Cherry', dark: { main: '#ff7b84', back: '#0d0506', glow: '#8f1f31' }, light: { main: '#ff8a92', back: '#fff1f1', glow: '#ffbabd' } },
  { id: 'pink', name: 'Blossom', dark: { main: '#ff9bd2', back: '#0c050a', glow: '#8c2a66' }, light: { main: '#ff9dd3', back: '#fff1f8', glow: '#ffc3e3' } },
  { id: 'violet', name: 'Violet', dark: { main: '#bda4ff', back: '#07050e', glow: '#4b2fa0' }, light: { main: '#bba3ff', back: '#f5f2ff', glow: '#d1c3ff' } },
  { id: 'gray', name: 'Silver', dark: { main: '#d9dee5', back: '#08090a', glow: '#3e444c' }, light: { main: '#b9c1cb', back: '#f5f6f7', glow: '#d5dae0' } },
  { id: 'black', name: 'Pure black', dark: { main: '#8fd2ff', back: '#000000', glow: '#000000' }, light: { back: '#ffffff', glow: '#ffffff' } },
]
export const isHex = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/.test(v)
/** Only real colors, in small letters. */
export function cleanColors(v: unknown): Partial<Record<Look, Colors>> | undefined {
  const out: Partial<Record<Look, Colors>> = {}
  for (const look of ['dark', 'light'] as const) {
    const c: Colors = {}
    for (const k of COLOR_KEYS) { const x = String((v as Record<string, Record<string, unknown>> | null)?.[look]?.[k] ?? '').toLowerCase(); if (isHex(x) && x !== USUAL[look][k]) c[k] = x }
    if (Object.keys(c).length) out[look] = c
  }
  return Object.keys(out).length ? out : undefined
}
export const setOf = (c: Partial<Record<Look, Colors>> | undefined): ColorSet | undefined => { const now = JSON.stringify(cleanColors(c) ?? {}); return SETS.find((s) => JSON.stringify(cleanColors(s) ?? {}) === now) }

// ------------------------------------------------------------ counting with colors

type Rgb = [number, number, number]
/** Lightness from 0 to 1, strength, and the angle on the color wheel: OKLCH, in which equal steps also look equal. */
export type Lch = [number, number, number]
export const rgbOf = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb
export const hexOf = (c: Rgb) => `#${c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`
const line = (v: number) => (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4), bend = (v: number) => (v <= .0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - .055)
export function lchOf(hex: string): Lch {
  const [r, g, b] = rgbOf(hex).map((v) => line(v / 255)) as Rgb
  const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b), m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b), s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b)
  const A = 1.9779984951 * l - 2.428592205 * m + .4505937099 * s, B = .0259040371 * l + .7827717662 * m - .808675766 * s
  return [.2104542553 * l + .793617785 * m - .0040720468 * s, Math.hypot(A, B), (Math.atan2(B, A) * 180) / Math.PI]
}
export function fromLch([L, C, h]: Lch): string {
  const at = (c: number): Rgb => {
    const A = c * Math.cos((h * Math.PI) / 180), B = c * Math.sin((h * Math.PI) / 180)
    const l = (L + .3963377774 * A + .2158037573 * B) ** 3, m = (L - .1055613458 * A - .0638541728 * B) ** 3, s = (L - .0894841775 * A - 1.291485548 * B) ** 3
    return [4.0767416621 * l - 3.3077115913 * m + .2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s, -.0041960863 * l - .7034186147 * m + 1.707614701 * s]
  }
  // Not every color exists at every lightness: then a paler one of the same kind.
  let lo = 0, hi = C, rgb = at(C)
  const fits = (c: Rgb) => c.every((v) => v > -.0005 && v < 1.0005)
  if (!fits(rgb)) { for (let i = 0; i < 18; i++) { const mid = (lo + hi) / 2; if (fits(at(mid))) lo = mid; else hi = mid } rgb = at(lo) }
  return hexOf(rgb.map((v) => bend(Math.max(0, v)) * 255) as Rgb)
}
const bright = (hex: string) => { const [r, g, b] = rgbOf(hex).map((v) => line(v / 255)) as Rgb; return .2126 * r + .7152 * g + .0722 * b }
/** How far apart two colors are for the eye, from 1 to 21. */
export const contrast = (a: string, b: string) => { const x = bright(a), y = bright(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05) }
/** The same color, lighter or darker until it can be read on all of these. */
export function readable(hex: string, on: string[], want: number, up: boolean): string {
  let [L, C, h] = lchOf(hex), out = hex
  for (let i = 0; i < 80 && on.some((b) => contrast(out, b) < want); i++) { L = Math.min(1, Math.max(0, L + (up ? .015 : -.015))); out = fromLch([L, C, h]) }
  return out
}
const mix = (a: string, b: string, part: number) => { const x = rgbOf(a), y = rgbOf(b); return hexOf(x.map((v, i) => v + (y[i]! - v) * part) as Rgb) }

/** Everything in style.css that depends on the few picked colors. Nothing when none was picked. */
export function palette(look: Look, picked: Colors | undefined): Record<string, string> | null {
  if (!picked || !COLOR_KEYS.some((k) => picked[k] && picked[k] !== USUAL[look][k])) return null
  const dark = look === 'dark', u = USUAL[look], main = picked.main ?? u.main, glow = picked.glow ?? (picked.main ? fromLch([dark ? .5 : .82, Math.min(.13, lchOf(main)[1]), lchOf(main)[2]]) : u.glow)
  // The dark look stays dark and the light one light, or half of the signs couldn't be seen.
  const [bl, bc, bh] = lchOf(picked.back ?? u.back), bg = fromLch(dark ? [Math.min(.32, bl), Math.min(.09, bc), bh] : [Math.max(.88, bl), Math.min(.06, bc), bh])
  const [L, C, h] = lchOf(bg), pop = dark ? fromLch([L + .06, Math.min(.05, C + .006), h]) : fromLch([Math.min(1, L + .03), C * .3, h])
  // What the glow makes of the background where it is strongest.
  const lit = mix(bg, glow, dark ? .24 : .5), grounds = [bg, pop, lit]
  const text = readable(picked.text ?? u.text, grounds, 9, dark), [ml, mc, mh] = lchOf(main)
  const blue = readable(main, [bg], dark ? 3 : 1.25, dark), [l2, c2] = lchOf(blue), ink = fromLch([.21, Math.min(.05, mc), mh])
  const onBlue = [ink, '#ffffff', '#000000'].find((c) => contrast(c, blue) >= 4.5) ?? '#ffffff', wash = fromLch(dark ? [.84, Math.min(.09, mc), mh] : [.6, Math.min(.13, mc), mh])
  const word = readable(dark ? fromLch([Math.max(.8, ml), mc, mh]) : fromLch([Math.min(.47, ml), Math.min(.14, mc + .02), mh]), grounds, 5, dark), g = lchOf(glow)
  const light = (up: number, a: number) => { const [r, gr, b] = rgbOf(glow === '#000000' || glow === '#ffffff' ? glow : fromLch([Math.min(1, Math.max(0, g[0] + up)), g[1], g[2]])); return `rgb(${r} ${gr} ${b} / ${a})` }
  return {
    '--bg': bg, '--pop': pop, '--head': dark ? fromLch([L + .035, C, h]) : fromLch([L - .035, C + .01, h]), '--deep': dark ? fromLch([L * .8, C, h]) : '#02050a',
    '--field': dark ? `rgb(from ${fromLch([L * .55, C, h])} r g b / .55)` : 'rgb(255 255 255 / .85)',
    '--wash': wash, '--wash2': dark ? wash : fromLch([.6, Math.min(.13, mc), mh]), '--rule': dark ? wash : fromLch([.48, Math.min(.12, mc), mh]),
    '--glow1': light(dark ? .19 : 0, dark ? .2 : .5), '--glow2': light(0, dark ? .23 : .42), '--glow3': light(dark ? .16 : 0, dark ? .17 : .4),
    '--text': text, '--soft': readable(mix(text, bg, .24), grounds, 5.5, dark), '--faint': readable(mix(text, bg, .4), grounds, 4.5, dark),
    '--blue': blue, '--blue-down': fromLch([Math.min(.97, Math.max(.1, l2 + (dark && l2 < .9 ? .06 : -.07))), c2, mh]), '--on-blue': onBlue, '--blue-text': word, '--good': word,
    '--frame': dark ? `rgb(from ${blue} r g b / .5)` : fromLch([l2 - .04, c2, mh]), '--flash': dark ? '#ffffff' : fromLch([.5, Math.min(.16, mc + .03), mh]),
    ...(picked.main || picked.glow ? { '--scene-tint': `rgb(from ${picked.main ? fromLch([.6, Math.min(.12, mc), mh]) : glow} r g b / .86)` } : {}),
    '--dusk': mix(bg, glow, .2), '--shift': String(Math.round(mh - lchOf(u.main)[2])), '--pale': String(Math.round(Math.min(1.4, mc / lchOf(u.main)[1]) * 100) / 100), ...(dark ? {} : { '--shadow': `0 18px 50px rgb(from ${fromLch([.4, Math.min(.1, mc), mh])} r g b / .22)` }),
    '--warn': readable(dark ? '#ffcb80' : '#874c00', grounds, 4.5, dark), '--bad': readable(dark ? '#ff9d8f' : '#ae281b', grounds, 4.5, dark),
  }
}
