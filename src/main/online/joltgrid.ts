import type { Line, Talk } from './chat'
import type { Friend, Who } from './types'

/** What Game Jolt's site asks before it opens the line. */
export interface GridAsk { (what: 'host' | 'token', body?: object): Promise<unknown> }
export interface GridEars { heard?(friend: string, l: Line): void; waiting?(friend: string, unread: number): void }

/** Game Jolt writes messages as small documents. This is what they say. */
export function docText(content: unknown): string {
  let d: any = content
  if (typeof content === 'string') { try { d = JSON.parse(content) } catch { return content } }
  const walk = (n: any): string => {
    if (!n || typeof n !== 'object') return ''
    if (n.type === 'text') { const link = n.marks?.find((m: any) => m?.type === 'link')?.attrs?.href; return link && link !== n.text ? `${n.text} ${link}` : String(n.text ?? '') }
    if (n.type === 'hardBreak') return '\n'
    if (n.type === 'gjEmoji') return `:${n.attrs?.type ?? 'emoji'}:`
    if (n.type === 'sticker') return '(a sticker)'
    if (n.type === 'mediaItem' || n.type === 'gif') return '(a picture)'
    if (n.type === 'chatInvite') return '(an invite to a group chat)'
    if (n.type === 'embed') return String(n.attrs?.source ?? '')
    const inner = (Array.isArray(n.content) ? n.content : []).map(walk)
    return ['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote'].includes(n.type) ? `${inner.join('')}\n` : inner.join('')
  }
  return walk(d).replace(/\n{3,}/g, '\n\n').trim()
}
export const docOf = (text: string) => JSON.stringify({ version: '1', createdOn: Date.now(), context: 'chat-message', content: text.split('\n').map((t) => ({ type: 'paragraph', ...(t ? { content: [{ type: 'text', text: t }] } : {}) })), hydration: [] })

/**
 * Game Jolt tells who one's friends are over the same line that its site keeps open for the chat. It speaks Phoenix' language:
 * every message is a list of [join, number, topic, event, content].
 */
export class JoltGrid implements Talk {
  readonly limit = 1000
  private ws: WebSocket | null = null
  private people = new Map<string, { name: string; avatar?: string; room?: string }>()
  private here = new Set<string>()
  private beat: NodeJS.Timeout | undefined
  private opening: Promise<void> | null = null
  private n = 0
  private me = ''
  private asked = new Map<string, { ok(v: any): void; no(e: Error): void; late: NodeJS.Timeout }>()
  /** Rooms that are open: their number, and the number of the join. */
  private rooms = new Map<string, string>()
  constructor(private ask: GridAsk, private changed: () => void, private ears: GridEars = {}, private again: () => Promise<unknown> = async () => {}) {}

  get open() { return this.ws?.readyState === WebSocket.OPEN }

  async friends(who: Who, key: string): Promise<Friend[]> {
    if (!this.open) await (this.opening ??= this.connect(who, key).finally(() => { this.opening = null }))
    return this.list()
  }
  list(): Friend[] { return [...this.people].map(([id, p]) => ({ id, name: p.name, avatar: p.avatar, state: this.here.has(id) ? 'online' : 'offline' })) }

  close() {
    clearInterval(this.beat)
    const w = this.ws
    this.ws = null
    this.people.clear()
    this.lost()
    w?.close()
  }
  private lost() {
    this.here.clear()
    this.rooms.clear()
    for (const a of this.asked.values()) { clearTimeout(a.late); a.no(new Error('The line to Game Jolt’s chat was cut. Try again.')) }
    this.asked.clear()
  }

  private say(join: string | null, topic: string, event: string, body: object, ref = String(++this.n)) { this.ws?.send(JSON.stringify([join, ref, topic, event, body])); return ref }
  private call(join: string | null, topic: string, event: string, body: object, ref = String(++this.n)): Promise<any> {
    return new Promise((ok, no) => {
      this.asked.set(ref, { ok, no, late: setTimeout(() => { this.asked.delete(ref); no(new Error('Game Jolt didn’t answer.')) }, 15_000) })
      this.say(join, topic, event, body, ref)
    })
  }

  private async connect(who: Who, key: string) {
    const raw = String(await this.ask('host')).trim().replace(/^"|"$/g, ''), u = new URL(/^wss?:/i.test(raw) ? raw : `wss://${raw.replace(/^https?:\/\//i, '')}`)
    // The key to the account goes there, so it has to be Game Jolt's own machine.
    if (u.protocol !== 'wss:' || !/(^|\.)gamejolt\.(com|net)$/i.test(u.hostname)) throw new Error('Game Jolt named an unknown server for friends.')
    const token = ((await this.ask('token', { auth_token: key, user_id: Number(who.id) })) as any)?.token
    if (!token) throw new Error('Game Jolt didn’t open the line for friends.')
    this.me = who.id
    const q = new URLSearchParams({ token: String(token), gj_platform: 'web', gj_platform_version: '1.0.0', vsn: '2.0.0' }), topic = `user:${who.id}`
    await new Promise<void>((ok, no) => {
      const ws = (this.ws = new WebSocket(`${u.origin}${u.pathname.replace(/\/$/, '')}/grid/socket/websocket?${q}`)), join = String(++this.n)
      const late = setTimeout(() => { no(new Error('Game Jolt’s friends list didn’t answer.')); ws.close() }, 15_000)
      ws.onopen = () => { this.say(join, topic, 'phx_join', {}, join); clearInterval(this.beat); this.beat = setInterval(() => { if (ws.readyState === WebSocket.OPEN) this.say(null, 'phoenix', 'heartbeat', {}) }, 30_000); this.beat.unref?.() }
      ws.onmessage = (e) => {
        let m: any
        try { m = JSON.parse(String(e.data)) } catch { return }
        if (!Array.isArray(m)) return
        const [, ref, at, event, body] = m, a = event === 'phx_reply' ? this.asked.get(String(ref)) : undefined
        if (a) { this.asked.delete(String(ref)); clearTimeout(a.late); if (body?.status === 'ok') a.ok(body.response); else a.no(new Error('Game Jolt didn’t take that.')); return }
        if (String(at).startsWith('room:')) { if (event === 'message') this.told(body); else if (event === 'phx_close' || event === 'phx_error') this.rooms.delete(String(at).slice(5)); return }
        if (at !== topic) return
        if (event === 'phx_reply' && ref === join) {
          clearTimeout(late)
          if (body?.status !== 'ok') { no(new Error('Game Jolt didn’t hand over the friends list.')); ws.close(); return }
          this.people.clear()
          for (const f of body.response?.friends ?? []) this.put(f)
          ok()
          for (const [room, n] of Object.entries(body.response?.notifications ?? {})) { const f = this.byRoom(room); if (f && n) this.ears.waiting?.(f, typeof n === 'number' ? n : 1) }
        } else if (event === 'friend_add' || event === 'friend_updated') this.put(body)
        else if (event === 'friend_remove') this.people.delete(String(body?.user_id))
        else if (event === 'presence_state') this.here = new Set(Object.keys(body ?? {}))
        else if (event === 'notification') { this.told(body); return }
        else if (event === 'presence_diff') { for (const id of Object.keys(body?.leaves ?? {})) this.here.delete(id); for (const id of Object.keys(body?.joins ?? {})) this.here.add(id) } else return
        this.changed()
      }
      ws.onerror = () => { clearTimeout(late); no(new Error('Game Jolt’s friends list can’t be reached right now.')) }
      ws.onclose = () => { clearTimeout(late); if (this.ws === ws) { clearInterval(this.beat); this.ws = null; this.lost(); this.changed() } no(new Error('closed')) }
    })
  }
  private put(f: any) { if (f?.id && f.username) this.people.set(String(f.id), { name: String(f.display_name || f.username), avatar: f.img_avatar || undefined, room: f.room_id ? String(f.room_id) : this.people.get(String(f.id))?.room }) }

  // ------------------------------------------------------------ messages

  private byRoom(room: unknown) { return [...this.people].find(([, p]) => p.room && p.room === String(room))?.[0] }
  private line(m: any): Line { return { id: String(m.id), mine: String(m.user_id ?? m.user?.id) === this.me, text: docText(m.content), at: new Date(m.logged_on).getTime() || Date.now() } }
  private told(m: any) { const f = this.byRoom(m?.room_id), l = m?.id && this.line(m); if (f && l && l.text) this.ears.heard?.(f, l) }

  /** Every pair of friends has a room. Entering it hands over the latest messages. */
  private async enter(friend: string): Promise<{ room: string; join: string; messages?: any[] }> {
    if (!this.open) await this.again()
    const room = this.people.get(friend)?.room
    if (!this.open || !room) throw new Error('Game Jolt’s chat can’t be reached right now.')
    const had = this.rooms.get(room)
    if (had) return { room, join: had }
    const join = String(++this.n), r = await this.call(join, `room:${room}`, 'phx_join', {}, join)
    this.rooms.set(room, join)
    return { room, join, messages: r?.messages ?? [] }
  }
  async history(friend: string): Promise<Line[]> {
    const e = await this.enter(friend), rows = e.messages ?? (await this.call(e.join, `room:${e.room}`, 'load_messages', { before_date: new Date(Date.now() + 60_000).toISOString() }))?.messages ?? []
    return rows.map((m: any) => this.line(m)).filter((l: Line) => l.text)
  }
  async older(friend: string, before: Line): Promise<Line[]> { const e = await this.enter(friend); return ((await this.call(e.join, `room:${e.room}`, 'load_messages', { before_date: new Date(before.at).toISOString() }))?.messages ?? []).map((m: any) => this.line(m)).filter((l: Line) => l.text) }
  async send(friend: string, text: string): Promise<Line> {
    const e = await this.enter(friend), m = await this.call(e.join, `room:${e.room}`, 'message', { content: docOf(text) })
    return m?.id ? { ...this.line({ content: docOf(text), logged_on: Date.now(), ...m }), mine: true, text } : { id: `out${Date.now()}`, mine: true, text, at: Date.now() }
  }
  /** Looking at a room for a moment is what marks it as read. */
  async seen(friend: string) { const e = await this.enter(friend); this.say(e.join, `room:${e.room}`, 'focus', { roomId: Number(e.room) }); this.say(e.join, `room:${e.room}`, 'unfocus', { roomId: Number(e.room) }) }
}
