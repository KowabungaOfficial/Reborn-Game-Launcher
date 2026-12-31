import { addEventListener, call, definePlugin, removeEventListener, toaster } from '@decky/api'
import { ButtonItem, DialogButton, Field, Focusable, Navigation, PanelSection, PanelSectionRow, ProgressBarWithInfo, QuickAccessTab, Router, staticClasses, TextField, ToggleField } from '@decky/ui'
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { LinkChat, LinkDo, LinkNote, LinkState } from '../../src/shared/link'
import { QUICK } from '../../src/shared/quick'
import own from '../package.json'

// ---------------------------------------------------------------- what the launcher said last

const now: { state?: LinkState | null; chat?: LinkChat; friend?: string; steam?: number } = {}
const watchers = new Set<() => void>()
const tell = () => watchers.forEach((f) => f())
function useNow() {
  const [, set] = useState(0)
  useEffect(() => { const f = () => set((n) => n + 1); watchers.add(f); return () => { watchers.delete(f) } }, [])
  return now
}
const show = (friend?: string) => { now.friend = friend; now.chat = undefined; tell() }
const act = <T,>(what: LinkDo, ...args: unknown[]) => call<[LinkDo, unknown[]], T>('act', what, args)
const say = (title: string, body: string) => toaster.toast({ title, body })
/** Python's errors start with their kind. */
const fail = (e: unknown) => say('Reborn Game Launcher', String((e as Error)?.message ?? e).replace(/^\w*Error: ?/, ''))

// ---------------------------------------------------------------- starting things through Steam

declare const SteamClient: { Apps: { RunGame(id: string, options: string, n: number, from: number): void; AddShortcut(name: string, exe: string, dir: string, options: string): Promise<number>; SetShortcutName(id: number, name: string): void; SetShortcutExe(id: number, exe: string): void; SetShortcutStartDir(id: number, dir: string): void; SetCustomArtworkForApp(id: number, data: string, kind: 'jpg' | 'png', what: number): Promise<unknown>; SetAppLaunchOptions(id: number, options: string): void; RegisterForAppDetails(id: number, f: (d?: { strLaunchOptions?: string }) => void): { unregister?(): void } } }

/** Steam's long number for an entry from elsewhere. */
const longId = (app: number) => String((BigInt(app >>> 0) << 32n) | 0x02000000n)
const start = (app: number) => { Navigation.CloseSideMenus(); SteamClient.Apps.RunGame(longId(app), '', -1, 100) }
/** The launcher runs already, maybe behind something else. */
function front(app?: number) {
  Navigation.CloseSideMenus()
  const there = app !== undefined && Router.RunningApps?.some((a) => a.appid >>> 0 === app >>> 0)
  if (!there) return
  try { Router.SetRunningApp(app!); Router.NavigateToRunningApp(true) } catch (e) { console.error('Reborn Game Launcher', e) }
}
/** In Gaming Mode everything has to be started by Steam, so the launcher needs an entry there. */
async function entry(s: LinkState): Promise<number> {
  const known = s.steam ?? now.steam
  if (known) return known
  const dir = s.exe.replace(/\/[^/]*$/, ''), app = await SteamClient.Apps.AddShortcut('Reborn Game Launcher', s.exe, dir, '')
  now.steam = app
  // Some versions of Steam only keep what is set afterwards.
  SteamClient.Apps.SetShortcutName(app, 'Reborn Game Launcher')
  SteamClient.Apps.SetShortcutExe(app, `"${s.exe}"`)
  SteamClient.Apps.SetShortcutStartDir(app, `"${dir}"`)
  for (const [name, what] of [['steam-cover.jpg', 0], ['steam-hero.jpg', 1]] as const) { const b = await call<[string], string | null>('art', name).catch(() => null); if (b) await SteamClient.Apps.SetCustomArtworkForApp(app, b, 'jpg', what).catch(() => {}) }
  return app
}
async function play(s: LinkState, g: LinkState['games'][number]) {
  if (s.running) { await act('play', g.id); return front(s.steam ?? now.steam) }
  if (g.steam) return start(g.steam)
  const app = await entry(s)
  await call('wish', g.id)
  start(app)
}
async function open(s: LinkState) { if (s.running) front(s.steam ?? now.steam); else start(await entry(s)) }

/** A mod needs other launch options. Steam says what they are now, the launcher what they should be, and what somebody wrote there stays. */
const tuning = new Set<number>()
async function tune(app: number) {
  if (tuning.has(app)) return
  tuning.add(app)
  try {
    const was = await new Promise<string | undefined>((ok) => {
      const end = (t?: string) => { clearTimeout(late); setTimeout(() => ear?.unregister?.(), 0); ok(t) }, late = setTimeout(end, 5000)
      const ear = SteamClient.Apps.RegisterForAppDetails(app, (d) => { if (d) end(d.strLaunchOptions ?? '') })
    })
    if (was === undefined) return
    const want = await act<string | null>('options', app, was)
    if (typeof want === 'string' && want !== was) SteamClient.Apps.SetAppLaunchOptions(app, want)
  } catch (e) { console.error('Reborn Game Launcher', e) } finally { tuning.delete(app) }
}

// ---------------------------------------------------------------- words

const hours = (m: number) => (m < 1 ? 'Not played yet' : m < 60 ? `${Math.round(m)} min` : `${m < 600 ? (m / 60).toFixed(1).replace(/\.0$/, '') : Math.round(m / 60).toLocaleString()} hours`)
const ago = (t: number) => { const m = Math.round((Date.now() - t) / 60_000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 36 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago` }
const speed = (b: number) => (b >= 1e6 ? `${(b / 1e6).toFixed(b < 1e7 ? 1 : 0)} MB/s` : `${Math.round(b / 1000)} KB/s`)
const line = (d: LinkState['downloads'][number]) => {
  const share = d.share === undefined ? '' : `${Math.floor(d.share * 100)}%`
  if (d.status === 'waiting') return 'Waiting for its turn'
  if (d.status === 'paused') return d.note ?? `Paused${share && ` at ${share}`}`
  if (d.status === 'failed') return d.note ?? 'It didn’t work'
  if (d.status === 'done') return 'Ready to play'
  return [d.note ?? '', share, d.speed ? speed(d.speed) : '', d.left ? `${d.left < 90 ? `${Math.round(d.left)} s` : d.left < 5400 ? `${Math.round(d.left / 60)} min` : `${Math.round(d.left / 3600)} h`} left` : ''].filter(Boolean).join(', ') || 'Downloading'
}

// ---------------------------------------------------------------- the side menu

const soft: CSSProperties = { opacity: 0.7, fontSize: 12, lineHeight: '16px' }, cut: CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
const Text = ({ children }: { children: ReactNode }) => <PanelSectionRow><div style={{ padding: '4px 0', fontSize: 13, lineHeight: '18px' }}>{children}</div></PanelSectionRow>
function Button({ children, note, onClick, disabled }: { children: ReactNode; note?: string; onClick(): unknown; disabled?: boolean }) {
  const [busy, set] = useState(false)
  const go = () => { set(true); void Promise.resolve().then(onClick).catch(fail).finally(() => set(false)) }
  return <PanelSectionRow><ButtonItem layout="below" bottomSeparator="none" description={note} disabled={disabled || busy} onClick={go}>{children}</ButtonItem></PanelSectionRow>
}

const covers = new Map<string, string>()
function Cover({ name }: { name?: string }) {
  const [src, set] = useState(name && covers.get(name))
  useEffect(() => { if (name && !covers.has(name)) void call<[string], string | null>('art', name).then((b) => { if (b) { covers.set(name, `data:image/jpeg;base64,${b}`); set(covers.get(name)) } }, () => {}); else set(name && covers.get(name)) }, [name])
  return <div style={{ width: 34, height: 51, flex: 'none', borderRadius: 4, background: src ? `center / cover url("${src}")` : 'rgba(143, 210, 255, .14)' }} />
}
/** One line that can be pressed: a picture, a name and what is behind it. */
function Row({ left, title, text, end, onClick, disabled }: { left?: ReactNode; title: string; text?: string; end?: string; onClick(): unknown; disabled?: boolean }) {
  return <PanelSectionRow><DialogButton disabled={disabled} onClick={() => void Promise.resolve().then(onClick).catch(fail)} style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', minWidth: 0, height: 'auto', padding: '6px 10px 6px 6px', margin: '3px 0', textAlign: 'left' }}>
    {left}<div style={{ flex: 1, minWidth: 0 }}><div style={{ ...cut, fontSize: 14, lineHeight: '20px' }}>{title}</div>{text && <div style={{ ...soft, ...cut }}>{text}</div>}</div>{end && <div style={{ fontSize: 12, fontWeight: 600 }}>{end}</div>}
  </DialogButton></PanelSectionRow>
}

function Downloads({ s }: { s: LinkState }) {
  if (!s.downloads.length) return null
  return <PanelSection title="Downloads">{s.downloads.slice(0, 4).map((d) => <div key={d.id}>
    <PanelSectionRow><ProgressBarWithInfo label={d.title} sOperationText={line(d)} nProgress={(d.share ?? (d.status === 'done' ? 1 : 0)) * 100} indeterminate={d.status === 'running' && d.share === undefined} bottomSeparator="none" /></PanelSectionRow>
    {d.status !== 'done' && <Button onClick={() => act('download', d.id, ['paused', 'failed'].includes(d.status) ? 'resume' : 'pause')}>{d.status === 'paused' ? 'Go on' : d.status === 'failed' ? 'Try again' : 'Pause'}</Button>}
  </div>)}</PanelSection>
}

function Saves({ s }: { s: LinkState }) {
  const [busy, set] = useState(false), c = s.cloud
  const text = c.status === 'off' ? 'No cloud yet. Pick one in the launcher’s settings.' : c.status === 'error' ? c.note ?? `${c.name} can’t be reached.` : c.status === 'connecting' ? `Connecting to ${c.name ?? 'your cloud'}…` : `Backed up to ${c.name ?? 'your cloud'}${c.last ? `, ${ago(c.last)}` : ''}.`
  return <PanelSection title="Saves"><Text>{text}</Text>
    {s.asks.map((a) => <Row key={a.id} title={a.title} text="Two different saves" end="Choose" disabled={!s.running} onClick={async () => { await act('open', 'game', a.id); front(s.steam ?? now.steam) }} />)}
    {s.running && <Button disabled={busy} onClick={async () => { set(true); try { await act('backup'); say('Saves', 'Everything is backed up.') } finally { set(false) } }}>{busy ? 'Backing up…' : 'Back up all saves now'}</Button>}
  </PanelSection>
}

function People({ s }: { s: LinkState }) {
  const [on, setOn] = useState(true), [all, setAll] = useState(false)
  useEffect(() => { void call<[], boolean>('notes').then(setOn, () => {}) }, [])
  const list = s.friends.filter((f) => f.chat || f.playing), shown = all ? list : list.slice(0, 5)
  return <PanelSection title="Friends">
    {s.invites.map((i) => <div key={i.id}><Text><b>{i.name}</b> invites you to {i.title}</Text>
      <PanelSectionRow><Focusable style={{ display: 'flex', gap: 8 }} flow-children="horizontal"><DialogButton style={{ minWidth: 0 }} onClick={() => void act('invite', i.id, true).then(() => front(s.steam ?? now.steam), fail)}>Join</DialogButton><DialogButton style={{ minWidth: 0 }} onClick={() => void act('invite', i.id, false).catch(fail)}>Not now</DialogButton></Focusable></PanelSectionRow></div>)}
    {!s.running ? <Text>Open the launcher to see who is online.</Text> : !list.length ? <Text>Nobody is online.</Text> : shown.map((f) => <Row key={f.id} title={f.name} text={f.unread && f.last ? f.last : f.line || f.last} end={f.unread ? String(f.unread) : undefined} disabled={!f.chat} onClick={() => show(f.id)} />)}
    {s.running && list.length > 5 && !all && <Button onClick={() => setAll(true)}>Show all {list.length}</Button>}
    <PanelSectionRow><ToggleField label="Show messages over games" checked={on} bottomSeparator="none" onChange={(v) => { setOn(v); void call('notes', v).catch(fail) }} /></PanelSectionRow>
  </PanelSection>
}

function Chat({ id, s }: { id: string; s: LinkState }) {
  const { chat } = useNow(), f = s.friends.find((x) => x.id === id), [text, setText] = useState(''), end = useRef<HTMLDivElement>(null)
  useEffect(() => { void act<LinkChat>('chat', id).then((c) => { now.chat = c; tell() }, fail) }, [id])
  const c = chat?.id === id ? chat : undefined, list = c?.messages.slice(-12) ?? []
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); if (list.length && !list.at(-1)!.mine) void act('chat', id).catch(() => {}) }, [list.at(-1)?.id])
  const send = async (t: string) => { if (!t.trim()) return; setText(''); now.chat = await act<LinkChat>('say', id, t.trim()); tell() }
  return <PanelSection title={c?.name ?? f?.name ?? 'Chat'}>
    <Button onClick={() => show()}>Back</Button>
    {f?.line && <Text>{f.line}</Text>}
    <PanelSectionRow><div style={{ display: 'grid', gap: 6, padding: '6px 0' }}>
      {!list.length && <div style={soft}>{!c || c.loading ? 'Loading…' : c.error ?? 'No messages yet.'}</div>}
      {list.map((m) => <div key={m.id} style={{ justifySelf: m.mine ? 'end' : 'start', maxWidth: '88%', padding: '6px 10px', borderRadius: 12, fontSize: 13, lineHeight: '18px', overflowWrap: 'anywhere', background: m.mine ? s.color?.[0] ?? '#8fd2ff' : `${s.color?.[0] ?? '#8fd2ff'}29`, color: m.mine ? s.color?.[1] ?? '#03182a' : undefined, opacity: m.state === 'sending' ? 0.6 : 1 }}>{m.invite ? (m.mine ? `You invited them to ${m.invite}` : `Invites you to ${m.invite}`) : m.text}{m.state === 'failed' && <div style={{ fontSize: 11 }}>Not sent</div>}</div>)}
      <div ref={end} />
    </div></PanelSectionRow>
    <PanelSectionRow><TextField label="Message" value={text} onChange={(e) => setText(e.target.value.slice(0, c?.limit ?? 500))} onKeyDown={(e) => { if (e.key === 'Enter') void send(text).catch(fail) }} /></PanelSectionRow>
    <Button disabled={!text.trim()} onClick={() => send(text)}>Send</Button>
    <PanelSectionRow><Focusable style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }} flow-children="grid">{QUICK.map((q) => <DialogButton key={q} style={{ minWidth: 0, padding: '8px 6px', fontSize: 12 }} onClick={() => void send(q).catch(fail)}>{q}</DialogButton>)}</Focusable></PanelSectionRow>
  </PanelSection>
}

/** The launcher brings a newer plugin with it. Decky asks before it installs anything. */
function Update({ s }: { s: LinkState }) {
  const p = s.plugin, backend = (window as { DeckyBackend?: { call(route: string, ...args: unknown[]): Promise<unknown> } }).DeckyBackend
  if (!p?.version || !p.sha256 || p.version === own.version || !backend) return null
  return <PanelSection><Button note={`${own.version} --> ${p.version}`} onClick={() => backend.call('utilities/install_plugin', `file://${p.file}`, 'Reborn Game Launcher', p.version, p.sha256, 2)}>Update this plugin</Button></PanelSection>
}

function Content() {
  const { state: s, friend } = useNow()
  useEffect(() => { void call<[], LinkState | null>('state').then((x) => { now.state = x; tell() }, () => { now.state ??= null; tell() }) }, [])
  if (s === undefined) return <PanelSection spinner title="Reborn Game Launcher" />
  if (!s) return <PanelSection><Text>Open Reborn Game Launcher once, then your games show up here. On a Steam Deck, do that in Desktop Mode if it isn’t in your Steam library yet.</Text></PanelSection>
  if (friend && s.running) return <Chat id={friend} s={s} />
  return <>
    <PanelSection>
      {s.now && <Field label={s.now.title} description={s.now.phase === 'running' ? `Playing, started ${ago(s.now.since)}` : s.now.phase === 'saving' ? 'Saving your progress…' : `${s.now.note ?? 'Starting'}…`} bottomSeparator="none" focusable={false} />}
      <Button onClick={() => open(s)}>{s.running ? 'Go to the launcher' : 'Open the launcher'}</Button>
    </PanelSection>
    <Update s={s} />
    <PanelSection title="Played last">
      {s.games.length ? s.games.slice(0, 5).map((g) => <Row key={g.id} left={<Cover name={g.art} />} title={g.title} text={g.minutes < 1 && g.last ? `Played ${ago(g.last)}` : `${hours(g.minutes)}${g.last ? `, ${ago(g.last)}` : ''}`} end={s.now?.id === g.id ? 'Running' : 'Play'} disabled={!!s.now} onClick={() => play(s, g)} />) : <Text>Games that you play show up here.</Text>}
    </PanelSection>
    <Downloads s={s} />
    <Saves s={s} />
    <People s={s} />
  </>
}

const Cup = () => <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 4.5h8v5.2a4 4 0 0 1-8 0V4.5ZM8 6H4.800v1.200A3.300 3.300 0 0 0 8.200 10.500M16 6h3.200v1.200a3.300 3.300 0 0 1-3.400 3.300M12 13.700v3.300M8.500 19.500h7M9.800 19.500c0-1.600.8-2.500 2.200-2.500s2.200.9 2.200 2.500" /></svg>
const Sign = () => <svg viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="2.4" opacity=".55" /><rect x="13" y="3" width="8" height="8" rx="2.4" /><rect x="3" y="13" width="8" height="8" rx="2.4" opacity=".55" /><rect x="13" y="13" width="8" height="8" rx="2.4" opacity=".55" /></svg>

export default definePlugin(() => {
  const state = addEventListener<[LinkState]>('state', (s) => { now.state = s; if (!s.running) now.friend = undefined; tell(); if (s.running) for (const a of s.options ?? []) void tune(a) })
  const chat = addEventListener<[LinkChat]>('chat', (c) => { if (c.id === now.friend) { now.chat = c; tell() } })
  const note = addEventListener<[LinkNote]>('note', (n) => {
    // Whoever reads this conversation right now sees it there.
    if (n.friend && n.friend === now.friend) return
    const medal = n.kind === 'medal'
    toaster.toast({ title: medal ? 'Achievement unlocked' : n.title, body: medal ? n.title : n.text, icon: medal ? <Cup /> : <Sign />, duration: n.friend ? 7000 : 5000, playSound: medal || undefined, onClick: () => { if (n.friend) show(n.friend); Navigation.OpenQuickAccessMenu(QuickAccessTab.Decky) } })
  })
  return {
    name: 'Reborn Game Launcher',
    titleView: <div className={staticClasses.Title}>Reborn Game Launcher</div>,
    content: <Content />,
    icon: <Sign />,
    onDismount() { removeEventListener('state', state); removeEventListener('chat', chat); removeEventListener('note', note) },
  }
})
