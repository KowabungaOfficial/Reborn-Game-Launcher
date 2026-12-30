import { BrowserWindow, WebContentsView, type WebContents } from 'electron'
import type { SignPad, StageView } from '../shared/types'

/** A page from the web that the launcher waits for: a window of its own, or a place in the launcher's window. */
export interface Page { web: WebContents; gone(): boolean; close(): void; closed(f: () => void): void; name(host: string): void }

const ARROW = `data:text/html,${encodeURIComponent('<style>html{background:transparent;overflow:hidden}svg{position:absolute;left:0;top:0}</style><svg width="30" height="30" viewBox="0 0 24 24"><path d="M4 2.500 20 13l-7.200 1.200L9 21z" fill="#8fd2ff" stroke="#03182a" stroke-width="1.600" stroke-linejoin="round"/></svg>')}`
const SIZE = 34

/**
 * Sign-in pages inside the launcher's own window. In fullscreen a second window would lie behind the launcher, or, on a Steam Deck,
 * not show up at all. The page still belongs to the store, and the launcher can't see what is typed there.
 */
export class Stage {
  private pages: { view: WebContentsView; store: string; host: string; ends: (() => void)[] }[] = []
  private arrow: WebContentsView | undefined
  private box = { x: 0, y: 0, width: 0, height: 0 }
  private at = { x: 0, y: 0 }
  constructor(private window: () => BrowserWindow | null, private changed: () => void) {}

  view(): StageView | null { const p = this.pages.at(-1); return p ? { store: p.store, host: p.host, back: p.view.webContents.navigationHistory.canGoBack(), depth: this.pages.length } : null }

  open(store: string, options: Electron.WebContentsViewConstructorOptions): Page {
    const w = this.window()!, view = new WebContentsView(options), me = { view, store, host: '', ends: [] as (() => void)[] }
    let over = false
    view.setBackgroundColor('#ffffff')
    view.setBounds(this.box)
    w.contentView.addChildView(view)
    this.pages.push(me)
    const end = () => {
      if (over) return
      over = true
      this.pages = this.pages.filter((x) => x !== me)
      const now = this.window()
      if (now && !now.isDestroyed()) { now.contentView.removeChildView(view); if (!this.pages.length) { this.hideArrow(); now.webContents.focus() } }
      for (const f of me.ends) f()
      this.changed()
    }
    const web = view.webContents
    web.once('destroyed', end)
    web.on('did-stop-loading', () => { if (this.pages.at(-1) === me) web.focus(); this.changed() })
    this.at = { x: this.box.width / 2, y: this.box.height / 3 }
    this.changed()
    return { web, gone: () => over || web.isDestroyed(), close: () => { end(); if (!web.isDestroyed()) web.close() }, closed: (f) => { me.ends.push(f) }, name: (host) => { if (me.host !== host) { me.host = host; this.changed() } } }
  }
  /** "Sign in with Google" and the like want a window that can talk to the page before. It gets a place on top. */
  adopt(store: string, o: Electron.BrowserWindowConstructorOptions): WebContents {
    const p = this.open(store, { webContents: (o as any).webContents, webPreferences: o.webPreferences })
    const name = () => { try { p.name(new URL(p.web.getURL()).host) } catch { /* no page yet */ } }
    p.web.on('did-navigate', name)
    p.web.setWindowOpenHandler(({ url }) => { if (/^https:/i.test(url)) setImmediate(() => void p.web.loadURL(url).catch(() => {})); return { action: 'deny' } })
    return p.web
  }

  /** The page on the screen says where there is room. */
  place(b: { x: number; y: number; width: number; height: number }) {
    this.box = { x: Math.round(b.x), y: Math.round(b.y), width: Math.max(0, Math.round(b.width)), height: Math.max(0, Math.round(b.height)) }
    for (const p of this.pages) p.view.setBounds(this.box)
    if (!this.at.x) this.at = { x: this.box.width / 2, y: this.box.height / 3 }
  }
  private showArrow() {
    const w = this.window()
    if (!w) return
    if (!this.arrow) {
      this.arrow = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true } })
      this.arrow.setBackgroundColor('#00000000')
      void this.arrow.webContents.loadURL(ARROW)
    }
    // Adding it again puts it on top.
    if (w.contentView.children.at(-1) !== this.arrow) w.contentView.addChildView(this.arrow)
    this.arrow.setBounds({ x: this.box.x + Math.round(this.at.x) - 5, y: this.box.y + Math.round(this.at.y) - 3, width: SIZE, height: SIZE })
  }
  private hideArrow() { const w = this.window(); if (this.arrow) { w?.contentView.removeChildView(this.arrow); this.arrow.webContents.close(); this.arrow = undefined } }

  /** What a controller does on the page. */
  pad(p: SignPad) {
    const web = this.pages.at(-1)?.view.webContents
    if (!web || web.isDestroyed()) return
    if (p.move) {
      this.at = { x: Math.max(0, Math.min(this.box.width - 1, this.at.x + p.move[0])), y: Math.max(0, Math.min(this.box.height - 1, this.at.y + p.move[1])) }
      this.showArrow()
    }
    const x = Math.round(this.at.x), y = Math.round(this.at.y)
    if (p.move) web.sendInputEvent({ type: 'mouseMove', x, y })
    if (p.wheel) web.sendInputEvent({ type: 'mouseWheel', x, y, deltaX: 0, deltaY: p.wheel, canScroll: true } as Electron.MouseWheelInputEvent)
    if (p.click) { this.showArrow(); web.focus(); web.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 }); setTimeout(() => { if (!web.isDestroyed()) web.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 }) }, 40) }
    if (p.keys) for (const c of p.keys) web.sendInputEvent({ type: 'char', keyCode: c })
    if (p.erase) { web.sendInputEvent({ type: 'keyDown', keyCode: 'Backspace' }); web.sendInputEvent({ type: 'keyUp', keyCode: 'Backspace' }) }
    if (p.enter) { web.sendInputEvent({ type: 'keyDown', keyCode: 'Return' }); web.sendInputEvent({ type: 'char', keyCode: '\r' }); web.sendInputEvent({ type: 'keyUp', keyCode: 'Return' }) }
    if (p.back) { const h = web.navigationHistory; if (h.canGoBack()) h.goBack(); else this.close() }
  }
  close() { const p = this.pages.at(-1)?.view.webContents; if (p && !p.isDestroyed()) p.close() }
}
