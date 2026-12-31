import { useEffect, useState } from 'react'
import type { StoreId, StoreView } from '../../shared/types'
import { api, useUi } from '../lib'
import { Accounts } from '../parts/accounts'
import { CloudForm } from '../parts/CloudForm'
import { Logo } from '../parts/logo'

export function StoreChecks({ stores, on, set }: { stores: StoreView[]; on: Set<StoreId>; set(s: Set<StoreId>): void }) {
  const flip = (id: StoreId) => { const n = new Set(on); if (n.has(id)) n.delete(id); else n.add(id); set(n) }
  const row = (s: StoreView) => (
    <li key={s.id}><label className={s.found ? '' : 'absent'}>
      <input type="checkbox" checked={on.has(s.id)} onChange={() => flip(s.id)} /><Logo id={s.id} small /><span>{s.name}</span>
      <small>{s.error ? 'Couldn’t be checked' : !s.found ? 'Not found' : s.count === 1 ? '1 game' : `${s.count} games`}</small>
    </label></li>
  )
  const here = stores.filter((s) => s.found), away = stores.filter((s) => !s.found)
  return <>
    <ul className="checks">{here.map(row)}</ul>
    {!!away.length && <details><summary>{here.length ? `${away.length} more that aren’t on this PC` : 'None were found. Show them all'}</summary><ul className="checks">{away.map(row)}</ul></details>}
  </>
}

/** First start: which stores, which folders, and where saves go. */
export function Setup() {
  const { s, fail, addGames } = useUi()
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [stores, setStores] = useState<StoreView[]>()
  const [on, setOn] = useState<Set<StoreId>>(new Set())
  useEffect(() => { void api.detectStores().then((v) => { setStores(v); setOn(new Set(v.filter((x) => x.found).map((x) => x.id))) }, fail) }, [])
  const added = s.games.filter((g) => g.source === 'folder').length, roms = s.games.filter((g) => g.system).length
  const total = (stores ?? []).filter((x) => on.has(x.id)).reduce((n, x) => n + x.count, added + roms)
  if (step === 1) return (
    <section className="setup">
      <h1>Which stores should the launcher use?</h1>
      <p>Their installed games go into your library, and new ones are added by themselves. Nothing in the stores is changed.</p>
      {stores ? <StoreChecks stores={stores} on={on} set={setOn} /> : <p className="quiet-note">Looking for stores on this PC…</p>}
      <div className="setup-folder"><div><b>Games without a store</b><p className="help">{added ? `${added} added from your folders.` : 'Pick a folder, then the right program for each game in it.'}</p></div><button className="secondary" onClick={() => addGames('folder')}>{added ? 'Add another folder' : 'Add a folder'}</button></div>
      <div className="setup-folder"><div><b>Emulator games</b><p className="help">{roms ? `${roms.toLocaleString()} added.` : 'Finds your emulators and ROMs, sorted by console.'}</p></div><button className="secondary" onClick={() => addGames('emulator')}>{roms ? 'Import more' : 'Import'}</button></div>
      <div className="setup-end"><button className="primary big" disabled={!stores} onClick={() => void api.chooseStores([...on]).then(() => setStep(2), fail)}>{total ? `Continue with ${total} ${total === 1 ? 'game' : 'games'}` : 'Continue'}</button></div>
    </section>
  )
  const signed = s.accounts.filter((a) => a.status !== 'off')
  if (step === 2) return (
    <section className="setup">
      <h1>Sign in to your stores</h1>
      <p>Then you see every game you own, download it here, and find your friends, hours and achievements in one place. You sign in on each store’s own page, so the launcher never sees your password.</p>
      <Accounts short />
      {(s.emu.systems.length > 0 || s.emu.apps.length > 0) && <><p>You have emulators. Achievements for old console games are free too:</p><Accounts short only={['retro']} /></>}
      <div className="setup-end"><button className="ghost" onClick={() => setStep(1)}>Back</button><button className={signed.length ? 'primary big' : 'secondary big'} onClick={() => setStep(3)}>{signed.length ? 'Continue' : 'Continue without'}</button></div>
    </section>
  )
  const done = () => void api.finishSetup().catch(fail)
  return (
    <section className="setup">
      <h1>Where should your saves go?</h1>
      <p>The launcher uploads a game’s save and your hours after you play, and fetches the newest save before you play on another PC.</p>
      {s.cloud.status === 'ready' ? <p className="good">Connected. Your saves are being uploaded.</p> : <CloudForm />}
      <div className="setup-end">
        <button className="ghost" onClick={() => setStep(2)}>Back</button>
        <button className={s.cloud.status === 'ready' ? 'primary big' : 'secondary big'} disabled={s.cloud.status === 'connecting'} onClick={done}>{s.cloud.status === 'ready' ? 'Open my library' : 'Keep saves on this PC for now'}</button>
      </div>
    </section>
  )
}
