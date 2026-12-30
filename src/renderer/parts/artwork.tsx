import { useEffect, useState } from 'react'
import type { GameView, GridLook } from '../../shared/types'
import { api, useUi, web } from '../lib'
import { Dialog, Icon, Select } from './bits'

/** Another cover or background: from SteamGridDB, or a file. */
export function Artwork({ g, kind, onClose }: { g: GameView; kind: 'cover' | 'hero'; onClose(): void }) {
  const { s, fail } = useUi()
  const [look, setLook] = useState<GridLook>(), [error, setError] = useState<string>(), [words, setWords] = useState(''), [busy, setBusy] = useState<number>(), [connect, setConnect] = useState(false)
  const find = (game?: number, w?: string) => { setLook((x) => (x ? { ...x, pictures: [] } : x)); setError(undefined); void api.gridLook(g.id, kind, game, w).then(setLook, (e) => setError((e as Error).message)) }
  useEffect(() => { if (s.griddb) find() }, [s.griddb])
  const use = async (p: GridLook['pictures'][number]) => { setBusy(p.id); try { await api.gridUse(g.id, kind, p.url); onClose() } catch (e) { setError((e as Error).message) } setBusy(undefined) }
  const file = () => void api.setCover(g.id, kind).then(onClose, fail)
  return <Dialog wide title={kind === 'cover' ? `Cover of ${g.title}` : `Background of ${g.title}`} onClose={onClose} actions={<button className="secondary" onClick={file}>Choose a file</button>}>
    {!s.griddb ? <div className="grid-connect"><p>SteamGridDB has covers and backgrounds for nearly every game, made by players. It is free, and wants everybody to have a key of their own.</p><button className="primary" autoFocus data-first="" onClick={() => setConnect(true)}>Connect SteamGridDB</button></div> : <>
      <div className="with-button">
        {look && look.games.length > 1 && <Select label="Game" value={String(look.game)} options={look.games.map((x) => ({ value: String(x.id), label: x.year ? `${x.name} (${x.year})` : x.name }))} onChange={(v) => find(Number(v), words)} />}
        <form className="grow with-button" onSubmit={(e) => { e.preventDefault(); find(undefined, words) }}><label className="search grow"><Icon name="search" /><input type="search" placeholder="Look for another name" aria-label="Look for another name" value={words} onChange={(e) => setWords(e.target.value)} /></label><button className="secondary">Search</button></form>
      </div>
      {error ? <p className="bad">{error}</p> : !look ? <p className="quiet-note">Looking for pictures…</p> : !look.games.length ? <p className="quiet-note">SteamGridDB doesn’t know this name. Try another one.</p> : null}
      {look && <ul className={kind === 'hero' ? 'artworks broad' : 'artworks'}>{look.pictures.map((p, i) => <li key={p.id}><button autoFocus={i === 0} disabled={busy !== undefined} aria-label={`Picture ${i + 1}${p.by ? ` by ${p.by}` : ''}`} title={p.by ? `By ${p.by}` : undefined} onClick={() => void use(p)}><img src={web(p.thumb)} alt="" loading="lazy" draggable={false} />{busy === p.id && <span>Getting it…</span>}</button></li>)}</ul>}
      {look && !!look.games.length && !look.pictures.length && !error && <p className="quiet-note">{look.game ? 'No pictures of this kind yet, or they are still on their way.' : ''}</p>}
    </>}
    {connect && <GridForm onClose={() => setConnect(false)} />}
  </Dialog>
}

/** SteamGridDB hands a key to other programs, which the person finds on its page. */
export function GridForm({ onClose }: { onClose(): void }) {
  const [key, setKey] = useState(''), [error, setError] = useState<string>(), [busy, setBusy] = useState(false)
  const go = async () => { setBusy(true); setError(undefined); try { await api.gridConnect(key.trim() || undefined); if ((await api.state()).griddb) return onClose() } catch (e) { if ((e as Error).message !== 'closed') setError((e as Error).message) } setBusy(false) }
  return <Dialog title="Connect SteamGridDB" onClose={onClose} actions={<button className="primary" autoFocus data-first="" disabled={busy} onClick={() => void go()}>{busy ? 'Waiting…' : key.trim() ? 'Connect' : 'Open SteamGridDB'}</button>}>
    <p>SteamGridDB opens in a small window. Sign in there with Steam, then press <b>Generate API key</b> if you don’t have one yet. The launcher takes the key from the page and closes the window.</p>
    <details className="where"><summary>I have a key already</summary><label className="field"><span>API key</span><input type="password" spellCheck={false} autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && key.trim()) void go() }} /></label></details>
    {error && <p className="bad">{error}</p>}
  </Dialog>
}
