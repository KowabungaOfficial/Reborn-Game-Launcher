import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { SHOPS } from '../../shared/shops'
import type { StoreId } from '../../shared/types'
import { api, useUi } from '../lib'
import { focus, inFront, live, steer, type Press } from '../gamepad'
import { Icon } from '../parts/bits'
import { Logo } from '../parts/logo'
import { OwnStore } from '../parts/ownstore'
import { OnPage, openOwn, ownFirst, useLook, usePage, useShop } from './Shops'

/** "own": the person's own store. "list": choosing a store. "page": the controller moves a pointer over the store's page. "words": typing what to look for. */
export type ShopMode = 'list' | 'page' | 'words' | 'own'
export interface BigShopsPad { press(p: Press): void }

const ROWS = ['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm']
const dead = (v = 0) => (Math.abs(v) < 0.16 ? 0 : Math.sign(v) * ((Math.abs(v) - 0.16) / 0.84) ** 1.7)

interface BigShopsProps { pad: Ref<BigShopsPad>; /** A controller is in use. */ held: boolean; mode: ShopMode; setMode(m: ShopMode): void; close(): void }
export function BigShops(p: BigShopsProps) {
  const [own, setOwn] = useState(() => ownFirst())
  const { mode, setMode } = p
  useEffect(() => { if (own) { openOwn(); if (mode === 'page') setMode('own') } }, [own, mode])
  return own ? <BigOwn {...p} leave={(id, go) => { localStorage.setItem('shop', id); setOwn(false); setMode(go ? 'page' : 'list') }} /> : <BigWeb {...p} own={(go) => { setOwn(true); setMode(go ? 'own' : 'list') }} />
}
function BigList({ now, pick }: { now: string; pick(id: StoreId | 'mystore'): void }) {
  const { s } = useUi(), one = (id: StoreId | 'mystore', name: string) => <button key={id} aria-current={id === now ? 'page' : undefined} onClick={() => pick(id)}><Logo id={id === 'amazon' ? 'luna' : id} small />{name}</button>
  return <nav aria-label="Stores">{one('mystore', s.ownStore.places.length ? s.ownStore.name : 'Your own store')}{SHOPS.map((x) => one(x.id, x.name))}</nav>
}

/** The person's own store with a controller: from cover to cover. */
function BigOwn({ pad, mode, setMode, close, leave }: BigShopsProps & { leave(id: StoreId, go: boolean): void }) {
  const root = useRef<HTMLDivElement>(null), page = () => root.current!.querySelector<HTMLElement>('section')!
  useEffect(() => { focus(mode === 'list' ? root.current?.querySelector<HTMLElement>('nav [aria-current]') : root.current?.querySelector<HTMLElement>('.own-grid [data-act]:not(:disabled), .own-empty .primary, .own-bar button')) }, [mode])
  useImperativeHandle(pad, () => ({
    press(p) {
      if (p === 'lb' || p === 'rb') return leave(SHOPS[p === 'rb' ? 0 : SHOPS.length - 1]!.id, mode !== 'list')
      if (mode === 'list') { if (p === 'right') return setMode('own'); return steer(root.current!.querySelector('nav')!, p, close) }
      const at = document.activeElement
      if (p === 'y') { at?.closest('li')?.querySelector<HTMLElement>('.own-open')?.click(); return }
      if (p === 'back') return setMode('list')
      steer(page(), p, () => setMode('list'))
    },
  }), [mode])
  return <div className="big-shops" ref={root}><BigList now="mystore" pick={(id) => { if (id === 'mystore') setMode('own'); else leave(id, true) }} /><section className="big-own"><OwnStore big /></section></div>
}

/** The stores' pages in fullscreen. The left stick moves a pointer, the right one scrolls. */
function BigWeb({ pad, held, mode, setMode, close, own }: BigShopsProps & { own(go: boolean): void }) {
  const { s, fail } = useUi()
  const [shop, setShop] = useShop(), box = useRef<HTMLDivElement>(null), root = useRef<HTMLDivElement>(null), arrow = useRef<HTMLElement>(null)
  const { state, view, go, retry } = usePage(shop, box), look = useLook(shop, state.url)
  const [words, setWords] = useState('')
  const at = useRef({ x: 0, y: 0, down: false }), now = useRef(mode)
  now.current = mode
  const account = s.accounts.find((a) => a.id === shop.account)
  const signIn = account?.status === 'off' && account.how === 'page' && shop.partition.startsWith('persist:signin-') ? () => void api.signIn(account.id).then(() => view.current?.reload(), fail) : undefined

  const send = (e: object) => { void view.current?.sendInputEvent({ x: Math.round(at.current.x), y: Math.round(at.current.y), ...e }).catch(() => {}) }
  // The sticks, many times a second.
  useEffect(() => {
    let frame = 0, last = performance.now()
    const loop = (t: number) => {
      frame = requestAnimationFrame(loop)
      const dt = Math.min(50, t - last) / 1000
      last = t
      const b = box.current?.getBoundingClientRect()
      if (now.current !== 'page' || !b || !inFront() || document.querySelector('dialog[open]')) return
      for (const { axes: [x, y, , ry], buttons } of live()) {
        const dx = dead(x), dy = dead(y), up = buttons[12]?.pressed, down = buttons[13]?.pressed, wheel = -(dead(ry) + (down ? 0.7 : 0) - (up ? 0.7 : 0)) * 1700 * dt
        if (dx || dy) {
          const c = at.current, fast = b.width * 0.62 * dt
          c.x = Math.max(0, Math.min(b.width - 1, c.x + dx * fast)); c.y = Math.max(0, Math.min(b.height - 1, c.y + dy * fast))
          if (arrow.current) arrow.current.style.translate = `${c.x}px ${c.y}px`
          send({ type: 'mouseMove', ...(c.down ? { modifiers: ['leftbuttondown'] } : {}) })
        }
        if (Math.abs(wheel) > 0.4) send({ type: 'mouseWheel', deltaX: 0, deltaY: wheel, canScroll: true })
      }
    }
    frame = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(frame)
  }, [])
  useEffect(() => {
    if (mode === 'page') { const b = box.current!.getBoundingClientRect(); if (!at.current.x) at.current = { x: b.width / 2, y: b.height / 3, down: false }; if (arrow.current) arrow.current.style.translate = `${at.current.x}px ${at.current.y}px`; (document.activeElement as HTMLElement | null)?.blur() } else if (mode === 'list') focus(root.current?.querySelector<HTMLElement>('nav [aria-current]')); else focus(root.current?.querySelector<HTMLElement>('.big-words [data-first]'))
  }, [mode])

  const find = () => { setMode('page'); if (words.trim() && shop.search) go(shop.search(words.trim(), state.url)) }
  const turn = (d: number) => { const n = SHOPS.findIndex((x) => x.id === shop.id) + d; if (n < 0 || n >= SHOPS.length) own(mode !== 'list'); else setShop(SHOPS[n]!.id) }
  useImperativeHandle(pad, () => ({
    press(p) {
      if (p === 'lb' || p === 'rb') return turn(p === 'lb' ? -1 : 1)
      if (mode === 'words') {
        if (p === 'x') return setWords((w) => w.slice(0, -1))
        if (p === 'y') return setWords((w) => (w ? `${w} ` : w))
        if (p === 'start') return find()
        return steer(root.current!.querySelector('.big-words')!, p, () => setMode('page'))
      }
      if (mode === 'list') { if (p === 'right') return setMode('page'); if (p === 'x' && shop.search) return setMode('words'); return steer(root.current!.querySelector('nav')!, p, close) }
      if (p === 'a') { send({ type: 'mouseDown', button: 'left', clickCount: 1 }); setTimeout(() => send({ type: 'mouseUp', button: 'left', clickCount: 1 }), 40) }
      else if (p === 'b') { if (state.back) view.current?.goBack(); else setMode('list') }
      else if (p === 'back') setMode('list')
      else if (p === 'x') { if (shop.search) setMode('words') }
      else if (p === 'y') (root.current!.querySelector<HTMLElement>('.big-shop-bar .on-page .primary') ?? root.current!.querySelector<HTMLElement>('.big-shop-bar .sign'))?.click()
      else if (p === 'lt' || p === 'rt') send({ type: 'mouseWheel', deltaX: 0, deltaY: (p === 'rt' ? -0.7 : 0.7) * (box.current?.clientHeight ?? 600), canScroll: true })
    },
  }), [mode, shop, state, words, look])

  return <div className="big-shops" ref={root}>
    <BigList now={shop.id} pick={(id) => { if (id === 'mystore') return own(true); setShop(id); setMode('page') }} />
    <section>
      <header className="big-shop-bar"><h2>{shop.name}</h2><span className="faint grow">{state.title}</span>
        <OnPage shop={shop} look={look} />
        {!look && signIn && <button className="secondary sign" onClick={signIn}>Sign in</button>}
        {shop.search && <button className="secondary" onClick={() => setMode('words')}><Icon name="search" />Search</button>}
      </header>
      <div className="shop-page" data-loading={state.loading || undefined}>
        <div className="shop-view" ref={box} hidden={!!state.error} />
        {state.error && <div className="shop-error"><p>{state.error}</p><button className="primary" onClick={retry}>Try again</button></div>}
        <i className="shop-arrow" ref={arrow} hidden={!held || mode !== 'page' || !!state.error} aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 2.500 20 13l-7.200 1.200L9 21z" /></svg></i>
        {mode === 'words' && <div className="big-words keys">
          <label className="search"><Icon name="search" /><input data-first={!held || undefined} type="search" placeholder={`Search ${shop.name}`} aria-label={`Search ${shop.name}`} value={words} onChange={(e) => setWords(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); find() } }} /></label>
          {ROWS.map((r) => <div className="keys-row" key={r}>{[...r].map((c) => <button key={c} tabIndex={-1} data-first={(held && c === 'g') || undefined} onClick={() => setWords((w) => w + c)}>{c}</button>)}</div>)}
          <div className="keys-row"><button tabIndex={-1} className="wide" onClick={() => setWords((w) => `${w} `)}>Space</button><button tabIndex={-1} className="wide" onClick={() => setWords((w) => w.slice(0, -1))}>Delete</button><button tabIndex={-1} className="wide primary" onClick={find}>Search</button></div>
        </div>}
      </div>
    </section>
  </div>
}
