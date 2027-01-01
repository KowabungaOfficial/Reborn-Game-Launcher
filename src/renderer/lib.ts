import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { systemName } from '../shared/systems'
import type { Api, AppState, GameSource, GameView, RecompInfo, StoreId } from '../shared/types'

declare global { interface Window { api: Api } }
export const api = window.api

export interface Ui {
  s: AppState
  go(to: Route): void
  fail(e: unknown): void
  play(id: string): void
  addGames(what: 'folder' | 'one' | 'installers' | 'emulator', dir?: string): void
  chooseSave(id: string): void
  /** Name and picture. */
  editProfile(): void
  /** Opens the download dialog, or starts right away when the person wants that. */
  get(id: string): void
  browse: Browse
}
export type Route = { page: 'library' } | { page: 'profile' } | { page: 'game'; id: string } | { page: 'chat'; friend?: string } | { page: 'saves' } | { page: 'trophies'; id?: string } | { page: 'settings'; section?: string } | { page: 'stores'; store?: StoreId | 'mystore'; url?: string }
/** This page lies over a running game. */
export const OVER = typeof location !== 'undefined' && new URLSearchParams(location.search).has('over')
export const UiContext = createContext<Ui>(null as unknown as Ui)
export const useUi = () => useContext(UiContext)

/** Loads something, and again whenever `deps` change. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]): T | undefined {
  const [v, set] = useState<T>()
  useEffect(() => {
    let live = true
    load().then((x) => live && set(x), () => {})
    return () => { live = false }
  }, deps)
  return v
}

export function useTick(ms: number) {
  const [, set] = useState(0)
  useEffect(() => { const t = setInterval(() => set((n) => n + 1), ms); return () => clearInterval(t) }, [ms])
}

export function useOutside(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const h = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) close() }
    addEventListener('pointerdown', h, true)
    return () => removeEventListener('pointerdown', h, true)
  }, [open])
  return ref
}

/** Much faster than comparing with localeCompare, which matters with thousands of games. */
export const byText = new Intl.Collator().compare

const LONG = 240
const scrollerOf = (e: HTMLElement | null): HTMLElement | null => (!e || /auto|scroll/.test(getComputedStyle(e).overflowY) ? e : scrollerOf(e.parentElement))
/**
 * Long lists only draw what is near the screen. Returns which entries to draw, and the space that stands for the rest.
 * All entries of a list have the same height. `chosen` is brought on screen when it changes.
 */
export function useWindow(ref: RefObject<HTMLElement | null>, count: number, chosen: number, kind = ''): { from: number; to: number; style?: CSSProperties } {
  const long = count > LONG
  const [w, set] = useState({ from: 0, to: 90, cols: 1, row: 0, gap: 0 })
  const last = useRef(w)
  last.current = w
  const measure = useRef(() => {})
  measure.current = () => {
    const ul = ref.current, li = ul?.querySelector<HTMLElement>(':scope > li'), box = scrollerOf(ul)
    if (!long || !ul || !li || !box) return
    const cs = getComputedStyle(ul), cols = cs.display === 'grid' ? cs.gridTemplateColumns.split(' ').length : 1, gap = parseFloat(cs.rowGap) || 0, row = li.getBoundingClientRect().height + gap
    if (row < 10) return
    const top = (box === ul ? ul.scrollTop : box.getBoundingClientRect().top - ul.getBoundingClientRect().top) - (parseFloat(cs.paddingTop) || 0)
    const from = Math.max(0, Math.min(Math.floor(top / row) - 3, Math.ceil(count / cols) - 1)) * cols, to = Math.min(count, (Math.ceil((top + box.clientHeight) / row) + 3) * cols), c = last.current
    if (c.from !== from || c.to !== to || c.cols !== cols || Math.abs(c.row - row) > .5) set({ from, to, cols, row, gap })
  }
  useLayoutEffect(() => {
    const ul = ref.current, box = scrollerOf(ul)
    if (!long || !ul || !box) return
    const f = () => measure.current()
    f()
    const o = new ResizeObserver(f)
    o.observe(ul); o.observe(box)
    box.addEventListener('scroll', f, { passive: true })
    return () => { o.disconnect(); box.removeEventListener('scroll', f) }
  }, [long, count, kind])
  useLayoutEffect(() => {
    const ul = ref.current, box = scrollerOf(ul), { row, cols, from, to } = last.current
    if (!long || !ul || !box || !row || chosen < 0 || (chosen >= from && chosen < to)) return
    const at = box === ul ? 0 : ul.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop
    box.scrollTop = at + Math.floor(chosen / cols) * row - box.clientHeight / 2 + row / 2
    measure.current()
  }, [chosen, long, count, w.row > 0])
  if (!long) return { from: 0, to: count }
  const from = Math.min(w.from, Math.max(0, count - 1)), to = Math.max(Math.min(w.to, count), Math.min(count, from + 1)), rows = (n: number) => Math.max(0, Math.ceil(n / w.cols) * w.row - w.gap)
  return { from, to, style: { ['--before' as string]: `${rows(from)}px`, ['--after' as string]: `${rows(count - to)}px`, ['--before-on' as string]: from ? 'block' : 'none', ['--after-on' as string]: to < count ? 'block' : 'none' } }
}

/** Pictures from the web come through the launcher, which keeps them. */
export const web = (url: string) => (url.startsWith('art://') ? url : `art://web/${encodeURIComponent(url)}`)

export type View = 'details' | 'grid' | 'list'
export type Sort = 'recent' | 'name' | 'time' | 'added'
export type Have = 'all' | 'here' | 'away'
export interface Browse {
  view: View; sort: Sort; flipped: boolean; names: boolean; show: string; selected?: string
  /** Installed games, the others, or both. */
  have: Have
  /** What is on screen, in order. */
  games: GameView[]
  /** Stores, and consoles as "sys:ps2". */
  sources: string[]
  set(p: Partial<Pick<Browse, 'view' | 'sort' | 'flipped' | 'names' | 'show' | 'selected' | 'have'>>): void
}

/** How the library is shown. Kept on this PC only. */
export function useBrowse(s: AppState | undefined, query: string): Browse {
  const [b, setB] = useState<Pick<Browse, 'view' | 'sort' | 'flipped' | 'names' | 'show' | 'selected' | 'have'>>(() => {
    const d = { view: 'grid' as View, sort: 'recent' as Sort, flipped: false, names: false, show: 'all', have: 'all' as Have }
    try { return { ...d, ...JSON.parse(localStorage.getItem('browse') ?? '{}') } } catch { return d }
  })
  const here = (s?.games ?? []).filter((g) => !g.missing)
  const games = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    const title = (x: GameView, y: GameView) => byText(x.title, y.title)
    const by: Record<Sort, (x: GameView, y: GameView) => number> = {
      recent: (x, y) => (y.lastPlayed ?? 0) - (x.lastPlayed ?? 0), name: title, time: (x, y) => y.minutes - x.minutes, added: (x, y) => y.addedAt - x.addedAt,
    }
    const way = b.flipped ? -1 : 1
    return here.filter((g) => (b.have === 'all' || g.away === (b.have === 'away')) && (b.show === 'hidden' ? g.hidden : !g.hidden) && (b.show === 'all' || b.show === 'hidden' || (b.show === 'favorites' ? g.favorite : fromKey(g) === b.show)) && words.every((w) => g.title.toLowerCase().includes(w)))
      .sort((x, y) => way * (by[b.sort] ?? title)(x, y) || title(x, y))
  }, [s?.games, query, b.sort, b.flipped, b.show, b.have])
  const sources = sourcesOf(here)
  return useMemo(() => ({
    ...b, games, sources,
    selected: games.some((g) => g.id === b.selected) ? b.selected : games[0]?.id,
    set: (p) => setB((x) => {
      const n = { ...x, ...p }
      try { localStorage.setItem('browse', JSON.stringify({ view: n.view, sort: n.sort, flipped: n.flipped, names: n.names, have: n.have })) } catch { /* only a convenience */ }
      return n
    }),
  }), [b, games, sources.join()])
}

const day = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime() }

export function ago(t?: number): string {
  if (!t) return 'never'
  const m = (Date.now() - t) / 60_000
  if (m < 1) return 'just now'
  if (m < 60) return `${Math.floor(m)} min ago`
  const days = Math.round((day(Date.now()) - day(t)) / 86_400_000)
  const clock = new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  if (days === 0) return `today, ${clock}`
  if (days === 1) return `yesterday, ${clock}`
  if (days < 7) return `${days} days ago`
  return new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short', year: new Date(t).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' })
}
export const when = (t: number) => new Date(t).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

export function playtime(min: number, last?: number): string {
  if (min < 1) return last ? 'Less than a minute played' : 'Not played yet'
  if (min < 60) return `${min} min played`
  const h = min / 60
  return `${h < 10 ? (Math.round(h * 10) / 10).toString() : Math.round(h)} ${h === 1 ? 'hour' : 'hours'} played`
}

/** The same, short enough for under a cover. */
export function played(min: number, last?: number): string {
  if (min < 1) return last ? 'Under a minute' : 'Not played'
  if (min < 60) return min === 1 ? '1 minute' : `${min} minutes`
  const h = min / 60, n = h < 10 ? Math.round(h * 10) / 10 : Math.round(h)
  return n === 1 ? '1 hour' : `${n} hours`
}

export function bytes(n: number): string {
  if (n < 1000) return `${n} B`
  const u = ['KB', 'MB', 'GB', 'TB']
  let i = -1
  do { n /= 1000; i++ } while (n >= 999.5 && i < 3)
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${u[i]}`
}

/** "4 min left". */
export function left(s?: number): string {
  if (s === undefined || !Number.isFinite(s)) return ''
  if (s < 60) return 'less than a minute left'
  if (s < 3600) return `${Math.round(s / 60)} min left`
  const h = s / 3600
  return `${h < 10 ? Math.round(h * 10) / 10 : Math.round(h)} ${Math.round(h * 10) / 10 === 1 ? 'hour' : 'hours'} left`
}
export const hours = (min: number) => { const h = min / 60; return h < 10 ? String(Math.round(h * 10) / 10) : Math.round(h).toLocaleString() }

const SOURCES: Record<GameSource, string> = {
  steam: 'Steam', epic: 'Epic Games', gog: 'GOG Galaxy', 'gog-offline': 'GOG offline', ea: 'EA app', origin: 'Origin', ubisoft: 'Ubisoft Connect', battlenet: 'Battle.net', xbox: 'Xbox app',
  rockstar: 'Rockstar Games', amazon: 'Amazon Games', zoom: 'ZOOM Platform', gamejolt: 'Game Jolt', riot: 'Riot Client', itch: 'itch.io', humble: 'Humble App', recomp: 'Recompiled games', mystore: 'My store', folder: 'Your folders', manual: 'Added by you', emulator: 'Emulators',
}
/** "PC version of Banjo-Kazooie (Nintendo 64)" */
export const recompLine = (r: RecompInfo) => r.game ? `PC version of ${r.game}${r.system ? ` (${systemName(r.system)})` : ''}` : r.system ? `PC version of a game for ${systemName(r.system)}` : 'Recompiled console game'
/** Emulator games are listed by their console. */
export const fromKey = (g: Pick<GameView, 'source' | 'system'>) => (g.system ? `sys:${g.system}` : g.source)
export const sourceName = (key: string) => (key.startsWith('sys:') ? systemName(key.slice(4)) : SOURCES[key as GameSource] ?? key)
export const fromName = (g: Pick<GameView, 'source' | 'system'>) => sourceName(fromKey(g))
/** Stores first, then consoles, each by name. */
export const sourcesOf = (games: GameView[]) => [...new Set(games.map(fromKey))].sort((x, y) => Number(x.startsWith('sys:')) - Number(y.startsWith('sys:')) || byText(sourceName(x), sourceName(y)))
