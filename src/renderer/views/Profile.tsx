import type { CSSProperties } from 'react'
import { providerById } from '../../shared/providers'
import { ago, api, hours, useLoad, useTick, useUi } from '../lib'
import { Avatar, useMe } from '../parts/people'
import { Cover, Icon } from '../parts/bits'
import { Badge } from '../parts/trophies'

/** You: how long you played, what you unlocked, and since when all of it is safe. */
export function Profile({ open }: { /** Fullscreen: what happens when a game is chosen. There are no links to other pages then. */ open?(id: string): void } = {}) {
  const { s, go, editProfile } = useUi()
  const me = useMe()
  const show = open ?? ((id: string) => go({ page: 'game', id }))
  useTick(60_000)
  const p = useLoad(() => api.profile(), [s.games, s.run?.phase, s.cloud.status])
  const cloud = providerById(s.cloud.provider)?.name
  const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`
  const most = Math.max(60, ...(p?.weeks.map((w) => w.minutes) ?? []))
  return (
    <section className="profile">
      <header className="profile-head">
        <Avatar name={me.name} src={me.avatar} state={me.state} size="big" />
        <div><h1>{me.name}</h1><p className={me.playing ? 'good' : ''}>{me.playing ? `Playing ${me.playing}${s.me.since ? `, started ${ago(s.me.since)}` : ''}` : me.signed ? 'Online' : 'Sign in to a store to see your friends and achievements here.'}</p></div>
        <button className="secondary" onClick={editProfile}><Icon name="pen" />Edit</button>
        {!me.signed && !open && <button className="primary" onClick={() => go({ page: 'settings', section: 'accounts' })}>Add accounts</button>}
      </header>
      {p && <>
        <div className="panel">
          <header className="panel-head"><div><h2>{p.minutes ? `${p.minutes < 60 ? plural(Math.round(p.minutes), 'minute', 'minutes') : `${hours(p.minutes)} ${hours(p.minutes) === '1' ? 'hour' : 'hours'}`} in ${plural(p.games, 'game', 'games')}` : 'No hours yet'}</h2>
            <p>{p.backupError && s.cloud.status !== 'off' ? `Your hours couldn’t be backed up. ${p.backupError}` : p.backedUp ? `Backed up to ${cloud} ${ago(p.backedUp)}${p.devices > 1 ? `, added up from ${p.devices} PCs` : ''}.` : s.cloud.status === 'off' ? open ? 'Kept on this PC only. Choose a cloud in the settings to back them up.' : <>Kept on this PC only. <button className="link" onClick={() => go({ page: 'settings', section: 'cloud' })}>Choose a cloud</button> to back them up with your saves.</> : 'The backup is on its way.'}</p></div></header>
          {p.weeks.some((w) => w.minutes) ? <><ol className="weeks" aria-label="Hours per week">{p.weeks.map((w, i) => (
            <li key={w.from}><b>{!w.minutes ? '' : w.minutes < 60 ? `${Math.round(w.minutes)} min` : `${hours(w.minutes)} h`}</b><i style={{ '--share': w.minutes ? Math.max(0.03, w.minutes / most) : 0 } as CSSProperties} /><span>{i === 7 ? 'This week' : new Date(w.from).toLocaleDateString([], { day: 'numeric', month: 'short' })}</span></li>
          ))}</ol>
          <p className="quiet-note">Hours per week, counted by this launcher.</p></> : <p className="quiet-note">Your hours per week show up here once you have played from this launcher.</p>}
        </div>
        {!!p.top.length && <div className="panel"><h2>Most played</h2>
          <ul className="top-list">{p.top.map((t) => { const g = s.games.find((x) => x.id === t.id); return <li key={t.id ?? t.title}><button disabled={!g} onClick={() => g && show(g.id)}>{g && <Cover g={g} small />}<b>{t.title}</b><i><i style={{ width: `${(t.minutes / p.top[0]!.minutes) * 100}%` }} /></i><span>{t.minutes < 60 ? `${Math.round(t.minutes)} min` : `${hours(t.minutes)} h`}</span></button></li> })}</ul></div>}
        {!!p.trophies.total && <div className="panel"><header className="panel-head"><div><h2>{plural(p.trophies.unlocked, 'achievement', 'achievements')}</h2><p>{p.trophies.perfect ? `${plural(p.trophies.perfect, 'game', 'games')} with everything unlocked` : `of ${p.trophies.total.toLocaleString()} in your games`}</p></div></header>
          <ul className="trophy-list">{p.recent.map((r) => <li key={`${r.gameId}/${r.name}`}><Badge t={{ icon: r.icon, done: true }} /><div><b>{r.name}</b><small>{r.about}</small></div><span>{ago(r.at)}<small>{r.gameId ? <button className="link" onClick={() => show(r.gameId!)}>{r.game}</button> : r.game}</small></span></li>)}</ul></div>}
      </>}
    </section>
  )
}
