import { providerById } from '../../shared/providers'
import { ago, api, useTick, useUi } from '../lib'
import { Blocks, Cover, saveLine } from '../parts/bits'

const RANK = { conflict: 0, error: 1, working: 2, pending: 3, synced: 4, local: 4, none: 5, 'unknown-location': 6 }

export function Saves() {
  const { s, go, fail, chooseSave } = useUi()
  useTick(60_000)
  const cloud = s.cloud.status !== 'off'
  const games = s.games.filter((g) => !g.hidden && ((!g.missing && !g.away) || g.save.blocks.length)).sort((a, b) => RANK[a.save.state] - RANK[b.save.state] || (b.save.lastSavedAt ?? 0) - (a.save.lastSavedAt ?? 0) || a.title.localeCompare(b.title))
  // Games on one memory card have one save together.
  const cards = new Set<string>()
  const kept = games.filter((g) => !g.sharedSave || (!cards.has(g.sharedSave) && !!cards.add(g.sharedSave))).filter((g) => g.save.blocks.length || ['conflict', 'error', 'working'].includes(g.save.state))
  const rest = games.filter((g) => !g.save.blocks.length && (!g.system || g.lastPlayed) && !kept.includes(g))
  const name = providerById(s.cloud.provider)?.name
  return (
    <section className="saves">
      <header className="page-head">
        <div><h1>Saves</h1>
          <p className={s.cloud.status === 'error' ? 'bad' : ''}>{s.cloud.status === 'error' ? s.cloud.message : cloud ? `Connected to ${name}. ${s.cloud.lastSync ? `Last upload ${ago(s.cloud.lastSync)}.` : 'Nothing uploaded yet.'}` : 'Saves are only kept on this PC.'}</p></div>
        <div className="actions">{!cloud && <button className="primary" onClick={() => go({ page: 'settings', section: 'cloud' })}>Choose a cloud</button>}<button className="secondary" disabled={!!s.bulk} onClick={() => void api.backupAll().catch(fail)}>{s.bulk ? `Checking ${Math.min(s.bulk.done + 1, s.bulk.total)} of ${s.bulk.total}` : 'Back up everything now'}</button></div>
      </header>
      {!s.saveData.ready && s.saveData.message && <p className="note">{s.saveData.message}</p>}
      {!!kept.length && <ul className="save-rows">{kept.map((g) => {
        const l = saveLine(g.save, cloud)
        return (
          <li key={g.id}>
            <button className="save-open" onClick={() => go({ page: 'game', id: g.id })}><Cover g={g} small /><span><b>{g.sharedSave ?? g.title}</b><small className={l.tone}>{l.text}</small></span></button>
            <Blocks blocks={g.save.blocks} keep={s.settings.copies ? s.settings.keep : 1} />
            {g.save.state === 'conflict' ? <button className="primary" onClick={() => chooseSave(g.id)}>Choose</button> : <span className="faint">{g.save.lastSavedAt ? ago(g.save.lastSavedAt) : ''}</span>}
          </li>
        )
      })}</ul>}
      {!kept.length && <div className="empty small-empty"><p>No saves are kept yet. Play a game, or back up everything now.</p></div>}
      {!!kept.length && <p className="legend"><i className="full" />in the cloud <i className="here" />only on this PC</p>}
      {!!rest.length && <details><summary>{rest.length} {rest.length === 1 ? 'game' : 'games'} without a save</summary><ul className="plain">{rest.map((g) => <li key={g.id}><button className="link" onClick={() => go({ page: 'game', id: g.id })}>{g.title}</button><small className="faint">{saveLine(g.save, cloud).text}</small></li>)}</ul></details>}
    </section>
  )
}
