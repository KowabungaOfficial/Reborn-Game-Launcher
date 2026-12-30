import { useEffect, useRef, useState } from 'react'

export type Press = 'up' | 'down' | 'left' | 'right' | 'a' | 'b' | 'x' | 'y' | 'lb' | 'rb' | 'lt' | 'rt' | 'start' | 'back' | 'r3'
/** Positions, not letters: `a` is the lower button, whatever is printed on it. */
const BUTTONS: Record<number, Press> = { 0: 'a', 1: 'b', 2: 'x', 3: 'y', 4: 'lb', 5: 'rb', 6: 'lt', 7: 'rt', 8: 'back', 9: 'start', 11: 'r3', 12: 'up', 13: 'down', 14: 'left', 15: 'right' }
const REPEAT = new Set<Press>(['up', 'down', 'left', 'right', 'lt', 'rt'])
export type Brand = 'xbox' | 'playstation' | 'nintendo'
export const brandOf = (id: string): Brand => (/054c|dualsense|dualshock|playstation|^wireless controller/i.test(id) ? 'playstation' : /057e|nintendo|joy-?con|switch|pro controller/i.test(id) ? 'nintendo' : 'xbox')

/** What is held down on one controller, stick included. */
export function pressed(p: Pick<Gamepad, 'buttons' | 'axes'>): Set<Press> {
  const now = new Set<Press>()
  p.buttons.forEach((b, i) => { if ((b.pressed || b.value > 0.5) && BUTTONS[i]) now.add(BUTTONS[i]) })
  const [x = 0, y = 0] = p.axes
  // The stronger direction wins, so a slightly crooked push doesn't jump two ways.
  if (Math.max(Math.abs(x), Math.abs(y)) > 0.55) now.add(Math.abs(x) > Math.abs(y) ? (x > 0 ? 'right' : 'left') : y > 0 ? 'down' : 'up')
  return now
}

/** Calls `on` for every press, and again while a direction is held. Quiet while another window, such as a game, is in front. */
export function useGamepad(active: boolean, on: (p: Press) => void): Brand | null {
  const [brand, setBrand] = useState<Brand | null>(null)
  const call = useRef(on)
  call.current = on
  useEffect(() => {
    if (!active) return
    const held = new Map<string, number>()
    let frame = 0, blurredAt = 0
    const loop = () => {
      frame = requestAnimationFrame(loop)
      const t = performance.now()
      const away = !document.hasFocus()
      if (away) blurredAt = t
      for (const p of navigator.getGamepads()) {
        if (!p?.connected) continue
        const now = pressed(p)
        for (const k of now) {
          const key = `${p.index}${k}`, next = held.get(key)
          if (next === undefined) {
            held.set(key, t + 380)
            // A button that was pressed to leave a game must not press something here.
            if (!away && t - blurredAt > 350) { setBrand(brandOf(p.id)); call.current(k) }
          } else if (REPEAT.has(k) && t >= next && !away) { held.set(key, t + 85); call.current(k) }
        }
        for (const key of [...held.keys()]) if (key.startsWith(String(p.index)) && !now.has(key.slice(String(p.index).length) as Press)) held.delete(key)
      }
    }
    frame = requestAnimationFrame(loop)
    const keys = () => setBrand(null)
    addEventListener('keydown', keys); addEventListener('pointerdown', keys)
    return () => { cancelAnimationFrame(frame); removeEventListener('keydown', keys); removeEventListener('pointerdown', keys) }
  }, [active])
  return brand
}

/** Moves to the nearest thing in that direction. */
export function step(root: Element, dir: 'up' | 'down' | 'left' | 'right') {
  const all = [...root.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), summary, a[href]')].filter((e) => e.getClientRects().length && !e.closest('[aria-hidden=true]'))
  const cur = document.activeElement as HTMLElement | null
  if (!cur || !root.contains(cur) || !all.includes(cur)) return focus(all.find((e) => e.matches('[autofocus], .primary')) ?? all[0])
  const c = cur.getBoundingClientRect()
  let best: HTMLElement | undefined, score = Infinity
  for (const e of all) {
    if (e === cur) continue
    const r = e.getBoundingClientRect()
    const [ahead, aside] = dir === 'left' ? [c.left - r.right, gap(c.top, c.bottom, r.top, r.bottom)] : dir === 'right' ? [r.left - c.right, gap(c.top, c.bottom, r.top, r.bottom)] : dir === 'up' ? [c.top - r.bottom, gap(c.left, c.right, r.left, r.right)] : [r.top - c.bottom, gap(c.left, c.right, r.left, r.right)]
    if (ahead < -6) continue
    const v = Math.max(0, ahead) + aside * 2.5
    if (v < score) { score = v; best = e }
  }
  focus(best)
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
  else if (p === 'a') { if (open) key('Enter'); else if (at && root.contains(at)) at.click(); else step(root, 'down') }
  else if (p === 'b') { if (open) key('Escape'); else close() }
  else if (p === 'lt' || p === 'rt') scroller(root)?.scrollBy({ top: (p === 'rt' ? 0.7 : -0.7) * innerHeight, behavior: 'smooth' })
}
const scroller = (root: Element) => [root, ...root.querySelectorAll('*')].find((e) => e.scrollHeight > e.clientHeight + 8 && /auto|scroll/.test(getComputedStyle(e).overflowY))
