import { app, BrowserWindow, globalShortcut, type Rectangle } from 'electron'
import path from 'node:path'
import type { PadState } from '../shared/pad'
import { BTN } from '../shared/pad'
import type { Ask } from '../shared/types'

export interface OverHost {
  linux: boolean
  wayland: boolean
  /** The screen that the game is on. */
  area(): Rectangle
  /** Nothing can be see-through right now. */
  solid(): boolean
  /** The window in front, and how it gets back there. Zero: nobody knows. */
  now(): number
  back(window: number): Promise<void>
  /** Brings the launcher's own window in front of the game. */
  front(w: BrowserWindow): Promise<void>
  /** Sends everything that the page needs, before it is seen. */
  fill(w: BrowserWindow): void
  focused(w: BrowserWindow, on: boolean): void
  changed(): void
}

/** The shortcut on the keyboard. Other launchers use Shift with Tab and the first keys of the row. */
export const OVER_KEY = 'Shift+F8'

/** The launcher over a running game: a second window that fills the screen and lets the game shine through. */
export class Over {
  win: BrowserWindow | null = null
  open = false
  private game = 0
  private busy: Promise<void> = Promise.resolve()
  private loaded: Promise<unknown> = Promise.resolve()
  private keys = false
  private wasSolid = false
  constructor(private h: OverHost) {}

  /** Made while the game starts, so that it is there at once later. */
  ready() {
    if (this.win && !this.win.isDestroyed()) return
    const { x, y, width, height } = this.h.area()
    const w = this.win = new BrowserWindow({
      x, y, width, height, show: false, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, resizable: this.h.wayland, movable: false, minimizable: false, maximizable: false, fullscreenable: this.h.linux, skipTaskbar: true, title: 'Reborn Game Launcher', roundedCorners: false,
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
    })
    w.setAlwaysOnTop(true, 'screen-saver')
    if (this.h.linux && !this.h.wayland) w.setVisibleOnAllWorkspaces(true)
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    w.webContents.on('will-navigate', (e) => e.preventDefault())
    w.on('focus', () => this.h.focused(w, true))
    w.on('blur', () => { this.h.focused(w, false); if (this.open && this.settled) this.lost(w) })
    // Alt+F4 closes what lies on top, and nothing else.
    w.on('close', (e) => { if (this.win === w) { e.preventDefault(); void this.hide() } })
    w.webContents.on('render-process-gone', () => { if (this.win === w) this.drop() })
    this.wasSolid = this.h.solid()
    this.loaded = w.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), { query: { over: '1', ...(this.wasSolid ? { solid: '1' } : {}) } }).catch(() => {})
  }
  private settled = false
  /** Another window came to the front, such as a chat program or the desktop. The overlay doesn't stay on top of that. */
  private lost(w: BrowserWindow) { setTimeout(() => { if (this.open && this.settled && !w.isDestroyed() && !w.isFocused() && !BrowserWindow.getFocusedWindow()?.getParentWindow()) void this.hide(false) }, 250) }

  /** While a game runs, a key on the keyboard opens it too. */
  shortcut(on: boolean, pressed: () => void) {
    if (on === this.keys) return
    if (on) { try { this.keys = globalShortcut.register(OVER_KEY, pressed) } catch { this.keys = false } } else { globalShortcut.unregister(OVER_KEY); this.keys = false }
  }

  private turn(f: () => Promise<void>) { const p = this.busy.then(f, f).catch((e) => console.error('over the game', e instanceof Error ? e.message : e)); this.busy = p; return p }
  show(ask?: Ask): Promise<void> {
    return this.turn(async () => {
      if (this.win && !this.open && this.wasSolid !== this.h.solid()) this.drop()
      if (!this.open) this.ready()
      const w = this.win!
      await Promise.race([this.loaded, new Promise((r) => setTimeout(r, 8000))])
      if (w.isDestroyed()) return
      w.webContents.send('ask', ask ?? { over: true })
      if (this.open) { w.focus(); return }
      this.game = this.h.now()
      this.open = true
      this.settled = false
      this.h.fill(w)
      if (!this.h.wayland) w.setBounds(this.h.area())
      await this.h.front(w)
      // On Linux only a fullscreen window lies over the panels of every desktop, and on Wayland nothing else knows where it is.
      if (this.h.linux) w.setFullScreen(true)
      else { w.setBounds(this.h.area()); w.moveTop() }
      setTimeout(() => { this.settled = true }, 700)
      this.h.changed()
    })
  }
  /** `back`: the game gets the keyboard and the controller again. */
  hide(back = true): Promise<void> {
    return this.turn(async () => {
      const w = this.win
      if (!this.open || !w || w.isDestroyed()) return
      this.open = false
      w.hide()
      if (this.h.linux) w.setFullScreen(false)
      if (back && this.game) await this.h.back(this.game)
      this.h.focused(w, false)
      this.h.changed()
    })
  }
  drop() { const w = this.win; this.win = null; this.open = false; if (w && !w.isDestroyed()) w.destroy() }
  get alive() { return !!this.win && !this.win.isDestroyed() }
  send(channel: string, ...x: unknown[]) { if (this.alive) this.win!.webContents.send(channel, ...x) }
}

/**
 * The button in the middle of the controller: a short press. Held for longer it turns off many controllers. With Steam open there is a
 * second controller that mirrors the first one, so two presses at the same time are one.
 */
export class Guide {
  private down = new Map<number, number>()
  private last = 0
  constructor(private pressed: () => void, private most = 700) {}
  see(s: PadState, now = Date.now()) {
    const is = !!(s[1] & (1 << BTN.guide)), at = this.down.get(s[0])
    if (is) { if (at === undefined) this.down.set(s[0], now); return }
    if (at === undefined) return
    this.down.delete(s[0])
    if (now - at > this.most || now - this.last < 450) return
    this.last = now
    this.pressed()
  }
  gone(there: (id: number) => boolean) { for (const id of this.down.keys()) if (!there(id)) this.down.delete(id) }
}
export const quitKeys = () => { if (app.isReady()) globalShortcut.unregisterAll() }
