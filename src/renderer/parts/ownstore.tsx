import { useEffect, useMemo, useState, type FormEvent } from 'react'
import type { GameView, OwnStoreView } from '../../shared/types'
import { api, bytes, useUi } from '../lib'
import { Cover, Dialog, Icon, IconButton, Select } from './bits'
import { downloadOf, Meter, shortLine } from './downloads'

type Show = 'all' | 'away' | 'here'
type Order = 'name' | 'new' | 'size'
const byName = new Intl.Collator(undefined, { numeric: true }).compare

/** Everything in the person's own store: what its folders hold, and what they installed by hand. */
const mine = (g: GameView) => !g.hidden && (!!g.shelf || g.source === 'mystore' || ((g.source === 'folder' || g.source === 'manual') && !g.missing))

/** The person's own store, made of folders with installers, archives and disc images. */
export function OwnStore({ big }: { big?: boolean }) {
  const { s, go, play, fail } = useUi()
  const [show, setShow] = useState<Show>('all'), [order, setOrder] = useState<Order>(() => (localStorage.getItem('own-order') as Order) || 'name'), [words, setWords] = useState(''), [folders, setFolders] = useState(false)
  const st = s.ownStore
  useEffect(() => { void api.storeLook(false).catch(() => {}) }, [])
  useEffect(() => localStorage.setItem('own-order', order), [order])
  const all = useMemo(() => s.games.filter(mine), [s.games])
  const games = useMemo(() => {
    const w = words.trim().toLowerCase()
    return all.filter((g) => (show === 'all' || (show === 'away') === g.away) && (!w || g.title.toLowerCase().includes(w))).sort((a, b) => (order === 'size' ? (b.shelf?.size ?? 0) - (a.shelf?.size ?? 0) : order === 'new' ? (b.shelf?.at ?? b.addedAt) - (a.shelf?.at ?? a.addedAt) : 0) || byName(a.title, b.title))
  }, [all, show, order, words])
  if (!st.places.length) return <div className="own own-empty"><h2>Make your own store</h2>
    <p>Choose a folder with your installers, zip, 7z or rar files, or ISO disc images. It can be on this PC, on a USB drive or on a network drive. The games in it show up here with their covers, ready to download and install.</p>
    <AddPlace first /></div>
  const count = (n: number) => `${n} ${n === 1 ? 'game' : 'games'}`, tab = (v: Show, label: string) => <button role="tab" aria-selected={show === v} onClick={() => setShow(v)}>{label}</button>
  const trouble = st.places.filter((p) => ['away', 'locked', 'failed'].includes(p.state))
  return <div className="own">
    <header className="own-bar">
      <div><h2>{st.name}</h2><small className="faint">{st.looking ? 'Looking through your folders…' : count(all.length)}</small></div>
      <div className="segments" role="tablist" aria-label="Which games">{tab('all', 'All')}{tab('away', 'Not installed')}{tab('here', 'Installed')}</div>
      {!big && <label className="search"><Icon name="search" /><input type="search" placeholder={`Search ${st.name}`} aria-label={`Search ${st.name}`} value={words} onChange={(e) => setWords(e.target.value)} /></label>}
      <Select quiet label="Order" value={order} options={[{ value: 'name', label: 'By name' }, { value: 'new', label: 'Newest first' }, { value: 'size', label: 'Largest first' }]} onChange={(v) => setOrder(v as Order)} />
      <IconButton icon="reload" label="Look for new games" disabled={st.looking} onClick={() => void api.storeLook(true).catch(fail)} />
      <IconButton icon="folder" label="Folders and name" onClick={() => setFolders(true)} />
    </header>
    <div className="own-page">
      {trouble.map((p) => <Trouble key={p.id} p={p} />)}
      {!games.length ? <p className="own-none">{all.length ? 'Nothing here.' : st.looking ? 'Looking through your folders…' : 'There are no installers, archives or disc images in your folders yet. Put some in, then look again.'}</p>
        : <ul className="own-grid">{games.map((g) => {
          const d = downloadOf(s.downloads, g.id), more = g.shelf?.more
          return <li key={g.id} data-here={!g.away || undefined}>
            <button className="own-open" title={`More about ${g.title}`} aria-label={`More about ${g.title}`} onClick={() => go({ page: 'game', id: g.id })}><Cover g={g} /></button>
            <b title={g.title}>{g.title}</b>
            <small className="faint">{d ? shortLine(d) : [g.shelf ? bytes(g.shelf.size) : 'Added by you', more ? `${more} ${more === 1 ? 'add-on' : 'add-ons'}` : '', !g.away && g.shelf ? 'Installed' : ''].filter(Boolean).join(', ')}</small>
            {d ? d.status === 'running' ? <Meter d={d} /> : <button className="secondary" onClick={() => go({ page: 'game', id: g.id })}>{d.status === 'failed' ? 'What happened?' : 'Look'}</button>
              : g.away ? <button className="primary" data-act="" disabled={g.shelf?.away} title={g.shelf?.away ? 'Its folder isn’t connected right now' : undefined} onClick={() => play(g.id)}><Icon name="download" />Download</button>
              : <button className="secondary" data-act="" disabled={!!s.run} onClick={() => play(g.id)}><Icon name="play" fill />{s.run?.gameId === g.id ? 'Running' : 'Play'}</button>}
          </li>
        })}</ul>}
    </div>
    {folders && <Dialog wide title="Your store" onClose={() => setFolders(false)}><OwnPlaces /></Dialog>}
  </div>
}

function Trouble({ p }: { p: OwnStoreView['places'][number] }) {
  const { fail } = useUi(), [sign, setSign] = useState(false)
  return <div className="note own-trouble"><p><b>{p.path}</b>: {p.note ?? 'It isn’t connected right now.'}</p><div className="actions">{p.state === 'locked' && <button className="primary" onClick={() => setSign(true)}>Sign in</button>}<button className="secondary" onClick={() => void api.storeLook(true).catch(fail)}>Try again</button></div>{sign && <NetDialog at={p.path} user={p.user} onClose={() => setSign(false)} />}</div>
}

/** The folders of the store, and what it is called. Also in the settings. */
export function OwnPlaces() {
  const { s, fail } = useUi(), st = s.ownStore, [name, setName] = useState(st.name)
  useEffect(() => setName(st.name), [st.name])
  const state = (p: OwnStoreView['places'][number]) => (p.state === 'looking' ? 'Looking…' : p.state === 'ok' ? `${p.games} ${p.games === 1 ? 'game' : 'games'}` : p.note ?? 'Not connected right now')
  return <>
    {!!st.places.length && <form className="field" onSubmit={(e) => { e.preventDefault(); void api.storeName(name).catch(fail) }}><label htmlFor="own-name">Name of your store</label><div className="with-button"><input id="own-name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} /><button className="secondary" disabled={name.trim() === st.name}>Save</button></div></form>}
    {!!st.places.length && <ul className="lines">{st.places.map((p) => <li key={p.id}><div><b className="path">{p.path}</b><small className={['away', 'locked', 'failed'].includes(p.state) ? 'warn' : 'faint'}>{state(p)}</small></div><button className="ghost" onClick={() => void api.storeForget(p.id).catch(fail)}>Remove</button></li>)}</ul>}
    <AddPlace />
    <p className="quiet-note">Subfolders are looked through too. The launcher only reads from these folders, and removing one here deletes nothing.</p>
  </>
}

function AddPlace({ first }: { first?: boolean }) {
  const { fail } = useUi(), [net, setNet] = useState(false)
  return <><div className="actions"><button className={first ? 'primary' : 'secondary'} data-first={first || undefined} onClick={() => void api.storeFolder().catch(fail)}><Icon name="folder" />Add a folder</button><button className="secondary" onClick={() => setNet(true)}><Icon name="globe" />Add a network drive</button></div>{net && <NetDialog onClose={() => setNet(false)} />}</>
}

/** Signs in to a network drive, and lets the person choose a folder on it. */
function NetDialog({ at, user: was, onClose }: { at?: string; user?: string; onClose(): void }) {
  const [address, setAddress] = useState(at ?? ''), [user, setUser] = useState(was ?? ''), [password, setPassword] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState<string>()
  const [there, setThere] = useState<{ address: string; folders: string[] }>()
  const slash = (a: string) => (a.startsWith('\\\\') ? '\\' : '/')
  const top = there && /^(\\\\[^\\]+|[a-z]+:\/\/[^/]+)$/i.test(there.address), share = there?.address.startsWith('\\\\') && top
  const run = async (f: () => Promise<void>) => { setBusy(true); setError(undefined); try { await f() } catch (e) { setError((e as Error).message) } finally { setBusy(false) } }
  const look = (a: string) => run(async () => setThere(await api.storeBrowse(a, user, password)))
  const use = () => run(async () => { await api.storeNet(there!.address, user, password); onClose() })
  const sub = (e: FormEvent) => { e.preventDefault(); if (!there) void look(address) }
  return <Dialog title="Add a network drive" onClose={busy ? undefined : onClose} actions={there
    ? <><button className="ghost" disabled={busy} onClick={() => setThere(undefined)}>Another address</button><span className="grow" /><button className="primary" disabled={busy || share} onClick={() => void use()}>{busy ? 'One moment…' : 'Use this folder'}</button></>
    : <button className="primary" disabled={busy || !address.trim()} onClick={() => void look(address)}>{busy ? 'Connecting…' : 'Connect'}</button>}>
    {!there ? <form className="own-net" onSubmit={sub}>
      <div className="field"><label htmlFor="net-at">Address</label><input id="net-at" data-first="" value={address} placeholder="\\NAS\Games" spellCheck={false} onChange={(e) => setAddress(e.target.value)} /><p className="help">A shared folder such as \\NAS\Games. Addresses that start with sftp://, ftp:// or https:// (WebDAV) work too.</p></div>
      <div className="two"><div className="field"><label htmlFor="net-user">User name</label><input id="net-user" value={user} autoComplete="off" spellCheck={false} onChange={(e) => setUser(e.target.value)} /></div>
        <div className="field"><label htmlFor="net-pass">Password</label><input id="net-pass" type="password" value={password} autoComplete="off" onChange={(e) => setPassword(e.target.value)} /></div></div>
      <p className="quiet-note">Leave both empty if everyone may open it. The password is kept encrypted on this PC.</p>
      <button hidden />
    </form> : <>
      <p className="path"><b>{there.address}</b></p>
      <ul className="own-folders" aria-busy={busy}>
        {!top && <li><button disabled={busy} onClick={() => { const a = there.address, i = a.lastIndexOf(slash(a)); void look(a.slice(0, i)) }}><Icon name="up" />One folder up</button></li>}
        {there.folders.map((f) => <li key={f}><button disabled={busy} onClick={() => void look(`${there.address.replace(/[\\/]$/, '')}${slash(there.address)}${f}`)}><Icon name="folder" />{f}</button></li>)}
        {!there.folders.length && <li className="faint">No folders in here.</li>}
      </ul>
      {share && <p className="quiet-note">Choose the shared folder that has your games.</p>}
    </>}
    {error && <p className="bad" role="alert">{error}</p>}
  </Dialog>
}
