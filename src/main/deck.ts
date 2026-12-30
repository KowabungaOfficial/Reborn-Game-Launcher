import { existsSync, readdirSync, readFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Fetch } from './saves/manifest'
import { readJson, writeAtomic } from './fsx'

export interface Device {
  /** A handheld or console that runs SteamOS, by the name people know it by. */
  name?: string
  /** Steam's own fullscreen session, as on the Steam Deck. There is no desktop, no tray and no other window around. */
  gaming: boolean
}
const dmi = (f: string) => { try { return readFileSync(`/sys/class/dmi/id/${f}`, 'utf8').trim() } catch { return '' } }

/** What this runs on. Bazzite and others start the same session as SteamOS, so they count too. */
export function deviceOf(env: NodeJS.ProcessEnv = process.env, vendor = process.platform === 'linux' ? dmi('sys_vendor') : '', product = process.platform === 'linux' ? dmi('product_name') : ''): Device {
  if (process.platform !== 'linux' && env === process.env) return { gaming: false }
  const gaming = [env.XDG_CURRENT_DESKTOP, env.XDG_SESSION_DESKTOP].some((x) => /^gamescope/i.test(x ?? '')) || env.SteamGamepadUI === '1', valve = /valve/i.test(vendor)
  const name = env.SteamDeck === '1' || (valve && /jupiter|galileo/i.test(product)) ? 'Steam Deck' : valve ? 'Steam Machine' : gaming ? product && !/^(system|to be filled|default|all series|standard)/i.test(product) ? product : 'this device' : undefined
  return { name, gaming }
}

/** This PC can be started into Steam's fullscreen session, whether it is right now or not. */
export function hasGamingMode(sessions = '/usr/share/wayland-sessions', select = '/usr/bin/steamos-session-select'): boolean {
  try { if (readdirSync(sessions).some((f) => /^gamescope/i.test(f))) return true } catch { /* no such folder */ }
  return existsSync(select)
}

/** Steam's keyboard. In its fullscreen session it types into whatever has the focus. */
export const KEYBOARD = { open: 'steam://open/keyboard?XPosition=0&YPosition=0&Width=0&Height=0&Mode=0', close: 'steam://close/keyboard' }

export type Rating = 'verified' | 'playable' | 'unsupported'
const RATINGS: Record<number, Rating> = { 1: 'unsupported', 2: 'playable', 3: 'verified' }
const DAY = 24 * 3600_000

/** Valve's own test results for the Steam Deck, for every game that Steam sells. */
export class Ratings {
  private known: Record<string, [number, number]> = {}
  private busy = false
  constructor(private file: string, private fetch: Fetch) {}
  async init() { this.known = (await readJson(this.file)) ?? {} }
  of(app: string | undefined): Rating | undefined { return app ? RATINGS[this.known[app]?.[0] ?? 0] : undefined }

  /** Asks for the ones that aren't known, a hundred at a time. Returns true when something new came, and null when it was still busy with others. */
  async look(apps: string[]): Promise<boolean | null> {
    if (this.busy) return null
    const now = Date.now(), todo = [...new Set(apps)].filter((a) => { const k = this.known[a]; return /^\d{1,10}$/.test(a) && (!k || now - k[1] > (k[0] ? 30 : 7) * DAY) })
    if (!todo.length) return false
    this.busy = true
    let news = false
    try {
      for (let i = 0; i < todo.length; i += 100) {
        const part = todo.slice(i, i + 100), q = new URLSearchParams({ input_json: JSON.stringify({ ids: part.map((a) => ({ appid: Number(a) })), context: { language: 'english', country_code: 'US' }, data_request: { include_platforms: true } }) })
        const r = await this.fetch(`https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?${q}`, { signal: AbortSignal.timeout(25_000) }).catch(() => null)
        if (!r?.ok) break
        const rows: any[] = ((await r.json().catch(() => null)) as any)?.response?.store_items ?? []
        for (const a of part) this.known[a] = [0, now]
        for (const x of rows) { const n = Number(x?.platforms?.steam_deck_compat_category) || 0; if (x?.appid ?? x?.id) { this.known[String(x.appid ?? x.id)] = [n, now]; news ||= n > 0 } }
      }
      await writeAtomic(this.file, JSON.stringify(this.known))
    } finally { this.busy = false }
    return news
  }
}

export type Tier = 'platinum' | 'gold' | 'silver' | 'bronze' | 'borked' | 'native' | 'pending'
export interface Reports { app: string; tier: Tier; /** What the newest reports say, when that is something else. */ now?: Tier; total: number }

/** How well a Steam game runs with Proton, from the people who report it on protondb.com. Asked for one game at a time, when its page opens. */
export class ProtonDb {
  private known: Record<string, [tier: string, now: string, total: number, at: number]> = {}
  private busy = new Map<string, Promise<void>>()
  constructor(private file: string, private fetch: Fetch) {}
  async init() { this.known = (await readJson(this.file)) ?? {} }
  async of(app: string): Promise<Reports | null> {
    if (!/^\d{1,10}$/.test(app)) return null
    const k = this.known[app]
    if (!k || Date.now() - k[3] > 7 * DAY) {
      let p = this.busy.get(app)
      if (!p) this.busy.set(app, (p = this.look(app).finally(() => this.busy.delete(app))))
      // What was known last week will do for now.
      if (!k) await p
    }
    const [tier, now, total] = this.known[app] ?? ['', '', 0]
    return /^(platinum|gold|silver|bronze|borked|native|pending)$/.test(tier) && total > 0 ? { app, tier: tier as Tier, now: now && now !== tier && now !== 'pending' ? (now as Tier) : undefined, total } : null
  }
  private async look(app: string) {
    const r = await this.fetch(`https://www.protondb.com/api/v1/reports/summaries/${app}.json`, { signal: AbortSignal.timeout(15_000) }).catch(() => null)
    // 404: nobody has reported this game yet.
    const j: any = r?.ok ? await r.json().catch(() => null) : r?.status === 404 ? {} : null
    if (!j) return
    this.known[app] = [String(j.tier ?? ''), String(j.trendingTier ?? ''), Number(j.total) || 0, Date.now()]
    await writeAtomic(this.file, JSON.stringify(this.known)).catch(() => {})
  }
}

/** Drives besides the one with the home folder: an SD card, a second disk. */
export async function otherDrives(): Promise<string[]> {
  const rows = (await fs.readFile('/proc/mounts', 'utf8').catch(() => '')).split('\n').map((l) => l.split(' ')), out: string[] = []
  for (const [, at = '', kind = ''] of rows) {
    const p = at.replace(/\\040/g, ' ')
    if (/^\/(mnt|media|run\/media)\/.+/.test(p) && /^(ext4|btrfs|f2fs|xfs|ntfs3?|fuseblk|exfat|bcachefs)$/.test(kind) && (await fs.access(p, fs.constants.W_OK).then(() => true, () => false))) out.push(path.join(p, 'Games'))
  }
  return [...new Set(out)]
}
