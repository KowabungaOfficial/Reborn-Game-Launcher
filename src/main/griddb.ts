import type { Fetch } from './saves/manifest'
import type { AskSignIn } from './online/types'
import type { Vault } from './online/vault'

const API = 'https://www.steamgriddb.com/api/v2', KEYS = 'https://www.steamgriddb.com/profile/preferences/api'
export const GRIDDB_PARTITION = 'persist:signin-steamgriddb'
export interface GridPicture { id: number; url: string; thumb: string; by?: string; width: number; height: number }
export interface GridGame { id: number; name: string; year?: number }

/** SteamGridDB: covers and backgrounds made by players. Everybody uses it with a free key of their own. */
export class GridDb {
  constructor(private vault: Vault, private fetch: Fetch) {}
  get on() { return !!this.vault.get<{ key: string }>('steamgriddb')?.key }

  private async ask<T>(where: string, key = this.vault.get<{ key: string }>('steamgriddb')?.key): Promise<T | null> {
    const r = await this.fetch(`${API}/${where}`, { headers: { Authorization: `Bearer ${key ?? ''}`, Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) }).catch(() => { throw new Error('SteamGridDB can’t be reached right now.') })
    if (r.status === 404) return null
    if (r.status === 401 || r.status === 403) throw new Refused()
    const j: any = await r.json().catch(() => null)
    if (!r.ok || !j?.success) throw new Error(r.status === 429 ? 'SteamGridDB is asked too often right now. Try again in a minute.' : `SteamGridDB answered with an error (${r.status}).`)
    return j.data as T
  }
  private works = (key: string) => this.ask('search/autocomplete/portal', key).then(() => true, (e) => { if (e instanceof Refused) return false; throw e })

  /** With a key that the person typed in, or one that the launcher takes from their page there. */
  async connect(own: string | undefined, ask: AskSignIn): Promise<void> {
    let key = own?.trim()
    if (key) { if (!(await this.works(key))) throw new Error('SteamGridDB doesn’t know this key.') } else {
      const no = new Set<string>()
      await ask({
        store: 'SteamGridDB', url: KEYS, partition: GRIDDB_PARTITION, every: 1500,
        found: async (u, page) => {
          if (!/^https:\/\/(www\.)?steamgriddb\.com\/profile\/preferences\/api/i.test(u)) return undefined
          // Its keys are 32 signs from 0 to f. Only one that SteamGridDB itself takes counts.
          const text = (await page()).replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, ' ').replace(/https?:\/\/[^\s"'<>]+/g, ' ')
          for (const k of new Set(text.match(/(?<![\w/+=.-])[a-f0-9]{32}(?![\w/+=.-])/gi) ?? [])) {
            if (no.has(k) || no.size > 12) continue
            if (await this.works(k).catch(() => false)) { key = k; return 'yes' }
            no.add(k)
          }
          return undefined
        },
      })
      if (!key) throw new Error('SteamGridDB didn’t hand out a key.')
    }
    await this.vault.set('steamgriddb', { key })
  }
  forget() { return this.vault.set('steamgriddb', null) }

  /** The games it could be, the likeliest first. */
  async games(title: string, steam?: string): Promise<GridGame[]> {
    const shown = (g: any): GridGame => ({ id: Number(g.id), name: String(g.name), year: g.release_date ? new Date(g.release_date * 1000).getUTCFullYear() : undefined })
    const [exact, found] = await this.guard(() => Promise.all([steam ? this.ask<any>(`games/steam/${steam}`) : null, this.ask<any[]>(`search/autocomplete/${encodeURIComponent(title.replace(/[™®©]/g, '').trim())}`)]))
    const out = [...(exact ? [shown(exact)] : []), ...(found ?? []).map(shown)]
    return out.filter((g, i) => g.id && out.findIndex((x) => x.id === g.id) === i).slice(0, 8)
  }
  async pictures(game: number, kind: 'cover' | 'hero'): Promise<GridPicture[]> {
    const q = kind === 'cover' ? 'grids' : 'heroes', sizes = kind === 'cover' ? '600x900,342x482,660x930' : '1920x620,3840x1240,1600x650'
    const rows = await this.guard(() => this.ask<any[]>(`${q}/game/${Math.trunc(game)}?dimensions=${sizes}&types=static&nsfw=false&humor=any`))
    return (rows ?? []).filter((p) => ours(p.url) && ours(p.thumb)).slice(0, 50).map((p) => ({ id: Number(p.id), url: p.url, thumb: p.thumb, by: p.author?.name, width: Number(p.width) || 0, height: Number(p.height) || 0 }))
  }
  async get(url: string): Promise<Buffer> {
    if (!ours(url)) throw new Error('This picture isn’t from SteamGridDB.')
    const r = await this.fetch(url, { signal: AbortSignal.timeout(60_000) }).catch(() => null), b = r?.ok ? Buffer.from(await r.arrayBuffer()) : null
    if (!b || b.length < 1000 || b.length > 40_000_000 || !/^image\//.test(r!.headers.get('content-type') ?? '')) throw new Error('The picture couldn’t be downloaded.')
    return b
  }
  /** The key was taken back on their site: ask for a new one. */
  private async guard<T>(fn: () => Promise<T>): Promise<T> { try { return await fn() } catch (e) { if (e instanceof Refused) { await this.forget(); throw new Error('SteamGridDB doesn’t take the key any more. Connect it again.') } throw e } }
}
class Refused extends Error {}
const ours = (u: unknown) => { try { const x = new URL(String(u)); return x.protocol === 'https:' && /(^|\.)steamgriddb\.com$/.test(x.hostname) } catch { return false } }
