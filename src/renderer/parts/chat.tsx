import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { ChatMessage, ChatView, FriendView, GameView } from '../../shared/types'
import { ago, api, byText, played, useTick, useUi } from '../lib'
import { Cover, Dialog, Icon } from './bits'
import { Avatar, doing, SERVICE } from './people'

/** One conversation, kept fresh while it is on the screen. */
export function useChat(id?: string): ChatView | undefined {
  const { fail } = useUi(), [v, set] = useState<ChatView>()
  useEffect(() => {
    set(undefined)
    if (!id) return
    let live = true
    const off = api.onChat((x) => { if (live && x.id === id) set(x) })
    api.chatOpen(id).then((x) => { if (live) set((o) => o ?? x) }, fail)
    return () => { live = false; off(); void api.chatClose(id) }
  }, [id])
  return v?.id === id ? v : undefined
}
export const unreadOf = (s: { chats: { unread: number }[] }) => s.chats.reduce((n, c) => n + c.unread, 0)

/** Everybody to write to: conversations first, the newest on top, then who is around. */
export function usePeople(find = '') {
  const { s } = useUi()
  return useMemo(() => {
    const by = new Map(s.chats.map((c) => [c.id, c])), w = find.trim().toLowerCase(), rank = { playing: 0, online: 1, away: 2, unknown: 3, offline: 4 }
    return s.friends.filter((f) => f.from !== 'battlenet' && (!w || f.name.toLowerCase().includes(w) || SERVICE[f.from].toLowerCase().includes(w))).map((f) => ({ f, c: by.get(f.id) }))
      .sort((a, b) => Number(!!b.c?.unread) - Number(!!a.c?.unread) || (b.c?.at ?? 0) - (a.c?.at ?? 0) || rank[a.f.state] - rank[b.f.state] || byText(a.f.name, b.f.name))
  }, [s.friends, s.chats, find])
}
export function PersonLine({ f, c }: { f: FriendView; c?: { unread: number; last?: string; mine?: boolean; typing?: boolean } }) {
  return <><Avatar name={f.name} src={f.avatar} state={f.state} />
    <span><b>{f.name}</b><small className={c?.unread ? 'fresh' : f.state === 'playing' && !c?.last ? 'good' : ''}>{c?.typing ? 'Writing…' : c?.last ? `${c.mine ? 'You: ' : ''}${c.last}` : doing(f)}</small></span>
    {c?.unread ? <i className="count" aria-label={`${c.unread} unread`}>{c.unread}</i> : <em>{SERVICE[f.from]}</em>}</>
}

const day = (t: number) => { const d = new Date(t), n = new Date(); const days = Math.round((new Date(n).setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 86_400_000); return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : d.toLocaleDateString([], days < 7 ? { weekday: 'long' } : { weekday: 'short', day: 'numeric', month: 'short', year: d.getFullYear() === n.getFullYear() ? undefined : 'numeric' }) }
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

/** Web addresses in a message can be opened. They leave the launcher, so the whole address is always shown. */
function Words({ text }: { text: string }) {
  return <p>{text.split(/(https?:\/\/[^\s<>"]+[^\s<>".,!?)\]'])/).map((t, i) => (i % 2 ? <button key={i} className="link" onClick={() => void api.openLink(t.replace(/^http:/, 'https:'))}>{t}</button> : t))}</p>
}

/** What an invite leads to: into the friend's game, or to the same game in this library. */
export function useInvite() {
  const { s, play, fail, go } = useUi()
  const start = (gameId?: string) => { const g = s.games.find((x) => x.id === gameId); if (g) play(g.id) }
  return {
    word: (i: { gameId?: string; joins: boolean }) => { const g = s.games.find((x) => x.id === i.gameId); return i.joins ? 'Join' : g ? (g.away ? 'Download' : 'Play') : undefined },
    take: (friend: string, m: ChatMessage) => void api.join(friend, m.id).then((ok) => { if (!ok) start(m.invite?.gameId) }, fail),
    answer: (id: string, yes: boolean, friend: string) => void api.answerInvite(id, yes).then((r) => { if (!yes || r.joined) return; if (r.gameId) start(r.gameId); else go({ page: 'chat', friend }) }, fail),
  }
}

export function Messages({ v, name }: { v: ChatView; name: string }) {
  const { fail, s } = useUi(), box = useRef<HTMLDivElement>(null), stick = useRef(true), tall = useRef(0), asking = useRef(false), inv = useInvite()
  const last = v.messages.at(-1)?.id, first = v.messages[0]?.id
  // Stays at the newest message, unless the person looks at older ones. Older ones appear above without moving the rest.
  useLayoutEffect(() => { const b = box.current!; if (stick.current) b.scrollTop = b.scrollHeight }, [last, v.messages.length, v.typing, v.loading])
  useLayoutEffect(() => { const b = box.current!; if (!stick.current && tall.current) b.scrollTop += b.scrollHeight - tall.current; tall.current = b.scrollHeight }, [first])
  useEffect(() => { const b = box.current!, o = new ResizeObserver(() => { if (stick.current) b.scrollTop = b.scrollHeight }); o.observe(b); return () => o.disconnect() }, [])
  const scroll = () => {
    const b = box.current!
    stick.current = b.scrollHeight - b.scrollTop - b.clientHeight < 60
    if (b.scrollTop < 120 && v.more && !v.loading && !asking.current) { asking.current = true; tall.current = b.scrollHeight; void api.chatOlder(v.id).catch(fail).finally(() => { asking.current = false }) }
  }
  return <div className="messages" ref={box} onScroll={scroll} tabIndex={-1} role="log" aria-label={`Messages with ${name}`}>
    {v.loading && !v.messages.length && <p className="chat-none">Getting your messages…</p>}
    {!v.loading && !v.messages.length && !v.error && <p className="chat-none">No messages with {name} yet.</p>}
    {v.messages.map((m, i) => {
      const p = v.messages[i - 1], fresh = !p || day(p.at) !== day(m.at), gap = fresh || p.mine !== m.mine || m.at - p.at > 5 * 60_000, n = v.messages[i + 1], end = !n || n.mine !== m.mine || n.at - m.at > 5 * 60_000 || day(n.at) !== day(m.at), word = m.invite && inv.word(m.invite)
      return <div key={m.id} className={`msg${m.mine ? ' mine' : ''}${gap ? ' first' : ''}${m.state ? ` ${m.state}` : ''}`}>
        {fresh && <h3>{day(m.at)}</h3>}
        {m.invite ? <div className="invite"><Icon name="controller" /><div><b>{m.invite.title}</b><small>{m.mine ? 'You sent an invite' : `${name} wants to play`}</small></div>{!m.mine && word && <button className="primary" disabled={!!s.run && word === 'Play'} onClick={() => inv.take(v.id, m)}>{word}</button>}</div> : <Words text={m.text} />}
        {m.state === 'failed' ? <small className="bad">{m.why ?? 'This wasn’t sent.'} <button className="link" onClick={() => void api.chatAgain(v.id, m.id, true).catch(fail)}>Try again</button> <button className="link" onClick={() => void api.chatAgain(v.id, m.id, false).catch(fail)}>Delete</button></small>
          : end && <small>{m.state === 'sending' ? 'Sending…' : clock(m.at)}</small>}
      </div>
    })}
    {v.typing && <p className="chat-typing">{name} is writing…</p>}
  </div>
}

const drafts = new Map<string, string>()
/** Where a message is written. What isn't sent yet stays when another conversation is opened. */
export function Writer({ v, name, input, quick }: { v: ChatView; name: string; input?: RefObject<HTMLTextAreaElement | null>; quick?: string[] }) {
  const { fail } = useUi(), [text, set] = useState(() => drafts.get(v.id) ?? ''), own = useRef<HTMLTextAreaElement>(null), ref = input ?? own
  useEffect(() => { if (text) drafts.set(v.id, text); else drafts.delete(v.id) }, [text])
  useLayoutEffect(() => { const t = ref.current; if (t) { t.style.height = '0'; t.style.height = `${Math.min(150, t.scrollHeight + 2)}px` } }, [text])
  const off = !!v.error && !v.messages.length, long = text.trim().length > v.limit
  const send = (words = text) => { if (!words.trim() || words.trim().length > v.limit) return; if (words === text) set(''); void api.chatSend(v.id, words).catch(fail) }
  return <form className="writer" onSubmit={(e) => { e.preventDefault(); send() }}>
    {quick && <div className="quick">{quick.map((q) => <button key={q} type="button" className="secondary" disabled={off} onClick={() => send(q)}>{q}</button>)}</div>}
    <div className="write"><textarea ref={ref} rows={1} data-first="" disabled={off} placeholder={`Write to ${name}`} aria-label={`Write to ${name}`} value={text} onChange={(e) => set(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() } }} />
      {text.length > v.limit * .8 && <small className={long ? 'bad' : 'faint'}>{v.limit - text.trim().length}</small>}
      <button className="primary square" aria-label="Send" disabled={off || !text.trim() || long}><Icon name="send" /></button></div>
  </form>
}

/** This store doesn't let other apps into its chat. */
export function OnlyThere({ v, f }: { v: ChatView; f: FriendView }) {
  const { fail, go } = useUi(), [has, set] = useState<boolean>()
  const id = ({ ea: 'ea', ubisoft: 'ubisoft', rockstar: 'rockstar' } as Record<string, string>)[f.from]
  useEffect(() => { let live = true; void api.launchers().then((x) => { if (live) set(x.apps.find((a) => a.id === id)?.state === 'here') }, () => {}); return () => { live = false } }, [id])
  return <div className="chat-away"><Icon name="chat" /><h2>{SERVICE[f.from]} keeps its chat to itself</h2><p>{v.app?.why} You can still see here what {f.name} plays.</p>
    {has !== undefined && <button className="primary" onClick={() => (has && id ? void api.launcherOpen(id).catch(fail) : go({ page: 'settings', section: 'launchers' }))}>{has ? `Open ${v.app?.name}` : `Get ${v.app?.name}`}</button>}</div>
}

/** Which game to invite a friend to. */
export function InviteDialog({ f, onClose }: { f: FriendView; onClose(): void }) {
  const { s, fail } = useUi(), [find, setFind] = useState(''), [busy, setBusy] = useState(false)
  const now = s.run?.phase === 'running' ? s.run.gameId : undefined
  const games = useMemo(() => {
    const w = find.trim().toLowerCase(), theirs = f.gameId
    const rank = (g: GameView) => (g.id === now ? 0 : g.id === theirs ? 1 : 2)
    return s.games.filter((g) => !g.missing && !g.hidden && (!w || g.title.toLowerCase().includes(w))).sort((a, b) => rank(a) - rank(b) || Number(a.away) - Number(b.away) || (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0) || byText(a.title, b.title)).slice(0, w ? 60 : 12)
  }, [s.games, find, now, f.gameId])
  const send = (g: GameView) => { setBusy(true); void api.invite(f.id, g.id).then((r) => { onClose(); if (r.how === 'real') said(`${f.name} got an invite into ${r.title}.`); else if (r.how === 'copy') said(`The invite is copied. Paste it into the chat.`) }, (e) => { setBusy(false); fail(e) }) }
  const said = (text: string) => dispatchEvent(new CustomEvent('say', { detail: text }))
  // Outside of the conversation, so that it looks like every other dialog.
  return createPortal(<Dialog title={`Invite ${f.name} to a game`} onClose={onClose}>
    <label className="search"><Icon name="search" /><input type="search" placeholder="Search your games" aria-label="Search your games" value={find} onChange={(e) => setFind(e.target.value)} /></label>
    {games.length ? <ul className="invite-list">{games.map((g, i) => <li key={g.id}><button disabled={busy} autoFocus={!i} data-first={!i || undefined} onClick={() => send(g)}><Cover g={g} small /><span><b>{g.title}</b><small>{g.id === now ? 'You play this now' : g.id === f.gameId ? `${f.name} plays this now` : g.away ? 'Not installed' : played(g.minutes, g.lastPlayed)}</small></span></button></li>)}</ul> : <p className="faint">{find ? `Nothing matches “${find}”.` : 'No games in your library yet.'}</p>}
  </Dialog>, document.body)
}

/** The friend at the top of their conversation, with what can be done together. */
export function ChatHead({ v, f, pad }: { v?: ChatView; f: FriendView; pad?: boolean }) {
  const { s, go, fail } = useUi(), [asking, setAsking] = useState(false)
  const g = f.gameId ? s.games.find((x) => x.id === f.gameId) : undefined
  return <header className="chat-head"><Avatar name={f.name} src={f.avatar} state={f.state} size="big" />
    <div><h2>{f.name}</h2><p className={f.state === 'playing' ? 'good' : 'faint'}>{doing(f)}{g ? <>. <button className="link" onClick={() => go({ page: 'game', id: g.id })}>In your library</button></> : f.state === 'playing' || f.state === 'unknown' ? '' : `, ${SERVICE[f.from]}`}</p></div>
    {f.join && <button className={pad ? 'secondary' : 'primary'} onClick={() => void api.join(f.id).catch(fail)}><Icon name="play" fill />Join</button>}
    {v && v.how !== 'app' && <button className="secondary invite-to" onClick={() => setAsking(true)}><Icon name="controller" />Invite to a game</button>}
    {asking && <InviteDialog f={f} onClose={() => setAsking(false)} />}
  </header>
}

/** Somebody wants to play. Shown when nothing else is open and no game runs. */
export function InviteCard({ big }: { big: boolean }) {
  const { s, go } = useUi(), inv = useInvite()
  useTick(30_000)
  const n = s.invites.findLast((x) => Date.now() - x.at < 30 * 60_000)
  if (!n) return null
  const word = inv.word(n), yes = () => inv.answer(n.id, true, n.friend), no = () => inv.answer(n.id, false, n.friend)
  const reply = () => { void api.answerInvite(n.id, false).catch(() => {}); go({ page: 'chat', friend: n.friend }) }
  if (big) return <Dialog key={n.id} title={`${n.name} invites you`} onClose={no} actions={<><button className="ghost" onClick={no}>Not now</button><button className="secondary" onClick={reply}>Write back</button>{word && <button className="primary" autoFocus data-first="" onClick={yes}>{word}</button>}</>}>
    <div className="invited"><Avatar name={n.name} src={n.avatar} size="big" /><p><b>{n.title}</b><small className="faint">{ago(n.at)}</small></p></div></Dialog>
  return <aside className="invite-card" role="alertdialog" aria-label={`${n.name} invites you to ${n.title}`}><Avatar name={n.name} src={n.avatar} /><p><b>{n.name}</b><span>invites you to {n.title}</span></p>
    <div className="actions">{word && <button className="primary" onClick={yes}>{word}</button>}<button className="secondary" onClick={reply}>Write back</button><button className="ghost" onClick={no}>Not now</button></div></aside>
}
