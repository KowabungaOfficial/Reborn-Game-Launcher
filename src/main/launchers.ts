import { spawn } from 'node:child_process'
import path from 'node:path'
import { distroOf, LINUX_APPS, type Distro } from '../shared/linux'
import type { LauncherView, LaunchersView, StoreId } from '../shared/types'
import { errorText } from '../shared/util'
import type { SevenZip } from './archives'
import { cleanEnv, type Env } from './env'
import { exists, isFile, list, readText } from './fsx'
import { fetchHelper, findHelper, HELPERS, type Helper } from './online/helpers'
import { riotClient } from './online/riot'
import { unpackAll } from './online/pull'
import type { Meterable } from './online/types'
import { toWine } from './parts'
import type { Fetch } from './saves/manifest'
import { steamRoot } from './stores/steam'
import { both, uninstallEntries } from './stores/windows'

interface App {
  id: StoreId
  name: string
  about: string
  /** The store's own setup. `quiet`: how it runs without questions. */
  setup?(fetch: Fetch): Promise<Helper>
  find?(env: Env): Promise<string | undefined>
  /** What it is started with. */
  args?(linux: boolean): string[]
  /** Linux: "proton" installs the Windows version, "native" has its own, and for the rest the reason. */
  linux: 'proton' | 'native' | { never: string }
}
const known = (h: Helper) => async () => h
const first = async (files: string[]) => { for (const f of files) if (await isFile(f)) return f; return undefined }
const inPrograms = (env: Env, ...at: string[]) => env.programFiles.map((p) => path.join(p, ...at))
const signer = (who: string) => new RegExp(`O="?(${who})`, 'i')

const APPS: App[] = [
  { id: 'steam', name: 'Steam', about: 'Steam games need it.', linux: 'native',
    setup: known({ name: 'Steam', file: 'SteamSetup.exe', url: 'https://cdn.akamai.steamstatic.com/client/installer/SteamSetup.exe', args: ['/S'], signer: signer('Valve') }),
    find: async (env) => { const r = await steamRoot(env); return r ? first([path.join(r, 'steam.exe')]) : undefined } },
  { id: 'epic', name: 'Epic Games Launcher', about: 'Not needed for Epic’s games here.', linux: 'proton',
    setup: known({ name: 'the Epic Games Launcher', file: 'EpicGamesLauncherInstaller.msi', url: 'https://launcher-public-service-prod06.ol.epicgames.com/launcher/api/installer/download/EpicGamesLauncherInstaller.msi', args: ['/passive'], signer: signer('Epic Games') }),
    find: async (env) => { const at = (await uninstallEntries(env)).find((e) => /^epic games launcher$/i.test(e.values.displayname ?? ''))?.values.installlocation; return first([...(at ? [env.local(at)] : []), ...inPrograms(env, 'Epic Games')].flatMap((d) => ['Win64', 'Win32'].map((b) => path.join(d, 'Launcher', 'Portal', 'Binaries', b, 'EpicGamesLauncher.exe')))) },
    args: (linux) => (linux ? ['-SkipBuildPatchPrereq', '-opengl'] : []) },
  { id: 'gog', name: 'GOG Galaxy', about: 'Not needed for GOG’s games here. New achievements only unlock while it runs.', linux: 'proton',
    setup: async (fetch) => {
      const w = await fetch('https://remote-config.gog.com/components/webinstaller?component_version=2.0.0').then((r) => r.json() as any).then((j) => j?.content?.windows?.downloadLink, () => undefined)
      if (typeof w !== 'string' || !/^https:\/\/([\w-]+\.)*gog(-statics)?\.com\//i.test(w)) throw new Error('GOG doesn’t say right now where Galaxy is. Try again later.')
      return { name: 'GOG Galaxy', file: 'GOG_Galaxy_Setup.exe', url: w, args: ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'], signer: signer('GOG') }
    },
    find: async (env) => { const v = (await both(env, 'GOG.com\\GalaxyClient')).find((k) => k.name.toLowerCase() === 'paths')?.values.client; return first([...(v ? [env.local(v)] : []), ...inPrograms(env, 'GOG Galaxy')].map((d) => path.join(d, 'GalaxyClient.exe'))) } },
  { id: 'ea', name: 'EA app', about: 'EA’s games need it to start.', linux: 'proton', setup: known(HELPERS.ea), find: (env) => findHelper('ea', env) },
  { id: 'ubisoft', name: 'Ubisoft Connect', about: 'Ubisoft’s games need it to start.', linux: 'proton', setup: known(HELPERS.ubisoft), find: (env) => findHelper('ubisoft', env) },
  { id: 'battlenet', name: 'Battle.net', about: 'Blizzard’s games are downloaded by a service that belongs to it.', linux: 'proton', setup: known(HELPERS.battlenet), find: (env) => findHelper('battlenet', env) },
  { id: 'rockstar', name: 'Rockstar Games Launcher', about: 'Downloads and starts Rockstar’s games.', linux: 'proton', setup: known(HELPERS.rockstar), find: (env) => findHelper('rockstar', env) },
  { id: 'amazon', name: 'Amazon Games', about: 'Not needed for Amazon’s games here.', linux: 'proton',
    setup: known({ name: 'Amazon Games', file: 'AmazonGamesSetup.exe', url: 'https://download.amazongames.com/AmazonGamesSetup.exe', args: ['/S'], signer: signer('Amazon') }),
    find: (env) => first([path.join(env.localAppData, 'Amazon Games', 'App', 'Amazon Games.exe')]) },
  { id: 'riot', name: 'Riot Client', about: 'Downloads and starts Riot’s games. It comes with the first one you download.', linux: { never: 'Riot’s protection against cheating doesn’t run on Linux, and neither do its games.' }, find: riotClient },
  { id: 'xbox', name: 'Xbox app', about: 'Needed for a few games from Xbox and Game Pass.', linux: { never: 'Microsoft only makes it for Windows, and its games are locked to Windows too.' },
    setup: known({ name: 'the Xbox app', file: 'XboxInstaller.exe', url: 'https://aka.ms/xboxinstaller', args: [], signer: signer('Microsoft') }),
    find: async (env) => (/yes/.test(await env.powershell('if (Get-AppxPackage -Name Microsoft.GamingApp) { \'yes\' }').catch(() => '')) ? 'shell:AppsFolder\\Microsoft.GamingApp_8wekyb3d8bbwe!Microsoft.Xbox.App' : undefined) },
  { id: 'itch', name: 'itch', about: 'Not needed for itch.io’s games here.', linux: 'native',
    setup: known({ name: 'the itch app', file: 'itch-setup.exe', url: 'https://broth.itch.zone/install-itch/windows-amd64/LATEST/archive/default', zip: true, args: ['--silent'], signer: signer('itch corp') }),
    find: (env) => first([path.join(env.localAppData, 'itch', 'itch-setup.exe')]), args: () => ['--prefer-launch', '--appname', 'itch'] },
]

export interface LauncherHost {
  env: Env
  dir: string
  fetch: Fetch
  seven: SevenZip
  /** Linux: every store's app has a prefix of its own, with its games. */
  shared?: { env(store: string): Promise<Env | null>; run(store: string, exe: string, args: string[], wait: boolean): Promise<void> }
  /** Windows: starts a program through the shell, which may ask for permission. */
  start(exe: string, args: string[], wait: boolean): Promise<void>
  /** The store's games should be found from now on. */
  use(store: StoreId): Promise<void>
  toast(kind: 'info' | 'good' | 'bad', text: string): void
  changed(): void
}

/** The stores' own apps: which are here, and how to get the others. */
export class Launchers {
  private busy = new Map<string, Meterable>()
  private distro: Distro | undefined
  constructor(private h: LauncherHost) {}
  private get linux() { return this.h.env.platform === 'linux' }
  private ground(a: App) { return this.linux ? this.h.shared!.env(a.id) : Promise.resolve(this.h.env) }
  /** Asking Windows takes a moment, and the page asks again with every step of a download. */
  private known = new Map<string, { at: number; exe: Promise<string | undefined> }>()
  private seen(a: App) { const k = this.known.get(a.id); if (k && Date.now() - k.at < 4000) return k.exe; const exe = this.at(a); this.known.set(a.id, { at: Date.now(), exe }); return exe }
  private async at(a: App) { const e = await this.ground(a).catch(() => null); return e && a.find ? a.find(e).catch(() => undefined) : undefined }

  async view(): Promise<LaunchersView> {
    const apps = await Promise.all(APPS.filter((a) => !this.linux || a.linux !== 'native').map(async (a): Promise<LauncherView> => {
      const never = this.linux && typeof a.linux === 'object' ? a.linux.never : undefined, b = this.busy.get(a.id)
      return { id: a.id, name: a.name, about: never ?? a.about, state: never ? 'never' : b ? 'busy' : (await this.seen(a)) ? 'here' : 'away', note: b?.note, share: b?.share, proton: this.linux && !never || undefined }
    }))
    if (!this.linux) return { apps }
    this.distro ??= distroOf(process.env.RGL_OS_RELEASE ?? (await readText('/etc/os-release')) ?? (await readText('/usr/lib/os-release')) ?? '', await exists('/run/ostree-booted'))
    return { apps, distro: this.distro, native: await Promise.all(LINUX_APPS.map(async (x) => ({ id: x.id, name: x.name, about: x.about, here: !!(await this.native(x.id)) || (x.id === 'steam' && !!(await steamRoot(this.h.env))) }))) }
  }

  /** Where a launcher made for Linux is: on the path, or from Flathub. */
  private async native(id: string): Promise<string[] | undefined> {
    const x = LINUX_APPS.find((a) => a.id === id), home = this.h.env.home
    if (!x) return undefined
    for (const d of [...(process.env.PATH ?? '').split(':'), path.join(home, '.local', 'bin'), ...(id === 'itch' ? [path.join(home, '.itch')] : [])].filter(Boolean)) for (const b of x.bin) if (await isFile(path.join(d, b))) return [path.join(d, b)]
    for (const d of [path.join(home, '.local', 'share', 'flatpak'), '/var/lib/flatpak']) if ((await list(path.join(d, 'app', x.flatpak))).length) return ['flatpak', 'run', x.flatpak]
    return undefined
  }

  /** Downloads the store's own setup, checks that it is the store's, and runs it. */
  get(id: string): void {
    const a = APPS.find((x) => x.id === id)
    if (!a?.setup || this.busy.has(id) || (this.linux && a.linux !== 'proton')) return
    let told = 0, note: string | undefined
    const tell = (m: Meterable) => { this.busy.set(id, { ...m }); if (m.note === note && Date.now() - told < 400) return; told = Date.now(); note = m.note; this.h.changed() }
    tell({ note: `Getting ${a.name}` })
    void (async () => {
      const s = await a.setup!(this.h.fetch), file = await fetchHelper(s, { dir: path.join(this.h.dir, 'helpers'), fetch: this.h.fetch, env: this.h.env, tell, unzip: (archive, to) => unpackAll(this.h.seven, archive, to, () => {}) })
      tell({ note: this.linux ? 'Setting up with Proton' : 'Setting up' })
      const msi = /\.msi$/i.test(file)
      if (this.linux) await this.h.shared!.run(a.id, msi ? 'C:\\windows\\system32\\msiexec.exe' : file, msi ? ['/i', toWine(file), '/qn'] : s.args, true)
      else await this.h.start(msi ? 'msiexec.exe' : file, msi ? ['/i', file, ...s.args] : s.args, true)
      // Some setups end before the last file is there.
      for (let i = 0; i < 20 && !(await this.at(a)); i++) await new Promise((r) => setTimeout(r, 3000))
      if (!(await this.at(a))) throw new Error(this.linux ? `${a.name} couldn’t be installed. Try again, or choose another Proton version in the settings.` : `${a.name} wasn’t installed. Try again, and answer Windows’ question with Yes.`)
      await this.h.use(a.id)
      // Its games count as installed without Galaxy until Galaxy has noted them.
      if (a.id === 'gog') await this.h.use('gog-offline')
      this.h.toast('good', `${a.name} is here.${this.linux ? ' Games that you install in it show up in your library.' : ''}`)
    })().catch((e) => this.h.toast('bad', errorText(e))).finally(() => { this.busy.delete(id); this.known.clear(); this.h.changed() })
  }

  async open(id: string): Promise<void> {
    const own = this.linux ? await this.native(id) : undefined
    if (own) { spawn(own[0]!, own.slice(1), { env: cleanEnv(), detached: true, stdio: 'ignore' }).once('error', (e) => this.h.toast('bad', errorText(e))).unref(); return }
    const a = APPS.find((x) => x.id === id), exe = a && (await this.at(a))
    if (!a || !exe) throw new Error('This launcher isn’t on this PC any more.')
    if (exe.startsWith('shell:')) { spawn('explorer.exe', [exe], { detached: true, stdio: 'ignore' }).unref(); return }
    if (this.linux) { this.h.toast('info', `Starting ${a.name} with Proton. The first start takes a moment.`); await this.h.shared!.run(a.id, exe, a.args?.(true) ?? [], false) } else await this.h.start(exe, a.args?.(false) ?? [], false)
  }
  get working() { return this.busy.size > 0 }
}
