import path from 'node:path'
import type { Env } from '../env'
import { list, readText } from '../fsx'
import type { Fetch } from '../saves/manifest'
import type { AskSignIn, Friend, Owned, Trophy, Who } from './types'
import type { Vault } from './vault'
import { HttpError, SignInOver, Web } from './web'

export const ROCKSTAR_PARTITION = 'persist:shop-rockstar'
const API = 'https://scapi.rockstargames.com', CLUB = 'https://socialclub.rockstargames.com'
/** Games whose achievements Rockstar's site keeps, under the names that it uses. */
const LISTS: Record<string, string> = { gta5: 'gtav', gta5_gen9: 'gtav', rdr2: 'rdr2', gta4: 'gtaiv', mp3: 'mp3', lanoire: 'lan', lanoirevr: 'lanvr', gta3unreal: 'gta3unreal', gtavcunreal: 'gtavcunreal', gtasaunreal: 'gtasaunreal' }
/** The site's key is only good for a few minutes. It says itself until when. */
const goodUntil = (key: string) => { try { return Number(JSON.parse(Buffer.from(key.split('.')[1] ?? '', 'base64url').toString()).exp) * 1000 || 0 } catch { return 0 } }

/** What Rockstar's launcher has for the PC, under the names that it uses itself. `steam`: where the same game's cover is. */
export const TITLES: { id: string; title: string; exe: string; steam: number }[] = [
  { id: 'gta5_gen9', title: 'Grand Theft Auto V Enhanced', exe: 'GTA5_Enhanced.exe', steam: 3240220 },
  { id: 'gta5', title: 'Grand Theft Auto V', exe: 'GTA5.exe', steam: 271590 },
  { id: 'rdr2', title: 'Red Dead Redemption 2', exe: 'RDR2.exe', steam: 1174180 },
  { id: 'rdr', title: 'Red Dead Redemption', exe: 'RDR.exe', steam: 2668510 },
  { id: 'gta4', title: 'Grand Theft Auto IV', exe: 'GTAIV.exe', steam: 12210 },
  { id: 'gta3unreal', title: 'Grand Theft Auto III: The Definitive Edition', exe: 'Gameface/Binaries/Win64/LibertyCity.exe', steam: 1546970 },
  { id: 'gtavcunreal', title: 'Grand Theft Auto: Vice City – The Definitive Edition', exe: 'Gameface/Binaries/Win64/ViceCity.exe', steam: 1546990 },
  { id: 'gtasaunreal', title: 'Grand Theft Auto: San Andreas – The Definitive Edition', exe: 'Gameface/Binaries/Win64/SanAndreas.exe', steam: 1547000 },
  { id: 'gta3', title: 'Grand Theft Auto III', exe: 'gta3.exe', steam: 12100 },
  { id: 'gtavc', title: 'Grand Theft Auto: Vice City', exe: 'gta-vc.exe', steam: 12110 },
  { id: 'gtasa', title: 'Grand Theft Auto: San Andreas', exe: 'gta_sa.exe', steam: 12120 },
  { id: 'mp3', title: 'Max Payne 3', exe: 'MaxPayne3.exe', steam: 204100 },
  { id: 'lanoire', title: 'L.A. Noire', exe: 'LANoire.exe', steam: 110800 },
  { id: 'lanoirevr', title: 'L.A. Noire: The VR Case Files', exe: 'LANoireVR.exe', steam: 722230 },
  { id: 'bully', title: 'Bully: Scholarship Edition', exe: 'Bully.exe', steam: 12200 },
]

/**
 * Reads the notes that Rockstar's launcher makes for itself. For every game it says "on branch" when the account has it,
 * and "no branches" when not. What stands further down is newer.
 */
export function ownedFrom(log: string): Map<string, boolean> {
  const out = new Map<string, boolean>(), known = new Set(TITLES.map((t) => t.id))
  for (const line of log.split(/\r?\n/)) {
    const yes = /\bon branch\b/i.test(line)
    if (!yes && !/\bno branches\b/i.test(line)) continue
    const id = [...line.matchAll(/([a-z0-9]+(?:_[a-z0-9]+)*)\s*:/gi)].map((m) => m[1]!.toLowerCase()).find((x) => known.has(x))
    if (id) out.set(id, yes)
  }
  return out
}

/**
 * Rockstar Games. Its website doesn't tell which games someone has, so the launcher goes by what Rockstar's own launcher
 * noted on this PC after the person signed in there. That launcher also has to download and start the games.
 */
export class Rockstar {
  readonly id = 'rockstar' as const
  readonly name = 'Rockstar Games'
  private web: Web
  /** `cookie`: what the site noted under a name. */
  constructor(private vault: Vault, private ground: () => Promise<Env | null>, pageFetch: Fetch, private cookie: (url: string, name: string) => Promise<string | undefined>, private keep: () => Promise<void>) { this.web = new Web(pageFetch, this.name) }

  who() { return this.vault.get<{ who: Who }>('rockstar')?.who }
  /** Who is signed in on Rockstar's site, which has the friends and the achievements. */
  person() { return this.vault.get<{ person?: Who }>('rockstar')?.person }
  async signIn(): Promise<Who> { const who = { id: 'rockstar', name: 'Rockstar Games Launcher' }; await this.vault.set('rockstar', { ...this.vault.get<object>('rockstar'), who }); return who }

  // ------------------------------------------------------------ friends and achievements, from Rockstar's site

  private asking: Promise<string> | null = null
  private key(fresh = false): Promise<string> {
    return (this.asking ??= (async () => {
      const old = await this.cookie(CLUB, 'BearerToken')
      if (!old) throw new SignInOver(this.name)
      if (!fresh && goodUntil(old) > Date.now() + 45_000) return old
      // The site renews it in the same way while someone looks at it.
      await this.web.raw(`${CLUB}/connect/refreshaccess`, { method: 'POST', body: `accessToken=${encodeURIComponent(old)}`, headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' } })
        .catch((e) => { if (e instanceof HttpError && [400, 401, 403].includes(e.status)) throw new SignInOver(this.name); throw e })
      const now = await this.cookie(CLUB, 'BearerToken')
      if (!now || goodUntil(now) <= Date.now()) throw new SignInOver(this.name)
      void this.keep().catch(() => {})
      return now
    })().finally(() => { this.asking = null }))
  }
  private async ask(where: string): Promise<any> {
    for (let again = false; ; again = true) {
      const k = await this.key(again)
      try {
        const r = await this.web.json<any>(`${API}/${where}`, { headers: { Authorization: `Bearer ${k}`, 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' } })
        if (r?.status === false) throw new HttpError(Number(r.error?.code) === 401 ? 401 : 200, `${this.name} answered with an error (${r.error?.code ?? '?'}).`, r)
        return r
      } catch (e) { if (!again && e instanceof HttpError && [401, 403].includes(e.status)) continue; throw e }
    }
  }

  async signInWeb(ask: AskSignIn): Promise<Who> {
    let who: Who | undefined
    await ask({
      store: this.name, partition: ROCKSTAR_PARTITION, url: 'https://signin.rockstargames.com/connect/authorize/socialclub?lang=en-US&returnUrl=/', every: 1500,
      found: async () => {
        const k = await this.cookie(CLUB, 'BearerToken')
        if (!k || goodUntil(k) <= Date.now()) return undefined
        const a = (await this.web.json<any>(`${API}/profile/getbasicprofile`, { headers: { Authorization: `Bearer ${k}`, 'X-Requested-With': 'XMLHttpRequest' } })).accounts?.[0]?.rockstarAccount
        if (!a?.rockstarId) return undefined
        who = { id: String(a.rockstarId), name: String(a.displayName ?? 'Rockstar'), avatar: a.avatarUrl ? new URL(a.avatarUrl, 'https://a.rsg.sc/').href : a.displayName ? `https://a.rsg.sc/n/${encodeURIComponent(String(a.displayName).toLowerCase())}/l` : undefined }
        return 'yes'
      },
    })
    if (!who) throw new Error('Rockstar Games didn’t accept the sign-in.')
    await this.keep()
    await this.vault.set('rockstar', { ...this.vault.get<object>('rockstar'), person: who })
    return who
  }
  async signOutWeb() { const v = this.vault.get<{ who: Who }>('rockstar'); if (v) await this.vault.set('rockstar', { who: v.who }) }

  /** Rockstar lists friends, but tells only its own games who is there. */
  async friends(): Promise<Friend[]> {
    if (!this.person()) return []
    const out = new Map<string, Friend>()
    for (let page = 0; page < 40; page++) {
      const r = (await this.ask(`friends/getFriendsFiltered?onlineService=sc&nickname=&pageIndex=${page}&pageSize=30`))?.rockstarAccountList, rows: any[] = r?.rockstarAccounts ?? []
      for (const f of rows) if (f?.rockstarId && f.displayName) out.set(String(f.rockstarId), { id: String(f.rockstarId), name: String(f.displayName), avatar: `https://a.rsg.sc/n/${encodeURIComponent(String(f.displayName).toLowerCase())}/l`, state: 'unknown' })
      if (rows.length < 30 || out.size >= Number(r?.totalFriends ?? 0)) break
    }
    return [...out.values()]
  }

  private names = new Map<string, Promise<any[]>>()
  /** `id`: the name that Rockstar's launcher has for the game. */
  async trophies(id: string): Promise<Trophy[]> {
    const list = LISTS[id], me = this.person()
    if (!list || !me) return []
    if (!this.names.has(list)) { const p = this.ask(`achievements/all?title=${list}&platform=pc`).then((r) => (Array.isArray(r?.achievements) ? r.achievements : []) as any[]); p.catch(() => this.names.delete(list)); this.names.set(list, p) }
    const all = await this.names.get(list)!, got = (await this.ask(`achievements/awardedAchievements?title=${list}&platform=pc&rockstarId=${encodeURIComponent(me.id)}`))?.awardedAchievements ?? {}
    return all.filter((a) => a?.name).map((a, i): Trophy => {
      // They are numbered from 1, in the order of the list.
      const key = String(a.id ?? a.achievementId ?? i + 1), g = got[key], at = g?.dateAchieved ? Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(g.dateAchieved) ? g.dateAchieved : `${g.dateAchieved}Z`) : NaN, icon = a.imageUrl ?? a.image ?? a.iconUrl
      return { id: key, name: String(a.name), about: a.description || a.desc || undefined, icon: typeof icon === 'string' && icon ? (icon.startsWith('//') ? `https:${icon}` : icon) : undefined, done: !!g, at: Number.isFinite(at) ? at : undefined }
    })
  }

  // ------------------------------------------------------------ games

  async signOut() { await this.vault.set('rockstar', null) }

  async owned(): Promise<Owned[]> {
    const env = await this.ground()
    if (!env) return []
    const have = new Map<string, boolean>()
    for (const docs of [...new Set([env.documents, path.join(env.home, 'Documents'), path.join(env.home, 'OneDrive', 'Documents')])]) {
      const dir = path.join(docs, 'Rockstar Games', 'Launcher')
      // launcher.log is the latest, launcher.01.log the one before it.
      const files = (await list(dir)).filter((f) => f.isFile() && /^launcher(\.\d+)?\.log$/i.test(f.name)).map((f) => f.name).sort((a, b) => (/\.(\d+)\./.exec(b)?.[1] ?? '0').localeCompare(/\.(\d+)\./.exec(a)?.[1] ?? '0', undefined, { numeric: true }))
      for (const f of files) for (const [id, yes] of ownedFrom((await readText(path.join(dir, f))) ?? '')) have.set(id, yes)
    }
    return TITLES.filter((t) => have.get(t.id)).map((t) => ({ id: t.id, ids: [t.id], title: t.title, cover: `https://shared.steamstatic.com/store_item_assets/steam/apps/${t.steam}/library_600x900.jpg` }))
  }
}
