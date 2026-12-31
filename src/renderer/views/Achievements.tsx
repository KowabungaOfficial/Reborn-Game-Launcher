import { useMemo, useState } from 'react'
import { providerById } from '../../shared/providers'
import type { TrophyPage } from '../../shared/types'
import { ago, api, byText, fromName, useLoad, useUi } from '../lib'
import { Cover, Icon, Select, Switch } from '../parts/bits'
import { Accounts, WowCharacter } from '../parts/accounts'
import { Badge, ListChooser, sortTrophies, TrophyRow, useTrophies } from '../parts/trophies'
import { SERVICE } from '../parts/people'

type Row = TrophyPage['games'][number]
type Show = 'all' | 'going' | 'done'
type Order = 'last' | 'near' | 'name'
const things = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`
const whence = (r: Pick<Row, 'from'>) => (r.from === 'own' ? 'Kept by the launcher' : r.from ? SERVICE[r.from] : '')

/** All achievements in one place, whichever store or emulator they are from. */
export function Achievements({ id, pick, big }: { id?: string; /** Fullscreen keeps the chosen game itself. */ pick?(id?: string): void; big?: boolean }) {
  const { go } = useUi(), to = pick ?? ((x?: string) => go({ page: 'trophies', id: x }))
  return id ? <OneGame id={id} key={id} back={() => to()} big={big} /> : <Overview to={to} big={big} />
}

function Overview({ to, big }: { to(id: string): void; big?: boolean }) {
  const { s, go } = useUi(), p = useLoad(() => api.trophyPage(), [s.games, s.run?.phase, s.cloud.status])
  const [show, setShow] = useState<Show>('all'), [order, setOrder] = useState<Order>(() => (localStorage.getItem('medal-order') as Order) || 'last'), [words, setWords] = useState('')
  const rows = useMemo(() => {
    const w = words.trim().toLowerCase(), share = (r: Row) => r.unlocked / r.total
    return (p?.games ?? []).filter((r) => (show === 'all' || (show === 'done' ? r.unlocked === r.total : r.unlocked > 0 && r.unlocked < r.total)) && (!w || r.title.toLowerCase().includes(w)))
      .sort((a, b) => (order === 'last' ? (b.last ?? 0) - (a.last ?? 0) || share(b) - share(a) : order === 'near' ? Number(share(a) === 1) - Number(share(b) === 1) || share(b) - share(a) : 0) || byText(a.title, b.title))
  }, [p, show, order, words])
  if (!p) return <section className="medals" />
  const tab = (v: Show, label: string) => <button role="tab" aria-selected={show === v} data-first={v === 'all' || undefined} onClick={() => setShow(v)}>{label}</button>
  const cloud = providerById(s.cloud.provider)?.name
  return <section className="medals">
    <header className="medals-head"><div><h1>Achievements</h1><p>{p.total ? `${p.unlocked.toLocaleString()} of ${p.total.toLocaleString()} unlocked in ${things(p.games.length, 'game', 'games')}${p.perfect ? `, ${p.perfect} complete` : ''}` : 'From every store, emulator and recompiled game, in one place.'}</p></div>
      <button className="secondary" onClick={() => go({ page: 'settings', section: 'medals' })}><Icon name="gear" />Where they come from</button></header>
    {!p.games.length ? <div className="panel medals-none"><h2>None yet</h2><p>Sign in to your stores to see what you unlocked there. For other games on this PC, the launcher looks for a list by their name.</p><div className="actions"><button className="primary" onClick={() => go({ page: 'settings', section: 'accounts' })}>Sign in to a store</button><button className="secondary" onClick={() => go({ page: 'settings', section: 'medals' })}>RetroAchievements and others</button></div></div> : <>
      {!!p.recent.length && <><h2>Unlocked lately</h2><ul className="medal-strip">{p.recent.slice(0, 6).map((r) => <li key={`${r.gameId}/${r.name}`}><button title={r.about} onClick={() => to(r.gameId)}><Badge t={{ icon: r.icon, done: true }} /><span><b>{r.name}</b><small>{r.game}</small><small className="faint">{ago(r.at)}</small></span></button></li>)}</ul></>}
      <div className="medal-bar"><div className="segments" role="tablist" aria-label="Which games">{tab('all', 'All games')}{tab('going', 'In progress')}{tab('done', 'Complete')}</div>
        {!big && <label className="search"><Icon name="search" /><input type="search" placeholder="Search" aria-label="Search games with achievements" value={words} onChange={(e) => setWords(e.target.value)} /></label>}
        <Select quiet label="Order" value={order} options={[{ value: 'last', label: 'Unlocked last' }, { value: 'near', label: 'Nearly complete' }, { value: 'name', label: 'By name' }]} onChange={(v) => { setOrder(v as Order); localStorage.setItem('medal-order', v) }} /></div>
      {rows.length ? <ul className="medal-games">{rows.map((r) => { const g = s.games.find((x) => x.id === r.id); return <li key={r.id}><button onClick={() => to(r.id)}>{g ? <Cover g={g} small /> : <span />}<span><b>{r.title}</b><small className="faint">{[whence(r), r.last ? `last one ${ago(r.last)}` : ''].filter(Boolean).join(', ')}</small></span><progress max={r.total} value={r.unlocked} aria-hidden="true" /><span className={r.unlocked === r.total ? 'full' : ''}>{r.unlocked === r.total && <Icon name="check" />}{r.unlocked} of {r.total}</span></button></li> })}</ul> : <p className="quiet-note">{words ? `Nothing matches “${words}”.` : show === 'done' ? 'No game is complete yet.' : 'Nothing here.'}</p>}
      {!!p.own && <p className="quiet-note">{p.backupError && s.cloud.status !== 'off' ? `What the launcher keeps itself couldn’t be backed up. ${p.backupError}` : p.backedUp && s.cloud.status !== 'off' ? `What the launcher keeps itself is backed up to ${cloud}, last ${ago(p.backedUp)}${p.devices > 1 ? `, from ${p.devices} PCs` : ''}.` : s.cloud.status === 'off' ? <>What the launcher keeps itself is only on this PC. <button className="link" onClick={() => go({ page: 'settings', section: 'cloud' })}>Choose a cloud</button> to back it up.</> : 'The backup is on its way.'}</p>}
    </>}
  </section>
}

function OneGame({ id, back, big }: { id: string; back(): void; big?: boolean }) {
  const { s, go, fail } = useUi(), g = s.games.find((x) => x.id === id), { list, error, set } = useTrophies(id)
  const [show, setShow] = useState<'all' | 'got' | 'open'>('all'), [bare, setBare] = useState(false), [choose, setChoose] = useState(false)
  if (!g) return <section className="medals"><button className="ghost" onClick={back}><Icon name="back" />All achievements</button></section>
  const items = list?.items ?? [], { got, open } = sortTrophies(items), n = items.length, hand = !!list?.source?.hand
  const rows = show === 'got' ? got : show === 'open' ? open : [...got, ...open], hidden = open.some((t) => t.hidden)
  const tab = (v: typeof show, label: string) => <button role="tab" aria-selected={show === v} onClick={() => setShow(v)}>{label}</button>
  const tick = (medal: string) => (on: boolean) => void api.medalTick(id, medal, on).then(set, fail)
  return <section className="medals">
    <button className="ghost medals-back" data-first="" onClick={back}><Icon name="back" />All achievements</button>
    <header className="medals-game"><button className="medals-cover" title={`Open ${g.title}`} aria-label={`Open ${g.title}`} onClick={() => go({ page: 'game', id })}><Cover g={g} /></button>
      <div><h1>{g.title}</h1><p>{n ? `${got.length === n ? `All ${n}` : `${got.length} of ${n}`} unlocked` : list === null ? 'No achievements yet' : 'Looking…'}<span className="faint">{n ? `, ${list!.from === 'own' ? 'kept by the launcher' : SERVICE[list!.from]}` : `, ${fromName(g)}`}</span></p>
        {!!n && <progress max={n} value={got.length} aria-label={`${got.length} of ${n} unlocked`} />}
        {list?.note && <p className="quiet-note">{list.note}</p>}
        {error && <p className="quiet-note">{list ? `As of ${ago(list.at)}. ` : ''}{error}</p>}
        <div className="actions"><button className="secondary" onClick={() => go({ page: 'game', id })}>Open the game</button>{(list?.source || list === null) && <button className="ghost" onClick={() => setChoose(true)}>{list ? 'Change the list' : 'Choose a list'}</button>}{list?.page && <button className="ghost" onClick={() => void api.openLink(list.page!)}>RetroAchievements</button>}</div></div></header>
    {!!n && <><div className="medal-bar"><div className="segments" role="tablist" aria-label="Which achievements">{tab('all', 'All')}{tab('got', 'Unlocked')}{tab('open', 'Locked')}</div>{hidden && <button className="link" onClick={() => setBare(!bare)}>{bare ? 'Hide the hidden ones' : 'Show the hidden ones'}</button>}</div>
      {rows.length ? <ul className="trophy-list roomy">{rows.map((t) => <TrophyRow key={t.id} t={t} bare={bare} tick={hand ? tick(t.id) : undefined} />)}</ul> : <p className="quiet-note">{show === 'got' ? 'Nothing unlocked yet.' : 'You have all of them.'}</p>}</>}
    {choose && <ListChooser id={id} now={list?.source} onDone={set} onClose={() => setChoose(false)} />}
    {big && <span />}
  </section>
}

/** In the settings: every place that achievements come from, apart from the stores. */
export function AchievementSettings() {
  const { s, go, fail } = useUi(), st = s.settings, set = (p: Partial<typeof st>) => void api.setSettings(p).catch(fail)
  const stores = s.accounts.filter((a) => a.user && !['retro', 'amazon', 'zoom', 'itch', 'battlenet'].includes(a.id)).map((a) => a.name)
  return <>
    <p className="help">{stores.length ? `Those of ${stores.length > 1 ? `${stores.slice(0, -1).join(', ')} and ${stores.at(-1)}` : stores[0]} come from your accounts.` : 'Those of Steam, Epic, GOG, EA, Ubisoft, Xbox, Game Jolt and Rockstar come from your accounts.'} <button className="link" onClick={() => go({ page: 'settings', section: 'accounts' })}>Accounts</button></p>
    <h3>Emulator games</h3>
    <Accounts only={['retro']} />
    <p className="quiet-note">Trophies and achievements that RPCS3, shadPS4 and Xenia keep themselves show up without an account.</p>
    <h3>Recompiled games</h3>
    <Switch label="Recomp Achievements" on={st.recomps} help="Recompiled console games that support it tell the launcher what you unlock. This stays in the launcher; its online profiles and leaderboards aren’t part of it." onChange={(v) => set({ recomps: v })} />
    <p className="quiet-note">Games made with ReXGlue work too. <button className="link" onClick={() => void api.openLink('https://github.com/elripalda/RecompAchievements').catch(fail)}>About Recomp Achievements</button>. Games on <button className="link" onClick={() => void api.openLink('https://recompachievements.org').catch(fail)}>RecompAchievements.org</button> report to that site themselves.</p>
    <h3>All other games</h3>
    <Switch label="Look for achievements of games that have none" on={st.medals} help="For games from discs, installers, folders and stores without achievements. The launcher looks at Steam for a list with the same name, and keeps what you unlock here and in your cloud backup." onChange={(v) => set({ medals: v })} />
    <Switch label="Tell me when I unlock one" on={st.medalNotes} help="For games that report to the launcher while they run." onChange={(v) => set({ medalNotes: v })} />
    <WowCharacter />
  </>
}
