import { useState } from 'react'
import type { AccountId, AccountView } from '../../shared/types'
import { api, useUi } from '../lib'
import { Avatar } from './people'
import { Dialog, Select, Switch } from './bits'

const ABOUT: Record<AccountId, string> = {
  steam: 'All your games, hours, achievements and friends. Steam itself downloads in the background.',
  epic: 'All your games, hours, achievements and friends. Downloads work without the Epic app.',
  gog: 'All your games, hours, achievements and friends. Downloads work without GOG Galaxy.',
  ea: 'Your games, hours and achievements. The EA app only has to start them.',
  ubisoft: 'Your games. Ubisoft Connect only has to start them.',
  battlenet: 'Your games, downloaded by Battle.net’s own service.',
  xbox: 'PC games you played, hours, achievements and friends.',
  amazon: 'All your games, downloaded without the Amazon app. Amazon has no achievements or friends.',
  retro: 'Achievements for your emulator games, and the people you follow there.',
}
const stateLine = (a: AccountView) => (a.status === 'working' ? (a.user ? 'Getting your games…' : 'Waiting for you to sign in…') : a.message ? a.message : [a.user, a.games !== undefined ? `${a.games.toLocaleString()} ${a.games === 1 ? 'game' : 'games'}` : ''].filter(Boolean).join(', '))

/** Every service with an account, on its own line. */
export function Accounts({ short }: { short?: boolean }) {
  const { s, fail } = useUi()
  const [out, setOut] = useState<AccountView>()
  const [retro, setRetro] = useState(false)
  const signIn = (a: AccountView) => (a.id === 'retro' ? setRetro(true) : void api.signIn(a.id).catch(fail))
  return <>
    <ul className="lines account-lines">{s.accounts.map((a) => (
      <li key={a.id}>
        {a.user ? <Avatar name={a.user} src={a.avatar} state={a.status === 'over' ? 'offline' : 'online'} /> : <span className="avatar blank" aria-hidden="true"><i>{a.name[0]}</i></span>}
        <div><b>{a.name}</b><small className={a.status === 'over' || (a.message && a.status === 'on') ? 'warn' : 'faint'}>{a.status === 'off' ? ABOUT[a.id] : stateLine(a)}</small></div>
        {a.status === 'off' || a.status === 'over' ? <button className={short ? 'primary' : 'secondary'} onClick={() => signIn(a)}>{a.status === 'over' ? 'Sign in again' : a.id === 'retro' ? 'Connect' : 'Sign in'}</button>
          : !short && <button className="ghost" disabled={a.status === 'working'} onClick={() => setOut(a)}>{a.id === 'retro' ? 'Disconnect' : 'Sign out'}</button>}
      </li>
    ))}</ul>
    {retro && <RetroForm onClose={() => setRetro(false)} />}
    {out && <Dialog title={out.id === 'retro' ? 'Disconnect RetroAchievements?' : `Sign out of ${out.name}?`} onClose={() => setOut(undefined)} actions={<button className="primary" onClick={() => { const a = out; setOut(undefined); void api.signOut(a.id).catch(fail) }}>{out.id === 'retro' ? 'Disconnect' : 'Sign out'}</button>}>
      <p>{out.id === 'retro' ? 'Achievements of your emulator games disappear from the launcher. Your account there stays as it is.' : `Games from ${out.name} that aren’t installed disappear from your library. What is installed stays, and so do your hours.`}</p>
    </Dialog>}
  </>
}

function RetroForm({ onClose }: { onClose(): void }) {
  const [user, setUser] = useState(''), [key, setKey] = useState(''), [error, setError] = useState<string>(), [busy, setBusy] = useState(false)
  const go = async () => { setBusy(true); setError(undefined); try { await api.signIn('retro', { user, key }); onClose() } catch (e) { setError((e as Error).message); setBusy(false) } }
  return <Dialog title="Connect RetroAchievements" onClose={onClose} actions={<button className="primary" disabled={busy || !user.trim() || !key.trim()} onClick={() => void go()}>{busy ? 'Connecting…' : 'Connect'}</button>}>
    <p>The launcher reads your achievements with a key from your account. It doesn’t need your password.</p>
    <label className="field"><span>User name</span><input autoFocus spellCheck={false} autoComplete="off" value={user} onChange={(e) => setUser(e.target.value)} /></label>
    <label className="field"><span>Web API key</span><input type="password" spellCheck={false} autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && user.trim() && key.trim()) void go() }} /><small className="faint">You find it on <button className="link" onClick={() => void api.openLink('https://retroachievements.org/settings')}>your settings page</button>, under “Authentication”.</small></label>
    <p className="quiet-note">To unlock achievements while you play, sign in to RetroAchievements inside your emulator too. RetroArch, Dolphin, PCSX2, DuckStation and PPSSPP can do that.</p>
    {error && <p className="bad">{error}</p>}
  </Dialog>
}

export function AccountSettings() {
  const { s, fail } = useUi()
  const named = s.accounts.filter((a) => a.user), st = s.settings
  return <>
    <p className="help">You sign in on each store’s own page. The launcher never sees your password, and what the store hands over is kept encrypted on this PC.</p>
    <Accounts />
    {named.length > 1 && <div className="row"><div><b>Name and picture</b><p className="help">What the launcher shows for you.</p></div><Select label="Name and picture" value={s.me.from} options={named.map((a) => ({ value: a.id, label: a.user!, note: a.name }))} onChange={(v) => void api.setSettings({ profileFrom: v as AccountId }).catch(fail)} /></div>}
    {named.some((a) => a.id === 'gog' || a.id === 'epic') && <Switch label="Show friends what I play" on={st.sharePlaying} help="Your friends on GOG and Epic Games see the game you play here. Steam shows its own games by itself." onChange={(v) => void api.setSettings({ sharePlaying: v }).catch(fail)} />}
    {named.some((a) => a.id === 'xbox') && <Switch label="Show everything in PC Game Pass" on={st.gamePass} help="Xbox only tells which games you played. This adds all games that a PC Game Pass has in it right now, ready to download." onChange={(v) => void api.setSettings({ gamePass: v }).catch(fail)} />}
    {!!named.length && <div className="actions"><button className="secondary" disabled={s.accounts.some((a) => a.status === 'working')} onClick={() => void api.refreshAccounts().catch(fail)}>Look again now</button></div>}
  </>
}
