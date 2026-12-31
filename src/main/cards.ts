import { app, BrowserWindow, Menu, screen, type Rectangle } from 'electron'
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

export const together = (all: Card[]): Card => ({ name: all.every((c) => c.game === all[0]!.game) ? all[0]!.game : 'In several games', game: all[0]!.game, count: all.reduce((n, c) => n + (c.count ?? 1), 0), points: all.reduce((n, c) => n + (c.points ?? 0), 0) || undefined, sound: all[0]!.sound })

/** Shows unlocked achievements one after the other in a window over everything, that never takes the keyboard or the mouse. */
export class CardWindow {
  private queue: { card: Card; look: CardLook }[] = []
  private going = false
  /** `on`: the screen that the game is on. `gamescope`: Steam's session, which has a place of its own for such windows. */
  constructor(private o: { on?(): Rectangle | undefined; gamescope?: boolean } = {}) {}

  show(card: Card, look: CardLook) { if (this.queue.length < 20) this.queue.push({ card, look }); if (!this.going) void this.run() }
  get busy() { return this.going }

  private async run() {
    this.going = true
    let win: BrowserWindow | undefined, made = ''
    try {
      for (let x = this.queue.shift(); x; x = this.queue.shift()) {
        const area = this.o.on?.() ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds, look = JSON.stringify([x.look, area])
        if (look !== made) { win?.destroy(); win = await this.open(area, x.look); made = look }
        // Many in a row would take a minute: they come as one.
        if (this.queue.length > 1) x = { ...x, card: together([x.card, ...this.queue.splice(0).map((q) => q.card)]) }
        await Promise.race([win!.webContents.executeJavaScript(`show(${JSON.stringify(x.card)})`), new Promise((r) => setTimeout(r, 12_000))])
      }
    } catch { this.queue.length = 0 } finally { win?.destroy(); this.going = false }
  }

  private async open(area: Rectangle, look: CardLook): Promise<BrowserWindow> {
    const linux = process.platform === 'linux', full = !!this.o.gamescope, { zoom, ...b } = cardBounds(area, look.place)
    const win = new BrowserWindow({
      ...(full ? area : b), show: false, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      focusable: false, skipTaskbar: true, title: 'Achievement', ...(linux ? { type: 'notification' } : {}),
      webPreferences: { contextIsolation: true, sandbox: true, autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false },
    })
    win.setAlwaysOnTop(true, 'screen-saver')
    win.setIgnoreMouseEvents(true)
    if (process.platform !== 'win32') win.setVisibleOnAllWorkspaces(true)
    await win.loadFile(path.join(__dirname, '..', 'renderer', 'card.html'), { query: { look: JSON.stringify(look), ...(full ? { full: '1' } : {}) } })
    win.webContents.setZoomFactor(full ? Math.max(1, Math.min(area.width / 1280, area.height / 800)) : zoom)
    if (full) await new Promise<void>((ok) => execFile('xprop', ['-id', String(win.getNativeWindowHandle().readUInt32LE(0)), '-f', 'GAMESCOPE_EXTERNAL_OVERLAY', '32c', '-set', 'GAMESCOPE_EXTERNAL_OVERLAY', '1'], () => ok()))
    win.showInactive()
    if (!full) win.setBounds(b) // some window managers move new windows
    win.moveTop()
    return win
  }
}

/** On Wayland no program may put a window over others. Through X11, which every desktop there still speaks, it can: so a second, small process shows the cards. */
export class CardHelper {
  private child: ChildProcess | undefined
  show(card: Card, look: CardLook) {
    if (!this.child || this.child.exitCode !== null || !this.child.stdin?.writable) {
      const c = spawn(process.execPath, [...(app.isPackaged ? [] : [app.getAppPath()]), '--show-cards', '--ozone-platform=x11', ...process.argv.filter((a) => a === '--no-sandbox')], { env: cleanEnv(), stdio: ['pipe', 'ignore', 'ignore'] })
      c.on('error', () => {})
      c.stdin!.on('error', () => {})
      c.unref()
      this.child = c
    }
    this.child.stdin!.write(`${JSON.stringify({ card, look })}\n`)
  }
  close() { this.child?.stdin?.end(); this.child = undefined }
}

/** The second process: one card per line, and it ends when nothing comes any more. */
export async function serveCards() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'rgl-cards-'))
  app.setPath('userData', dir)
  app.on('window-all-closed', () => {})
  const lines: string[] = [], cards = new CardWindow()
  let last = Date.now(), ended = false, ready = false
  const take = (l: string) => { try { const x = JSON.parse(l); last = Date.now(); cards.show(x.card, x.look) } catch { /* not for us */ } }
  createInterface({ input: process.stdin }).on('line', (l) => (ready ? take(l) : lines.push(l))).on('close', () => { ended = true })
  await app.whenReady()
  Menu.setApplicationMenu(null)
  ready = true
  lines.forEach(take)
  setInterval(() => { if (!cards.busy && (ended || Date.now() - last > 60_000)) { rmSync(dir, { recursive: true, force: true }); app.exit(0) } }, 500)
}
