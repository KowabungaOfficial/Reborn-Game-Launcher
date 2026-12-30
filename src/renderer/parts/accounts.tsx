import { useState } from 'react'
import type { AccountId, AccountView } from '../../shared/types'
import { api, useUi } from '../lib'
import { Avatar } from './people'
import { Dialog, Select, Switch } from './bits'

const ABOUT: Record<AccountId, string> = {
  steam: 'All your games, hours, achievements and friends. Steam itself downloads in the background.',
  epic: 'All your games, hours, achievements and friends. Downloads work without the Epic app.',
  gog: 'All your games, hours, achievements and friends. Downloads work without GOG Galaxy.',
  ea: 'Your games, hours, achievements and friends. The EA app only has to start them.',
  ubisoft: 'Your games, achievements and friends. Ubisoft Connect only has to start them.',
  battlenet: 'Your games, downloaded by Battle.net’s own service. Blizzard shows friends only in its own app.',
  xbox: 'PC games you played, hours, achievements and friends.',
  amazon: 'All your games, downloaded without the Amazon app. Amazon has no achievements or friends.',
  zoom: 'All your games, downloaded and set up without a store app. It has no achievements or friends.',
  gamejolt: 'Games you follow or own there, your trophies and friends. Free games also work without signing in.',
  itch: 'Your games, downloaded and updated without the itch app. It has no achievements or friends.',
  rockstar: 'Your games. The Rockstar Games Launcher on this PC downloads and starts them; the launcher gets it for you.',
  riot: 'League of Legends, VALORANT and the others. They are free, and the Riot Client downloads and starts them.',
  retro: 'Achievements for your emulator games, and the people you follow there.',
}
const stateLine = (a: AccountView) => (a.status === 'working' ? (a.user ? 'Getting your games…' : a.how === 'app' ? 'Getting ready…' : 'Waiting for you to sign in…') : a.message ? a.message : [a.user, a.games !== undefined ? `${a.games.toLocaleString()} ${a.games === 1 ? 'game' : 'games'}` : ''].filter(Boolean).join(', '))

/** Every service with an account, on its own line. */
export function Accounts({ short }: { short?: boolean }) {
  const { s, fail } = useUi()
  const [out, setOut] = useState<AccountView>()
  const [retro, setRetro] = useState(false), [itch, setItch] = useState(false)
  const signIn = (a: AccountView) => (a.id === 'retro' ? setRetro(true) : a.id === 'itch' ? setItch(true) : void api.signIn(a.id).catch(fail))
  return <>
    <ul className="lines account-lines">{s.accounts.map((a) => (
      <li key={a.id}>
        {a.user ? <Avatar name={a.user} src={a.avatar} state={a.status === 'over' ? 'offline' : 'online'} /> : <span className="avatar blank" aria-hidden="true"><i>{a.name[0]}</i></span>}
        <div><b>{a.name}</b><small className={a.status === 'over' || (a.message && a.status === 'on') ? 'warn' : 'faint'}>{a.status === 'off' ? ABOUT[a.id] : stateLine(a)}</small></div>
        {a.status === 'off' || a.status === 'over' ? <button className={short ? 'primary' : 'secondary'} onClick={() => signIn(a)}>{a.status === 'over' ? 'Sign in again' : a.how === 'key' ? 'Connect' : a.how === 'app' ? 'Add' : 'Sign in'}</button>
          : !short && <button className="ghost" disabled={a.status === 'working'} onClick={() => setOut(a)}>{a.how === 'key' ? 'Disconnect' : a.how === 'app' ? 'Take off' : 'Sign out'}</button>}
      </li>
    ))}</ul>
    {retro && <RetroForm onClose={() => setRetro(false)} />}
    {itch && <ItchForm onClose={() => setItch(false)} />}
    {out && <Dialog title={out.how === 'key' ? `Disconnect ${out.name}?` : out.how === 'app' ? `Take ${out.name} off the list?` : `Sign out of ${out.name}?`} onClose={() => setOut(undefined)} actions={<button className="primary" onClick={() => { const a = out; setOut(undefined); void api.signOut(a.id).catch(fail) }}>{out.how === 'key' ? 'Disconnect' : out.how === 'app' ? 'Take off' : 'Sign out'}</button>}>
      <p>{out.id === 'retro' ? 'Achievements of your emulator games disappear from the launcher. Your account there stays as it is.' : `Games from ${out.name} that aren’t installed disappear from your library. What is installed stays, and so do your hours.`}</p>
    </Dialog>}
  </>
}

/** itch.io hands a key to other programs, which the person makes on its page. */
export function ItchForm({ onClose }: { onClose(): void }) {
  const [key, setKey] = useState(''), [error, setError] = useState<string>(), [busy, setBusy] = useState(false)
  const go = async (own?: string) => { setBusy(true); setError(undefined); try { await api.signIn('itch', own ? { user: '', key: own } : undefined); if ((await api.state()).accounts.some((a) => a.id === 'itch' && a.user)) return onClose() } catch (e) { setError((e as Error).message) } setBusy(false) }
  return <Dialog title="Connect itch.io" onClose={onClose} actions={<button className="primary" autoFocus data-first="" disabled={busy} onClick={() => void go(key.trim() || undefined)}>{busy ? 'Waiting…' : key.trim() ? 'Connect' : 'Open itch.io'}</button>}>
    <p>itch.io opens in a small window. Sign in there, then press <b>Generate new API key</b>. The launcher takes the key from the page and closes the window.</p>
    <details className="where"><summary>I have a key already</summary><label className="field"><span>API key</span><input type="password" spellCheck={false} autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && key.trim()) void go(key.trim()) }} /></label></details>
    {error && <p className="bad">{error}</p>}
  </Dialog>
}

function RetroForm({ onClose }: { onClose(): void }) {
  const [user, setUser] = useState(''), [key, setKey] = useState(''), [error, setError] = useState<string>(), [busy, setBusy] = useState(false)
  const go = async () => { setBusy(true); setError(undefined); try { await api.signIn('retro', { user, key }); onClose() } catch (e) { setError((e as Error).message); setBusy(false) } }
  return <Dialog title="Connect RetroAchievements" onClose={onClose} actions={<button className="primary" disabled={busy || !user.trim() || !key.trim()} onClick={() => void go()}>{busy ? 'Connecting…' : 'Connect'}</button>}>
    <p>The launcher reads your achievements with a key from your account. It doesn’t need your password.</p>
    <label className="field"><span>User name</span><input autoFocus data-first="" spellCheck={false} autoComplete="off" value={user} onChange={(e) => setUser(e.target.value)} /></label>
    <label className="field"><span>Web API key</span><input type="password" spellCheck={false} autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && user.trim() && key.trim()) void go() }} /><small className="faint">You find it on <button className="link" onClick={() => void api.openLink('https://retroachievements.org/settings')}>your settings page</button>, under “Authentication”.</small></label>
    <p className="quiet-note">To unlock achievements while you play, sign in to RetroAchievements inside your emulator too. RetroArch, Dolphin, PCSX2, DuckStation and PPSSPP can do that.</p>
    {error && <p className="bad">{error}</p>}
  </Dialog>
}

export function AccountSettings() {
  const { s, fail } = useUi()
  const named = s.accounts.filter((a) => a.user && a.how !== 'app'), st = s.settings, rock = s.accounts.find((a) => a.id === 'rockstar')
  return <>
    <p className="help">You sign in on each store’s own page. The launcher never sees your password, and what the store hands over is kept encrypted on this PC.</p>
    <Accounts />
    {named.length > 1 && <div className="row"><div><b>Name and picture</b><p className="help">What the launcher shows for you.</p></div><Select label="Name and picture" value={s.me.from} options={named.map((a) => ({ value: a.id, label: a.user!, note: a.name }))} onChange={(v) => void api.setSettings({ profileFrom: v as AccountId }).catch(fail)} /></div>}
    {named.length > 0 && <Switch label="Messages and invites" on={st.chat} help="Chat with friends from Steam, Epic, GOG, Xbox, Game Jolt and Riot in one place, and invite them to games. Riot also needs its own switch below." onChange={(v) => void api.setSettings({ chat: v }).catch(fail)} />}
    {named.some((a) => a.id === 'gog' || a.id === 'epic') && <Switch label="Show friends what I play" on={st.sharePlaying} help="Your friends on GOG and Epic Games see the game you play here. Steam shows its own games by itself." onChange={(v) => void api.setSettings({ sharePlaying: v }).catch(fail)} />}
    {named.some((a) => a.id === 'xbox') && <Switch label="Show everything in PC Game Pass" on={st.gamePass} help="Xbox only tells which games you played. This adds all games that a PC Game Pass has in it right now, ready to download." onChange={(v) => void api.setSettings({ gamePass: v }).catch(fail)} />}
    {rock && rock.status !== 'off' && <div className="row"><div><b>Rockstar’s friends and achievements</b><p className="help">{rock.web ? `Signed in on Rockstar’s site as ${rock.web}.` : 'They come from Rockstar’s site, which wants a sign-in of its own.'}</p></div>
      <button className="secondary" onClick={() => void api.rockstarSite(!rock.web).catch(fail)}>{rock.web ? 'Sign out there' : 'Sign in there'}</button></div>}
    {s.accounts.some((a) => a.id === 'riot' && a.status !== 'off') && <Switch label="Friends and League challenges from the Riot Client" on={st.riotLocal} help="The launcher reads them from the Riot Client on this PC while that is open. Riot hasn’t approved this launcher, so it only happens when you want it." onChange={(v) => void api.setSettings({ riotLocal: v }).catch(fail)} />}
    {s.games.some((g) => g.source === 'battlenet' && /^battlenet:wow(@|$)/.test(g.id)) && <Wow />}
    {!!named.length && <div className="actions"><button className="secondary" disabled={s.accounts.some((a) => a.status === 'working')} onClick={() => void api.refreshAccounts().catch(fail)}>Look again now</button></div>}
  </>
}

/** World of Warcraft's achievements belong to a character, and Blizzard's site shows them to everybody who knows its name. */
function Wow() {
  const { s, fail } = useUi(), w = s.settings.wow
  const [open, setOpen] = useState(false), [region, setRegion] = useState(w?.region ?? 'us'), [realm, setRealm] = useState(w?.realm ?? ''), [name, setName] = useState(w?.name ?? '')
  const save = () => { void api.setSettings({ wow: { region, realm: realm.trim(), name: name.trim() } }).catch(fail); setOpen(false) }
  return <div className="row"><div><b>World of Warcraft character</b><p className="help">{w ? `Shows the achievements of ${w.name} on ${w.realm}.` : 'Choose whose achievements the game’s page shows.'}</p></div>
    <button className="secondary" onClick={() => setOpen(true)}>{w ? 'Change' : 'Choose'}</button>
    {open && <Dialog title="World of Warcraft character" onClose={() => setOpen(false)} actions={<button className="primary" disabled={!realm.trim() || !name.trim()} onClick={save}>Save</button>}>
      <div className="field"><span>Region</span><Select wide label="Region" value={region} options={[{ value: 'us', label: 'Americas and Oceania' }, { value: 'eu', label: 'Europe' }, { value: 'kr', label: 'Korea' }, { value: 'tw', label: 'Taiwan' }]} onChange={setRegion} /></div>
      <label className="field"><span>Realm</span><input autoFocus data-first="" spellCheck={false} placeholder="Area 52" value={realm} onChange={(e) => setRealm(e.target.value)} /></label>
      <label className="field"><span>Name</span><input spellCheck={false} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && realm.trim() && name.trim()) save() }} /></label>
    </Dialog>}
  </div>
}
