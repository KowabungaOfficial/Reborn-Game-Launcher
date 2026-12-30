import { palette, type Colors, type Look } from '../shared/colors'

type All = Partial<Record<Look, Colors>> | undefined
const sheet = new CSSStyleSheet()
document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
let saved: All, trying: All, tries = false

const block = (where: string, look: Look, c: All) => { const p = palette(look, c?.[look]); return p ? `${where} { ${Object.entries(p).map(([k, v]) => `${k}: ${v};`).join(' ')} }` : '' }
function paint() {
  const c = tries ? trying : saved
  // The big view and the keys on the screen are dark in both looks.
  sheet.replaceSync(`${block(":root:root:not([data-theme='light'])", 'dark', c)}\n${block(":root:root[data-theme='light']", 'light', c)}\n${block('.tv.tv, .screen-keys.screen-keys', 'dark', c)}`)
}
export function setColors(c: All) { if (JSON.stringify(c) === JSON.stringify(saved) && !tries) return; saved = c; paint() }
/** Shows colors that aren't kept yet, while someone moves a slider. */
export function tryColors(c: All) { trying = c; tries = true; paint() }
export function endTry() { tries = false; paint() }
