import { useEffect, useRef, useState } from 'react'

export type Press = 'up' | 'down' | 'left' | 'right' | 'a' | 'b' | 'x' | 'y' | 'lb' | 'rb' | 'lt' | 'rt' | 'start' | 'back' | 'r3'
/** Positions, not letters: `a` is the lower button, whatever is printed on it. */
const BUTTONS: Record<number, Press> = { 0: 'a', 1: 'b', 2: 'x', 3: 'y', 4: 'lb', 5: 'rb', 6: 'lt', 7: 'rt', 8: 'back', 9: 'start', 11: 'r3', 12: 'up', 13: 'down', 14: 'left', 15: 'right' }
const REPEAT = new Set<Press>(['up', 'down', 'left', 'right', 'lt', 'rt'])
export type Brand = 'xbox' | 'playstation' | 'nintendo'
export const brandOf = (id: string): Brand => (/054c|dualsense|dualshock|playstation|^wireless controller/i.test(id) ? 'playstation' : /057e|nintendo|joy-?con|switch|pro controller/i.test(id) ? 'nintendo' : 'xbox')

type Held = { pressed: boolean; value: number }
const OFF: Held = { pressed: false, value: 0 }
/** Which of the browser's numbers belongs to which button. Steam's own controller, which every game on a Steam Deck gets, isn't in Chromium's list and comes in the order of the Linux driver. */
export function normal(p: Pick<Gamepad, 'buttons' | 'axes'> & Partial<Pick<Gamepad, 'mapping'>>): { buttons: readonly Held[]; axes: readonly number[] } {
  if (p.mapping !== '' || p.buttons.length < 11 || p.axes.length < 6) return p
  const b = (n: number) => p.buttons[n] ?? OFF, a = (n: number) => p.axes[n] ?? 0, half = (n: number): Held => ({ pressed: a(n) > 0, value: Math.max(0, (a(n) + 1) / 2) }), way = (n: number, d: number): Held => ({ pressed: a(n) * d > .5, value: Math.max(0, a(n) * d) })
  // A trigger that was never touched reports 0 instead of -1.
  const trigger = (n: number) => (a(n) === 0 ? OFF : half(n))
  return { buttons: [b(0), b(1), b(2), b(3), b(4), b(5), trigger(2), trigger(5), b(6), b(7), b(9), b(10), way(7, -1), way(7, 1), way(6, -1), way(6, 1), b(8)], axes: [a(0), a(1), a(3), a(4)] }
}

/** What is held down on one controller, stick included. */
export function pressed(raw: Pick<Gamepad, 'buttons' | 'axes'> & Partial<Pick<Gamepad, 'mapping'>>): Set<Press> {
  const now = new Set<Press>(), p = normal(raw)
  p.buttons.forEach((b, i) => { if ((b.pressed || b.value > 0.5) && BUTTONS[i]) now.add(BUTTONS[i]) })
  const [x = 0, y = 0] = p.axes
  // The stronger direction wins, so a slightly crooked push doesn't jump two ways.
  if (Math.max(Math.abs(x), Math.abs(y)) > 0.55) now.add(Math.abs(x) > Math.abs(y) ? (x > 0 ? 'right' : 'left') : y > 0 ? 'down' : 'up')
  return now
}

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
export function useGamepad(active: boolean, on: (p: Press) => void, /** There is always a controller, as on a handheld. */ always = false): Brand | null {
  const [brand, setBrand] = useState<Brand | null>(() => { if (!always) return null; const p = [...navigator.getGamepads()].find((x) => x?.connected); return p ? brandOf(p.id) : 'xbox' })
  const call = useRef(on)
  call.current = on
  useEffect(() => {
    if (!active) return
    const held = new Map<string, number>()
    // One of the two alone counts a moment later, once it's clear that the other one doesn't follow.
    const alone = new Map<string, { at: number; k: Press }>()
    let frame = 0, blurredAt = 0
    const loop = () => {
      frame = requestAnimationFrame(loop)
      const t = performance.now()
      const away = !inFront()
      if (away) blurredAt = t
      for (const p of navigator.getGamepads()) {
        if (!p?.connected) continue
        const now = pressed(p)
        // Together they switch between the launcher and a game on Windows. That must not open the menu.
        if (now.has('lb') && now.has('rb')) { now.delete('back'); alone.clear() }
        for (const [key, w] of alone) if (t >= w.at || !now.has(w.k)) { alone.delete(key); (tops.at(-1) ?? call).current(w.k) }
        for (const k of now) {
          const key = `${p.index}${k}`, next = held.get(key)
          if (next === undefined) {
            held.set(key, t + 380)
            // A button that was pressed to leave a game must not press something here.
            if (!away && t - blurredAt > 350) { setBrand(brandOf(p.id)); if (switching && (k === 'lb' || k === 'rb')) { if (!(now.has('lb') && now.has('rb'))) alone.set(key, { at: t + 90, k }) } else (tops.at(-1) ?? call).current(k) }
          } else if (REPEAT.has(k) && t >= next && !away) { held.set(key, t + 85); (tops.at(-1) ?? call).current(k) }
        }
        for (const key of [...held.keys()]) if (key.startsWith(String(p.index)) && !now.has(key.slice(String(p.index).length) as Press)) held.delete(key)
      }
    }
    frame = requestAnimationFrame(loop)
    const keys = () => { if (!always) setBrand(null) }
    addEventListener('keydown', keys); addEventListener('pointerdown', keys)
    return () => { cancelAnimationFrame(frame); removeEventListener('keydown', keys); removeEventListener('pointerdown', keys) }
  }, [active])
  return brand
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
  else if (p === 'left' || p === 'right') { if (!open) step(root, p) }
  else if (p === 'a') { if (open) key('Enter'); else if (at && at !== root && root.contains(at)) { if (typing && field(at)) typing(at); else at.click() } else step(root, 'down') }
  else if (p === 'b') { if (open) key('Escape'); else close() }
  else if (p === 'lt' || p === 'rt') scroller(root)?.scrollBy({ top: (p === 'rt' ? 0.7 : -0.7) * innerHeight, behavior: 'smooth' })
}
const scroller = (root: Element) => [root, ...root.querySelectorAll('*')].find((e) => e.scrollHeight > e.clientHeight + 8 && /auto|scroll/.test(getComputedStyle(e).overflowY))
