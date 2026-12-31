import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Ask } from '../../shared/types'
import { focus, steer, useGamepad, type Press } from '../gamepad'
import { api, played, useTick, useUi, type Route } from '../lib'
import { Batteries } from '../parts/Batteries'
import { Cover, Dialog, Icon, Points, type IconName } from '../parts/bits'
import { DownloadList } from '../parts/downloads'
import { Glyph, useButtons } from '../parts/glyphs'
import { Avatar, Friends, useMe } from '../parts/people'
import { Achievements } from './Achievements'
import { BigChat, type BigChatPad } from './BigChat'
import { Clock, useIdlePointer } from './Big'

type Part = 'medals' | 'friends' | 'chat' | 'downloads'
const things = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** The launcher over a running game. On the left where to go, on the right the achievements, friends, messages and downloads. */
export function Over({ route }: { route: Route }) {
  const { s, fail } = useUi(), pad = !!useButtons(), me = useMe(), quiet = useIdlePointer()
  const g = s.games.find((x) => x.id === s.run?.gameId)
  const [part, setPart] = useState<Part>('medals'), [medals, setMedals] = useState<string | undefined>(g?.id), [friend, setFriend] = useState<string>(), [closing, setClosing] = useState(false), [asked, setAsked] = useState(0)
  const rail = useRef<HTMLElement>(null), page = useRef<HTMLElement>(null), talk = useRef<BigChatPad>(null)
  useTick(20_000)
  const unread = s.chats.reduce((n, c) => n + c.unread, 0), on = s.friends.filter((f) => f.state !== 'offline' && f.state !== 'unknown').length, playing = s.friends.filter((f) => f.state === 'playing').length, busy = s.downloads.filter((d) => d.status === 'running' || d.status === 'waiting')
  const leave = (a?: Ask) => void api.overLeave(a ? 'launcher' : undefined, a).catch(fail)
  const enter = () => setTimeout(() => focus(page.current?.querySelector<HTMLElement>('.quick button:not(:disabled), .chat-away .primary, [data-first]') ?? page.current?.querySelector<HTMLElement>('button:not(:disabled), textarea, input')))
  const toRail = () => focus(rail.current?.querySelector<HTMLElement>(`[data-part="${part}"]`) ?? rail.current?.querySelector<HTMLElement>('.primary'))
  const chat = (id?: string) => { setFriend(id); setPart('chat') }

  // Opened, or opened somewhere: by a click on a pop-up, for a message, or by a link on one of the pages.
  useLayoutEffect(() => {
    if (route.page === 'library') { setPart('medals'); setMedals(g?.id); setClosing(false); setTimeout(() => focus(rail.current?.querySelector<HTMLElement>('.primary'))) }
    else if (route.page === 'trophies') { setPart('medals'); setMedals(route.id); enter() }
    else if (route.page === 'chat') { chat(route.friend); enter() }
    else leave(route.page === 'game' ? { game: route.id } : { page: route })
  }, [route])
  useEffect(() => { if (!medals && g && route.page === 'library') setMedals(g.id) }, [g?.id])
  useEffect(() => { if (part === 'downloads' && !s.downloads.length && !s.fetches.length) setPart('medals') }, [s.downloads.length, s.fetches.length])

  const parts: Part[] = ['medals', ...(s.friends.length || s.accounts.some((a) => a.status !== 'off') ? ['friends' as const] : []), ...(s.friends.length ? ['chat' as const] : []), ...(s.downloads.length || s.fetches.length ? ['downloads' as const] : [])]
  const press = (p: Press) => {
    const dialog = [...document.querySelectorAll('dialog[open]')].at(-1)
    if (dialog) return steer(dialog, p, () => dialog.dispatchEvent(new Event('cancel', { cancelable: true })))
    const inside = !!page.current?.contains(document.activeElement)
    if ((p === 'lb' || p === 'rb') && !(inside && part === 'chat')) { const n = parts[(parts.indexOf(part) + (p === 'lb' ? parts.length - 1 : 1)) % parts.length]!; setPart(n); setTimeout(() => focus(rail.current?.querySelector<HTMLElement>(`[data-part="${n}"]`))); return }
    if (!inside) {
      if (p === 'b') return leave()
      if (p === 'right') return void enter()
      if (p === 'left') return
      if (p === 'lt' || p === 'rt') return steer(page.current!, p, () => {})
      steer(rail.current!, p, () => {})
      const at = (document.activeElement as HTMLElement | null)?.dataset.part as Part | undefined
      if ((p === 'up' || p === 'down') && at) setPart(at)
      return
    }
    if (part === 'chat') return talk.current?.press(p)
    const before = document.activeElement
    steer(page.current!, p, toRail)
    // Nothing further to the left: the way back to the menu.
    if (p === 'left' && document.activeElement === before && !(before instanceof HTMLInputElement)) toRail()
  }
  useGamepad(true, press)
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {})
  onKey.current = (e) => {
    if (document.querySelector('dialog[open]') || e.ctrlKey || e.altKey || e.metaKey) return
    const t = e.target as HTMLElement, typing = t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement
    if (e.key === 'Escape') { e.preventDefault(); if (page.current?.contains(t)) toRail(); else leave() } else if (!typing && e.key.startsWith('Arrow') && !t.matches('[role=combobox]')) { e.preventDefault(); press(e.key.slice(5).toLowerCase() as Press) }
  }
  useEffect(() => { const h = (e: KeyboardEvent) => onKey.current(e); addEventListener('keydown', h); return () => removeEventListener('keydown', h) }, [])

  const item = (p: Part, icon: IconName, label: string, note?: ReactNode, count?: number) => <button data-part={p} aria-current={part === p ? 'page' : undefined} onClick={() => { if (p === 'medals') setMedals(g?.id); if (p === 'chat') setFriend(undefined); setPart(p); if (pad) enter() }}><Icon name={icon} /><span>{label}{note && <small>{note}</small>}</span>{!!count && <i className="count">{count}</i>}</button>
  const minutes = s.run ? Math.max(0, Math.floor((Date.now() - s.run.since) / 60_000)) : 0, art = g?.hero ?? g?.cover
  const close = (force: boolean) => { setClosing(false); setAsked(Date.now()); void api.closeGame(force).catch(fail) }
  const again = Date.now() - asked < 120_000
  return (
    <div className={`tv over${quiet ? ' quiet' : ''}`}>
      <div className="over-shade" aria-hidden="true">{art && <i style={{ backgroundImage: `url("${art}")` }} />}</div>
      <header className="big-bar">
        <div className="big-start"><span className="big-me"><Avatar name={me.name} src={me.avatar} state={me.state} /><span><b>{me.name}</b><small className="good">{me.line}</small></span><Points n={me.points} /></span></div>
        <Clock />
        <div className="big-end"><Batteries big /><button className="tool" tabIndex={-1} aria-label="Back to the game" onClick={() => leave()}><Icon name="close" /></button></div>
      </header>
      <div className="over-main">
        <nav className="over-rail" ref={rail} aria-label="Over the game">
          {g && <div className="over-game"><Cover g={g} small /><div><h1>{g.title}</h1><p>{minutes < 1 ? 'Just started' : `${played(minutes)} this time`}</p>{g.minutes + minutes > 0 && <p className="faint">{played(g.minutes + minutes)} in all</p>}</div></div>}
          <button className="primary" data-first onClick={() => leave()}><Icon name="play" />Back to the game</button>
          <div className="over-list">
            {item('medals', 'trophy', 'Achievements', g?.trophies?.total ? `${g.trophies.unlocked} of ${g.trophies.total}` : undefined)}
            {parts.includes('friends') && item('friends', 'people', 'Friends', playing ? `${things(on, 'online', 'online')}, ${playing} playing` : on ? `${on} online` : 'Nobody is online')}
            {parts.includes('chat') && item('chat', 'chat', 'Messages', unread ? `${unread} unread` : undefined, unread)}
            {parts.includes('downloads') && item('downloads', 'download', 'Downloads', busy.length ? things(busy.length, 'running', 'running') : 'Nothing running')}
          </div>
          <div className="over-list end">
            <button onClick={() => leave({})}><Icon name="home" /><span>Open the launcher</span></button>
            <button onClick={() => setClosing(true)}><Icon name="power" /><span>{again ? 'End the game' : 'Close the game'}</span></button>
          </div>
        </nav>
        <section className="over-page" ref={page} aria-label={{ medals: 'Achievements', friends: 'Friends', chat: 'Messages', downloads: 'Downloads' }[part]}>
          {part === 'medals' && <div className="big-details"><Achievements id={medals} pick={(x) => { setMedals(x); page.current?.querySelector('.big-details')?.scrollTo(0, 0); enter() }} big /></div>}
          {part === 'friends' && <div className="big-details"><div className="big-panel people over-people"><Friends big={{ profile: () => leave({ page: { page: 'profile' } }), chat: (id) => { chat(id); enter() } }} close={() => {}} /></div></div>}
          {part === 'chat' && <BigChat pad={talk} friend={friend} held={pad} pick={setFriend} close={toRail} calm />}
          {part === 'downloads' && <div className="big-details"><div className="big-panel over-people"><h2>Downloads</h2><DownloadList /></div></div>}
        </section>
      </div>
      <footer className="big-hints">
        <span className="hint">{pad ? <Glyph p="dpad" /> : <><Glyph p="up" /><Glyph p="down" /></>}Move</span><span className="hint"><Glyph p="a" k="Enter" />Select</span>
        {pad && <span className="hint"><Glyph p="lb" /><Glyph p="rb" />{part === 'chat' ? 'Switch' : 'Switch page'}</span>}
        <span className="grow" />
        <button className="hint" tabIndex={-1} onClick={() => leave()}><Glyph p="guide" k={s.device.overKey ? 'Shift F8' : 'Esc'} />Back to the game</button>
      </footer>
      {closing && g && <Dialog title={again ? `End ${g.title} now?` : `Close ${g.title}?`} onClose={() => setClosing(false)} actions={<><button className="ghost" data-first onClick={() => setClosing(false)}>Keep playing</button><button className="primary" onClick={() => close(again)}>{again ? 'End it' : 'Close it'}</button></>}>
        <p>{again ? 'It was asked to close and is still running. Ending it stops it at once.' : 'Save in the game first. What it hasn’t saved is lost.'}</p>
      </Dialog>}
    </div>
  )
}
