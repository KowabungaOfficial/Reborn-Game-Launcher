import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChatView, FriendView } from '../../shared/types'
import type { Shop } from '../../shared/shops'
import { api, useUi } from '../lib'
import { Icon, IconButton } from '../parts/bits'
import { ChatHead, Messages, OnlyThere, PersonLine, useChat, usePeople, Writer } from '../parts/chat'
import { SERVICE } from '../parts/people'
import { usePage } from './Shops'

/** Friends on the left, one conversation on the right, from all stores together. */
export function Chat({ friend }: { friend?: string }) {
  const { s, go } = useUi(), [find, setFind] = useState('')
  const people = usePeople(find), f = s.friends.find((x) => x.id === friend), v = useChat(f?.id), list = useRef<HTMLElement>(null)
  // Coming here without a choice opens the newest conversation. The order may change afterwards, the choice doesn't.
  useEffect(() => { if (!f && people[0]?.c) go({ page: 'chat', friend: people[0].f.id }) }, [])
  return <section className="chat">
    <nav aria-label="Conversations" ref={list}>
      <label className="search"><Icon name="search" /><input type="search" placeholder="Find a friend" aria-label="Find a friend" value={find} onChange={(e) => setFind(e.target.value)} /></label>
      <ul>{people.slice(0, 300).map(({ f: x, c }) => <li key={x.id} className="friend" data-state={x.state}><button aria-current={x.id === f?.id ? 'page' : undefined} onClick={() => go({ page: 'chat', friend: x.id })}><PersonLine f={x} c={c} /></button></li>)}</ul>
      {!people.length && <p className="people-none">{find ? `Nobody matches “${find}”.` : 'No friends yet.'}</p>}
      {!s.settings.chat && <p className="people-note">The chat is switched off. <button className="link" onClick={() => void api.setSettings({ chat: true })}>Switch it on</button></p>}
    </nav>
    {f ? <div className="chat-main" key={f.id}><ChatHead v={v} f={f} />{v && (v.how === 'here' ? <Here v={v} f={f} /> : v.how === 'page' ? <There v={v} f={f} /> : <OnlyThere v={v} f={f} />)}</div>
      : <div className="chat-away"><Icon name="chat" /><h2>Pick a friend</h2><p>Messages from Steam, Epic, GOG, Xbox, Game Jolt and Riot come together here.</p><button className="secondary" onClick={() => go({ page: 'settings', section: 'accounts' })}>Accounts</button></div>}
  </section>
}

function Here({ v, f }: { v: ChatView; f: FriendView }) {
  const { go } = useUi(), [page, setPage] = useState(false)
  if (page && v.page) return <There v={v} f={f} />
  return <>
    {v.error && <p className="chat-error"><span>{v.error}</span>{v.page ? <button className="link" onClick={() => setPage(true)}>Use {SERVICE[f.from]}’s own chat page</button> : f.from === 'epic' && !/sign in/i.test(v.error) ? <button className="link" onClick={() => go({ page: 'settings', section: 'launchers' })}>Epic’s own launcher</button> : <button className="link" onClick={() => go({ page: 'settings', section: 'accounts' })}>Open accounts</button>}</p>}
    <Messages v={v} name={f.name} /><Writer v={v} name={f.name} />
  </>
}

/** The store's own page for messages. It runs apart from the launcher, like the stores do. */
function There({ v, f }: { v: ChatView; f: FriendView }) {
  const { fail } = useUi(), p = v.page!, box = useRef<HTMLDivElement>(null)
  const shop = useMemo(() => ({ id: `chat-${f.from}`, name: SERVICE[f.from], home: p.url, partition: p.partition }) as unknown as Shop, [f.from, p.url])
  const { state, view, retry } = usePage(shop, box, p.url)
  return <>
    <div className="chat-note"><span>{p.note}</span><IconButton icon="back" label="Back" disabled={!state.back} onClick={() => view.current?.goBack()} /><IconButton icon="reload" label="Load again" onClick={() => (state.error ? retry() : view.current?.reload())} /><IconButton icon="globe" label="Open in your browser" onClick={() => void api.openLink(state.url).catch(fail)} /></div>
    <div className="shop-page" data-loading={state.loading || undefined}><div className="shop-view" ref={box} hidden={!!state.error} />{state.error && <div className="shop-error"><p>{state.error}</p><button className="primary" onClick={retry}>Try again</button></div>}</div>
  </>
}
