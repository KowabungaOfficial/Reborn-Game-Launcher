import { useEffect, useRef, useState } from 'react'
import { mapLine, PARTS, pressedPart, type PadInfo, type Part, type RawState } from '../../shared/pad'
import type { Settings } from '../../shared/types'
import { faceFor, live, onTop, useUsing } from '../gamepad'
import { api, useUi } from '../lib'
import { Dialog, Select, Switch } from './bits'
import { buttonsOf, PadGlyph, useButtons, type Buttons, type What } from './glyphs'

const KINDS: Record<PadInfo['kind'], string> = { xbox360: 'Xbox 360', xbox: 'Xbox', ps3: 'PlayStation 3', ps4: 'PlayStation 4', ps5: 'PlayStation 5', switch: 'Nintendo Switch', joycon: 'Joy-Con', gamecube: 'GameCube', n64: 'Nintendo 64', deck: 'Steam Deck', steam: 'Steam Controller', stadia: 'Stadia', luna: 'Luna', other: 'Other controller' }

/** The controllers that are there, which buttons are drawn, and which one says yes. */
export function ControllerSettings() {
  const { s, fail } = useUi(), st = s.settings, using = useUsing(), pad = useButtons(), [setup, setSetup] = useState<PadInfo>(), [test, setTest] = useState<number>()
  const set = (p: Partial<Settings>) => void api.setSettings(p).catch(fail), list = s.pads.list
  return <>
    {!list.length && <p className="help">{s.pads.failed ? 'SDL doesn’t run on this PC, so controllers are read in a simpler way. Those that work like an Xbox controller are fine.' : 'Connect a controller by cable or Bluetooth, and it shows up here. Nearly all kinds work.'}</p>}
    <ul className="lines pads-list">{list.map((p) => <li key={p.id}><div><b>{p.name}</b><small className="faint">{p.known ? [KINDS[p.kind], p.own && 'set up by you', using.by === 'pad' && using.pad.id === p.id && 'in use'].filter(Boolean).join(', ') : 'Its buttons aren’t known yet. Set it up once, and it works.'}</small></div>
      <div className="actions">{p.known && <><button className="ghost" onClick={() => setTest(p.id)}>Try it</button>{p.own && <button className="ghost" onClick={() => void api.padMap(p.guid).catch(fail)}>Forget my setup</button>}</>}<button className={p.known ? 'ghost' : 'primary'} onClick={() => setSetup(p)}>{p.known ? 'Buttons are wrong' : 'Set up'}</button></div></li>)}</ul>
    <div className="row"><div><b>Buttons on the screen</b><p className="help">They follow what you use: another controller, the keyboard or the mouse.</p></div><Select label="Buttons on the screen" value={st.padLook ?? 'auto'} options={[{ value: 'auto', label: 'Match my controller' }, { value: 'xbox', label: 'Always Xbox' }, { value: 'ps5', label: 'Always PlayStation' }, { value: 'switch', label: 'Always Nintendo' }, { value: 'deck', label: 'Always Steam Deck' }, { value: 'keys', label: 'Always keyboard' }]} onChange={(v) => set({ padLook: v as Settings['padLook'] })} /></div>
    <div className="row"><div><b>Button to select</b><p className="help">The other one of the two goes back. On Nintendo’s controllers, A is on the right.</p></div><Select label="Button to select" value={st.padConfirm ?? 'auto'} options={[{ value: 'auto', label: 'Usual for the controller' }, { value: 'south', label: 'The lower button' }, { value: 'east', label: 'The right button' }]} onChange={(v) => set({ padConfirm: v as Settings['padConfirm'] })} /></div>
    {!s.device.gaming && <Switch label="Open the launcher over a game" on={st.overGame ?? true} help={<>Press <PadGlyph b={pad ?? XBOX} p="guide" /> in the middle of the controller{s.device.overKey ? <>, hold <Combo b={pad} />, or press Shift and F8</> : <> or hold <Combo b={pad} /></>}. Your achievements, friends, messages and downloads show up over the game, and the same button brings you back. Pause the game first: it may still react to the controller.</>} onChange={(v) => set({ overGame: v })} />}
    {s.platform === 'win32' && (st.overGame ?? true) && <GameBar />}
    {s.platform === 'win32' && <Switch label="Read PlayStation controllers in full over Bluetooth" on={st.padFullReports} help="Only then they tell their battery. If an older game mixes up the buttons afterwards, turn this off and restart the controller." onChange={(v) => set({ padFullReports: v })} />}
    {setup && <PadSetup pad={setup} windows={s.platform === 'win32'} onClose={() => setSetup(undefined)} />}
    {test !== undefined && <PadTest id={test} onClose={() => setTest(undefined)} />}
  </>
}
/** Windows has an own use for the same button. */
function GameBar() {
  const { fail } = useUi(), [on, setOn] = useState<boolean | null>(null)
  useEffect(() => { void api.gameBar().then(setOn, () => {}) }, [])
  return on === null ? null : <Switch label="Windows’ Game Bar opens with that button too" on={on} help="Turn this off, and only the launcher opens. The Game Bar still opens with the Windows key and G." onChange={(v) => void api.gameBar(!v).then(setOn, fail)} />
}
const XBOX: Buttons = { kind: 'xbox', face: faceFor('xbox'), east: false }
export const Combo = ({ b }: { b: Buttons | null }) => <span className="combo"><PadGlyph b={b ?? XBOX} p="lb" /><PadGlyph b={b ?? XBOX} p="rb" /><PadGlyph b={b ?? XBOX} p="back" /></span>

const SHOWN: { p: What; i: number }[] = [{ p: 'lt', i: 6 }, { p: 'lb', i: 4 }, { p: 'dpad', i: -1 }, { p: 'l3', i: 10 }, { p: 'back', i: 8 }, { p: 'start', i: 9 }, { p: 'r3', i: 11 }, { p: 'x', i: 2 }, { p: 'y', i: 3 }, { p: 'a', i: 0 }, { p: 'b', i: 1 }, { p: 'rb', i: 5 }, { p: 'rt', i: 7 }]
/** Lights up what is pressed. Everything else keeps still meanwhile, so any button can be tried. */
function PadTest({ id, onClose }: { id: number; onClose(): void }) {
  const [now, set] = useState<ReturnType<typeof live>[number]>(), close = useRef(onClose)
  close.current = onClose
  onTop(() => {})
  useEffect(() => {
    let frame = 0, since = 0
    const loop = (t: number) => {
      frame = requestAnimationFrame(loop)
      const p = live().find((x) => x.info.id === id)
      set(p)
      // Two buttons held together leave, because every single one is being tried.
      if (p?.buttons[8]?.pressed && p.buttons[9]?.pressed) { since ||= t; if (t - since > 700) close.current() } else since = 0
    }
    frame = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(frame)
  }, [id])
  const b = now && { ...buttonsOf(now.info), east: false }
  return <Dialog title={now?.info.name ?? 'Controller'} onClose={onClose} quiet actions={<><button className="secondary" onClick={() => void api.padRumble(id)}>Vibrate</button><button className="primary" onClick={onClose}>Done</button></>}>
    {now && b ? <div className="pad-test">
      <div className="pad-keys">{SHOWN.map(({ p, i }) => <span key={p} data-on={(i < 0 ? [12, 13, 14, 15].some((n) => now.buttons[n]?.pressed) : now.buttons[i]?.pressed) || undefined}><PadGlyph b={b} p={p} /></span>)}</div>
      <div className="pad-sticks">{[0, 2].map((a) => <i key={a} aria-hidden="true"><b style={{ translate: `${(now.axes[a] ?? 0) * 100}% ${(now.axes[a + 1] ?? 0) * 100}%` }} /></i>)}</div>
      <p className="faint">To leave with the controller, hold <PadGlyph b={b} p="back" /> and <PadGlyph b={b} p="start" />.</p>
    </div> : <p>It isn’t connected any more.</p>}
  </Dialog>
}

/** Asks for one button after the other, and keeps what the controller calls it. */
function PadSetup({ pad, windows, onClose }: { pad: PadInfo; windows: boolean; onClose(): void }) {
  const { fail } = useUi(), [at, setAt] = useState(0), [got, setGot] = useState<Partial<Record<Part, string>>>({}), [saving, setSaving] = useState(false)
  const now = useRef<RawState>(undefined), rest = useRef<RawState>(undefined), wait = useRef(false), step = useRef({ at, got }), step_ = PARTS[at]
  step.current = { at, got }
  const next = (part: Part, v?: string) => { setGot((g) => ({ ...g, [part]: v })); setAt((n) => n + 1) }
  useEffect(() => {
    let settle = 0
    /** How it lies on the table. Buttons never rest pressed, but a trigger can rest at one end. */
    const lying = (r: RawState): RawState => ({ ...r, buttons: r.buttons.map(() => false), hats: r.hats.map(() => 0) })
    const off = api.onPadRaw((r) => {
      now.current = r
      // The button that opened this may still be held.
      if (!rest.current) { rest.current = lying(r); wait.current = r.buttons.some(Boolean) }
      // Some triggers only tell their real resting place after the first press.
      clearTimeout(settle)
      if (wait.current && !r.buttons.some(Boolean)) settle = window.setTimeout(() => { rest.current = lying(r); wait.current = false }, 1500)
      const { at, got } = step.current, p = PARTS[at]
      if (!p) return
      const v = pressedPart(rest.current, r, p.part), still = !(['a', 'leftx'] as Part[]).some((x) => pressedPart(rest.current!, r, x))
      // One press counts once: first everything has to be let go again.
      if (wait.current) { if (still) wait.current = false; return }
      if (!v) return
      wait.current = true
      // Something that was used before means: this controller doesn't have it.
      next(p.part, Object.values(got).includes(v) ? undefined : v)
    })
    void api.padLearn(pad.id).catch(fail)
    return () => { clearTimeout(settle); off(); void api.padLearn().catch(() => {}) }
  }, [])
  const enough = !!got.a && !!got.b && (!!got.dpup || !!got.lefty)
  const save = () => { setSaving(true); void api.padMap(pad.guid, mapLine(pad.guid, pad.name, got, windows)).then(onClose, (e) => { setSaving(false); fail(e) }) }
  useEffect(() => { if (at === PARTS.length && enough && !saving) save() }, [at])
  return <Dialog title={`Set up ${pad.name}`} onClose={onClose} actions={<>{at > 0 && <button className="ghost" onClick={() => { setAt(0); setGot({}); wait.current = false }}>Start again</button>}<span className="grow" />{step_ && <button className="secondary" onClick={() => next(step_.part)}>It doesn’t have this</button>}<button className="primary" disabled={!enough || saving} onClick={save}>Save</button></>}>
    {step_ ? <div className="pad-setup" aria-live="polite">
      <PadPicture part={step_.part} />
      <p className="pad-ask">{/^(leftx|lefty|rightx|righty|leftstick|rightstick)$/.test(step_.part) ? 'Push ' : 'Press '}<b>{step_.text}</b>.</p>
      <progress value={at} max={PARTS.length} aria-label="Progress" />
      <p className="faint">If your controller doesn’t have it, press a button you’ve already used.</p>
    </div> : enough ? <p>Done.</p> : <p>That isn’t enough yet. It needs at least two of the four buttons on the right, and a way to go up and down.</p>}
  </Dialog>
}

const SPOTS: Partial<Record<Part, [number, number, number]>> = { a: [152, 74, 6.5], b: [165, 61, 6.5], x: [139, 61, 6.500], y: [152, 48, 6.500], dpup: [73, 74, 5], dpdown: [73, 92, 5], dpleft: [64, 83, 5], dpright: [82, 83, 5], back: [86, 54, 5], start: [114, 54, 5], leftx: [48, 61, 12], lefty: [48, 61, 12], leftstick: [48, 61, 12], rightx: [127, 85, 12], righty: [127, 85, 12], rightstick: [127, 85, 12] }
const WAYS: Partial<Record<Part, string>> = { leftx: 'M41 61h14m-5-5 5 5-5 5', lefty: 'M48 54v14m-5-5 5 5 5-5', rightx: 'M120 85h14m-5-5 5 5-5 5', righty: 'M127 78v14m-5-5 5 5 5-5' }
/** Any controller, with the part that is meant lit up. */
function PadPicture({ part }: { part: Part }) {
  const on = (p: Part) => (p === part ? 'on' : undefined)
  return <svg className="pad-picture" viewBox="0 0 200 138" aria-hidden="true">
    <path className={on('lefttrigger')} d="M38 16c2-8 8-12 16-12s13 3 14 10z" /><path className={on('righttrigger')} d="M162 16c-2-8-8-12-16-12s-13 3-14 10z" />
    <path className={on('leftshoulder')} d="M30 30c3-8 10-11 22-11h22v8H46c-7 0-11 1-16 3z" /><path className={on('rightshoulder')} d="M170 30c-3-8-10-11-22-11h-22v8h28c7 0 11 1 16 3z" />
    <path className="body" d="M52 32h96c18 0 27 10 32 30l10 44c3 15-5 24-15 24-9 0-14-6-20-15l-9-12H54l-9 12c-6 9-11 15-20 15-10 0-18-9-15-24l10-44c5-20 14-30 32-30z" />
    <path className="cross" d="M69 70h8v9h9v8h-9v9h-8v-9h-9v-8h9z" />
    {(Object.entries(SPOTS) as [Part, [number, number, number]][]).filter(([p]) => !/x$|y$/.test(p) || p === 'x' || p === 'y').map(([p, [x, y, r]]) => <circle key={p} className={on(p) ?? (WAYS[part] && ((p === 'leftstick' && part.startsWith('left')) || (p === 'rightstick' && part.startsWith('right'))) ? 'ring' : p.startsWith('dp') ? 'none' : undefined)} cx={x} cy={y} r={r} />)}
    {WAYS[part] && <path className="way" d={WAYS[part]} />}
  </svg>
}
