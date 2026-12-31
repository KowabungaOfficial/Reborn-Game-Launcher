import { useEffect, useMemo, useState } from 'react'
import type { AccountId, FriendView } from '../../shared/types'
import { ago, api, useTick, useUi, web } from '../lib'
import { Dialog, Icon, Points, Pop } from './bits'

/** Who they are, or the first letters of the name when there is no picture. */
export function Avatar({ name, src, state, size }: { name: string; src?: string; state?: FriendView['state']; size?: 'big' | 'small' }) {
  const [bad, setBad] = useState<string>()
  const letters = name.replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?'
  return <span className={`avatar${size ? ` ${size}` : ''}`} data-state={state} aria-hidden="true">{src && bad !== src ? <img src={web(src)} alt="" loading="lazy" draggable={false} onError={() => setBad(src)} /> : <i>{letters}</i>}</span>
}

export const SERVICE: Record<AccountId, string> = { steam: 'Steam', epic: 'Epic', gog: 'GOG', amazon: 'Amazon', ea: 'EA', ubisoft: 'Ubisoft', battlenet: 'Battle.net', xbox: 'Xbox', zoom: 'ZOOM', gamejolt: 'Game Jolt', itch: 'itch.io', rockstar: 'Rockstar', riot: 'Riot', retro: 'RetroAchievements' }

/** What stands under a name. */
export const doing = (f: Pick<FriendView, 'state' | 'game' | 'last' | 'from'>) => (f.state === 'playing' ? `Playing ${f.game ?? 'a game'}` : f.state === 'online' ? 'Online' : f.state === 'away' ? 'Away' : f.state === 'unknown' ? `${SERVICE[f.from]} doesn’t say who is online` : f.last ? `Last seen ${ago(f.last)}` : 'Offline')

export function useMe() {
  const { s } = useUi()
  const signed = s.accounts.some((a) => a.status !== 'off')
  return { ...s.me, signed, state: (s.me.playing ? 'playing' : signed ? 'online' : 'offline') as FriendView['state'], line: s.me.playing ? `Playing ${s.me.playing}` : signed ? 'Online' : 'Add your accounts' }
}

/** What the launcher calls you, and your picture. Everything counts right away. */
export function ProfileForm({ first }: { first?: boolean }) {
  const { s, fail } = useUi()
  const me = useMe(), st = s.settings, own = st.profileName ?? ''
  const [name, setName] = useState(own)
  useEffect(() => setName(own), [own])
  const save = (n = name) => { if (n.trim() !== own) void api.setProfile({ name: n }).catch(fail) }
  // The names of the accounts, each only once.
  const named = s.accounts.filter((a, i, all) => a.user && all.findIndex((x) => x.user === a.user) === i), [picture, setPicture] = useState(false)
  return <>
    <div className="profile-form">
      <button type="button" className="face-now" aria-label="Change your picture" title="Change your picture" onClick={() => setPicture(true)}><Avatar name={name.trim() || s.me.usual} src={me.avatar} size="big" /><Icon name="pen" /></button>
      <label className="field"><span>Name</span><input autoFocus={first} data-first={first ? '' : undefined} spellCheck={false} autoComplete="off" maxLength={32} placeholder={s.me.usual} value={name} onChange={(e) => setName(e.target.value)} onBlur={() => save()} onKeyDown={(e) => { if (e.key === 'Enter') { save(); if (!document.documentElement.hasAttribute('data-big')) e.currentTarget.blur() } }} /></label>
    </div>
    {named.some((a) => a.user !== own) && <div className="name-picks">{named.map((a) => <button key={a.id} className="secondary" aria-pressed={(own || s.me.usual) === a.user} onClick={() => { setName(a.user!); save(a.user!) }}>{a.user}<small>{a.name}</small></button>)}</div>}
    <p className="quiet-note">Only this launcher shows it. Your friends see the name of your account in each store.</p>
    {picture && <PictureDialog name={name.trim() || s.me.usual} onClose={() => setPicture(false)} />}
  </>
}

/** Opens from the circle next to the name: a file, the picture of an account, or none. */
function PictureDialog({ name, onClose }: { name: string; onClose(): void }) {
  const { s, fail } = useUi(), me = useMe(), pic = s.settings.profilePicture
  const faces = s.accounts.filter((a) => a.user && a.avatar), chosen = typeof pic === 'number' ? 'own' : pic === 'none' ? 'none' : faces.find((a) => a.avatar === s.me.avatar)?.id
  const set = (picture: AccountId | 'none') => void api.setProfile({ picture }).then(onClose, fail)
  return <Dialog title="Your picture" onClose={onClose} actions={<button className="primary" autoFocus data-first="" onClick={() => void api.pickPicture().then((ok) => { if (ok) onClose() }, fail)}><Icon name="folder" />Choose a picture</button>}>
    <div className="faces">
      {chosen === 'own' && <span className="face-pick" aria-current="true"><Avatar name={name} src={me.avatar} size="big" /><small>Yours</small></span>}
      {faces.map((a) => <button key={a.id} className="face-pick" aria-pressed={chosen === a.id} aria-label={`The picture from ${a.name}`} onClick={() => set(a.id)}><Avatar name={a.user!} src={a.avatar} size="big" /><small>{SERVICE[a.id]}</small></button>)}
      <button className="face-pick" aria-pressed={chosen === 'none' || (!me.avatar && !faces.length)} aria-label="No picture, only letters" onClick={() => set('none')}><Avatar name={name} size="big" /><small>Letters</small></button>
    </div>
  </Dialog>
}

export function ProfileDialog({ onClose }: { onClose(): void }) {
  return <Dialog title="Your name and picture" onClose={onClose} actions={<button className="primary" onClick={onClose}>Done</button>}>
    <ProfileForm first />
    <p className="quiet-note">Click the circle to change the picture. Both are also under Settings, Profile.</p>
  </Dialog>
}

/** Stands under the name, once: whoever used it finds name and picture in the settings afterwards. */
export function NameButton({ big }: { big?: boolean }) {
  const { s, fail, editProfile } = useUi()
  if (s.settings.nameAsked) return null
  return <button className={big ? 'name-once big' : 'name-once'} tabIndex={big ? -1 : undefined} onClick={() => { void api.setSettings({ nameAsked: true }).catch(fail); editProfile() }}><Icon name="pen" />Change name</button>
}

/** Your name with what you play below it. Opens the list of friends. */
export function MeChip({ short }: { short?: boolean }) {
  const { s } = useUi()
  const me = useMe(), once = !s.settings.nameAsked && !short, playing = s.friends.filter((f) => f.state === 'playing').length, unread = s.chats.reduce((n, c) => n + c.unread, 0)
  return (
    <Pop icon="people" label="Friends" className="people" face={(open, flip) => <>
      <button type="button" className={`me${once ? ' once' : ''}${open ? ' on' : ''}${short ? ' short' : ''}`} aria-haspopup="menu" aria-expanded={open} aria-label={`${me.name}, ${me.line}, ${me.points.toLocaleString()} Achievement Points. Friends${playing ? `, ${playing} playing` : ''}${unread ? `, ${unread} unread` : ''}`} data-tip={short ? `${me.name}, ${me.line.toLowerCase()}` : undefined} onClick={flip}>
        <Avatar name={me.name} src={me.avatar} state={me.state} />
        <span className="me-text"><span><b>{me.name}</b><Points n={me.points} /></span><small className={me.playing ? 'good' : ''}>{me.line}</small></span>
        {unread ? <span className="badge unread" title={`${unread} unread ${unread === 1 ? 'message' : 'messages'}`}>{unread}</span> : !!playing && <span className="badge" title={`${playing} ${playing === 1 ? 'friend is' : 'friends are'} playing`}>{playing}</span>}
      </button>
      {once && <NameButton />}
    </>}>{(close) => <Friends close={close} />}</Pop>
  )
}

/** Friends from all accounts: who plays comes first. */
/** `big`: fullscreen shows these things itself, everything else leaves it through `close`. */
export function Friends({ close, big }: { close(): void; big?: { profile(): void; chat(friend?: string): void } }) {
  const { s, go } = useUi()
  const me = useMe()
  const [find, setFind] = useState('')
  useTick(60_000)
  const list = useMemo(() => { const w = find.trim().toLowerCase(); return w ? s.friends.filter((f) => f.name.toLowerCase().includes(w) || f.game?.toLowerCase().includes(w)) : s.friends }, [s.friends, find])
  const on = s.accounts.filter((a) => a.status !== 'off' && !['amazon', 'battlenet', 'zoom', 'itch'].includes(a.id) && (a.id !== 'rockstar' || !!a.web) && (a.id !== 'riot' || s.settings.riotLocal)), over = s.accounts.filter((a) => a.status === 'over')
  const groups: [string, FriendView[]][] = [['Playing', list.filter((f) => f.state === 'playing')], ['Online', list.filter((f) => f.state === 'online' || f.state === 'away')], ['Friends', list.filter((f) => f.state === 'unknown')], ['Offline', list.filter((f) => f.state === 'offline')]]
  const [all, setAll] = useState(false)
  useEffect(() => { if (find) setAll(true) }, [find])
  return <>
    <button className="people-me" role="menuitem" data-first={!!big || undefined} onClick={() => { if (big) return big.profile(); close(); go({ page: 'profile' }) }}>
      <Avatar name={me.name} src={me.avatar} state={me.state} size="big" />
      <span><b>{me.name}</b><small className={me.playing ? 'good' : ''}>{me.playing ? me.line : me.signed ? me.line : 'Not signed in'}</small><Points n={me.points} /></span><em>Profile</em>
    </button>
    {!!s.friends.length && <button className="people-chat" role="menuitem" onClick={() => { if (big) return big.chat(); close(); go({ page: 'chat' }) }}><Icon name="chat" />Messages{!!s.chats.some((c) => c.unread) && <i className="count">{s.chats.reduce((n, c) => n + c.unread, 0)}</i>}</button>}
    {over.map((a) => <p key={a.id} className="people-note warn">Your sign-in to {a.name} is over. <button className="link" onClick={() => { close(); go({ page: 'settings', section: 'accounts' }) }}>Sign in again</button></p>)}
    {!on.length ? <div className="people-none"><p>Sign in to Steam, Epic Games, GOG, EA, Ubisoft{s.platform === 'win32' ? ', Xbox' : ''} or Game Jolt to see your friends and what they play.</p><button className="primary" role="menuitem" onClick={() => { close(); go({ page: 'settings', section: 'accounts' }) }}>Add accounts</button></div>
      : !s.friends.length ? <p className="people-none">No friends on {on.map((a) => SERVICE[a.id]).join(', ')} yet.</p> : <>
        {s.friends.length > 12 && !big && <label className="search"><Icon name="search" /><input type="search" placeholder="Find a friend or game" aria-label="Find a friend or game" value={find} onChange={(e) => setFind(e.target.value)} /></label>}
        {groups.map(([title, rows]) => !!rows.length && <section key={title}>
          <p className="pop-title">{title} <span>{rows.length}</span></p>
          <ul>{((title === 'Offline' || title === 'Friends') && !all ? rows.slice(0, 5) : rows.slice(0, 300)).map((f) => <FriendRow key={f.id} f={f} many={on.length > 1} open={big?.chat ?? ((id) => { close(); go({ page: 'chat', friend: id }) })} />)}</ul>
          {(title === 'Offline' || title === 'Friends') && !all && rows.length > 5 && <button className="link people-more" onClick={() => setAll(true)}>Show all {rows.length}</button>}
        </section>)}
        {!list.length && <p className="people-none">Nobody matches “{find}”.</p>}
      </>}
  </>
}

function FriendRow({ f, many, open }: { f: FriendView; many: boolean; open(id: string): void }) {
  const { s } = useUi()
  const c = s.chats.find((x) => x.id === f.id)
  return <li className="friend" data-state={f.state}><button role="menuitem" disabled={f.from === 'battlenet'} title={f.note} onClick={() => open(f.id)}>
    <Avatar name={f.name} src={f.avatar} state={f.state} />
    <span><b>{f.name}</b><small>{doing(f)}</small></span>{c?.unread ? <i className="count" aria-label={`${c.unread} unread`}>{c.unread}</i> : many && <em>{SERVICE[f.from]}</em>}
  </button></li>
}

/** On a game's page: friends who play it right now. */
export function PlayingNow({ id }: { id: string }) {
  const { s, go } = useUi()
  const who = s.friends.filter((f) => f.gameId === id && f.state === 'playing')
  if (!who.length) return null
  return <button className="playing-now" title="Write to them" onClick={() => go({ page: 'chat', friend: who[0]!.id })}>{who.slice(0, 4).map((f) => <Avatar key={f.id} name={f.name} src={f.avatar} size="small" />)}<span>{who.length === 1 ? `${who[0]!.name} is playing this now` : who.length === 2 ? `${who[0]!.name} and ${who[1]!.name} are playing this now` : `${who[0]!.name} and ${who.length - 1} others are playing this now`}</span></button>
}
