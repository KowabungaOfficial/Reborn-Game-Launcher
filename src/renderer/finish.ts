import '@fontsource/geist/400.css'
import '@fontsource/geist/500.css'
import '@fontsource/geist/600.css'
import './style.css'
import { cleanColors } from '../shared/colors'
import { setColors } from './colors'

const q = new URLSearchParams(location.search)
document.documentElement.dataset.theme = q.get('theme') === 'light' ? 'light' : 'dark'
try { setColors(cleanColors(JSON.parse(q.get('colors') ?? '{}'))) } catch { /* the usual ones */ }
document.getElementById('from')!.textContent = q.get('from')
document.getElementById('to')!.textContent = q.get('to')
