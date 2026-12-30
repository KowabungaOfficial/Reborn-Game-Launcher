import type { Press } from '../gamepad'
import { steer, step, focus, typeInto, useUsing } from '../gamepad'
import { api, useUi, type Browse, type Route } from '../lib'
import { downloadOf } from './downloads'
import { Glyph, useButtons } from './glyphs'

/** At the bottom of the window: which button or key does what on this page. Only while a controller or the keyboard is in use. */
export function WindowHints({ route, press }: { route: Route; press(p: Press): void }) {
  const { s, browse } = useUi(), pad = useButtons(), using = useUsing(), g = browse.games.find((x) => x.id === browse.selected)
  if (!pad && using.by !== 'keys') return null
  const hint = (p: Press, label: string, k?: string) => <button className="hint" tabIndex={-1} onClick={() => press(p)}><Glyph p={p} k={k} />{label}</button>
  if (!s.setupDone) return <footer className="window-hints"><span className="hint">{pad ? <Glyph p="dpad" /> : <Glyph p="a" k="Tab" />}Move</span><span className="hint"><Glyph p="a" k={pad ? undefined : 'Space'} />Select</span></footer>
  const library = route.page === 'library' && !!browse.games.length
  return <footer className="window-hints">{library
    ? <>{g && (!s.run || g.away) && !g.needs && !downloadOf(s.downloads, g.id) && hint('x', g.away ? 'Download' : 'Play')}{g && hint('a', 'Saves and options')}{g && pad && hint('start', 'More')}{hint('y', 'Search', 'Ctrl F')}{pad && <span className="hint"><Glyph p="lb" /><Glyph p="rb" />Switch list</span>}</>
    : <><span className="hint">{pad ? <Glyph p="dpad" /> : <Glyph p="a" k="Tab" />}Move</span><span className="hint"><Glyph p="a" k="Enter" />Select</span>{route.page !== 'library' && hint('b', 'Library')}{pad && <span className="hint"><Glyph p="lt" /><Glyph p="rt" />Scroll</span>}</>}
    <span className="grow" />{hint('back', 'Fullscreen', 'F11')}</footer>
}

const TILES = '.tile-open, .row-open, .side-row'
/** A controller in the window: the library works like in fullscreen, everything else like a page. */
export function windowPress(p: Press, o: { route: Route; browse: Browse; done: boolean; go(r: Route): void; fail(e: unknown): void }) {
  const root = document.getElementById('root')!, at = document.activeElement as HTMLElement | null
  const dialog = [...document.querySelectorAll<HTMLElement>('dialog[open]')].at(-1)
  if (dialog) return steer(dialog, p, () => dialog.dispatchEvent(new Event('cancel', { cancelable: true })))
  const list = document.querySelector<HTMLElement>('.pop-list')
  if (list) return steer(list, p, () => { const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }); (list.contains(document.activeElement) ? document.activeElement! : list).dispatchEvent(e) })
  if (!o.done) return steer(document.querySelector('main')!, p, () => {})
  if (p === 'back') return void api.fullscreen(true).catch(o.fail)
  const tile = at?.closest<HTMLElement>('.library, .rows, .side') && at.matches(TILES) ? at : null
  if (o.route.page === 'library' && o.browse.games.length) {
    const chosen = () => document.querySelector<HTMLElement>(`:is(${TILES})[data-chosen]`) ?? document.querySelector<HTMLElement>(TILES)
    // The chosen cover counts, also when nothing has the focus, as after a menu closed.
    const key = (k: string) => { const e = tile ?? chosen(); if (e !== at) e?.focus({ focusVisible: true } as FocusOptions); e?.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); return e }
    if (p === 'lb' || p === 'rb') { const all = ['all', 'favorites', ...o.browse.sources], i = Math.max(0, all.indexOf(o.browse.show)); return o.browse.set({ show: all[(i + (p === 'lb' ? all.length - 1 : 1)) % all.length]! }) }
    if (p === 'y') { const f = document.querySelector<HTMLInputElement>('.bar .search input'); if (f) typeInto(f); return }
    if (p === 'x') return void key('Enter')
    if (tile || !at || at === document.body) {
      if (p === 'a') return void key('i')
      if (p === 'start') { const e = tile ?? chosen(), r = e?.getBoundingClientRect(); if (e && r) e.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 3 })); return }
      if (p === 'b') return
      if (p === 'up' || p === 'down' || p === 'left' || p === 'right') {
        const from = key({ up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' }[p])
        // Nothing above: the bar.
        if (document.activeElement === from && p === 'up') step(root, 'up')
        return
      }
    } else if (p === 'down' && at.closest('.bar')) return focus(chosen())
  }
  steer(root, p, () => { if (o.route.page !== 'library') o.go({ page: 'library' }) })
}
