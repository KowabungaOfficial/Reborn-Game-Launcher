// Packs the portable version out of what electron-builder made: the same program, with portable.txt next to it.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import yazl from 'yazl'

const [platform, out = 'release'] = process.argv.slice(2), win = platform === 'win32'
const from = path.join(out, win ? 'win-unpacked' : 'linux-unpacked'), top = 'Reborn Game Launcher Portable'
const { version } = JSON.parse(execFileSync(process.execPath, ['-e', "process.stdout.write(require('@electron/asar').extractFile(process.argv[1], 'package.json').toString())", path.join(from, 'resources', 'app.asar')]))
const to = path.join(out, `Reborn-Game-Launcher-${version}-${win ? 'windows-portable.zip' : 'linux-portable.tar.gz'}`)
fs.rmSync(to, { force: true })
// Notepad on older Windows needs its own line ends.
const note = fs.readFileSync('build/portable.txt', 'utf8').replace(/\r?\n/g, win ? '\r\n' : '\n')
if (win) {
  const zip = new yazl.ZipFile()
  const add = (rel) => { for (const e of fs.readdirSync(path.join(from, rel), { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) add(r); else zip.addFile(path.join(from, r), `${top}/${r}`) } }
  add('')
  zip.addBuffer(Buffer.from(note), `${top}/portable.txt`)
  zip.end()
  await new Promise((ok, no) => zip.outputStream.pipe(fs.createWriteStream(to)).on('close', ok).on('error', no))
} else {
  const work = path.join(out, 'portable')
  fs.rmSync(work, { recursive: true, force: true })
  fs.mkdirSync(work)
  fs.cpSync(from, path.join(work, top), { recursive: true })
  fs.writeFileSync(path.join(work, top, 'portable.txt'), note)
  execFileSync('tar', ['-czf', to, '-C', work, top])
  fs.rmSync(work, { recursive: true, force: true })
}
console.log(`  • portable       file=${to} size=${Math.round(fs.statSync(to).size / 1e6)} MB`)
