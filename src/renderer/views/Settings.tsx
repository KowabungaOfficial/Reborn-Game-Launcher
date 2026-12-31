import { ColorSettings } from '../parts/colors'
import { Logo } from '../parts/logo'
import { ControllerSettings } from '../parts/controllers'
import { useEffect, useRef, useState } from 'react'
import { providerById } from '../../shared/providers'
import type { Settings } from '../../shared/types'
import { ago, api, bytes, useUi } from '../lib'
import { useSearch } from '../search'
import { Count, Dialog, Icon, Select, Switch } from '../parts/bits'
import { OwnPlaces } from '../parts/ownstore'
import { AccountSettings } from '../parts/accounts'
import { ProfileForm } from '../parts/people'
import { DeckSettings } from '../parts/steamdeck'
import { ArtSettings } from '../parts/artwork'
import { AchievementSettings } from './Achievements'
import { LauncherSettings } from '../parts/launchers'
import { EmulatorSettings } from '../parts/emulators'
import { CloudForm } from '../parts/CloudForm'
import { ProtonLibrary, ProtonSelect } from '../parts/proton'
import { ChooseStores } from './Library'

const STOPS = ['wheel', 'pointerdown', 'keydown'] as const

/** `asked`: a new one each time a section is asked for, also the same one again. */
export function SettingsPage({ section, asked }: { section?: string; asked?: object }) {
  const { s, fail, addGames } = useUi()
  const [stores, setStores] = useState(false)
  const [change, setChange] = useState(false)
  const [off, setOff] = useState(false)
  const root = useRef<HTMLElement>(null), box = useRef<HTMLInputElement>(null), { words, look, hits } = useSearch(root)
  // Lists above the section can still load and push it down, so it is held in place until the person scrolls.
  useEffect(() => {
    const to = section && root.current?.querySelector(`#${section}`)
    if (!to) return
    const hold = () => to.scrollIntoView({ block: 'start' }), grown = new ResizeObserver(hold), stop = () => { grown.disconnect(); for (const e of STOPS) removeEventListener(e, stop, true) }
    hold(); grown.observe(root.current!)
    for (const e of STOPS) addEventListener(e, stop, { capture: true, passive: true })
    const over = setTimeout(stop, 2500)
    return () => { clearTimeout(over); stop() }
  }, [section, asked])
  // The list on the left follows what is on screen.
  const [at, setAt] = useState('profile')
  useEffect(() => {
    const box = root.current!.parentElement!
    const follow = () => {
      if (!root.current) return
      const all = [...root.current!.querySelectorAll<HTMLElement>('.settings-body > section')]
      const end = box.scrollTop + box.clientHeight >= box.scrollHeight - 4
      setAt((end ? all.at(-1) : all.filter((x) => x.getBoundingClientRect().top < box.getBoundingClientRect().top + 140).at(-1) ?? all[0])!.id)
    }
    follow()
    box.addEventListener('scroll', follow, { passive: true })
    // Parts that load later push the others down.
    const grown = new ResizeObserver(follow)
    grown.observe(root.current!)
    return () => { box.removeEventListener('scroll', follow); grown.disconnect() }
  }, [])
  const set = (p: Partial<Settings>) => void api.setSettings(p).catch(fail)
  const st = s.settings, c = s.cloud
  const p = providerById(c.provider)
  const connected = (c.status === 'ready' || c.status === 'error') && !change
  const used = st.stores ?? []
  const deck = s.platform === 'linux' && s.device.steam !== undefined, deckName = s.device.name === 'Steam Deck' ? 'Steam Deck' : 'Gaming Mode', heldName = s.device.name === 'this handheld' ? 'Handheld' : s.device.name!
  const sections = [['profile', 'Profile'], ['colors', 'Look and colors'], ['controllers', 'Controllers'], ['accounts', 'Accounts'], ['medals', 'Achievements'], ['copies', 'Save copies'], ['cloud', 'Cloud backup'], ['games', 'Stores and folders'], ['downloads', 'Downloads'], ['launchers', 'Store launchers'], ['emulators', 'Emulators'], ['art', 'Artwork'], ['mods', 'Mods'], ...(s.proton ? [['proton', 'Proton']] : []), ...(deck ? [['deck', deckName]] : []), ...(s.device.handheld ? [['handheld', heldName]] : []), ['app', 'App']] as [string, string][]
  return (
    <section className="settings" ref={root}>
      <nav aria-label="Settings">
        <label className="search"><Icon name="search" /><input ref={box} type="search" placeholder="Search settings" aria-label="Search settings" value={words} onChange={(e) => look(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape' && words) { e.preventDefault(); e.stopPropagation(); look('') } }} /></label>
        {sections.map(([id, label]) => <a key={id} href={`#${id}`} aria-current={at === id || undefined} onClick={(e) => { e.preventDefault(); root.current?.querySelector(`#${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }}>{label}</a>)}</nav>
      <div className="settings-body">
        {hits === 0 && <div className="nothing"><p>No setting has “{words.trim()}” in it.</p><button className="secondary" onClick={() => { look(''); box.current?.focus() }}>Show all settings</button></div>}
        <section id="profile" className="panel">
          <h2>Profile</h2>
          <ProfileForm />
          <DeviceName value={s.deviceName} onSave={(n) => void api.setDeviceName(n).catch(fail)} />
        </section>

        <section id="colors" className="panel">
          <h2>Look and colors</h2>
          <ColorSettings />
        </section>

        <section id="controllers" className="panel">
          <h2>Controllers</h2>
          <ControllerSettings />
        </section>

        <section id="accounts" className="panel">
          <h2>Accounts</h2>
          <AccountSettings />
        </section>

        <section id="medals" className="panel">
          <h2>Achievements</h2>
          <AchievementSettings />
        </section>

        <section id="copies" className="panel">
          <h2>Save copies</h2>
          <p className="help">When you stop playing and the save has changed, a copy of it stays on this PC{connected ? ` and goes to ${p?.name ?? 'your cloud'}` : ''}. If a save ever breaks, open the game’s page and go back to an older one.</p>
          <Switch label="Keep copies of my saves" on={st.copies} help={st.copies ? undefined : connected ? 'Only the newest save of each game is kept, for the cloud.' : 'No new copies are made.'} onChange={(v) => set({ copies: v })} />
          {st.copies && <>
            <div className="row"><div><b>How many of each game</b><p className="help">The last {st.keep} {st.keep === 1 ? 'save is' : 'saves are'} kept, and older ones are deleted.</p></div><Count label="How many saves of each game" value={st.keep} min={1} max={500} onChange={(keep) => set({ keep })} /></div>
          </>}
          <Switch label="Find saves by itself" on={st.findSaves} help="For games whose save folder nobody has listed. After you play one, the launcher looks for what it wrote, and remembers the place." onChange={(v) => set({ findSaves: v })} />
          <CopiesUsed />
        </section>

        <section id="cloud" className="panel">
          <h2>Cloud backup</h2>
          <p className="help">Everything that belongs to you: saves and their copies, the launcher’s settings, artwork, your name and picture, achievements with their points, and the hours you played.</p>
          {connected ? <>
            <div className="row"><Logo id={c.provider!} /><div><b>{p?.name}</b><p className={c.status === 'error' ? 'bad' : 'help'}>{c.status === 'error' ? c.message : <>{c.account ? `${c.account}. ` : ''}{c.used !== undefined && c.total ? `${bytes(c.used)} of ${bytes(c.total)} used. ` : ''}{c.lastSync ? `Last upload ${ago(c.lastSync)}.` : 'Nothing uploaded yet.'}</>}</p></div>
              <div className="actions"><button className="secondary" onClick={() => setChange(true)}>Change</button><button className="secondary" onClick={() => setOff(true)}>Disconnect</button></div></div>
          </> : <>
            <p>{s.cloudBefore && c.status === 'off' ? `This portable launcher used ${s.cloudBefore} before. Connect it on this PC too, and your saves come along.` : 'Pick where your saves should go.'}</p>
            <CloudForm onDone={() => setChange(false)} />
            {change && c.status !== 'connecting' && <button className="ghost" onClick={() => setChange(false)}>Keep {p?.name}</button>}
          </>}
          {connected && <>
            <Switch label="Upload saves after I play" on={st.uploadAfterPlay} help="Also for games that you start from Steam or the desktop, while the launcher is open or in the tray." onChange={(v) => set({ uploadAfterPlay: v })} />
            <Switch label="Get newer saves before I play" on={st.fetchBeforePlay} help="If both PCs have new progress, the launcher asks which one to use." onChange={(v) => set({ fetchBeforePlay: v })} />
          </>}
          {connected && <Backup />}
          <FolderName value={st.cloudFolder} onSave={(cloudFolder) => set({ cloudFolder })} />
        </section>

        <section id="games" className="panel">
          <h2>Stores and folders</h2>
          <div className="row"><div><b>Stores</b><p className="help">{used.length ? s.stores.filter((x) => x.enabled).map((x) => `${x.name} (${x.count})`).join(', ') : 'None chosen'}</p></div><div className="actions"><button className="secondary" onClick={() => setStores(true)}>Choose</button><button className="secondary" disabled={s.scanning} onClick={() => void api.rescan()}>{s.scanning ? 'Looking…' : 'Look for new games'}</button></div></div>
          <h3>Your own store</h3>
          <p className="help">Folders with installers, archives or disc images, also on a network drive. The launcher shows the games in them like a store does, on the page Stores.</p>
          <OwnPlaces />
          <h3>Game folders</h3>
          <p className="help">Games that are ready to play in a folder.</p>
          {!!st.gameFolders.length && <ul className="lines">{st.gameFolders.map((f) => <li key={f}><div className="path">{f}</div><button className="secondary" onClick={() => addGames('folder', f)}>Scan again</button><button className="ghost" onClick={() => void api.forgetFolder(f)}>Forget</button></li>)}</ul>}
          <div className="actions"><button className="secondary" onClick={() => addGames('folder')}>Add a folder</button><button className="secondary" onClick={() => addGames('installers')}>Run installers</button></div>
        </section>

        <section id="downloads" className="panel">
          <h2>Downloads</h2>
          <DefaultFolder />
          <Switch label="Ask before every download" on={st.askInstall} help="Shows how large the game is and lets you pick another folder. When this is off, one click on a game starts its download." onChange={(v) => set({ askInstall: v })} />
          <Switch label="Keep games up to date" on={st.autoUpdateGames} help="For games that the launcher downloaded. Steam looks after its own." onChange={(v) => set({ autoUpdateGames: v })} />
        </section>

        <section id="launchers" className="panel">
          <h2>Store launchers</h2>
          <LauncherSettings />
        </section>

        <section id="emulators" className="panel">
          <h2>Emulators</h2>
          <EmulatorSettings />
        </section>

        <section id="art" className="panel">
          <h2>Artwork</h2>
          <ArtSettings />
        </section>

        <section id="mods" className="panel">
          <h2>Mods</h2>
          <Switch label="Offer Reborn and Revived mods for my games" help="When you have a game that KowabungaOfficial made a mod for, the launcher tells you what the mod fixes and asks if you want it." on={st.modOffers} onChange={(v) => set({ modOffers: v })} />
          {!!st.modsMuted.length && <><h3>Not asked again</h3><ul className="lines">{st.modsMuted.map((id) => <li key={id}><div><b>{s.mods.find((m) => m.id === id)?.name ?? modName(id)}</b></div><button className="secondary" onClick={() => void api.modAskAgain(id).catch(fail)}>Ask me again</button></li>)}</ul></>}
        </section>

        {s.proton && <section id="proton" className="panel">
          <h2>Proton</h2>
          <p>Runs Windows games that aren’t started by Steam. Each game can use a different version, on its own page.</p>
          <div className="field"><span>Default version</span><ProtonSelect value={st.proton} onChange={(v) => v && set({ proton: v })} /></div>
          <Switch label="Start games with umu" on={st.umu} help="umu runs Proton the way Steam does, with Steam’s runtime and ready-made fixes for many games. Turn it off, and the launcher starts Proton directly. Some games then need libraries that your system may not have." onChange={(v) => set({ umu: v })} />
          <h3>All versions</h3>
          <ProtonLibrary />
        </section>}

        {deck && <section id="deck" className="panel">
          <h2>{deckName}</h2>
          <DeckSettings />
        </section>}

        {s.device.handheld && <section id="handheld" className="panel">
          <h2>{heldName}</h2>
          {!s.portable && <Switch label="Open the launcher when Windows starts" on={st.openAtLogin} help="In fullscreen, ready for the controller." onChange={(v) => set({ openAtLogin: v, ...(v ? { startFullscreen: true } : {}) })} />}
          <Switch label="Open in fullscreen" on={st.startFullscreen} help="The big view that works with the controller. Turn it off to use the launcher as a window." onChange={(v) => set({ startFullscreen: v })} />
          <p className="quiet-note">Windows’ Xbox mode only offers a few launchers as its home app, and others can’t add themselves to it. The first switch gets you nearly the same: the launcher is what you see after the start.</p>
        </section>}

        <section id="app" className="panel">
          <h2>App</h2>
          <Switch label="Show a Play button under each game" on={st.playButtons} help="Clicking a game’s artwork starts it either way." onChange={(v) => set({ playButtons: v })} />
          {!s.device.gaming && !s.device.handheld && <Switch label="Open in fullscreen" on={st.startFullscreen} help="The big view for a TV, a handheld or a controller. F11 switches at any time." onChange={(v) => set({ startFullscreen: v })} />}
          <Switch label="Show batteries of wireless devices" on={st.batteries} onChange={(v) => set({ batteries: v })} />
          {st.batteries && <Headsets />}
          {!s.device.gaming && <Switch label="Minimize when a game starts" on={st.minimizeOnPlay} onChange={(v) => set({ minimizeOnPlay: v })} />}
          {!s.device.gaming && <Switch label="Keep running in the tray when closed" on={st.closeToTray} onChange={(v) => set({ closeToTray: v })} />}
          {!s.portable && !s.device.gaming && !s.device.handheld && <Switch label="Open when I sign in to this PC" on={st.openAtLogin} onChange={(v) => set({ openAtLogin: v })} />}
          <div className="field"><span>When there is a new version</span><Select wide label="When there is a new version" value={!st.updateNotices ? 'no' : st.updateAuto ? 'auto' : 'ask'} options={[{ value: 'ask', label: 'Ask me, and show what is new' }, { value: 'auto', label: 'Install it, and tell me what is new' }, { value: 'no', label: 'Don’t look for one' }]} onChange={(v) => set({ updateNotices: v !== 'no', updateAuto: v === 'auto' })} /></div>
          <div className="row"><div><b>Version {s.version}</b><p className={s.update.status === 'failed' ? 'bad' : 'help'}>{{ idle: '', checking: 'Looking on GitHub…', current: 'This is the newest version.', available: `${s.update.current} --> ${s.update.version}`, downloading: 'Downloading…', unpacking: 'Getting the new version ready…', restarting: 'Restarting…', failed: s.update.error }[s.update.status]}</p></div><button className="secondary" disabled={s.update.status === 'checking'} onClick={() => void api.updateCheck().catch(fail)}>Check for updates</button></div>
          {s.portable && <div className="row"><div><b>Portable version</b><p className="help">Everything is in the launcher’s own folder. Close it and copy the folder to take it along; each PC signs in to your cloud once.</p></div><button className="secondary" onClick={() => void api.openPath(s.portable!).catch(fail)}>Open its data</button></div>}
          <p className="quiet-note">Save locations come from <button className="link" onClick={() => void api.openLink('https://www.pcgamingwiki.com')}>PCGamingWiki</button> through the <button className="link" onClick={() => void api.openLink('https://github.com/mtkennerly/ludusavi-manifest')}>Ludusavi manifest</button>. Uploads use <button className="link" onClick={() => void api.openLink('https://rclone.org')}>rclone</button>, archives open with <button className="link" onClick={() => void api.openLink('https://www.7-zip.org')}>7-Zip</button>. Box art of console games comes from <button className="link" onClick={() => void api.openLink('https://github.com/libretro-thumbnails')}>libretro-thumbnails</button>. Games are downloaded with <button className="link" onClick={() => void api.openLink('https://github.com/legendary-gl/legendary')}>legendary</button> (Epic), <button className="link" onClick={() => void api.openLink('https://github.com/Heroic-Games-Launcher/heroic-gogdl')}>gogdl</button> (GOG) and <button className="link" onClick={() => void api.openLink('https://github.com/imLinguin/nile')}>nile</button> (Amazon). Achievements of emulator games come from <button className="link" onClick={() => void api.openLink('https://retroachievements.org')}>RetroAchievements</button>. Covers by players come from <button className="link" onClick={() => void api.openLink('https://www.steamgriddb.com')}>SteamGridDB</button>{s.platform === 'linux' && <>, ratings of games with Proton from <button className="link" onClick={() => void api.openLink('https://www.protondb.com')}>ProtonDB</button></>}.</p>
        </section>
      </div>
      {stores && <ChooseStores onClose={() => setStores(false)} fail={fail} />}
      {off && <Dialog title={`Disconnect ${p?.name}?`} onClose={() => setOff(false)} actions={<button className="primary" onClick={() => { setOff(false); void api.cloudDisconnect().catch(fail) }}>Disconnect</button>}><p>Saves already in {p?.name} stay there. New ones are only kept on this PC until you connect a cloud again.</p></Dialog>}
    </section>
  )
}

/** What the lists of saves and hours call this PC. */
/** What is in the cloud besides saves, and settings of other PCs. */
function Backup() {
  const { s, fail } = useUi(), b = s.backup, art = b.art
  const use = (id: string) => void api.useSettings(id).catch(fail)
  return <>
    <div className="row"><div><b>Settings, profile, achievements and artwork</b><p className={b.error ? 'bad' : 'help'}>{b.error ?? (!b.at ? 'Getting ready…' : art && art.done < art.total ? `Artwork: ${art.done} of ${art.total} pictures are done. It goes on in the background.` : `Backed up ${ago(b.at)}${art?.total ? `, with ${art.total} pictures` : ''}.`)}</p></div></div>
    {b.pcs.map((p) => <div className="row" key={p.id}><div><b>Settings from {p.name}</b><p className="help">Backed up {ago(p.at)}. Folders and sign-ins of that PC stay there.</p></div><button className="secondary" onClick={() => use(p.id)}>Use on this PC</button></div>)}
    {b.undo && <div className="row"><div><b>Your settings from before</b><p className="help">This PC had others until you took over settings from the backup.</p></div><button className="secondary" onClick={() => use('back')}>Go back to them</button></div>}
  </>
}

/** Headsets with a USB receiver only speak their maker's language. HeadsetControl knows many of them. */
function Headsets() {
  const { fail } = useUi(), [h, set] = useState<{ there: boolean; own: boolean; found: number; command?: string }>(), [busy, setBusy] = useState(false)
  useEffect(() => { void api.headsets().then(set, () => {}) }, [])
  const go = (what: 'get' | 'remove') => { setBusy(true); void api.headsets(what).then(set, fail).finally(() => setBusy(false)) }
  if (!h) return null
  return <div className="row"><div>
    <b>Headsets with a USB receiver</b>
    <p className="help">{h.there ? (h.found ? `${h.found === 1 ? 'One is' : `${h.found} are`} connected and shown.` : 'None is connected right now, or HeadsetControl doesn’t know it.') : 'Gaming headsets from SteelSeries, Logitech, Corsair, HyperX and others. A free program by others, HeadsetControl, reads their battery. The launcher downloads it from GitHub (1.5 MB) and starts it now and then.'} <button className="link" onClick={() => void api.openLink('https://github.com/Sapd/HeadsetControl#supported-devices').catch(fail)}>Which headsets</button></p>
    {h.there && !h.found && h.command && <details><summary>Allow access to the headset on Linux</summary><p className="help">Copy this into a terminal once. It asks for your password.</p><div className="command"><pre tabIndex={0}>{h.command}</pre></div><button className="secondary" onClick={() => void api.copyText(h.command!).catch(fail)}>Copy</button></details>}
  </div>{h.own ? <button className="secondary" disabled={busy} onClick={() => go('remove')}>Remove</button> : !h.there && <button className="secondary" disabled={busy} onClick={() => go('get')}>{busy ? 'Downloading…' : 'Get it'}</button>}</div>
}

function DeviceName({ value, onSave }: { value: string; onSave(v: string): void }) {
  const [v, set] = useState(value)
  useEffect(() => set(value), [value])
  return <label className="field"><span>Name of this PC</span><input spellCheck={false} maxLength={40} value={v} onChange={(e) => set(e.target.value)} onBlur={() => v.trim() !== value && onSave(v)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} /><small className="faint">Your other PCs show it next to the saves that come from here.</small></label>
}

const modName = (id: string) => id.split('-').map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ')

/** Where new games go. */
function DefaultFolder() {
  const { s, fail } = useUi()
  const dir = s.settings.installDir
  const pick = () => void api.pickFolder('Where should downloaded games go?', dir || s.gamesDir).then((d) => { if (d) return api.setSettings({ installDir: d }) }).catch(fail)
  return <div className="row"><div><b>Folder for new games</b><p className="help path">{dir || s.gamesDir}</p></div><div className="actions"><button className="secondary" onClick={pick}>Change</button>{dir && <button className="ghost" onClick={() => void api.setSettings({ installDir: '' }).catch(fail)}>Use the usual one</button>}</div></div>
}

function FolderName({ value, onSave }: { value: string; onSave(v: string): void }) {
  const [v, set] = useState(value)
  return <label className="field"><span>Folder in the cloud</span><input value={v} spellCheck={false} onChange={(e) => set(e.target.value)} onBlur={() => { if (v.trim() && v !== value) onSave(v.trim()); else set(value) }} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} /><small className="faint">Use the same name on every PC.</small></label>
}

function CopiesUsed() {
  const { s, go } = useUi(), [used, setUsed] = useState<{ copies: number; bytes: number }>(), all = s.games.reduce((n, g) => n + g.save.blocks.length, 0)
  useEffect(() => { void api.copiesUsed().then(setUsed, () => {}) }, [all])
  return used?.copies ? <p className="quiet-note">{used.copies === 1 ? 'One copy uses' : `${used.copies.toLocaleString('en-US')} copies use`} {bytes(used.bytes)} on this PC. <button className="link" onClick={() => go({ page: 'saves' })}>See all saves</button></p> : null
}
