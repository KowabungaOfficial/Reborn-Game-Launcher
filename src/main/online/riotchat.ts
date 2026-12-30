import path from 'node:path'
import type { Env } from '../env'
import type { Line, StoreInvite, Talk } from './chat'
import { riotInstalled, type AskLocal } from './riot'

export interface RiotEars { heard(friend: string, l: Line): void; waiting(friend: string, unread: number, at: number, hint?: string): void }

/**
 * Chat and lobby invites, through the Riot Client and the League client that run on this PC. Only used after the person turned it on,
 * and only while those programs are open: they hold the account, the launcher just asks them.
 */
export class RiotChat implements Talk {
  readonly limit = 500
  private me = ''
  /** Riot's chat has addresses of its own: friend to address, and back. */
  private pids = new Map<string, string>()
  private known = new Set<string>()
  private first = true
  private invites = new Set<string>()
  constructor(private env: Env, private local: AskLocal, private ears: RiotEars) {}

  private get note() { return path.join(this.env.localAppData, 'Riot Games', 'Riot Client', 'Config', 'lockfile') }
  forget() { this.first = true; this.known.clear(); this.invites.clear(); this.pids.clear(); this.me = '' }

  private async people() {
    const list = await this.local(this.note, '/chat/v4/friends')
    if (!Array.isArray(list?.friends)) throw new Error('Open the Riot Client. Its chat only works while it runs.')
    this.pids = new Map(list.friends.filter((f: any) => f?.puuid && f.pid).map((f: any) => [String(f.puuid), String(f.pid)]))
    this.me ||= String((await this.local(this.note, '/chat/v1/session'))?.puuid ?? '')
  }
  private line(m: any): Line { return { id: String(m.id ?? m.mid), mine: !!this.me && String(m.puuid) === this.me, text: String(m.body ?? ''), at: Number(m.time) || Date.now() } }
  private friendOf(cid: string) { return [...this.pids].find(([, pid]) => pid === cid)?.[0] ?? (this.pids.has(cid.split('@')[0]!) ? cid.split('@')[0] : undefined) }

  async look() {
    if (!(await this.local(this.note, '/chat/v1/session'))) { this.first = true; return }
    await this.people()
    const all: any[] = (await this.local(this.note, '/chat/v6/messages'))?.messages ?? [], first = this.first, unread = new Map<string, any>()
    this.first = false
    for (const m of all.filter((x) => x?.type === 'chat' && x.body).sort((a, b) => Number(a.time) - Number(b.time))) {
      const l = this.line(m), friend = this.friendOf(String(m.cid))
      if (!friend || this.known.has(l.id)) continue
      this.known.add(l.id)
      if (first) unread.set(friend, { n: (unread.get(friend)?.n ?? 0) + (m.read === false && !l.mine ? 1 : 0), l }); else this.ears.heard(friend, l)
    }
    for (const [friend, x] of unread) this.ears.waiting(friend, x.n, x.l.at, x.l.text.slice(0, 120))
  }
  private async address(friend: string) { if (!this.pids.has(friend)) await this.people(); const p = this.pids.get(friend); if (!p) throw new Error('The Riot Client doesn’t know this friend.'); return p }
  async history(friend: string): Promise<Line[]> {
    await this.people()
    const rows = (await this.local(this.note, `/chat/v6/messages?cid=${encodeURIComponent(await this.address(friend))}`))?.messages ?? []
    return rows.filter((m: any) => m?.body).map((m: any) => this.line(m))
  }
  async send(friend: string, text: string): Promise<Line> {
    const r = await this.local(this.note, '/chat/v6/messages', 'POST', { cid: await this.address(friend), message: text, type: 'chat' })
    if (!r) throw new Error('The Riot Client didn’t take this message. Is it still open?')
    const m = (r.messages ?? []).findLast?.((x: any) => x?.body === text), l = m ? { ...this.line(m), mine: true } : { id: `out${Date.now()}`, mine: true, text, at: Date.now() }
    this.known.add(l.id)
    return l
  }

  // ------------------------------------------------------------ League of Legends: lobbies

  private async league<T = any>(where: string, method?: string, body?: unknown): Promise<T | null> {
    const dir = (await riotInstalled(this.env)).find((x) => x.id === 'league_of_legends')?.dir
    return dir ? this.local(path.join(dir, 'lockfile'), where, method, body) : null
  }
  /** Lobbies that friends invited the person to. */
  async lookForInvites() {
    const rows = await this.league<any[]>('/lol-lobby/v2/received-invitations')
    if (!Array.isArray(rows)) return
    const now = new Set(rows.filter((r) => r?.state === 'Pending' && r.invitationId).map((r) => String(r.invitationId)))
    for (const id of this.invites) if (!now.has(id)) this.invites.delete(id)
    const fresh = rows.filter((r) => now.has(String(r.invitationId)) && !this.invites.has(String(r.invitationId)))
    if (!fresh.length) return
    const people = (await this.league<any[]>('/lol-chat/v1/friends')) ?? []
    for (const r of fresh) {
      this.invites.add(String(r.invitationId))
      const friend = people.find((p) => p?.summonerId && String(p.summonerId) === String(r.fromSummonerId))?.puuid
      if (friend) this.ears.heard(String(friend), { id: `lol${r.invitationId}`, mine: false, text: '', at: Number(r.timestamp) || Date.now(), invite: { title: 'League of Legends', ref: 'league_of_legends', key: String(r.invitationId) } satisfies StoreInvite })
    }
  }
  async answer(key: string, yes: boolean) { await this.league(`/lol-lobby/v2/received-invitations/${encodeURIComponent(key)}/${yes ? 'accept' : 'decline'}`, 'POST') }
  /** Into the lobby that the person is in right now. */
  async invite(friend: string): Promise<boolean> {
    if (!(await this.league('/lol-lobby/v2/lobby'))) return false
    const id = ((await this.league<any[]>('/lol-chat/v1/friends')) ?? []).find((p) => p?.puuid === friend)?.summonerId
    return !!id && Array.isArray(await this.league('/lol-lobby/v2/lobby/invitations', 'POST', [{ toSummonerId: id }]))
  }
}
