import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AppState, ConflictInfo, Toast } from '../shared/types'
import { ago, api, bytes, UiContext, useBrowse, when, type Route, type Ui } from './lib'
import { Bar } from './parts/bar'
import { Dialog } from './parts/bits'
import { AddOne, FolderScan, PickExe } from './parts/adding'
import { NeedEmulator, RomImport } from './parts/emulators'
import { Installs } from './parts/Installs'
import { ModOffer, UpdateDialog } from './parts/offers'
import { Library } from './views/Library'
import { GamePage } from './views/Game'
import { Saves } from './views/Saves'
import { SettingsPage } from './views/Settings'
import { Setup } from './views/Setup'
import { Profile } from './views/Profile'
import { InstallDialog, NeedHelper } from './parts/downloads'
import { Big } from './views/Big'
import { watchPads } from './pads'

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
  const search = useRef<HTMLInputElement>(null)
  const scroller = useRef<HTMLElement>(null)
  const browse = useBrowse(s, query)

  const toast = useCallback((t: Toast) => {
    setToasts((x) => [...x.filter((y) => y.text !== t.text), t].slice(-4))
    setTimeout(() => setToasts((x) => x.filter((y) => y !== t)), t.kind === 'bad' ? 9000 : 5000)
  }, [])
  const fail = useCallback((e: unknown) => toast({ id: Math.random(), kind: 'bad', text: e instanceof Error ? e.message : String(e) }), [toast])

  useEffect(() => { void api.state().then(setS); const a = api.onState((n) => setS((p) => (n.games && n.friends ? { ...n, games: n.games, friends: n.friends } : p && { ...n, games: n.games ?? p.games, friends: n.friends ?? p.friends }))), b = api.onToast(toast); return () => { a(); b() } }, [toast])
  useEffect(() => {
    if (!s) return
    const mq = matchMedia('(prefers-color-scheme: light)')
    const set = () => { document.documentElement.dataset.theme = s.settings.theme === 'system' ? (mq.matches ? 'light' : 'dark') : s.settings.theme }
    set()
    mq.addEventListener('change', set)
    return () => mq.removeEventListener('change', set)
  }, [s?.settings.theme])
  // Fullscreen shows everything larger, so it can be read from a sofa.
  const big = !!s?.fullscreen && s.setupDone
  useEffect(() => {
    const root = document.documentElement
    const set = () => { root.toggleAttribute('data-big', big); root.style.setProperty('--zoom', String(big ? Math.max(1, Math.min(innerWidth / 1500, innerHeight / 820)) : 1)) }
    set(); addEventListener('resize', set)
    return () => removeEventListener('resize', set)
  }, [big])
  const wantBatteries = !!s?.settings.batteries, full = useRef(true)
  full.current = s?.settings.padFullReports ?? true
  useEffect(() => { if (wantBatteries && s) return watchPads(s.platform === 'linux', () => full.current) }, [wantBatteries, s?.platform])
  useEffect(() => { if (route.page !== 'library') scroller.current?.scrollTo(0, 0) }, [route])
  // Nothing moves while another window, such as a game, is in front.
  useEffect(() => {
    const set = () => { document.documentElement.toggleAttribute('data-away', !document.hasFocus()) }
    set(); addEventListener('blur', set); addEventListener('focus', set)
    return () => { removeEventListener('blur', set); removeEventListener('focus', set) }
  }, [])
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'F11') { e.preventDefault(); if (s?.setupDone) void api.fullscreen(!s.fullscreen).catch(fail); return }
      if (document.querySelector('dialog[open]') || big) return
      if ((e.ctrlKey || e.metaKey) && e.key === 'f') { e.preventDefault(); setRoute({ page: 'library' }); search.current?.focus() }
      if (e.key === 'Escape' && route.page !== 'library' && !(e.target instanceof HTMLInputElement)) setRoute({ page: 'library' })
    }
    addEventListener('keydown', h)
    return () => removeEventListener('keydown', h)
  }, [route, big, s?.setupDone, s?.fullscreen])
  // The installer list opens by itself while there is something in it to answer.
  const waiting = s?.install?.items.some((i) => i.status === 'pick')
  useEffect(() => { if (waiting) setAdding((a) => a ?? { what: 'installers' }) }, [waiting])

  const now = useRef(s)
  now.current = s
  const get = useCallback(async (id: string) => {
    const g = now.current?.games.find((x) => x.id === id), d = now.current?.downloads.find((x) => x.gameId === id && x.status !== 'done')
    if (!g?.away) return
    if (g.needs) return fail(`${g.title} has to be installed with ${g.needs}.`)
    if (d) { if (d.status === 'paused' || d.status === 'failed') void api.download(id, 'resume').catch(fail); return }
    if (now.current!.settings.askInstall) return setGetting(id)
    // Without questions, unless there is something to say.
    try { const p = await api.installPlan(id); if (p.problem || (p.helper?.missing && p.helper.must)) return setGetting(id); await api.install(id, { dir: p.dir, target: p.target, helper: p.helper?.missing }); toast({ id: Math.random(), kind: 'info', text: `${g.title} is being downloaded.` }) } catch { setGetting(id) }
  }, [fail, toast])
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

  const ui = useMemo<Ui | null>(() => s ? {
    s, fail, browse, go: setRoute, play: (id) => void play(id), get: (id) => void get(id), addGames: (what, dir) => setAdding({ what, dir }),
    chooseSave: (id) => void api.conflict(id).then((c) => c && setConflict({ info: c, playing: false }), fail),
  } : null, [s, fail, play, get, browse])
  if (!s || !ui) return null

  // Questions wait until nothing else is open and no game is running.
  const free = !adding && !getting && !exeFor && !helperFor && !emuFor && !conflict && !s.run
  const offer = s.mods.find((m) => `${m.gameId} ${m.id}` === s.modAsk)
  return (
    <UiContext value={ui}>
      {big ? <Big /> : <><Bar route={route} query={query} setQuery={setQuery} search={search} />
      <main ref={scroller} key={route.page} className={route.page === 'library' && s.setupDone && browse.view === 'details' ? 'still' : undefined}>
        {!s.setupDone ? <Setup /> : route.page === 'library' ? <Library query={query} clear={() => setQuery('')} />
          : route.page === 'game' ? <GamePage id={route.id} key={route.id} /> : route.page === 'saves' ? <Saves /> : route.page === 'profile' ? <Profile /> : <SettingsPage section={route.section} />}
      </main></>}
      <RunBar />
      {adding?.what === 'folder' && <FolderScan dir={adding.dir} onClose={() => setAdding(undefined)} />}
      {adding?.what === 'one' && <AddOne onClose={() => setAdding(undefined)} />}
      {adding?.what === 'installers' && <Installs onClose={() => setAdding(undefined)} />}
      {adding?.what === 'emulator' && <RomImport dir={adding.dir} onClose={() => setAdding(undefined)} />}
      {getting && s.games.some((g) => g.id === getting) && <InstallDialog g={s.games.find((g) => g.id === getting)!} onClose={() => setGetting(undefined)} />}
      {emuFor && <NeedEmulator {...emuFor} onClose={() => setEmuFor(undefined)} onReady={() => { const { id } = emuFor; setEmuFor(undefined); void play(id) }} />}
      {helperFor && <NeedHelper {...helperFor} onClose={() => setHelperFor(undefined)} onReady={() => { const { id } = helperFor; setHelperFor(undefined); void play(id) }} />}
      {exeFor && <PickExe id={exeFor} onClose={() => setExeFor(undefined)} onDone={() => { const id = exeFor; setExeFor(undefined); void play(id) }} />}
      {conflict && <Conflict {...conflict} onClose={() => setConflict(undefined)} shared={s.games.find((g) => g.id === conflict.info.gameId)?.sharedSave} onChoose={(c) => {
        if (conflict.playing) return void play(conflict.info.gameId, c)
        setConflict(undefined)
        if (c !== 'skip') api.resolve(conflict.info.gameId, c).catch(fail)
      }} />}
      {free && s.update.asking && <UpdateDialog />}
      {free && !s.update.asking && offer && <ModOffer key={s.modAsk} m={offer} />}
      <div className="toasts" role="status">{toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>)}</div>
    </UiContext>
  )

  function RunBar() {
    const r = s!.run
    if (!r) return null
    const g = s!.games.find((x) => x.id === r.gameId)
    const text = r.phase === 'checking' ? r.note ?? 'Checking saves' : r.phase === 'starting' ? r.note ?? 'Starting' : r.phase === 'running' ? 'Running' : 'Saving your progress'
    return (
      <div className="runbar" role="status">
        <span className={r.phase === 'running' ? 'lamp on' : 'lamp'} /><b>{g?.title}</b><span>{text}{r.phase === 'running' ? `, started ${ago(r.since)}` : '…'}</span>
        {(r.phase === 'starting' || r.phase === 'running') && <button className="ghost" onClick={() => void api.endSession()}>{r.phase === 'starting' ? 'Stop waiting' : 'It’s closed already'}</button>}
      </div>
    )
  }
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
