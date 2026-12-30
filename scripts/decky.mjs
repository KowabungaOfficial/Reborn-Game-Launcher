// Builds the plugin for Decky Loader and packs it the way Decky wants it: one folder with plugin.json in it.
import { build } from 'esbuild'
import yazl from 'yazl'
import fs from 'node:fs'
import { pipeline } from 'node:stream/promises'

const manifest = JSON.parse(fs.readFileSync('decky/plugin.json', 'utf8')), pack = JSON.parse(fs.readFileSync('decky/package.json', 'utf8'))
/** Steam has these already, and Decky puts them within reach. */
const GLOBALS = { react: 'window.SP_REACT', 'react/jsx-runtime': 'window.SP_JSX', 'react-dom': 'window.SP_REACTDOM', '@decky/ui': 'window.DFL', '@decky/manifest': JSON.stringify(manifest) }
const globals = { name: 'globals', setup(b) {
  b.onResolve({ filter: /^(react|react-dom|react\/jsx-runtime|@decky\/ui|@decky\/manifest)$/ }, (a) => ({ path: a.path, namespace: 'globals' }))
  b.onLoad({ filter: /.*/, namespace: 'globals' }, (a) => ({ contents: `module.exports = ${GLOBALS[a.path]}`, loader: 'js' }))
} }

export async function plugin(out) {
  fs.mkdirSync(out, { recursive: true })
  const r = await build({ entryPoints: ['decky/src/index.tsx'], bundle: true, format: 'esm', platform: 'browser', target: 'chrome109', jsx: 'automatic', charset: 'utf8', write: false, plugins: [globals], logLevel: 'warning' })
  const zip = new yazl.ZipFile(), root = 'reborn-game-launcher', o = { mtime: new Date('2026-01-01T12:00:00Z'), mode: 0o100644 }
  zip.addBuffer(Buffer.from(r.outputFiles[0].contents), `${root}/dist/index.js`, o)
  for (const f of ['main.py', 'plugin.json', 'package.json']) zip.addBuffer(fs.readFileSync(`decky/${f}`), `${root}/${f}`, o)
  zip.addBuffer(fs.readFileSync('LICENSE'), `${root}/LICENSE`, o)
  zip.end()
  await pipeline(zip.outputStream, fs.createWriteStream(`${out}/plugin.zip`))
  fs.writeFileSync(`${out}/version.json`, JSON.stringify({ version: pack.version }))
}
