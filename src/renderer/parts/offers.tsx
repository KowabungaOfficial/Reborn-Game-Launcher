import { useState } from 'react'
import type { AppState, ModView } from '../../shared/types'
import { api, bytes, useUi } from '../lib'
import { Dialog, Icon } from './bits'
import { Notes } from './Notes'

const page = (m: ModView) => `https://github.com/${m.repo}`

export function ModFacts({ m }: { m: ModView }) {
  return <div className="mod-facts">
    <div><h3>What it fixes</h3><ul>{m.fixes.map((f) => <li key={f}><Icon name="check" />{f}</li>)}</ul></div>
    <div><h3>What it adds</h3><ul>{m.adds.map((f) => <li key={f}><Icon name="plus" />{f}</li>)}</ul></div>
  </div>
}

/** "You have this game. Would you like the mod for it?" */
export function ModOffer({ m }: { m: ModView }) {
  const { fail } = useUi()
  const answer = (a: 'yes' | 'no' | 'never') => void api.modAnswer(m.gameId, m.id, a).catch(fail)
  return (
    <Dialog wide title={`Install ${m.name}?`} onClose={() => answer('no')} actions={<>
      <button className="ghost" onClick={() => answer('never')}>Don’t ask again</button><span className="grow" />
      <button className="secondary" onClick={() => answer('no')}>No</button>
      {m.manual ? <button className="primary" onClick={() => { void api.openLink(page(m)); answer('no') }}>Show me how</button> : <button className="primary" onClick={() => answer('yes')}>Yes, install it</button>}
    </>}>
      <p>You have {m.game}. This mod by KowabungaOfficial fixes and extends it. {m.note}</p>
      <ModFacts m={m} />
      <p className="quiet-note">Version {m.version}{m.size ? `, ${bytes(m.size)}` : ''}. {m.manual ? 'On Linux this one is installed by hand; its page has the steps. ' : ''}<button className="link" onClick={() => void api.openLink(page(m))}>Read more on GitHub</button></p>
    </Dialog>
  )
}

/** On the game's page: install, update or remove the mod at any time. */
export function ModPanel({ m }: { m: ModView }) {
  const { s, fail } = useUi()
  const [remove, setRemove] = useState(false)
  const g = s.games.find((x) => x.id === m.gameId)
  const install = () => void api.modInstall(m.gameId, m.id).catch(fail)
  const [busy, setBusy] = useState(false)
  const inSteam = () => { setBusy(true); void api.modSteam(m.gameId).catch(fail).finally(() => setBusy(false)) }
  return (
    <div className="panel">
      <header className="panel-head"><div><h2>{m.name}</h2><p className={m.state === 'installed' ? 'good' : m.error ? 'bad' : ''}>
        {m.state === 'busy' ? (m.share !== undefined ? `Downloading… ${Math.round(m.share * 100)}%` : 'Installing…') : m.error ?? (m.state === 'installed' ? `Installed${m.installed ? `, version ${m.installed}` : ''}` : m.state === 'update' ? `${m.installed} --> ${m.version}` : `Version ${m.version} is available for this game`)}</p></div>
        <div className="actions">
          {m.state === 'offer' && (m.manual ? <button className="secondary" onClick={() => void api.openLink(page(m))}>Show me how</button> : <button className="primary" onClick={install}>Install</button>)}
          {m.state === 'update' && <button className="primary" onClick={install}>Update</button>}
          {(m.state === 'installed' || m.state === 'update') && <button className="secondary" onClick={() => setRemove(true)}>Remove</button>}
        </div>
      </header>
      {m.state === 'busy' && <progress value={m.share} max={1} aria-label={`Installing ${m.name}`} />}
      {m.steam && !m.steam.done && <div className="note"><p>Steam starts this game, so Steam has to know what the mod needs. The launcher can write it into the game’s launch options. Steam restarts once for that.</p><div className="actions"><button className="primary" disabled={busy} onClick={inSteam}>{busy ? 'One moment…' : 'Set it in Steam'}</button><button className="ghost" onClick={() => void api.copyText(m.steam!.line)}>Copy the line instead</button></div></div>}
      {!!m.sets && (!m.steam || m.steam.done) && <p className="quiet-note">Set for Linux, as the mod’s page asks: {m.sets.map((x) => <code key={x}>{x}</code>)}</p>}
      <details open={m.state === 'offer' || undefined}><summary>What it does</summary><ModFacts m={m} />{m.note && <p className="quiet-note">{m.note}</p>}<button className="link" onClick={() => void api.openLink(page(m))}>Read more on GitHub</button></details>
      {remove && <Dialog title={`Remove ${m.name}?`} onClose={() => setRemove(false)} actions={m.installed ? <button className="primary" onClick={() => { setRemove(false); void api.modRemove(m.gameId).catch(fail) }}>{m.removal ? 'I did that, remove it' : 'Remove'}</button> : <button className="secondary" onClick={() => g && void api.openPath(g.installDir)}>Open the game’s folder</button>}>
        {m.removal && <p>{m.removal}</p>}
        <p>{m.installed ? 'Its files are deleted and the game’s own files come back. Your saves stay.' : 'This mod wasn’t installed by the launcher, so remove it the way its page explains.'}</p>
      </Dialog>}
    </div>
  )
}

/** What came with each version, the newest first. */
function Changes({ list, from }: { list: NonNullable<AppState['news']>['changes']; from: string }) {
  if (!list.some((c) => c.notes)) return <p className="quiet-note">This release has no description.</p>
  const day = (t?: number) => (t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : '')
  return <div className="changes"><h3>What’s new since {from}</h3>{list.map((c) => <section key={c.version}>{list.length > 1 && <h4>{c.version}{c.at && <small>{day(c.at)}</small>}</h4>}<Notes text={c.notes.replace(/^\s*(\*\*|#+\s*)v?[\d.]+(\*\*)?\s*\n/, '')} /></section>)}</div>
}

/** The launcher updated itself without a question. This says what it brought. */
export function NewsDialog() {
  const { s, fail } = useUi(), close = () => void api.newsRead().catch(fail)
  if (!s.news) return null
  return <Dialog title={`Reborn Game Launcher is now version ${s.version}`} onClose={close} actions={<button className="primary" autoFocus data-first="" onClick={close}>OK</button>}><Changes list={s.news.changes} from={s.news.from} /></Dialog>
}

/** Like in Sunset Overdrive Reborn: 1.0.0 --> 1.0.1, Yes, No, Never Show Again. Plus what is new since the version that is installed. */
export function UpdateDialog() {
  const { s, fail } = useUi()
  const u = s.update
  const busy = ['downloading', 'unpacking', 'restarting'].includes(u.status)
  const percent = u.share !== undefined ? ` ${Math.round(u.share * 100)}%` : ''
  const doing = u.status === 'downloading' ? `Downloading…${percent}${u.size && u.share !== undefined ? ` (${bytes(u.size * u.share)} of ${bytes(u.size)})` : ''}` : u.status === 'unpacking' ? `Getting the new version ready…${percent}` : 'Restarting. Reborn Game Launcher opens again in the same place.'
  const answer = (a: 'yes' | 'no' | 'never') => void api.updateAnswer(a).catch(fail)
  return (
    <Dialog title="A new version of Reborn Game Launcher" onClose={busy ? undefined : () => answer('no')} actions={busy ? (u.status === 'restarting' ? undefined : <button className="secondary" onClick={() => void api.updateCancel()}>Cancel</button>) : <>
      <button className="ghost" onClick={() => answer('never')}>Never show again</button><span className="grow" />
      <button className="secondary" onClick={() => answer('no')}>No</button>
      <button className="primary" onClick={() => answer('yes')}>{u.manual ? 'Yes, show me' : 'Yes, update now'}</button>
    </>}>
      <p className="versions" aria-label={`From version ${u.current} to version ${u.version}`}><span>{u.current}</span><i aria-hidden="true">--&gt;</i><b>{u.version}</b></p>
      {busy && <div className="update-progress" role="status"><progress value={u.share} max={1} aria-label="Update" /><p>{doing}</p></div>}
      {u.error && <p className="bad">{u.error}</p>}
      <Changes list={u.changes ?? []} from={u.current} />
      {!busy && <p className="quiet-note">{u.manual ? (s.portable ? 'The launcher may not change its own folder here. Download the new version, and keep your “data” folder.' : 'This version came from your package manager, so update it there.') : 'The launcher updates itself right here, then restarts in the same place. Your library, settings and saves stay.'}</p>}
    </Dialog>
  )
}
