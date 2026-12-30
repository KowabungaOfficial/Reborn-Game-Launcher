import type { Line, Talk } from './chat'
import { HttpError } from './web'

const BASE = 'https://xblmessaging.xboxlive.com/network/Xbox/users/me'
export type XboxAsk = <T = any>(url: string, o?: { method?: string; body?: unknown; version?: number }) => Promise<T>

/** Messages between Xbox friends, the same ones as in the Xbox app. Xbox has no open line for them here, so the launcher looks regularly. */
export class XboxChat implements Talk {
  readonly limit = 256
  private last = new Map<string, { id: string; at: number }>()
  private rooms = new Map<string, string>()
  private first = true
  constructor(private ask: XboxAsk, private me: () => string | undefined, private ears: { heard(friend: string, l: Line): void; waiting(friend: string, unread: number, at: number, hint?: string): void }) {}

  forget() { this.last.clear(); this.rooms.clear(); this.first = true }

  private line(m: any): Line | null {
    if (!m?.messageId || m.isDeleted || (m.type && m.type !== 'ContentMessage')) return null
    const parts: any[] = m.contentPayload?.content?.parts ?? [], text = parts.map((p) => (p?.text ? String(p.text) : p?.contentType && p.contentType !== 'text' ? '(a picture or a clip, open it in the Xbox app)' : '')).filter(Boolean).join('\n').trim()
    return text ? { id: String(m.messageId), mine: String(m.sender) === this.me(), text, at: Date.parse(m.timestamp) || Date.now() } : null
  }

  /** What is new since the last look. */
  async look() {
    const r = await this.ask(`${BASE}/inbox?maxItems=50`), me = this.me(), first = this.first
    this.first = false
    for (const c of [...(r?.primary?.conversations ?? []), ...(r?.folders ?? []).flatMap((f: any) => f?.conversations ?? [])]) {
      const friend = (c?.participants ?? []).map(String).find((p: string) => p !== me)
      if (c?.type !== 'OneToOne' || !friend || friend === '0') continue
      this.rooms.set(friend, String(c.conversationId))
      const l = this.line(c.lastMessage), before = this.last.get(friend)
      if (!l) continue
      this.last.set(friend, { id: l.id, at: l.at })
      if (first) { this.ears.waiting(friend, c.isRead === false && !l.mine ? 1 : 0, l.at, l.text.slice(0, 120)); continue }
      if (before?.id === l.id) continue
      // Several can have come between two looks.
      const all = await this.history(friend).catch(() => [l])
      for (const x of all.sort((a, b) => a.at - b.at)) if (x.at > (before?.at ?? l.at - 1)) this.ears.heard(friend, x)
    }
  }
  async history(friend: string): Promise<Line[]> {
    const r = await this.ask(`${BASE}/conversations/users/xuid(${friend})?maxItems=100`).catch((e) => { if (e instanceof HttpError && e.status === 404) return null; throw e })
    if (r?.conversationId) this.rooms.set(friend, String(r.conversationId))
    return (r?.messages ?? []).map((m: any) => this.line(m)).filter((l: Line | null): l is Line => !!l)
  }
  async send(friend: string, text: string): Promise<Line> {
    const r = await this.ask(`${BASE}/conversations/users/xuid(${friend})`, { method: 'POST', body: { parts: [{ contentType: 'text', version: 0, text }] } }).catch((e) => { throw e instanceof HttpError && e.status === 403 ? new Error('Xbox doesn’t allow a message to this person. One of you may have turned messages off in the privacy settings.') : e })
    if (r?.conversationId) this.rooms.set(friend, String(r.conversationId))
    const l: Line = { id: String(r?.messageId ?? `out${Date.now()}`), mine: true, text, at: Date.now() }
    this.last.set(friend, { id: l.id, at: l.at })
    return l
  }
  async seen(friend: string, last: Line) {
    const room = this.rooms.get(friend)
    if (room) await this.ask(`${BASE}/conversations/horizon`, { method: 'PUT', version: 2, body: { conversations: [{ conversationId: room, conversationType: 'OneToOne', horizonType: 'Read', horizon: last.id }] } })
  }
}
