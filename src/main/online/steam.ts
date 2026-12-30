import type { Fetch } from '../saves/manifest'
import type { AskSignIn, Friend, Owned, Trophy, Who } from './types'
import type { Vault } from './vault'
import { chunks, form, HttpError, SignInOver, Web } from './web'

const API = 'https://api.steampowered.com'
const PAGE = 'https://store.steampowered.com/explore/'
const ICONS = 'https://steamcdn-a.akamaihd.net/steamcommunity/public/images/apps'
export const STEAM_PARTITION = 'persist:signin-steam'

interface Saved { who: Who; token: string; at: number }

const unescapeHtml = (s: string) => s.replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
const attribute = (html: string, name: string): any => { const m = new RegExp(`${name}="([^"]*)"`).exec(html); try { return m ? JSON.parse(unescapeHtml(m[1]!)) : null } catch { return null } }

/** The store page of someone who is signed in carries a key for Steam's own services. */
export function readStorePage(html: string): { id: string; token: string; name?: string } | null {
  const user = attribute(html, 'data-userinfo'), conf = attribute(html, 'data-store_user_config')
  return user?.logged_in && user.steamid && conf?.webapi_token ? { id: String(user.steamid), token: conf.webapi_token, name: user.account_name } : null
}

/** Friends, hours and achievements from Steam. Downloads are Steam's own job: see steamclient.ts. */
export class Steam {
  readonly id = 'steam' as const
  readonly name = 'Steam'
  private web: Web
  private renewing: Promise<string> | null = null

  /** `page` fetches with the cookies of the sign-in window. */
  constructor(private vault: Vault, fetch: Fetch, private page: Fetch) { this.web = new Web(fetch, 'Steam') }

  who() { return this.vault.get<Saved>('steam')?.who }

  async signIn(ask: AskSignIn): Promise<Who> {
    const found = JSON.parse(await ask({
      store: 'Steam', url: `https://store.steampowered.com/login/?redir=${encodeURIComponent('explore/')}`, partition: STEAM_PARTITION,
      async found(url, page) {
        if (!/^https:\/\/store\.steampowered\.com\//.test(url) || /\/login/.test(url)) return undefined
        const r = readStorePage(await page())
        return r ? JSON.stringify(r) : undefined
      },
    })) as NonNullable<ReturnType<typeof readStorePage>>
    await this.vault.set('steam', { who: { id: found.id, name: found.name ?? 'Steam' }, token: found.token, at: Date.now() } satisfies Saved)
    return this.refreshWho()
  }

  async signOut() { await this.vault.set('steam', null) }

  async refreshWho(): Promise<Who> {
    const s = this.saved()
    const me = (await this.people([s.who.id]))[0]
    const who = me ? { id: s.who.id, name: me.name, avatar: me.avatar } : s.who
    await this.vault.set('steam', { ...this.saved(), who })
    return who
  }

  private saved() { const s = this.vault.get<Saved>('steam'); if (!s) throw new SignInOver('Steam'); return s }

  /** The key lasts a day. The sign-in itself lasts for months, so a new key comes from the store page. */
  private async token(fresh = false): Promise<string> {
    const s = this.saved()
    if (!fresh && Date.now() - s.at < 12 * 3600_000) return s.token
    this.renewing ??= (async () => {
      const r = await this.page(PAGE, { signal: AbortSignal.timeout(25_000) }).catch(() => null)
      if (!r?.ok) { if (!fresh) return s.token; throw new HttpError(0, 'Steam can’t be reached right now.') }
      const now = readStorePage(await r.text())
      if (!now || now.id !== s.who.id) throw new SignInOver('Steam')
      await this.vault.set('steam', { ...this.saved(), token: now.token, at: Date.now() })
      return now.token
    })().finally(() => { this.renewing = null })
    return this.renewing
  }

  private async call<T = any>(method: string, args: Record<string, string | number> = {}, input?: unknown): Promise<T> {
    const go = async (token: string) => {
      const q = form({ access_token: token, ...Object.fromEntries(Object.entries(args).map(([k, v]) => [k, String(v)])), ...(input ? { input_json: JSON.stringify(input) } : {}) })
      return this.web.json<T>(`${API}/${method}/?${q}`)
    }
    try { return await go(await this.token()) } catch (e) {
      if (e instanceof HttpError && (e.status === 401 || e.status === 403)) return go(await this.token(true))
      throw e
    }
  }

  async owned(): Promise<Owned[]> {
    const r = await this.call('IPlayerService/GetOwnedGames/v1', { steamid: this.saved().who.id, include_appinfo: 1, include_played_free_games: 1, include_extended_appinfo: 1 })
    return (r?.response?.games ?? []).filter((g: any) => g.appid && g.name).map((g: any): Owned => ({ id: String(g.appid), title: g.name, minutes: g.playtime_forever || undefined, last: g.rtime_last_played ? g.rtime_last_played * 1000 : undefined }))
  }

  /** Unlocked and total per game, for many games at once. */
  async progress(ids: string[]): Promise<Map<string, { unlocked: number; total: number }>> {
    const out = new Map<string, { unlocked: number; total: number }>()
    for (const part of chunks(ids, 100)) {
      const r = await this.call('IPlayerService/GetAchievementsProgress/v1', {}, { steamid: this.saved().who.id, language: 'english', appids: part.map(Number), include_unvetted_apps: true })
      for (const a of r?.response?.achievement_progress ?? []) if (a.total) out.set(String(a.appid), { unlocked: a.unlocked ?? 0, total: a.total })
    }
    return out
  }

  async trophies(appid: string): Promise<Trophy[]> {
    const all: any[] = (await this.call('IPlayerService/GetGameAchievements/v1', { appid, language: 'english' }))?.response?.achievements ?? []
    if (!all.length) return []
    const steamid = this.saved().who.id
    const mine = new Map<string | number, number>()
    try {
      const r = await this.call('IPlayerService/GetUserAchievements/v1', { steamid, appid })
      for (const a of r.response?.achievements ?? []) if (a.unlocked) mine.set(a.internal_key ?? 0, a.unlock_time || 1)
    } catch (e) {
      if (e instanceof SignInOver) throw e
      // The older service names achievements instead of numbering them.
      const r = await this.call('ISteamUserStats/GetPlayerAchievements/v1', { steamid, appid }).catch((x) => { if (x instanceof HttpError && [400, 403].includes(x.status)) return null; throw x })
      for (const a of r?.playerstats?.achievements ?? []) if (a.achieved) mine.set(a.apiname, a.unlocktime || 1)
    }
    return all.map((a): Trophy => {
      const at = mine.get(a.internal_name) ?? mine.get(a.internal_key ?? 0)
      return { id: a.internal_name, name: a.localized_name || a.internal_name, about: a.localized_desc || undefined, icon: a.icon && `${ICONS}/${appid}/${a.icon}`, gray: a.icon_gray && `${ICONS}/${appid}/${a.icon_gray}`, done: !!at, at: at && at > 1 ? at * 1000 : undefined, hidden: !!a.hidden && !at, rarity: a.player_percent_unlocked ? Number(a.player_percent_unlocked) : undefined }
    })
  }

  private async people(ids: string[]): Promise<Friend[]> {
    const out: Friend[] = []
    for (const part of chunks(ids, 100)) {
      const r = await this.call('ISteamUser/GetPlayerSummaries/v2', { steamids: part.join(',') })
      for (const p of r?.response?.players ?? []) {
        const game = p.gameextrainfo || undefined, state = p.personastate ?? 0, server = p.gameserverip && !/^0\.|:0$/.test(p.gameserverip) ? String(p.gameserverip) : undefined
        out.push({ id: String(p.steamid), name: p.personaname, avatar: p.avatarmedium, state: game || p.gameid ? 'playing' : !state ? 'offline' : [2, 3, 4].includes(state) ? 'away' : 'online', game, ref: p.gameid && String(p.gameid), last: p.lastlogoff ? p.lastlogoff * 1000 : undefined, join: p.gameid && (p.lobbysteamid || server) ? { app: String(p.gameid), lobby: p.lobbysteamid ? String(p.lobbysteamid) : undefined, server } : undefined })
      }
    }
    return out
  }

  /** What Steam's chat page gets for its line. The cookies of the sign-in window are enough. */
  async chatKey(): Promise<{ id: string; account: string; token: string }> {
    const at = 'https://steamcommunity.com/chat/clientjstoken', ask = async (url: string): Promise<any> => {
      const r = await this.page(url, { signal: AbortSignal.timeout(20_000) }).catch(() => null)
      if (!r?.ok) throw new HttpError(0, 'Steam’s chat can’t be reached right now.')
      return r.json().catch(() => null)
    }
    // The community's part of the sign-in only lasts a day. Steam's pages renew it at this address, and so does the launcher.
    const renew = async () => (await ask(`https://login.steampowered.com/jwt/refresh?redir=${encodeURIComponent(at)}`).catch(() => null)) ?? ask(at)
    let j = await ask(at)
    if (!j?.logged_in) j = await renew()
    if (!j?.logged_in || !j.token || String(j.steamid) !== this.saved().who.id) throw new Error('Steam’s chat needs a fresh sign-in. Sign out of Steam in the settings and in again.')
    return { id: String(j.steamid), account: String(j.account_name), token: String(j.token) }
  }
  /** Steam's own machines for the chat, the least busy ones first. The key only goes to those. */
  async chatServers(): Promise<string[]> {
    const r = await this.web.json(`${API}/ISteamDirectory/GetCMListForConnect/v1/?${form({ cellid: '0', cmtype: 'websockets', realm: 'steamglobal' })}`), all: any[] = Object.values(r?.response?.serverlist ?? {})
    return all.filter((s) => s?.type === 'websockets' && (!s.realm || s.realm === 'steamglobal') && /^[\w-]+(\.[\w-]+)*\.steamserver\.net(:\d+)?$/i.test(s.endpoint ?? '')).sort((a, b) => (a.wtd_load ?? 0) - (b.wtd_load ?? 0)).slice(0, 6).map((s) => String(s.endpoint))
  }
  /** How the person shows up right now: 1 online, 3 away and so on. Whoever is offline or invisible stays that way (7). */
  async presence(): Promise<number> { const s = (await this.people([this.saved().who.id]))[0]?.state; return !s || s === 'offline' ? 7 : s === 'away' ? 3 : 1 }

  async friends(): Promise<Friend[]> {
    let ids: string[]
    try {
      const r = await this.call('IFriendsListService/GetFriendsList/v1')
      ids = (r?.response?.friendslist?.friends ?? []).filter((f: any) => f.efriendrelationship === 3).map((f: any) => String(f.ulfriendid))
    } catch (e) {
      if (e instanceof SignInOver) throw e
      const r = await this.call('ISteamUser/GetFriendList/v1', { steamid: this.saved().who.id, relationship: 'friend' })
      ids = (r?.friendslist?.friends ?? []).map((f: any) => String(f.steamid))
    }
    return ids.length ? this.people(ids) : []
  }
}

