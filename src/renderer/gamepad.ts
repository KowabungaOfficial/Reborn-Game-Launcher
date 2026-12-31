import { useEffect, useRef, useSyncExternalStore } from 'react'
import { BTN, eastConfirms, type Face, type PadInfo, type PadKind, type PadState } from '../shared/pad'

export type Press = 'up' | 'down' | 'left' | 'right' | 'a' | 'b' | 'x' | 'y' | 'lb' | 'rb' | 'lt' | 'rt' | 'start' | 'back' | 'r3'
/** Positions, not letters: `a` is the lower button, whatever is printed on it. */
const BUTTONS: Record<number, Press> = { 0: 'a', 1: 'b', 2: 'x', 3: 'y', 4: 'lb', 5: 'rb', 6: 'lt', 7: 'rt', 8: 'back', 9: 'start', 11: 'r3', 12: 'up', 13: 'down', 14: 'left', 15: 'right' }
const REPEAT = new Set<Press>(['up', 'down', 'left', 'right', 'lt', 'rt'])

type Held = { pressed: boolean; value: number }
const OFF: Held = { pressed: false, value: 0 }
/** Which of the browser's numbers belongs to which button. Steam's own controller, which every game on a Steam Deck gets, isn't in Chromium's list and comes in the order of the Linux driver. */
export function normal(p: { buttons: readonly Held[]; axes: readonly number[]; mapping?: string }): { buttons: readonly Held[]; axes: readonly number[] } {
  if (p.mapping !== '' || p.buttons.length < 11 || p.axes.length < 6) return p
  const b = (n: number) => p.buttons[n] ?? OFF, a = (n: number) => p.axes[n] ?? 0, half = (n: number): Held => ({ pressed: a(n) > 0, value: Math.max(0, (a(n) + 1) / 2) }), way = (n: number, d: number): Held => ({ pressed: a(n) * d > .5, value: Math.max(0, a(n) * d) })
  // A trigger that was never touched reports 0 instead of -1.
  const trigger = (n: number) => (a(n) === 0 ? OFF : half(n))
  return { buttons: [b(0), b(1), b(2), b(3), b(4), b(5), trigger(2), trigger(5), b(6), b(7), b(9), b(10), way(7, -1), way(7, 1), way(6, -1), way(6, 1), b(8)], axes: [a(0), a(1), a(3), a(4)] }
}

/** What is held down on one controller, stick included. `east`: the right button says yes, and the lower one goes back. */
export function pressed(raw: { buttons: readonly Held[]; axes: readonly number[]; mapping?: string }, east = false): Set<Press> {
  const now = new Set<Press>(), p = normal(raw)
  p.buttons.forEach((b, i) => { const k = BUTTONS[i]; if ((b.pressed || b.value > 0.5) && k) now.add(!east ? k : k === 'a' ? 'b' : k === 'b' ? 'a' : k) })
  const [x = 0, y = 0] = p.axes
  // The stronger direction wins, so a slightly crooked push doesn't jump two ways.
  if (Math.max(Math.abs(x), Math.abs(y)) > 0.55) now.add(Math.abs(x) > Math.abs(y) ? (x > 0 ? 'right' : 'left') : y > 0 ? 'down' : 'up')
  return now
}

// ---------------------------------------------------------------- the controllers, from SDL or from the browser

/** One controller, with its buttons in the order that browsers use. */
export interface Live { info: PadInfo; buttons: readonly Held[]; axes: readonly number[]; mapping: 'standard' }
/** SDL's buttons in that order. The triggers come in between. */
const ORDER = [BTN.south, BTN.east, BTN.west, BTN.north, BTN.lb, BTN.rb, -1, -2, BTN.back, BTN.start, BTN.l3, BTN.r3, BTN.up, BTN.down, BTN.left, BTN.right, BTN.guide]
const ON: Held = { pressed: true, value: 1 }
/** `browser`: only when SDL can't run. Just asking the browser makes it open the controllers too, and two at once get in each other's way. */
let source: 'wait' | 'sdl' | 'browser' = 'wait'
const known = new Map<number, { info: PadInfo; s: PadState; /** Pressed since the last look, however short. */ tap: number; mask: number; at: number }>()

export function setPads(from: typeof source, list: PadInfo[]) {
  source = from
  const native = from === 'sdl'
  for (const id of known.keys()) if (!list.some((p) => p.id === id && p.known)) known.delete(id)
  for (const info of list) if (info.known) { const k = known.get(info.id); if (k) k.info = info; else known.set(info.id, { info, s: early.get(info.id) ?? [info.id, 0, 0, 0, 0, 0, 0, 0], tap: 0, mask: 0, at: -1 }) }
  // The one in the hand was unplugged.
  if (using.by === 'pad' && native && !known.has(using.pad.id)) {
    // Or SDL started anew, and it has another number now.
    const was = using.pad, all = [...known.values()].map((k) => k.info), same = all.find((p) => p.guid === was.guid) ?? (always || performance.now() < wanted ? all[0] : undefined)
    use(same || always ? { by: 'pad', pad: same ?? was } : { by: 'keys' })
  }
  else if (using.by !== 'pad' && native && known.size && performance.now() < wanted) use({ by: 'pad', pad: [...known.values()][0]!.info })
  else if (using.by === 'pad' && native) { const now = known.get(using.pad.id)!.info; if (now !== using.pad) use({ by: 'pad', pad: now }) }
}
/** A state can be here before the list that says which controller it belongs to. */
const early = new Map<number, PadState>()
export function padMoved(s: PadState) { early.set(s[0], s); if (early.size > 40) early.clear(); const k = known.get(s[0]); if (k) { k.s = s; k.tap |= s[1] } }

/** What a browser calls a controller, for the case that SDL doesn't run. */
export function kindByName(id: string): PadKind {
  return /0ce6|0df2|dualsense/i.test(id) ? 'ps5' : /054c|dualshock|playstation|^wireless controller/i.test(id) ? 'ps4' : /057e|nintendo|joy-?con|switch|pro controller/i.test(id) ? 'switch' : /steam deck|1205/i.test(id) ? 'deck' : 'xbox'
}
export const FACES: Partial<Record<PadKind, [Face, Face, Face, Face]>> = { ps3: ['cross', 'circle', 'square', 'triangle'], ps4: ['cross', 'circle', 'square', 'triangle'], ps5: ['cross', 'circle', 'square', 'triangle'], switch: ['B', 'A', 'Y', 'X'] }
export const faceFor = (k: PadKind): [Face, Face, Face, Face] => FACES[k] ?? ['A', 'B', 'X', 'Y']

/** Every controller right now. */
export function live(): Live[] {
  if (source === 'browser') return [...navigator.getGamepads()].flatMap((p) => {
    if (!p?.connected) return []
    // Read by name: a browser's own object is empty when it is copied.
    const kind = kindByName(p.id), { buttons, axes } = normal(p)
    return [{ info: { id: p.index, name: p.id.replace(/\s*\(.*$/, ''), kind, face: faceFor(kind), guid: '', vendor: 0, product: 0, known: true }, buttons, axes, mapping: 'standard' as const }]
  })
  const frame = Number(document.timeline.currentTime)
  return [...known.values()].map((k) => {
    if (k.at !== frame) { k.mask = k.s[1] | k.tap; k.tap = 0; k.at = frame }
    const [, , lx, ly, rx, ry, lt, rt] = k.s
    return { info: k.info, mapping: 'standard', axes: [lx, ly, rx, ry], buttons: ORDER.map((b) => (b < 0 ? { value: b === -1 ? lt : rt, pressed: (b === -1 ? lt : rt) > .5 } : k.mask & (1 << b) ? ON : OFF)) }
  })
}
const some = () => (source === 'browser' ? [...navigator.getGamepads()].some((p) => p?.connected) : known.size > 0)

// ---------------------------------------------------------------- what is in use: a controller, the keyboard or the mouse

export type Using = { by: 'pad'; pad: PadInfo } | { by: 'keys' | 'mouse' }
/** A device without a keyboard, where the pointer comes from the controller too. */
let always = false
let using: Using = { by: 'mouse' }
const watchers = new Set<() => void>()
function use(u: Using) { if (u.by === using.by && (u.by !== 'pad' || u.pad === (using as { pad?: PadInfo }).pad)) return; using = u; document.documentElement.toggleAttribute('data-pad', u.by === 'pad'); for (const w of watchers) w() }
export const useUsing = (): Using => useSyncExternalStore((f) => { watchers.add(f); return () => watchers.delete(f) }, () => using)
/** Which button says yes, and which buttons are drawn. */
let rules: { confirm: 'auto' | 'south' | 'east'; look?: PadKind } = { confirm: 'auto' }
export const setRules = (r: typeof rules) => { rules = r }
export const eastFor = (p: PadInfo) => eastConfirms(rules.look ?? p.kind, rules.confirm)

/** Notices what the person picks up. */
export function watchInput(o: { /** There is nothing but a controller, as in Gaming Mode. */ always: boolean; /** There is one built in. */ first: boolean }): () => void {
  always = o.always
  if (o.first && using.by !== 'pad') use({ by: 'pad', pad: live()[0]?.info ?? { id: -1, name: '', kind: 'deck', face: faceFor('deck'), guid: '', vendor: 0, product: 0, known: true } })
  let x = -1, y = -1, padAt = 0
  const off = watch(() => { padAt = performance.now() })
  const key = (e: KeyboardEvent) => { if (e.isTrusted && !(always && field(e.target as Element)) && !['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) use({ by: 'keys' }) }
  // A finger belongs to a handheld as much as its buttons do, so it changes nothing. And a pointer that trembles isn't a hand.
  const mouse = (e: PointerEvent | WheelEvent) => {
    if (always || !e.isTrusted || ('pointerType' in e && e.pointerType !== 'mouse')) return
    const far = Math.hypot(e.screenX - x, e.screenY - y)
    if (e.type === 'pointermove' && x >= 0 && (far < 6 || performance.now() - padAt < 400)) { if (performance.now() - padAt < 400) { x = e.screenX; y = e.screenY } return }
    const first = x < 0 && e.type === 'pointermove'
    x = e.screenX; y = e.screenY
    if (!first && using.by !== 'mouse') use({ by: 'mouse' })
  }
  addEventListener('keydown', key, true); addEventListener('pointermove', mouse, true); addEventListener('pointerdown', mouse, true); addEventListener('wheel', mouse, { capture: true, passive: true })
  return () => { off(); removeEventListener('keydown', key, true); removeEventListener('pointermove', mouse, true); removeEventListener('pointerdown', mouse, true); removeEventListener('wheel', mouse, true) }
}
/** Until then the next controller that shows up counts as the one in the hand: SDL starts anew when the launcher comes over a game. */
let wanted = 0
/** A button on a controller opened this page, before the page could see it. */
export function pickPad() { const p = live()[0]; wanted = performance.now() + 3000; if (p) use({ by: 'pad', pad: p.info }) }
const padWatchers = new Set<() => void>()
const watch = (f: () => void) => { padWatchers.add(f); return () => { padWatchers.delete(f) } }
/** A controller was used, with a button or a stick. */
function picked(p: PadInfo) { for (const f of padWatchers) f(); use({ by: 'pad', pad: p }) }

let front = false
/** The main process knows whether the launcher is in front. This page can't tell while a store's page has the focus, or just had it. */
export const setFront = (v: boolean) => { front = v }
/** Windows, while a game runs: LB and RB together belong to the switch between the game and the launcher. */
let switching = false
export const setSwitching = (v: boolean) => { switching = v }
export const inFront = () => front || document.hasFocus()

/** What lies on top of everything else gets the buttons first: keys on the screen, a sign-in page. */
const tops: { current: (p: Press) => void }[] = []
export function onTop(on: (p: Press) => void) {
  const ref = useRef(on)
  ref.current = on
  useEffect(() => { tops.push(ref); return () => { tops.splice(tops.indexOf(ref), 1) } }, [])
}
type Field = HTMLInputElement | HTMLTextAreaElement
let typing: ((e: Field) => void) | undefined
export const setTyping = (f: typeof typing) => { typing = f }
/** Opens the keys on the screen for a text field. */
export const typeInto = (e: Field) => typing?.(e)
const field = (e: Element | null): e is Field => e instanceof HTMLTextAreaElement || (e instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'range', 'file'].includes(e.type))

/** Calls `on` for every press, and again while a direction is held. Quiet while another window, such as a game, is in front. */
export function useGamepad(active: boolean, on: (p: Press) => void) {
  const call = useRef(on)
  call.current = on
  useEffect(() => {
    if (!active) return
    const held = new Map<string, number>()
    // One of the two alone counts a moment later, once it's clear that the other one doesn't follow.
    const alone = new Map<string, { at: number; k: Press }>()
    let frame = 0, sleep = 0, blurredAt = 0, live_ = true
    const next = () => { if (!live_) return; if (some()) frame = requestAnimationFrame(loop); else sleep = window.setTimeout(() => { held.clear(); next() }, 250) }
    const loop = () => {
      next()
      const t = performance.now()
      const away = !inFront()
      if (away) blurredAt = t
      for (const p of live()) {
        const id = p.info.id, now = pressed(p, eastFor(p.info))
        if (!away && (Math.abs(p.axes[2] ?? 0) > .5 || Math.abs(p.axes[3] ?? 0) > .5)) picked(p.info)
        // Together they switch between the launcher and a game on Windows. That must not open the menu.
        if (now.has('lb') && now.has('rb')) { now.delete('back'); alone.clear() }
        for (const [key, w] of alone) if (key.startsWith(`${id}/`) && (t >= w.at || !now.has(w.k))) { alone.delete(key); (tops.at(-1) ?? call).current(w.k) }
        for (const k of now) {
          const key = `${id}/${k}`, again = held.get(key)
          if (again === undefined) {
            held.set(key, t + 380)
            // A button that was pressed to leave a game must not press something here.
            if (!away && t - blurredAt > 350) { picked(p.info); if (switching && (k === 'lb' || k === 'rb')) { if (!(now.has('lb') && now.has('rb'))) alone.set(key, { at: t + 90, k }) } else (tops.at(-1) ?? call).current(k) }
          } else if (REPEAT.has(k) && t >= again && !away) { held.set(key, t + 85); (tops.at(-1) ?? call).current(k) }
        }
        for (const key of [...held.keys()]) if (key.startsWith(`${id}/`) && !now.has(key.slice(`${id}/`.length) as Press)) held.delete(key)
      }
    }
    next()
    return () => { live_ = false; cancelAnimationFrame(frame); clearTimeout(sleep) }
  }, [active])
}

/** Moves to the nearest thing in that direction. */
export function step(root: Element, dir: 'up' | 'down' | 'left' | 'right') {
  const all = [...root.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), summary, a[href]')].filter((e) => e.getClientRects().length && !e.closest('[aria-hidden=true]'))
  const cur = document.activeElement as HTMLElement | null
  if (!cur || !root.contains(cur) || !all.includes(cur)) return focus(all.find((e) => e.matches('[autofocus], .primary')) ?? all[0])
  const c = cur.getBoundingClientRect()
  // Up and down stay on the page or in the list beside it; left and right change between them.
  const beside = !!cur.closest('nav'), same = dir === 'up' || dir === 'down' ? all.filter((e) => !!e.closest('nav') === beside) : all
  const best = nearest(same, cur, c, dir) ?? (same === all ? undefined : nearest(all, cur, c, dir))
  focus(best)
}
function nearest(all: HTMLElement[], cur: HTMLElement, c: DOMRect, dir: 'up' | 'down' | 'left' | 'right') {
  let best: HTMLElement | undefined, score = Infinity
  for (const e of all) {
    if (e === cur) continue
    const r = e.getBoundingClientRect()
    const [ahead, aside] = dir === 'left' ? [c.left - r.right, gap(c.top, c.bottom, r.top, r.bottom)] : dir === 'right' ? [r.left - c.right, gap(c.top, c.bottom, r.top, r.bottom)] : dir === 'up' ? [c.top - r.bottom, gap(c.left, c.right, r.left, r.right)] : [r.top - c.bottom, gap(c.left, c.right, r.left, r.right)]
    if (ahead < -6) continue
    const v = Math.max(0, ahead) + aside * 2.5
    if (v < score) { score = v; best = e }
  }
  return best
}
const gap = (a1: number, a2: number, b1: number, b2: number) => Math.max(0, Math.max(a1, b1) - Math.min(a2, b2))
export function focus(e?: HTMLElement | null) { e?.focus({ focusVisible: true } as FocusOptions); e?.scrollIntoView({ block: 'center', behavior: 'smooth' }) }

/** Uses the page the way a keyboard would: for dialogs, menus and the game's page. */
export function steer(root: Element, p: Press, close: () => void) {
  const at = document.activeElement as HTMLElement | null
  const open = at?.matches('[role=combobox][aria-expanded=true]') ? at : null
  const key = (k: string) => (open ?? at)?.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
  if (p === 'up' || p === 'down') { if (open) key(p === 'up' ? 'ArrowUp' : 'ArrowDown'); else step(root, p) }
  else if (p === 'left' || p === 'right') { if (at instanceof HTMLInputElement && at.type === 'range') slide(at, p === 'right' ? 1 : -1); else if (!open) step(root, p) }
  else if (p === 'a') { if (open) key('Enter'); else if (at && at !== root && root.contains(at)) { if (typing && field(at)) typing(at); else if (!(at instanceof HTMLInputElement && at.type === 'range')) at.click() } else step(root, 'down') }
  else if (p === 'b') { if (open) key('Escape'); else close() }
  else if (p === 'lt' || p === 'rt') scroller(root)?.scrollBy({ top: (p === 'rt' ? 0.7 : -0.7) * innerHeight, behavior: 'smooth' })
}
/** Moves a slider the way a hand would, so that the page notices. */
function slide(e: HTMLInputElement, way: number) {
  const min = Number(e.min || 0), max = Number(e.max || 100), by = Math.max(Number(e.step) || 1, (max - min) / 60)
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(e, String(Math.min(max, Math.max(min, Number(e.value) + way * by))))
  e.dispatchEvent(new Event('input', { bubbles: true }))
}
const scroller = (root: Element) => [root, ...root.querySelectorAll('*')].find((e) => e.scrollHeight > e.clientHeight + 8 && /auto|scroll/.test(getComputedStyle(e).overflowY))
