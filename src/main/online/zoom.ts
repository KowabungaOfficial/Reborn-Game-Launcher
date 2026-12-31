import fs from 'node:fs/promises'
import path from 'node:path'
import type { SevenZip } from '../archives'
import { list } from '../fsx'
import type { Fetch } from '../saves/manifest'
import { FETCHED, folderFor, moveInto, onlyFolder, sameVersion } from './place'
import { Fatal, Gauge, toDisk, unpackAll } from './pull'
import { startOf } from './start'
import type { AskSignIn, Own, Owned, Plan, Target, Who, Work } from './types'
import type { Vault } from './vault'
import { HttpError, SignInOver, Web } from './web'

const SITE = 'https://www.zoom-platform.com'
export const ZOOM_PARTITION = 'persist:signin-zoom'

interface ZoomFile { id: string; name: string; size: number }
interface Kept { token: string; who: Who }

/** Runs ZOOM Platform's setups: through Windows, or in the game's own Proton prefix. */
export interface SetupRunner { (w: Work, files: string[], dir: string, quiet: boolean): Promise<void> }

const UNITS: Record<string, number> = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 }
/** The store writes sizes as text, such as "1.4 GB". */
export function sizeOf(v: unknown): number {
  if (typeof v === 'number') return v
  const m = /([\d.,]+)\s*([kmgt]?i?b)?/i.exec(String(v ?? ''))
  if (!m) return 0
  const n = Number(m[1]!.replace(/,(?=\d{3}(\D|$))/g, '').replace(',', '.'))
  return Math.round((Number.isFinite(n) ? n : 0) * (UNITS[(m[2] ?? 'b').toLowerCase().replace('i', '')] ?? 1))
}

/** ZOOM Platform. Its games are setups without copy protection: the launcher fetches them and runs them. */
export class Zoom {
  readonly id = 'zoom' as const
  readonly name = 'ZOOM Platform'
  private web: Web
  constructor(private vault: Vault, private fetch: Fetch, private seven: SevenZip, private run: SetupRunner) { this.web = new Web(fetch, this.name) }

  who() { return this.vault.get<Kept>('zoom')?.who }

  private async ask<T>(where: string, token = this.vault.get<Kept>('zoom')?.token): Promise<T> {
    if (!token) throw new SignInOver(this.name)
    try { return await this.web.json<T>(`${SITE}/li/${where}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } }) } catch (e) { if (e instanceof HttpError && e.status === 401) throw new SignInOver(this.name); throw e }
  }

  async signIn(ask: AskSignIn): Promise<Who> {
    const url = `${SITE}/login?li=reborn&return_li_token=true`, own = (u: string) => /^https:\/\/(www\.)?zoom-platform\.com(\/|$)/i.test(u)
    const token = await ask({
      store: this.name, url, partition: ZOOM_PARTITION,
      found: (u) => { const m = own(u) && /[?&#]li_token=([^&#]+)/.exec(u); return m ? decodeURIComponent(m[1]!) : undefined },
      again: (u) => (own(u) && !/^\/(login|register|forgot|reset|password|two-factor|verify|email|terms|privacy|cookies)/i.test(new URL(u).pathname) ? url : undefined),
    })
    const me = await this.ask<any>('loggedin', token), who: Who = { id: String(me?.id ?? me?.email ?? me?.name ?? 'me'), name: String(me?.name ?? me?.username ?? this.name) }
    await this.vault.set('zoom', { token, who } satisfies Kept)
    return who
  }
  async signOut() { await this.vault.set('zoom', null) }

  async owned(): Promise<Owned[]> {
    const rows = new Map<string, Owned>()
    for (let page: number | undefined, n = 0; n < 200; n++) {
      const r = await this.ask<any>(page === undefined ? 'games' : `games?page=${page}`), before = rows.size
      for (const g of r?.games ?? []) {
        const os: string[] = (g.operating_systems ?? []).map((x: unknown) => String(x).toLowerCase())
        // Books, soundtracks and Mac versions can be bought there too.
        if (!g?.id || !g.name || (os.length && !os.some((x) => x === 'windows' || x === 'linux'))) continue
        rows.set(String(g.id), { id: String(g.id), ids: g.slug ? [String(g.slug)] : undefined, title: String(g.name), cover: g.poster_url || undefined, linux: os.includes('linux') || undefined })
      }
      const at = Number(r?.current_page ?? 1)
      if (at >= Number(r?.total_pages ?? 1) || (page !== undefined && rows.size === before)) break
      page = at + 1
    }
    return [...rows.values()]
  }

  private async files(id: string, target: Target): Promise<ZoomFile[]> {
    const r = await this.ask<any>(`game/${encodeURIComponent(id)}/files`)
    const all = ((r?.[target] ?? []) as any[]).filter((f) => f?.id && f.name).map((f): ZoomFile => ({ id: String(f.id), name: path.basename(String(f.name).replace(/\\/g, '/')), size: sizeOf(f.size) }))
    // Large setups can bring their data in files of their own.
    const good = all.filter((f) => (target === 'windows' ? /\.(exe|bin)$/i : /\.(tar\.(gz|xz|bz2|zst)|tgz|tar|zip|7z)$/i).test(f.name))
    if (!good.some((f) => !/\.bin$/i.test(f.name))) throw new Fatal(target === 'linux' ? 'The launcher can’t unpack the Linux version of this game. Choose the Windows version.' : 'ZOOM Platform has no setup for this game.')
    return good
  }
  /** Says which setups these are. Another text means that the store has something newer. */
  private static mark(files: ZoomFile[]) { return files.map((f) => `${f.id}/${f.name}`).sort().join('|') }

  async plan(id: string, target: Target): Promise<Plan> {
    const files = await this.files(id, target), download = files.reduce((n, f) => n + f.size, 0) || undefined
    return { download, disk: download && download * 2, version: Zoom.mark(files), note: 'ZOOM Platform only tells how large the setup is. The game itself needs about the same again.' }
  }
  async latest(id: string, target: Target) { return Zoom.mark(await this.files(id, target)) }

  async work(w: Work): Promise<Own> {
    const files = await this.files(w.id, w.target), dir = w.dir ?? path.join(w.base, folderFor(w.title)), at = path.join(dir, FETCHED)
    w.tell({ folder: dir })
    await sameVersion(at, Zoom.mark(files))
    const gauge = new Gauge(files.reduce((n, f) => n + f.size, 0), 0, w.tell)
    for (const f of files) await toDisk(this.fetch, async () => { const r = await this.ask<any>(`download/${encodeURIComponent(f.id)}`); if (!/^https:\/\//i.test(r?.url ?? '')) throw new Fatal('ZOOM Platform sent something that the launcher doesn’t understand.'); return r.url }, path.join(at, f.name), { store: this.name, signal: w.signal, gauge })
    if (w.target === 'linux') {
      w.tell({ note: 'Unpacking', share: undefined, speed: undefined, left: undefined })
      const tmp = path.join(at, 'unpacked')
      await fs.rm(tmp, { recursive: true, force: true })
      for (const f of files) await unpackAll(this.seven, path.join(at, f.name), tmp, (n) => w.tell({ note: 'Unpacking', share: n }), w.signal)
      await moveInto(await onlyFolder(tmp), dir)
    } else {
      // Add-ons look for their game, so that one comes first.
      const extra = (f: ZoomFile) => Number(/(^|[^a-z])(dlc|add-?on|expansion|patch|update|bonus)([^a-z]|$)/i.test(f.name)), setups = files.filter((f) => /\.exe$/i.test(f.name)).sort((a, b) => extra(a) - extra(b)).map((f) => path.join(at, f.name))
      w.tell({ note: 'Setting up', share: undefined, speed: undefined, left: undefined })
      await this.run(w, setups, dir, true)
      if (w.signal.aborted) throw new Error('stopped')
      if (!(await filled(dir))) {
        // Some setups want to show their pages, so then the person sees them.
        w.tell({ note: 'Follow the window of the setup' })
        await this.run(w, setups, dir, false)
        if (w.signal.aborted) throw new Error('stopped')
        if (!(await filled(dir))) throw new Error('The setup ended without installing the game in this folder. Try again: the download is still here.')
      }
    }
    await fs.rm(at, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 })
    return { store: 'zoom', id: w.id, dir, target: w.target, version: Zoom.mark(files), ...(await startOf(dir, w.title, w.target)) }
  }

  /** Windows: the game's own uninstaller also takes its entry off Windows' list. */
  async remove(own: Own, uninstall: (exe: string) => Promise<void>) {
    const un = (await list(own.dir)).find((f) => f.isFile() && /^unins\d+\.exe$/i.test(f.name))
    if (un && own.target === 'windows') await uninstall(path.join(own.dir, un.name)).catch(() => {})
  }
}

const filled = async (dir: string) => (await list(dir)).some((e) => e.name !== FETCHED && !/^unins\d+\.(dat|msg)$/i.test(e.name))
