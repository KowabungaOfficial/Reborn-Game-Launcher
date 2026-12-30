import { BrowserWindow, session } from 'electron'
import type { SignInPage } from './types'

/** Stores turn away browsers with unknown names, so the window goes by what it is: Chromium. */
export const plainAgent = (ua: string) => ua.replace(/\s(?:Electron|reborn-game-launcher|RebornGameLauncher|Reborn[^/]*)\/[\d.]+/gi, '')

let open: BrowserWindow | null = null

/**
 * The store's own sign-in page, in a window of its own. The launcher never sees what is typed there:
 * it only waits for the page that the store shows afterwards. The title always says which site it is.
 */
export function askSignIn(parent: BrowserWindow | null, p: SignInPage): Promise<string> {
  open?.close()
  const ses = session.fromPartition(p.partition)
  ses.setUserAgent(p.agent ?? plainAgent(ses.getUserAgent()))
  ses.setPermissionRequestHandler((_w, _k, cb) => cb(false))
  const prefs = { partition: p.partition, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false }
  const w = new BrowserWindow({ parent: parent && !parent.isFullScreen() ? parent : undefined, width: 520, height: 760, minWidth: 400, minHeight: 500, title: `Sign in to ${p.store}`, backgroundColor: '#ffffff', autoHideMenuBar: true, minimizable: false, webPreferences: prefs })
  open = w
  w.setMenu(null)
  return new Promise<string>((ok, no) => {
    let over = false
    const end = (v: string) => { if (over) return; over = true; ok(v); setImmediate(() => { if (!w.isDestroyed()) w.close() }) }
    const name = () => { try { w.setTitle(`${new URL(w.webContents.getURL()).host} – sign in to ${p.store}`) } catch { /* no page yet */ } }
    const page = () => w.webContents.executeJavaScript('document.documentElement.outerHTML', false).then(String)
    const read = (keys: string[]) => w.webContents.executeJavaScript(`Object.fromEntries(${JSON.stringify(keys)}.map((k) => [k, localStorage.getItem(k)]))`, false)
    const look = async (url: string, loaded: boolean) => {
      if (over || w.isDestroyed()) return
      try { const v = await p.found(url, loaded ? page : async () => '', loaded ? read : async () => ({})); if (v) end(v) } catch { /* the page went away: the next one is looked at too */ }
    }
    for (const e of ['will-redirect', 'did-redirect-navigation', 'did-navigate', 'did-navigate-in-page'] as const) w.webContents.on(e as 'did-navigate', (d: any, u?: string) => { name(); void look(typeof u === 'string' ? u : d.url, false) })
    for (const e of ['dom-ready', 'did-finish-load'] as const) w.webContents.on(e as 'dom-ready', () => { name(); void look(w.webContents.getURL(), true) })
    w.webContents.on('did-fail-load', (_e, code, _text, _url, main) => { if (main && code !== -3 && !over) { over = true; no(new Error(`${p.store}’s sign-in page can’t be reached right now.`)); if (!w.isDestroyed()) w.close() } })
    w.on('page-title-updated', (e) => { e.preventDefault(); name() })
    // "Sign in with Google" and the like open a second window.
    w.webContents.setWindowOpenHandler(({ url }) => (/^https:\/\//.test(url) || url === 'about:blank' ? { action: 'allow', overrideBrowserWindowOptions: { parent: w, width: 520, height: 720, autoHideMenuBar: true, webPreferences: prefs } } : { action: 'deny' }))
    w.on('closed', () => { if (open === w) open = null; if (!over) { over = true; no(new Error('closed')) } })
    void w.loadURL(p.url).catch(() => {})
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
