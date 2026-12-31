import { useEffect, useState } from 'react'
import type { InstallItem } from '../../shared/types'
import { api, useUi } from '../lib'
import { ExeSelect } from './adding'
import { Dialog, Icon, Select } from './bits'
import { ProtonSelect } from './proton'

const file = (p: string) => p.split(/[\\/]/).pop()!

/** Runs setup programs one after another. */
export function Installs({ onClose }: { onClose(): void }) {
  const { s, fail } = useUi()
  const [proton, setProton] = useState<string>()
  const st = s.install
  const items = st?.items ?? []
  const linux = !!s.proton
  useEffect(() => { if (!items.length) void api.addInstallers().catch(fail) }, [])
  const ready = items.filter((i) => i.status === 'ready')
  const over = items.length > 0 && !st!.busy && items.every((i) => ['done', 'failed'].includes(i.status))
  const picks = items.filter((i) => i.status === 'pick').length
  const close = () => { if (over) void api.finishInstalls().catch(fail); onClose() }
  return (
    <Dialog wide title="Run installers" onClose={close} actions={<>
      {!st?.busy && <button className="secondary" onClick={() => void api.addInstallers().catch(fail)}><Icon name="plus" />Add files</button>}
      <span className="grow faint">{st?.busy ? 'The next setup opens when the current one closes.' : picks ? `${picks} ${picks === 1 ? 'game needs' : 'games need'} a program` : ''}</span>
      {over ? <button className="primary" onClick={close}>Done</button> : !st?.busy && !!ready.length && <button className="primary" onClick={() => void api.startInstalls(proton)}>{ready.length === 1 ? 'Start setup' : `Start ${ready.length} setups`}</button>}
    </>}>
      {!items.length ? <div className="empty small-empty"><p>Pick setup programs, zip, 7z or rar archives, or ISO disc images. They run one after another in this order, each with its own setup window where you choose the drive.</p><button className="primary" onClick={() => void api.addInstallers().catch(fail)}>Choose files</button></div> : <>
        {linux && !st!.busy && !!ready.length && <div className="field inline-field"><span>Install with</span><ProtonSelect value={proton} onChange={setProton} allowDefault /></div>}
        <ol className="installs">{items.map((i, n) => <Item key={i.id} i={i} n={n} last={n === items.length - 1} all={items} busy={st!.busy} />)}</ol>
        {linux && !!st!.drives.length && !over && <p className="quiet-note">Drives you’ll see in the setup windows: {st!.drives.map((d) => `${d.letter}: is ${d.path}`).join(', ')}. C: is private to each game.</p>}
      </>}
    </Dialog>
  )
}

function Item({ i, n, last, all, busy }: { i: InstallItem; n: number; last: boolean; all: InstallItem[]; busy: boolean }) {
  const { s, fail } = useUi()
  const [pw, setPw] = useState('')
  const change = (p: Parameters<typeof api.changeInstaller>[1]) => void api.changeInstaller(i.id, p).catch(fail)
  const editable = ['ready', 'password'].includes(i.status) && !busy
  const target = i.into && (all.find((x) => x.id === i.into)?.title ?? s.games.find((g) => g.id === i.into)?.title)
  const label = { reading: 'Reading…', password: 'Needs a password', ready: '', waiting: 'Waiting', unpacking: i.message ?? 'Unpacking…', running: i.message ?? 'Running', pick: 'Choose the game’s program', done: i.message ?? (target ? `Added to ${target}` : 'In your library'), failed: i.message ?? 'Failed' }[i.status]
  return (
    <li className={`install ${i.status}`}>
      <div className="install-head">
        {editable ? <input className="title-input" value={i.title} aria-label="Name" onChange={(e) => change({ title: e.target.value })} /> : <b>{i.title}</b>}
        <span className="install-state">{label}</span>
        {editable && <span className="tools">
          <button className="ghost square" disabled={n === 0} aria-label="Move up" onClick={() => change({ move: -1 })}><Icon name="up" /></button>
          <button className="ghost square" disabled={last} aria-label="Move down" onClick={() => change({ move: 1 })}><Icon name="down" /></button>
          <button className="ghost square" aria-label="Remove from list" onClick={() => change({ remove: true })}><Icon name="close" /></button>
        </span>}
        {i.status === 'running' && <button className="ghost" onClick={() => void api.skipInstall(i.id)}>Skip this one</button>}
      </div>
      <small className="faint">{file(i.file)}</small>
      {i.status === 'password' && <form className="with-button" onSubmit={(e) => { e.preventDefault(); change({ password: pw }) }}>
        <input type="password" value={pw} placeholder="Archive password" aria-label="Archive password" onChange={(e) => setPw(e.target.value)} /><button className="secondary" disabled={!pw}>Unlock</button>{i.message && <span className="bad">{i.message}</span>}
      </form>}
      {i.status === 'ready' && !busy && <div className="install-options">
        {i.kind === 'archive' && !!i.setups.length && <Select label="What to do with this file" value={i.portable ? '\0unpack' : i.setup} placeholder="Choose the setup program" onChange={(v) => change(v === '\0unpack' ? { portable: true } : { setup: v, portable: false })} options={[
          ...i.setups.map((x) => ({ value: x.path, label: x.path, note: x.likely ? 'Likely the setup' : undefined, group: 'Run this setup' })),
          { value: '\0unpack', label: 'Just unpack it', note: 'The game is ready to play, there’s no setup', group: 'No setup' },
        ]} />}
        {!i.portable && <Select label="New game or add-on" value={i.into ?? ''} onChange={(v) => change({ into: v || null })} options={[
          { value: '', label: 'New game' },
          ...all.slice(0, n).filter((x) => !x.into).map((x) => ({ value: x.id, label: `Add-on for ${x.title}`, group: 'Add-on or patch' })),
          ...s.games.filter((g) => ['folder', 'manual'].includes(g.source) && !g.missing).map((g) => ({ value: g.id, label: `Add-on for ${g.title}`, group: 'Add-on or patch' })),
        ]} />}
        {i.message && <span className="faint">{i.message}</span>}
      </div>}
      {i.status === 'pick' && <div className="install-options">
        {!!i.exes?.length && <ExeSelect dir={i.dir!} exes={i.exes} value={undefined} onChange={(exe) => void api.pickInstalled(i.id, exe).catch(fail)} />}
        <button className="link" onClick={() => void api.pickInstalledDir(i.id).catch(fail)}>{i.dir ? 'It’s in another folder' : 'Choose the folder'}</button>
        {i.message && <span className="faint">{i.message}</span>}
      </div>}
    </li>
  )
}
