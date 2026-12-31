import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { GameView } from '../../shared/types'
import { api, type Route, byText, fromKey, fromName, played, sourceName, sourcesOf, useTick, useUi, useWindow, type Have } from '../lib'
import { steer, useGamepad, type Press } from '../gamepad'
import { Glyph, useButtons } from '../parts/glyphs'
import { Batteries } from '../parts/Batteries'
import { downloadOf, DownloadList, Meter, progressLine, shortLine } from '../parts/downloads'
import { Avatar, Friends, NameButton, useMe } from '../parts/people'
import { Cover, Icon, Points, saveLine } from '../parts/bits'
import { GamePage } from './Game'
import { Achievements } from './Achievements'
import { Profile } from './Profile'
import { BigShops, type BigShopsPad, type ShopMode } from './BigShops'
import { BigChat, type BigChatPad } from './BigChat'
import { Saves } from './Saves'
import { SettingsPage } from './Settings'

type Tab = 'all' | 'favorites' | 'most' | 'recent'
const TABS: { id: Tab; label: string; by: string; way: 'up' | 'down' }[] = [{ id: 'all', label: 'All', by: 'Name', way: 'up' }, { id: 'favorites', label: 'Favorites', by: 'Name', way: 'up' }, { id: 'most', label: 'Most played', by: 'Time played', way: 'down' }, { id: 'recent', label: 'Recently played', by: 'Last played', way: 'down' }]
const LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', '#']
const letterOf = (t: string) => { const c = t.normalize('NFD')[0]?.toUpperCase() ?? '#'; return /[A-Z]/.test(c) ? c : '#' }
/** The launcher's order, so that numbers come last like on the strip of letters. */
const byName = (a: GameView, b: GameView) => Number(letterOf(a.title) === '#') - Number(letterOf(b.title) === '#') || byText(a.title, b.title)
type Layer = 'details' | 'options' | 'search' | 'filter' | 'menu' | 'show' | 'friends' | 'downloads' | 'profile' | 'trophies' | 'stores' | 'chat' | 'settings' | 'saves' | 'add' | 'power'

/** Friends from these can only be written to in their store's own app. */
const APPS_ONLY = /^(ea|ubisoft|rockstar):/

/** The view for a TV, a handheld or a controller. */
export function Big({ route }: { route: Route }) {
  const { s, play, fail, addGames, editProfile } = useUi()
  const [tab, setTab] = useState<Tab>('all')
  const [from, setFrom] = useState('all')
  const [have, setHave] = useState<Have>('all')
  const me = useMe()
  const [query, setQuery] = useState('')
  const [sel, setSel] = useState<string>()
  const [layer, setLayer] = useState<Layer>()
  /** Whose achievements are open. */
  const [medals, setMedals] = useState<string>()
  /** The dropdown above the covers is chosen instead of a game. */
  const [head, setHead] = useState(false)
  const drop = useRef<HTMLButtonElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const layerRef = useRef<HTMLDivElement>(null)
  const column = useRef<number>(undefined)
  const shops = useRef<BigShopsPad>(null), [shopMode, setShopMode] = useState<ShopMode>('list')
  const talk = useRef<BigChatPad>(null), [friend, setFriend] = useState<string>(), [section, setSection] = useState<string>(), unread = s.chats.reduce((n, c) => n + c.unread, 0)
  const chat = (id?: string) => { setFriend(id); setLayer('chat') }
  // Links on the pages inside lead to other pages. All of them have a place in this view too.
  const came = useRef(false)
  useEffect(() => {
    if (!came.current) { came.current = true; if (route.page !== 'chat') return }
    if (route.page === 'chat') chat(route.friend)
    else if (route.page === 'game') show(route.id)
    else if (route.page === 'settings') { setSection(route.section); setLayer('settings') } else if (route.page === 'stores') { if (route.store) localStorage.setItem('shop', route.store); setShopMode('page'); setLayer('stores') } else if (route.page === 'trophies') { setMedals(route.id); setLayer('trophies') } else if (route.page === 'saves' || route.page === 'profile') setLayer(route.page)
    else setLayer(undefined)
  }, [route])
  useTick(20_000)
  const quiet = useIdlePointer()

  const here = s.games.filter((g) => !g.missing && !g.hidden)
  const games = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    const list = here.filter((g) => (have === 'all' || g.away === (have === 'away')) && (from === 'all' || (from === 'deck' ? g.deck === 'verified' || g.deck === 'playable' : fromKey(g) === from)) && (tab === 'favorites' ? g.favorite : tab === 'most' ? g.minutes > 0 : tab === 'recent' ? !!g.lastPlayed : true) && words.every((w) => g.title.toLowerCase().includes(w)))
    return list.sort(tab === 'most' ? (a, b) => b.minutes - a.minutes || byName(a, b) : tab === 'recent' ? (a, b) => (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0) || byName(a, b) : byName)
  }, [s.games, tab, from, query, have])
  const at = Math.max(0, games.findIndex((g) => g.id === sel)), g = games[at] as GameView | undefined
  const now = TABS.find((t) => t.id === tab)!
  const ul = useRef<HTMLUListElement>(null), part = useWindow(ul, games.length, at)
  const letters = now.by === 'Name' ? new Set(games.map((x) => letterOf(x.title))) : null

  const tile = () => root.current?.querySelector<HTMLElement>('.big-grid [data-chosen]')
  useLayoutEffect(() => { tile()?.scrollIntoView({ block: 'center', behavior: 'smooth' }) }, [g?.id, tab, games.length])
  useEffect(() => { if (layer) (layerRef.current?.querySelector<HTMLElement>('[data-first]') ?? layerRef.current?.querySelector<HTMLElement>('.primary:not(:disabled), button:not(:disabled)'))?.focus({ focusVisible: true } as FocusOptions); else if (head) drop.current?.focus({ focusVisible: true } as FocusOptions); else tile()?.focus({ preventScroll: true }) }, [layer, head])

  // Scrolling far away takes the focused cover out of the page.
  useEffect(() => { if (!layer && !head && document.activeElement === document.body) tile()?.focus({ preventScroll: true }) }, [part.from, part.to, g?.id])

  const move = (d: number) => { const n = games[Math.max(0, Math.min(games.length - 1, at + d))]; if (n) setSel(n.id) }
  const cols = () => { const all = [...(root.current?.querySelectorAll('.big-grid > li') ?? [])], top = all[0]?.getBoundingClientRect().top ?? 0, n = all.findIndex((x) => x.getBoundingClientRect().top > top + 5); return n < 0 ? all.length || 1 : n }
  const turn = (d: number) => { setTab(TABS[(TABS.findIndex((t) => t.id === tab) + d + TABS.length) % TABS.length]!.id); setSel(undefined) }
  const toLetter = (l: string) => { const n = games.find((x) => letterOf(x.title) === l); if (n) setSel(n.id) }
  const hop = (d: number) => {
    if (!letters || !g) return move(d * cols() * 3)
    const have = LETTERS.filter((l) => letters.has(l)), n = have[have.indexOf(letterOf(g.title)) + d]
    if (n) toLetter(n); else setSel(games[d < 0 ? 0 : games.length - 1]!.id)
  }

  /** One step back: from a game's achievements to all of them. */
  const leave = () => { if (layer === 'trophies' && medals) { setMedals(undefined); setTimeout(() => layerRef.current?.querySelector<HTMLElement>('[data-first]')?.focus()) } else setLayer(undefined) }
  const press = (p: Press) => {
    const dialog = [...document.querySelectorAll('dialog[open]')].at(-1)
    if (dialog) return steer(dialog, p, () => dialog.dispatchEvent(new Event('cancel', { cancelable: true })))
    if (layer === 'stores') return shops.current?.press(p)
    if (layer === 'chat') return talk.current?.press(p)
    if (layer && layerRef.current) {
      if (layer === 'search') { if (p === 'x') return setQuery((q) => q.slice(0, -1)); if (p === 'y') return setQuery((q) => (q ? `${q} ` : q)); if (p === 'start') return setLayer(undefined) }
      if (layer === 'details' && p === 'x' && g) return play(g.id)
      return steer(layerRef.current, p, leave)
    }
    if (head) {
      if (p === 'a' || p === 'x') return setLayer('show')
      if (p === 'left' || p === 'right') return turn(p === 'left' ? -1 : 1)
      if (p === 'up') return
      setHead(false)
      if (p === 'down' || p === 'b') return
    }
    if (p === 'up' || p === 'down') {
      // The column is kept, also across a last row that is shorter.
      const c = cols(), row = Math.floor(at / c), to = row + (p === 'up' ? -1 : 1), col = column.current ?? at % c
      if (to < 0 || !games.length) return setHead(true)
      if (to > Math.floor((games.length - 1) / c)) return
      setSel(games[Math.min(games.length - 1, to * c + col)]!.id)
      column.current = col
      return
    }
    column.current = undefined
    if (p === 'left' || p === 'right') move(p === 'left' ? -1 : 1)
    else if (p === 'lb' || p === 'rb') turn(p === 'lb' ? -1 : 1)
    else if (p === 'lt' || p === 'rt') hop(p === 'lt' ? -1 : 1)
    else if (p === 'x') { if (g && (!s.run || g.away)) play(g.id) }
    else if (p === 'a') { if (g) setLayer('details') }
    else if (p === 'start') { if (g) setLayer('options') }
    else if (p === 'y') setLayer('search')
    else if (p === 'r3') setLayer('filter')
    else if (p === 'back') setLayer('menu')
    else if (p === 'b') { if (query) setQuery(''); else if (from !== 'all') setFrom('all'); else if (have !== 'all') setHave('all'); else setLayer('menu') }
  }
  useGamepad(true, press)
  const pad = !!useButtons()
  // Registered once: a listener that is exchanged while a key goes down would miss that key.
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {})
  onKey.current = (e) => {
    if (document.querySelector('dialog[open]') || e.ctrlKey || e.altKey || e.metaKey) return
    const typing = e.target instanceof HTMLInputElement
    if (layer) {
      if (e.key === 'Escape') { e.preventDefault(); if (layer === 'stores' && shopMode === 'words') setShopMode('page'); else leave() } else if (!typing && e.key.startsWith('Arrow') && layerRef.current && !(e.target as HTMLElement).matches('[role=combobox]')) { e.preventDefault(); press(e.key.slice(5).toLowerCase() as Press) }
      return
    }
    const key = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', Enter: 'x', i: 'a', o: 'start', s: 'y', f: 'r3', q: 'lb', e: 'rb', PageUp: 'lt', PageDown: 'rt', Escape: 'b' }[e.key.length === 1 ? e.key.toLowerCase() : e.key] as Press | undefined
    if (key) { e.preventDefault(); press(key) }
  }
  useEffect(() => { const h = (e: KeyboardEvent) => onKey.current(e); addEventListener('keydown', h); return () => removeEventListener('keydown', h) }, [])

  const show = (id: string) => { setQuery(''); setFrom('all'); setHave('all'); setSel(id); setLayer('details') }
  const update = (p: Parameters<typeof api.updateGame>[1]) => { if (g) void api.updateGame(g.id, p).catch(fail); setLayer(undefined) }
  /** `k`: the key that does the same here, where it isn't the one from the library. */
  const hint = (p: Press, label: string, k?: string) => <button className="hint" tabIndex={-1} onClick={() => press(p)}><Glyph p={p} k={k} />{label}</button>
  const both = (label: string) => <span className="hint"><Glyph p="lb" /><Glyph p="rb" />{label}</span>
  const walk = <span className="hint">{pad ? <Glyph p="dpad" /> : <><Glyph p="up" /><Glyph p="down" /></>}Move</span>
  const back = (label: string) => <button className="hint" tabIndex={-1} onClick={leave}><Glyph p="b" />{label}</button>
  const waiting = s.games.filter((x) => x.save.state === 'conflict').length + (s.update.status === 'available' ? 1 : 0)

  return (
    <div className={`tv${quiet ? ' quiet' : ''}`} ref={root}>
      <Backdrop g={g} />
      <header className="big-bar">
        <div className="big-start"><button className="big-me" tabIndex={-1} aria-label={`${me.name}, ${me.line}. Friends${unread ? `, ${unread} unread` : ''}`} onClick={() => setLayer('friends')}>{!!unread && <i className="badge unread">{unread}</i>}<Avatar name={me.name} src={me.avatar} state={me.state} /><span><b>{me.name}</b><small className={me.playing ? 'good' : ''}>{me.line}</small></span><Points n={me.points} /></button><NameButton big /></div>
        <Clock />
        <div className="big-end"><Batteries big /><button className="tool" tabIndex={-1} aria-label={waiting ? `Menu, ${waiting} waiting` : 'Menu'} onClick={() => setLayer('menu')}><Icon name="more" />{!!waiting && <span className="badge">{waiting}</span>}</button></div>
      </header>

      <main className="big-main" aria-hidden={!!layer && layer !== 'search'}>
        <h1>Library <span>({games.length})</span><i />{query ? <em>Search: {query}</em> : <em>Sorting: {now.by} <Icon name={now.way} /></em>}<i /><button ref={drop} className="drop" tabIndex={-1} aria-haspopup="menu" aria-expanded={layer === 'show'} aria-label={`Show: ${now.label}`} onClick={() => { setHead(true); setLayer('show') }}>{now.label}<Icon name="down" /></button>{from !== 'all' && <em>{from === 'deck' ? 'Good on Steam Deck' : `From: ${sourceName(from)}`}</em>}{have !== 'all' && <em>{have === 'here' ? 'Installed' : 'Not installed'}</em>}</h1>
        {games.length ? <ul className="big-grid grid windowed" ref={ul} style={part.style}>{games.slice(part.from, part.to).map((x) => (
          <li key={x.id} className={x.away ? 'tile away' : 'tile'}><div className="frame">
            <button className="tile-open" data-chosen={(x.id === g?.id) || undefined} data-dim={head || undefined} aria-pressed={x.id === g?.id} aria-label={`${x.title}, ${played(x.minutes, x.lastPlayed)}`} tabIndex={x.id === g?.id ? 0 : -1} onClick={() => { setHead(false); if (x.id === g?.id) setLayer('details'); else setSel(x.id) }} onDoubleClick={() => play(x.id)}><Cover g={x} />{downloadOf(s.downloads, x.id) && <span className="tile-meter"><Meter d={downloadOf(s.downloads, x.id)!} /></span>}</button>
          </div><p className="tile-line"><Icon name={downloadOf(s.downloads, x.id) || (x.away && !x.minutes) ? 'download' : 'clock'} /><span>{s.run?.gameId === x.id ? 'Running' : downloadOf(s.downloads, x.id) ? shortLine(downloadOf(s.downloads, x.id)!) : x.away && !x.minutes ? 'Not installed' : played(x.minutes, x.lastPlayed)}</span><span className="flags">{['conflict', 'error'].includes(x.save.state) && <span className={saveLine(x.save, true).tone}><Icon name="alert" /></span>}{x.favorite && <Icon name="star" fill />}</span></p></li>
        ))}</ul> : <p className="big-none">{query ? `Nothing matches “${query}”.` : tab === 'favorites' ? 'No favorites yet. Open a game’s options to add one.' : 'Nothing here yet.'}</p>}
        {letters && <nav className="letters" aria-label="Letters">{LETTERS.map((l) => <button key={l} tabIndex={-1} disabled={!letters.has(l)} aria-current={!!g && letterOf(g.title) === l || undefined} onClick={() => toLetter(l)}>{l}</button>)}</nav>}
      </main>

      <footer className="big-hints">
        {layer === 'stores' ? <>{!pad ? back('Back to your games')
            : shopMode === 'own' ? <>{hint('a', 'Select')}{hint('y', 'More about it')}{hint('b', 'Stores')}<span className="grow" /><span className="hint"><Glyph p="lt" /><Glyph p="rt" />Scroll</span>{both('Switch store')}</>
            : shopMode === 'page' ? <>{hint('a', 'Click')}{hint('b', 'Back')}{hint('x', 'Search')}{hint('y', 'Get or play')}{hint('back', 'Stores')}<span className="grow" /><span className="hint"><Glyph p="ls" />Pointer</span><span className="hint"><Glyph p="rs" />Scroll</span></>
            : <>{hint('a', shopMode === 'words' ? 'Type' : 'Open')}{shopMode === 'words' && <>{hint('x', 'Delete')}{hint('y', 'Space')}{hint('start', 'Search')}</>}{hint('b', 'Back')}<span className="grow" />{both('Switch store')}</>}</>
          : layer === 'chat' ? <>{pad && hint('a', 'Select')}{pad && !APPS_ONLY.test(friend ?? '') && <>{hint('y', 'Write')}{hint('x', 'Invite')}</>}{back('Back')}<span className="grow" />{pad && both('Switch friend')}</>
          : head && !layer ? <>{hint('a', 'Open', 'Enter')}{hint('b', 'Back')}<span className="grow" />{both('Switch list')}</>
          : !layer || layer === 'search' && !pad ? <>{g && (!s.run || g.away) && !g.needs && !downloadOf(s.downloads, g.id) && hint('x', g.away ? 'Download' : g.needsExe ? 'Choose the program' : 'Play')}{!layer && <>{g && hint('a', 'Details')}{g && hint('start', 'Game options')}{hint('y', 'Search')}{hint('r3', 'Filter')}{pad && hint('back', 'Menu')}</>}{(layer || !pad) && hint('b', layer ? 'Done' : 'Menu')}<span className="grow" />{!layer && both('Switch list')}</>
          : <>{layer !== 'search' && walk}<span className="hint"><Glyph p="a" k="Enter" />{layer === 'search' ? 'Type' : 'Select'}</span>{layer === 'search' && <>{hint('x', 'Delete')}{hint('y', 'Space')}</>}{layer === 'details' && g && pad && (!s.run || g.away) && !g.needs && !downloadOf(s.downloads, g.id) && <button className="hint" tabIndex={-1} onClick={() => play(g.id)}><Glyph p="x" />{g.away ? 'Download' : 'Play'}</button>}{back(layer === 'search' ? 'Done' : 'Back')}<span className="grow" />{pad && ['details', 'settings', 'profile', 'trophies', 'saves'].includes(layer) && <span className="hint"><Glyph p="lt" /><Glyph p="rt" />Scroll</span>}</>}
      </footer>

      {layer && <div className={`big-layer ${layer}`} ref={layerRef} onPointerDown={(e) => { if (e.target === e.currentTarget) setLayer(undefined) }}>
        {layer === 'show' && <div className="big-drop" role="menu" aria-label="Show" style={{ left: drop.current?.getBoundingClientRect().left, top: drop.current?.getBoundingClientRect().bottom }}>{TABS.map((t) => <button key={t.id} role="menuitemradio" aria-checked={t.id === tab} data-first={t.id === tab || undefined} onClick={() => { setTab(t.id); setSel(undefined); setHead(false); setLayer(undefined) }}>{t.label}{t.id === tab && <Icon name="check" />}</button>)}</div>}
        {layer === 'details' && g && <div className="big-details"><GamePage id={g.id} key={g.id} /></div>}
        {layer === 'options' && g && <div className="big-panel"><h2>{g.title}</h2><p className="faint">{played(g.minutes, g.lastPlayed)}, {fromName(g)}</p>
          {g.away ? <button disabled={!!g.needs || !!downloadOf(s.downloads, g.id)} onClick={() => { setLayer(undefined); play(g.id) }}><Icon name="download" />{g.needs ? `Needs ${g.needs}` : 'Download'}</button> : <button disabled={!!s.run} onClick={() => { setLayer(undefined); play(g.id) }}><Icon name="play" />Play</button>}
          <button onClick={() => update({ favorite: !g.favorite })}><Icon name="star" fill={g.favorite} />{g.favorite ? 'Remove from favorites' : 'Add to favorites'}</button>
          {!g.away && <button onClick={() => { setLayer(undefined); void api.backup(g.id).catch(fail) }}><Icon name="cloud" />Back up its save now</button>}
          <button onClick={() => setLayer('details')}><Icon name="info" />{g.away ? 'More about it' : 'Achievements, saves and options'}</button>
          {s.device.steam !== undefined && g.source !== 'steam' && !g.away && <button disabled={g.inSteam} onClick={() => { setLayer(undefined); void api.steamAdd(g.id).catch(fail) }}><Icon name={g.inSteam ? 'check' : 'plus'} />{g.inSteam ? 'It’s in Steam’s library' : 'Add to Steam’s library'}</button>}
          <button onClick={() => update({ hidden: true })}><Icon name="close" />Hide from the library</button></div>}
        {layer === 'friends' && <div className="big-panel people"><Friends big={{ profile: () => setLayer('profile'), chat }} close={() => {}} /></div>}
        {layer === 'profile' && <div className="big-details"><Profile open={show} /></div>}
        {layer === 'trophies' && <div className="big-details"><Achievements id={medals} pick={(x) => { setMedals(x); layerRef.current?.querySelector('.big-details')?.scrollTo(0, 0); setTimeout(() => layerRef.current?.querySelector<HTMLElement>('[data-first]')?.focus()) }} big /></div>}
        {layer === 'stores' && <BigShops pad={shops} held={pad} mode={shopMode} setMode={setShopMode} close={() => setLayer(undefined)} />}
        {layer === 'chat' && <BigChat pad={talk} friend={friend} held={pad} pick={setFriend} close={() => setLayer(undefined)} />}
        {layer === 'settings' && <div className="big-details"><SettingsPage section={section} /></div>}
        {layer === 'saves' && <div className="big-details"><Saves /></div>}
        {layer === 'add' && <div className="big-panel"><h2>Add games</h2>{([['folder', 'Scan a folder', 'folder'], ['emulator', 'Import emulator games', 'controller'], ['installers', 'Run installers', 'download'], ['one', 'Add one game', 'plus']] as const).map(([what, label, icon]) => <button key={what} onClick={() => { setLayer(undefined); addGames(what) }}><Icon name={icon} />{label}</button>)}</div>}
        {layer === 'downloads' && <div className="big-panel"><h2>Downloads</h2><DownloadList /></div>}
        {layer === 'filter' && <div className="big-panel"><h2>Show games from</h2>{here.some((x) => x.away) && ([['all', 'Installed and not installed'], ['here', 'Only installed'], ['away', 'Only not installed']] as const).map(([v, label]) => <button key={`have-${v}`} aria-pressed={have === v} onClick={() => { setHave(v); setSel(undefined); setLayer(undefined) }}><Icon name={have === v ? 'check' : 'download'} />{label}</button>)}{[['all', 'Everywhere'], ...(s.device.name && here.some((x) => x.deck) ? [['deck', 'Verified or playable on Steam Deck']] : []), ...sourcesOf(here).map((x) => [x, sourceName(x)])].map(([id, label]) => <button key={id} aria-pressed={from === id} data-first={from === id || undefined} onClick={() => { setFrom(id!); setSel(undefined); setLayer(undefined) }}><Icon name={from === id ? 'check' : 'controller'} />{label}</button>)}</div>}
        {layer === 'menu' && <div className="big-panel"><h2>Reborn Game Launcher</h2>
          {s.update.status === 'available' && <button onClick={() => { setLayer(undefined); void api.updateCheck().catch(fail) }}><Icon name="download" />Update to {s.update.version}</button>}
          {!s.settings.nameAsked && <button onClick={() => { setLayer(undefined); void api.setSettings({ nameAsked: true }).catch(fail); editProfile() }}><Icon name="pen" />Change your name and picture</button>}
          <button onClick={() => setLayer('friends')}><Icon name="people" />Friends{s.friends.some((f) => f.state === 'playing') ? `, ${s.friends.filter((f) => f.state === 'playing').length} playing` : ''}</button>
          <button onClick={() => chat()}><Icon name="chat" />Messages{unread ? `, ${unread} unread` : ''}</button>
          <button onClick={() => { setShopMode(pad ? 'list' : 'page'); setLayer('stores') }}><Icon name="shop" />Stores</button>
          {!!s.downloads.length && <button onClick={() => setLayer('downloads')}><Icon name="download" />Downloads</button>}
          <button onClick={() => { setMedals(undefined); setLayer('trophies') }}><Icon name="trophy" />Achievements</button>
          <button onClick={() => setLayer('profile')}><Icon name="clock" />Your hours</button>
          <button onClick={() => { setLayer(undefined); void api.backupAll().catch(fail) }} disabled={!!s.bulk}><Icon name="cloud" />Back up all saves now</button>
          <button onClick={() => setLayer('add')}><Icon name="plus" />Add games</button>
          <button onClick={() => setLayer('saves')}><Icon name="list" />Saves</button>
          <button onClick={() => { setSection(undefined); setLayer('settings') }}><Icon name="gear" />Settings</button>
          {!s.device.gaming && <button onClick={() => void api.fullscreen(false).catch(fail)}><Icon name="details" />Leave fullscreen</button>}
          <button onClick={() => void api.quit()}><Icon name="close" />Close Reborn Game Launcher</button>
          {s.device.handheld && <button onClick={() => setLayer('power')}><Icon name="power" />Turn off or restart</button>}</div>}
        {layer === 'power' && <div className="big-panel"><h2>{s.device.name === 'this handheld' ? 'Handheld' : s.device.name}</h2>
          <button onClick={() => void api.power('off').catch(fail)}><Icon name="power" />Turn off</button>
          <button onClick={() => void api.power('restart').catch(fail)}><Icon name="reload" />Restart</button>
          <button onClick={() => setLayer('menu')}><Icon name="back" />Back</button></div>}
        {layer === 'search' && <Keys query={query} setQuery={(f) => { setQuery(f); setSel(undefined) }} done={() => setLayer(undefined)} pad={pad} />}
      </div>}
    </div>
  )
}

/** The chosen game's artwork, faded into the page. The one before stays below while the new one appears. */
function Backdrop({ g }: { g?: GameView }) {
  const [shown, setShown] = useState<{ url?: string; soft: boolean; key: string }[]>([])
  useEffect(() => {
    const next = { url: g?.hero ?? g?.cover, soft: !g?.hero, key: g?.id ?? 'none' }
    // Wait a moment, so that running along a row doesn't flash every picture.
    const t = setTimeout(() => setShown((x) => (x.at(-1)?.key === next.key && x.at(-1)?.url === next.url ? x : [...x.slice(-1), next])), 140)
    return () => clearTimeout(t)
  }, [g?.id, g?.hero, g?.cover])
  return <div className="big-art" aria-hidden="true">{shown.map((x) => <div key={x.key + (x.url ?? '')} className={x.soft ? 'soft' : ''} style={x.url ? { backgroundImage: `url("${x.url}")` } : undefined} />)}</div>
}

export const Clock = () => <time className="clock">{new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>

const ROWS = ['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm']
/** Search, with keys on the screen for a controller. A real keyboard just types. */
function Keys({ query, setQuery, done, pad }: { query: string; setQuery(f: string | ((q: string) => string)): void; done(): void; pad: boolean }) {
  const add = (c: string) => setQuery(query + c)
  return <div className="big-panel keys">
    <label className="search"><Icon name="search" /><input data-first={!pad || undefined} type="search" placeholder="Search your games" aria-label="Search your games" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); done() } }} /></label>
    {ROWS.map((r) => <div className="keys-row" key={r}>{[...r].map((c) => <button key={c} tabIndex={-1} data-first={(pad && c === 'g') || undefined} onClick={() => add(c)}>{c}</button>)}</div>)}
    <div className="keys-row"><button tabIndex={-1} className="wide" onClick={() => add(' ')}>Space</button><button tabIndex={-1} className="wide" onClick={() => setQuery(query.slice(0, -1))}>Delete</button><button tabIndex={-1} className="wide" onClick={() => setQuery('')}>Clear</button><button tabIndex={-1} className="wide primary" onClick={done}>Done</button></div>
  </div>
}

/** The pointer disappears when it isn't used. */
export function useIdlePointer() {
  const [quiet, set] = useState(false)
  useEffect(() => {
    let t = 0, x = -1, y = -1
    const h = (e: PointerEvent) => { if (e.screenX === x && e.screenY === y) return; x = e.screenX; y = e.screenY; set(false); clearTimeout(t); t = window.setTimeout(() => set(true), 2500) }
    addEventListener('pointermove', h)
    t = window.setTimeout(() => set(true), 2500)
    return () => { removeEventListener('pointermove', h); clearTimeout(t) }
  }, [])
  return quiet
}
