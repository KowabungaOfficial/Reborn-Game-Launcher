/**
 * The edge of a sheet of glass bends what lies behind it. Chromium can do that with a filter that moves every point by what a picture says;
 * this draws the picture for each sheet, in its own size.
 */
const SHEETS = '.bar-start, .bar > .tools, .bar-end, .window-hints'
const NS = 'http://www.w3.org/2000/svg'

/** Red moves to the side, green up and down, and the middle value leaves a point where it is. */
function map(w: number, h: number, r: number, deep: number): string {
  const c = document.createElement('canvas'), g = c.getContext('2d')!, d = g.createImageData((c.width = w), (c.height = h))
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    // How far it is to the edge of the rounded shape, and which way.
    const px = x + .5 - w / 2, py = y + .5 - h / 2, qx = Math.abs(px) - (w / 2 - r), qy = Math.abs(py) - (h / 2 - r), corner = qx > 0 && qy > 0, far = corner ? r - Math.hypot(qx, qy) : r - Math.max(qx, qy)
    let nx = 0, ny = 0
    if (corner) { const l = Math.hypot(qx, qy) || 1; nx = (qx / l) * Math.sign(px); ny = (qy / l) * Math.sign(py) } else if (qx > qy) nx = Math.sign(px); else ny = Math.sign(py)
    const t = Math.min(1, Math.max(0, 1 - far / deep)), m = 1 - Math.sqrt(1 - t * t), i = (y * w + x) * 4
    d.data[i] = 128 - 127 * nx * m; d.data[i + 1] = 128 - 127 * ny * m; d.data[i + 2] = 128; d.data[i + 3] = 255
  }
  g.putImageData(d, 0, 0)
  return c.toDataURL()
}

/** Gives every sheet its filter, and keeps up with their sizes. Returns how to stop. */
export function bend(): () => void {
  const root = document.createElementNS(NS, 'svg')
  root.setAttribute('width', '0'); root.setAttribute('height', '0'); root.style.position = 'absolute'; root.setAttribute('aria-hidden', 'true')
  document.body.append(root)
  const filters = new Map<Element, { f: SVGFilterElement; w: number; h: number }>()
  let n = 0
  const size = (e: HTMLElement) => {
    const w = Math.round(e.offsetWidth), h = Math.round(e.offsetHeight), had = filters.get(e)
    if (w < 40 || h < 20 || w * h > 400_000 || (had?.w === w && had.h === h)) return
    const f = had?.f ?? root.appendChild(document.createElementNS(NS, 'filter'))
    if (!had) f.id = `lens${n++}`
    for (const [k, v] of Object.entries({ x: 0, y: 0, width: w, height: h, filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' })) f.setAttribute(k, String(v))
    const img = document.createElementNS(NS, 'feImage'), move = document.createElementNS(NS, 'feDisplacementMap'), deep = Math.min(h / 2, 20)
    for (const [k, v] of Object.entries({ href: map(w, h, Math.min(h / 2, 30), deep), x: 0, y: 0, width: w, height: h, result: 'm', preserveAspectRatio: 'none' })) img.setAttribute(k, String(v))
    for (const [k, v] of Object.entries({ in: 'SourceGraphic', in2: 'm', scale: 74, xChannelSelector: 'R', yChannelSelector: 'G' })) move.setAttribute(k, String(v))
    f.replaceChildren(img, move)
    e.style.setProperty('--lens', `url(#${f.id})`)
    filters.set(e, { f, w, h })
  }
  const sizes = new ResizeObserver((all) => { for (const x of all) size(x.target as HTMLElement) })
  const look = () => {
    for (const [e, x] of filters) if (!e.isConnected) { x.f.remove(); filters.delete(e); sizes.unobserve(e) }
    for (const e of document.querySelectorAll<HTMLElement>(SHEETS)) if (!filters.has(e)) sizes.observe(e)
  }
  look()
  let soon = 0
  const pages = new MutationObserver(() => { cancelAnimationFrame(soon); soon = requestAnimationFrame(look) })
  pages.observe(document.getElementById('root')!, { childList: true, subtree: true })
  return () => { pages.disconnect(); sizes.disconnect(); cancelAnimationFrame(soon); for (const e of filters.keys()) (e as HTMLElement).style.removeProperty('--lens'); root.remove() }
}
