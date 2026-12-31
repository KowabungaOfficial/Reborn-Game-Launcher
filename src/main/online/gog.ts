import fs from 'node:fs/promises'
import path from 'node:path'
import { isDir, isFile, readJson } from '../fsx'
import type { Fetch } from '../saves/manifest'
import { problem, readMeter, type Meter, type Tool } from './tool'
import type { AskSignIn, Friend, Own, Owned, Plan, SetupStep, Target, Trophy, Who, Work } from './types'
import type { Vault } from './vault'
import { chunks, each, form, HttpError, SignInOver, Web } from './web'

// GOG Galaxy's own sign-in, used by every other GOG launcher too.
const CLIENT = '46899977096215655', SECRET = '9d85c43b1482497dbbce61f6e4aa173a433796eeae2ca8c5f6129f2dc4de46d9'
const BACK = 'https://embed.gog.com/on_login_success?origin=client'

interface Token { access_token: string; refresh_token: string; user_id: string; expires_in: number; loginTime: number; who?: Who }
const pic = (o: any, size = '', ext = 'jpg') => (o?.url_format ? String(o.url_format).replace('{formatter}', size).replace('{ext}', ext) : undefined)

/** GOG, with gogdl for the downloads. */
export class Gog {
  readonly id = 'gog' as const
  readonly name = 'GOG'
  private web: Web
  private renewing: Promise<Token> | null = null

  constructor(private vault: Vault, private fetch: Fetch, private tool: Tool, private dir: string) { this.web = new Web(fetch, 'GOG') }

  private get saved() { return this.vault.get<Token>('gog') }
  who(): Who | undefined { return this.saved?.who }

  async signIn(ask: AskSignIn): Promise<Who> {
    const code = await ask({
      store: 'GOG', partition: 'persist:signin-gog', url: `https://auth.gog.com/auth?${form({ client_id: CLIENT, redirect_uri: BACK, response_type: 'code', layout: 'galaxy' })}`,
      found: (url) => (/^https:\/\/embed\.gog\.com\/on_login_success/.test(url) ? new URL(url).searchParams.get('code') ?? undefined : undefined),
    })
    const t = await this.web.json<Token>(`https://auth.gog.com/token?${form({ client_id: CLIENT, client_secret: SECRET, grant_type: 'authorization_code', redirect_uri: BACK, code })}`)
    const u = await this.web.json(`https://users.gog.com/users/${t.user_id}`, { headers: { Authorization: `Bearer ${t.access_token}` } }).catch(() => null)
    const who: Who = { id: t.user_id, name: u?.username ?? 'GOG', avatar: u?.avatar?.medium }
    await this.vault.set('gog', { ...t, loginTime: Date.now() / 1000, who })
    return who
  }
  async signOut() { await this.vault.set('gog', null) }

  private async session(fresh = false): Promise<Token> {
    const s = this.saved
    if (!s) throw new SignInOver('GOG')
    if (!fresh && s.loginTime + s.expires_in > Date.now() / 1000 + 300) return s
    this.renewing ??= (async () => {
      const t = await this.web.json<Token>(`https://auth.gog.com/token?${form({ client_id: CLIENT, client_secret: SECRET, grant_type: 'refresh_token', refresh_token: s.refresh_token })}`)
        .catch((e) => { if (e instanceof HttpError && [400, 401, 403].includes(e.status)) throw new SignInOver('GOG'); throw e })
      const n = { ...s, ...t, loginTime: Date.now() / 1000 }
      if (this.saved) await this.vault.set('gog', n)
      return n
    })().finally(() => { this.renewing = null })
    return this.renewing
  }

  private async call<T = any>(url: string | ((id: string) => string), init: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<T> {
    const go = (s: Token) => this.web.json<T>(typeof url === 'string' ? url : url(s.user_id), { ...init, headers: { Authorization: `Bearer ${s.access_token}`, ...init.headers } })
    try { return await go(await this.session()) } catch (e) { if (e instanceof HttpError && e.status === 401) return go(await this.session(true)); throw e }
  }

  /** The person's key for one game, as GOG Galaxy gets it for the game's own part. "no": the game isn't theirs. */
  async forGame(client: string, secret: string): Promise<{ access: string; refresh: string; user: string } | 'no' | null> {
    if (!this.saved) return null
    const s = await this.session()
    try {
      const t = await this.web.json<Token>(`https://auth.gog.com/token?${form({ client_id: client, client_secret: secret, grant_type: 'refresh_token', without_new_session: '1', refresh_token: s.refresh_token })}`)
      return { access: t.access_token, refresh: t.refresh_token, user: s.user_id }
    } catch (e) { if (e instanceof HttpError && [400, 401, 403].includes(e.status)) return 'no'; throw e }
  }

  private get authFile() { return path.join(this.dir, 'auth.json') }
  private async gogdl<T>(fn: (auth: string[]) => Promise<T>): Promise<T> {
    await this.session()
    const { who } = this.saved!
    return this.vault.lend('gog', this.authFile, ({ who: _w, ...t }) => ({ [CLIENT]: t }), (j) => (j?.[CLIENT]?.access_token ? { ...j[CLIENT], who } : null), () => fn(['--auth-config-path', this.authFile]))
  }

  async owned(): Promise<Owned[]> {
    const out: Owned[] = []
    for (let page = 1, pages = 1; page <= pages; page++) {
      const r = await this.call(`https://embed.gog.com/account/getFilteredProducts?mediaType=1&sortBy=title&page=${page}`)
      pages = Math.min(r?.totalPages ?? 1, 200)
      for (const p of r?.products ?? []) if (p.isGame !== false) out.push({ id: String(p.id), title: p.title, linux: !!p.worksOn?.Linux, needs: p.worksOn && !p.worksOn.Windows && !p.worksOn.Linux ? 'a Mac' : undefined })
    }
    return out
  }

  /** Upright covers and wide pictures come from GOG's database of games. */
  async art(id: string): Promise<{ cover?: string; hero?: string }> {
    const r = await this.web.json(`https://gamesdb.gog.com/platforms/gog/external_releases/${id}`).catch(() => null)
    return { cover: pic(r?.game?.vertical_cover), hero: pic(r?.game?.background) }
  }

  async minutes(ids: string[]): Promise<Map<string, { minutes: number; last?: number }>> {
    const out = new Map<string, { minutes: number; last?: number }>()
    await each(ids, 4, async (id) => {
      const r = await this.call((u) => `https://gameplay.gog.com/games/${id}/users/${u}/sessions`).catch(() => null)
      if (r?.time_sum) out.set(id, { minutes: r.time_sum, last: r.last_session_date ? r.last_session_date * 1000 : undefined })
    })
    return out
  }

  async report(id: string, from: number, to: number) {
    const time = Math.floor((to - from) / 60_000)
    if (time > 0) await this.call((u) => `https://gameplay.gog.com/games/${id}/users/${u}/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_date: Math.floor(from / 1000), time }) })
  }

  async trophies(id: string): Promise<Trophy[]> {
    const r = await this.call((u) => `https://gameplay.gog.com/clients/${id}/users/${u}/achievements`, { headers: { 'X-Gog-Lc': 'en-US' } }).catch((e) => { if (e instanceof HttpError && [403, 404].includes(e.status)) return null; throw e })
    return (r?.items ?? []).map((a: any): Trophy => ({
      id: a.achievement_key, name: String(a.name).trim(), about: a.description?.trim() || undefined, icon: a.image_url_unlocked, gray: a.image_url_locked,
      done: !!a.date_unlocked, at: a.date_unlocked ? new Date(a.date_unlocked).getTime() : undefined, hidden: a.visible === false && !a.date_unlocked, rarity: a.rarity ?? undefined,
    }))
  }

  async friends(): Promise<Friend[]> {
    const rows: any[] = (await this.call((u) => `https://chat.gog.com/users/${u}/friends`))?.items ?? []
    const online = new Map<string, any>()
    for (const part of chunks(rows.map((f) => String(f.user_id)), 100)) {
      const r = await this.call(`https://presence.gog.com/statuses?user_id=${part.join(',')}`).catch(() => null)
      for (const i of r?.items ?? []) online.set(String(i.user_id), i)
    }
    return Promise.all(rows.map(async (f): Promise<Friend> => {
      const s = online.get(String(f.user_id)), d = s?.data ?? {}, ref = [d.game_id, s?.game_id, d.gameId].find(Boolean)
      const game = d.game_title ?? d.game_name ?? (ref ? await this.title(String(ref)) : undefined)
      return { id: String(f.user_id), name: f.username, avatar: f.images?.medium, state: game ? 'playing' : s ? 'online' : 'offline', game, ref: ref && String(ref), note: d.rich_presence || undefined }
    }))
  }
  private titles = new Map<string, Promise<string | undefined>>()
  private title(id: string) {
    let t = this.titles.get(id)
    if (!t) this.titles.set(id, (t = this.web.json(`https://api.gog.com/products/${id}`).then((r) => r?.title as string | undefined, () => undefined)))
    return t
  }

  /** Tells friends on GOG that the person is here, and what they play. */
  async present(game?: string) { await this.call((u) => `https://presence.gog.com/users/${u}/status`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ application_type: 'Reborn Game Launcher', force_update: false, presence: 'online', version: '1.0', ...(game ? { game_id: game } : {}) }) }) }
  async leave() { if (this.saved) await this.call((u) => `https://presence.gog.com/users/${u}/status`, { method: 'DELETE' }) }

  // ------------------------------------------------------------ on this PC

  /** The newest version that everybody gets. */
  async latest(id: string, target: Target): Promise<string | undefined> {
    if (target === 'linux') {
      const r = await this.web.json(`https://api.gog.com/products/${id}?expand=downloads`)
      return r?.downloads?.installers?.find((i: any) => i.os === 'linux')?.version ?? undefined
    }
    const r = await this.web.json(`https://content-system.gog.com/products/${id}/os/windows/builds?generation=2`)
    return (r?.items ?? []).find((b: any) => !b.branch)?.build_id
  }

  async plan(id: string, target: Target): Promise<Plan> {
    const j = await this.gogdl((auth) => this.tool.json([...auth, 'info', id, '--platform', target, '--lang', 'en-US', '--with-dlcs'], { timeout: 90_000 }))
    const sum = (o: any) => ['*', 'en-US'].reduce((n, k) => ({ d: n.d + (o?.[k]?.download_size ?? 0), s: n.s + (o?.[k]?.disk_size ?? 0) }), { d: 0, s: 0 })
    const parts = j.size ? [sum(j.size), ...(j.dlcs ?? []).map((x: any) => sum(x.size))] : [{ d: j.download_size ?? 0, s: j.disk_size ?? 0 }]
    return { download: parts.reduce((n, p) => n + p.d, 0) || undefined, disk: parts.reduce((n, p) => n + p.s, 0) || undefined, folder: j.folder_name, version: j.versionName }
  }

  private support(id: string) { return path.join(this.dir, 'support', id) }

  async work(w: Work): Promise<Own> {
    const m: Meter = {}
    // Read before the download starts: gogdl decides the folder's name.
    const plan = w.dir ? undefined : await this.plan(w.id, w.target)
    if (w.signal.aborted) throw new Error('stopped')
    const dir = w.dir ?? path.join(w.base, plan!.folder ?? w.title.replace(/[<>:"/\\|?*]/g, ''))
    if (!w.dir) w.tell({ folder: dir })
    const command = w.kind === 'install' ? 'download' : w.kind
    const r = await this.gogdl((auth) => this.tool.run([...auth, command, w.id, '--platform', w.target, '--path', w.kind === 'install' ? w.base : dir, '--support', this.support(w.id), '--lang', 'en-US', '--with-dlcs'], {
      signal: w.signal,
      line(l) {
        if (/Verifying|Checking/i.test(l)) w.tell({ note: 'Checking the files' })
        if (readMeter(l, m)) w.tell({ ...m, total: plan?.download, note: undefined })
      },
    }))
    if (r.stopped) throw new Error('stopped')
    if (r.code || !(await isDir(dir))) throw new Error(problem(r) || `${w.title} could not be downloaded.`)
    return this.own(w.id, w.title, dir, w.target)
  }

  private async own(id: string, title: string, dir: string, target: Target): Promise<Own> {
    if (target === 'linux') {
      const exe = path.join(dir, 'start.sh')
      if (await isFile(exe)) await fs.chmod(exe, 0o755).catch(() => {})
      return { store: 'gog', id, dir, target, exe: (await isFile(exe)) ? exe : undefined, version: await this.latest(id, target).catch(() => undefined) }
    }
    const info = await readJson(path.join(dir, `goggame-${id}.info`))
    const t = (info?.playTasks ?? []).find((x: any) => x.isPrimary && x.path) ?? (info?.playTasks ?? []).find((x: any) => x.path)
    const at = (p: string) => path.join(dir, ...p.split(/[\\/]/).filter(Boolean))
    return { store: 'gog', id, dir, target, version: info?.buildId ?? (await this.latest(id, target).catch(() => undefined)), exe: t && at(String(t.path)), args: t?.arguments || undefined, cwd: t?.workingDir ? at(String(t.workingDir)) : undefined, setup: await this.steps(id, title, dir, info?.buildId) }
  }

  /** What GOG's own app would do after the download: runtimes, and the entries that older games look for in the registry. */
  private async steps(id: string, title: string, dir: string, build?: string): Promise<SetupStep[]> {
    const m = await readJson(path.join(this.dir, 'heroic_gogdl', 'manifests', id))
    if (!m) return []
    const wanted: string[] = m.version === 1 ? (m.product?.depots ?? []).map((d: any) => d.redist).filter(Boolean) : m.dependencies ?? []
    const base = path.join(this.dir, 'redist'), steps: SetupStep[] = []
    const need = [...new Set([...(m.scriptInterpreter ? ['ISI'] : []), ...wanted])]
    if (need.length) await this.gogdl((auth) => this.tool.run([...auth, 'redist', '--ids', need.join(','), '--path', base], { timeout: 15 * 60_000 })).catch(() => {})
    const mine = (p: { productId: string }) => p.productId === id
    const common = (product: string) => ['/VERYSILENT', `/DIR=${dir}`, '/Language=English', '/LANG=English', `/ProductId=${product}`, '/galaxyclient', `/buildId=${build ?? ''}`, '/versionName=', '/lang-code=en-US', `/supportDir=${this.support(id)}`, '/nodesktopshorctut', '/nodesktopshortcut']
    if (m.version !== 1) for (const p of (m.products ?? []).filter(mine)) {
      const exe = m.scriptInterpreter ? path.join(base, '__redist', 'ISI', 'scriptinterpreter.exe') : p.temp_executable ? path.join(this.support(id), p.productId, p.temp_executable) : ''
      if (exe && (await isFile(exe))) steps.push({ name: title, exe, args: common(p.productId) })
    }
    const list: any[] = (await readJson(path.join(base, '.gogdl-redist-manifest')))?.depots ?? []
    for (const w of wanted) {
      const d = list.find((x) => x.dependencyId === w)
      if (!d?.executable?.path) continue
      const exe = path.join(base, ...String(d.executable.path).split(/[\\/]/))
      if (await isFile(exe)) steps.push({ name: d.readableName ?? w, exe, args: String(d.executable.arguments ?? '').split(/\s+/).filter(Boolean) })
    }
    return steps
  }

  async remove(own: Own) {
    await fs.rm(path.join(this.dir, 'heroic_gogdl', 'manifests', own.id), { force: true })
    await fs.rm(this.support(own.id), { recursive: true, force: true })
  }
  get raw() { return this.fetch }
}
