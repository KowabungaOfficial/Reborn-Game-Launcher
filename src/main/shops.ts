import { app, BrowserWindow, clipboard, Menu, session, type DownloadItem, type Session, type WebContents } from 'electron'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { pageGame, SHOPS, shopById } from '../shared/shops'
import type { FetchView, Game, ShopLook, StoreId } from '../shared/types'
import { normTitle } from '../shared/util'
import { ARCHIVE } from './archives'
import type { Library } from './library'
import { PAGES } from './online/chat'
import { plainAgent } from './online/window'
import type { Stage } from './stage'

const WEB = /^https?:\/\//i
/** Links that a store's page may hand to an app on this PC. */
const APPS = /^(steam|uplay|battlenet|com\.epicgames\.launcher|goggalaxy|origin2?|link2ea|itch|ms-windows-store|msxbox|xbox|mailto):/i
/** What the launcher can install itself after it was downloaded from a page. */
const SETUP = /\.(exe|msi|sh)$/i

export interface ShopHost {
  library: Library
  window(): BrowserWindow | null
  /** A page asked for a game that is in the library: the launcher takes over. */
  get(game: string): void
  /** Something was downloaded that the launcher can install. */
  installer(file: string): Promise<void>
  fullscreen(): void
  /** In fullscreen there is no room for a second window: it gets a place in the launcher's. */
  stage(): Stage | undefined
  open(url: string): Promise<void>
  toast(kind: 'info' | 'good' | 'bad', text: string): void
  changed(): void
}

/** The stores' own pages, shown inside the launcher. They run apart from it, like in a browser, and can't reach the launcher. */
export class Shops {
  private known = new Set([...SHOPS.map((s) => s.partition), ...Object.values(PAGES).map((p) => p.partition)])
  private ready = new WeakSet<Session>()
  private pages = new WeakSet<WebContents>()
  private items = new Map<string, { view: FetchView; item: DownloadItem }>()
  private next = 1
  private current: WebContents | null = null
  private linked = 0
  constructor(private h: ShopHost) {}

  /** Only the stores' pages may be shown this way, and without any special rights. */
  watch(w: BrowserWindow) {
    w.webContents.on('will-attach-webview', (e, prefs, params) => {
      delete prefs.preload
      Object.assign(prefs, { nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, spellcheck: false, plugins: false, webviewTag: false })
      const p = params.partition
      if (!p || !this.known.has(p) || !/^https:\/\//i.test(params.src ?? '')) { e.preventDefault(); return }
      this.prepare(session.fromPartition(p))
    })
    w.webContents.on('did-attach-webview', (_e, page) => this.page(w, page))
    // The back and forward keys of a mouse.
    w.on('app-command', (_e, c) => { const h = this.current && !this.current.isDestroyed() ? this.current.navigationHistory : null; if (c === 'browser-backward' && h?.canGoBack()) h.goBack(); if (c === 'browser-forward' && h?.canGoForward()) h.goForward() })
  }

  private prepare(ses: Session) {
    const agent = plainAgent(ses.getUserAgent())
    if (ses.getUserAgent() !== agent) ses.setUserAgent(agent)
    // Signing in somewhere sets its own, stricter rules, so these are set every time.
    ses.setPermissionRequestHandler((wc, kind, ok, d) => {
      if (kind === 'openExternal' && 'externalURL' in d && d.externalURL && wc && this.pages.has(wc)) { ok(false); this.link(d.externalURL); return }
      ok(kind === 'fullscreen' || kind === 'clipboard-sanitized-write')
    })
    if (this.ready.has(ses)) return
    this.ready.add(ses)
    ses.on('will-download', (_e, item, wc) => { if (wc && this.pages.has(wc)) this.fetch(item) })
  }

  private page(w: BrowserWindow, page: WebContents) {
    this.pages.add(page)
    this.current = page
    page.once('destroyed', () => { if (this.current === page) this.current = null })
    page.setWindowOpenHandler(({ url, disposition, features }) => {
      // Payments and "sign in with" need a small window that can talk to the page. Everything else opens in the same place.
      if ((disposition === 'new-window' || features) && (WEB.test(url) || url === 'about:blank')) { const stage = this.h.stage(); if (stage) return { action: 'allow', createWindow: (o) => { const c = stage.adopt('this page', o); this.pages.add(c); return c }, overrideBrowserWindowOptions: { webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false } } }; return { action: 'allow', overrideBrowserWindowOptions: { parent: w, width: 620, height: 780, autoHideMenuBar: true, backgroundColor: '#ffffff', webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false } } } }
      if (WEB.test(url)) setImmediate(() => void page.loadURL(url).catch(() => {}))
      else if (APPS.test(url)) this.link(url)
      return { action: 'deny' }
    })
    page.on('did-create-window', (child) => { child.setMenu(null); this.pages.add(child.webContents); child.webContents.setWindowOpenHandler(({ url }) => { if (WEB.test(url)) setImmediate(() => void child.webContents.loadURL(url).catch(() => {})); return { action: 'deny' } }) })
    page.on('will-frame-navigate', (e) => { if (!WEB.test(e.url) && !/^(about:|blob:|data:)/i.test(e.url)) { e.preventDefault(); if (e.isMainFrame) this.link(e.url) } })
    const h = page.navigationHistory
    page.on('before-input-event', (e, i) => {
      if (i.type !== 'keyDown') return
      const alone = !i.control && !i.shift && !i.meta
      if (i.key === 'F11') { e.preventDefault(); this.h.fullscreen() }
      else if (i.alt && alone && i.key === 'ArrowLeft') { e.preventDefault(); if (h.canGoBack()) h.goBack() }
      else if (i.alt && alone && i.key === 'ArrowRight') { e.preventDefault(); if (h.canGoForward()) h.goForward() }
      else if (i.key === 'F5' || ((i.control || i.meta) && i.key.toLowerCase() === 'r')) { e.preventDefault(); page.reload() }
    })
    page.on('context-menu', (_e, c) => {
      const items: Electron.MenuItemConstructorOptions[] = []
      if (c.isEditable) items.push({ label: 'Cut', role: 'cut', enabled: c.editFlags.canCut }, { label: 'Copy', role: 'copy', enabled: c.editFlags.canCopy }, { label: 'Paste', role: 'paste', enabled: c.editFlags.canPaste })
      else if (c.selectionText.trim()) items.push({ label: 'Copy', role: 'copy' })
      if (WEB.test(c.linkURL)) items.push({ label: 'Copy the link', click: () => clipboard.writeText(c.linkURL) }, { label: 'Open the link in your browser', click: () => void this.h.open(c.linkURL).catch(() => {}) })
      if (items.length) Menu.buildFromTemplate(items).popup({ window: w })
    })
  }

  /** A link such as steam://install/440: the launcher does it itself when it can. */
  private link(url: string) {
    if (!APPS.test(url) || Date.now() - this.linked < 1500) return
    this.linked = Date.now()
    const steam = /^steam:\/\/(?:install|run|rungameid|launch|store|nav\/games\/details)\/(\d+)/i.exec(url), g = steam && this.h.library.games.get(`steam:${steam[1]}`)
    if (g) { this.h.get(g.id); return }
    void this.h.open(url).catch(() => this.h.toast('info', 'The app for this link isn’t on this PC.'))
  }

  // ------------------------------------------------------------ files from the pages

  private fetch(item: DownloadItem) {
    const dir = app.getPath('downloads'), { name, ext } = path.parse(item.getFilename().replace(/[<>:"/\\|?*\0-\x1f]/g, '_') || 'download'), id = `f${this.next++}`
    let file = path.join(dir, name + ext)
    for (let n = 2; existsSync(file) || [...this.items.values()].some((x) => x.view.file === file); n++) file = path.join(dir, `${name} (${n})${ext}`)
    item.setSavePath(file)
    const view: FetchView = { id, name: path.basename(file), file, state: 'running', got: 0, total: item.getTotalBytes() || undefined }
    this.items.set(id, { view, item })
    this.h.changed()
    item.on('updated', (_e, state) => { view.got = item.getReceivedBytes(); view.total = item.getTotalBytes() || undefined; view.state = state === 'interrupted' ? 'failed' : 'running'; this.h.changed() })
    item.once('done', (_e, state) => {
      view.got = item.getReceivedBytes()
      view.state = state === 'completed' ? 'done' : 'failed'
      if (state === 'cancelled') this.items.delete(id)
      this.h.changed()
      if (state !== 'completed') return
      if (ARCHIVE.test(file) || SETUP.test(file)) void this.h.installer(file).catch(() => {})
      else this.h.toast('good', `${view.name} is in your Downloads folder.`)
    })
  }
  views(): FetchView[] { return [...this.items.values()].map((x) => ({ ...x.view })) }
  act(id: string) { const x = this.items.get(id); if (!x) return; if (x.view.state === 'running') x.item.cancel(); this.items.delete(id); this.h.changed() }
  /** Closing the launcher now would lose these. */
  get busy() { return [...this.items.values()].some((x) => x.view.state === 'running') }

  // ------------------------------------------------------------ the game on a page

  look(shop: StoreId, url: string): ShopLook | null {
    if (!shopById(shop)) return null
    const on = pageGame(shop, url)
    if (!on) return null
    const mine = [...this.h.library.games.values()].filter((g) => !g.emu && (!g.missing || g.owned)), want = on.slug && normTitle(on.slug)
    const same = (g: Game) => (!!want && normTitle(g.title) === want) || (!!on.slug && !!g.ids?.includes(on.slug))
    const from = (g: Game) => g.source === shop || (shop === 'gog' && g.source === 'gog-offline') || (shop === 'ea' && g.source === 'origin')
    const g = (on.ref && mine.find((x) => from(x) && x.sourceId === on.ref)) || mine.find((x) => from(x) && same(x)) || mine.filter(same).sort((a, b) => Number(!!a.missing) - Number(!!b.missing))[0]
    if (g) return { game: g.id, here: from(g) }
    return shop === 'gamejolt' && on.ref ? { take: on.ref } : shop === 'itch' && on.slug ? { take: url.split(/[?#]/)[0]! } : null
  }
}
