import { useEffect, useMemo, useState } from 'react'
import type { AccountId, FriendView } from '../../shared/types'
import { ago, useTick, useUi, web } from '../lib'
import { Icon, Pop } from './bits'

/** Who they are, or the first letters of the name when there is no picture. */
export function Avatar({ name, src, state, size }: { name: string; src?: string; state?: FriendView['state']; size?: 'big' | 'small' }) {
  const [bad, setBad] = useState<string>()
  const letters = name.replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?'
  return <span className={`avatar${size ? ` ${size}` : ''}`} data-state={state} aria-hidden="true">{src && bad !== src ? <img src={web(src)} alt="" loading="lazy" draggable={false} onError={() => setBad(src)} /> : <i>{letters}</i>}</span>
}

export const SERVICE: Record<AccountId, string> = { steam: 'Steam', epic: 'Epic', gog: 'GOG', amazon: 'Amazon', ea: 'EA', ubisoft: 'Ubisoft', battlenet: 'Battle.net', xbox: 'Xbox', retro: 'RetroAchievements' }

/** What stands under a name. */
export const doing = (f: Pick<FriendView, 'state' | 'game' | 'last'>) => (f.state === 'playing' ? `Playing ${f.game ?? 'a game'}` : f.state === 'online' ? 'Online' : f.state === 'away' ? 'Away' : f.last ? `Last seen ${ago(f.last)}` : 'Offline')

export function useMe() {
  const { s } = useUi()
  const signed = s.accounts.some((a) => a.status !== 'off')
  return { ...s.me, signed, state: (s.me.playing ? 'playing' : signed ? 'online' : 'offline') as FriendView['state'], line: s.me.playing ? `Playing ${s.me.playing}` : signed ? 'Online' : 'Add your accounts' }
}

/** Your name with what you play below it. Opens the list of friends. */
export function MeChip({ short }: { short?: boolean }) {
  const { s } = useUi()
  const me = useMe(), playing = s.friends.filter((f) => f.state === 'playing').length
  return (
    <Pop icon="people" label="Friends" className="people" face={(open, flip) => (
      <button type="button" className={`me${open ? ' on' : ''}${short ? ' short' : ''}`} aria-haspopup="menu" aria-expanded={open} aria-label={`${me.name}, ${me.line}. Friends${playing ? `, ${playing} playing` : ''}`} data-tip={short ? `${me.name}, ${me.line.toLowerCase()}` : undefined} onClick={flip}>
        <Avatar name={me.name} src={me.avatar} state={me.state} />
        <span className="me-text"><b>{me.name}</b><small className={me.playing ? 'good' : ''}>{me.line}</small></span>
        {!!playing && <span className="badge" title={`${playing} ${playing === 1 ? 'friend is' : 'friends are'} playing`}>{playing}</span>}
      </button>
    )}>{(close) => <Friends close={close} />}</Pop>
  )
}

/** Friends from all accounts: who plays comes first. */
/** `big`: fullscreen shows these things itself, everything else leaves it through `close`. */
export function Friends({ close, big }: { close(): void; big?: { profile(): void; open(id: string): void } }) {
  const { s, go } = useUi()
  const me = useMe()
  const [find, setFind] = useState('')
  useTick(60_000)
  const list = useMemo(() => { const w = find.trim().toLowerCase(); return w ? s.friends.filter((f) => f.name.toLowerCase().includes(w) || f.game?.toLowerCase().includes(w)) : s.friends }, [s.friends, find])
  const on = s.accounts.filter((a) => a.status !== 'off' && !['amazon', 'ea', 'ubisoft', 'battlenet'].includes(a.id)), over = s.accounts.filter((a) => a.status === 'over')
  const groups: [string, FriendView[]][] = [['Playing', list.filter((f) => f.state === 'playing')], ['Online', list.filter((f) => f.state === 'online' || f.state === 'away')], ['Offline', list.filter((f) => f.state === 'offline')]]
  const [all, setAll] = useState(false)
  useEffect(() => { if (find) setAll(true) }, [find])
  return <>
    <button className="people-me" role="menuitem" data-first={!!big || undefined} onClick={() => { if (big) return big.profile(); close(); go({ page: 'profile' }) }}>
      <Avatar name={me.name} src={me.avatar} state={me.state} size="big" />
      <span><b>{me.name}</b><small className={me.playing ? 'good' : ''}>{me.playing ? me.line : me.signed ? me.line : 'Not signed in'}</small></span><em>Profile</em>
    </button>
    {over.map((a) => <p key={a.id} className="people-note warn">Your sign-in to {a.name} is over. <button className="link" onClick={() => { close(); go({ page: 'settings', section: 'accounts' }) }}>Sign in again</button></p>)}
    {!on.length ? <div className="people-none"><p>Sign in to {s.platform === 'win32' ? 'Steam, Epic Games, GOG or Xbox' : 'Steam, Epic Games or GOG'} to see your friends and what they play.</p><button className="primary" role="menuitem" onClick={() => { close(); go({ page: 'settings', section: 'accounts' }) }}>Add accounts</button></div>
      : !s.friends.length ? <p className="people-none">No friends on {on.map((a) => SERVICE[a.id]).join(', ')} yet.</p> : <>
        {s.friends.length > 12 && !big && <label className="search"><Icon name="search" /><input type="search" placeholder="Find a friend or game" aria-label="Find a friend or game" value={find} onChange={(e) => setFind(e.target.value)} /></label>}
        {groups.map(([title, rows]) => !!rows.length && <section key={title}>
          <p className="pop-title">{title} <span>{rows.length}</span></p>
          <ul>{(title === 'Offline' && !all ? rows.slice(0, 5) : rows.slice(0, 300)).map((f) => <FriendRow key={f.id} f={f} many={on.length > 1} open={big?.open ?? ((id) => { close(); go({ page: 'game', id }) })} />)}</ul>
          {title === 'Offline' && !all && rows.length > 5 && <button className="link people-more" onClick={() => setAll(true)}>Show all {rows.length}</button>}
        </section>)}
        {!list.length && <p className="people-none">Nobody matches “{find}”.</p>}
      </>}
  </>
}

function FriendRow({ f, many, open }: { f: FriendView; many: boolean; open(id: string): void }) {
  const { s } = useUi()
  const g = f.gameId ? s.games.find((x) => x.id === f.gameId) : undefined
  return <li className="friend" data-state={f.state}><button role="menuitem" disabled={!g} title={f.note} onClick={() => g && open(g.id)}>
    <Avatar name={f.name} src={f.avatar} state={f.state} />
    <span><b>{f.name}</b><small>{doing(f)}</small></span>{many && <em>{SERVICE[f.from]}</em>}
  </button></li>
}

/** On a game's page: friends who play it right now. */
export function PlayingNow({ id }: { id: string }) {
  const { s } = useUi()
  const who = s.friends.filter((f) => f.gameId === id && f.state === 'playing')
  if (!who.length) return null
  return <p className="playing-now">{who.slice(0, 4).map((f) => <Avatar key={f.id} name={f.name} src={f.avatar} size="small" />)}<span>{who.length === 1 ? `${who[0]!.name} is playing this now` : who.length === 2 ? `${who[0]!.name} and ${who[1]!.name} are playing this now` : `${who[0]!.name} and ${who.length - 1} others are playing this now`}</span></p>
}
