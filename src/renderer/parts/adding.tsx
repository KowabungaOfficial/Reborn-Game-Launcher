import { useEffect, useState } from 'react'
import type { FolderCandidate, RecompInfo } from '../../shared/types'
import { api, bytes, recompLine, useLoad, useUi } from '../lib'
import { Dialog, Icon, Select, type Option } from './bits'

const BROWSE = '\0browse'
const exeOptions = (exes: FolderCandidate['exes'], extra?: string): Option[] => [
  ...(extra && !exes.some((e) => e.path === extra) ? [{ value: extra, label: extra.split(/[\\/]/).pop()! }] : []),
  ...exes.map((e) => ({ value: e.path, label: e.label, note: `${bytes(e.size)}${e.likely ? ', likely this one' : ''}` })),
  { value: BROWSE, label: 'Look somewhere else…' },
]

export function ExeSelect({ dir, exes, value, onChange }: { dir: string; exes: FolderCandidate['exes']; value?: string; onChange(v: string): void }) {
  return <Select wide label="Program that starts the game" placeholder="Choose the game’s program" value={value} options={exeOptions(exes, value)} onChange={(v) => {
    if (v !== BROWSE) return onChange(v)
    void api.pickExe(dir).then((p) => p && onChange(p))
  }} />
}

/** Finds games in a folder; the person says which program starts each one. */
export function FolderScan({ dir: first, onClose }: { dir?: string; onClose(): void }) {
  const { fail } = useUi()
  const [dir, setDir] = useState(first)
  const [rows, setRows] = useState<(FolderCandidate & { on: boolean; exe?: string })[]>()
  const [busy, setBusy] = useState(false)
  const load = async (d: string) => {
    setDir(d); setRows(undefined); setBusy(true)
    try { setRows((await api.scanFolder(d)).map((c) => ({ ...c, on: !c.alreadyAdded, exe: c.recomp && c.exes[0]?.likely ? c.exes[0].path : undefined }))) } catch (e) { fail(e); onClose() } finally { setBusy(false) }
  }
  const ask = () => void api.pickFolder('Choose the folder that holds your games', dir).then((d) => (d ? load(d) : !rows && onClose()))
  useEffect(() => { if (first) void load(first); else ask() }, [])
  const set = (i: number, p: object) => setRows((r) => r!.map((x, n) => (n === i ? { ...x, ...p } : x)))
  const fresh = rows?.filter((r) => !r.alreadyAdded) ?? []
  const ready = fresh.filter((r) => r.on && r.exe)
  const open = fresh.filter((r) => r.on && !r.exe)
  if (!dir) return null
  return (
    <Dialog wide title="Games in this folder" onClose={onClose} actions={<>
      <span className="grow faint">{open.length ? `${open.length} still ${open.length === 1 ? 'needs' : 'need'} a program` : ''}</span>
      {open.some((r) => r.exes.some((e) => e.likely)) && <button className="secondary" onClick={() => setRows((r) => r!.map((x) => (x.on && !x.exe ? { ...x, exe: x.exes.find((e) => e.likely)?.path } : x)))}>Use the likely ones</button>}
      <button className="primary" disabled={!ready.length} onClick={() => void api.addFolderGames(dir, ready.map((r) => ({ dir: r.dir, title: r.title, exe: r.exe!, alone: r.alone }))).then(onClose, fail)}>{ready.length ? `Add ${ready.length} ${ready.length === 1 ? 'game' : 'games'}` : 'Add games'}</button>
    </>}>
      <div className="path-line"><Icon name="folder" /><span>{dir}</span><button className="link" onClick={ask}>Change</button></div>
      {busy && <p className="quiet-note">Looking for games…</p>}
      {rows && !rows.length && <p className="quiet-note">No programs were found in this folder. Pick the folder that has one folder per game.</p>}
      {!!fresh.length && <>
        <p>Pick the program that starts each game. Untick what isn’t a game.{fresh.some((r) => r.recomp) && ' PC versions of console games are picked already.'}</p>
        <ul className="picks">
          {rows!.map((r, i) => r.alreadyAdded ? null : (
            <li key={`${r.dir}\n${r.alone ? r.exes[0]?.path : ''}`} className={r.on ? '' : 'off'}>
              <input type="checkbox" checked={r.on} aria-label={`Add ${r.title}`} onChange={(e) => set(i, { on: e.target.checked })} />
              <input className="title-input" value={r.title} aria-label="Name" disabled={!r.on} onChange={(e) => set(i, { title: e.target.value })} />
              {r.recomp && <small className="faint made"><Icon name="cartridge" />{recompLine(r.recomp)}</small>}
              {r.on && <ExeSelect dir={r.dir} exes={r.exes} value={r.exe} onChange={(exe) => set(i, { exe })} />}
            </li>
          ))}
        </ul>
      </>}
      {!!rows?.some((r) => r.alreadyAdded) && <p className="quiet-note">{rows.filter((r) => r.alreadyAdded).length} already in your library.</p>}
    </Dialog>
  )
}

export function AddOne({ onClose }: { onClose(): void }) {
  const { fail, go } = useUi()
  const [exe, setExe] = useState('')
  const [title, setTitle] = useState('')
  const [is, setIs] = useState<RecompInfo>()
  const pick = () => void api.pickExe().then(async (p) => {
    if (!p) return
    const known = await api.recompOf(p).catch(() => null)
    setExe(p)
    setIs(known?.recomp)
    if (known) return setTitle((t) => t || known.title)
    const parts = p.split(/[\\/]/)
    if (!title) setTitle((/^(game|start|launcher|play)\b/i.test(parts.at(-1)!) ? parts.at(-2)! : parts.at(-1)!.replace(/\.\w+$/, '')).replace(/[_.]+/g, ' '))
  })
  return (
    <Dialog title="Add one game" onClose={onClose} actions={<button className="primary" disabled={!exe || !title.trim()} onClick={() => void api.addGame(title, exe).then((id) => { onClose(); go({ page: 'game', id }) }, fail)}>Add game</button>}>
      <label className="field"><span>Program</span><div className="with-button"><input readOnly value={exe} placeholder="Nothing chosen" /><button className="secondary" onClick={pick}>Choose…</button></div></label>
      <label className="field"><span>Name</span><input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      {is && <p className="faint made"><Icon name="cartridge" />{recompLine(is)}</p>}
    </Dialog>
  )
}

/** For games where nothing on the PC says which program starts them. */
export function PickExe({ id, onClose, onDone }: { id: string; onClose(): void; onDone?(): void }) {
  const { s, fail } = useUi()
  const g = s.games.find((x) => x.id === id)
  const exes = useLoad(() => api.listExes(id), [id])
  const [exe, setExe] = useState<string>()
  if (!g) return null
  return (
    <Dialog title={`Which program starts ${g.title}?`} onClose={onClose} actions={<button className="primary" disabled={!exe} onClick={() => void api.setExe(id, exe!).then(onDone ?? onClose, fail)}>{onDone ? 'Save and play' : 'Save'}</button>}>
      {exes ? <ExeSelect dir={g.installDir} exes={exes} value={exe} onChange={setExe} /> : <p className="quiet-note">Looking for programs…</p>}
    </Dialog>
  )
}
