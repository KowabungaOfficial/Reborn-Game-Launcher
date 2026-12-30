/** What a controller is, as far as its buttons are concerned. */
export type PadKind = 'xbox360' | 'xbox' | 'ps3' | 'ps4' | 'ps5' | 'switch' | 'joycon' | 'gamecube' | 'n64' | 'deck' | 'steam' | 'stadia' | 'luna' | 'other'
/** What is printed on a button of the four on the right. */
export type Face = 'A' | 'B' | 'X' | 'Y' | 'cross' | 'circle' | 'square' | 'triangle' | ''
export interface PadInfo {
  id: number
  name: string
  kind: PadKind
  /** The lower, right, left and upper button. */
  face: [Face, Face, Face, Face]
  guid: string
  vendor: number
  product: number
  /** False: nobody knows its buttons yet, and it has to be set up. */
  known: boolean
  /** It was set up by the person. */
  own?: boolean
  battery?: { percent: number; charging: boolean }
  wireless?: boolean
}
/** One controller right now: buttons in SDL's order as bits, then both sticks and both triggers from -1 or 0 to 1. */
export type PadState = [id: number, buttons: number, lx: number, ly: number, rx: number, ry: number, lt: number, rt: number]
/** A controller without SDL's order, for setting it up. */
export interface RawState { id: number; buttons: boolean[]; axes: number[]; hats: number[] }

/** front: the launcher is used. watch: a game is, and only one button combination counts. */
export type PadMode = 'front' | 'watch' | 'off'
export type ToPads =
  | { do: 'mode'; mode: PadMode; full: boolean; steam: boolean }
  | { do: 'maps'; maps: string[] }
  | { do: 'learn'; id?: number }
  | { do: 'rumble'; id: number }
export type FromPads = { list: PadInfo[] } | { state: PadState } | { raw: RawState } | { error: string } | { ready: string }

/** SDL's numbers for the buttons. */
export const BTN = { south: 0, east: 1, west: 2, north: 3, back: 4, guide: 5, start: 6, l3: 7, r3: 8, lb: 9, rb: 10, up: 11, down: 12, left: 13, right: 14 } as const

const KINDS: PadKind[] = ['other', 'other', 'xbox360', 'xbox', 'ps3', 'ps4', 'ps5', 'switch', 'joycon', 'joycon', 'switch', 'gamecube', 'steam']
/** What the launcher runs on, because its own controls look like another controller. */
export type PadHome = 'deck' | 'handheld' | ''
/** From SDL's type and the numbers of the maker. */
export function kindOf(type: number, vendor: number, product: number, name = '', home: PadHome = ''): PadKind {
  if (vendor === 0x28de) {
    if (product === 0x1205) return 'deck'
    // The first Steam Controller. The second one has the buttons of a Steam Deck.
    if (product !== 0x11ff) return product < 0x1200 ? 'steam' : 'deck'
    // Steam's stand-in for the controller in use. SDL asks Steam what it really is, and an Xbox 360 controller means "no idea".
    const real = KINDS[type] ?? 'other'
    return !['other', 'xbox360', 'steam'].includes(real) ? real : home === 'deck' && !/x-?box (one|series|elite|wireless)/i.test(name) || real === 'steam' ? 'deck' : 'xbox'
  }
  if (vendor === 0x18d1 && product === 0x9400) return 'stadia'
  if (vendor === 0x1949) return 'luna'
  if (vendor === 0x057e && product === 0x2019) return 'n64'
  const kind = KINDS[type] ?? 'other'
  // Windows handhelds say they were an Xbox 360 controller, but have the buttons of later ones.
  if (kind === 'xbox360' && home === 'handheld') return 'xbox'
  // An Xbox controller from the time before View and Menu.
  if (kind === 'xbox' && /360/.test(name)) return 'xbox360'
  return kind === 'other' && /x-?box|xinput/i.test(name) ? 'xbox' : kind
}
const FACES: Face[] = ['', 'A', 'B', 'X', 'Y', 'cross', 'circle', 'square', 'triangle']
export const faceOf = (label: number): Face => FACES[label] ?? ''

/** On Nintendo's own controllers the right button is the one that says yes, as on the console. */
export const eastConfirms = (kind: PadKind, choice: 'auto' | 'south' | 'east' = 'auto') => (choice === 'auto' ? kind === 'switch' : choice === 'east')

// ------------------------------------------------------------ setting up an unknown controller

export type Part = 'a' | 'b' | 'x' | 'y' | 'dpup' | 'dpdown' | 'dpleft' | 'dpright' | 'leftshoulder' | 'rightshoulder' | 'lefttrigger' | 'righttrigger' | 'back' | 'start' | 'leftx' | 'lefty' | 'leftstick' | 'rightx' | 'righty' | 'rightstick'
/** In the order they are asked for. Sticks are pushed right or down. */
export const PARTS: { part: Part; text: string }[] = [
  { part: 'a', text: 'the lower one of the four buttons on the right' }, { part: 'b', text: 'the right one of the four' }, { part: 'x', text: 'the left one of the four' }, { part: 'y', text: 'the upper one of the four' },
  { part: 'dpup', text: 'up on the direction buttons' }, { part: 'dpdown', text: 'down on the direction buttons' }, { part: 'dpleft', text: 'left on the direction buttons' }, { part: 'dpright', text: 'right on the direction buttons' },
  { part: 'leftshoulder', text: 'the upper shoulder button on the left' }, { part: 'rightshoulder', text: 'the upper shoulder button on the right' }, { part: 'lefttrigger', text: 'the lower shoulder button on the left' }, { part: 'righttrigger', text: 'the lower shoulder button on the right' },
  { part: 'back', text: 'the small button on the left, such as Select or View' }, { part: 'start', text: 'the small button on the right, such as Start or Menu' },
  { part: 'leftx', text: 'the left stick to the right' }, { part: 'lefty', text: 'the left stick down' }, { part: 'leftstick', text: 'the left stick in, like a button' },
  { part: 'rightx', text: 'the right stick to the right' }, { part: 'righty', text: 'the right stick down' }, { part: 'rightstick', text: 'the right stick in, like a button' },
]
/** What was pressed since the controller lay still, in SDL's words. Nothing while it is ambiguous. */
export function pressedPart(rest: RawState, now: RawState, part: Part): string | undefined {
  const stick = part === 'leftx' || part === 'lefty' || part === 'rightx' || part === 'righty'
  if (!stick) {
    const b = now.buttons.findIndex((v, i) => v && !rest.buttons[i])
    if (b >= 0) return `b${b}`
    const h = now.hats.findIndex((v, i) => v !== (rest.hats[i] ?? 0) && [1, 2, 4, 8].includes(v))
    if (h >= 0) return `h${h}.${now.hats[h]}`
  }
  // The one that moved furthest: a stick is never pushed perfectly straight.
  let best = -1, far = .6
  now.axes.forEach((v, i) => { const d = Math.abs(v - (rest.axes[i] ?? 0)); if (d > far) { far = d; best = i } })
  if (best < 0) return undefined
  const from = rest.axes[best] ?? 0, up = now.axes[best]! > from
  // A trigger that rests at one end uses the whole way, everything else half of it.
  if (stick) return `a${best}${up ? '' : '~'}`
  return Math.abs(from) > .7 ? `a${best}${up ? '' : '~'}` : `${up ? '+' : '-'}a${best}`
}
/** One line in the format of SDL's own list. */
export const mapLine = (guid: string, name: string, parts: Partial<Record<Part, string>>, windows: boolean) =>
  `${guid},${name.replace(/[,\r\n]/g, ' ').trim() || 'Controller'},${PARTS.flatMap(({ part }) => (parts[part] ? [`${part}:${parts[part]}`] : [])).join(',')},platform:${windows ? 'Windows' : 'Linux'},`
export const mapGuid = (line: string) => line.slice(0, line.indexOf(','))
