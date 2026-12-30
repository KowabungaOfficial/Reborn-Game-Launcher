import fs from 'node:fs/promises'
import path from 'node:path'
import { ARCHIVE, type SevenZip } from '../archives'
import { readJson, readText, writeAtomic } from '../fsx'
import type { Fetch } from '../saves/manifest'
import { FETCHED, folderFor, programOf, putInPlace, sameVersion, SetupOnly } from './place'
import { Fatal, Gauge, toDisk } from './pull'
import type { AskSignIn, Own, Owned, Plan, Target, Who, Work } from './types'
import type { Vault } from './vault'
import { HttpError, SignInOver, Web } from './web'

const API = 'https://api.itch.io', KEYS = 'https://itch.io/user/settings/api-keys'
export const ITCH_PARTITION = 'persist:signin-itch'

interface Upload { id: number; filename?: string; display_name?: string; size?: number; type?: string; demo?: boolean; preorder?: boolean; storage?: string; traits?: string[] | object; platforms?: Record<string, unknown>; build_id?: number; build?: { id?: number; user_version?: string; version?: number }; channel_name?: string; updated_at?: string }

/** Where something runs. The store writes it in two ways. */
const runs = (x: { traits?: unknown; platforms?: any; p_windows?: unknown; p_linux?: unknown }, t: Target) => (Array.isArray(x.traits) && x.traits.includes(`p_${t}`)) || !!x.platforms?.[t] || !!(x as any)[`p_${t}`]
const stamp = (u: Upload) => `${u.id}/${u.build_id ?? u.build?.id ?? u.updated_at ?? ''}`

/** What can be installed here, the likeliest first. */
export function installable(all: Upload[], target: Target): Upload[] {
  const name = (u: Upload) => u.filename ?? ''
  const rate = (u: Upload) => (u.demo ? -20 : 0) + (ARCHIVE.test(name(u)) ? 4 : /\.(exe|appimage|x86_64)$/i.test(name(u)) ? 2 : 0) + (/setup|install/i.test(name(u)) ? -3 : 0) + (/(x64|win64|64.?bit|amd64)/i.test(name(u) + (u.channel_name ?? '')) ? 1 : 0) + (/(x86|win32|32.?bit)(?!_64)/i.test(name(u) + (u.channel_name ?? '')) ? -1 : 0)
  return all.filter((u) => (u.type ?? 'default') === 'default' && u.storage !== 'external' && !u.preorder && runs(u, target) && (ARCHIVE.test(name(u)) || /\.(exe|msi|appimage|x86_64|sh|jar)$/i.test(name(u)) || u.storage === 'build')).sort((a, b) => rate(b) - rate(a) || (b.size ?? 0) - (a.size ?? 0))
}

/** itch.io. The launcher works with a key from the person's own account, as itch.io offers it for other programs. */
export class Itch {
  readonly id = 'itch' as const
  readonly name = 'itch.io'
  private web: Web
  private lists = new Map<string, { at: number; p: Promise<Upload[]> }>()
  constructor(private vault: Vault, private fetch: Fetch, private seven: SevenZip, private dir: string) { this.web = new Web(fetch, this.name) }

  who() { return this.vault.get<{ who: Who }>('itch')?.who }
  private get key() { const k = this.vault.get<{ key: string }>('itch')?.key; if (!k) throw new SignInOver(this.name); return k }

  private async ask<T = any>(where: string, o: { key?: string; post?: boolean } = {}): Promise<T> {
    const key = o.key ?? this.key
    try {
      const r = await this.web.json<any>(`${API}/${where}`, { method: o.post ? 'POST' : 'GET', headers: { Authorization: key, Accept: 'application/json' } })
      if (r?.errors) throw new HttpError(400, `itch.io says: ${[r.errors].flat().join(', ')}`)
      return r
    } catch (e) { if (e instanceof HttpError && (e.status === 401 || (e.status === 403 && /key|auth|credential/i.test(JSON.stringify(e.body ?? ''))))) throw o.key ? e : new SignInOver(this.name); throw e }
  }
  private async profile(key: string): Promise<Who | null> {
    const { user } = await this.ask('profile', { key }).catch((e) => { if (e instanceof HttpError && e.status && e.status !== 429 && e.status < 500) return { user: null }; throw e })
    return user?.id ? { id: String(user.id), name: String(user.display_name || user.username), avatar: user.still_cover_url || user.cover_url || undefined } : null
  }
  private async put(key: string, who: Who) { await this.vault.set('itch', { key, who }); return who }

  /** With a key that the person typed in. */
  async connect(key: string): Promise<Who> {
    const who = await this.profile(key.trim())
    if (!who) throw new Error('itch.io doesn’t know this key.')
    return this.put(key.trim(), who)
  }

  /** The person signs in on itch.io and makes a key there; the launcher takes it from the page. */
  async signIn(ask: AskSignIn): Promise<Who> {
    const no = new Set<string>()
    let got: { key: string; who: Who } | undefined
    await ask({
      store: this.name, url: KEYS, partition: ITCH_PARTITION, every: 1500,
      found: async (u, page) => {
        if (!/^https:\/\/(www\.)?itch\.io\/user\/settings\/api-keys/i.test(u)) return undefined
        // Only what itch.io itself accepts as this person's key counts. Scripts and forms' own secrets are left out.
        const text = (await page()).replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, ' ').replace(/<input[^>]*csrf[^>]*>/gi, ' ').replace(/https?:\/\/[^\s"'<>]+/g, ' ')
        for (const key of new Set(text.match(/(?<![\w/+=.-])[A-Za-z0-9]{30,64}(?![\w/+=.-])/g) ?? [])) {
          if (no.has(key) || no.size > 12) continue
          const who = await this.profile(key)
          if (who) { got = { key, who }; return 'yes' }
          no.add(key)
        }
        return undefined
      },
    })
    if (!got) throw new Error('itch.io didn’t accept the sign-in.')
    return this.put(got.key, got.who)
  }
  async signOut() { await this.vault.set('itch', null); this.lists.clear() }

  private get addedFile() { return path.join(this.dir, 'added.json') }
  async added(): Promise<Owned[]> { return (await readJson<Owned[]>(this.addedFile)) ?? [] }
  /** Which purchase opens which game. */
  private get keysFile() { return path.join(this.dir, 'keys.json') }
  private async bought(id: string) { const n = (await readJson<Record<string, number>>(this.keysFile))?.[id]; return n ? `?download_key_id=${n}` : '' }

  private static row(g: any, platform: NodeJS.Platform): Owned | null {
    if (!g?.id || !g.title || (g.classification && g.classification !== 'game')) return null
    const windows = runs(g, 'windows'), linux = runs(g, 'linux')
    if (!windows && !(linux && platform !== 'win32')) return null
    return { id: String(g.id), ids: [String(g.id)], title: String(g.title).trim(), cover: g.still_cover_url || g.cover_url || undefined, linux: linux || undefined }
  }

  async owned(platform: NodeJS.Platform = process.platform): Promise<Owned[]> {
    const rows = new Map((await this.added()).map((r) => [r.id, r])), keys: Record<string, number> = {}
    for (let page = 1, seen = new Set<number>(); page <= 400; page++) {
      const r = await this.ask(`profile/owned-keys?page=${page}`), list: any[] = Array.isArray(r?.owned_keys) ? r.owned_keys : [], fresh = list.filter((k) => !seen.has(k.id))
      for (const k of fresh) { seen.add(k.id); const row = Itch.row(k.game, platform); if (row) { rows.set(row.id, row); keys[row.id] = k.id } }
      if (!fresh.length) break
    }
    await fs.mkdir(this.dir, { recursive: true })
    await writeAtomic(this.keysFile, JSON.stringify(keys))
    return [...rows.values()]
  }

  /** Puts a game into the library, straight from its page. */
  async take(url: string, platform: NodeJS.Platform = process.platform): Promise<Owned> {
    const m = /^https:\/\/([\w-]+)\.itch\.io\/([\w-]+)/i.exec(url)
    if (!m) throw new Error('This isn’t the page of a game.')
    if (!this.who()) throw new Error('Sign in to itch.io first: it only hands out downloads to people with an account.')
    const { id } = await this.web.json<any>(`https://${m[1]}.itch.io/${m[2]}/data.json`)
    if (!id) throw new Error('itch.io doesn’t know this game.')
    const { game } = await this.ask(`games/${id}`), row = Itch.row(game, platform)
    if (!row) throw new Error(`${game?.title ?? 'This'} has nothing to install for ${platform === 'win32' ? 'Windows' : 'Windows or Linux'}.`)
    if (!(await this.uploads(row.id)).length) throw new Error(`${row.title} has to be bought first. Afterwards it shows up in your library.`)
    await fs.mkdir(this.dir, { recursive: true })
    await writeAtomic(this.addedFile, JSON.stringify([...(await this.added()).filter((x) => x.id !== row.id), row]))
    return row
  }
  async letGo(id: string) { const all = await this.added(); if (all.some((x) => x.id === id)) await writeAtomic(this.addedFile, JSON.stringify(all.filter((x) => x.id !== id))) }

  private uploads(id: string): Promise<Upload[]> {
    const old = this.lists.get(id)
    if (old && Date.now() - old.at < 5 * 60_000) return old.p
    const p = this.bought(id).then((k) => this.ask(`games/${encodeURIComponent(id)}/uploads${k}`)).then((r) => (Array.isArray(r?.uploads) ? r.uploads : []) as Upload[])
    p.catch(() => this.lists.delete(id))
    this.lists.set(id, { at: Date.now(), p })
    return p
  }
  async targets(id: string): Promise<Target[]> { const all = await this.uploads(id); return (['linux', 'windows'] as const).filter((t) => installable(all, t).length) }

  private async pick(id: string, target: Target, choice?: string) {
    const all = installable(await this.uploads(id), target)
    if (!all.length) throw new Fatal(`This game has nothing to install for ${target === 'windows' ? 'Windows' : 'Linux'}. It may have to be bought first, or only run in the browser.`)
    // A new version can come as another file under the same name.
    const [was, name] = (choice ?? '').split(/\/(.*)/s), same = all.find((u) => String(u.id) === was) ?? (name ? all.find((u) => label(u) === name || u.channel_name === name) : undefined)
    return { all, one: same ?? all[0]! }
  }

  async plan(id: string, target: Target, choice?: string): Promise<Plan> {
    const { all, one } = await this.pick(id, target, choice), value = (u: Upload) => `${u.id}/${label(u)}`
    return {
      download: one.size, disk: one.size && Math.round(one.size * 2.5), version: stamp(one), choice: value(one),
      choices: all.length > 1 ? all.map((u) => ({ value: value(u), label: label(u), note: [u.demo ? 'demo' : '', u.build?.user_version].filter(Boolean).join(', ') || undefined })) : undefined,
    }
  }
  /** Looks at the store again, not at what it said a moment ago. */
  async latest(id: string, target: Target, choice?: string) { this.lists.delete(id); return stamp((await this.pick(id, target, choice)).one) }

  async work(w: Work): Promise<Own> {
    this.lists.delete(w.id)
    const { one } = await this.pick(w.id, w.target, w.choice), dir = w.dir ?? path.join(w.base, folderFor(w.title)), at = path.join(dir, FETCHED)
    const name = path.basename(String(one.filename || (one.storage === 'build' ? 'game.zip' : 'game')).replace(/\\/g, '/')).replace(/[<>:"|?*\0-\x1f]/g, '_'), file = path.join(at, name), key = await this.bought(w.id)
    w.tell({ folder: dir })
    await sameVersion(at, stamp(one))
    const { uuid } = await this.ask(`games/${encodeURIComponent(w.id)}/download-sessions${key}`, { post: true }).catch(() => ({ uuid: undefined }))
    await toDisk(this.fetch, async () => ({ url: `${API}/uploads/${one.id}/download${key}${uuid ? `${key ? '&' : '?'}uuid=${encodeURIComponent(uuid)}` : ''}`, headers: { Authorization: this.key } }), file, { store: this.name, signal: w.signal, gauge: new Gauge(one.size ?? 0, 0, w.tell) })
    if (/\.msi$/i.test(name) || (/\.exe$/i.test(name) && /setup|install/i.test(name))) throw new SetupOnly(file)
    const top = await putInPlace(w, { seven: this.seven, file, dir, note: path.join(this.dir, `${w.id}.json`) })
    const exe = await programOf(dir, w.title, w.target, named((await readText(path.join(dir, '.itch.toml'))) ?? ''), top)
    return { store: 'itch', id: w.id, dir, target: w.target, version: stamp(one), choice: `${one.id}/${label(one)}`, exe, cwd: exe && path.dirname(exe) }
  }

  async marks(id: string) { return ((await readJson<string[]>(path.join(this.dir, `${id}.json`))) ?? []).slice(0, 40) }
  async remove(id: string) { await fs.rm(path.join(this.dir, `${id}.json`), { force: true }) }
}

const label = (u: Upload) => (u.display_name || u.filename || u.channel_name || 'The game').trim()

/** Developers can say in a small file what starts their game. */
export function named(toml: string): string[] {
  const out: string[] = []
  for (const part of toml.split(/^\s*\[\[actions\]\]\s*$/m).slice(1)) {
    const v = (k: string) => new RegExp(`^\\s*${k}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'm').exec(part), p = v('path'), n = v('name')
    const at = p?.[1] ?? p?.[2]
    if (at && !/^https?:/i.test(at) && !/\.(txt|md|html?|pdf)$/i.test(at)) { if (/^play$/i.test(n?.[1] ?? n?.[2] ?? '')) out.unshift(at); else out.push(at) }
  }
  return out
}
