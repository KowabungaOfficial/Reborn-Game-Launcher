import { useEffect, useMemo, useRef, useState } from 'react'
import { cleanColors, isHex, SETS, setOf, USUAL, type Colors, type Look } from '../../shared/colors'
import type { Settings } from '../../shared/types'
import { endTry, tryColors } from '../colors'
import { api, useUi } from '../lib'
import { Dialog, Icon, Select } from './bits'

const PARTS: { key: keyof Colors; name: string; help: string }[] = [
  { key: 'main', name: 'Buttons and highlights', help: 'Also what is chosen, switched on or playing.' },
  { key: 'back', name: 'Background', help: '' }, { key: 'glow', name: 'Light behind it', help: 'Pick the background’s own color to turn it off.' }, { key: 'text', name: 'Text', help: 'It is moved a little if it couldn’t be read otherwise.' },
]
const useLook = (): Look => {
  const { s } = useUi(), [light, set] = useState(() => matchMedia('(prefers-color-scheme: light)').matches)
  useEffect(() => { const m = matchMedia('(prefers-color-scheme: light)'), f = () => set(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f) }, [])
  return s.settings.theme === 'system' ? (light ? 'light' : 'dark') : s.settings.theme
}

const STYLES: { id: Settings['style']; name: string; about: string }[] = [{ id: 'usual', name: 'Reborn', about: 'Calm, with a soft light behind it' }, { id: 'aero', name: 'Aero', about: 'Sky, water and glossy buttons' }, { id: 'glass', name: 'Glass', about: 'Clear sheets that float' }]

/** Style, dark or light, ready-made sets, and every color by itself. */
export function ColorSettings() {
  const { s, fail } = useUi(), look = useLook(), now = s.settings.colors, chosen = setOf(now), [open, setOpen] = useState<keyof Colors>(), later = useRef(0)
  const save = (c: Settings['colors']) => void api.setSettings({ colors: cleanColors(c) }).catch(fail)
  const st = s.settings, pick = (style: Settings['style']) => void api.setSettings({ style }).catch(fail)
  return <>
    <div className="styles" role="group" aria-label="Style">{STYLES.map((x) => <button key={x.id} aria-pressed={st.style === x.id} onClick={() => pick(x.id)}><span className={`style-${x.id}`} data-light={look === 'light' || undefined}><i /><i /><i />{st.style === x.id && <Icon name="check" />}</span><b>{x.name}</b><small>{x.about}</small></button>)}</div>
    {st.style === 'glass' && <div className="row"><div><b>Glass</b><p className="help">How much of what is behind shows through.</p></div><label className="tint"><span>Clear</span><input type="range" min={0} max={100} step={5} aria-label="Glass, from clear to tinted" defaultValue={st.tint} key={st.tint} onInput={(e) => document.documentElement.style.setProperty('--tinted', String(Number(e.currentTarget.value) / 100))} onChange={(e) => { const v = Number(e.target.value); clearTimeout(later.current); later.current = window.setTimeout(() => void api.setSettings({ tint: v }).catch(fail), 350) }} /><span>Tinted</span></label></div>}
    <div className="row"><b>Look</b><Select label="Look" value={s.settings.theme} options={[{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }, { value: 'system', label: 'Same as system' }]} onChange={(v) => void api.setSettings({ theme: v as Settings['theme'] }).catch(fail)} /></div>
    <div className="color-sets" role="group" aria-label="Ready-made colors">{SETS.map((x) => { const c = { ...USUAL[look], ...x[look] }; return <button key={x.id} aria-pressed={chosen?.id === x.id} onClick={() => save({ dark: x.dark, light: x.light })}>
      <span style={{ background: `radial-gradient(circle at 60% 20%, color-mix(in srgb, ${c.glow} 55%, ${c.back}), ${c.back} 80%)` }}><i style={{ background: c.main }} />{chosen?.id === x.id && <Icon name="check" />}</span>{x.name}</button> })}</div>
    <h3>Your own colors</h3>
    {PARTS.map((p) => <div className="row" key={p.key}><div><b>{p.name}</b>{p.help && <p className="help">{p.help}</p>}</div>
      <div className="actions">{now?.[look]?.[p.key] && <button className="ghost" onClick={() => save({ ...now, [look]: { ...now[look], [p.key]: undefined } })}>Reset</button>}<button className="secondary color-open" aria-label={`Change: ${p.name}`} onClick={() => setOpen(p.key)}><i style={{ background: valueOf(now?.[look], look, p.key) }} />Change</button></div></div>)}
    <p className="quiet-note">{s.settings.theme === 'system' ? 'The dark and the light look have colors of their own. These are for the one you see now.' : `These are for the ${look} look. The ${look === 'dark' ? 'light' : 'dark'} one has its own.`} The fullscreen view always uses the dark one.</p>
    {open && <Picker name={PARTS.find((p) => p.key === open)!.name} start={valueOf(now?.[look], look, open)} show={(v) => tryColors({ ...now, [look]: { ...now?.[look], [open]: v } })} onClose={(v) => { setOpen(undefined); if (v) { api.setSettings({ colors: cleanColors({ ...now, [look]: { ...now?.[look], [open]: v } }) }).catch(fail).finally(() => setTimeout(endTry, 120)) } else endTry() }} />}
  </>
}
const valueOf = (c: Colors | undefined, look: Look, k: keyof Colors) => c?.[k] ?? USUAL[look][k]

type Hsv = [h: number, s: number, v: number]
function toHsv(hex: string): Hsv {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number], max = Math.max(r, g, b), d = max - Math.min(r, g, b)
  const h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [Math.round(h * 60) % 360, max ? Math.round((d / max) * 100) : 0, Math.round(max * 100)]
}
function toHex([h, s, v]: Hsv): string {
  const f = (n: number) => { const k = (n + h / 60) % 6; return Math.round(255 * (v / 100) * (1 - (s / 100) * Math.max(0, Math.min(k, 4 - k, 1)))).toString(16).padStart(2, '0') }
  return `#${f(5)}${f(3)}${f(1)}`
}

/** Three sliders and a code. The launcher itself is the preview. The system's own picker can't be used with a controller. */
function Picker({ name, start, show, onClose }: { name: string; start: string; show(v: string): void; onClose(v?: string): void }) {
  const [c, set] = useState<Hsv>(() => toHsv(start)), [text, setText] = useState(start), exact = useRef(start)
  const go = (n: Hsv) => { set(n); exact.current = toHex(n); setText(exact.current); show(exact.current) }
  const typed = (v: string) => { setText(v); const x = (v.trim().startsWith('#') ? v.trim() : `#${v.trim()}`).toLowerCase(), long = /^#[0-9a-f]{3}$/.test(x) ? `#${[...x.slice(1)].map((y) => y + y).join('')}` : x; if (isHex(long)) { exact.current = long; set(toHsv(long)); show(long) } }
  const [h, s, v] = c, track = useMemo(() => ({ s: `linear-gradient(90deg, ${toHex([h, 0, v])}, ${toHex([h, 100, v])})`, v: `linear-gradient(90deg, #000, ${toHex([h, s, 100])})` }), [h, s, v])
  const slider = (label: string, i: 0 | 1 | 2, max: number, back: string) => <label className="slider"><span>{label}</span><input type="range" min={0} max={max} value={c[i]} data-first={i === 0 || undefined} style={{ '--track': back } as React.CSSProperties} onChange={(e) => go(c.map((x, n) => (n === i ? Number(e.target.value) : x)) as Hsv)} /></label>
  return <Dialog title={name} onClose={() => onClose()} actions={<><button className="ghost" onClick={() => onClose()}>Cancel</button><button className="primary" onClick={() => onClose(exact.current)}>Use this color</button></>}>
    <div className="picker"><i style={{ background: exact.current }} /><label className="field"><span>Code</span><input value={text} spellCheck={false} maxLength={7} onChange={(e) => typed(e.target.value)} /></label></div>
    {slider('Color', 0, 359, 'linear-gradient(90deg, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)')}{slider('Strength', 1, 100, track.s)}{slider('Brightness', 2, 100, track.v)}
  </Dialog>
}
