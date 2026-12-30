import { useEffect, useState } from 'react'
import type { LinuxTools } from '../../shared/types'
import { api, useLoad, useUi } from '../lib'
import { Dialog } from './bits'

/** What a Steam Deck and PCs like it have besides Steam. Shown in the settings on every Linux PC that has Steam. */
export function DeckSettings() {
  const { s, fail, addGames } = useUi()
  const [rev, setRev] = useState(0), [steps, setSteps] = useState(false), [setup, setSetup] = useState(false)
  // Installed in the meantime, maybe from Steam's own menu.
  useEffect(() => { const f = () => setRev((n) => n + 1), t = setInterval(f, 15_000); addEventListener('focus', f); return () => { removeEventListener('focus', f); clearInterval(t) } }, [])
  const t = useLoad(() => api.linuxTools(), [rev]), d = t?.decky
  return <>
    {s.device.steam !== undefined && <div className="row"><div><b>Steam’s library</b><p className="help">{s.device.steam ? 'The launcher is in it. In Steam’s Gaming Mode you find it under Non-Steam.' : 'Puts the launcher into Steam, so it also opens in Steam’s Gaming Mode, as on a Steam Deck. Single games can be added on their own page.'}</p></div>{s.device.steam ? <span className="slot-now">Added</span> : <button className="secondary" onClick={() => void api.steamAdd().catch(fail)}>Add to Steam</button>}</div>}
    {d && <div className="row"><div><b>Decky Loader</b><p className="help">{d.here ? `Plugins for Steam’s side menu${d.version ? `, version ${d.version}` : ''}.` : 'Adds plugins to Steam’s side menu, the one behind the … button. The launcher has a plugin for it.'}</p></div>{d.here ? <span className="slot-now">Installed</span> : <button className="secondary" onClick={() => setSetup(true)}>Get it</button>}</div>}
    {d?.here && <div className="row"><div><b>The launcher’s plugin</b><p className="help">{!d.plugin ? 'Start games, watch downloads, back up saves and chat from Steam’s side menu, also while you play.' : d.plugin === d.zip ? 'Press … and choose the plug, then Reborn Game Launcher.' : `${d.plugin} --> ${d.zip}. The plugin itself offers the new version too.`}</p></div>{d.plugin === d.zip ? <span className="slot-now">Installed</span> : <button className="secondary" onClick={() => setSteps(true)}>{d.plugin ? 'Update' : 'Install'}</button>}</div>}
    {t?.emulation.map((e) => <div className="row" key={e.path}><div><b>{e.name}</b><p className="help path">{e.path}</p></div>{e.added ? <span className="slot-now">In your library</span> : <button className="secondary" onClick={() => addGames('emulator', e.path)}>Import its games</button>}</div>)}
    {t && <>{!!t.tools.length && <><h3>To start games with</h3>
      <ul className="lines">{t.tools.map((x) => <li key={x.id}><div><b>{x.name}</b><small className="faint">{x.about}</small></div></li>)}</ul></>}
      <p className="quiet-note">{t.tools.length ? 'Found on this PC. Turn them on for each game on its own page, under Options.' : 'When GameMode, MangoHud, vkPost, vkBasalt or the Decky plugins for frame generation are on this PC, you can turn them on for each game on its own page.'}</p></>}
    {setup && <GetDecky gaming={s.device.gaming} onClose={() => { setSetup(false); setRev((n) => n + 1) }} />}
    {steps && <PluginSteps update={!!d?.plugin} onClose={() => setSteps(false)} done={!!d?.plugin && d.plugin === d.zip} />}
  </>
}

function GetDecky({ gaming, onClose }: { gaming: boolean; onClose(): void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string>()
  const go = async () => { setBusy(true); setError(undefined); try { await api.deckyGet(); onClose() } catch (e) { setError((e as Error).message) } setBusy(false) }
  return <Dialog title="Get Decky Loader" onClose={busy ? undefined : onClose} actions={gaming ? <button className="primary" onClick={onClose}>OK</button> : <button className="primary" autoFocus data-first="" disabled={busy} onClick={() => void go()}>{busy ? 'Its installer is open…' : 'Open its installer'}</button>}>
    <p>Decky Loader is made by other people, not by Valve or this launcher. It changes Steam’s menu, and an update of Steam can stop it for a while.</p>
    {gaming ? <ol className="steps"><li>Press the Steam button, choose <b>Power</b>, then <b>Switch to Desktop</b>.</li><li>Open Reborn Game Launcher there, and come back to this part of the settings.</li><li>Press <b>Get it</b>. The launcher opens Decky’s own installer.</li></ol>
      : <p>The launcher downloads Decky’s own installer from its GitHub page and opens it. The installer asks for your password, because it adds something to the system. The launcher doesn’t see it.</p>}
    {error && <p className="bad">{error}</p>}
  </Dialog>
}

/** Decky only takes plugins that the person picks there. */
function PluginSteps({ update, done, onClose }: { update: boolean; done: boolean; onClose(): void }) {
  const { s } = useUi()
  const [file, setFile] = useState<string>(), [error, setError] = useState<string>()
  useEffect(() => { void api.deckyZip().then(setFile, (e) => setError((e as Error).message)) }, [])
  return <Dialog title={done ? 'The plugin is installed' : update ? 'Update the plugin' : 'Install the plugin'} onClose={onClose} actions={<button className="primary" autoFocus data-first="" onClick={onClose}>{done ? 'Done' : 'OK'}</button>}>
    {done ? <p>Press the … button, choose the plug, then <b>Reborn Game Launcher</b>.</p> : <>
      {error ? <p className="bad">{error}</p> : <p>{file ? <>The plugin is in your Downloads folder: <span className="path">{file.split('/').at(-1)}</span></> : 'Putting the plugin into your Downloads folder…'}</p>}
      <ol className="steps">
        {!s.device.gaming && <li>Go back to Gaming Mode.</li>}
        <li>Press the … button and choose the plug at the bottom. That is Decky.</li>
        <li>Open the gear at the top. Under <b>General</b>, turn on <b>Developer mode</b>.</li>
        <li>Under <b>Developer</b>, find <b>Install Plugin from ZIP File</b> and press <b>Browse</b>.</li>
        <li>Pick the file in Downloads. Decky warns that it didn’t check this plugin itself, and asks if you want it.</li>
      </ol>
      <p className="quiet-note">You only do this once. Later versions are offered in the plugin.</p></>}
  </Dialog>
}
