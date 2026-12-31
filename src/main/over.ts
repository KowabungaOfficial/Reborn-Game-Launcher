import { app, BrowserWindow, globalShortcut, ipcMain, Menu, protocol, screen, type Rectangle, type WebFrameMain } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { METHODS } from '../shared/methods'
import type { PadState } from '../shared/pad'
import { BTN } from '../shared/pad'
import type { Ask } from '../shared/types'
import { cleanEnv } from './env'

/** The page over the game, wherever it lives. */
export interface Pane {
  readonly alive: boolean
  readonly focused: boolean
  loaded(): Promise<unknown>
  show(): Promise<void>
  hide(): void
  focus(): void
  send(channel: string, ...x: unknown[]): void
  /** Is this the page that asks? */
  owns(f: WebFrameMain | null): boolean
  destroy(): void
}
export interface PaneEvents { focus(on: boolean): void; /** Alt+F4, or its program ended. */ close(): void }
export interface Picture { status: number; type?: string; data?: Uint8Array }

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
  /** What the page in another process asks for. */
  call(method: string, args: unknown[]): Promise<{ value?: unknown; error?: string }>
  picture(url: string): Promise<Picture>
  /** Sends everything that the page needs, before it is seen. */
  fill(p: Pane): void
  focused(p: Pane, on: boolean): void
  changed(): void
}

/** The shortcut on the keyboard. Other launchers use Shift with Tab and the first keys of the row. */
export const OVER_KEY = 'Shift+F8'

function overWindow(area: Rectangle, linux: boolean): BrowserWindow {
  const w = new BrowserWindow({
    ...area, show: false, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, resizable: linux, movable: false, minimizable: false, maximizable: false, fullscreenable: linux, skipTaskbar: true, title: 'Reborn Game Launcher', roundedCorners: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  })
  w.setAlwaysOnTop(true, 'screen-saver')
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  w.webContents.on('will-navigate', (e) => e.preventDefault())
  return w
}
const load = (w: BrowserWindow, solid: boolean) => w.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), { query: { over: '1', ...(solid ? { solid: '1' } : {}) } }).catch(() => {})

/** A window of the launcher itself. */
class Near implements Pane {
  private w: BrowserWindow
  private ready: Promise<unknown>
  constructor(private h: OverHost, solid: boolean, on: PaneEvents) {
    const w = this.w = overWindow(h.area(), h.linux)
    w.on('focus', () => on.focus(true))
    w.on('blur', () => on.focus(false))
    // Alt+F4 closes what lies on top, and nothing else.
    w.on('close', (e) => { e.preventDefault(); on.close() })
    w.webContents.on('render-process-gone', () => { w.destroy(); on.close() })
    this.ready = load(w, solid)
  }
  get alive() { return !this.w.isDestroyed() }
  get focused() { return this.alive && this.w.isFocused() }
  loaded() { return this.ready }
  async show() {
    this.w.setBounds(this.h.area())
    await this.h.front(this.w)
    // On Linux only a fullscreen window lies over the panels of every desktop. Made as one, it would be there at once.
    if (this.h.linux) this.w.setFullScreen(true); else { this.w.setBounds(this.h.area()); this.w.moveTop() }
  }
  hide() { if (!this.alive) return; this.w.hide(); if (this.h.linux) this.w.setFullScreen(false) }
  focus() { if (this.alive) this.w.focus() }
  send(channel: string, ...x: unknown[]) { if (this.alive) this.w.webContents.send(channel, ...x) }
  owns(f: WebFrameMain | null) { return this.alive && !!f && f === this.w.webContents.mainFrame }
  destroy() { if (this.alive) this.w.destroy() }
}

type Down = { do: 'show' | 'hide' | 'focus' } | { do: 'send'; channel: string; x: unknown[] } | { do: 'answer'; id: number; value?: unknown; error?: string } | { do: 'picture'; id: number; status: number; type?: string; data?: string }
type Up = { is: 'ready' | 'focus' | 'blur' | 'close' } | { is: 'call'; id: number; method: string; args: unknown[] } | { is: 'picture'; id: number; url: string }

/**
 * On Wayland no program can put a window over another one, and see-through windows aren't allowed to fill the screen. Through X11, which
 * every desktop there still speaks, both work. So a second process shows the page, and asks this one for everything.
 */
class Far implements Pane {
  private child: ChildProcess
  private ready: Promise<unknown>
  focused = false
  constructor(private h: OverHost, on: PaneEvents) {
    const c = this.child = spawn(process.execPath, [...(app.isPackaged ? [] : [app.getAppPath()]), '--show-over', '--ozone-platform=x11', ...process.argv.filter((a) => a === '--no-sandbox')], { env: cleanEnv(), stdio: ['pipe', 'pipe', 'ignore'] })
    c.on('error', () => on.close())
    c.on('exit', () => { this.focused = false; on.close() })
    c.stdin!.on('error', () => {})
    this.ready = new Promise<void>((ok) => {
      createInterface({ input: c.stdout! }).on('line', (l) => {
        let m: Up
        try { m = JSON.parse(l); if (!m?.is) return } catch { return }
        if (m.is === 'ready') ok()
        else if (m.is === 'focus' || m.is === 'blur') { this.focused = m.is === 'focus'; on.focus(this.focused) } else if (m.is === 'close') on.close()
        else if (m.is === 'call') { const { id } = m; void this.h.call(m.method, m.args).then((r) => this.say({ do: 'answer', id, ...r })) } else if (m.is === 'picture') { const { id } = m; void this.h.picture(m.url).catch((): Picture => ({ status: 500 })).then((p) => this.say({ do: 'picture', id, status: p.status, type: p.type, data: p.data && Buffer.from(p.data).toString('base64') })) }
      })
    })
  }
  private say(m: Down) { if (this.alive && this.child.stdin!.writable) this.child.stdin!.write(`${JSON.stringify(m)}\n`) }
  get alive() { return this.child.exitCode === null && this.child.signalCode === null && !this.child.killed }
  loaded() { return this.ready }
  async show() { this.say({ do: 'show' }) }
  hide() { this.focused = false; this.say({ do: 'hide' }) }
  focus() { this.say({ do: 'focus' }) }
  send(channel: string, ...x: unknown[]) { this.say({ do: 'send', channel, x }) }
  owns() { return false }
  destroy() { this.child.stdin?.end(); const c = this.child; setTimeout(() => { if (c.exitCode === null) c.kill() }, 2000).unref() }
}

/** The second process on Wayland. It ends with the first one, or with the game. */
export async function serveOver() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'rgl-over-'))
  app.setPath('userData', dir)
  app.on('window-all-closed', () => {})
  protocol.registerSchemesAsPrivileged([{ scheme: 'art', privileges: { standard: true, secure: true } }])
  const say = (m: Up) => process.stdout.write(`${JSON.stringify(m)}\n`), waiting = new Map<number, (x: any) => void>(), early: Down[] = []
  let w: BrowserWindow | undefined, last = 0
  const bye = () => { rmSync(dir, { recursive: true, force: true }); app.exit(0) }
  const take = (m: Down) => {
    if (!w) { early.push(m); return }
    if (m.do === 'show') { w.setBounds(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds); w.show(); w.focus() } else if (m.do === 'hide') w.hide(); else if (m.do === 'focus') w.focus(); else if (m.do === 'send') w.webContents.send(m.channel, ...m.x)
    else if (m.do === 'answer' || m.do === 'picture') { waiting.get(m.id)?.(m); waiting.delete(m.id) }
  }
  createInterface({ input: process.stdin }).on('line', (l) => { try { take(JSON.parse(l)) } catch { /* not for us */ } }).on('close', bye)
  await app.whenReady()
  Menu.setApplicationMenu(null)
  protocol.handle('art', (req) => new Promise<Response>((ok) => { waiting.set(++last, (p: Extract<Down, { do: 'picture' }>) => ok(new Response(p.data ? Buffer.from(p.data, 'base64') : '', { status: p.status, headers: p.type ? { 'Content-Type': p.type, 'Cache-Control': 'max-age=86400' } : {} }))); say({ is: 'picture', id: last, url: req.url }) }))
  for (const method of METHODS) ipcMain.handle(`api:${method}`, (_e, ...args) => new Promise((ok) => { waiting.set(++last, ({ value, error }) => ok(error === undefined ? { value } : { error })); say({ is: 'call', id: last, method, args }) }))
  w = overWindow(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds, true)
  w.on('focus', () => say({ is: 'focus' }))
  w.on('blur', () => say({ is: 'blur' }))
  w.on('close', (e) => { e.preventDefault(); say({ is: 'close' }) })
  w.webContents.on('render-process-gone', bye)
  await load(w, false)
  early.splice(0).forEach(take)
  say({ is: 'ready' })
}

/** The launcher over a running game: a second page that fills the screen and lets the game shine through. */
export class Over {
  pane: Pane | null = null
  open = false
  private game = 0
  private busy: Promise<void> = Promise.resolve()
  private keys = false
  private solid = false
  private settled = false
  constructor(private h: OverHost) {}
  /** Wayland without X11, which is rare. */
  private get bare() { return this.h.wayland && !process.env.DISPLAY }

  /** Made while the game starts, so that it is there at once later. */
  ready() {
    if (this.pane?.alive) return
    const on: PaneEvents = {
      focus: (v) => { if (this.pane !== p) return; this.h.focused(p, v); if (!v && this.open && this.settled) this.lost(p) },
      close: () => { if (this.pane !== p) return; if (p.alive) void this.hide(); else { this.pane = null; const was = this.open; this.open = false; if (was) { this.h.focused(p, false); this.h.changed() } } },
    }
    this.solid = this.h.solid()
    const p: Pane = this.pane = this.h.wayland && !this.bare ? new Far(this.h, on) : new Near(this.h, this.solid, on)
  }
  /** Another window came to the front, such as a chat program or the desktop. The overlay doesn't stay on top of that. */
  private lost(p: Pane) { setTimeout(() => { if (this.open && this.settled && this.pane === p && !p.focused) void this.hide(false) }, 250) }

  /** While a game runs, a key on the keyboard opens it too. Wayland keeps such keys from programs. */
  get hasKey() { return !this.h.wayland }
  shortcut(on: boolean, pressed: () => void) {
    if (on === this.keys || !this.hasKey) return
    if (on) { try { this.keys = globalShortcut.register(OVER_KEY, pressed) } catch { this.keys = false } } else { globalShortcut.unregister(OVER_KEY); this.keys = false }
  }

  private turn(f: () => Promise<void>) { const p = this.busy.then(f, f).catch((e) => console.error('over the game', e instanceof Error ? e.message : e)); this.busy = p; return p }
  show(ask?: Ask): Promise<void> {
    return this.turn(async () => {
      if (!this.open && this.solid !== this.h.solid()) this.drop()
      if (!this.open) this.ready()
      const p = this.pane!
      await Promise.race([p.loaded(), new Promise((r) => setTimeout(r, 8000))])
      if (!p.alive) return
      p.send('ask', ask ?? { over: true })
      if (this.open) { p.focus(); return }
      this.game = this.h.now()
      this.open = true
      this.settled = false
      this.h.fill(p)
      await p.show()
      setTimeout(() => { this.settled = true }, 700)
      this.h.changed()
    })
  }
  /** `back`: the game gets the keyboard and the controller again. */
  hide(back = true): Promise<void> {
    return this.turn(async () => {
      const p = this.pane
      if (!this.open || !p) return
      this.open = false
      p.hide()
      if (back && this.game) await this.h.back(this.game)
      this.h.focused(p, false)
      if (this.bare) this.drop()
      this.h.changed()
    })
  }
  drop() { const p = this.pane; this.pane = null; this.open = false; p?.destroy() }
  get alive() { return !!this.pane?.alive }
  get focused() { return !!this.pane?.focused }
  send(channel: string, ...x: unknown[]) { this.pane?.send(channel, ...x) }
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
