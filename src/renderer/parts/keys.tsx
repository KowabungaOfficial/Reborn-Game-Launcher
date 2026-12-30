import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api } from '../lib'
import { inFront, live, onTop, setTyping, type Press } from '../gamepad'
import { Glyph, useButtons } from './glyphs'
import { Icon } from './bits'

const LETTERS = ['1234567890', 'qwertyuiop', 'asdfghjkl\'', 'zxcvbnm,.?'], SIGNS = ['1234567890', '@#$%&*()-_', '+=/\\:;"\'!?', '<>[]{}|~^`']
/** Writes into a text field the way typing would, so that the page notices. */
function put(el: HTMLInputElement | HTMLTextAreaElement, v: string) { Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })) }

export interface KeysTarget { label: string; secret?: boolean; value: string; add(c: string): void; erase(): void; enter(): void; close(): void }
/** Letters on the screen for a controller. It is chosen with the stick, and the other buttons are shortcuts. */
export function ScreenKeys({ t, done }: { t: KeysTarget; done: string }) {
  const [at, setAt] = useState({ r: 1, c: 4 }), [caps, setCaps] = useState(false), [signs, setSigns] = useState(false), ref = useRef<HTMLDialogElement>(null)
  const rows = signs ? SIGNS : LETTERS, up = caps || (!t.secret && !signs && /^$|[.!?]\s$/.test(t.value) && t.label.startsWith('Write to'))
  const add = (c: string) => { t.add(up ? c.toUpperCase() : c); if (caps) setCaps(false) }
  const last: [string, () => void, Press][] = [[caps ? 'Capital' : 'Shift', () => setCaps(!caps), 'lb'], [signs ? 'Letters' : 'Signs', () => setSigns(!signs), 'rb'], ['Space', () => t.add(' '), 'y'], ['Delete', () => t.erase(), 'x'], [done, () => t.enter(), 'start']], pad = useButtons()
  const press = (p: Press) => {
    if (p === 'up' || p === 'down') setAt((a) => { const r = Math.max(0, Math.min(4, a.r + (p === 'up' ? -1 : 1))); return r === a.r ? a : { r, c: r === 4 ? Math.floor(a.c / 2) : a.r === 4 ? a.c * 2 : a.c } })
    else if (p === 'left' || p === 'right') setAt((a) => { const n = a.r === 4 ? 5 : 10; return { ...a, c: (a.c + (p === 'left' ? n - 1 : 1)) % n } })
    else if (p === 'a') { if (at.r === 4) last[at.c]![1](); else add(rows[at.r]![at.c]!) }
    else if (p === 'x') t.erase(); else if (p === 'y') t.add(' '); else if (p === 'start') t.enter(); else if (p === 'b') t.close(); else if (p === 'lb') setCaps(!caps); else if (p === 'rb') setSigns(!signs)
  }
  onTop(press)
  useEffect(() => { const d = ref.current!; d.showModal(); return () => d.close() }, [])
  return <dialog className="screen-keys" ref={ref} aria-label="Keyboard" onCancel={(e) => { e.preventDefault(); t.close() }} onPointerDown={(e) => { if (e.target === e.currentTarget) t.close() }}><div>
    <p className="typed"><span>{t.value ? (t.secret ? '•'.repeat(t.value.length) : t.value) : <em>{t.label}</em>}</span><i /></p>
    {rows.map((r, y) => <div className="keys-row" key={y}>{[...r].map((c, x) => <button key={c} tabIndex={-1} data-at={(at.r === y && at.c === x) || undefined} onClick={() => add(c)}>{up ? c.toUpperCase() : c}</button>)}</div>)}
    <div className="keys-row">{last.map(([l, f, b], x) => <button key={x} tabIndex={-1} className={x === 4 ? 'wide primary' : 'wide'} data-at={(at.r === 4 && at.c === x) || undefined} aria-pressed={x === 0 ? caps : x === 1 ? signs : undefined} onClick={f}>{pad && <Glyph p={b} />}{l}</button>)}</div>
  </div></dialog>
}

/** Any text field: pressing A on it with a controller opens the keys. */
export function PadKeys() {
  const [el, setEl] = useState<HTMLInputElement | HTMLTextAreaElement>(), [, again] = useState(0)
  useEffect(() => { setTyping((e) => setEl(e)); return () => setTyping(undefined) }, [])
  if (!el) return null
  // The field only takes the focus once the keys are gone.
  const close = () => { setEl(undefined); setTimeout(() => { if (el.isConnected) el.focus({ focusVisible: true } as FocusOptions) }, 60) }, set = (v: string) => { put(el, v); again((n) => n + 1) }
  return <ScreenKeys done={el instanceof HTMLTextAreaElement ? 'Send' : 'Done'} t={{
    label: el.placeholder || el.getAttribute('aria-label') || el.closest('label')?.querySelector('span')?.textContent || 'Type something', secret: el.type === 'password', value: el.value, add: (c) => set(el.value + c), erase: () => set([...el.value].slice(0, -1).join('')), close,
    enter: () => { if (el instanceof HTMLTextAreaElement) el.form?.requestSubmit(); else { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) } close() },
  }} />
}

/** What the buttons do on a sign-in page. */
const StageHints = () => useButtons() && <span className="hints-line"><span className="hint"><Glyph p="ls" />Pointer</span><span className="hint"><Glyph p="a" />Click</span><span className="hint"><Glyph p="x" />Keyboard</span><span className="hint"><Glyph p="b" />Back</span></span>

const dead = (v = 0) => (Math.abs(v) < 0.16 ? 0 : Math.sign(v) * ((Math.abs(v) - 0.16) / 0.84) ** 1.7)
/** A store's sign-in page inside the launcher's window. The page itself is drawn over the empty space below the title. */
export function StageFrame({ store, host, back, gaming }: { store: string; host: string; back: boolean; gaming: boolean }) {
  const box = useRef<HTMLDivElement>(null), ref = useRef<HTMLDialogElement>(null), [keys, setKeys] = useState(false), [typed, setTyped] = useState(''), typing = useRef(false)
  typing.current = keys
  useEffect(() => { const d = ref.current!; d.showModal(); return () => d.close() }, [])
  useLayoutEffect(() => {
    const place = () => { const r = box.current!.getBoundingClientRect(); void api.stagePlace({ x: r.x, y: r.y, width: r.width, height: r.height }) }
    const o = new ResizeObserver(place)
    o.observe(box.current!); place()
    return () => o.disconnect()
  }, [])
  onTop((p) => {
    if (p === 'a') void api.stagePad({ click: true }); else if (p === 'b') void api.stagePad({ back: true })
    else if (p === 'x') { if (gaming) void api.keyboard(true); else { setTyped(''); setKeys(true) } }
    else if (p === 'start') void api.stagePad({ enter: true }); else if (p === 'back') void api.stageClose()
    else if (p === 'lt' || p === 'rt') void api.stagePad({ wheel: (p === 'rt' ? -0.7 : 0.7) * (box.current?.clientHeight ?? 500) })
  })
  useEffect(() => {
    let frame = 0, last = performance.now()
    const loop = (t: number) => {
      frame = requestAnimationFrame(loop)
      const dt = Math.min(50, t - last) / 1000
      last = t
      if (typing.current || !inFront()) return
      for (const { axes } of live()) {
        const x = dead(axes[0]), y = dead(axes[1]), w = -dead(axes[3]) * 1700 * dt, fast = (box.current?.clientWidth ?? 900) * .62 * dt
        if (x || y || Math.abs(w) > .4) void api.stagePad({ ...(x || y ? { move: [x * fast, y * fast] as [number, number] } : {}), ...(Math.abs(w) > .4 ? { wheel: w } : {}) })
      }
    }
    frame = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(frame)
  }, [])
  return <><dialog className="stage" ref={ref} aria-label={`Sign in to ${store}`} onCancel={(e) => { e.preventDefault(); void api.stageClose() }}>
    <header><button className="tool" aria-label="Back" disabled={!back} onClick={() => void api.stagePad({ back: true })}><Icon name="back" /></button><h2>{store}</h2><span className="faint">{host}</span><span className="grow" /><StageHints /><button className="tool" aria-label="Close" onClick={() => void api.stageClose()}><Icon name="close" /></button></header>
    {/* The keys take the lower half, so the field above them stays in view. */}
    <div ref={box} style={keys ? { marginBottom: 'calc(33 * min(1vw, 1.72vh))' } : undefined} />
  </dialog>{keys && <ScreenKeys done="Enter" t={{ label: `Type into ${host}`, secret: true, value: typed, add: (c) => { setTyped((v) => v + c); void api.stagePad({ keys: c }) }, erase: () => { setTyped((v) => v.slice(0, -1)); void api.stagePad({ erase: true }) }, enter: () => { setKeys(false); void api.stagePad({ enter: true }) }, close: () => setKeys(false) }} />}</>
}
