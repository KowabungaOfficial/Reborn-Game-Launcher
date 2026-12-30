import path from 'node:path'
import { readJson } from '../fsx'
import type { Fetch } from '../saves/manifest'
import { errorText } from '../../shared/util'
import { problem, readMeter, type Meter, type Tool, type ToolResult } from './tool'
import type { AskSignIn, Friend, Own, Owned, Plan, Trophy, Who, Work } from './types'
import type { Vault } from './vault'
import { chunks, FORM, form, HttpError, SignInOver, Web } from './web'

// Epic's own launcher signs in with these; every other Epic launcher does the same.
const CLIENT = '34a02cf8f4414e29b15921876da36f9a', SECRET = 'daafbccc737745039dffe53d94fc76cf'
const ACCOUNT = 'https://account-public-service-prod03.ol.epicgames.com/account/api'
const FRIENDS = 'https://friends-public-service-prod.ol.epicgames.com/friends/api/v1'
const LIBRARY = 'https://library-service.live.use1a.on.epicgames.com/library/api/public/playtime/account'
const AGENT = 'UELauncher/11.0.1-14907503+++Portal+Release-Live Windows/10.0.19041.1.256.64bit'

const STORES: [RegExp, string][] = [[/origin|the ea app|^ea/i, 'the EA app'], [/ubisoft|uplay/i, 'Ubisoft Connect']]
const attr = (g: any, k: string): string | undefined => g.metadata?.customAttributes?.[k]?.value
const picture = (g: any, ...types: string[]) => { for (const t of types) { const i = g.metadata?.keyImages?.find((x: any) => x.type === t && x.url); if (i) return encodeURI(decodeURI(i.url)) } return undefined }

/** Epic Games, with legendary for the library and the downloads. */
export class Epic {
  readonly id = 'epic' as const
  readonly name = 'Epic Games'
  private web: Web
  private renewing: Promise<any> | null = null

  constructor(private vault: Vault, fetch: Fetch, private tool: Tool, private dir: string) { this.web = new Web(fetch, 'Epic Games') }

  private get saved() { return this.vault.get('epic') }
  who(): Who | undefined { const s = this.saved; return s && { id: s.account_id, name: s.displayName ?? 'Epic Games' } }

  private oauth(body: Record<string, string>) {
    return this.web.json(`${ACCOUNT}/oauth/token`, { method: 'POST', headers: { ...FORM, 'User-Agent': AGENT, Authorization: `Basic ${Buffer.from(`${CLIENT}:${SECRET}`).toString('base64')}` }, body: form({ token_type: 'eg1', ...body }) })
  }

  async signIn(ask: AskSignIn): Promise<Who> {
    const back = `https://www.epicgames.com/id/api/redirect?clientId=${CLIENT}&responseType=code`
    const code = await ask({
      store: 'Epic Games', url: `https://www.epicgames.com/id/login?redirectUrl=${encodeURIComponent(back)}`, partition: 'persist:signin-epic', agent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) EpicGamesLauncher',
      async found(url, page) {
        if (!/^https:\/\/www\.epicgames\.com\/id\/api\/redirect/.test(url)) return undefined
        return /"(?:authorizationCode|code)"\s*:\s*"([0-9a-f]{32})"/i.exec((await page()).replace(/&quot;/g, '"'))?.[1]
      },
    })
    const s = await this.oauth({ grant_type: 'authorization_code', code }).catch((e) => { throw new Error(e?.body?.errorCode === 'errors.com.epicgames.oauth.corrective_action_required' ? 'Epic Games wants you to accept something on its website first. Open epicgames.com, sign in there, and try again.' : e.message) })
    await this.vault.set('epic', s)
    return this.who()!
  }

  async signOut() {
    const s = this.saved
    await this.vault.set('epic', null)
    if (s) await this.web.raw(`${ACCOUNT}/oauth/sessions/kill/${s.access_token}`, { method: 'DELETE', headers: { Authorization: `bearer ${s.access_token}` } }).catch(() => {})
  }

  private async session(fresh = false): Promise<any> {
    const s = this.saved
    if (!s) throw new SignInOver('Epic Games')
    if (!fresh && new Date(s.expires_at).getTime() - Date.now() > 10 * 60_000) return s
    this.renewing ??= (async () => {
      const n = await this.oauth({ grant_type: 'refresh_token', refresh_token: s.refresh_token }).catch((e) => { if (e instanceof HttpError && e.status >= 400 && e.status < 500 && e.status !== 429) throw new SignInOver('Epic Games'); throw e })
      if (this.saved) await this.vault.set('epic', n)
      return n
    })().finally(() => { this.renewing = null })
    return this.renewing
  }

  private async call<T = any>(url: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<T> {
    const go = (s: any) => this.web.json<T>(url, { ...init, headers: { Authorization: `bearer ${s.access_token}`, 'User-Agent': AGENT, ...init.headers } })
    try { return await go(await this.session()) } catch (e) { if (e instanceof HttpError && e.status === 401) return go(await this.session(true)); throw e }
  }
  /** For the chat's own sign-in, which works with a code that is used up right away. */
  async code() { const s = await this.session(), c = await this.call(`${ACCOUNT}/oauth/exchange`); if (!c?.code) throw new Error('Epic Games gave no code for the chat.'); return { id: s.account_id as string, code: String(c.code), basic: Buffer.from(`${CLIENT}:${SECRET}`).toString('base64') } }
  /** For the friends' status. */
  async key() { const s = await this.session(); return { id: s.account_id as string, token: s.access_token as string } }

  /** legendary finds the sign-in in its own file while it runs. */
  private async legendary<T>(fn: () => Promise<T>, offline = false): Promise<T> {
    const go = () => this.vault.lend('epic', path.join(this.dir, 'user.json'), (v) => v, (j) => (j?.access_token ? j : null), fn)
    if (offline) return go()
    await this.session()
    const refused = (s: string) => /401 Client Error|didn’t accept the sign-in|Login failed|no longer valid|InvalidCredentials/i.test(s)
    try { const r = await go() as T & Partial<ToolResult>; if (!r?.code || r.stopped || !refused(r.err ?? '')) return r } catch (e) { if (!refused(errorText(e))) throw e }
    // Epic ended the session early. A new one, or the person has to sign in again.
    await this.session(true)
    return go()
  }

  async owned(): Promise<Owned[]> {
    const rows = await this.legendary(() => this.tool.json<any[]>(['list', '--json', '-T'], { timeout: 15 * 60_000 }))
    return rows.filter((g) => !g.metadata?.mainGameItem && !g.metadata?.categories?.some((c: any) => /^(engines|assets|plugins|projects)/.test(c.path))).map((g): Owned => {
      const by = attr(g, 'ThirdPartyManagedApp') ?? attr(g, 'ThirdPartyManagedProvider') ?? (attr(g, 'partnerLinkType')?.match(/ubisoft/i) ? 'ubisoft' : undefined)
      return {
        id: g.app_name, title: (g.app_title ?? g.app_name).trim(), version: g.asset_infos?.Windows?.build_version,
        cover: picture(g, 'DieselGameBoxTall', 'DieselStoreFrontTall', 'OfferImageTall'), hero: picture(g, 'DieselGameBox', 'DieselStoreFrontWide', 'OfferImageWide'),
        needs: by ? STORES.find(([re]) => re.test(by))?.[1] ?? by : g.asset_infos?.Windows ? undefined : 'the Epic Games app',
      }
    })
  }

  async minutes(): Promise<Map<string, { minutes: number }>> {
    const s = await this.session(), rows = await this.call<any[]>(`${LIBRARY}/${s.account_id}/all`)
    return new Map((Array.isArray(rows) ? rows : []).filter((r) => r?.artifactId && r.totalTime > 0).map((r) => [r.artifactId, { minutes: Math.floor(r.totalTime / 60) }]))
  }

  /** Counts a session that was played without Epic's own app. */
  async report(app: string, from: number, to: number, machine: string) {
    const s = await this.session()
    await this.call(`${LIBRARY}/${s.account_id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ machineId: machine, artifactId: app, startTime: new Date(from).toISOString(), endTime: new Date(to).toISOString(), startSegment: true, endSegment: true }) })
  }

  async friends(): Promise<Friend[]> {
    const s = await this.session()
    const ids: string[] = ((await this.call(`${FRIENDS}/${s.account_id}/summary`))?.friends ?? []).map((f: any) => f.accountId)
    const out: Friend[] = []
    for (const part of chunks(ids, 100)) for (const a of await this.call<any[]>(`${ACCOUNT}/public/account?${part.map((i) => `accountId=${i}`).join('&')}`)) if (a.displayName) out.push({ id: a.id, name: a.displayName, state: 'offline' })
    return out
  }

  async trophies(app: string): Promise<Trophy[]> {
    const r = await this.legendary(() => this.tool.run(['achievements', app, '--json', '--hidden'], { timeout: 60_000 }))
    if (r.out.indexOf('{') < 0) { if (/No achievements found/i.test(r.err)) return []; throw new Error(problem(r) || 'Epic Games gave no answer.') }
    const j = JSON.parse(r.out.slice(r.out.indexOf('{')))
    return ['completed', 'in_progress', 'uninitiated', 'hidden'].flatMap((k) => (j[k] ?? []) as any[]).map((a): Trophy => ({
      id: a.name, name: a.display_name, about: a.description || undefined, icon: a.icon_link, done: !!a.unlocked, hidden: !!a.hidden && !a.unlocked, points: a.xp, rarity: a.rarity?.percent,
      at: a.unlock_date ? new Date(typeof a.unlock_date === 'number' ? a.unlock_date * 1000 : a.unlock_date).getTime() || undefined : undefined, share: a.progress > 0 && a.progress < 1 ? a.progress : undefined,
    }))
  }

  // ------------------------------------------------------------ on this PC

  private async record(app: string): Promise<any> { return (await readJson(path.join(this.dir, 'installed.json')))?.[app] }

  async plan(app: string): Promise<Plan> {
    const j = await this.legendary(() => this.tool.json(['info', app, '--json', '--platform', 'Windows'], { timeout: 90_000 }))
    return { download: j.manifest?.download_size, disk: j.manifest?.disk_size, folder: j.install?.install_path, version: j.game?.version }
  }

  async work(w: Work): Promise<Own> {
    const m: Meter = {}
    let total: number | undefined, folder = w.dir
    if (!folder) { const meta = await readJson(path.join(this.dir, 'metadata', `${w.id}.json`)); w.tell({ folder: (folder = path.join(w.base, meta?.metadata?.customAttributes?.FolderName?.value ?? w.id)) }) }
    const run = async (args: string[]) => {
      const r = await this.legendary(() => this.tool.run(['-y', ...args], {
        signal: w.signal,
        line(l) {
          const size = /Download size: ([\d.]+) MiB/.exec(l)
          if (size) { total = Number(size[1]) * 1048576; w.tell({ total, note: undefined }) } else if (/Verif(ying|ication progress)/i.test(l)) { const v = /\(([\d.]+)%\)/.exec(l); w.tell({ note: 'Checking the files', share: v ? Number(v[1]) / 100 : undefined }) } else if (readMeter(l, m)) w.tell({ ...m, total, note: undefined })
        },
      }))
      if (r.stopped) throw new Error('stopped')
      return r
    }
    const nothing = /Download size is 0/, check = ['repair', w.id, '--repair-and-update', '--skip-sdl', '--with-dlcs']
    let r = await run(w.kind === 'repair' ? check : ['install', w.id, ...(w.dir ? [] : ['--base-path', w.base]), '--platform', 'Windows', '--skip-sdl', '--with-dlcs'])
    if (!(await this.record(w.id)) && nothing.test(r.err)) {
      // Stopped after the last file, but before legendary wrote down that the game is there. It then finds nothing left to do and gives up.
      await run(['import', w.id, folder, '--with-dlcs', '--platform', 'Windows'])
      r = await run(check)
    }
    const i = await this.record(w.id)
    if (!i || (r.code && !nothing.test(r.err))) throw new Error(problem(r) || `${w.title} could not be downloaded.`)
    return this.own(w.id, i)
  }

  private own(app: string, i: any): Own {
    const p = i.prereq_info
    return { store: 'epic', id: app, dir: i.install_path, target: 'windows', version: i.version, exe: path.join(i.install_path, ...String(i.executable).split(/[\\/]/)), size: i.install_size, setup: p?.path ? [{ name: p.name || 'Prerequisites', exe: path.join(i.install_path, ...String(p.path).split(/[\\/]/)), args: String(p.args ?? '').split(/\s+/).filter(Boolean) }] : undefined }
  }

  /** What Epic's own app would hand to the game: who is playing, and that they own it. */
  async launch(app: string): Promise<{ exe: string; argv: string[]; cwd: string; env: Record<string, string>; offline: boolean }> {
    const none = process.platform === 'win32' ? [] : ['--no-wine']
    const go = (more: string[]) => this.tool.json(['launch', app, '--json', '--skip-version-check', ...none, ...more], { timeout: 45_000 })
    let j: any, offline = false
    try { j = await this.legendary(() => go([])) } catch (e) {
      const i = await this.record(app)
      if (!i) throw e
      if (e instanceof SignInOver && !i.can_run_offline) throw e
      offline = true
      j = await this.legendary(() => go(['--offline']), true)
    }
    return { exe: path.join(j.game_directory, ...String(j.game_executable).split(/[\\/]/)), argv: [...j.game_parameters, ...j.user_parameters, ...j.egl_parameters].map(String), cwd: j.working_directory || j.game_directory, env: j.environment ?? {}, offline }
  }

  async remove(app: string) {
    const r = await this.tool.run(['-y', 'uninstall', app, '--skip-uninstaller'], { timeout: 20 * 60_000 })
    if (await this.record(app)) throw new Error(problem(r) || 'The game could not be uninstalled.')
  }
}
