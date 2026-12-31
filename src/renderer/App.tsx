import { padMoved, pickPad, setFront, setPads, setRules, setSwitching, typeInto, useGamepad, watchInput, type Press } from './gamepad'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { setColors } from './colors'
import type { AppState, ConflictInfo, Toast } from '../shared/types'
import { ago, api, bytes, OVER, UiContext, useBrowse, useUi, when, type Route, type Ui } from './lib'
import { Bar } from './parts/bar'
import { Dialog } from './parts/bits'
import { bend } from './lens'
import { AddOne, FolderScan, PickExe } from './parts/adding'
import { NeedEmulator, RomImport } from './parts/emulators'
import { Installs } from './parts/Installs'
import { ModOffer, NewsDialog, UpdateDialog } from './parts/offers'
import { Library } from './views/Library'
import { GamePage } from './views/Game'
import { Saves } from './views/Saves'
import { SettingsPage } from './views/Settings'
import { Setup } from './views/Setup'
import { Profile } from './views/Profile'
import { Achievements } from './views/Achievements'
import { Shops } from './views/Shops'
import { InstallDialog, NeedHelper } from './parts/downloads'
import { Big } from './views/Big'
import { Over } from './views/Over'
import { watchPads } from './pads'
import { Chat } from './views/Chat'
import { InviteCard } from './parts/chat'
import { ProfileDialog } from './parts/people'
import { PadKeys, StageFrame } from './parts/keys'
import { Chooser } from './parts/chooser'
import { WindowHints, windowPress } from './parts/hints'

/** Where each one rises, its size, how long it takes, and how far it is at the start. They keep to the edges, where nothing lies in front. */
const BUBBLES = [[-.4, 58, 52, 8], [1.6, 22, 38, 30], [97.2, 74, 60, 21], [95.4, 26, 41, 5], [48, 34, 47, 40], [99, 40, 55, 47], [20, 20, 36, 14]] as const

export function App() {
  const [s, setS] = useState<AppState>()
  const [route, setRoute] = useState<Route>({ page: 'library' })
  const [query, setQuery] = useState('')
  const [toasts, setToasts] = useState<Toast[]>([])
  const [conflict, setConflict] = useState<{ info: ConflictInfo; playing: boolean }>()
  const [adding, setAdding] = useState<{ what: 'folder' | 'one' | 'installers' | 'emulator'; dir?: string }>()
  const [exeFor, setExeFor] = useState<string>()
  const [helperFor, setHelperFor] = useState<{ id: string; name: string }>()
  const [emuFor, setEmuFor] = useState<{ id: string; system: string; names: string[] }>()
  const [getting, setGetting] = useState<string>()
  const [heard, setHeard] = useState<string>()
  const [naming, setNaming] = useState(false)
  const search = useRef<HTMLInputElement>(null)
  const reach = useRef<(id: string) => void>(() => {}), start = useRef<(id: string) => void>(() => {}), where = useRef<(r: Route) => void>(() => {})
  const scroller = useRef<HTMLElement>(null)
  const browse = useBrowse(s, query)

  const toast = useCallback((t: Toast) => {
    setToasts((x) => [...x.filter((y) => y.text !== t.text), t].slice(-4))
    setTimeout(() => setToasts((x) => x.filter((y) => y !== t)), t.kind === 'bad' ? 9000 : 5000)
  }, [])
  const fail = useCallback((e: unknown) => toast({ id: Math.random(), kind: 'bad', text: e instanceof Error ? e.message : String(e) }), [toast])

  useEffect(() => api.onFront(setFront), [])
  useEffect(() => api.onPad(padMoved), [])
  useEffect(() => { if (s) setPads(s.pads.version ? 'sdl' : s.pads.failed ? 'browser' : 'wait', s.pads.list) }, [s?.pads])
  const look = s?.settings.padLook
  useEffect(() => setRules({ confirm: s?.settings.padConfirm ?? 'auto', look: look && look !== 'auto' && look !== 'keys' ? look : undefined }), [s?.settings.padConfirm, look])
  useEffect(() => { if (s) return watchInput({ always: s.device.gaming, first: s.device.gaming || !!s.device.handheld }) }, [!!s, s?.device.gaming, s?.device.handheld])
  useEffect(() => setSwitching(s?.platform === 'win32' && s.run?.phase === 'running'), [s?.platform, s?.run?.phase])
  useEffect(() => { if (!OVER) void api.state().then(setS); const a = api.onState((n) => setS((p) => (n.games && n.friends ? { ...n, games: n.games, friends: n.friends } : p && { ...n, games: n.games ?? p.games, friends: n.friends ?? p.friends }))), b = api.onToast(toast), c = api.onAsk((x) => { if (x.over || (OVER && x.game)) where.current({ page: 'library' }); if (x.medals) where.current({ page: 'trophies', id: x.medals }); if (x.installers) setAdding({ what: 'installers' }); if (x.get) reach.current(x.get); if (x.play) start.current(x.play); if (x.chat) where.current({ page: 'chat', friend: x.chat }); if (x.pad) pickPad(); if (x.page) where.current(x.page as Route); if (x.heard) setHeard(x.heard); if (x.game) where.current({ page: 'game', id: x.game }) }); return () => { a(); b(); c() } }, [toast])
  useEffect(() => {
    if (!s) return
    const mq = matchMedia('(prefers-color-scheme: light)')
    const set = () => { document.documentElement.dataset.theme = s.settings.theme === 'system' ? (mq.matches ? 'light' : 'dark') : s.settings.theme }
    set()
    mq.addEventListener('change', set)
    return () => mq.removeEventListener('change', set)
  }, [s?.settings.theme])
  const style = s?.settings.style, tint = s?.settings.tint
  useEffect(() => { const d = document.documentElement; if (style && style !== 'usual') d.dataset.style = style; else delete d.dataset.style; d.style.setProperty('--tinted', String((tint ?? 40) / 100)); return style === 'glass' ? bend() : undefined }, [style, tint])
  // Nothing moves behind a window that isn't used.
  useEffect(() => { const f = () => document.documentElement.toggleAttribute('data-away', !document.hasFocus()); f(); addEventListener('focus', f); addEventListener('blur', f); return () => { removeEventListener('focus', f); removeEventListener('blur', f) } }, [])
  useEffect(() => { document.documentElement.toggleAttribute('data-playing', s?.run?.phase === 'running') }, [s?.run?.phase])
  useLayoutEffect(() => { if (s) setColors(s.settings.colors) }, [s?.settings.colors])
  // Fullscreen shows everything larger, so it can be read from a sofa.
  const big = OVER || (!!s?.fullscreen && s.setupDone), gaming = !!s?.device.gaming, held = !!s?.device.handheld && !!s.fullscreen
  useEffect(() => {
    const root = document.documentElement
    const set = () => { root.toggleAttribute('data-big', big); 
      // A handheld's screen is small and close: everything on it is a little larger there. Connected to a TV it isn't.
      const near = (gaming || held) && Math.min(innerWidth, innerHeight * 1.6) < 1400
      root.style.setProperty('--zoom', String(big || gaming || held ? Math.max(near ? 1.18 : 1, Math.min(innerWidth / 1500, innerHeight / 820)) : 1)); root.style.setProperty('--near', near ? '1.16' : '1') }
    set(); addEventListener('resize', set)
    return () => removeEventListener('resize', set)
  }, [big, gaming, held])
  const wantBatteries = !!s?.settings.batteries, full = useRef(true), sdl = useRef(true)
  sdl.current = s?.platform === 'linux' || !!s?.pads.version
  full.current = s?.settings.padFullReports ?? true
  useEffect(() => { if (wantBatteries && s && !OVER) return watchPads(() => sdl.current, () => full.current) }, [wantBatteries, s?.platform])
  // A page starts at its top, unless one of its sections was asked for.
  useEffect(() => { if (route.page !== 'library' && !(route.page === 'settings' && route.section)) scroller.current?.scrollTo(0, 0) }, [route])
  // Nothing moves while another window, such as a game, is in front.
  useEffect(() => {
    const set = () => { document.documentElement.toggleAttribute('data-away', !document.hasFocus() || s?.run?.phase === 'running') }
    set(); addEventListener('blur', set); addEventListener('focus', set)
    return () => { removeEventListener('blur', set); removeEventListener('focus', set) }
  }, [s?.run?.phase])
  // The window and the first steps work with a controller too.
  const alone = !!s?.device.gaming
  const press = (p: Press) => windowPress(p, { route, browse, done: s!.setupDone, go: setRoute, fail })
  useGamepad(!!s && !big, press)
  // A finger on a text field wants Steam's keyboard there.
  useEffect(() => {
    if (!alone) return
    const text = (e: EventTarget | null) => e instanceof HTMLTextAreaElement || (e instanceof HTMLInputElement && !['checkbox', 'radio'].includes(e.type))
    const down = (e: PointerEvent) => { if (e.pointerType === 'touch' && text(e.target)) void api.keyboard(true) }
    addEventListener('click', down as (e: Event) => void)
    return () => removeEventListener('click', down as (e: Event) => void)
  }, [alone])
  // On a Windows handheld it opens the launcher's own keys, because Windows' keyboard hides half of a small screen.
  useEffect(() => {
    if (!held) return
    const field = (e: Event) => { const t = e.target; return (e as PointerEvent).pointerType === 'touch' && !document.querySelector('.screen-keys') && (t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && !/^(checkbox|radio|range|file)$/.test(t.type))) ? t : undefined }
    const down = (e: Event) => { const t = field(e); if (t) t.inputMode = 'none' }, click = (e: Event) => { const t = field(e); if (t) typeInto(t) }
    addEventListener('pointerdown', down, true); addEventListener('click', click)
    return () => { removeEventListener('pointerdown', down, true); removeEventListener('click', click) }
  }, [held])
  useEffect(() => { const h = (e: Event) => toast({ id: Math.random(), kind: 'good', text: (e as CustomEvent<string>).detail }); addEventListener('say', h); return () => removeEventListener('say', h) }, [toast])
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'F11') { e.preventDefault(); if (s?.setupDone && !OVER) void api.fullscreen(!s.fullscreen).catch(fail); return }
      if (document.querySelector('dialog[open]') || big) return
      if ((e.ctrlKey || e.metaKey) && e.key === 'f') { e.preventDefault(); const own = document.querySelector<HTMLInputElement>('.settings nav .search input'); if (own) return own.focus(); setRoute({ page: 'library' }); search.current?.focus() }
      if (e.key === 'Escape' && route.page !== 'library' && !(e.target instanceof HTMLInputElement)) setRoute({ page: 'library' })
    }
    addEventListener('keydown', h)
    return () => removeEventListener('keydown', h)
  }, [route, big, s?.setupDone, s?.fullscreen])
  // The installer list opens by itself while there is something in it to answer.
  const waiting = s?.install?.items.some((i) => i.status === 'pick')
  useEffect(() => { if (waiting && !OVER) setAdding((a) => a ?? { what: 'installers' }) }, [waiting])

  const now = useRef(s)
  now.current = s
  const get = useCallback(async (id: string) => {
    const g = now.current?.games.find((x) => x.id === id), d = now.current?.downloads.find((x) => x.gameId === id && x.status !== 'done')
    if (!g) return setGetting(id) // it was added a moment ago
    if (!g.away) return setRoute({ page: 'game', id })
    if (g.needs) return fail(`${g.title} has to be installed with ${g.needs}.`)
    if (d) { if (d.status === 'paused' || d.status === 'failed') void api.download(id, 'resume').catch(fail); return }
    if (now.current!.settings.askInstall) return setGetting(id)
    // Without questions, unless there is something to say.
    try { const p = await api.installPlan(id); if (p.problem || (p.helper?.missing && p.helper.must)) return setGetting(id); await api.install(id, { dir: p.dir, target: p.target, helper: p.helper?.missing }); toast({ id: Math.random(), kind: 'info', text: `${g.title} is being downloaded.` }) } catch { setGetting(id) }
  }, [fail, toast])
  reach.current = (id) => void get(id)
  where.current = setRoute
  const play = useCallback(async (id: string, choice?: 'local' | 'cloud' | 'skip') => {
    setConflict(undefined)
    if (now.current?.games.find((x) => x.id === id)?.away) return void get(id)
    try {
      const r = await api.play(id, choice)
      if (r.ok) return
      if ('conflict' in r) setConflict({ info: r.conflict, playing: true })
      else if ('needsExe' in r) setExeFor(id)
      else if ('needsEmulator' in r) setEmuFor({ id, system: r.needsEmulator, names: r.names })
      else if ('needsInstall' in r) void get(id)
      else if ('needsHelper' in r) setHelperFor({ id, name: r.needsHelper })
      else fail(r.error)
    } catch (e) { fail(e) }
  }, [fail, get])
  start.current = (id) => void play(id)

  const ui = useMemo<Ui | null>(() => s ? {
    s, fail, browse, go: setRoute, play: (id) => void play(id), get: (id) => void get(id), addGames: (what, dir) => setAdding({ what, dir }), editProfile: () => setNaming(true),
    chooseSave: (id) => void api.conflict(id).then((c) => c && setConflict({ info: c, playing: false }), fail),
  } : null, [s, fail, play, get, browse])
  if (!s || !ui) return null

  // Questions wait until nothing else is open and no game is running.
  const free = !OVER && !heard && !naming && !adding && !getting && !exeFor && !helperFor && !emuFor && !conflict && !s.run
  const offer = s.mods.find((m) => `${m.gameId} ${m.id}` === s.modAsk)
  return (
    <UiContext value={ui}>
      {!OVER && style !== 'usual' && <div className={route.page === 'library' && browse.view === 'grid' ? 'scene' : 'scene soft'} aria-hidden="true">{BUBBLES.map(([x, d, t, w], i) => <i key={i} style={{ '--x': `${x}vw`, '--d': `${d}px`, '--t': `${t}s`, '--w': `-${w}s` } as React.CSSProperties} />)}</div>}
      {OVER ? <Over route={route} /> : big ? <Big route={route} /> : <><Bar route={route} query={query} setQuery={setQuery} search={search} />
      <main ref={scroller} key={route.page} className={s.setupDone && (route.page === 'stores' || route.page === 'chat' || (route.page === 'library' && browse.view === 'details')) ? 'still' : undefined}>
        {!s.setupDone ? <Setup /> : route.page === 'library' ? <Library query={query} clear={() => setQuery('')} />
          : route.page === 'game' ? <GamePage id={route.id} key={route.id} /> : route.page === 'saves' ? <Saves /> : route.page === 'profile' ? <Profile /> : route.page === 'trophies' ? <Achievements id={route.id} /> : route.page === 'chat' ? <Chat friend={route.friend} /> : route.page === 'stores' ? <Shops store={route.store} url={route.url} key={`${route.store}${route.url}`} /> : <SettingsPage section={route.section} asked={route} />}
      </main></>}
      {!OVER && <RunBar />}
      {!big && <WindowHints route={route} press={press} />}
      {naming && <ProfileDialog onClose={() => setNaming(false)} />}
      {adding?.what === 'folder' && <FolderScan dir={adding.dir} onClose={() => setAdding(undefined)} />}
      {adding?.what === 'one' && <AddOne onClose={() => setAdding(undefined)} />}
      {adding?.what === 'installers' && <Installs onClose={() => setAdding(undefined)} />}
      {adding?.what === 'emulator' && <RomImport dir={adding.dir} onClose={() => setAdding(undefined)} />}
      {getting && s.games.some((g) => g.id === getting) && <InstallDialog g={s.games.find((g) => g.id === getting)!} onClose={() => setGetting(undefined)} />}
      {emuFor && <NeedEmulator {...emuFor} onClose={() => setEmuFor(undefined)} onReady={() => { const { id } = emuFor; setEmuFor(undefined); void play(id) }} />}
      {helperFor && <NeedHelper {...helperFor} onClose={() => setHelperFor(undefined)} onReady={() => { const { id } = helperFor; setHelperFor(undefined); void play(id) }} />}
      {heard && !s.run && <Heard id={heard} onClose={() => setHeard(undefined)} />}
      {exeFor && <PickExe id={exeFor} onClose={() => setExeFor(undefined)} onDone={() => { const id = exeFor; setExeFor(undefined); void play(id) }} />}
      {conflict && <Conflict {...conflict} onClose={() => setConflict(undefined)} shared={s.games.find((g) => g.id === conflict.info.gameId)?.sharedSave} onChoose={(c) => {
        if (conflict.playing) return void play(conflict.info.gameId, c)
        setConflict(undefined)
        if (c !== 'skip') api.resolve(conflict.info.gameId, c).catch(fail)
      }} />}
      {free && s.update.asking && <UpdateDialog />}
      {free && !s.update.asking && s.news && <NewsDialog />}
      {free && s.setupDone && !s.update.asking && !s.news && s.backup.offer && <FromBackup id={s.backup.offer} />}
      {free && !s.update.asking && !s.backup.offer && offer && <ModOffer key={s.modAsk} m={offer} />}
      {free && !s.update.asking && !offer && !s.chooser && !s.stage && <InviteCard big={big} />}
      {s.chooser && !OVER && <Chooser v={s.chooser} key={s.chooser.title + s.chooser.at} />}
      {s.stage && !OVER && <StageFrame {...s.stage} gaming={s.device.gaming} key={s.stage.depth} />}
      <PadKeys />
      <div className="toasts" role="status">{toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>)}</div>
    </UiContext>
  )

  function RunBar() {
    const r = s!.run
    if (!r) return null
    const g = s!.games.find((x) => x.id === r.gameId)
    const text = r.phase === 'checking' ? r.note ?? 'Checking saves' : r.phase === 'starting' ? r.note ?? 'Starting' : r.phase === 'running' ? 'Running' : r.note ?? 'Saving your progress'
    return (
      <div className="runbar" role="status">
        <span className={r.phase === 'running' ? 'lamp on' : 'lamp'} /><b>{g?.title}</b><span>{text}{r.phase === 'running' ? `, started ${ago(r.since)}` : '…'}</span>
        {(r.phase === 'starting' || r.phase === 'running') && <button className="ghost" onClick={() => void api.endSession()}>{r.phase === 'starting' ? 'Stop waiting' : 'It’s closed already'}</button>}
      </div>
    )
  }
}

/** After a game was heard for the first time: a few of them look for their save somewhere else when Steam seems to be there. */
function FromBackup({ id }: { id: string }) {
  const { s, fail } = useUi(), p = s.backup.pcs.find((x) => x.id === id), use = (x: string | null) => void api.useSettings(x).catch(fail)
  if (!p) return null
  return <Dialog title={`Use your settings from ${p.name}?`} onClose={() => use(null)} actions={<><button className="ghost" onClick={() => use(null)}>Not now</button><button className="primary" data-first onClick={() => use(id)}>Use them</button></>}>
    <p>Your cloud has the launcher’s settings from that PC, such as colors, controllers and notices. Folders and sign-ins stay where they are.</p>
    <p className="help">You can also do this later under Settings, Cloud backup, and go back to the ones you have now.</p>
  </Dialog>
}
function Heard({ id, onClose }: { id: string; onClose(): void }) {
  const { s, fail } = useUi(), g = s.games.find((x) => x.id === id)
  if (!g) return null
  const off = () => { onClose(); void api.medalHear(id, false).catch(fail) }
  return (
    <Dialog title={`Was your save there in ${g.title}?`} onClose={onClose} actions={<><button className="ghost" onClick={off}>No, turn it off</button><button className="primary" onClick={onClose}>Yes, all good</button></>}>
      <p>The launcher answered this game in Steam’s place for the first time, so what you unlock in it counts here. A few games look for their save in another folder then.</p>
      <p>If yours was missing, turn it off for this game. Nothing was deleted, and the game finds its save again the next time.</p>
    </Dialog>
  )
}

function Conflict({ info, playing, shared, onChoose, onClose }: { info: ConflictInfo; playing: boolean; shared?: string; onChoose(c: 'local' | 'cloud' | 'skip'): void; onClose(): void }) {
  const localNewer = (info.local.savedAt ?? 0) >= info.cloud.savedAt
  return (
    <Dialog title={`${info.title} has two different saves`} onClose={onClose} actions={playing ? <button className="ghost" onClick={() => onChoose('skip')}>Play without choosing</button> : undefined}>
      <p>You made progress on two PCs. Pick the one to go on with. The other one stays in the game’s list of saves, so you can go back to it.{shared ? ` This is about ${shared}, so it counts for all games on them.` : ''}</p>
      <div className="versus">
        <button onClick={() => onChoose('local')}>
          <span>This PC</span><b>{info.local.savedAt ? when(info.local.savedAt) : 'No save files'}</b>
          <small>{info.local.files} {info.local.files === 1 ? 'file' : 'files'}, {bytes(info.local.size)}{localNewer ? '. Newer' : ''}</small><em>Use this save</em>
        </button>
        <button onClick={() => onChoose('cloud')}>
          <span>{info.cloud.device}</span><b>{when(info.cloud.savedAt)}</b>
          <small>{info.cloud.files} {info.cloud.files === 1 ? 'file' : 'files'}, {bytes(info.cloud.size)}{localNewer ? '' : '. Newer'}</small><em>Use this save</em>
        </button>
      </div>
    </Dialog>
  )
}
