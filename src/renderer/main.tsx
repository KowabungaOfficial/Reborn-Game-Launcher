import '@fontsource/geist/400.css'
import '@fontsource/geist/500.css'
import '@fontsource/geist/600.css'
import './style.css'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { OVER } from './lib'

document.documentElement.toggleAttribute('data-over', OVER)
document.documentElement.toggleAttribute('data-solid', OVER && new URLSearchParams(location.search).has('solid'))

createRoot(document.getElementById('root')!).render(<App />)
