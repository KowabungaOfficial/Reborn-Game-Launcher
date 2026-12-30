import { useEffect, useRef, useState } from 'react'
import { SYSTEMS, systemName } from '../../shared/systems'
import type { PlayerOption, RomFind, RomGroup } from '../../shared/types'
import { api, useUi } from '../lib'
import { Dialog, Icon, Select, type Option } from './bits'

const BROWSE = '\0browse', AUTO = '\0auto'
const consoles: Option[] = SYSTEMS.map((s) => ({ value: s.id, label: s.name })).sort((a, b) => a.label.localeCompare(b.label))
const games = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'game' : 'games'}`

/** Which emulator plays a console's games, with a way to point at one that wasn't found. */
export function PlayerSelect({ system, value, players, onChange, onAdded, auto }: { system: string; value?: string; players: PlayerOption[]; onChange(v: string): void; onAdded?(v: string): void; auto?: string }) {
  const { fail } = useUi()
  return <Select wide label={`Emulator for ${systemName(system)}`} placeholder="No emulator found" value={value ?? (auto ? AUTO : undefined)}
    options={[...(auto ? [{ value: AUTO, label: auto }] : []), ...players, { value: BROWSE, label: 'Choose another program…' }]}
    onChange={(v) => { if (v === BROWSE) void api.addEmulator(system).then((p) => p && (onAdded ?? onChange)(p), fail); else onChange(v === AUTO ? '' : v) }} />
}

/** Finds emulators and ROMs, and adds everything with one button. */
export function RomImport({ dir, onClose }: { dir?: string; onClose(): void }) {
  const { fail } = useUi()
  const [find, setFind] = useState<RomFind>()
  const [busy, setBusy] = useState(true)
  const [assign, setAssign] = useState<Record<string, string>>({})
  const [off, setOff] = useState<Set<string>>(new Set())
  const [skip, setSkip] = useState<Set<string>>(new Set())
  const [players, setPlayers] = useState<Record<string, string>>({})
  const [open, setOpen] = useState<string>()
  const seen = useRef(new Set<string>())
  const run = useRef(0)

  const load = async (folders?: string[], said = assign) => {
    const mine = ++run.current
    setBusy(true)
    try {
      const r = await api.romFind(folders, said)
      if (mine !== run.current) return
      setFind(r)
      // Ticks the person set stay as they are when another folder is added.
      setOff((o) => { const n = new Set(o); for (const g of r.groups) for (const x of g.games) if (!seen.current.has(x.key)) { seen.current.add(x.key); if (x.extra) n.add(x.key) } return n })
    } catch (e) { if (mine === run.current) fail(e) } finally { if (mine === run.current) setBusy(false) }
  }
  useEffect(() => { void load(dir ? [dir] : undefined); return () => { run.current++ } }, [])

  const folders = find?.folders.map((f) => f.path) ?? []
  const addFolder = () => void api.pickFolder('Choose the folder that holds your ROMs', folders[0]).then((d) => { if (d) void load([...folders.filter((f) => f !== d), d]) })
  const say = (d: string, system: string) => { const n = { ...assign, [d]: system }; setAssign(n); void load(folders, n) }
  const fresh = find?.groups.filter((g) => g.games.length) ?? []
  const on = (g: RomGroup) => (skip.has(g.system) ? 0 : g.games.filter((x) => !off.has(x.key)).length)
  const total = fresh.reduce((n, g) => n + on(g), 0), already = find?.groups.reduce((n, g) => n + g.already, 0) ?? 0
  const without = fresh.filter((g) => on(g) && !g.players.length)
  const flip = (set: typeof setOff, key: string) => set((s) => { const n = new Set(s); if (!n.delete(key)) n.add(key); return n })

  return (
    <Dialog wide title="Import emulator games" onClose={onClose} actions={<>
      <span className="grow faint">{busy ? 'Looking for emulators and games…' : without.length ? `No emulator yet for ${without.length > 2 ? `${without.length} consoles` : without.map((g) => g.name).join(' and ')}` : ''}</span>
      <button className="primary" disabled={busy || !total} onClick={() => { setBusy(true); void api.romAdd({ off: [...off], skip: [...skip], players: { ...Object.fromEntries(fresh.filter((g) => !skip.has(g.system) && g.chosen && players[g.system]).map((g) => [g.system, players[g.system]!])) } }).then(onClose, (e) => { setBusy(false); fail(e) }) }}>{total ? `Add ${games(total)}` : 'Add games'}</button>
    </>}>
      <div className="roms" aria-busy={busy}>
        {!find && <div className="rom-none"><p>Looking for emulators and games…</p></div>}
        {find && !find.folders.length && !busy && <div className="rom-none">
          <p>{find.emulators.length ? `Found ${find.emulators.slice(0, 4).join(', ')}${find.emulators.length > 4 ? ` and ${find.emulators.length - 4} more` : ''}. Now choose the folder with your ROMs.` : 'Choose the folder with your ROMs.'} One folder for all consoles is fine.</p>
          <button className="primary" onClick={addFolder}>Choose a folder</button>
        </div>}
        {!!find?.folders.length && <>
          <ul className="lines rom-folders">{find.folders.map((f) => <li key={f.path}><Icon name="folder" /><div><span className="path">{f.path}</span>{f.from && <small className="faint">Found through {f.from}</small>}</div><button className="ghost" disabled={busy} onClick={() => void load(folders.filter((x) => x !== f.path))}>Leave out</button></li>)}</ul>
          <button className="link" disabled={busy} onClick={addFolder}>Add another folder</button>
        </>}
        {!!fresh.length && <ul className="rom-groups">{fresh.map((g) => {
          const n = on(g), shown = open === g.system
          return <li key={g.system} className={n ? '' : 'off'}>
            <div className="rom-group">
              <input type="checkbox" checked={!skip.has(g.system) && n > 0} aria-label={`Add ${g.name} games`} onChange={() => { if (!skip.has(g.system) && !n) setOff((o) => new Set([...o].filter((k) => !g.games.some((x) => x.key === k)))); else flip(setSkip, g.system) }} />
              <button className="rom-name" aria-expanded={shown} onClick={() => setOpen(shown ? undefined : g.system)}><b>{g.name}</b><small>{n === g.games.length ? games(n) : `${n.toLocaleString()} of ${games(g.games.length)}`}</small><Icon name={shown ? 'up' : 'down'} /></button>
              <PlayerSelect system={g.system} players={g.players} value={players[g.system] ?? g.chosen} onChange={(v) => setPlayers((p) => ({ ...p, [g.system]: v }))} onAdded={(v) => { setPlayers((p) => ({ ...p, [g.system]: v })); void load(folders) }} />
            </div>
            {shown && <ul className="rom-list">{g.games.map((x) => <li key={x.key}><label><input type="checkbox" checked={!skip.has(g.system) && !off.has(x.key)} disabled={skip.has(g.system)} onChange={() => flip(setOff, x.key)} /><span>{x.title}</span><small>{[x.tags, x.discs > 1 ? `${x.discs} discs` : ''].filter(Boolean).join(', ')}</small></label></li>)}</ul>}
          </li>
        })}</ul>}
        {!!find?.unsure.length && <div className="rom-ask"><h3>Which console are these for?</h3>
          <ul className="lines">{find.unsure.map((u) => <li key={u.dir}><div><span className="path">{u.dir}</span><small className="faint">{u.count === 1 ? u.examples[0] : `${u.count} files, such as ${u.examples[0]}`}</small></div><Select label={`Console for ${u.dir}`} placeholder="Choose a console" value={assign[u.dir]} options={consoles} onChange={(v) => say(u.dir, v)} /></li>)}</ul></div>}
        {find && !busy && !!find.folders.length && !fresh.length && !find.unsure.length && <p className="quiet-note">{already ? 'All games in these folders are in your library.' : 'No games were found in these folders. Name each folder after its console, such as “PS2” or “SNES”, or choose another folder.'}</p>}
        {!!already && !!fresh.length && <p className="quiet-note">{games(already)} from these folders {already === 1 ? 'is' : 'are'} already in your library.</p>}
        {fresh.some((g) => g.games.some((x) => x.extra)) && <p className="quiet-note">Other versions of the same game, demos and hacks are unticked. Open a console to change that.</p>}
      </div>
    </Dialog>
  )
}

/** Playing a game for a console that nothing here can play yet. */
export function NeedEmulator({ id, system, names, onClose, onReady }: { id: string; system: string; names: string[]; onClose(): void; onReady(): void }) {
  const { s, fail } = useUi()
  const g = s.games.find((x) => x.id === id)
  const choose = () => void api.addEmulator(system).then((p) => { if (p) void api.setPlayer(system, p).then(onReady, fail) }, fail)
  return (
    <Dialog title={`No emulator for ${systemName(system)} yet`} onClose={onClose} actions={<><button className="secondary" onClick={onReady}>I installed one, try again</button><button className="primary" onClick={choose}>Choose the program</button></>}>
      <p>{g?.title ?? 'This game'} needs one to run. {names.length ? `${names.slice(0, -1).join(', ')}${names.length > 1 ? ' or ' : ''}${names.at(-1)} can play it.` : ''}</p>
      <p>Install one and try again, or show the launcher where its program is.</p>
    </Dialog>
  )
}

export function EmulatorSettings() {
  const { s, fail, addGames } = useUi()
  const e = s.emu
  const [forget, setForget] = useState<string>()
  const inside = forget ? s.games.filter((g) => g.rom?.startsWith(forget)).length : 0
  return <>
    <p>{e.folders.length ? 'New games in these folders are added by themselves.' : 'Bring in the games of your emulators. The launcher sorts them by console and finds their box art.'}</p>
    {!!e.folders.length && <ul className="lines">{e.folders.map((f) => <li key={f}><div className="path">{f}</div><button className="ghost" onClick={() => setForget(f)}>Forget</button></li>)}</ul>}
    <div className="actions"><button className={e.folders.length ? 'secondary' : 'primary'} onClick={() => addGames('emulator')}>{e.folders.length ? 'Import more games' : 'Import emulator games'}</button></div>
    {!!e.systems.length && <><h3>What plays what</h3>
      <ul className="lines plays">{e.systems.map((x) => <li key={x.id}><div><b>{x.name}</b><small className="faint">{games(x.count)}</small></div><PlayerSelect system={x.id} players={x.players} value={x.chosen} onChange={(v) => void api.setPlayer(x.id, v).catch(fail)} /></li>)}</ul></>}
    {!!e.apps.length && <details><summary>{e.apps.length === 1 ? '1 emulator' : `${e.apps.length} emulators`} on this PC</summary>
      <ul className="lines">{e.apps.map((a) => <li key={a.key}><div><b>{a.name}</b><small className="faint path">{a.path}</small></div>{a.own && <button className="ghost" onClick={() => void api.removeEmulator(a.key).catch(fail)}>Remove</button>}</li>)}</ul></details>}
    {forget && <Dialog title="Forget this folder?" onClose={() => setForget(undefined)} actions={<button className="primary" onClick={() => { const f = forget; setForget(undefined); void api.romForget(f).catch(fail) }}>Forget it</button>}>
      <p className="path">{forget}</p><p>{inside ? `${games(inside)} ${inside === 1 ? 'leaves' : 'leave'} your library, with ${inside === 1 ? 'its' : 'their'} play time. ` : ''}The files stay where they are, and so do the saves.</p></Dialog>}
  </>
}
