import { DialogHints } from './glyphs'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { GameView, SaveBlock, SaveSummary } from '../../shared/types'
import { OVER, useOutside, when } from '../lib'
import { Logo } from './logo'

const PATHS = {
  play: 'M7 4.6v14.8c0 .8.9 1.3 1.6.8l11-7.4a1 1 0 0 0 0-1.6l-11-7.4C7.900 3.300 7 3.800 7 4.600Z',
  search: 'M10.500 4a6.500 6.500 0 1 0 0 13 6.500 6.500 0 0 0 0-13Zm5 11.500L20 20',
  plus: 'M12 5v14M5 12h14',
  down: 'm6 9 6 6 6-6',
  back: 'm14 6-6 6 6 6',
  forward: 'm10 6 6 6-6 6',
  reload: 'M18.500 9.500A7 7 0 1 0 19 13M18.800 5v4.600h-4.600',
  home: 'm4 11.500 8-7 8 7M6.500 9.800V19h11V9.800',
  shop: 'M6 8.500h12l1 11H5l1-11ZM9 10.500V8a3 3 0 0 1 6 0v2.500',
  globe: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16ZM4.300 12h15.400M12 4c2.100 2.200 3.100 4.900 3.100 8s-1 5.800-3.100 8c-2.100-2.200-3.100-4.900-3.100-8s1-5.800 3.100-8Z',
  copy: 'M9 9h10v11H9zM15 9V4H5v11h4',
  check: 'm5 12.500 4.500 4.500L19 7.500',
  star: 'm12 4 2.500 5.100 5.600.8-4 4 .9 5.600-5-2.700-5 2.700.9-5.600-4-4 5.600-.8L12 4Z',
  folder: 'M4 7.500V18a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1h-7L10 6H5a1 1 0 0 0-1 1.500Z',
  up: 'm6 15 6-6 6 6',
  close: 'M6 6l12 12M18 6 6 18',
  more: 'M6 12h.01M12 12h.01M18 12h.01',
  clock: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16Zm0 3.800V12l2.800 1.800',
  filter: 'M4 5h16l-6 7.200v6.600l-4-2.200v-4.400L4 5Z',
  sort: 'M5 6.500h14M5 12h9.500M5 17.500h5',
  order: 'm8 9 4-4 4 4M8 15l4 4 4-4',
  details: 'M5.500 5h13A1.500 1.500 0 0 1 20 6.500v11a1.500 1.500 0 0 1-1.500 1.500h-13A1.500 1.500 0 0 1 4 17.500v-11A1.500 1.500 0 0 1 5.500 5ZM10 5v14',
  grid: 'M5 4.500h4.500V9.500H4.500V5a.5.5 0 0 1 .5-.5ZM14.500 4.500H19a.5.5 0 0 1 .5.5v4.500h-5v-5ZM4.500 14.500h5v5H5a.5.5 0 0 1-.5-.5v-4.500ZM14.500 14.500h5V19a.5.5 0 0 1-.5.5h-4.500v-5Z',
  list: 'M9 6.500h11M9 12h11M9 17.500h11M4.500 6.500h.01M4.500 12h.01M4.500 17.500h.01',
  shuffle: 'M4 7h2.500c5.500 0 5 10 10.500 10h3M4 17h2.500c1.800 0 3-1 3.900-2.500M13.200 9.500C14.100 8 15.200 7 17 7h3M17.500 4.500 20 7l-2.500 2.500M17.500 14.500 20 17l-2.500 2.500',
  cloud: 'M7.200 18.500h9.600a4.200 4.200 0 0 0 .7-8.340 5.700 5.700 0 0 0-10.900-.9A4.650 4.650 0 0 0 7.200 18.500Z',
  bell: 'M6.500 16.500V11a5.500 5.500 0 0 1 11 0v5.500L19 18H5l1.500-1.500ZM10.500 20.500h3',
  gear: 'M10.24 5.64L10.51 3.33L13.49 3.33L13.76 5.64L15.25 6.26L17.08 4.81L19.19 6.92L17.74 8.75L18.36 10.24L20.67 10.51L20.67 13.49L18.36 13.76L17.74 15.25L19.19 17.08L17.08 19.19L15.25 17.74L13.76 18.36L13.49 20.67L10.51 20.67L10.24 18.36L8.75 17.74L6.92 19.19L4.81 17.08L6.26 15.25L5.64 13.76L3.33 13.49L3.33 10.51L5.64 10.24L6.26 8.75L4.81 6.92L6.92 4.81L8.75 6.26ZM12 9.200a2.800 2.800 0 1 0 0 5.600 2.800 2.800 0 0 0 0-5.600Z',
  info: 'M12 11v6.500M12 6.500h.01',
  download: 'M12 4.500v10M7.500 10.500 12 15l4.500-4.500M5 19.500h14',
  expand: 'M4.500 9V5.500a1 1 0 0 1 1-1H9M15 4.500h3.500a1 1 0 0 1 1 1V9M19.500 15v3.500a1 1 0 0 1-1 1H15M9 19.500H5.500a1 1 0 0 1-1-1V15',
  controller: 'M8 7h8a5 5 0 0 1 4.900 4.100l.9 4.700a2.300 2.300 0 0 1-4.200 1.600L16 15H8l-1.600 2.400a2.300 2.300 0 0 1-4.200-1.600l.9-4.700A5 5 0 0 1 8 7ZM8.500 9.500v3M7 11h3M15 10h.01M17 12h.01',
  headphones: 'M4 15.500V12a8 8 0 0 1 16 0v3.500M4 14h2.500a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H5.500A1.500 1.500 0 0 1 4 18.500V14ZM20 14h-2.500a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h1a1.500 1.500 0 0 0 1.500-1.500V14Z',
  speaker: 'M7.500 3.500h9a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1ZM12 11.500a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM12 7.500h.01',
  mouse: 'M12 3.500a5.500 5.500 0 0 1 5.500 5.500v6a5.500 5.500 0 0 1-11 0V9A5.500 5.500 0 0 1 12 3.500ZM12 7.500v3',
  keyboard: 'M4 7h16a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1ZM6.500 10.300h.01M10.200 10.300h.01M13.800 10.300h.01M17.500 10.300h.01M8.500 13.800h7',
  phone: 'M8 3.500h8a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1ZM11 17.500h2',
  watch: 'M8.500 7h7a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1ZM9.500 7l.5-3.500h4l.5 3.500M9.500 17l.5 3.500h4l.5-3.500',
  pen: 'm4.500 19.500 1-4L16 5a2.100 2.100 0 0 1 3 3L8.500 18.500l-4 1ZM14 7l3 3',
  pc: 'M6 5h12a1 1 0 0 1 1 1v9.500H5V6a1 1 0 0 1 1-1ZM3 18.500h18',
  other: 'm7 8 10 8-5 4.500v-17L17 8 7 16',
  cartridge: 'M6.5 4h11A1.5 1.5 0 0 1 19 5.5V18h-2v2.500H7V18H5V5.500A1.500 1.500 0 0 1 6.500 4ZM8.500 7.500h7v5.500h-7zM10 18v2.500M14 18v2.500',
  trophy: 'M8 4.500h8v5.200a4 4 0 0 1-8 0V4.500ZM8 6H4.800v1.200A3.300 3.300 0 0 0 8.200 10.500M16 6h3.200v1.200a3.300 3.300 0 0 1-3.400 3.300M12 13.700v3.300M8.500 19.500h7M9.800 19.500c0-1.600.8-2.500 2.200-2.500s2.200.9 2.200 2.500',
  points: 'M12 2.800a9.200 9.200 0 1 0 0 18.400 9.200 9.200 0 0 0 0-18.400ZM12 7.200l1.500 3 3.300.5-2.400 2.300.6 3.300L12 14.700l-3 1.600.6-3.300-2.400-2.300 3.300-.5Z',
  people: 'M9 11.500a3.200 3.200 0 1 0 0-6.400 3.200 3.200 0 0 0 0 6.400ZM3.500 19c.3-3 2.500-4.700 5.500-4.700s5.200 1.700 5.500 4.700M15.500 5.500a3 3 0 0 1 0 5.700M17 14.600c2 .5 3.300 2 3.500 4.400',
  pause: 'M8.500 6v12M15.500 6v12',
  power: 'M12 4v7.500M7.500 6.800a7 7 0 1 0 9 0',
  chat: 'M5.500 5h13A1.500 1.500 0 0 1 20 6.500v8a1.500 1.500 0 0 1-1.500 1.500H12l-4.500 3.800V16h-2A1.500 1.500 0 0 1 4 14.500v-8A1.500 1.500 0 0 1 5.500 5ZM8.500 9h7M8.500 12h4.500',
  send: 'M5 12h13M12.500 6.500 18 12l-5.500 5.500',
  alert: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16Zm0 4v4.500M12 15.800h.01',
}
export type IconName = keyof typeof PATHS
export function Icon({ name, fill }: { name: IconName; fill?: boolean }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" fill={fill ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={name === 'more' ? 3 : name === 'info' ? 2.6 : name === 'expand' ? 1.7 : ['back', 'check', 'down', 'up', 'play', 'plus', 'close', 'pause'].includes(name) ? 1.9 : 1.6} strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[name]} />
    </svg>
  )
}

/** Achievement Points, with their sign. */
export function Points({ n, of, plain }: { n: number; of?: number; /** Without a tip, where the word stands beside it. */ plain?: boolean }) {
  const text = of ? `${n.toLocaleString()} of ${of.toLocaleString()}` : n.toLocaleString()
  return <span className="points" title={plain ? undefined : `${text} Achievement Points`}><Icon name="points" />{text}</span>
}

export interface Option { value: string; label: string; note?: string; /** Whose logo stands before it. */ logo?: string; group?: string; disabled?: boolean }

/** A dropdown with headings, that can be used with the keyboard and by typing. */
export function Select({ value, options, onChange, placeholder = 'Choose…', label, wide, quiet }: {
  value: string | undefined; options: Option[]; onChange(v: string): void; placeholder?: string; label: string; wide?: boolean; quiet?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState(0)
  const [up, setUp] = useState(false)
  const root = useOutside(open, () => setOpen(false))
  const listRef = useRef<HTMLDivElement>(null)
  const typed = useRef({ text: '', t: 0 })
  const id = useId()
  const cur = options.find((o) => o.value === value)
  const show = () => {
    const r = root.current!.getBoundingClientRect()
    setUp(innerHeight - r.bottom < 340 && r.top > innerHeight - r.bottom)
    setAt(Math.max(0, options.findIndex((o) => o.value === value)))
    setOpen(true)
  }
  useLayoutEffect(() => { if (open) listRef.current?.querySelector('[data-at="true"]')?.scrollIntoView({ block: 'nearest' }) }, [open, at])
  const pick = (o: Option) => { if (!o.disabled) { onChange(o.value); setOpen(false) } }
  const step = (d: number) => { let n = at; do n = (n + d + options.length) % options.length; while (options[n]!.disabled && n !== at); setAt(n) }
  const onKey = (e: React.KeyboardEvent) => {
    if (!open) { if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); show() } return }
    if (e.key === 'Escape' || e.key === 'Tab') { setOpen(false); if (e.key === 'Escape') e.stopPropagation(); return }
    if (e.key === 'ArrowDown') { e.preventDefault(); step(1) } else if (e.key === 'ArrowUp') { e.preventDefault(); step(-1) } else if (e.key === 'Home') setAt(0)
    else if (e.key === 'End') setAt(options.length - 1)
    else if (e.key === 'Enter' || (e.key === ' ' && Date.now() - typed.current.t > 700)) { e.preventDefault(); if (options[at]) pick(options[at]) } else if (e.key.length === 1) {
      e.preventDefault() // a space would press the button and close the list
      const now = Date.now()
      typed.current = { text: (now - typed.current.t < 700 ? typed.current.text : '') + e.key.toLowerCase(), t: now }
      const i = options.findIndex((o) => o.label.toLowerCase().split(/\s+/).some((w) => w.startsWith(typed.current.text)) || o.label.toLowerCase().startsWith(typed.current.text))
      if (i >= 0) setAt(i)
    }
  }
  return (
    <div className={`select${wide ? ' wide' : ''}${quiet ? ' quiet' : ''}`} ref={root}>
      <button type="button" className="select-button" role="combobox" aria-expanded={open} aria-controls={id} aria-label={label} aria-activedescendant={open ? `${id}-${at}` : undefined} onClick={() => (open ? setOpen(false) : show())} onKeyDown={onKey}>
        {cur?.logo && <Logo id={cur.logo} small />}<span className={cur ? '' : 'faint'}>{cur?.label ?? placeholder}</span><Icon name="down" />
      </button>
      {open && (
        <div className={`select-list${up ? ' up' : ''}`} role="listbox" id={id} ref={listRef} aria-label={label}>
          {options.map((o, i) => (
            <div key={o.value} role="presentation">
              {o.group && o.group !== options[i - 1]?.group && <div className="select-group" role="presentation">{o.group}</div>}
              <div id={`${id}-${i}`} role="option" aria-selected={o.value === value} aria-disabled={o.disabled} data-at={i === at} className="option" onPointerMove={() => i !== at && setAt(i)} onClick={() => pick(o)}>
                {o.logo && <Logo id={o.logo} small />}<span>{o.label}{o.note && <small>{o.note}</small>}</span>{o.value === value && <Icon name="check" />}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function Switch({ on, onChange, label, help, disabled }: { on: boolean; onChange(v: boolean): void; label: string; help?: ReactNode; disabled?: boolean }) {
  const id = useId()
  return (
    <div className="row">
      <div><label htmlFor={id}>{label}</label>{help && <p className="help">{help}</p>}</div>
      <button id={id} type="button" role="switch" aria-checked={on} disabled={disabled} className="switch" onClick={() => onChange(!on)}><i /></button>
    </div>
  )
}

let dialogs = 0
export function Dialog({ title, children, onClose, wide, quiet, actions }: { /** Without the line about buttons. */ quiet?: boolean; title: string; children: ReactNode; onClose?(): void; wide?: boolean; actions?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { const d = ref.current!; if (!d.open) { d.showModal(); (d.querySelector<HTMLElement>('[data-first]:not(:disabled)') ?? d).focus({ focusVisible: document.documentElement.hasAttribute('data-big') || undefined } as FocusOptions) } return () => d.close() }, [])
  // The window's own buttons sit above the page, so they are dimmed separately.
  useEffect(() => { if (OVER) return; if (++dialogs === 1) void window.api.shade(true); return () => { if (--dialogs === 0) void window.api.shade(false) } }, [])
  return (
    <dialog ref={ref} tabIndex={-1} className={wide ? 'dialog wide' : 'dialog'} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose?.() }}>
      <header><h2>{title}</h2>{onClose && <button className="ghost square" aria-label="Close" onClick={onClose}><Icon name="close" /></button>}</header>
      <div className="dialog-body">{children}</div>
      {actions && <footer>{actions}</footer>}
      {!quiet && <DialogHints close={!!onClose} />}
    </dialog>
  )
}

/** A round icon button. Its name shows when the pointer rests on it. */
export function IconButton({ icon, label, on, badge, onClick, ...more }: { icon: IconName; label: string; on?: boolean; badge?: number; onClick?(): void } & Pick<React.ButtonHTMLAttributes<HTMLButtonElement>, 'aria-expanded' | 'aria-haspopup' | 'aria-pressed' | 'aria-current' | 'disabled'>) {
  return <button type="button" className={on ? 'tool on' : 'tool'} data-tip={label} aria-label={badge ? `${label}, ${badge} new` : label} onClick={onClick} {...more}><Icon name={icon} />{!!badge && <span className="badge">{badge}</span>}</button>
}

/** An icon button with a panel below it. */
export function Pop({ icon, label, on, badge, children, className = '', face }: { icon: IconName; label: string; on?: boolean; badge?: number; className?: string; /** Something else than an icon to press. */ face?(open: boolean, flip: () => void): ReactNode; children(close: () => void): ReactNode }) {
  const [open, setOpen] = useState(false)
  const ref = useOutside(open, () => setOpen(false))
  return (
    <div className="pop" ref={ref} onKeyDown={(e) => { if (open && e.key === 'Escape') { e.stopPropagation(); setOpen(false); ref.current?.querySelector('button')?.focus() } else if (open) walk(e) }}>
      {face ? face(open, () => setOpen(!open)) : <IconButton icon={icon} label={label} on={on || open} badge={badge} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} />}
      {open && <div className={`pop-list ${className}`} role="menu" aria-label={label}>{children(() => setOpen(false))}</div>}
    </div>
  )
}

/** Arrow keys go through the entries of a menu. */
function walk(e: React.KeyboardEvent<HTMLElement>) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  e.preventDefault()
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[role^=menuitem]')], i = all.indexOf(document.activeElement as HTMLElement)
  all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus()
}

export interface MenuItem { label: string; note?: string; checked?: boolean; onClick(): void }
export const MenuItems = ({ items, close }: { items: MenuItem[]; close(): void }) => <>{items.map((i) => (
  <button key={i.label} type="button" role={i.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={i.checked} onClick={() => { close(); i.onClick() }}><span>{i.label}{i.note && <small>{i.note}</small>}</span>{i.checked && <Icon name="check" />}</button>
))}</>

/** The right mouse button's menu. */
export function ContextMenu({ at, items, onClose }: { at: { x: number; y: number }; items: MenuItem[]; onClose(): void }) {
  const ref = useOutside(true, onClose)
  const [pos, setPos] = useState(at)
  useLayoutEffect(() => { const r = ref.current!.getBoundingClientRect(); setPos({ x: Math.max(8, Math.min(at.x, innerWidth - r.width - 8)), y: Math.max(8, Math.min(at.y, innerHeight - r.height - 8)) }); ref.current!.querySelector('button')?.focus() }, [at])
  return <div className="pop-list context" role="menu" ref={ref} style={{ left: pos.x, top: pos.y }} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } else walk(e) }}><MenuItems items={items} close={onClose} /></div>
}

const TONES = ['#17496f', '#0f3a5f', '#1f6288', '#16557a', '#2a4f86', '#2f6f9a', '#1b3f63']
/** The same tones in the person's own color. */
const turned = (c: string) => `oklch(from ${c} l calc(c * var(--pale, 1)) calc(h + var(--shift, 0)))`
function seed(s: string) { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.codePointAt(0)!, 16777619); return () => ((h = Math.imul(h ^ (h >>> 15), 2246822507) ^ (h >>> 13)), (h >>> 0) / 4294967296) }

/** Games without artwork get a little sprite of their own, like the icons on a memory card. */
function Sprite({ title }: { title: string }) {
  const r = seed(title)
  const tone = TONES[Math.floor(r() * TONES.length)]!
  const cells: ReactNode[] = []
  for (let y = 0; y < 8; y++) for (let x = 0; x < 4; x++) {
    const v = r(), edge = (y === 0 || y === 7 ? 0.25 : 0) + (x === 0 ? 0.2 : 0)
    if (v < 0.42 + edge) continue
    const fill = v > 0.84 ? '#fff' : `color-mix(in srgb, ${turned(tone)} 45%, ${turned('#a9dcff')})`
    cells.push(<rect key={`${x}-${y}`} x={x} y={y} width="1.02" height="1.02" style={{ fill }} />, <rect key={`${7 - x}-${y}m`} x={7 - x} y={y} width="1.02" height="1.02" style={{ fill }} />)
  }
  return <div className="sprite" style={{ background: turned(tone) }}><svg viewBox="0 0 8 8" shapeRendering="crispEdges" aria-hidden="true">{cells}</svg><b>{title}</b></div>
}

/** Boxes of consoles come in every shape. What isn't upright is shown whole, in front of a blurred copy of itself. */
function BoxCover({ g, small }: { g: Pick<GameView, 'title' | 'cover'>; small?: boolean }) {
  const [state, set] = useState<{ url?: string; as: 'wait' | 'full' | 'whole' | 'none' }>({ as: 'wait' })
  const as = state.url === g.cover ? state.as : 'wait'
  return <div className={small ? 'cover small' : 'cover'}>
    {(as === 'wait' || as === 'none') && <Sprite title={g.title} />}
    {as === 'whole' && !small && <img className="box-back" src={g.cover} alt="" draggable={false} />}
    {as !== 'none' && <img className={as === 'whole' ? 'box' : as === 'wait' ? 'box-wait' : ''} src={g.cover} alt="" loading="lazy" draggable={false} onError={() => set({ url: g.cover, as: 'none' })}
      onLoad={(e) => { const r = e.currentTarget.naturalWidth / e.currentTarget.naturalHeight; set({ url: g.cover, as: r > .6 && r < .76 ? 'full' : 'whole' }) }} />}
  </div>
}

export function Cover({ g, small }: { g: Pick<GameView, 'title' | 'cover' | 'system' | 'recomp'>; small?: boolean }) {
  const [bad, setBad] = useState<string>()
  // Console games have boxes of every shape.
  if (g.system || g.recomp?.system) return <BoxCover g={g} small={small} />
  return <div className={small ? 'cover small' : 'cover'}>{g.cover && bad !== g.cover ? <img src={g.cover} alt="" loading="lazy" draggable={false} onError={() => setBad(g.cover)} /> : <Sprite title={g.title} />}</div>
}

/** A number to type, with a button on each side for controllers and quick changes. */
export function Count({ value, min, max, label, onChange }: { value: number; min: number; max: number; label: string; onChange(n: number): void }) {
  const [v, setV] = useState(String(value)), now = useRef(value), wait = useRef<ReturnType<typeof setTimeout>>(undefined), send = useRef(onChange)
  send.current = onChange
  // Quick presses are counted here, and only the last number is passed on.
  useEffect(() => { if (!wait.current) { now.current = value; setV(String(value)) } }, [value])
  const pass = () => { if (!wait.current) return; clearTimeout(wait.current); wait.current = undefined; send.current(now.current) }
  useEffect(() => pass, [])
  const say = (n: number) => {
    const x = Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : now.current
    setV(String(x))
    if (x === now.current) return
    now.current = x
    clearTimeout(wait.current)
    wait.current = setTimeout(pass, 400)
  }
  return (
    <div className="number" role="group" aria-label={label}>
      <button type="button" aria-label="Fewer" disabled={Number(v) <= min} onClick={() => say(now.current - 1)}>−</button>
      <input inputMode="numeric" aria-label={label} value={v} onChange={(e) => setV(e.target.value.replace(/\D/g, '').slice(0, 4))} onFocus={(e) => e.target.select()} onBlur={() => say(v ? Number(v) : NaN)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); say(now.current + (e.key === 'ArrowUp' ? 1 : -1)) } }} />
      <button type="button" aria-label="More" disabled={Number(v) >= max} onClick={() => say(now.current + 1)}>+</button>
    </div>
  )
}

/** One block per stored save, newest first. Solid: in the cloud. Outline: only on this PC. */
export function Blocks({ blocks, keep, onPick }: { blocks: SaveBlock[]; keep: number; onPick?(id: string): void }) {
  const total = Math.min(Math.max(keep, blocks.length), 30)
  const cloud = blocks.filter((b) => b.cloud).length
  return (
    <div className="blocks" role="img" aria-label={`${blocks.length} saves kept, ${cloud} in the cloud`}>
      {Array.from({ length: total }, (_, i) => {
        const b = blocks[i]
        return b
          ? <i key={b.id} className={b.cloud ? 'full' : 'here'} title={`${when(b.at)}: ${b.cloud ? 'in the cloud' : 'only on this PC'}`} onClick={onPick && (() => onPick(b.id))} />
          : <i key={i} />
      })}
    </div>
  )
}

export function saveLine(s: SaveSummary, cloud: boolean): { text: string; tone: '' | 'good' | 'warn' | 'bad' } {
  switch (s.state) {
    case 'working': return { text: 'Working on it…', tone: '' }
    case 'conflict': return { text: 'Two different saves', tone: 'warn' }
    case 'error': return { text: s.message ?? 'Something went wrong', tone: 'bad' }
    case 'pending': return { text: 'Waiting to upload', tone: 'warn' }
    case 'synced': return { text: s.message ?? 'Safe in the cloud', tone: 'good' }
    case 'local': return { text: 'Only on this PC', tone: '' }
    case 'none': return { text: cloud ? 'No save yet' : 'No save yet', tone: '' }
    case 'unknown-location': return { text: 'Save location not known', tone: '' }
  }
}
