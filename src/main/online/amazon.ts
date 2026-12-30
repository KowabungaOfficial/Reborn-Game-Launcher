import path from 'node:path'
import { isFile, readJson, readText } from '../fsx'
import { problem, readMeter, type Meter, type Tool } from './tool'
import type { AskSignIn, Own, Owned, Plan, SetupStep, Who, Work } from './types'
import type { Vault } from './vault'

/** Amazon Games, through nile. It keeps the sign-in itself, encrypted in its own folder. */
export class Amazon {
  readonly id = 'amazon' as const
  readonly name = 'Amazon Games'
  constructor(private vault: Vault, private tool: Tool, private dir: string) {}

  who() { return this.vault.get<{ who: Who }>('amazon')?.who }

  async signIn(ask: AskSignIn): Promise<Who> {
    const d = await this.tool.json<{ url: string; client_id: string; code_verifier: string; serial: string }>(['auth', '--login', '--non-interactive'], { timeout: 45_000 })
    const code = await ask({ store: 'Amazon', url: d.url, partition: 'persist:signin-amazon', found: (url) => (/^https:\/\/(www\.)?amazon\.com\//.test(url) ? new URL(url).searchParams.get('openid.oa2.authorization_code') ?? undefined : undefined) })
    const r = await this.tool.run(['register', '--code', code, '--client-id', d.client_id, '--code-verifier', d.code_verifier, '--serial', d.serial], { timeout: 45_000 })
    const me = await readJson(path.join(this.dir, 'nile', 'current_user.json'))
    if (!me?.user_id) throw new Error(problem(r) || 'Amazon didn’t accept the sign-in.')
    const who = { id: String(me.user_id), name: me.name || 'Amazon' }
    await this.vault.set('amazon', { who })
    return who
  }
  async signOut() { await this.tool.run(['auth', '--logout'], { timeout: 45_000 }).catch(() => {}); await this.vault.set('amazon', null) }

  async owned(): Promise<Owned[]> {
    const r = await this.tool.run(['library', 'sync'], { timeout: 5 * 60_000 })
    const rows = await readJson<any[]>(path.join(this.dir, 'nile', 'library.json'))
    if (!rows) throw new Error(problem(r) || 'Amazon gave no answer.')
    return rows.filter((g) => g.product?.id && g.product.title).map((g): Owned => ({ id: g.product.id, title: g.product.title, cover: g.product.productDetail?.iconUrl || undefined, hero: g.product.productDetail?.details?.backgroundUrl1 ?? g.product.productDetail?.details?.backgroundUrl2 }))
  }

  async outdated(): Promise<string[]> { const r = await this.tool.json<string[]>(['list-updates', '--json']); return Array.isArray(r) ? r : [] }

  async plan(id: string): Promise<Plan> { const j = await this.tool.json(['install', '--info', '--json', id], { timeout: 90_000 }); return { download: j.download_size, disk: j.download_size } }

  async work(w: Work): Promise<Own> {
    const m: Meter = {}
    let total: number | undefined
    const command = w.kind === 'repair' ? 'verify' : w.kind
    // nile names the folder after the game and leaves out signs that Windows doesn't allow.
    if (!w.dir) w.tell({ folder: path.join(w.base, w.title.replace(/[<>:"/\\|?*]/g, '')) })
    const r = await this.tool.run([command, ...(w.dir ? ['--path', w.dir] : ['--base-path', w.base]), w.id], {
      signal: w.signal,
      line(l) {
        const t = /= Progress: [\d.]+ \d+\/(\d+)/.exec(l)
        if (t) total = Number(t[1])
        if (/verif/i.test(l) && !m.share) w.tell({ note: 'Checking the files' })
        if (readMeter(l, m)) w.tell({ ...m, total, note: undefined })
      },
    })
    if (r.stopped) throw new Error('stopped')
    const i = ((await readJson<any[]>(path.join(this.dir, 'nile', 'installed.json'))) ?? []).find((x) => x.id === w.id)
    if (r.code || !i) throw new Error(problem(r) || `${w.title} could not be downloaded.`)
    return this.own(w.id, i.path, i.version)
  }

  private async own(id: string, dir: string, version?: string): Promise<Own> {
    const fuel = await readFuel(dir)
    const at = (p: string) => path.join(dir, ...p.split(/[\\/]/).filter(Boolean))
    const setup = (fuel?.PostInstall ?? []).filter((x: any) => x?.Command).map((x: any): SetupStep => ({ name: path.basename(String(x.Command).replace(/\\/g, '/')), exe: at(String(x.Command)), args: (x.Args ?? []).map(String) }))
    return { store: 'amazon', id, dir, target: 'windows', version, exe: fuel?.Main?.Command && at(String(fuel.Main.Command)), cwd: fuel?.Main?.WorkingSubdirOverride && at(String(fuel.Main.WorkingSubdirOverride)), setup }
  }

  /** The program, and the names under which Amazon's games look for their proof of purchase. */
  async launch(id: string): Promise<{ exe: string; argv: string[]; cwd: string; env: Record<string, string>; offline: boolean }> {
    const j = await this.tool.json(['launch', '--json', id, ...(process.platform === 'win32' ? [] : ['--no-wine'])], { timeout: 45_000 })
    const exe = j.command.instruction as string, own = await this.own(id, j.game_directory)
    return { exe, argv: (j.command.arguments ?? []).map(String), cwd: own.cwd ?? path.dirname(exe), env: j.env ?? {}, offline: false }
  }

  async remove(id: string) {
    const r = await this.tool.run(['uninstall', id], { timeout: 20 * 60_000 })
    if (((await readJson<any[]>(path.join(this.dir, 'nile', 'installed.json'))) ?? []).some((x) => x.id === id)) throw new Error(problem(r) || 'The game could not be uninstalled.')
  }
}

/** Amazon's note about how a game starts. It is JSON with comments and stray commas. */
async function readFuel(dir: string): Promise<any> {
  const f = path.join(dir, 'fuel.json')
  if (!(await isFile(f))) return null
  const t = (await readText(f)) ?? ''
  const plain = t.replace(/("(?:[^"\\]|\\.)*")|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (_, s) => s ?? '').replace(/,(\s*[}\]])/g, '$1')
  try { return JSON.parse(plain) } catch { return null }
}
