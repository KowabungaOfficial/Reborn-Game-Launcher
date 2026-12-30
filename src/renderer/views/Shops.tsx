import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { ShopLook, StoreId } from '../../shared/types'
import { SHOPS, shopById, type Shop } from '../../shared/shops'
import { api, fromName, useUi } from '../lib'
import { ItchForm } from '../parts/accounts'
import { downloadOf, progressLine } from '../parts/downloads'
import { Icon, IconButton, Select } from '../parts/bits'

/** The part of Electron's page element that is used here. */
export interface PageView extends HTMLElement {
  src: string
  loadURL(url: string): Promise<void>
  getURL(): string
  canGoBack(): boolean
  canGoForward(): boolean
  goBack(): void
  goForward(): void
  reload(): void
  stop(): void
  sendInputEvent(e: object): Promise<void>
  insertText(text: string): Promise<void>
  focus(): void
}
export interface PageState { url: string; title: string; loading: boolean; back: boolean; forward: boolean; error?: string }

// Going away and coming back shows the same page of the same store again.
const left = new Map<StoreId, string>()
const lastShop = (): StoreId => { const v = localStorage.getItem('shop'); return v && shopById(v) ? (v as StoreId) : 'steam' }
export function useShop(first?: StoreId): [Shop, (id: StoreId) => void] {
  const [id, set] = useState<StoreId>(() => (first && shopById(first) ? first : lastShop()))
  useEffect(() => { localStorage.setItem('shop', id) }, [id])
  return [shopById(id)!, set]
}

/** One store's page. It is a browser of its own, apart from the launcher. */
export function usePage(shop: Shop, box: RefObject<HTMLDivElement | null>, start?: string) {
  const blank: PageState = { url: start ?? left.get(shop.id) ?? shop.home, title: '', loading: true, back: false, forward: false }
  const [state, setState] = useState(blank), [again, setAgain] = useState(0), view = useRef<PageView>(null)
  useEffect(() => {
    const w = document.createElement('webview') as unknown as PageView, first = start ?? left.get(shop.id) ?? shop.home
    let ready = false, moved = false
    setState({ ...blank, url: first })
    w.setAttribute('partition', shop.partition)
    w.setAttribute('allowpopups', 'true')
    w.setAttribute('src', first)
    const now = (more: Partial<PageState>) => setState((s) => ({ ...s, ...(ready ? { url: w.getURL() || s.url, back: w.canGoBack(), forward: w.canGoForward() } : {}), ...more }))
    const on = (name: string, f: (e: any) => void) => w.addEventListener(name, f)
    on('dom-ready', () => { ready = true; now({}) })
    on('did-start-loading', () => now({ loading: true }))
    on('did-stop-loading', () => now({ loading: false }))
    on('page-title-updated', (e) => now({ title: e.title }))
    on('did-navigate', (e) => { moved = moved || e.url !== first; if (/^https?:/.test(e.url) && shopById(shop.id)) left.set(shop.id, e.url); now({ error: undefined, url: e.url }) })
    on('did-navigate-in-page', (e) => { if (e.isMainFrame) { moved = true; if (shopById(shop.id)) left.set(shop.id, e.url); now({ url: e.url }) } })
    on('did-fail-load', (e) => { if (e.isMainFrame && e.errorCode !== -3) now({ loading: false, error: navigator.onLine ? `${shop.name} can’t be reached right now.` : 'There is no internet connection.' }) })
    on('render-process-gone', () => now({ loading: false, error: 'This page stopped working.' }))
    view.current = w
    box.current!.append(w)
    return () => { view.current = null; w.remove(); if (shopById(shop.id)) void api.shopLeft(shop.id, moved).catch(() => {}) }
  }, [shop.id, again])
  const go = useCallback((url: string) => { setState((s) => ({ ...s, error: undefined, loading: true })); const w = view.current; if (w) void w.loadURL(url).catch(() => {}) }, [])
  const retry = useCallback(() => setAgain((n) => n + 1), [])
  return { state, view, go, retry }
}

/** Is the game on this page in the library already? */
export function useLook(shop: Shop, url: string): ShopLook | null {
  const { s } = useUi(), [look, set] = useState<ShopLook | null>(null)
  const rev = useMemo(() => s.games.filter((g) => g.source === shop.id).length, [s.games, shop.id])
  useEffect(() => { let live = true; set(null); void api.shopLook(shop.id, url).then((x) => { if (live) set(x) }, () => {}); return () => { live = false } }, [shop.id, url, rev])
  return look
}

/** What can be done with the game on the page: play it, download it, or see where it already is. */
export function OnPage({ shop, look }: { shop: Shop; look: ShopLook | null }) {
  const { s, play, get, fail, go } = useUi(), [busy, setBusy] = useState(false), [key, setKey] = useState(false)
  if (!look) return null
  const g = look.game ? s.games.find((x) => x.id === look.game) : undefined, down = g && downloadOf(s.downloads, g.id)
  if (g) return <span className="on-page">
    <button className="link" onClick={() => go({ page: 'game', id: g.id })}>{look.here ? 'In your library' : `You have it from ${fromName(g)}`}</button>
    {down ? <small className="faint">{progressLine(down)}</small> : g.away ? !g.needs && <button className="primary" onClick={() => get(g.id)}><Icon name="download" />Download</button> : <button className="primary" disabled={!!s.run} onClick={() => play(g.id)}><Icon name="play" fill />{s.run?.gameId === g.id ? 'Running' : 'Play'}</button>}
  </span>
  if (!look.take) return null
  return <span className="on-page"><button className="primary" disabled={busy} onClick={() => { if (shop.id === 'itch' && s.accounts.some((a) => a.id === 'itch' && !a.user)) return setKey(true); setBusy(true); void api.shopTake(shop.id, look.take!).then(get, fail).finally(() => setBusy(false)) }}><Icon name="download" />{busy ? 'One moment…' : 'Download'}</button>{key && <ItchForm onClose={() => setKey(false)} />}</span>
}

const host = (url: string) => { try { return new URL(url).host.replace(/^www\./, '') } catch { return '' } }

/** All stores, without leaving the launcher. */
export function Shops({ store, url }: { store?: StoreId; url?: string }) {
  const { s, fail, go: leave } = useUi()
  const [shop, setShop] = useShop(store), box = useRef<HTMLDivElement>(null), [from, setFrom] = useState(url)
  const { state, view, go, retry } = usePage(shop, box, from), look = useLook(shop, state.url)
  // The words stay when another store is chosen, so the same game can be looked for there.
  const [words, setWords] = useState('')
  const account = s.accounts.find((a) => a.id === shop.account), shared = shop.partition.startsWith('persist:signin-')
  const pick = (id: StoreId) => { setFrom(undefined); const next = shopById(id)!; if (id === shop.id) return go(shop.home); if (words.trim() && next.search) left.set(id, next.search(words.trim(), left.get(id))); setShop(id) }
  const find = () => { if (words.trim() && shop.search) go(shop.search(words.trim(), state.url)); else if (!words.trim()) go(shop.home) }
  return (
    <section className="shops">
      <nav aria-label="Stores">{SHOPS.map((x) => <button key={x.id} aria-current={x.id === shop.id ? 'page' : undefined} onClick={() => pick(x.id)}>{x.name}</button>)}<button className="shop-apps" onClick={() => leave({ page: 'settings', section: 'launchers' })}><Icon name="download" />Get a launcher</button></nav>
      <div className="shop">
        <header className="shop-bar">
          <div className="shop-pick"><Select label="Store" value={shop.id} options={SHOPS.map((x) => ({ value: x.id, label: x.name }))} onChange={(v) => pick(v as StoreId)} /></div>
          <IconButton icon="back" label="Back" disabled={!state.back} onClick={() => view.current?.goBack()} />
          <IconButton icon="forward" label="Forward" disabled={!state.forward} onClick={() => view.current?.goForward()} />
          <IconButton icon={state.loading ? 'close' : 'reload'} label={state.loading ? 'Stop' : 'Load again'} onClick={() => (state.error ? retry() : state.loading ? view.current?.stop() : view.current?.reload())} />
          <IconButton icon="home" label={`${shop.name}, first page`} onClick={() => go(shop.home)} />
          {shop.search ? <form className="search" onSubmit={(e) => { e.preventDefault(); find() }}><Icon name="search" /><input type="search" placeholder={`Search ${shop.name}`} aria-label={`Search ${shop.name}`} value={words} onChange={(e) => setWords(e.target.value)} /></form> : <span className="grow" />}
          <span className="shop-host" title={state.url}>{host(state.url)}</span>
          <OnPage shop={shop} look={look} />
          {!look && account?.status === 'off' && account.how === 'page' && shared && <button className="secondary" onClick={() => void api.signIn(account.id).then(() => view.current?.reload(), fail)}>Sign in</button>}
          <IconButton icon="globe" label="Open in your browser" onClick={() => void api.openLink(state.url).catch(fail)} />
        </header>
        <div className="shop-page" data-loading={state.loading || undefined}>
          <div className="shop-view" ref={box} hidden={!!state.error} />
          {state.error && <div className="shop-error"><p>{state.error}</p><div className="actions"><button className="primary" onClick={retry}>Try again</button><button className="secondary" onClick={() => void api.openLink(state.url).catch(fail)}>Open in your browser</button></div></div>}
        </div>
      </div>
    </section>
  )
}
