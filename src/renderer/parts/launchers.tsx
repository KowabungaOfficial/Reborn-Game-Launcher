import { useEffect, useState } from 'react'
import type { LaunchersView, LauncherView } from '../../shared/types'
import { linuxCommand } from '../../shared/linux'
import { api, useUi } from '../lib'
import { Icon } from './bits'

/** Game Jolt's app is a "game" on Game Jolt itself. */
const JOLT_APP = '362412'

/** The stores' own apps, for everybody who wants one next to this launcher. */
export function LauncherSettings() {
  const { s, fail, get, go } = useUi()
  const [v, setV] = useState<LaunchersView>(), [off, setOff] = useState<string[]>([]), [copied, setCopied] = useState(false), [asking, setAsking] = useState(false)
  useEffect(() => { let live = true; void api.launchers().then((x) => { if (live) setV(x) }, fail); return () => { live = false } }, [s.launchersRev, s.scanning])
  // Something that was installed in a terminal shows up when the person comes back.
  useEffect(() => { const again = () => void api.launchers().then(setV, () => {}); addEventListener('focus', again); return () => removeEventListener('focus', again) }, [])
  if (!v) return <p className="help">Looking for launchers on this PC…</p>
  const d = v.distro, missing = (v.native ?? []).filter((x) => !x.here), chosen = missing.filter((x) => !off.includes(x.id)).map((x) => x.id), cmd = d && linuxCommand(d, chosen)
  const jolt = s.games.find((g) => g.id === `gamejolt:${JOLT_APP}`)
  const line = (a: LauncherView) => <li key={a.id}>
    <div><b>{a.name}</b><small className="faint">{a.state === 'busy' ? a.note : a.about}</small>{a.state === 'busy' && <progress max={1} value={a.share} aria-label={a.note} />}</div>
    {a.state === 'here' ? <button className="secondary" onClick={() => void api.launcherOpen(a.id).catch(fail)}>Open</button>
      : a.state === 'busy' ? <button className="secondary" disabled>Installing</button>
      : a.state === 'never' ? <span className="faint">Windows only</span>
      : a.id === 'riot' ? <button className="secondary" onClick={() => { if (s.accounts.some((x) => x.id === 'riot' && x.status !== 'off')) return go({ page: 'library' }); void api.signIn('riot').then(() => go({ page: 'library' }), fail) }}>Add its games</button>
      : <button className="secondary" onClick={() => void api.launcherGet(a.id).catch(fail)}>{a.proton ? 'Install with Proton' : 'Install'}</button>}
  </li>
  const joltLine = <li key="gamejolt"><div><b>Game Jolt</b><small className="faint">Not needed for Game Jolt’s games here.</small></div>
    <button className="secondary" disabled={asking || !!s.run} onClick={() => { if (jolt && !jolt.away) return void api.play(jolt.id).catch(fail); setAsking(true); void api.shopTake('gamejolt', JOLT_APP).then(get, fail).finally(() => setAsking(false)) }}>{jolt && !jolt.away ? 'Open' : 'Install'}</button></li>
  return <>
    <p className="help">This launcher downloads most games without them. Some games need their store’s own app to start, and the launcher gets that by itself when you download one. Here you can get any of them on their own.</p>
    {d && <>
      <h3>Made for Linux</h3>
      <ul className="lines">{(v.native ?? []).map((x) => <li key={x.id}>
        {!x.here && <input type="checkbox" id={`get-${x.id}`} checked={!off.includes(x.id)} onChange={(e) => { setCopied(false); setOff(e.target.checked ? off.filter((o) => o !== x.id) : [...off, x.id]) }} />}
        <div><label htmlFor={`get-${x.id}`}><b>{x.name}</b></label><small className="faint">{x.about}</small></div>
        {x.here ? <button className="secondary" onClick={() => void api.launcherOpen(x.id).catch(fail)}>Open</button> : null}
      </li>)}{joltLine}</ul>
      {cmd?.text ? <div className="command">
        <p>{cmd.how === 'file' ? <>You have {d.name}. Add this to <code>/etc/nixos/configuration.nix</code>, then run <code>sudo nixos-rebuild switch</code>.</> : <>You have {d.name}. Copy this, paste it into a terminal and press Enter. It asks for your password.</>}</p>
        <pre tabIndex={0}>{cmd.text}</pre>
        <div className="actions"><button className="primary" onClick={() => void api.copyText(cmd.text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 4000) }, fail)}><Icon name={copied ? 'check' : 'copy'} />{copied ? 'Copied' : 'Copy'}</button></div>
        {d.family === 'other' && cmd.how === 'terminal' && <p className="quiet-note">This needs Flatpak. If the terminal doesn’t know it, install it first: <button className="link" onClick={() => void api.openLink('https://flatpak.org/setup/')}>how to set it up</button>.</p>}
      </div> : !!missing.length && <p className="quiet-note">Tick a launcher to see the command that installs it.</p>}
      <h3>Made for Windows, run with Proton</h3>
      <p className="help">Each one gets a place of its own. Install a game in it, and the game shows up in your library.</p>
    </>}
    <ul className="lines">{v.apps.map(line)}{!d && joltLine}</ul>
  </>
}
