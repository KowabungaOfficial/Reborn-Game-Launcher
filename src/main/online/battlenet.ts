import { spawn, type ChildProcess } from 'node:child_process'
import http from 'node:http'
import path from 'node:path'
import { run, type Env } from '../env'
import { isFile, subdirs } from '../fsx'
import type { Fetch } from '../saves/manifest'
import { bareUid, BNET_CODES } from '../stores/windows'
import { YourTurn } from './downloads'
import { cleanTitle } from './ea'
import type { AskSignIn, Meterable, Owned, Who } from './types'
import type { Vault } from './vault'
import { HttpError, SignInOver, Web } from './web'

export const BNET_PARTITION = 'persist:signin-battlenet'
const HOME = 'https://account.battle.net', RENEW = `${HOME}:443/oauth2/authorization/account-settings`
const ART = 'https://bnetproduct-a.akamaihd.net/'

/** Blizzard's names for its games: the short one of the account page, and the one that its download service uses. */
const KNOWN: Record<string, { uid: string; name: string; cover?: string; hero?: string }> = {
  WoW: { uid: 'wow', name: 'World of Warcraft', cover: 'fab/a25ed0ddd3225929bc3ad5139ebc7483-prod-card-tall.jpg', hero: 'fe4/e09d3a01538f92686e2d7e30dc89ee1e-prod-mobile-bg.jpg' },
  D3: { uid: 'diablo3', name: 'Diablo III', cover: 'fbd/bafaafcfb7c6c620067662a04409ba66-prod-card-tall.jpg', hero: 'fad/6a06a79f8b1134a80d794dc24c9cd2d1-prod-mobile-bg.jpg' },
  S2: { uid: 's2', name: 'StarCraft II', cover: 'fd8/18fb5862b6d5aea418ad4102ed48aa63-prod-card-tall.jpg', hero: 'fcd/ab0419d498190f5f2ccf69414265b70b-prod-mobile-bg.jpg' },
  S1: { uid: 's1', name: 'StarCraft', cover: 'f95/6d9453be1750dbf035f0ee574cff2c25-prod-card-tall.jpg', hero: 'fb2/eb1b3feb5cc03da2d05f3e9e88aaec2a-prod-mobile-bg.jpg' },
  WTCG: { uid: 'hs_beta', name: 'Hearthstone', cover: 'f89/c074270c5024a5bb627d46cddf024dad-prod-card-tall.jpg', hero: 'fac/895ca992a21d9c960bd30f9738d7bfb8-prod-mobile-bg.jpg' },
  Hero: { uid: 'heroes', name: 'Heroes of the Storm', cover: 'f8c/0f2efeb8d64127edb647a95c236c92ba-prod-card-tall.jpg', hero: 'f88/9eaac80f3496502843198b092eb35b84-prod-mobile-bg.jpg' },
  Pro: { uid: 'prometheus', name: 'Overwatch 2' },
  VIPR: { uid: 'viper', name: 'Call of Duty: Black Ops 4' }, ODIN: { uid: 'odin', name: 'Call of Duty: Modern Warfare' }, LAZR: { uid: 'lazarus', name: 'Call of Duty: Modern Warfare 2 Campaign Remastered' },
  ZEUS: { uid: 'zeus', name: 'Call of Duty: Black Ops Cold War' }, FORE: { uid: 'fore', name: 'Call of Duty: Vanguard' }, AUKS: { uid: 'auks', name: 'Call of Duty' },
  W3: { uid: 'w3', name: 'Warcraft III: Reforged' }, WLBY: { uid: 'wlby', name: 'Crash Bandicoot 4: It’s About Time' }, OSI: { uid: 'osi', name: 'Diablo II: Resurrected' }, RTRO: { uid: 'rtro', name: 'Blizzard Arcade Collection' }, ANBS: { uid: 'anbs', name: 'Diablo Immortal' }, Fen: { uid: 'fenris', name: 'Diablo IV' },
}
/** The account page numbers its games with the letters of the short name: 5198665 is "OSI". */
export const codeOf = (n: number) => { let s = ''; for (let x = Math.floor(n); x > 0; x = Math.floor(x / 256)) s = String.fromCharCode(x % 256) + s; return /^[\w]{1,4}$/.test(s) ? s : null }
export const launchCode = (uid: string) => BNET_CODES[bareUid(uid)] ?? BNET_CODES[uid.toLowerCase()] ?? (/^[a-z0-9]{4}$/i.test(uid) ? uid.toUpperCase() : undefined)

/** What the numbers of Blizzard's download service mean. */
export function agentError(code: number, where?: string): string {
  if (code === 2221) return 'Battle.net doesn’t offer this game for download under the name the launcher knows. Get it in the Battle.net app.'
  if (code === 2421 || where === 'min_spec') return 'Battle.net says there isn’t enough room on that drive, or this PC is below what the game needs.'
  if (code === 3001) return 'This game isn’t open for download yet.'
  if (where === 'authentication' || code === 401) return 'Open Battle.net and sign in there once. After that, go on with this download.'
  if (where === 'game_dir') return 'Battle.net can’t use this folder. Pick another one.'
  return `Battle.net’s download service refused (number ${code}). Open Battle.net once and try again.`
}
class AgentRefused extends Error { constructor(readonly code: number, where?: string) { super(agentError(code, where)) } }

const wait = (ms: number, signal?: AbortSignal) => new Promise<void>((ok) => { const t = setTimeout(ok, ms); signal?.addEventListener('abort', () => { clearTimeout(t); ok() }, { once: true }) })

/** Where Blizzard's programs run: right here on Windows, in a prefix on Linux. */
export interface Ground { env: Env; start(exe: string, args: string[]): Promise<ChildProcess | null>; path(p: string): string }

/**
 * Battle.net's games are downloaded by a small service of Blizzard's that Battle.net leaves on the PC. The launcher
 * starts it, tells it what to get and asks how far it is, the same way Battle.net's own window does.
 */
export class Agent {
  private port = 0
  private token = ''
  private child: ChildProcess | null = null
  private mine = false
  constructor(private on: Ground, private o: { every?: number; ports?: number[] } = {}) {}

  static async find(env: Env): Promise<string | undefined> {
    const root = path.join(env.programData, 'Battle.net', 'Agent')
    const all = (await subdirs(root)).filter((d) => /[\\/]Agent\.\d+$/i.test(d)).sort((a, b) => Number(b.split('.').pop()) - Number(a.split('.').pop()))
    for (const d of all) if (await isFile(path.join(d, 'Agent.exe'))) return path.join(d, 'Agent.exe')
    return undefined
  }

  private call(method: string, where: string, body?: unknown, port = this.port): Promise<any> {
    return new Promise((ok, no) => {
      const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
      const q = http.request({ host: '127.0.0.1', port, method, path: `/${where.replace(/^\/+/, '')}`, timeout: 20_000, headers: { 'User-Agent': 'phoenix-agent/1.0', ...(this.token ? { Authorization: this.token } : {}), ...(data ? { 'Content-Length': data.length } : {}) } }, (r) => {
        const bits: Buffer[] = []
        r.on('data', (c) => bits.push(c))
        r.on('error', no)
        r.on('end', () => {
          let j: any = null
          try { j = JSON.parse(Buffer.concat(bits).toString('utf8') || 'null') } catch { return no(new Error('Battle.net’s download service gave an answer that the launcher doesn’t understand.')) }
          const code = Number(j?.error ?? 0)
          if (code > 0) {
            for (const s of ['authentication', 'game_dir', 'min_spec']) { const c = Number(j.form?.[s]?.error ?? 0); if (c > 0) return no(s === 'authentication' ? new YourTurn(agentError(c, s)) : new AgentRefused(c, s)) }
            return no(new AgentRefused(code))
          }
          if ((r.statusCode ?? 0) >= 400) return no(new AgentRefused(r.statusCode!))
          ok(j)
        })
      })
      q.on('timeout', () => q.destroy(new Error('timeout')))
      q.on('error', (e) => no(e instanceof AgentRefused || e instanceof YourTurn ? e : new Error('Battle.net’s download service doesn’t answer.')))
      q.end(data)
    })
  }

  private async hello(port: number): Promise<boolean> {
    const j = await this.call('GET', 'agent', undefined, port).catch(() => null)
    if (!j || (j.authorization === undefined && j.agent_version === undefined && j.pid === undefined)) return false
    this.port = port
    this.token = String(j.authorization ?? '')
    return true
  }

  /** The service picks its own port; Windows tells which one. */
  private async portsOf(pid: number): Promise<number[]> {
    if (process.platform !== 'win32') return []
    const out = await run('netstat.exe', ['-ano', '-p', 'TCP']).catch(() => '')
    return [...out.matchAll(/TCP\s+(?:127\.0\.0\.1|0\.0\.0\.0):(\d+)\s+\S+\s+\S+\s+(\d+)/g)].filter((m) => Number(m[2]) === pid).map((m) => Number(m[1]))
  }

  async open(signal?: AbortSignal) {
    const usual = this.o.ports ?? [1120, 6881, 6882, 6883]
    const exe = await Agent.find(this.on.env)
    if (!exe) throw new YourTurn('Open Battle.net and sign in there once. After that, go on with this download.')
    this.child = await this.on.start(exe, ['--internalclienttools'])
    for (let i = 0; i < 90 && !signal?.aborted; i++) {
      await wait(this.o.every ? 30 : 500, signal)
      const mine = this.child?.pid ? await this.portsOf(this.child.pid) : []
      // When Battle.net is open, its own service is there already and a second one goes away again.
      for (const p of mine.length ? mine : i > 3 || this.o.ports ? usual : []) if (await this.hello(p)) { this.mine = !!mine.length || process.platform !== 'win32'; return }
    }
    throw new Error(signal?.aborted ? 'stopped' : 'Battle.net’s download service didn’t start. Open Battle.net once, then try again.')
  }
  /** Without the service nothing goes on, so this is also how a download is paused. Battle.net's own one is left alone. */
  async close() {
    // A second one ends by itself when Battle.net's own is there. So one that still runs is ours.
    const ours = this.mine || (!!this.child && this.child.exitCode === null && this.child.signalCode === null)
    if (this.port && ours) await this.call('DELETE', 'agent').catch(() => {})
    this.port = 0
    this.child = null
  }

  /** Installs, or goes on with what was begun. Ends when the game is complete. */
  async install(o: { uid: string; dir: string; kind: 'install' | 'repair'; signal: AbortSignal; tell(m: Meterable): void }) {
    // Older games are kept apart by language, newer ones aren't.
    const names = ['s2', 'diablo3'].includes(o.uid) ? [`${o.uid}_enus`, o.uid] : [o.uid]
    for (const [i, uid] of names.entries()) try { return await this.go({ ...o, uid }) } catch (e) { if (!(e instanceof AgentRefused) || ![2221, 2310, 2311, 2312].includes(e.code) || i === names.length - 1) throw e }
  }
  private async go(o: { uid: string; dir: string; kind: 'install' | 'repair'; signal: AbortSignal; tell(m: Meterable): void }) {
    const post = (kind: string, value: number, more: object = {}) => this.call('POST', kind, { ...more, priority: { insert_at_head: true, value }, uid: o.uid })
    const product = bareUid(o.uid)
    const made = await post('install', 900, { instructions_patch_url: `http://us.patch.battle.net:1119/${product}`, instructions_product: 'NGDP', monitor_pid: 12345 })
    const at = String(made?.response_uri ?? `install/${o.uid}`), dir = this.on.path(o.dir)
    await this.call('POST', at, { account_country: 'USA', finalized: true, game_dir: /[\\/]$/.test(dir) ? dir : `${dir}\\`, geo_ip_country: 'US', language: ['enus'], selected_asset_locale: 'enus', selected_locale: 'enus', shortcut: 'all', tome_torrent: '' })
    const next = await post(o.kind === 'repair' ? 'repair' : 'update', o.kind === 'repair' ? 1000 : 699), then = String(next?.response_uri ?? `${o.kind === 'repair' ? 'repair' : 'update'}/${o.uid}`)
    if (o.kind === 'repair') { if (!(await this.follow([then], o))) throw new Error('Battle.net couldn’t check this game. Try it in the Battle.net app.'); return }
    if (!(await this.follow([at, then], o))) throw new Error('Battle.net has taken over this download. Open Battle.net to see how far it is.')
  }

  private async follow(places: string[], o: { signal: AbortSignal; tell(m: Meterable): void }): Promise<boolean> {
    let lost = 0, last = -1, began = { at: Date.now(), share: -1 }
    for (let p = 0; p < places.length; ) {
      if (o.signal.aborted) throw new Error('stopped')
      const s = await this.call('GET', places[p]!).catch((e) => { if (e instanceof AgentRefused || e instanceof YourTurn) throw e; return undefined })
      if (s === undefined) { if (++lost > 15) throw new Error('Battle.net’s download service has stopped. Try again: it goes on where it was.'); await wait(this.o.every ?? 2000, o.signal); continue }
      lost = 0
      if (s?.download_complete === true) return true
      const share = typeof s?.progress === 'number' ? Math.min(1, Math.max(0, s.progress)) : undefined
      if (share === undefined) { p++; continue }
      if (share !== last) { if (last < 0) began = { at: Date.now(), share }; last = share }
      const rate = (share - began.share) / Math.max(1, Date.now() - began.at)
      o.tell({ share, note: share === 0 ? 'Battle.net is getting ready' : undefined, left: rate > 0 && Date.now() - began.at > 20_000 ? Math.round((1 - share) / rate / 1000) : undefined })
      if (share === 1) return true
      await wait(this.o.every ?? 2000, o.signal)
    }
    return false
  }
}

/** Battle.net: which games belong to the account. */
export class BattleNet {
  readonly id = 'battlenet' as const
  readonly name = 'Battle.net'
  private web: Web
  constructor(private vault: Vault, page: Fetch, private keep: () => Promise<void>) { this.web = new Web(page, 'Battle.net') }

  who(): Who | undefined { return this.vault.get<{ who: Who }>('battlenet')?.who }

  async signIn(ask: AskSignIn): Promise<Who> {
    await ask({ store: 'Battle.net', partition: BNET_PARTITION, url: RENEW, found: (url) => (/^https:\/\/account\.battle\.net(:443)?\/(overview\/?)?([?#].*)?$/.test(url) ? 'ok' : undefined) })
    const r = await this.get('/api/overview').catch(() => null), tag = [r?.accountDetails?.battleTag, r?.battletag, r?.battleTag, r?.accountDetails?.battletag].find((x) => typeof x === 'string' && x)
    const who: Who = { id: String(tag ?? 'battlenet'), name: tag ? String(tag).split('#')[0]! : 'Battle.net' }
    await this.vault.set('battlenet', { who })
    void this.keep().catch(() => {})
    return who
  }
  async signOut() { await this.vault.set('battlenet', null) }

  private async get(what: string): Promise<any> {
    const go = () => this.web.json(`${HOME}${what}`, { headers: { Accept: 'application/json' } }), refused = (e: unknown) => e instanceof HttpError && ([401, 403].includes(e.status) || (e.status === 200 && !e.body))
    try { return await go() } catch (e) {
      if (!refused(e)) throw e
      // Opening the page once more renews the sign-in, as in a browser.
      await (await this.web.raw(RENEW, { headers: { Accept: 'text/html' } }).catch((x) => { if (x instanceof HttpError && x.status === 0) throw x; return null }))?.text().catch(() => '')
      try { const r = await go(); void this.keep().catch(() => {}); return r } catch (x) { if (refused(x)) throw new SignInOver('Battle.net'); throw x }
    }
  }

  async owned(): Promise<Owned[]> {
    const rows: any[] = (await this.get('/api/games-and-subs'))?.gameAccounts ?? [], out = new Map<string, Owned>()
    for (const r of rows) {
      const code = codeOf(Number(r?.titleId))
      if (!code || /^(App|BSAp|CLNT)$/.test(code)) continue
      const k = KNOWN[code], uid = k?.uid ?? code.toLowerCase(), art = (f?: string) => f && ART + f
      if (!out.has(uid)) out.set(uid, { id: uid, title: k?.name ?? cleanTitle(String(r.localizedGameName ?? code)), ids: [uid], cover: art(k?.cover), hero: art(k?.hero) })
    }
    return [...out.values()]
  }
}

/** On Windows the service is simply started. */
export const here = (env: Env): Ground => ({
  env, path: (p) => p,
  start: (exe, args) => new Promise((ok, no) => {
    const p = spawn(exe, args, { cwd: path.dirname(exe), stdio: 'ignore', detached: true, windowsHide: true })
    p.once('spawn', () => { p.unref(); ok(p) })
    p.once('error', () => no(new Error('Battle.net’s download service can’t be started. Open Battle.net once, then try again.')))
  }),
})
