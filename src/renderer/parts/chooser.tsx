import { useEffect, useState } from 'react'
import type { ChooserList, ChooserView } from '../../shared/types'
import { api, bytes } from '../lib'
import { Dialog, Icon } from './bits'

/** Choosing a folder or a file without a second window: for fullscreen, a controller and Steam's Gaming Mode. */
export function Chooser({ v }: { v: ChooserView }) {
  const [l, set] = useState<ChooserList>(), [error, setError] = useState<string>(), [picked, setPicked] = useState<string[]>([]), [naming, setNaming] = useState<string>()
  const open = (dir: string, make?: string) => void api.chooserList(dir, make).then((x) => { set(x); setPicked([]); setError(undefined); setNaming(undefined) }, (e) => setError((e as Error).message))
  useEffect(() => open(v.at), [])
  const slash = l?.path.includes('\\') ? '\\' : '/', at = (name: string) => (l!.path.endsWith(slash) ? l!.path + name : l!.path + slash + name)
  const done = (p: string[]) => void api.chooserDone(p)
  return <Dialog wide title={v.title} onClose={() => done([])} actions={v.folder ? <><button className="ghost" onClick={() => setNaming(naming === undefined ? '' : undefined)}>New folder</button><button className="primary" autoFocus data-first="" disabled={!l} onClick={() => done([l!.path])}>Use this folder</button></> : v.many ? <button className="primary" disabled={!picked.length} onClick={() => done(picked)}>{picked.length > 1 ? `Choose ${picked.length} files` : 'Choose'}</button> : undefined}>
    {!!l && <div className="chooser">
      <div className="chooser-places">{l.places.map((p) => <button key={p.path} className="secondary" aria-pressed={l.path === p.path} onClick={() => open(p.path)}>{p.name}</button>)}</div>
      <p className="path-line"><button className="tool" aria-label="Up one folder" disabled={!l.up} onClick={() => open(l.up!)}><Icon name="up" /></button><span>{l.path}</span></p>
      {naming !== undefined && <form className="with-button" onSubmit={(e) => { e.preventDefault(); if (naming.trim()) open(l.path, naming) }}><input autoFocus data-first="" placeholder="Name of the new folder" aria-label="Name of the new folder" value={naming} onChange={(e) => setNaming(e.target.value)} /><button className="secondary">Create</button></form>}
      {error && <p className="bad">{error}</p>}
      <ul className="chooser-rows">{l.rows.map((r) => <li key={r.name}><button aria-pressed={!r.dir && v.many ? picked.includes(at(r.name)) : undefined} onClick={() => { const p = at(r.name); if (r.dir) open(p); else if (v.many) setPicked((x) => (x.includes(p) ? x.filter((y) => y !== p) : [...x, p])); else done([p]) }}><Icon name={r.dir ? 'folder' : picked.includes(at(r.name)) ? 'check' : 'details'} /><span>{r.name}</span>{r.size !== undefined && <small className="faint">{bytes(r.size)}</small>}</button></li>)}</ul>
      {!l.rows.length && <p className="faint">{v.folder ? 'No folders in here.' : 'Nothing in here that can be used.'}</p>}
    </div>}
  </Dialog>
}
