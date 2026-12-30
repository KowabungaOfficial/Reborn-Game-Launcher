import '@fontsource/geist/400.css'
import '@fontsource/geist/500.css'
import '@fontsource/geist/600.css'
import './style.css'

const q = new URLSearchParams(location.search)
document.documentElement.dataset.theme = q.get('theme') === 'light' ? 'light' : 'dark'
document.getElementById('from')!.textContent = q.get('from')
document.getElementById('to')!.textContent = q.get('to')
