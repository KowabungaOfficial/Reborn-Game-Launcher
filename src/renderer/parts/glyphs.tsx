import type { ReactNode } from 'react'
import type { Face, PadInfo, PadKind } from '../../shared/pad'
import { eastFor, faceFor, useUsing, type Press } from '../gamepad'
import { useUi } from '../lib'

/** What can be drawn: every button that the launcher uses, and both sticks. */
export type What = Press | 'l3' | 'ls' | 'rs' | 'dpad' | 'guide'
export interface Buttons { kind: PadKind; face: [Face, Face, Face, Face]; /** The right button says yes. */ east: boolean }

/** The buttons of whatever is in use. Nothing for keyboard and mouse. */
export function useButtons(): Buttons | null {
  const using = useUsing(), { s } = useUi(), look = s.settings.padLook ?? 'auto'
  if (using.by !== 'pad' || look === 'keys') return null
  return buttonsOf(using.pad, look)
}
export function buttonsOf(pad: PadInfo, look: string = 'auto'): Buttons {
  const kind = look === 'auto' ? pad.kind : (look as PadKind)
  return { kind, face: look === 'auto' ? pad.face : faceFor(kind), east: eastFor(pad) }
}

const OLD = ['LB', 'RB', 'LT', 'RT'], SONY = ['L1', 'R1', 'L2', 'R2']
const SHOULDERS: Record<PadKind, string[]> = { xbox360: OLD, xbox: OLD, steam: OLD, luna: OLD, ps3: SONY, ps4: SONY, ps5: SONY, deck: SONY, stadia: SONY, other: SONY, switch: ['L', 'R', 'ZL', 'ZR'], joycon: ['SL', 'SR', 'L', 'ZL'], gamecube: ['ZL', 'Z', 'L', 'R'], n64: ['L', 'R', 'Z', 'ZR'] }
/** The two small buttons: a sign, or a word where that is printed. */
const SMALL: Record<PadKind, [back: string, start: string]> = {
  xbox360: ['<', '>'], steam: ['<', '>'], xbox: ['view', 'menu'], deck: ['view', 'menu'], ps3: ['Select', 'Start'], ps4: ['Share', 'Options'], ps5: ['Create', 'Options'], switch: ['minus', 'plus'], joycon: ['minus', 'plus'],
  gamecube: ['Home', 'Start'], n64: ['Home', 'Start'], stadia: ['dots', 'menu'], luna: ['Back', 'menu'], other: ['Select', 'Start'],
}
const WORDS: Record<string, string> = { '<': 'Back', '>': 'Start', view: 'View', menu: 'Menu', minus: 'Minus', plus: 'Plus', dots: 'Options', cross: 'Cross', circle: 'Circle', square: 'Square', triangle: 'Triangle' }
const SIDES = ['the lower button', 'the right button', 'the left button', 'the upper button']

const Sign = ({ children, fill }: { children: ReactNode; fill?: boolean }) => <svg viewBox="0 0 16 16" aria-hidden="true" fill={fill ? 'currentColor' : 'none'} stroke={fill ? 'none' : 'currentColor'} strokeWidth="1.900" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
const SIGNS: Record<string, ReactNode> = {
  cross: <Sign><path d="M4.200 4.200l7.600 7.600M11.800 4.200l-7.600 7.600" /></Sign>, circle: <Sign><circle cx="8" cy="8" r="4.400" /></Sign>, square: <Sign><rect x="3.900" y="3.900" width="8.200" height="8.200" rx=".6" /></Sign>, triangle: <Sign><path d="M8 3.200 13 11.900H3z" /></Sign>,
  menu: <Sign><path d="M3.500 4.500h9M3.500 8h9M3.500 11.500h9" /></Sign>, view: <Sign><path d="M10.200 5.800V3.300H3.300v6.900h2.500" /><rect x="5.900" y="5.900" width="6.900" height="6.900" rx=".6" /></Sign>,
  '<': <Sign fill><path d="M11.200 3.300v9.400L3.800 8z" /></Sign>, '>': <Sign fill><path d="M4.800 3.300v9.400L12.200 8z" /></Sign>, plus: <Sign><path d="M8 3.300v9.400M3.300 8h9.400" /></Sign>, minus: <Sign><path d="M3.300 8h9.400" /></Sign>, dots: <Sign fill><circle cx="3.500" cy="8" r="1.500" /><circle cx="8" cy="8" r="1.500" /><circle cx="12.500" cy="8" r="1.500" /></Sign>,
  up: <Sign><path d="M8 13V3.500M4 7.200l4-4 4 4" /></Sign>, down: <Sign><path d="M8 3v9.500M4 8.800l4 4 4-4" /></Sign>, left: <Sign><path d="M13 8H3.500M7.200 4l-4 4 4 4" /></Sign>, right: <Sign><path d="M3 8h9.500M8.800 4l4 4-4 4" /></Sign>,
  dpad: <Sign fill><path d="M6 2h4v4h4v4h-4v4H6v-4H2V6h4z" /></Sign>,
}
/** Four dots in the place of four buttons, for a controller whose letters nobody knows. */
const Dots = ({ on }: { on: number }) => <Sign fill>{[[8, 12.600], [12.600, 8], [3.400, 8], [8, 3.400]].map(([x, y], i) => <circle key={i} cx={x} cy={y} r={i === on ? 2.900 : 1.500} opacity={i === on ? 1 : .5} />)}</Sign>

/** The name of a button, for sentences and for people who can't see the sign. */
export function buttonName(b: Buttons, p: What): string {
  const i = p === 'a' ? (b.east ? 1 : 0) : p === 'b' ? (b.east ? 0 : 1) : p === 'x' ? 2 : p === 'y' ? 3 : -1
  if (i >= 0) return WORDS[(b.face as Face[])[i]!] ?? ((b.face as Face[])[i] || SIDES[i]!)
  const at = ['lb', 'rb', 'lt', 'rt'].indexOf(p)
  if (at >= 0) return SHOULDERS[b.kind][at]!
  if (p === 'back' || p === 'start') { const v = SMALL[b.kind][p === 'back' ? 0 : 1]; return WORDS[v] ?? v }
  if (p === 'guide') return SHOULDERS[b.kind] === SONY && /^ps/.test(b.kind) ? 'the PS button' : { switch: 'the Home button', joycon: 'the Home button', deck: 'the Steam button', steam: 'the Steam button', xbox: 'the Xbox button', xbox360: 'the Guide button' }[b.kind as 'xbox'] ?? 'the button in the middle'
  return { l3: 'the left stick, pressed', r3: 'the right stick, pressed', ls: 'the left stick', rs: 'the right stick', dpad: 'the direction buttons', up: 'Up', down: 'Down', left: 'Left', right: 'Right' }[p as 'l3'] ?? ''
}
/** A button as it is printed on the controller. */
export function PadGlyph({ b, p }: { b: Buttons; p: What }) {
  const name = buttonName(b, p), i = p === 'a' ? (b.east ? 1 : 0) : p === 'b' ? (b.east ? 0 : 1) : p === 'x' ? 2 : p === 'y' ? 3 : -1
  if (i >= 0) { const f = (b.face as Face[])[i]!; return <kbd className="pad face" aria-label={name}>{SIGNS[f] ?? (f || <Dots on={i} />)}</kbd> }
  if (p === 'lb' || p === 'rb') return <kbd className={`pad shoulder ${p}`} aria-label={name}>{name}</kbd>
  if (p === 'lt' || p === 'rt') return <kbd className={`pad trigger ${p}`} aria-label={name}>{name}</kbd>
  if (p === 'back' || p === 'start') { const v = SMALL[b.kind][p === 'back' ? 0 : 1]; return <kbd className={SIGNS[v] ? 'pad small' : 'pad small word'} aria-label={name}>{SIGNS[v] ?? v}</kbd> }
  if (p === 'l3' || p === 'r3') return <kbd className="pad stick" aria-label={name}>{(p === 'l3' ? 'L' : 'R') + (SHOULDERS[b.kind] === SONY ? '3' : '')}</kbd>
  if (p === 'ls' || p === 'rs') return <kbd className="pad stick move" aria-label={name}>{p === 'ls' ? 'L' : 'R'}</kbd>
  if (p === 'guide') return <kbd className="pad face guide" aria-label={name}><Sign><path d="M3.200 8 8 3.600 12.800 8M4.900 7v5.400h6.200V7" /></Sign></kbd>
  return <kbd className="pad plain" aria-label={name}>{SIGNS[p]}</kbd>
}

/** What the keyboard has for the same thing in the library. Pages and menus say which key they mean. */
const KEYS: Partial<Record<What, string>> = { a: 'I', b: 'Esc', x: 'Enter', y: 'S', lb: 'Q', rb: 'E', start: 'O', r3: 'F', up: 'up', down: 'down', left: 'left', right: 'right' }
export const Key = ({ k }: { k: string }) => <kbd aria-label={k}>{SIGNS[k] ?? k}</kbd>
/** The button or key to press, on whatever is in use right now. */
export function Glyph({ p, k }: { p: What; k?: string }) {
  const b = useButtons()
  return b ? <PadGlyph b={b} p={p} /> : <Key k={k ?? KEYS[p] ?? ''} />
}

/** At the bottom of a question. With the mouse, everything in it explains itself. */
export function DialogHints({ close }: { close: boolean }) {
  const pad = useButtons(), using = useUsing()
  if (!pad && using.by !== 'keys') return null
  return <p className="hints-line">{pad ? <><span className="hint"><Glyph p="dpad" />Move</span><span className="hint"><Glyph p="a" />Select</span></> : <><span className="hint"><Glyph p="a" k="Tab" />Move</span><span className="hint"><Glyph p="a" k="Enter" />Select</span></>}{close && <span className="hint"><Glyph p="b" />Close</span>}</p>
}
