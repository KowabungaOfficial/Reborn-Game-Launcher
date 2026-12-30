import { BrowserWindow, session } from 'electron'
import type { Page, Stage } from '../stage'
import type { SignInPage } from './types'

/** Stores turn away browsers with unknown names, so the window goes by what it is: Chromium. */
export const plainAgent = (ua: string) => ua.replace(/\s(?:Electron|reborn-game-launcher|RebornGameLauncher|Reborn[^/]*)\/[\d.]+/gi, '')

let open: Page | null = null

/** A window next to the launcher, for a launcher that is a window itself. */
function ownWindow(parent: BrowserWindow | null, store: string, webPreferences: Electron.WebPreferences): Page {
  const w = new BrowserWindow({ parent: parent && !parent.isFullScreen() ? parent : undefined, width: 520, height: 760, minWidth: 400, minHeight: 500, title: `Sign in to ${store}`, backgroundColor: '#ffffff', autoHideMenuBar: true, minimizable: false, webPreferences })
  w.setMenu(null)
  w.on('page-title-updated', (e) => e.preventDefault())
  return { web: w.webContents, gone: () => w.isDestroyed(), close: () => { if (!w.isDestroyed()) w.close() }, closed: (f) => { w.on('closed', f) }, name: (host) => { if (!w.isDestroyed()) w.setTitle(`${host} – sign in to ${store}`) } }
}

/**
 * The store's own sign-in page, in a window of its own or, in fullscreen, in the launcher's window. The launcher never sees what is typed there:
 * it only waits for the page that the store shows afterwards. The title always says which site it is.
 */
export function askSignIn(parent: BrowserWindow | null, p: SignInPage, stage?: Stage): Promise<string> {
  open?.close()
  const ses = session.fromPartition(p.partition)
  ses.setUserAgent(p.agent ?? plainAgent(ses.getUserAgent()))
  ses.setPermissionRequestHandler((_w, _k, cb) => cb(false))
  const prefs = { partition: p.partition, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false }
  const w = stage ? stage.open(p.store, { webPreferences: prefs }) : ownWindow(parent, p.store, prefs), web = w.web
  open = w
  return new Promise<string>((ok, no) => {
    let over = false, twice = false
    const end = (v: string) => { if (over) return; over = true; ok(v); setImmediate(() => w.close()) }
    const name = () => { try { w.name(new URL(web.getURL()).host) } catch { /* no page yet */ } }
    const page = () => web.executeJavaScript('document.documentElement.outerHTML', false).then(String)
    const read = (keys: string[]) => web.executeJavaScript(`Object.fromEntries(${JSON.stringify(keys)}.map((k) => [k, localStorage.getItem(k)]))`, false)
    const look = async (url: string, loaded: boolean) => {
      if (over || w.gone()) return
      try { const v = await p.found(url, loaded ? page : async () => '', loaded ? read : async () => ({})); if (v) return end(v) } catch { /* the page went away: the next one is looked at too */ }
      const to = loaded && !over && !w.gone() ? p.again?.(url) : undefined
      if (!to) return
      if (!twice) { twice = true; void web.loadURL(to).catch(() => {}); return }
      over = true
      no(new Error(`${p.store} didn’t hand over the sign-in. Try again in a moment.`))
      w.close()
    }
    for (const e of ['will-redirect', 'did-redirect-navigation', 'did-navigate', 'did-navigate-in-page'] as const) web.on(e as 'did-navigate', (d: any, u?: string) => { name(); void look(typeof u === 'string' ? u : d.url, false) })
    for (const e of ['dom-ready', 'did-finish-load'] as const) web.on(e as 'dom-ready', () => { name(); void look(web.getURL(), true) })
    web.on('did-fail-load', (_e, code, _text, _url, main) => { if (main && code !== -3 && !over) { over = true; no(new Error(`${p.store}’s sign-in page can’t be reached right now.`)); w.close() } })
    // "Sign in with Google" and the like open a second window.
    web.setWindowOpenHandler(({ url }) => (/^https:\/\//.test(url) || url === 'about:blank' ? { action: 'allow', ...(stage ? { createWindow: (o) => stage.adopt(p.store, o) } : {}), overrideBrowserWindowOptions: { ...(stage ? {} : { parent: BrowserWindow.fromWebContents(web) ?? undefined }), width: 520, height: 720, autoHideMenuBar: true, webPreferences: prefs } } : { action: 'deny' }))
    const beat = p.every ? setInterval(() => { if (!w.gone() && !web.isLoading()) void look(web.getURL(), true) }, p.every) : undefined
    w.closed(() => { clearInterval(beat); if (open === w) open = null; if (!over) { over = true; no(new Error('closed')) } })
    void web.loadURL(p.url).catch(() => {})
  })
}

/** Signing out also forgets the store's cookies. */
export async function forgetSignIn(partition: string) { await session.fromPartition(partition).clearStorageData() }

/** Some stores only remember a sign-in until the browser is closed. The launcher keeps it until the person signs out. */
export async function keepSignIn(partition: string) {
  const jar = session.fromPartition(partition).cookies, until = Date.now() / 1000 + 180 * 24 * 3600
  for (const c of await jar.get({ session: true })) {
    const host = c.domain!.replace(/^\./, '')
    await jar.set({ url: `http${c.secure ? 's' : ''}://${host}${c.path ?? '/'}`, name: c.name, value: c.value, domain: c.hostOnly ? undefined : c.domain, path: c.path, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite, expirationDate: until }).catch(() => {})
  }
  await jar.flushStore()
}
