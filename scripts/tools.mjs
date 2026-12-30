// Fetches the helper programs that ship with Reborn Game Launcher, and checks them against published checksums.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'

const RCLONE = '1.76.1'
const SEVEN = '26.03'
const KOFFI = '3.6.0' // calls functions of Windows and of SDL
const SDL = '3.4.22' // reads controllers. For Linux it is in native/, built by scripts/sdl.sh
const PADS = 'ad9777100860e892d4970b7061e0efddd08f9f8a' // the state of SDL_GameControllerDB, the list of controllers
// Downloads from Epic, GOG and Amazon. Programs of their own (GPL-3), only started by the launcher.
const SHOPS = [
  { name: 'legendary', base: 'https://github.com/legendary-gl/legendary/releases/download/0.21.1/', win32: 'legendary_windows_x64.exe', linux: 'legendary_linux_x64' },
  { name: 'gogdl', base: 'https://github.com/Heroic-Games-Launcher/heroic-gogdl/releases/download/v1.4.1/', win32: 'gogdl_windows_x86_64.exe', linux: 'gogdl_linux_x86_64' },
  { name: 'nile', base: 'https://github.com/imLinguin/nile/releases/download/v1.2.0/', win32: 'nile_windows_x86_64.exe', linux: 'nile_linux_x86_64' },
]
const want = process.argv.slice(2).length ? process.argv.slice(2) : [process.platform]
const dl = path.resolve('vendor/.download')
fs.mkdirSync(dl, { recursive: true })

async function get(url, name = path.basename(url)) {
  const f = path.join(dl, name)
  if (!fs.existsSync(f)) {
    const r = await fetch(url)
    if (!r.ok) throw new Error(`${url}: ${r.status}`)
    fs.writeFileSync(f, Buffer.from(await r.arrayBuffer()))
  }
  return f
}
const sha = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex')
const pinned = JSON.parse(fs.readFileSync('scripts/tools.json', 'utf8'))
function check(f) {
  const n = path.basename(f)
  if (pinned[n] !== sha(f)) throw new Error(`${n} has an unexpected checksum: ${sha(f)}`)
}

const hostSeven = async () => {
  if (process.platform === 'win32') {
    const small = await get(`https://github.com/ip7z/7zip/releases/download/${SEVEN}/7zr.exe`)
    check(small)
    return small
  }
  await sevenLinux()
  return path.resolve('vendor/linux/7zip/7zz')
}
async function sevenLinux() {
  const out = 'vendor/linux/7zip'
  if (fs.existsSync(`${out}/7zz`)) return
  const f = await get(`https://github.com/ip7z/7zip/releases/download/${SEVEN}/7z${SEVEN.replace('.', '')}-linux-x64.tar.xz`)
  check(f)
  fs.mkdirSync(out, { recursive: true })
  execFileSync('tar', ['-xf', f, '-C', out, '7zz', 'License.txt'])
}

for (const p of want) {
  const win = p === 'win32'
  const rdir = `vendor/${p}/rclone`
  const bin = win ? 'rclone.exe' : 'rclone'
  const seven = await hostSeven()
  if (!fs.existsSync(`${rdir}/${bin}`)) {
    const f = await get(`https://github.com/rclone/rclone/releases/download/v${RCLONE}/rclone-v${RCLONE}-${win ? 'windows' : 'linux'}-amd64.zip`)
    check(f)
    fs.mkdirSync(rdir, { recursive: true })
    execFileSync(seven, ['e', '-y', '-bso0', `-o${rdir}`, f, `rclone-*/${bin}`, '-r'])
    if (!win) fs.chmodSync(`${rdir}/${bin}`, 0o755)
  }
  if (win) {
    const out = 'vendor/win32/7zip'
    if (!fs.existsSync(`${out}/7z.exe`)) {
      const f = await get(`https://github.com/ip7z/7zip/releases/download/${SEVEN}/7z${SEVEN.replace('.', '')}-x64.exe`)
      check(f)
      fs.mkdirSync(out, { recursive: true })
      execFileSync(seven, ['e', '-y', '-bso0', `-o${out}`, f, '7z.exe', '7z.dll', 'License.txt'])
    }
  } else await sevenLinux()
  if (!fs.existsSync(`vendor/${p}/koffi/koffi.node`)) {
    const n = `koffi-${p}-x64`, f = await get(`https://registry.npmjs.org/@koromix/${n}/-/${n}-${KOFFI}.tgz`, `koromix-${n}-${KOFFI}.tgz`)
    check(f)
    fs.mkdirSync(`vendor/${p}/koffi`, { recursive: true })
    const tar = path.join(dl, 'koffi.tar')
    fs.writeFileSync(tar, gunzipSync(fs.readFileSync(f)))
    execFileSync(seven, ['e', '-y', '-bso0', `-ovendor/${p}/koffi`, tar, `package/${p}_x64/koffi.node`])
    fs.copyFileSync('build/licenses/koffi.txt', `vendor/${p}/koffi/License.txt`)
  }
  const sdir = `vendor/${p}/sdl`, lib = win ? 'SDL3.dll' : 'libSDL3.so.0'
  if (!fs.existsSync(`${sdir}/${lib}`) || !fs.existsSync(`${sdir}/controllers.txt`)) {
    fs.mkdirSync(sdir, { recursive: true })
    if (win) {
      const f = await get(`https://github.com/libsdl-org/SDL/releases/download/release-${SDL}/SDL3-${SDL}-win32-x64.zip`)
      check(f)
      execFileSync(seven, ['e', '-y', '-bso0', `-o${sdir}`, f, lib])
    } else fs.copyFileSync(`native/${lib}`, `${sdir}/${lib}`)
    const db = await get(`https://raw.githubusercontent.com/mdqinc/SDL_GameControllerDB/${PADS}/gamecontrollerdb.txt`)
    check(db)
    fs.copyFileSync(db, `${sdir}/controllers.txt`)
    fs.copyFileSync('build/licenses/sdl.txt', `${sdir}/License.txt`)
  }
  for (const s of SHOPS) {
    const out = `vendor/${p}/${s.name}`, to = `${out}/${s.name}${win ? '.exe' : ''}`
    if (fs.existsSync(to)) continue
    const f = await get(s.base + s[p])
    check(f)
    fs.mkdirSync(out, { recursive: true })
    fs.copyFileSync(f, to)
    if (!win) fs.chmodSync(to, 0o755)
    fs.copyFileSync(`build/licenses/${s.name}.txt`, `${out}/License.txt`)
  }
  console.log(`Tools for ${p} are ready.`)
}
