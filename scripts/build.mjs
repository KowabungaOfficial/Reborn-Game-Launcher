import { build } from 'esbuild'
import { build as vite } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import { plugin } from './decky.mjs'

// Keys of the launcher's own, for people who build it with some. Without the file everybody uses a key of their own.
const keys = fs.existsSync('keys.json') ? JSON.stringify(JSON.parse(fs.readFileSync('keys.json', 'utf8'))) : 'undefined'
const common = { define: { __KEYS__: keys }, bundle: true, platform: 'node', target: 'node22', format: 'cjs', external: ['electron', 'original-fs', 'node:sqlite'], logLevel: 'warning', minify: false }
fs.rmSync('dist', { recursive: true, force: true })
await build({ ...common, entryPoints: ['src/main/start.ts'], outfile: 'dist/main/index.cjs' })
await build({ ...common, entryPoints: ['src/main/saves/manifest-worker.ts'], outfile: 'dist/main/manifest-worker.cjs' })
await build({ ...common, entryPoints: ['src/main/retro/hash-worker.ts'], outfile: 'dist/main/hash-worker.cjs' })
await build({ ...common, entryPoints: ['src/main/pads-worker.ts'], outfile: 'dist/main/pads-worker.cjs' })
fs.copyFileSync('src/main/retro/rahash.wasm', 'dist/main/rahash.wasm')
await build({ ...common, entryPoints: ['src/preload/index.ts'], outfile: 'dist/main/preload.cjs' })
await build({ ...common, entryPoints: ['src/preload/card.ts'], outfile: 'dist/main/card-preload.cjs' })
await vite({ root: 'src/renderer', base: './', plugins: [react()], logLevel: 'warn', build: { outDir: '../../dist/renderer', emptyOutDir: true, target: 'chrome140', chunkSizeWarningLimit: 2000, rollupOptions: { input: { index: 'src/renderer/index.html', finish: 'src/renderer/finish.html', card: 'src/renderer/card.html' } } } })
for (const f of ['icon.png', 'steam-cover.jpg', 'steam-hero.jpg']) fs.copyFileSync(`build/${f}`, `dist/renderer/${f}`)
await plugin('dist/decky')
