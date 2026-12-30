import { useEffect, useState } from 'react'
import type { TrophyList, TrophyView } from '../../shared/types'
import { ago, api, useUi, web } from '../lib'
import { Icon } from './bits'

const share = (n: number) => `${n < 1 ? '<1' : Math.round(n)}%`

/** What was unlocked last comes first, then what is nearly done, then the rest. */
export function sortTrophies(items: TrophyView[]): { got: TrophyView[]; open: TrophyView[] } {
  return { got: items.filter((t) => t.done).sort((a, b) => (b.at ?? 0) - (a.at ?? 0)), open: items.filter((t) => !t.done).sort((a, b) => (b.share ?? 0) - (a.share ?? 0) || Number(!!a.hidden) - Number(!!b.hidden) || (b.rarity ?? 0) - (a.rarity ?? 0)) }
}

export function Badge({ t }: { t: Pick<TrophyView, 'icon' | 'gray' | 'done' | 'hidden'> }) {
  const [bad, setBad] = useState(false)
  const src = t.done ? t.icon : t.gray ?? t.icon
  return <span className={`trophy-icon${t.done ? '' : ' locked'}`} aria-hidden="true">{src && !bad && !(t.hidden && !t.done && !t.gray) ? <img src={web(src)} alt="" loading="lazy" draggable={false} onError={() => setBad(true)} /> : <Icon name="trophy" />}</span>
}

/** A game's achievements. Kept ones are shown at once, fresh ones follow. */
export function Trophies({ id }: { id: string }) {
  const { s } = useUi()
  const [list, setList] = useState<TrophyList | null>()
  const [error, setError] = useState<string>()
  const [all, setAll] = useState(false)
  const running = s.run?.gameId === id
  useEffect(() => {
    let live = true
    void api.trophies(id).then((l) => { if (live && l) setList((x) => x ?? l) }, () => {})
    api.trophies(id, true).then((l) => { if (live) { setList(l); setError(undefined) } }, (e) => { if (live) setError((e as Error).message) })
    return () => { live = false }
  }, [id, running, s.accounts.map((a) => a.status).join()])
  if (!list?.items.length) return null
  const { got, open } = sortTrophies(list.items), n = list.items.length
  const rows = all ? got : got.slice(0, 4), more = all ? open : open.slice(0, Math.max(0, 4 - rows.length))
  return (
    <div className="panel trophies">
      <header className="panel-head"><div><h2>Achievements</h2><p>{got.length === n ? `All ${n} unlocked` : `${got.length} of ${n} unlocked`}</p></div>{list.page && <button className="ghost" onClick={() => void api.openLink(list.page!)}>RetroAchievements</button>}</header>
      <progress max={n} value={got.length} aria-label={`${got.length} of ${n} unlocked`} />
      <ul className="trophy-list">{[...rows, ...more].map((t) => <Row key={t.id} t={t} />)}</ul>
      {n > 4 && <button className="link" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${n}`}</button>}
      {list.note && <p className="quiet-note">{list.note}</p>}
      {error && <p className="quiet-note">As of {ago(list.at)}. {error}</p>}
    </div>
  )
}

function Row({ t }: { t: TrophyView }) {
  const secret = t.hidden && !t.done
  return <li className={t.done ? '' : 'locked'}><Badge t={t} />
    <div><b>{secret ? 'Hidden achievement' : t.name}</b><small>{secret ? 'It shows itself when you unlock it.' : t.about}</small>{!t.done && !!t.share && <progress max={1} value={t.share} aria-label={share(t.share * 100)} />}</div>
    <span>{t.done ? (t.at ? ago(t.at) : 'Unlocked') : 'Locked'}{t.rarity !== undefined && <small>{share(t.rarity)} of players</small>}</span></li>
}
