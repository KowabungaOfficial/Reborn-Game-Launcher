import { app, BrowserWindow, ipcMain, Menu, screen, type IpcMainEvent, type Rectangle } from 'electron'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import type { Card, CardLook } from '../shared/card'
import { cleanEnv } from './env'

const W = 560, H = 148

/** Where the window goes on a screen. */
export function cardBounds(area: Rectangle, place: CardLook['place']): Rectangle & { zoom: number } {
  // Large screens are usually further away.
  const zoom = Math.min(2.2, Math.max(1, Math.min(area.width / 1920, area.height / 1080))), width = Math.min(area.width, Math.round(W * zoom)), height = Math.round(H * zoom), edge = Math.round(area.height * 0.03)
  return {
    zoom, width, height,
    x: Math.round(place.endsWith('right') ? area.x + area.width - width - edge / 2 : area.x + (area.width - width) / 2),
    y: Math.round(place.startsWith('top') ? area.y + edge / 2 : area.y + area.height - height - edge * 1.6),
  }
}

export const together = (all: Card[]): Card => ({ name: all.every((c) => c.game === all[0]!.game) ? all[0]!.game : 'In several games', game: all[0]!.game, id: all[0]!.id, count: all.reduce((n, c) => n + (c.count ?? 1), 0), points: all.reduce((n, c) => n + (c.points ?? 0), 0) || undefined, sound: all[0]!.sound })

interface X11 { XOpenDisplay(name: null): unknown; XDefaultScreen(d: unknown): number; XInternAtom(d: unknown, name: string, only: number): number | bigint; XGetSelectionOwner(d: unknown, atom: number | bigint): number | bigint; XCloseDisplay(d: unknown): number }
let x11: X11 | undefined
/** X11: is anybody drawing see-through windows right now? Some desktops stop doing that while a game fills the screen, and then what should be see-through is black. */
export function seeThrough(koffiFile: string): boolean {
  try {
    if (!x11) {
      const lib = require(koffiFile).load('libX11.so.6')
      x11 = { XOpenDisplay: lib.func('void *XOpenDisplay(const char *name)'), XDefaultScreen: lib.func('int XDefaultScreen(void *d)'), XInternAtom: lib.func('unsigned long XInternAtom(void *d, const char *name, int only)'), XGetSelectionOwner: lib.func('unsigned long XGetSelectionOwner(void *d, unsigned long atom)'), XCloseDisplay: lib.func('int XCloseDisplay(void *d)') }
    }
    const d = x11.XOpenDisplay(null)
    if (!d) return true
    const owner = Number(x11.XGetSelectionOwner(d, x11.XInternAtom(d, `_NET_WM_CM_S${x11.XDefaultScreen(d)}`, 0)))
    x11.XCloseDisplay(d)
    return owner !== 0
  } catch { return true }
}

/** A shape with round ends, line by line. */
export const pill = (r: Rectangle): Rectangle[] => Array.from({ length: r.height }, (_, i) => { const h = r.height / 2, cut = Math.round(h - Math.sqrt(Math.max(0, h * h - (h - i - 0.5) ** 2))); return { x: r.x + cut, y: r.y + i, width: r.width - 2 * cut, height: 1 } })

/** What happens to a card: it is there, it was clicked, it is gone. */
export type CardEvent = (what: 'here' | 'click' | 'gone', card: Pick<Card, 'id'>) => void

/** Shows unlocked achievements one after the other in a window over everything. It never takes the keyboard, and the mouse only on the card itself. */
export class CardWindow {
  private queue: { card: Card; look: CardLook }[] = []
  private going = false
  /** `on`: the screen that the game is on. `gamescope`: Steam's session, which has a place of its own for such windows. `solid`: nothing can be see-through right now. */
  constructor(private o: { on?(): Rectangle | undefined; gamescope?: boolean; solid?(): boolean; event?: CardEvent } = {}) {}

  show(card: Card, look: CardLook) { if (this.queue.length < 20) this.queue.push({ card, look }); if (!this.going) void this.run() }
  get busy() { return this.going }
  /** The person has seen it. */
  dismiss() { this.heard?.('away') }

  private async run() {
    this.going = true
    let win: BrowserWindow | undefined, made = ''
    try {
      for (let x = this.queue.shift(); x; x = this.queue.shift()) {
        const area = this.o.on?.() ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds, solid = !this.o.gamescope && !!this.o.solid?.(), look = JSON.stringify([x.look, area, solid])
        if (look !== made) { if (win && !win.isDestroyed()) win.destroy(); win = await this.open(area, x.look, solid); made = look }
        // Many in a row would take a minute: they come as one.
        if (this.queue.length > 1) x = { ...x, card: together([x.card, ...this.queue.splice(0).map((q) => q.card)]) }
        if (solid) { // the window gets the shape of the card
          const r: Rectangle = await win!.webContents.executeJavaScript(`fit(${JSON.stringify(x.card)})`), z = cardBounds(area, x.look.place).zoom
          win!.setShape(pill({ x: Math.round(r.x * z), y: Math.round(r.y * z), width: Math.round(r.width * z), height: Math.round(r.height * z) }))
          this.front(win!, area, x.look)
        }
        const w = win!, card = x.card, zoom = cardBounds(area, x.look.place).zoom, clicked = new Promise<boolean>((ok) => { this.heard = (what, r) => {
          if (what === 'click' || what === 'away') ok(what === 'click')
          else if (what === 'over' && process.platform === 'win32') w.setIgnoreMouseEvents(!r, { forward: true })
          // Linux can't let clicks through and still see the pointer, so there the window is only as large as the card.
          else if (what === 'spot' && process.platform === 'linux' && !solid && !this.o.gamescope && r && typeof r === 'object') w.setShape([{ x: Math.max(0, Math.round((r.x - 22) * zoom)), y: Math.max(0, Math.round((r.y - 22) * zoom)), width: Math.round((r.width + 44) * zoom), height: Math.round((r.height + 44) * zoom) }])
        } })
        this.o.event?.('here', card)
        await Promise.race([w.webContents.executeJavaScript(`show(${JSON.stringify(card)})`), clicked.then((it) => { if (it) this.o.event?.('click', card); w.destroy(); made = '' }), new Promise((r) => setTimeout(r, 12_000))])
        this.heard = undefined
        this.o.event?.('gone', card)
        if (solid && !w.isDestroyed()) w.hide()
      }
    } catch { this.queue.length = 0 } finally { if (win && !win.isDestroyed()) win.destroy(); this.going = false }
  }

  private heard?: (what: string, r?: boolean | Rectangle) => void
  private front(win: BrowserWindow, area: Rectangle, look: CardLook) {
    const { zoom: _zoom, ...b } = cardBounds(area, look.place)
    win.showInactive()
    if (!this.o.gamescope) win.setBounds(b) // some window managers move new windows
    win.moveTop()
  }

  private async open(area: Rectangle, look: CardLook, solid: boolean): Promise<BrowserWindow> {
    const linux = process.platform === 'linux', full = !!this.o.gamescope, { zoom, ...b } = cardBounds(area, look.place)
    const win = new BrowserWindow({
      ...(full ? area : b), show: false, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      focusable: false, skipTaskbar: true, title: 'Achievement', ...(linux ? { type: 'notification' } : {}),
      webPreferences: { preload: path.join(__dirname, 'card-preload.cjs'), contextIsolation: true, sandbox: true, autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false },
    })
    win.setAlwaysOnTop(true, 'screen-saver')
    // In Steam's session this window covers the whole screen, and clicks belong to the game.
    if (full || !this.o.event) win.setIgnoreMouseEvents(true); else if (!linux) win.setIgnoreMouseEvents(true, { forward: true })
    const hear = (e: IpcMainEvent, what: string, r?: boolean | Rectangle) => { if (!win.isDestroyed() && e.sender === win.webContents) this.heard?.(what, r) }
    ipcMain.on('card', hear)
    win.once('closed', () => ipcMain.removeListener('card', hear))
    if (process.platform !== 'win32') win.setVisibleOnAllWorkspaces(true)
    await win.loadFile(path.join(__dirname, '..', 'renderer', 'card.html'), { query: { look: JSON.stringify(look), ...(full ? { full: '1' } : {}), ...(solid ? { solid: '1' } : {}) } })
    win.webContents.setZoomFactor(full ? Math.max(1, Math.min(area.width / 1280, area.height / 800)) : zoom)
    if (full) await new Promise<void>((ok) => execFile('xprop', ['-id', String(win.getNativeWindowHandle().readUInt32LE(0)), '-f', 'GAMESCOPE_EXTERNAL_OVERLAY', '32c', '-set', 'GAMESCOPE_EXTERNAL_OVERLAY', '1'], () => ok()))
    if (!solid) this.front(win, area, look)
    return win
  }
}

/** On Wayland no program may put a window over others. Through X11, which every desktop there still speaks, it can: so a second, small process shows the cards. */
export class CardHelper {
  private child: ChildProcess | undefined
  constructor(private event?: CardEvent) {}
  show(card: Card, look: CardLook) {
    if (!this.child || this.child.exitCode !== null || !this.child.stdin?.writable) {
      const c = spawn(process.execPath, [...(app.isPackaged ? [] : [app.getAppPath()]), '--show-cards', '--ozone-platform=x11', ...process.argv.filter((a) => a === '--no-sandbox')], { env: cleanEnv(), stdio: ['pipe', 'pipe', 'ignore'] })
      c.on('error', () => {})
      createInterface({ input: c.stdout! }).on('line', (l) => { try { const x = JSON.parse(l); if (['here', 'click', 'gone'].includes(x.card)) this.event?.(x.card, { id: x.id }) } catch { /* something else that Chromium says */ } })
      c.stdin!.on('error', () => {})
      c.unref()
      this.child = c
    }
    this.child.stdin!.write(`${JSON.stringify({ card, look })}\n`)
  }
  dismiss() { if (this.child?.exitCode === null && this.child.stdin?.writable) this.child.stdin.write('{"away":true}\n') }
  close() { this.child?.stdin?.end(); this.child = undefined }
}

/** The second process: one card per line, and it ends when nothing comes any more. */
export async function serveCards() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'rgl-cards-'))
  app.setPath('userData', dir)
  app.on('window-all-closed', () => {})
  const lines: string[] = [], cards = new CardWindow({ event: (what, c) => process.stdout.write(`${JSON.stringify({ card: what, id: c.id })}\n`) })
  let last = Date.now(), ended = false, ready = false
  const take = (l: string) => { try { const x = JSON.parse(l); last = Date.now(); if (x.away) cards.dismiss(); else cards.show(x.card, x.look) } catch { /* not for us */ } }
  createInterface({ input: process.stdin }).on('line', (l) => (ready ? take(l) : lines.push(l))).on('close', () => { ended = true })
  await app.whenReady()
  Menu.setApplicationMenu(null)
  ready = true
  lines.forEach(take)
  setInterval(() => { if (!cards.busy && (ended || Date.now() - last > 60_000)) { rmSync(dir, { recursive: true, force: true }); app.exit(0) } }, 500)
}
