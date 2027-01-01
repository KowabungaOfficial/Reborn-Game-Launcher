import { useEffect, useState } from 'react'
import type { GameView, SnapshotView } from '../../shared/types'
import { ago, api, bytes, fromName, playtime, recompLine, useLoad, useUi, when } from '../lib'
import { PickExe } from '../parts/adding'
import { PlayerSelect } from '../parts/emulators'
import { Blocks, Cover, Dialog, Icon, Points, saveLine, Select, Switch } from '../parts/bits'
import { downloadOf, DownloadButtons, Meter, progressLine } from '../parts/downloads'
import { ModPanel } from '../parts/offers'
import { PlayingNow } from '../parts/people'
import { NoTrophies, Trophies } from '../parts/trophies'
import { Artwork } from '../parts/artwork'
import { hasTool, withTool } from '../../shared/launch'
import { ProtonSelect, useProtonName } from '../parts/proton'

export function GamePage({ id }: { id: string }) {
  const { s, go, play, fail, chooseSave } = useUi()
  const g = s.games.find((x) => x.id === id)
  const [restore, setRestore] = useState<SnapshotView>()
  const [pickExe, setPickExe] = useState(false)
  const [remove, setRemove] = useState(false)
  const stamp = `${g?.save.state}/${g?.save.blocks.map((b) => b.id + b.cloud).join()}`
  const [wentBack, setWentBack] = useState(0)
  const saves = useLoad(() => api.saves(id), [id, stamp, wentBack])
  const places = useLoad(() => api.locations(id), [id, stamp, s.saveData.ready, s.games.length])
  const [placeRev, setPlaceRev] = useState(0)
  const custom = useLoad(() => api.locations(id), [placeRev])
  const [uninstall, setUninstall] = useState(false), [art, setArt] = useState<'cover' | 'hero'>()
  useEffect(() => { if (!g) go({ page: 'library' }) }, [!g])
  // Games that aren't installed only get their large picture when someone looks at them.
  useEffect(() => { if (g?.away && !g.hero) new Image().src = `art://hero/${encodeURIComponent(id)}` }, [id, g?.away])
  if (!g) return null
  const cloud = s.cloud.status !== 'off'
  const console = s.emu.systems.find((x) => x.id === g.system), auto = console?.players.find((p) => p.value === console.chosen)?.label
  const plays = console?.players.find((p) => p.value === g.player)?.label ?? auto
  const line = saveLine(g.save, cloud)
  const running = s.run?.gameId === id, down = downloadOf(s.downloads, id)
  const update = (p: Parameters<typeof api.updateGame>[1]) => void api.updateGame(id, p).catch(fail)
  const where = (placeRev ? custom : places) ?? []
  const addPlace = (k: 'folder' | 'file') => void api.addSavePath(id, k).then(() => setPlaceRev((n) => n + 1), fail)
  return (
    <section className={g.hero ? 'game art' : 'game'} style={g.hero ? { ['--art' as any]: `url("${g.hero}")` } : undefined}>
      <div className={g.away ? 'game-top away' : 'game-top'}>
        <button className="art-play" title={`${g.away ? 'Download' : 'Play'} ${g.title}`} aria-label={`${g.away ? 'Download' : 'Play'} ${g.title}`} disabled={(!!s.run && !g.away) || g.missing || !!g.needs || !!down} onClick={(e) => { if (e.detail < 2) play(id) }}><Cover g={g} /></button>
        <div className="game-head">
          <h1>{g.title}</h1>
          <p>{playtime(g.minutes, g.lastPlayed)}{g.lastPlayed ? `, last ${ago(g.lastPlayed)}` : ''}. {g.missing ? (g.system ? 'Its file is gone.' : 'Not installed any more.') : g.away && g.source === 'mystore' ? `In ${s.ownStore.name}, not installed.${g.shelf ? ` ${bytes(g.shelf.size)}.` : ''}` : g.away ? `In your ${fromName(g)} account, not installed.` : g.system ? `${fromName(g)}${plays ? `, plays with ${plays}` : ''}.` : g.recomp ? `${recompLine(g.recomp)}.` : `From ${fromName(g)}.`}</p>
          {g.trophies && <p className="with-icon"><Icon name="trophy" /><button className="link plain" onClick={() => go({ page: 'trophies', id })}>{g.trophies.unlocked} of {g.trophies.total} achievements</button>{!!g.trophies.max && <Points n={g.trophies.points ?? 0} of={g.trophies.max} />}</p>}
          {g.deck && ((s.device.name && !s.device.handheld) || g.deck !== 'unsupported') && <p className={`deck-note ${g.deck}`}><Icon name={g.deck === 'verified' ? 'check' : g.deck === 'playable' ? 'info' : 'close'} />{g.deck === 'verified' ? `Verified on Steam Deck${s.device.handheld && s.device.name !== 'Steam Deck' ? ', so it suits a handheld' : ''}` : g.deck === 'playable' ? 'Playable on Steam Deck' : 'Not supported on Steam Deck, says Valve'}</p>}
          {s.platform === 'linux' && <ProtonDbLine id={id} />}
          <PlayingNow id={id} />
          {down && <div className="game-down"><div><small className={down.status === 'failed' ? 'bad' : ''}>{progressLine(down)}</small>{down.status !== 'waiting' && down.status !== 'failed' && !(down.status === 'paused' && down.message) && <Meter d={down} />}</div><DownloadButtons d={down} /></div>}
          {g.opensIn && (down?.status === 'failed' || (down?.status === 'paused' && down.message)) && <p className="quiet-note"><button className="link" onClick={() => void api.openElsewhere(id).catch(fail)}>Open {g.opensIn}</button></p>}
          {!g.away && (g.starts?.length ?? 0) > 1 && <div className="game-starts"><span className="faint">Play starts</span><Select quiet label="What Play starts" value={g.start !== undefined && g.start >= 0 ? String(g.start) : undefined} placeholder="A program of your choice" options={g.starts!.map((x, i) => ({ value: String(i), label: x }))} onChange={(v) => void api.setStart(id, Number(v)).catch(fail)} /></div>}
          {g.shelf?.away && g.away && <p className="quiet-note">Its folder isn’t connected right now.</p>}
          <div className="actions">
            {g.away ? (g.needs ? <><p className="note">This game has to be installed with {g.needs}. Once it is, the launcher finds it and starts it.</p>{g.opensIn && <button className="secondary big" onClick={() => void api.openElsewhere(id).catch(fail)}>Open {g.opensIn}</button>}</> : !down && <button className="primary big" onClick={() => play(id)}><Icon name="download" />Download</button>)
              : g.needsExe ? <button className="primary big" onClick={() => setPickExe(true)}>Choose the program to start</button>
              : <button className="primary big" disabled={!!s.run || g.missing} onClick={() => play(id)}><Icon name="play" fill />{running ? 'Running' : 'Play'}</button>}
            <button className="secondary square big" aria-pressed={g.favorite} aria-label="Favorite" title="Favorite" onClick={() => update({ favorite: !g.favorite })}><Icon name="star" fill={g.favorite} /></button>
            {!g.away && <button className="secondary square big" aria-label="Open the game’s folder" title="Open the game’s folder" onClick={() => void api.openPath(g.installDir)}><Icon name="folder" /></button>}
            {g.away && g.source === 'mystore' && !down && <button className="ghost" onClick={() => void api.storeHere(id).catch(fail)}>It’s on this PC already</button>}
            {g.outdated && !down && <button className="secondary big" onClick={() => void api.refreshGame(id, 'update').catch(fail)}><Icon name="download" />Update</button>}
          </div>
        </div>
      </div>

      {s.mods.filter((m) => m.gameId === id).map((m) => <ModPanel key={m.id} m={m} />)}

      <Trophies id={id} />

      {(!g.away || !!saves?.length) && <div className="panel">
        <header className="panel-head"><div><h2>Saves</h2><p className={line.tone}>{line.text}{g.save.lastSavedAt && ['synced', 'local'].includes(g.save.state) && !g.save.message ? `. Last change ${ago(g.save.lastSavedAt)}` : ''}</p></div>
          {g.save.state === 'conflict' ? <button className="primary" onClick={() => chooseSave(id)}>Choose a save</button> : <button className="secondary" disabled={g.save.state === 'working' || running || !where.length || !!g.noSaves} onClick={() => void api.backup(id).catch(fail)}>Back up now</button>}
        </header>
        {!!g.save.blocks.length && <Blocks blocks={g.save.blocks} keep={s.settings.copies ? s.settings.keep : 1} />}
        {!!saves?.length && <SaveList saves={saves} onRestore={setRestore} disabled={running || g.save.state === 'working'} />}
        {g.sharedSave && <p className="quiet-note">{g.sharedSave} hold the saves of all its games. They are backed up together, and going back to an older save changes every game on them.</p>}
        {!saves?.length && <p className="quiet-note">{g.noSaves ?? (g.save.state === 'unknown-location' ? g.away ? 'Nobody has listed where this game keeps its saves yet.' : !s.settings.findSaves ? 'Nobody has listed where this game keeps its saves yet. Add the folder yourself below.' : g.saveLooked ? 'The launcher looked for its saves after you played, and isn’t sure yet. It looks again the next time, or you can add the folder yourself below.' : 'Nobody has listed where this game keeps its saves yet. The launcher looks for them after you play it.' : 'Your first save shows up here after you play, or when you press “Back up now”.')}</p>}
        {!cloud && !!saves?.length && <p className="quiet-note">These copies are only on this PC. <button className="link" onClick={() => go({ page: 'settings', section: 'cloud' })}>Choose a cloud</button></p>}
        <details className="where" open={g.save.state === 'unknown-location' || undefined}>
          <summary>Save locations</summary>
          {where.length ? <ul className="lines">{where.map((l) => <li key={l.path}><div><button className="link path" title="Open" onClick={() => void api.openPath(l.path)}>{l.path}</button><small className="faint">{l.files ? `${l.files} ${l.files === 1 ? 'file' : 'files'}, ${bytes(l.size)}` : l.path.startsWith('HKEY') ? 'Windows registry' : 'Empty'}{l.found ? '. Found after you played' : ''}</small></div>{l.custom && <button className="ghost" onClick={() => void api.removeSavePath(id, l.path).then(() => setPlaceRev((n) => n + 1), fail)}>Remove</button>}</li>)}</ul>
            : <p className="quiet-note">{s.saveData.ready ? 'No save files on this PC right now.' : s.saveData.message}</p>}
          <div className="actions"><button className="secondary" onClick={() => addPlace('folder')}>Add a folder</button><button className="secondary" onClick={() => addPlace('file')}>Add a file</button></div>
        </details>
        <Switch label="Back up after playing" on={g.saveAuto} onChange={(v) => update({ saveAuto: v })} />
        {cloud && <Switch label="Get newer saves before playing" on={g.savePull} help={g.steamCloud ? 'Steam Cloud already does this for this game, so it’s off unless you want it.' : undefined} onChange={(v) => update({ savePull: v })} />}
      </div>}

      {g.runner && <ProtonPanel id={id} />}

      <div className="panel">
        <h2>Options</h2>
        <NameField key={g.title} title={g.title} onSave={(customTitle) => update({ customTitle })} />
        {g.system && console && <div className="row"><div><b>Emulator</b><p className="help">For this game only.</p></div><PlayerSelect system={g.system} players={console.players} value={g.player} auto={auto ? `Same as the others: ${auto}` : undefined} onChange={(v) => void api.setPlayer(g.system!, v, id).catch(fail)} /></div>}
        {g.rom && <div className="row"><div><b>File</b><p className="help path">{g.rom}</p></div></div>}
        {(g.directExe || g.needsExe) && <div className="row"><div><b>Program</b><p className="help path">{g.directExe ?? 'Not chosen yet'}</p></div><button className="secondary" onClick={() => setPickExe(true)}>Change</button></div>}
        {(g.directExe || g.system) && <LaunchField value={g.launchOptions} onSave={(launchOptions) => update({ launchOptions })} linux={s.platform === 'linux'} key={g.launchOptions} />}
        {(g.directExe || g.system) && s.platform === 'linux' && <StartWith value={g.launchOptions} onSave={(launchOptions) => update({ launchOptions })} />}
        <div className="row"><div><b>Pictures</b><p className="help">From SteamGridDB, IGDB, Steam and others, or a file of your own.</p></div><div className="actions"><button className="secondary" onClick={() => setArt('cover')}>Cover</button><button className="secondary" onClick={() => setArt('hero')}>Background</button></div></div>
        {!g.trophies && !g.missing && <NoTrophies id={id} />}
        {g.own && <div className="row"><div><b>Game files</b><p className="help">Compares every file with the store’s, and gets what is damaged or missing.</p></div><button className="secondary" disabled={!!down || running} onClick={() => void api.refreshGame(id, 'repair').catch(fail)}>Check the files</button></div>}
        {g.uninstalls && <div className="row"><div><b>Uninstall</b><p className="help">Deletes the game from this PC. It stays in your account{g.source === 'steam' ? '. Steam has to close for a moment' : g.source === 'battlenet' ? '. Battle.net’s own window asks once more' : ''}.</p></div><button className="secondary" disabled={!!down || !!s.run} onClick={() => setUninstall(true)}>Uninstall</button></div>}
        {s.device.steam !== undefined && g.source !== 'steam' && !g.away && !g.missing && <div className="row"><div><b>Steam’s library</b><p className="help">{g.inSteam ? 'Steam has an entry for this game. It starts here, with its saves and hours.' : 'Adds this game to Steam, so it can be started in Gaming Mode. It still starts here, with its saves and hours.'}</p></div>{g.inSteam ? <span className="slot-now">Added</span> : <button className="secondary" onClick={() => void api.steamAdd(id).catch(fail)}>Add to Steam</button>}</div>}
        <Switch label="Hide from the library" on={g.hidden} onChange={(v) => update({ hidden: v })} />
        {(g.missing || ['folder', 'manual', 'emulator'].includes(g.source) || (g.away && (g.source === 'gamejolt' || g.source === 'itch'))) && <div className="row"><div><b>Remove from library</b><p className="help">{g.away ? `If it belongs to your account at ${fromName(g)}, it comes back.` : 'The game and its saves stay where they are.'}</p></div><button className="secondary" onClick={() => setRemove(true)}>Remove</button></div>}
      </div>

      {art && <Artwork g={g} kind={art} onClose={() => setArt(undefined)} />}
      {uninstall && <Uninstall g={g} onClose={() => setUninstall(false)} />}
      {pickExe && <PickExe id={id} onClose={() => setPickExe(false)} />}
      {remove && <Dialog title={`Remove ${g.title}?`} onClose={() => setRemove(false)} actions={<button className="primary" onClick={() => void api.removeGame(id).then(() => go({ page: 'library' }), fail)}>Remove from library</button>}><p>It disappears from Reborn Game Launcher only. Nothing is uninstalled, and saves stay on this PC and in the cloud.</p></Dialog>}
      {restore && <Dialog title="Go back to this save?" onClose={() => setRestore(undefined)} actions={<button className="primary" onClick={() => { const r = restore; setRestore(undefined); void api.restore(id, r.id).catch(fail).finally(() => setWentBack((n) => n + 1)) }}>Go back to this save</button>}>
        <p>{g.title} will continue from <b>{when(restore.savedAt)}</b>, saved on {restore.device}. Your current save is kept in the list first.{g.sharedSave ? ` This changes all games on ${g.sharedSave}.` : ''}</p>
      </Dialog>}
    </section>
  )
}

function Uninstall({ g, onClose }: { g: GameView; onClose(): void }) {
  const [error, setError] = useState<string>(), [busy, setBusy] = useState(false)
  const go = async () => { setBusy(true); try { await api.uninstall(g.id, !!error); onClose() } catch (e) { setError((e as Error).message); setBusy(false) } }
  return <Dialog title={`Uninstall ${g.title}?`} onClose={busy ? undefined : onClose} actions={<button className="primary" disabled={busy} onClick={() => void go()}>{busy ? 'Uninstalling…' : error ? 'Uninstall anyway' : 'Uninstall'}</button>}>
    <p>This deletes the folder <span className="path">{g.installDir}</span> from this PC. You can download the game again at any time.</p>
    {g.save.state === 'unknown-location' ? <p className="warn">The launcher doesn’t know where this game keeps its saves. If they are in that folder, they are deleted too.</p> : <p className="quiet-note">Its saves are backed up first.</p>}
    {error && <p className="bad">{error}</p>}
  </Dialog>
}

function SaveList({ saves, onRestore, disabled }: { saves: SnapshotView[]; onRestore(s: SnapshotView): void; disabled: boolean }) {
  const [all, setAll] = useState(false)
  const REASON: Partial<Record<SnapshotView['reason'], string>> = { 'before-restore': 'Kept before going back', kept: 'Chosen by you' }
  return <>
    <ul className="lines slots">{(all ? saves : saves.slice(0, 5)).map((v) => (
      <li key={v.id} className={v.current ? 'current' : ''}>
        <div><b>{when(v.savedAt)}</b><small className="faint">{v.thisDevice ? 'This PC' : v.device}, {bytes(v.size)}{v.diverged ? ', made while another PC was ahead' : REASON[v.reason] ? `, ${REASON[v.reason]!.toLowerCase()}` : ''}</small></div>
        <span className="faint">{v.cloud ? (v.local ? 'PC and cloud' : 'Cloud') : 'This PC'}</span>
        {v.current ? <span className="slot-now">In use</span> : <button className="ghost" disabled={disabled} onClick={() => onRestore(v)}>Go back</button>}
      </li>
    ))}</ul>
    {saves.length > 5 && !all && <button className="link" onClick={() => setAll(true)}>Show all {saves.length} saves</button>}
  </>
}

function NameField({ title, onSave }: { title: string; onSave(v: string): void }) {
  const [v, set] = useState(title)
  return <label className="field"><span>Name</span><input value={v} onChange={(e) => set(e.target.value)} onBlur={() => v.trim() && v !== title && onSave(v.trim())} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} /></label>
}

function LaunchField({ value, onSave, linux }: { value: string; onSave(v: string): void; linux: boolean }) {
  const [v, set] = useState(value)
  return <label className="field"><span>Launch options</span><input spellCheck={false} value={v} placeholder={linux ? 'gamemoderun %command% -windowed' : '-windowed'} onChange={(e) => set(e.target.value)} onBlur={() => v !== value && onSave(v)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
    <small className="faint">Written like in Steam. %command% stands for the game.</small></label>
}

/** Linux: helpers that run along with the game. They end up in the launch options, so both always say the same. */
function StartWith({ value, onSave }: { value: string; onSave(v: string): void }) {
  const t = useLoad(() => api.linuxTools(), [])
  if (!t?.tools.length) return null
  return <><h3>Start it with</h3>{t.tools.map((x) => <Switch key={x.id} label={x.name} help={x.about} on={hasTool(value, x.token)} onChange={(on) => onSave(withTool(value, x.token, on))} />)}</>
}

const TIERS: Record<string, string> = { platinum: 'Platinum', gold: 'Gold', silver: 'Silver', bronze: 'Bronze', borked: 'Doesn’t work', native: 'Runs on Linux itself', pending: 'Too few reports yet' }
/** Linux: what other players say about it with Proton. */
function ProtonDbLine({ id }: { id: string }) {
  const { fail } = useUi(), p = useLoad(() => api.protonDb(id), [id])
  if (!p) return null
  return <p className={`protondb ${p.tier}`}><button className="link" title="Open its page on ProtonDB" onClick={() => void api.openLink(`https://www.protondb.com/app/${p.app}`).catch(fail)}><i aria-hidden="true" />ProtonDB: {TIERS[p.tier]}</button><small className="faint">{p.now && TIERS[p.now] ? `Lately ${TIERS[p.now]}, ` : ''}{p.total.toLocaleString()} {p.total === 1 ? 'report' : 'reports'}</small></p>
}

/** Linux: which Proton runs the game, and what has to be installed along with it. */
function ProtonPanel({ id }: { id: string }) {
  const { s, fail } = useUi()
  const g = s.games.find((x) => x.id === id)!
  const name = useProtonName()
  const [rev, setRev] = useState(0)
  const parts = useLoad(() => (g.runner === 'proton' ? api.parts(id) : Promise.resolve([])), [id, rev, g.proton, s.settings.proton, s.run?.phase, s.proton?.builds.length])
  if (g.runner === 'steam') {
    const tools = s.proton!.builds.filter((b) => b.steamName)
    return <div className="panel"><h2>Proton</h2><p>Steam starts this game, so this changes the setting in Steam. Close Steam first.</p>
      <Select wide label="Proton version in Steam" value={g.steamTool ?? ''} options={[{ value: '', label: 'Let Steam decide' }, ...tools.map((b) => ({ value: b.steamName!, label: b.name })), ...(g.steamTool && !tools.some((b) => b.steamName === g.steamTool) ? [{ value: g.steamTool, label: g.steamTool }] : [])]} onChange={(v) => void api.setSteamTool(id, v).catch(fail)} /></div>
  }
  const on = parts?.filter((p) => p.on) ?? [], off = parts?.filter((p) => !p.on) ?? []
  const set = (part: string, v: boolean) => void api.setPart(id, part, v).then(() => setRev((n) => n + 1), fail)
  const line = (p: (typeof on)[number]) => <li key={p.id}><label><input type="checkbox" checked={p.on} onChange={(e) => set(p.id, e.target.checked)} /><span>{p.name}</span><small>{p.on ? (p.ready ? 'Installed' : 'Installs at the next start') : p.from === 'game' ? 'Comes with the game' : p.needed ? 'The game asks for it' : ''}</small></label></li>
  return (
    <div className="panel">
      <h2>Proton</h2>
      <p>The version of Proton that runs this Windows game.</p>
      <ProtonSelect allowDefault value={g.proton} onChange={(v) => void api.updateGame(id, { proton: v ?? '' }).catch(fail)} />
      {s.settings.umu && <Switch label="Start with umu" on={!g.noUmu} help="Turn it off if the game doesn’t start or misbehaves with umu’s fixes. Proton is started directly then." onChange={(v) => void api.updateGame(id, { noUmu: !v }).catch(fail)} />}
      <h3>Prerequisites</h3>
      <p className="help">The launcher looks into the game’s files for the runtimes it needs, and installs those that are missing. When you switch to another Proton version, it checks them again for {name(g.proton ?? s.settings.proton)} before the game starts.</p>
      {!!on.length && <ul className="checks compact">{on.map(line)}</ul>}
      {parts && !on.length && <p className="quiet-note">This game doesn’t ask for any.</p>}
      {!!off.length && <details><summary>Add a prerequisite</summary><ul className="checks compact">{off.map(line)}</ul></details>}
      {!!on.length && <button className="secondary" disabled={!!s.run} onClick={() => void api.installParts(id).then(() => setRev((n) => n + 1), fail)}>Install them again now</button>}
    </div>
  )
}
