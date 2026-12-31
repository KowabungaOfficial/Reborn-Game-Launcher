import { useEffect, useRef, useState } from 'react'
import type { DownloadView, FetchView, GameView, InstallPlan } from '../../shared/types'
import { api, bytes, left, useUi } from '../lib'
import { Cover, Dialog, Icon, IconButton, Pop, Select } from './bits'

export const downloadOf = (list: DownloadView[], id: string) => list.find((d) => d.gameId === id && d.status !== 'done')
const pct = (d: DownloadView) => (d.share !== undefined ? `${Math.floor(d.share * 100)}%` : '')
const KIND = { install: 'Downloading', update: 'Updating', repair: 'Checking the files' }

/** One line about a download, for example "43%, 12 MB/s, 4 min left". */
export function progressLine(d: DownloadView): string {
  if (d.status === 'waiting') return 'Waiting for its turn'
  if (d.status === 'paused') return d.message ?? `Paused${d.share ? ` at ${pct(d)}` : ''}`
  if (d.status === 'failed') return d.message ?? 'It didn’t work'
  if (d.status === 'done') return d.kind === 'install' ? 'Ready to play' : 'Done'
  if (d.message) return d.share ? `${d.message}, ${pct(d)}` : `${d.message}…`
  return [pct(d) || KIND[d.kind], d.speed ? `${bytes(d.speed)}/s` : '', left(d.left)].filter(Boolean).join(', ')
}

/** The same in one or two words, for the line under a cover. */
export const shortLine = (d: DownloadView) => d.status === 'failed' ? 'Download stopped' : d.status === 'waiting' ? 'Waiting' : d.status === 'paused' ? (d.message ? 'Waiting for you' : progressLine(d)) : pct(d) || KIND[d.kind].replace('Checking the files', 'Checking')

/** The icon in the bar, with a ring that fills up. Only there while there is something to see. */
export function DownloadsButton() {
  const { s } = useUi()
  const all = s.downloads, now = all.find((d) => d.status === 'running'), open = all.filter((d) => d.status !== 'done').length, failed = all.some((d) => d.status === 'failed')
  const files = s.fetches, busy = files.some((f) => f.state === 'running')
  if (!all.length && !files.length) return null
  const share = now?.share ?? (now || !busy ? undefined : fileShare(files.find((f) => f.state === 'running')!)), label = now ? `Downloads, ${now.title} ${pct(now)}` : 'Downloads'
  return (
    <Pop icon="download" label="Downloads" className="downs" face={(on, flip) => (
      <button type="button" className={`tool ring${on ? ' on' : ''}${failed ? ' warn' : ''}`} data-tip="Downloads" aria-label={label} aria-haspopup="menu" aria-expanded={on} onClick={flip}>
        <svg viewBox="0 0 34 34" aria-hidden="true">{(now || busy) && <circle cx="17" cy="17" r="15" />}{!!share && <circle cx="17" cy="17" r="15" pathLength="100" strokeDasharray={`${share * 100} 100`} />}</svg>
        <Icon name="download" />{open > 1 && <span className="badge">{open}</span>}
      </button>
    )}>{() => <DownloadList />}</Pop>
  )
}

const fileShare = (f: FetchView) => (f.total ? f.got / f.total : undefined)
/** Files that a store's page handed out. */
function FileLines() {
  const { s, fail } = useUi()
  return s.fetches.map((f) => { const share = fileShare(f), line = f.state === 'done' ? 'In your Downloads folder' : f.state === 'failed' ? 'The download stopped' : [share !== undefined ? `${Math.floor(share * 100)}%` : bytes(f.got), 'from a store’s page'].join(', '); return <li key={f.id} data-status={f.state}>
    <span className="down-file"><Icon name="folder" /></span>
    <div><b>{f.name}</b><small className={f.state === 'failed' ? 'bad' : f.state === 'done' ? 'good' : ''}>{line}</small>{f.state === 'running' && <progress aria-label={`${f.name}, ${line}`} max={1} value={share} />}</div>
    <span className="down-buttons"><IconButton icon="close" label={f.state === 'running' ? 'Cancel' : 'Take off the list'} onClick={() => void api.fetchClear(f.id).catch(fail)} /></span>
  </li> })
}

export function DownloadList() {
  const { s, go } = useUi()
  if (!s.downloads.length && !s.fetches.length) return <p className="faint">Nothing is being downloaded.</p>
  // What is going on comes first, what is finished last.
  const place = { running: 0, failed: 1, paused: 2, waiting: 2, done: 3 }
  return <ul className="down-list">{[...s.downloads].sort((a, b) => place[a.status] - place[b.status]).map((d) => {
    const g = s.games.find((x) => x.id === d.gameId)
    return <li key={d.gameId} data-status={d.status}>
      <button className="down-open" onClick={() => go({ page: 'game', id: d.gameId })} aria-label={`Open ${d.title}`}>{g && <Cover g={g} small />}</button>
      <div><b>{d.title}</b><small className={d.status === 'failed' ? 'bad' : d.status === 'done' ? 'good' : ''}>{progressLine(d)}</small>{(d.status === 'running' || (d.status === 'paused' && !d.message)) && <Meter d={d} />}</div>
      <DownloadButtons d={d} />
    </li>
  })}<FileLines /></ul>
}

export const Meter = ({ d }: { d: DownloadView }) => <progress aria-label={`${d.title}, ${progressLine(d)}`} max={1} value={d.share !== undefined || d.status !== 'running' ? d.share ?? 0 : undefined} />

export function DownloadButtons({ d }: { d: DownloadView }) {
  const { fail, s } = useUi()
  const act = (w: Parameters<typeof api.download>[1]) => void api.download(d.gameId, w).catch(fail)
  const first = s.downloads.filter((x) => x.status === 'waiting' || x.status === 'running')[0]
  return <span className="down-buttons">
    {d.status === 'running' && <IconButton icon="pause" label="Pause" onClick={() => act('pause')} />}
    {(d.status === 'paused' || d.status === 'failed') && <IconButton icon="play" label={d.status === 'failed' ? 'Try again' : 'Go on'} onClick={() => act('resume')} />}
    {d.status === 'waiting' && first !== d && s.downloads.filter((x) => x.status === 'waiting').length > 1 && <IconButton icon="up" label="Download next" onClick={() => act('first')} />}
    {d.status === 'done' ? <IconButton icon="close" label="Take off the list" onClick={() => act('clear')} /> : <IconButton icon="close" label="Cancel" onClick={() => act('cancel')} />}
  </span>
}

/** Where should it go? Shows how large the game is before anything is downloaded. */
export function InstallDialog({ g, onClose }: { g: GameView; onClose(): void }) {
  const { s, fail, go } = useUi()
  const [plan, setPlan] = useState<InstallPlan>()
  const [error, setError] = useState<string>()
  const [dir, setDir] = useState<string>()
  const [target, setTarget] = useState<'windows' | 'linux'>()
  const [remember, setRemember] = useState(false)
  const [busy, setBusy] = useState(false)
  const [helper, setHelper] = useState(true)
  const [choice, setChoice] = useState<string>()
  const [skip, setSkip] = useState<string[]>([]), [show, setShow] = useState(false), [password, setPassword] = useState(''), [again, setAgain] = useState(0)
  const turn = useRef(0)
  useEffect(() => {
    const me = ++turn.current
    setError(undefined)
    api.installPlan(g.id, { dir, target, choice }).then((p) => { if (me === turn.current) setPlan(p) }, (e) => { if (me === turn.current) setError((e as Error).message) })
  }, [dir, target, choice, again])
  const at = dir ?? plan?.dir
  const pick = () => void api.pickFolder(`Where should ${g.title} go?`, at).then((d) => { if (d) setDir(d) }, fail)
  const start = async () => {
    if (!at) return
    setBusy(true)
    try {
      if (remember) await api.setSettings({ installDir: at })
      await api.install(g.id, { dir: at, target: target ?? plan?.target ?? (s.platform === 'win32' ? 'windows' : 'linux'), helper: !!plan?.helper?.missing && (helper || !!plan.helper.must), choice: choice ?? plan?.choice, more: g.source === 'mystore' ? { skip, show } : undefined })
      onClose()
    } catch (e) { setError((e as Error).message); setBusy(false) }
  }
  const measured = plan && !error, away = plan?.helper?.missing ? plan.helper : undefined, drives = plan?.drives
  const elsewhere = plan?.elsewhere && <> <button className="link" onClick={() => void api.openElsewhere(g.id).then(onClose, fail)}>Open it in {plan.elsewhere}</button></>
  return (
    <Dialog title={`Download ${g.title}`} onClose={onClose} actions={<>{s.downloads.some((d) => d.status === 'running') && <span className="faint">Starts after the download that is running.</span>}<button className="primary" autoFocus data-first="" disabled={!at || busy || !!plan?.problem || !!plan?.locked} onClick={() => void start()}><Icon name="download" />{away?.must ? `Get ${away.name}` : plan?.asks ? `Open ${plan.asks}` : 'Download'}</button></>}>
      <div className="install-plan">
        <Cover g={g} />
        <div>
          {plan?.asks ? <p>{plan.note}</p> : <><dl className="facts">
            <div><dt>Download</dt><dd>{plan?.download ? bytes(plan.download) : measured && g.source === 'mystore' ? 'Nothing, it’s on this PC' : measured ? 'Not known yet' : error ? '–' : 'Checking…'}</dd></div>
            <div><dt>Needs on the drive</dt><dd>{plan?.disk ? `${plan.rough ? 'About ' : ''}${bytes(plan.disk)}` : measured ? 'Not known yet' : error ? '–' : 'Checking…'}</dd></div>
            <div><dt>Free there</dt><dd className={plan?.disk && plan.free !== undefined && plan.free < plan.disk ? 'bad' : ''}>{plan?.free !== undefined ? bytes(plan.free) : '–'}</dd></div>
          </dl>
          {drives ? <div className="field"><span>Drive</span><Select wide label="Drive" value={at} options={drives.map((d) => ({ value: d.path, label: `Drive ${d.path.slice(0, 2)}`, note: d.free !== undefined ? `${bytes(d.free)} free` : undefined }))} onChange={setDir} /></div>
            : <div className="field"><span>Folder</span>
              {plan && plan.folders.length > 1 ? <Select wide label="Folder" value={at} options={[...new Set([...plan.folders, ...(at ? [at] : [])])].map((f) => ({ value: f, label: f }))} onChange={setDir} /> : <p className="path install-path">{at ?? '…'}</p>}
              <div className="actions"><button className="secondary" onClick={pick}>Pick another folder</button></div>
            </div>}</>}
          {!!plan && plan.targets.length > 1 && <div className="field"><span>Version</span><div className="segments" role="tablist" aria-label="Version">{plan.targets.map((t) => <button key={t} role="tab" aria-selected={(target ?? plan.target) === t} onClick={() => { setTarget(t); setChoice(undefined) }}>{t === 'linux' ? 'Linux' : 'Windows, with Proton'}</button>)}</div></div>}
          {!!plan?.addons?.length && <div className="field"><span>Install along with it</span><ul className="checks compact">{plan.addons.map((a) => <li key={a.id}><label><input type="checkbox" checked={!skip.includes(a.id)} onChange={(e) => setSkip((x) => (e.target.checked ? x.filter((y) => y !== a.id) : [...x, a.id]))} /><span>{a.title}</span><small>{bytes(a.size)}</small></label></li>)}</ul></div>}
          {!!plan?.choices && <div className="field"><span>Edition</span><Select wide label="Edition" value={choice ?? plan.choice} options={plan.choices} onChange={setChoice} /></div>}
        </div>
      </div>
      {away && !away.must && s.platform === 'win32' && <label className="check-line"><input type="checkbox" checked={helper} onChange={(e) => setHelper(e.target.checked)} /><span>Install {away.name} afterwards<small className="faint">It isn’t on this PC yet, and the game doesn’t start without it. You sign in there once.</small></span></label>}
      {dir && !drives && dir !== s.settings.installDir && <label className="check-line"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /><span>Use this folder for all new games</span></label>}
      {plan?.locked && <form className="field" onSubmit={(e) => { e.preventDefault(); void api.storePassword(g.id, password).then(() => setAgain((n) => n + 1), fail) }}><label htmlFor="archive-pass">This archive has a password</label><div className="with-button"><input id="archive-pass" type="password" value={password} onChange={(e) => setPassword(e.target.value)} /><button className="secondary" disabled={!password}>Unlock</button></div>{again > 0 && <p className="bad">That password didn’t work.</p>}</form>}
      {plan?.setup && <label className="check-line"><input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /><span>Show the setup’s own windows<small className="faint">To choose the language or parts of the game yourself. Setups that can’t work alone show them anyway.</small></span></label>}
      {plan?.note && !plan.problem && !plan.asks && <p className="quiet-note">{plan.note}</p>}
      {plan?.problem && <p className="bad">{plan.problem}{/isn’t on this PC|sign in to it/i.test(plan.problem) && <> <button className="link" onClick={() => void api.openLink('https://store.steampowered.com/about/')}>Get Steam</button></>}{/bought on Game Jolt/.test(plan.problem) && <> <button className="link" onClick={() => { onClose(); go({ page: 'stores', store: 'gamejolt', url: `https://gamejolt.com/games/game/${g.id.split(':')[1]}` }) }}>Open its page</button></>}{elsewhere}</p>}
      {error && <p className="bad">{error}{elsewhere} {/sign-in|sign in/i.test(error) && <button className="link" onClick={() => { onClose(); go({ page: 'settings', section: 'accounts' }) }}>Open accounts</button>}</p>}
    </Dialog>
  )
}

/** Playing a game whose store's app isn't on this PC. */
export function NeedHelper({ id, name, onClose, onReady }: { id: string; name: string; onClose(): void; onReady(): void }) {
  const { s } = useUi()
  const [busy, setBusy] = useState(false), [error, setError] = useState<string>()
  const go = async () => { setBusy(true); setError(undefined); try { await api.getHelper(id); onReady() } catch (e) { setError((e as Error).message); setBusy(false) } }
  return <Dialog title={`${s.games.find((g) => g.id === id)?.title ?? 'This game'} needs ${name}`} onClose={busy ? undefined : onClose} actions={<button className="primary" autoFocus data-first="" disabled={busy} onClick={() => void go()}>{busy ? 'Installing…' : `Install ${name}`}</button>}>
    <p>{name.replace(/^the /, 'The ')} checks that the game is yours, and it isn’t on this PC. The launcher gets it from the store itself. You sign in there once.</p>
    {error && <p className="bad">{error}</p>}
  </Dialog>
}
