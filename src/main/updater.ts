import { spawn } from 'node:child_process'
import path from 'node:path'
import { REPO } from '../shared/app'
import type { UpdateView } from '../shared/types'
import { errorText } from '../shared/util'
import type { SevenZip } from './archives'
import { cleanEnv, run } from './env'
import { type Change, changesSince, compareVersions, type Release, type Releases } from './releases'
import { asarVersion, copyTree, raw, swapIn, there, waitForFile, workDir, type Job } from './swap'

/** windows: installed with the setup. appimage: one file. folder: unpacked from the tar.gz. */
export type Kind = 'windows' | 'appimage' | 'folder'

const FILE: Record<Kind, { name: (v: string) => string; match: RegExp }> = {
  windows: { name: (v) => `Reborn-Game-Launcher-Setup-${v}.exe`, match: /^Reborn-Game-Launcher-Setup-\d[\d.]*\.exe$/ },
  appimage: { name: (v) => `Reborn-Game-Launcher-${v}-linux.AppImage`, match: /^Reborn-Game-Launcher-\d[\d.]*-linux\.AppImage$/ },
  folder: { name: (v) => `Reborn-Game-Launcher-${v}-linux.tar.gz`, match: /^Reborn-Game-Launcher-\d[\d.]*-linux\.tar\.gz$/ },
}
const GB = 1024 ** 3

export interface UpdaterOptions {
  current: string
  kind: Kind
  /** Everything stays in the launcher's own folder, so an update never uses the setup. */
  portable?: boolean
  /** For downloads that can't go next to the launcher. */
  dir: string
  /** The folder and the program of the running launcher. */
  appDir: string
  exe: string
  releases: Releases
  seven: SevenZip
  changed(): void
  quit(): Promise<void>
  open(url: string): void
  /** Install without asking, as long as nothing would be interrupted. */
  auto?(): boolean
  /** An update that nobody was asked about begins to put itself in place: what to tell afterwards. */
  silently?(changes: Change[]): Promise<void>
  /** Where the window is, so the new version opens in the same place. */
  look(): Pick<Job, 'bounds' | 'dark' | 'colors'>
}

/**
 * New versions of Reborn Game Launcher. A moment after the start it looks on GitHub, and when there is something newer it asks:
 * 1.0.0 --> 1.0.1, Yes, No, Never Show Again, with what every version since the installed one has brought.
 * Whoever wants that gets updates without the question.
 *
 * The launcher does all of it itself, in its own window: it downloads the release, checks it, unpacks it next to the
 * running version, swaps the two, and opens again where it was. No setup program runs. If the swap fails, the old version
 * is put back and opens again.
 */
export class Updater {
  view: UpdateView
  private release: Release | null = null
  private stop: AbortController | null = null
  private turn = 0
  private tidying: Promise<void> = Promise.resolve()

  constructor(private o: UpdaterOptions) { this.view = { current: o.current, status: 'idle' } }
  private set(p: Partial<UpdateView>) { this.view = { ...this.view, ...p }; this.o.changed() }
  get busy() { return ['downloading', 'unpacking', 'restarting'].includes(this.view.status) }

  /** `ask`: show the question when there is something new. */
  async check(ask: boolean, soft = false): Promise<boolean> {
    if (this.busy) return true
    const turn = ++this.turn, late = () => turn !== this.turn || this.busy // a newer check, or the update itself, has taken over
    this.set({ status: 'checking', error: undefined })
    try {
      const f = FILE[this.o.kind]
      const r = await this.o.releases.newest(REPO, f.name, f.match, true)
      // Installed by a package manager: that is what has to update it.
      const manual = (this.o.kind === 'folder' || !!this.o.portable) && !(await this.writable())
      if (late()) return true
      if (r && compareVersions(r.version, this.o.current) > 0) {
        const auto = ask && !manual && !!this.o.auto?.()
        this.release = r
        // Somebody who said No isn't asked about the same version again until the next start.
        this.set({ status: 'available', version: r.version, changes: changesSince(r, this.o.current), size: r.size, page: r.page, asking: ask && !(auto || (soft && this.said === r.version)), manual })
        if (auto) void this.install(true)
      } else this.set({ status: 'current', asking: false })
      return true
    } catch { if (late()) return true; this.set({ status: 'failed', error: 'GitHub couldn’t be reached. Check your internet connection.', asking: false }); return false }
  }

  /** At the start. No internet: tried again after 1, 5 and 15 minutes. */
  async watch() {
    for (const min of [0, 1, 5, 15]) {
      await new Promise((r) => setTimeout(r, min * 60_000))
      if (await this.check(true)) break
    }
    // The launcher can stay open for days.
    this.again = setInterval(() => { if (!this.view.asking) void this.check(true, true) }, 6 * 3600_000)
    this.again.unref()
  }
  private again: NodeJS.Timeout | undefined
  private said: string | undefined

  later() { if (!this.busy) { this.said = this.view.version; this.set({ asking: false }) } }
  cancel() { this.stop?.abort() }

  private async writable(): Promise<boolean> {
    const probe = `${workDir(this.o.appDir)}-check`
    try { await raw.mkdir(probe, { recursive: true }); await raw.rm(probe, { recursive: true, force: true }); return true } catch { return false }
  }

  async install(alone = false) {
    const r = this.release
    if (!r || this.busy) return
    if (this.view.manual) { this.o.open(r.page); this.later(); return }
    const stop = (this.stop = new AbortController())
    this.set({ status: 'downloading', share: 0, error: undefined, asking: true })
    let handedOver = false
    try {
      await this.tidying // it clears the same folder
      if (this.o.kind === 'appimage') await this.appImage(r, stop.signal)
      else if (this.o.kind === 'windows' && !(await this.writable())) await this.withSetup(r, stop.signal)
      else await this.folder(r, stop.signal)
      handedOver = true
      if (alone) await this.o.silently?.(this.view.changes ?? []).catch(() => {})
      await this.o.quit()
    } catch (e: any) {
      const m = e?.code === 'ENOSPC' ? 'There isn’t enough free space for the update.' : ['EACCES', 'EPERM', 'EROFS', 'EBUSY'].includes(e?.code) ? 'The new files could not be put in place. Nothing was changed.' : errorText(e)
      this.set({ status: 'available', share: undefined, error: stop.signal.aborted ? undefined : m })
    } finally {
      this.stop = null
      if (!handedOver) await raw.rm(workDir(this.o.appDir), { recursive: true, force: true }).catch(() => {})
    }
  }

  private progress(status: 'downloading' | 'unpacking', from = 0, to = 1) {
    let shown = -1
    this.set({ status, share: from })
    return (n: number) => { const v = from + (to - from) * n; if (v - shown >= 0.01 || n === 1) { shown = v; this.set({ share: v }) } }
  }

  /** Windows, and the unpacked Linux version. */
  private async folder(r: Release, signal: AbortSignal) {
    const { appDir } = this.o, work = workDir(appDir), fresh = path.join(work, 'app'), win = this.o.kind === 'windows'
    await raw.rm(work, { recursive: true, force: true })
    await raw.mkdir(work, { recursive: true })
    const s = await raw.statfs(appDir).catch(() => null)
    if (s && s.bavail * s.bsize < 1.3 * GB) throw Object.assign(new Error('full'), { code: 'ENOSPC' })
    const file = path.join(work, win ? 'download.exe' : 'download.tar.gz')
    await this.o.releases.download(r, file, this.progress('downloading'), signal)

    if (win) {
      // The setup file is an archive too: the app is a 7z file inside it.
      const inside = path.join(work, 'setup')
      await this.o.seven.unpack(file, inside, '', this.progress('unpacking', 0, 0.1), signal)
      await raw.rm(file, { force: true })
      const pack = path.join(inside, '$PLUGINSDIR', 'app-64.7z')
      if (!(await there(pack))) throw new Error('The download doesn’t hold a version for this PC.')
      await this.o.seven.unpack(pack, fresh, '', this.progress('unpacking', 0.1, 0.75), signal)
      // The uninstaller stands next to it, and has to know what this version put on the PC. A portable version has none.
      const gone = 'Uninstall Reborn Game Launcher.exe', next = path.join(inside, '$R0', gone)
      if ((await there(next)) && (await there(path.join(appDir, gone)))) await raw.copyFile(next, path.join(fresh, gone))
      await raw.rm(inside, { recursive: true, force: true })
    } else {
      this.set({ status: 'unpacking', share: undefined })
      const out = path.join(work, 'out')
      await raw.mkdir(out)
      await run('tar', ['-xf', file, '-C', out], 10 * 60_000).catch(() => { throw new Error('The download could not be unpacked.') })
      const top = await raw.readdir(out)
      await raw.rename(top.length === 1 ? path.join(out, top[0]!) : out, fresh)
      await raw.rm(file, { force: true })
    }
    const exe = path.basename(this.o.exe)
    if (!(await there(path.join(fresh, exe))) || (await asarVersion(path.join(fresh, 'resources', 'app.asar'))) !== r.version) throw new Error('The download is not the version it says it is. Nothing was changed.')
    if (signal.aborted) throw new Error('Stopped.')

    if (!win) {
      this.set({ status: 'restarting', share: undefined })
      await swapIn(appDir)
      this.reopen(this.o.exe)
      return
    }
    const helper = path.join(work, 'run')
    await copyTree(fresh, helper, this.progress('unpacking', 0.75, 1), signal)
    this.set({ status: 'restarting', share: undefined })
    const job: Job = { dir: appDir, exe, pid: process.pid, from: this.o.current, to: r.version, flags: keepFlags(), ...this.o.look() }
    await raw.writeFile(path.join(work, 'job.json'), JSON.stringify(job))
    const p = spawn(path.join(helper, exe), [`--finish-update=${path.join(work, 'job.json')}`, ...job.flags], { cwd: helper, detached: true, stdio: 'ignore', env: cleanEnv() })
    await new Promise<void>((ok, no) => { p.once('spawn', ok); p.once('error', () => no(new Error('The new version could not be started. Nothing was changed.'))) })
    p.unref()
    // It shows its own window in the same place first, so the launcher never seems to be gone.
    if (!(await waitForFile(path.join(work, 'ready'), 40_000))) { p.kill(); throw new Error('The new version could not be started. Nothing was changed.') }
  }

  private async appImage(r: Release, signal: AbortSignal) {
    const me = process.env.APPIMAGE
    if (!me || !(await there(me))) throw new Error('The launcher’s own file wasn’t found. Download the new version by hand.')
    const next = `${me}.new`
    try {
      await this.o.releases.download(r, next, this.progress('downloading'), signal)
      await raw.chmod(next, 0o755)
      this.set({ status: 'restarting', share: undefined })
      await raw.rename(next, me)
    } finally { await raw.rm(next, { force: true }).catch(() => {}) }
    this.reopen(me)
  }

  /** Installed for everyone on this PC: only Windows' own permission question can change those files, so the setup asks. */
  private async withSetup(r: Release, signal: AbortSignal) {
    const file = path.join(this.o.dir, 'update', r.file)
    await this.o.releases.download(r, file, this.progress('downloading'), signal)
    this.set({ status: 'restarting', share: undefined })
    spawn(file, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore' }).unref()
  }

  /** Linux: starts the new version as soon as this one has closed. Only one launcher runs at a time. */
  private reopen(program: string) {
    spawn('sh', ['-c', `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.1; done; exec "$0" "$@"`, program, `--updated-from=${this.o.current}`, ...keepFlags()], { cwd: path.dirname(program), detached: true, stdio: 'ignore', env: cleanEnv() }).unref()
  }

  /** The new version has started: the old one can go. The helper needs a moment to close. */
  tidy(): Promise<void> {
    if (this.busy) return Promise.resolve()
    return (this.tidying = (async () => {
      for (const dir of [path.join(this.o.dir, 'update'), workDir(this.o.appDir)])
        for (let i = 0; i < 10 && !this.busy && (await there(dir)); i++) {
          if (i) await new Promise((ok) => setTimeout(ok, 1500)) // Windows may still hold a file
          await raw.rm(dir, { recursive: true, force: true }).catch(() => {})
        }
    })())
  }
}

/** Switches somebody needs to run the launcher at all are kept when it opens again. */
export const keepFlags = () => process.argv.filter((a) => ['--no-sandbox', '--disable-gpu', '--in-process-gpu', '--disable-gpu-sandbox'].includes(a))
