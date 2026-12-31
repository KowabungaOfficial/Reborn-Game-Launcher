import '@fontsource/geist/400.css'
import '@fontsource/geist/500.css'
import '@fontsource/geist/600.css'
import { cleanColors } from '../shared/colors'
import type { Card, CardLook } from '../shared/card'
import { setColors } from './colors'
import type { CardBridge } from '../preload/card'
import './card.css'

const bridge = (window as unknown as { card?: CardBridge }).card
const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const OPEN = 5600, SPRING = 'cubic-bezier(.2, 1.5, .4, 1)', SOFT = 'cubic-bezier(.22, .9, .24, 1)', IN = 'cubic-bezier(.6, 0, .8, .3)'

/** Two bells and a little air, made here and nowhere else. */
function chime(rare: boolean) {
  const c = new AudioContext(), out = c.createGain(), t = c.currentTime + 0.02
  out.gain.value = 0.16
  out.connect(c.destination)
  const notes = rare ? [[523.25, 0], [659.25, 0.11], [783.99, 0.22], [1174.66, 0.36]] : [[587.33, 0], [880, 0.13]]
  for (const [f, at] of notes) for (const [times, loud] of [[1, 1], [2.01, 0.28], [3.98, 0.1]]) {
    const o = c.createOscillator(), g = c.createGain()
    o.type = 'sine'
    o.frequency.value = f! * times!
    g.gain.setValueAtTime(0, t + at!)
    g.gain.linearRampToValueAtTime(loud!, t + at! + 0.012)
    g.gain.exponentialRampToValueAtTime(0.0008, t + at! + 1.5 / times!)
    o.connect(g).connect(out)
    o.start(t + at!)
    o.stop(t + at! + 1.7)
  }
  setTimeout(() => void c.close(), 3500)
}

function count(to: number) {
  const el = $('.sum em'), start = performance.now(), ms = Math.min(1100, 380 + to * 9)
  const step = (now: number) => { const p = Math.min(1, (now - start) / ms); el.textContent = String(Math.round(to * (1 - (1 - p) ** 3))); if (p < 1) requestAnimationFrame(step) }
  requestAnimationFrame(step)
}

const q = new URLSearchParams(location.search), solid = q.has('solid'), isRare = (x: Card) => x.rarity !== undefined && x.rarity < 10

/** Fills it in. */
async function fill(x: Card): Promise<void> {
  const card = $('.card'), img = $<HTMLImageElement>('.coin img'), rare = isRare(x)
  card.classList.toggle('rare', rare)
  $('.words small').textContent = x.count ? `${x.count} achievements unlocked` : rare ? `Rare achievement, ${x.rarity! < 1 ? 'under 1' : Math.round(x.rarity!)}% have it` : 'Achievement unlocked'
  $('.words b').textContent = x.name
  $('.worth').hidden = !x.points
  $('.sum em').textContent = String(x.points ?? 0)
  $('.worth small').textContent = x.points === 1 ? 'point' : 'points'
  if (x.icon) { img.src = x.icon; await img.decode().catch(() => { x.icon = undefined }) }
  await document.fonts.ready
  card.hidden = false
  $('.sum em').style.minWidth = `${$('.sum em').offsetWidth}px` // the points count up without moving anything
}

/** Where nothing can be see-through, the window is cut to the card. This is its place. */
async function fit(x: Card) { await fill(x); $('.body').style.clipPath = 'none'; for (const w of [$('.words'), $('.worth')]) w.style.opacity = '0'; const r = $('.body').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } }

/** Shows one, and is done when it is gone again. */
async function show(x: Card): Promise<void> {
  await fill(x)
  { const r = $('.body').getBoundingClientRect(); bridge?.spot({ x: r.x, y: r.y, width: r.width, height: r.height }) }
  $('.words').style.opacity = ''
  const card = $('.card'), body = $('.body'), orb = $('.orb'), coin = $('.coin'), rare = isRare(x)
  const shut = 'inset(0 calc(50% - 38px) round 38px)', open = 'inset(0 0 round 38px)', mid = `${(card.offsetWidth - 76) / 2}px 0`, calm = matchMedia('(prefers-reduced-motion: reduce)').matches
  const go = (el: Element, frames: Keyframe[], o: KeyframeAnimationOptions) => el.animate(frames, { fill: 'both', easing: SOFT, ...o })
  if (x.sound) try { chime(rare) } catch { /* no sound on this PC */ }
  const words = [$('.words small'), $('.words b'), $('.worth')]
  for (const w of words) w.style.opacity = calm ? '' : '0'
  if (calm) {
    body.style.clipPath = open
    if (x.icon) coin.style.transform = 'rotateY(180deg)'
    const all = [body, orb].map((e) => go(e, [{ opacity: 0 }, { opacity: 1, offset: 0.05 }, { opacity: 1, offset: 0.94 }, { opacity: 0 }], { duration: OPEN }))
    await all[0]!.finished
  } else {
    if (solid) {
      body.style.clipPath = open
      go(orb, [{ opacity: 0, scale: 0.2 }, { opacity: 1, scale: 1 }], { duration: 520, easing: SPRING })
      await wait(260)
    } else {
      go(orb, [{ opacity: 0, translate: mid, scale: 0.2 }, { opacity: 1, translate: mid, scale: 1 }], { duration: 520, easing: SPRING })
      go(body, [{ opacity: 0 }, { opacity: 1 }], { duration: 180, delay: 260 })
      go($('.halo'), [{ opacity: 0, scale: 0.4 }, { opacity: 0.9, scale: 1.7, offset: 0.3 }, { opacity: 0, scale: 2.1 }], { duration: 1100, delay: 120, fill: 'none' })
      document.querySelectorAll('.ring').forEach((r, i) => go(r, [{ opacity: 0.9, scale: 0.9 }, { opacity: 0, scale: 1.72 }], { duration: 720, delay: 230 + i * 170, fill: 'none' }))
      await wait(560)
      const wide = { duration: 640, easing: 'cubic-bezier(.3, 1.180, .4, 1)' }
      go(body, [{ clipPath: shut }, { clipPath: open }], wide)
      go(orb, [{ translate: mid, scale: 1 }, { translate: '0 0', scale: 1 }], wide)
    }
    words.forEach((w, i) => go(w, [{ opacity: 0, translate: '0 12px' }, { opacity: 1, translate: '0 0' }], { duration: 420, delay: 240 + i * 90 }))
    if (x.points) { $('.sum em').textContent = '0'; setTimeout(() => count(x.points!), 460) }
    if (x.icon) go(coin, [{ transform: 'rotateY(0)' }, { transform: 'rotateY(180deg)' }], { duration: 780, delay: 620, easing: 'cubic-bezier(.4, 0, .2, 1)' })
    go($('.sheen'), [{ translate: '-120%' }, { translate: '120%' }], { duration: 1000, delay: 900, easing: 'ease-in-out' })
    go($('.sum svg'), [{ rotate: '0deg', scale: 1 }, { rotate: '200deg', scale: 1.25, offset: 0.6 }, { rotate: '360deg', scale: 1 }], { duration: 1100, delay: 500 })
    if (rare) go($('.sheen'), [{ translate: '-120%' }, { translate: '120%' }], { duration: 1100, delay: 2700, easing: 'ease-in-out' })
    await wait(OPEN - 1000)
    words.forEach((w) => go(w, [{ opacity: 1 }, { opacity: 0 }], { duration: 180 }))
    await wait(solid ? 200 : 110)
    if (!solid) {
      const back = { duration: 420, easing: 'cubic-bezier(.5, 0, .2, 1)' }
      go(body, [{ clipPath: open }, { clipPath: shut }], back)
      await go(orb, [{ translate: '0 0' }, { translate: mid }], back).finished
      go(body, [{ opacity: 1 }, { opacity: 0 }], { duration: 160 })
      await go(orb, [{ opacity: 1, translate: mid, scale: 1 }, { opacity: 0, translate: mid, scale: 0.3 }], { duration: 260, easing: IN }).finished
    }
  }
  card.hidden = true
  for (const a of document.getAnimations()) a.cancel()
  for (const w of words) w.style.opacity = ''
  body.style.clipPath = coin.style.transform = $('.sum em').style.minWidth = ''
}

const look: Partial<CardLook> = JSON.parse(q.get('look') ?? '{}')
document.documentElement.dataset.theme = 'dark' // it lies over a game, so it is dark in both looks
if (look.style && look.style !== 'usual') document.documentElement.dataset.style = look.style
const own = cleanColors(look.colors)
setColors(look.theme === 'light' ? { dark: { main: own?.light?.main } } : { dark: own?.dark })
if (q.has('full')) $('.stage').dataset.full = look.place ?? 'bottom'
Object.assign(window, { show, fit })
// The window only takes the pointer while it is on the card, so that the game gets every other click.
let on = false
addEventListener('pointermove', (e) => { const now = !!(e.target as Element | null)?.closest?.('.body, .orb'); if (now !== on) bridge?.over((on = now)) })
document.documentElement.addEventListener('pointerleave', () => { if (on) bridge?.over((on = false)) })
$('.card').addEventListener('click', () => bridge?.click())
