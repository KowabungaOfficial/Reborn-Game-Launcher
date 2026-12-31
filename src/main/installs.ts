import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Game, InstallItem, InstallState, ProtonBuild } from '../shared/types'
import { errorText, normTitle, slugify } from '../shared/util'
import { ARCHIVE, mountDisc, PasswordNeeded, rankSetups, type SevenZip, walkFiles } from './archives'
import { cleanEnv, powershellPath, type Env } from './env'
import { findExes } from './exes'
import { exists, isDir, isFile, list, subdirs } from './fsx'
import { preparePrefix, runInPrefix } from './parts'
import { prefixEnv } from './prefix'
import { prefixRoot, type Protons } from './proton'
import { both, uninstallEntries } from './stores/windows'

interface Entry { key: string; title: string; dir: string }

export interface InstallHost {
  env: Env
  dir: string
  seven: SevenZip
  protons: Protons | null
  game(id: string): Game | undefined
  /** Adds the finished game to the library and returns its id. */
  add(g: { title: string; dir: string; exe: string; prefix?: string; proton?: string }): Promise<string>
  /** Linux: installs what the game needs and its setup didn't bring. */
  ready?(id: string, note: (s: string) => void): Promise<void>
  /** The Proton choice that new games start with. */
  defaultProton(): string
  changed(): void
}

/** "setup_the_example_game_1.2.3_(64bit)_(12345).exe" becomes "The Example Game". */
export function titleFromSetup(file: string): string {
  let t = path.basename(file).replace(/(\.part0*1)?\.(exe|msi|sh|zip|7z|rar|iso|img|tar|tgz|gz|xz|bz2|zst|001|cab)$/i, '').replace(/\.(tar|7z|zip)$/i, '')
  t = t.replace(/^(setup|install(er)?|gog)[_\-. ]+/i, '').replace(/[\[(][^\])]*[\])]/g, ' ').replace(/[_.]+/g, ' ')
  t = t.replace(/\s+v?\d+(\s\d+)+\w*.*$/i, '').replace(/\s+(v\d+|build \d+|gog|win(dows)?|x64|x86|64bit|setup|installer)\b.*$/i, '').replace(/\s+/g, ' ').trim()
  if (/^(setup|install|installer|autorun|)$/i.test(t)) t = path.basename(path.dirname(file))
  return t === t.toLowerCase() ? t.replace(/(^|\s)(\p{L})/gu, (_, a, b) => a + b.toUpperCase()) : t
}

/** Runs setup programs one after another, from files, archives and disc images. */
export class Installs {
  items: (InstallItem & { password?: string; prefix?: string; proton?: string })[] = []
  busy = false
  private stop = new Map<string, AbortController>()
  private drives: { letter: string; path: string }[] = []

  constructor(private h: InstallHost) {}

  view(): InstallState | undefined {
    if (!this.items.length) return undefined
    return { busy: this.busy, drives: this.drives, items: this.items.map(({ password: _p, ...i }) => i) }
  }
  private get(id: string) { const i = this.items.find((x) => x.id === id); if (!i) throw new Error('That installer is no longer in the list.'); return i }

  async add(files: string[]) {
    if (!this.items.length) this.drives = this.h.env.platform === 'linux' ? await linuxDrives(this.h.env) : []
    const fresh: InstallItem[] = []
    for (const file of files) {
      if (this.items.some((i) => i.file === file && i.status !== 'done')) continue
      const archive = ARCHIVE.test(file)
      const item: InstallItem = { id: randomBytes(4).toString('hex'), file, title: titleFromSetup(file), kind: archive ? 'archive' : 'setup', setups: [], status: archive ? 'reading' : 'ready' }
      // "Example Game Soundtrack DLC" right after "Example Game" is probably an add-on.
      const parent = this.items.find((x) => !x.into && normTitle(item.title) !== normTitle(x.title) && normTitle(item.title).startsWith(normTitle(x.title)) && normTitle(x.title).length > 3)
      if (parent) item.into = parent.id
      this.items.push(item)
      if (archive) fresh.push(item)
    }
    this.h.changed()
    for (const i of fresh) await this.read(i.id)
  }

  private async read(id: string) {
    const i = this.get(id)
    i.status = 'reading'
    i.message = undefined
    this.h.changed()
    try {
      const files = await this.h.seven.files(i.file, i.password)
      i.setups = rankSetups(files)
      i.setup = i.setups.find((s) => s.likely)?.path
      i.portable = !i.setups.some((s) => /setup|install|autorun|\.msi$/i.test(path.posix.basename(s.path))) && i.setups.length > 0
      // A disc image inside an archive is opened when its turn comes.
      if (!i.setups.length && !files.some((f) => ARCHIVE.test(f.path))) throw new Error('There is no program in this file.')
      i.status = 'ready'
      if (!i.setups.length) i.message = 'Holds another archive or disc image. It is opened when its turn comes.'
    } catch (e) {
      i.status = e instanceof PasswordNeeded ? 'password' : 'failed'
      i.message = e instanceof PasswordNeeded ? (i.password ? 'That password didn’t work.' : undefined) : errorText(e)
    }
    this.h.changed()
  }

  async change(id: string, p: { title?: string; into?: string | null; setup?: string; password?: string; portable?: boolean; remove?: boolean; move?: -1 | 1 }) {
    const i = this.get(id)
    const at = this.items.indexOf(i)
    if (p.remove) { this.stop.get(id)?.abort(); this.items.splice(at, 1); for (const x of this.items) if (x.into === id) x.into = undefined } else if (p.move && this.items[at + p.move]) { this.items.splice(at, 1); this.items.splice(at + p.move, 0, i) }
    if (p.title !== undefined) i.title = p.title
    if (p.into !== undefined) i.into = p.into ?? undefined
    if (p.setup !== undefined) i.setup = p.setup
    if (p.portable !== undefined) i.portable = p.portable
    this.h.changed()
    if (p.password !== undefined) { i.password = p.password; await this.read(id) }
  }

  async start(proton?: string) {
    if (this.busy) return
    this.busy = true
    for (const i of this.items) if (i.status === 'ready') i.status = 'waiting'
    this.h.changed()
    try {
      for (let i; (i = this.items.find((x) => x.status === 'waiting')); ) {
        const ac = new AbortController()
        this.stop.set(i.id, ac)
        try { await this.one(i, proton, ac.signal) } catch (e) { i.status = 'failed'; i.message = errorText(e) } finally { this.stop.delete(i.id); this.h.changed() }
      }
    } finally { this.busy = false; this.h.changed() }
  }

  /** Stops waiting for a setup that hangs, and goes on with the next one. */
  skip(id: string) { this.stop.get(id)?.abort() }

  private async one(i: (typeof this.items)[number], choice: string | undefined, signal: AbortSignal) {
    const linux = this.h.env.platform === 'linux'
    const say = (status: InstallItem['status'], message?: string) => { i.status = status; i.message = message; this.h.changed() }
    const parentItem = i.into ? this.items.find((x) => x.id === i.into) : undefined
    const parentGame = i.into && !parentItem ? this.h.game(i.into) : undefined
    let cleanup: (() => Promise<void>)[] = []
    try {
      let setup = i.file
      if (i.kind === 'archive') {
        const opened = await this.open(i, say, signal, cleanup)
        if (i.portable) return await this.unpackedGame(i, opened, say)
        if (!i.setup) return say('failed', 'Choose the setup program first.')
        setup = path.join(opened, ...i.setup.split('/'))
      }
      if (!(await isFile(setup))) throw new Error('The setup program is gone.')

      const native = linux && /\.sh$/i.test(setup)
      let build: ProtonBuild | null = null
      let env = this.h.env
      let before: Entry[] = []
      if (linux && !native) {
        i.proton = parentItem?.proton ?? parentGame?.proton ?? choice ?? this.h.defaultProton()
        say('running', 'Getting Proton ready…')
        build = await this.h.protons!.pick(i.proton)
        i.prefix = parentItem?.prefix ?? parentGame?.winePrefix ?? path.join(this.h.dir, 'prefixes', `${slugify(i.title)}-${createHash('sha256').update(i.id).digest('hex').slice(0, 6)}`)
        await preparePrefix(this.h.protons!, build, i.prefix)
        const root = await prefixRoot(i.prefix)
        if (!root) throw new Error(`${build.name} could not set up a Windows environment.`)
        await mapDrives(root, this.drives)
        env = await prefixEnv(this.h.env, root)
      }
      before = native ? [] : await inventory(env)
      const gogDir = path.join(this.h.env.home, 'GOG Games')
      const nativeBefore = new Set(await subdirs(gogDir))
      say('running', 'Follow the setup window. The next one starts when this one is closed.')
      const code = await this.runSetup(setup, build, i.prefix, native, signal)
      if (signal.aborted) return say('failed', 'Skipped.')
      if (i.into) { i.gameId = parentItem?.gameId ?? parentGame?.id; return say('done', code === 0 ? undefined : 'The setup closed early. Check that the add-on is there.') }

      let dir: string | undefined
      if (native) dir = (await subdirs(gogDir)).find((d) => !nativeBefore.has(d))
      else {
        const after = await inventory(linux ? await prefixEnv(this.h.env, (await prefixRoot(i.prefix))!) : env)
        const old = new Map(before.map((e) => [e.key, e.dir]))
        const news = after.filter((e) => old.get(e.key) !== e.dir && !/redist|runtime|directx|\.net|physx|webview/i.test(e.title))
        const same = (e: Entry) => (normTitle(e.title).includes(normTitle(i.title)) || normTitle(i.title).includes(normTitle(e.title)) ? 0 : 1)
        news.sort((a, b) => same(a) - same(b))
        dir = news[0]?.dir
        if (news[0]?.title && same(news[0]) === 0) i.title = news[0].title.replace(/\s+(version\s+)?v?\d+(\.\d+)+.*$/i, '')
      }
      if (!dir) return say('pick', code === 0 ? 'Where did it install? Pick the game’s folder.' : 'The setup closed without finishing. If it did install, pick the game’s folder.')
      await this.found(i, dir, say)
    } finally { for (const c of cleanup.reverse()) await c().catch(() => {}) }
  }

  /** Makes the contents of an archive or disc image reachable, opening nested ones too. */
  private async open(i: (typeof this.items)[number], say: (s: InstallItem['status'], m?: string) => void, signal: AbortSignal, cleanup: (() => Promise<void>)[]): Promise<string> {
    let file = i.file
    for (let depth = 0; depth < 4; depth++) {
      say('unpacking', 'Opening…')
      let dir: string
      const disc = i.portable ? null : await mountDisc(file, this.h.env)
      if (disc) { dir = disc.dir; cleanup.push(disc.release) } else {
        dir = path.join(await this.room(file), `.rgl-unpack-${randomBytes(4).toString('hex')}`)
        cleanup.push(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }))
        let shown = -1
        await this.h.seven.unpack(file, dir, i.password, (n) => { const p = Math.floor(n * 100); if (p !== shown) { shown = p; say('unpacking', `Unpacking… ${p}%`) } }, signal)
      }
      const files = await walkFiles(dir)
      const setups = rankSetups(files)
      if (setups.length) {
        if (!i.setup || !(await isFile(path.join(dir, ...i.setup.split('/'))))) { i.setups = setups; i.setup = setups[0]!.path }
        return dir
      }
      const inner = files.filter((f) => ARCHIVE.test(f.path)).sort((a, b) => b.size - a.size)[0]
      if (!inner) break
      file = path.join(dir, ...inner.path.split('/'))
    }
    throw new Error('There is no program in this file.')
  }

  /** Unpack next to the archive when there is room, otherwise in the launcher's own folder. */
  private async room(file: string): Promise<string> {
    const need = (await fs.stat(file)).size * 1.5
    const tmp = path.join(this.h.dir, 'tmp')
    await fs.mkdir(tmp, { recursive: true })
    for (const d of [path.dirname(file), tmp]) {
      const s = await fs.statfs(d).catch(() => null)
      if (s && s.bavail * s.bsize > need && (await fs.access(d, fs.constants.W_OK).then(() => true, () => false))) return d
    }
    throw new Error('There isn’t enough free space to unpack this.')
  }

  private async unpackedGame(i: InstallItem, from: string, say: (s: InstallItem['status'], m?: string) => void) {
    // One folder inside the archive is the game's own folder; use what is in it.
    const top = (await list(from)).filter((e) => !e.name.startsWith('.'))
    const src = top.length === 1 && top[0]!.isDirectory() ? path.join(from, top[0]!.name) : from
    const base = path.join(this.h.env.home, 'Games')
    await fs.mkdir(base, { recursive: true })
    let dest = path.join(base, i.title.replace(/[\\/:*?"<>|]/g, '').trim() || 'Game')
    for (let n = 2; await exists(dest); n++) dest = path.join(base, `${i.title.replace(/[\\/:*?"<>|]/g, '').trim() || 'Game'} (${n})`)
    say('unpacking', 'Moving it into place…')
    await fs.rename(src, dest).catch(() => fs.cp(src, dest, { recursive: true }))
    await this.found(i, dest, say)
  }

  private async found(i: InstallItem, dir: string, say: (s: InstallItem['status'], m?: string) => void) {
    i.dir = dir
    i.exes = await findExes(dir, i.title, this.h.env.platform)
    say('pick', i.exes.length ? undefined : 'No program was found there. Pick another folder.')
  }

  async pickDir(id: string, dir: string) { const i = this.get(id); await this.found(i, dir, (s, m) => { i.status = s; i.message = m; this.h.changed() }) }

  async pick(id: string, exe: string) {
    const i = this.get(id)
    if (!i.dir) throw new Error('Pick the game’s folder first.')
    i.exe = exe
    i.gameId = await this.h.add({ title: i.title, dir: i.dir, exe, prefix: i.prefix, proton: i.proton === this.h.defaultProton() ? undefined : i.proton })
    i.status = 'done'
    i.message = undefined
    this.h.changed()
    // Another setup may run meanwhile, but in an environment of its own.
    if (this.h.ready) await this.h.ready(i.gameId, (note) => { i.message = `${note}…`; this.h.changed() }).catch(() => {})
    i.message = undefined
    this.h.changed()
  }

  /** Closes the list. Setups that are still waiting are dropped. */
  finish() {
    if (this.busy) throw new Error('A setup is still running.')
    this.items = []
    this.h.changed()
  }

  private runSetup(setup: string, build: ProtonBuild | null, prefix: string | undefined, native: boolean, signal: AbortSignal): Promise<number> {
    const aborted = new Promise<number>((ok) => signal.addEventListener('abort', () => ok(1), { once: true }))
    const cwd = path.dirname(setup)
    let job: Promise<number>
    if (native) {
      job = new Promise((ok, no) => {
        const p = spawn('sh', [setup], { cwd, env: cleanEnv(), stdio: 'ignore' })
        p.once('error', no)
        p.once('exit', (c) => ok(c ?? 1))
      })
    } else if (build) job = runInPrefix(this.h.protons!, build, prefix!, setup, [], cwd)
    else {
      // Through the Windows shell, so it can ask for administrator rights, and wait for everything it starts.
      const q = (s: string) => `'${s.replace(/'/g, "''")}'`
      const what = /\.msi$/i.test(setup) ? `-FilePath msiexec.exe -ArgumentList '/i',${q(`"${setup}"`)}` : `-FilePath ${q(setup)}`
      const script = `try { $p = Start-Process ${what} -WorkingDirectory ${q(cwd)} -Wait -PassThru -ErrorAction Stop; exit $p.ExitCode } catch { exit 1223 }`
      job = new Promise((ok, no) => {
        const p = spawn(powershellPath(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, stdio: 'ignore' })
        p.once('error', no)
        p.once('exit', (c) => ok(c ?? 1))
      })
    }
    return Promise.race([job, aborted])
  }
}

/** Everything that says "I'm installed here", to see what a setup added. */
export async function inventory(env: Env): Promise<Entry[]> {
  const out: Entry[] = []
  for (const { name, values: v } of await both(env, 'GOG.com\\Games')) if (v.path && v.gamename) out.push({ key: `gog:${name}`, title: v.gamename, dir: env.local(v.path) })
  for (const { name, values: v } of await uninstallEntries(env)) {
    const from = v.installlocation || /^"?([a-z]:\\[^"]*?)\\[^\\"]+\.(exe|ico)/i.exec(v.uninstallstring || v.displayicon || '')?.[1]
    if (from && !/^[a-z]:\\windows/i.test(from)) out.push({ key: `un:${name}`, title: v.displayname || name, dir: env.local(from.replace(/^"|"$/g, '')) })
  }
  const real: Entry[] = []
  for (const e of out) if (await isDir(e.dir)) real.push({ ...e, dir: e.dir.replace(/(.)[\\/]+$/, '$1') })
  return real
}

/** The person's Games folder and other disks, to be offered as drive letters inside setup programs. */
export async function linuxDrives(env: Env): Promise<{ letter: string; path: string }[]> {
  const games = path.join(env.home, 'Games')
  await fs.mkdir(games, { recursive: true }).catch(() => {})
  const mounts = (await fs.readFile('/proc/mounts', 'utf8').catch(() => '')).split('\n').map((l) => l.split(' ')[1]?.replace(/\\040/g, ' ')).filter((m): m is string => !!m && /^\/(mnt|media|run\/media)\/.+/.test(m))
  const letters = 'DEFGHIJKLMNOPQR'.split('') // S: and up are used by Proton itself
  return [games, ...new Set(mounts)].slice(0, letters.length).map((p, n) => ({ letter: letters[n]!, path: p }))
}

export async function mapDrives(root: string, drives: { letter: string; path: string }[]) {
  const dos = path.join(root, 'dosdevices')
  await fs.mkdir(dos, { recursive: true })
  for (const d of drives) {
    const link = path.join(dos, `${d.letter.toLowerCase()}:`)
    if (!(await fs.lstat(link).then(() => true, () => false))) await fs.symlink(d.path, link).catch(() => {})
  }
}

