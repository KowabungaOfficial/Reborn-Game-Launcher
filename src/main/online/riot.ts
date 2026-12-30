import https from 'node:https'
import path from 'node:path'
import type { Env } from '../env'
import { isDir, isFile, readJson, readText, subdirs } from '../fsx'
import type { Friend, Owned, Trophy, Who } from './types'
import type { Vault } from './vault'

const get = (host: string, file: string) => `https://${host}.secure.dyn.riotcdn.net/channels/public/x/installer/current/${file}.exe`
/** Riot's games for the PC. All of them are free. `setup`: brings the Riot Client along when it isn't there yet. */
export const PRODUCTS: { id: string; title: string; exe: string; setup?: string }[] = [
  { id: 'league_of_legends', title: 'League of Legends', exe: 'LeagueClient.exe', setup: get('lol', 'live.na') },
  { id: 'valorant', title: 'VALORANT', exe: 'VALORANT.exe', setup: get('valorant', 'live.live.na') },
  { id: 'teamfighttactics', title: 'Teamfight Tactics', exe: 'LeagueClient.exe' },
  { id: 'bacon', title: 'Legends of Runeterra', exe: 'LoR.exe', setup: get('bacon', 'live.live.americas') },
  { id: 'lion', title: '2XKO', exe: '2XKO.exe', setup: get('lion', 'live.live.am') },
]
export const RIOT_SIGNER = /O="?Riot Games/i
const riotData = (env: Env) => path.join(env.programData, 'Riot Games')

export async function riotClient(env: Env): Promise<string | undefined> {
  const j = await readJson(path.join(riotData(env), 'RiotClientInstalls.json'))
  for (const p of [j?.rc_live, j?.rc_default, ...Object.values(j?.patchlines ?? {}), 'C:\\Riot Games\\Riot Client\\RiotClientServices.exe']) if (typeof p === 'string' && p && (await isFile(env.local(p)))) return path.normalize(env.local(p))
  return undefined
}
export const riotArgs = (id: string) => `--launch-product=${id} --launch-patchline=live`

/** What the Riot Client has installed, from its own notes. */
export async function riotInstalled(env: Env): Promise<{ id: string; title: string; dir: string; ready: boolean }[]> {
  const out: { id: string; title: string; dir: string; ready: boolean }[] = []
  for (const d of await subdirs(path.join(riotData(env), 'Metadata'))) {
    const [id, line] = path.basename(d).split('.'), p = PRODUCTS.find((x) => x.id === id)
    if (!p || line !== 'live') continue
    const at = /^product_install_full_path:\s*"?([^"\r\n]+?)"?\s*$/m.exec((await readText(path.join(d, `${path.basename(d)}.product_settings.yaml`))) ?? '')?.[1]
    if (!at || !(await isDir(env.local(at)))) continue
    const dir = path.normalize(env.local(at))
    out.push({ id: p.id, title: p.title, dir, ready: await isFile(path.join(dir, p.exe)) })
  }
  return out
}

export type AskLocal = (note: string, where: string, method?: string, body?: unknown) => Promise<any>
/** Riot's own programs answer questions on this PC. The note next to them says where, and with which password. */
export const askLocal: AskLocal = async (note, where, method = 'GET', body) => {
  const [, , port, password] = ((await readText(note)) ?? '').trim().split(':')
  if (!port || !password || !/^\d+$/.test(port)) return null
  return new Promise((ok) => {
    // Its certificate is made by the program itself, and the question never leaves this PC.
    const text = body === undefined ? undefined : JSON.stringify(body)
    const q = https.request({ host: '127.0.0.1', port: Number(port), path: where, method, rejectUnauthorized: false, timeout: 8000, headers: { Authorization: `Basic ${Buffer.from(`riot:${password}`).toString('base64')}`, Accept: 'application/json', ...(text ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) } : {}) } }, (r) => {
      const bits: Buffer[] = []
      r.on('data', (d) => bits.push(d))
      r.on('end', () => { const t = Buffer.concat(bits).toString('utf8'); try { ok(Math.floor((r.statusCode ?? 0) / 100) === 2 ? (t.trim() ? JSON.parse(t) : {}) : null) } catch { ok(null) } })
      r.on('error', () => ok(null))
    })
    q.on('timeout', () => q.destroy())
    q.on('error', () => ok(null))
    q.end(text)
  })
}
const PLAYS: Record<string, string> = { valorant: 'VALORANT', league_of_legends: 'League of Legends', bacon: 'Legends of Runeterra', lion: '2XKO' }
const ICONS = 'https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default'

/** Riot Games. There is nothing to sign in to here: the games are free, and the Riot Client asks for the account itself. */
export class Riot {
  readonly id = 'riot' as const
  readonly name = 'Riot Games'
  constructor(private vault: Vault, private env: Env, private local: AskLocal = askLocal) {}
  who() { return this.vault.get<{ who: Who }>('riot')?.who }
  async signIn(): Promise<Who> { const who = { id: 'riot', name: 'Riot Client' }; await this.vault.set('riot', { who }); return who }
  async signOut() { this.known = null; await this.vault.set('riot', null) }

  private known: Friend[] | null = null
  /** Only while the Riot Client is open. Afterwards everybody counts as offline. */
  async friends(): Promise<Friend[] | null> {
    const note = path.join(this.env.localAppData, 'Riot Games', 'Riot Client', 'Config', 'lockfile'), list = await this.local(note, '/chat/v4/friends')
    if (!Array.isArray(list?.friends)) return this.known && (this.known = this.known.map((f) => ({ ...f, state: 'offline' as const, game: undefined, ref: undefined })))
    const there = new Map<string, any>()
    // Somebody can be there twice, in the client and in a game: the game says more.
    for (const p of (await this.local(note, '/chat/v4/presences'))?.presences ?? []) if (p?.puuid && (!there.has(p.puuid) || PLAYS[p.product])) there.set(p.puuid, p)
    return (this.known = list.friends.filter((f: any) => f?.puuid && f.game_name).map((f: any): Friend => {
      const p = there.get(f.puuid), game = p && PLAYS[p.product], state = String(p?.state ?? '')
      return { id: String(f.puuid), name: `${f.game_name}${f.game_tag ? `#${f.game_tag}` : ''}`, state: !p || state === 'offline' ? 'offline' : game && state !== 'mobile' ? 'playing' : state === 'chat' ? 'online' : 'away', game: state === 'mobile' ? undefined : game, ref: state === 'mobile' ? undefined : game && p.product, last: Number(f.last_online_ts) || undefined }
    }))
  }

  /** League calls them challenges. Its client tells them while it is open; the other games have nothing like it. */
  async trophies(id: string): Promise<Trophy[] | null> {
    if (id !== 'league_of_legends') return null
    const dir = (await riotInstalled(this.env)).find((x) => x.id === id)?.dir, r = dir && (await this.local(path.join(dir, 'lockfile'), '/lol-challenges/v1/challenges/local-player'))
    if (!r || typeof r !== 'object') return null
    return Object.values<any>(r).filter((c) => c?.id && c.name && !c.isCapstone).map((c): Trophy => {
      const done = !!c.currentLevel && c.currentLevel !== 'NONE', icons = c.levelToIconPath ?? {}, icon = icons[done ? c.currentLevel : 'IRON'] ?? Object.values(icons)[0], next = Number(c.nextThreshold)
      return {
        id: String(c.id), name: done ? `${c.name}, ${String(c.currentLevel)[0]}${String(c.currentLevel).slice(1).toLowerCase()}` : String(c.name), about: String(c.descriptionShort || c.description || '').replace(/<[^>]+>/g, '') || undefined,
        icon: typeof icon === 'string' ? ICONS + icon.replace(/^\/lol-game-data\/assets/i, '').toLowerCase() : undefined, done, at: done && Number(c.currentLevelAchievedTime) > 0 ? Number(c.currentLevelAchievedTime) : undefined, share: !done && next > 0 ? Math.min(1, Number(c.currentValue ?? 0) / next) : undefined,
      }
    })
  }
  async owned(): Promise<Owned[]> { const client = await riotClient(this.env); return PRODUCTS.filter((p) => p.setup || client).map((p) => ({ id: p.id, ids: [p.id], title: p.title })) }
}
