import { useEffect, useState } from 'react'
import type { MedalChoice, MedalSource, TrophyList, TrophyView } from '../../shared/types'
import { ago, api, useUi, web } from '../lib'
import { Dialog, Icon, Points } from './bits'

const share = (n: number) => `${n < 1 ? '<1' : Math.round(n)}%`

/** What was unlocked last comes first, then what is nearly done, then the rest. */
export function sortTrophies(items: TrophyView[]): { got: TrophyView[]; open: TrophyView[] } {
  return { got: items.filter((t) => t.done).sort((a, b) => (b.at ?? 0) - (a.at ?? 0)), open: items.filter((t) => !t.done).sort((a, b) => (b.share ?? 0) - (a.share ?? 0) || Number(!!a.hidden) - Number(!!b.hidden) || (b.rarity ?? 0) - (a.rarity ?? 0)) }
}

export function Badge({ t }: { t: Pick<TrophyView, 'icon' | 'gray' | 'done' | 'hidden'> }) {
  const [bad, setBad] = useState(false)
  const src = t.done ? t.icon : t.gray ?? t.icon
  return <span className={`trophy-icon${t.done ? '' : ' locked'}`} aria-hidden="true">{src && !bad && !(t.hidden && !t.done && !t.gray) ? <img src={src.startsWith('art:') ? src : web(src)} alt="" loading="lazy" draggable={false} onError={() => setBad(true)} /> : <Icon name="trophy" />}</span>
}

/** A game's list. What was kept is there at once, the newest follows. */
export function useTrophies(id: string): { list?: TrophyList | null; error?: string; set(l: TrophyList | null): void } {
  const { s } = useUi(), [list, setList] = useState<TrophyList | null>(), [error, setError] = useState<string>(), running = s.run?.gameId === id, g = s.games.find((x) => x.id === id)
  useEffect(() => {
    let live = true
    void api.trophies(id).then((l) => { if (live && l) setList((x) => x ?? l) }, () => {})
    api.trophies(id, true).then((l) => { if (live) { setList(l); setError(undefined) } }, (e) => { if (live) { setError((e as Error).message); setList((x) => x ?? null) } })
    return () => { live = false }
  }, [id, running, running ? g?.trophies?.unlocked : 0, s.settings.medals, s.accounts.map((a) => a.status).join()])
  return { list, error, set: setList }
}

/** On the game's page: the latest ones, and the way to all of them. */
export function Trophies({ id }: { id: string }) {
  const { go } = useUi(), { list, error, set } = useTrophies(id), [choose, setChoose] = useState(false)
  if (!list?.items.length) return null
  const { got, open } = sortTrophies(list.items), n = list.items.length, rows = got.slice(0, 4), all = () => go({ page: 'trophies', id })
  return (
    <div className="panel trophies">
      <header className="panel-head"><div><h2>Achievements</h2><p>{got.length === n ? `All ${n} unlocked` : `${got.length} of ${n} unlocked`}<Points n={got.reduce((x, t) => x + (t.points ?? 0), 0)} of={list.items.reduce((x, t) => x + (t.points ?? 0), 0)} /></p></div>{list.source ? <button className="ghost" onClick={() => setChoose(true)}>Change the list</button> : list.page && <button className="ghost" onClick={() => void api.openLink(list.page!)}>RetroAchievements</button>}</header>
      <progress max={n} value={got.length} aria-label={`${got.length} of ${n} unlocked`} />
      <ul className="trophy-list">{[...rows, ...open.slice(0, Math.max(0, 4 - rows.length))].map((t) => <TrophyRow key={t.id} t={t} />)}</ul>
      <button className="link" onClick={all}>{list.source?.hand ? `Show all ${n}, and tick them off` : `Show all ${n}`}</button>
      {list.note && <p className="quiet-note">{list.note}</p>}
      {error && <p className="quiet-note">As of {ago(list.at)}. {error}</p>}
      {choose && <ListChooser id={id} now={list.source} onDone={set} onClose={() => setChoose(false)} />}
    </div>
  )
}

/** In a game's options, when nothing has a list for it by itself. */
export function NoTrophies({ id }: { id: string }) {
  const [choose, setChoose] = useState(false), { go } = useUi()
  return <div className="row"><div><b>Achievements</b><p className="help">No list was found for this game. You can choose one yourself, and tick them off as you play.</p></div><button className="secondary" onClick={() => setChoose(true)}>Choose a list</button>
    {choose && <ListChooser id={id} onDone={(l) => l && go({ page: 'trophies', id })} onClose={() => setChoose(false)} />}</div>
}

/** `tick`: the launcher keeps this list, and the game may not tell what was unlocked. */
export function TrophyRow({ t, tick, bare }: { t: TrophyView; tick?(on: boolean): void; bare?: boolean }) {
  const secret = t.hidden && !t.done && !bare
  return <li className={t.done ? '' : 'locked'}><Badge t={bare ? { ...t, hidden: false } : t} />
    <div><b>{secret ? 'Hidden achievement' : t.name}</b><small>{secret ? 'It shows itself when you unlock it.' : t.about}</small>{!t.done && !!t.share && <progress max={1} value={t.share} aria-label={share(t.share * 100)} />}</div>
    <span className="when">{tick && !t.done ? <button className="secondary" aria-label={`Tick off ${secret ? 'this hidden achievement' : t.name}`} onClick={() => tick(true)}><Icon name="check" />Tick off</button> : <>{t.done ? (t.at ? ago(t.at) : 'Unlocked') : 'Locked'}{tick && <button className="link" aria-label={`Take back ${t.name}`} onClick={() => tick(false)}>Undo</button>}</>}{t.rarity !== undefined && <small>{share(t.rarity)} of players</small>}</span>{t.points !== undefined && <Points n={t.points} />}</li>
}

/** Another list for a game, by its name, by a link or from a file. */
export function ListChooser({ id, now, onDone, onClose }: { id: string; now?: MedalSource; onDone(l: TrophyList | null): void; onClose(): void }) {
  const { s } = useUi(), g = s.games.find((x) => x.id === id)!, [words, setWords] = useState(''), [rows, setRows] = useState<MedalChoice[]>(), [error, setError] = useState<string>(), [busy, setBusy] = useState(false)
  const find = (w?: string) => { setRows(undefined); setError(undefined); api.medalLists(id, w).then(setRows, (e) => { setRows([]); setError((e as Error).message) }) }
  useEffect(() => find(), [id])
  const go = async (f: () => Promise<TrophyList | null>, done = true) => { setBusy(true); setError(undefined); try { const l = await f(); onDone(l); if (done || l) return onClose() } catch (e) { setError((e as Error).message) } setBusy(false) }
  return <Dialog title={`Achievements of ${g.title}`} onClose={onClose} actions={<>
    <button className="ghost" disabled={busy} onClick={() => void go(() => api.medalFile(id))}>From a file</button>
    {now && <button className="secondary" disabled={busy} onClick={() => void go(() => api.medalPick(id, null))}>None for this game</button>}</>}>
    <p>Pick the list that fits. {now?.kind === 'game' ? 'Right now it is the game’s own.' : now ? `Right now it is the one of “${now.name}”.` : ''}</p>
    <form className="with-button" onSubmit={(e) => { e.preventDefault(); find(words.trim() || undefined) }}><label className="search grow"><Icon name="search" /><input type="search" autoFocus placeholder="A name, or a link from Steam or RetroAchievements" aria-label="A name, or a link from Steam or RetroAchievements" value={words} onChange={(e) => setWords(e.target.value)} /></label><button className="secondary">Search</button></form>
    {error ? <p className="bad">{error}</p> : !rows ? <p className="quiet-note">Looking…</p> : !rows.length && <p className="quiet-note">Nothing with achievements has this name.</p>}
    {!!rows?.length && <ul className="lines">{rows.map((r) => <li key={`${r.kind}${r.id}`}><div><b>{r.title}</b><small className="faint">{r.note}</small></div><button className="secondary" disabled={busy} onClick={() => void go(() => api.medalPick(id, r))}>Use it</button></li>)}</ul>}
    {now?.picked && <button className="link" disabled={busy} onClick={() => void go(() => api.medalPick(id))}>Let the launcher find one again</button>}
  </Dialog>
}
