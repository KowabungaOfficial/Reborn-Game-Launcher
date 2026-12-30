import { gunzipSync } from 'node:zlib'
import type { Line, StoreInvite, Talk } from './chat'
import { decode, encode, type Shape } from './pb'

/** The numbers of the few messages that a chat needs. */
const MSG = { multi: 1, push: 146, answer: 147, ask: 151, beat: 703, status: 716, signedIn: 751, signedOut: 757, people: 766, signIn: 5514, invite: 7005 }
const PROTO = 0x80000000, NO_JOB = 0xffffffffffffffffn, BASE = 76561197960265728n
const HEADER: Shape = { steamid: [1, 'long'], session: [2, 'signed'], app: [3, 'int'], from: [10, 'long'], to: [11, 'long'], name: [12, 'text'], result: [13, 'signed'], error: [14, 'text'] }
const LOGON: Shape = { protocol: [1, 'int'], os: [7, 'int'], ui: [32, 'int'], chat: [33, 'int'], account: [50, 'text'], nonce: [103, 'text'] }
const KV: Shape = { key: [1, 'text'], value: [2, 'text'] }
const PERSON: Shape = { id: [1, 'long'], state: [2, 'int'], app: [3, 'int'], ip: [4, 'int'], port: [5, 'int'], source: [25, 'long'], game: [55, 'text'], gameid: [56, 'long'], rich: [71, KV, 'many'], lobby: [73, 'long'] }
const PEOPLE: Shape = { friends: [2, PERSON, 'many'] }
const INCOMING: Shape = { friend: [1, 'long'], kind: [2, 'int'], text: [4, 'text'], at: [5, 'short'], n: [6, 'int'], echo: [7, 'bool'], plain: [8, 'text'] }
const CALLS = {
  'FriendMessages.SendMessage#1': [{ friend: [1, 'long'], kind: [2, 'int'], text: [3, 'text'], bbcode: [4, 'bool'] }, { text: [1, 'text'], at: [2, 'int'], n: [3, 'int'], plain: [4, 'text'] }],
  'FriendMessages.GetRecentMessages#1': [{ me: [1, 'long'], friend: [2, 'long'], count: [3, 'int'], bbcode: [6, 'bool'], last: [8, 'int'], n: [9, 'int'] }, { messages: [1, { who: [1, 'int'], at: [2, 'int'], text: [3, 'text'], n: [4, 'int'] }, 'many'] }],
  'FriendMessages.GetActiveMessageSessions#1': [{ since: [1, 'int'], some: [2, 'bool'] }, { sessions: [1, { who: [1, 'int'], last: [2, 'int'], seen: [3, 'int'], unread: [4, 'int'] }, 'many'] }],
  'FriendMessages.AckMessage#1': [{ friend: [1, 'long'], at: [2, 'int'] }, {}],
} as const satisfies Record<string, [Shape, Shape]>

/** Where somebody plays, when others can come along. */
export interface Joinable { app: string; lobby?: string; server?: string; connect?: string }

/** Turns what Steam knows into one of its own links. Steam asks before it starts a game with words from somebody else. */
export function joinLink(j: Joinable, friend: string): string | undefined {
  const lobby = j.lobby ?? /\+connect_lobby\s+"?(\d{10,20})/.exec(j.connect ?? '')?.[1], server = j.server ?? /\+connect\s+"?((?:\d{1,3}\.){3}\d{1,3}:\d{1,5})/.exec(j.connect ?? '')?.[1]
  if (!/^\d{1,10}$/.test(j.app)) return undefined
  if (lobby && /^\d{10,20}$/.test(lobby)) return `steam://joinlobby/${j.app}/${lobby}/${friend}`
  if (server && /^(\d{1,3}\.){3}\d{1,3}:\d{1,5}$/.test(server)) return `steam://connect/${server}`
  return j.connect?.trim() ? `steam://run/${j.app}//${encodeURIComponent(j.connect.trim())}/` : undefined
}
/** The same the other way around: what a game gets to hear when a friend accepts. */
const joinWords = (j: Joinable) => (j.connect ? j.connect : j.lobby ? `+connect_lobby ${j.lobby}` : j.server ? `+connect ${j.server}` : undefined)

/** Steam marks up its messages, a little like forums do. */
export function plainText(t: string): { text: string; invite?: StoreInvite } {
  const g = /\[gameinvite\b([^\]]*)\]/i.exec(t), attr = (n: string) => new RegExp(`\\b${n}="?([^"\\s\\]]+)`, 'i').exec(g?.[1] ?? '')?.[1]
  const text = t.replace(/\[emoticon\]([\s\S]*?)\[\/emoticon\]/gi, ':$1:').replace(/\[sticker\b[^\]]*\](?:[\s\S]*?\[\/sticker\])?/gi, '(a sticker)').replace(/\[img\b[^\]]*?src="?([^"\s\]]+)[^\]]*\](?:[\s\S]*?\[\/img\])?/gi, '$1')
    .replace(/\[(?:og|url)\b(?:=|[^\]]*?url=)"?([^"\s\]]+)[^\]]*\]([\s\S]*?)\[\/(?:og|url)\]/gi, (_, u: string, w: string) => (w.trim() && w.trim() !== u ? `${w.trim()} ${u}` : u)).replace(/(?<!\\)\[\/?[a-z][^\]]*\]/gi, '').replace(/\\([[\]\\])/g, '$1').trim()
  if (!g) return { text }
  const ref = attr('appid'), lobby = attr('lobbyid') ?? attr('steamidlobby'), friend = attr('steamid') ?? attr('steamid_sender') ?? '0'
  return { text, invite: { ref, link: ref ? joinLink({ app: ref, lobby, connect: attr('connect') }, friend) : undefined } }
}

export interface SteamChatHost {
  /** What Steam's chat page hands to its own scripts: a key for exactly this. */
  key(): Promise<{ id: string; account: string; token: string }>
  servers(): Promise<string[]>
  /** How the person shows up on Steam at the moment. The chat never changes that. */
  presence(): Promise<number>
  heard(friend: string, l: Line): void
  typing(friend: string): void
  waiting(friend: string, unread: number, at: number): void
  /** Somebody can be joined now, or no longer. */
  moved(): void
  title(app: string): string | undefined
  changed(): void
}
type Asked = { ok(v: any): void; no(e: Error): void; shape: Shape; late: NodeJS.Timeout }

/** Steam's chat, over the same line that its chat page in a browser uses. */
export class SteamChat implements Talk {
  readonly limit = 2000
  /** Who can be joined, and where. The person's own game is in here too. */
  readonly joins = new Map<string, Joinable>()
  trouble: string | undefined
  private ws: WebSocket | null = null
  private me = ''
  private session = 0
  private job = 0n
  private asked = new Map<string, Asked>()
  private beat: NodeJS.Timeout | undefined
  private again: NodeJS.Timeout | undefined
  private tries = 0
  private off = true
  private ready = false
  private hopes: (() => void)[] = []

  constructor(private h: SteamChatHost) {}

  get on() { return this.ready }
  start() { if (this.off) { this.off = false; this.tries = 0; void this.connect() } }
  stop() {
    this.off = true
    clearTimeout(this.again)
    this.close()
    this.trouble = undefined
    this.joins.clear()
  }
  private close() {
    clearInterval(this.beat)
    const w = this.ws
    this.ws = null
    this.ready = false
    for (const a of this.asked.values()) { clearTimeout(a.late); a.no(new Error('The line to Steam’s chat was cut. Try again.')) }
    this.asked.clear()
    try { w?.close() } catch { /* closed already */ }
  }
  private retry(why?: string) {
    this.close()
    if (why) this.trouble = why
    this.h.changed()
    if (!this.off) this.again = setTimeout(() => void this.connect(), Math.min(15 * 60_000, 4000 * 2 ** this.tries++))
  }

  private async connect() {
    try {
      const k = await this.h.key(), list = await this.h.servers()
      if (this.off) return
      if (!list.length) return this.retry('Steam’s chat can’t be reached right now.')
      this.me = k.id
      this.session = 0
      const ws = (this.ws = new WebSocket(`wss://${list[this.tries % list.length]}/cmsocket/`))
      ws.binaryType = 'arraybuffer'
      const late = setTimeout(() => { if (this.ws === ws && !this.ready) this.retry('Steam’s chat didn’t answer.') }, 20_000)
      ws.onopen = () => this.post(MSG.signIn, encode(LOGON, { protocol: 65580, os: 4294966596, ui: 4, chat: 2, account: k.account, nonce: k.token }))
      ws.onmessage = (e) => { try { if (this.ws === ws) this.read(Buffer.from(e.data as ArrayBuffer)) } catch { /* one message that makes no sense doesn't end the chat */ } }
      ws.onerror = () => {}
      ws.onclose = () => { clearTimeout(late); if (this.ws === ws) this.retry() }
    } catch (e) { if (!this.off) this.retry((e as Error).message) }
  }

  private post(kind: number, body: Uint8Array, head: Record<string, unknown> = {}) {
    const h = encode(HEADER, { steamid: this.me, session: this.session, from: NO_JOB, to: NO_JOB, ...head }), start = Buffer.alloc(8)
    start.writeUInt32LE((kind | PROTO) >>> 0, 0)
    start.writeUInt32LE(h.length, 4)
    this.ws?.send(Buffer.concat([start, h, body]))
  }

  private read(b: Buffer) {
    const kind = b.readUInt32LE(0)
    if (!(kind & PROTO)) return
    const len = b.readUInt32LE(4), head = decode(HEADER, b.subarray(8, 8 + len)), body = b.subarray(8 + len)
    this.take((kind & ~PROTO) >>> 0, head, body)
  }
  private take(kind: number, head: any, body: Buffer) {
    if (kind === MSG.multi) {
      const m = decode({ size: [1, 'int'], body: [2, 'bytes'] }, body)
      let all: Buffer = m.size ? gunzipSync(m.body) : m.body ?? Buffer.alloc(0)
      while (all.length >= 4) { const n = all.readUInt32LE(0); this.read(all.subarray(4, 4 + n)); all = all.subarray(4 + n) }
    } else if (kind === MSG.signedIn) {
      const r = decode({ result: [1, 'signed'], beat: [3, 'signed'] }, body)
      if (r.result !== 1) {
        // 84: too many attempts. Trying on would only make it longer.
        if (r.result === 84) this.tries = 8
        return this.retry(r.result === 84 ? 'Steam wants a break before the next attempt.' : 'Steam didn’t let the launcher into the chat.')
      }
      this.session = head.session ?? 0
      this.ready = true
      this.tries = 0
      this.trouble = undefined
      clearInterval(this.beat)
      this.beat = setInterval(() => this.post(MSG.beat, Buffer.alloc(0)), Math.max(5, r.beat || 9) * 1000)
      void this.h.presence().catch(() => 7).then((p) => { if (this.ready) this.post(MSG.status, encode({ state: [1, 'int'], answer: [7, 'bool'] }, { state: p, answer: true })) })
      for (const f of this.hopes.splice(0)) f()
      this.h.changed()
      void this.sessions()
    } else if (kind === MSG.signedOut) this.retry()
    else if (kind === MSG.answer) {
      const a = this.asked.get(String(head.to))
      if (!a) return
      this.asked.delete(String(head.to))
      clearTimeout(a.late)
      if (head.result !== undefined && head.result !== 1) a.no(new Error(head.result === 15 ? 'Steam doesn’t allow a message to this person.' : head.result === 84 || head.result === 25 ? 'Steam says these were too many messages at once. Wait a moment.' : 'Steam didn’t take that.'))
      else a.ok(decode(a.shape, body))
    } else if (kind === MSG.push && head.name === 'FriendMessagesClient.IncomingMessage#1') {
      const m = decode(INCOMING, body), friend = String(m.friend)
      if (m.kind === 2) { if (!m.echo) this.h.typing(friend) } else if (m.kind === 1 || m.kind === 3) { const l = this.line(m.text || m.plain || '', m.at, m.n, !!m.echo, friend); if (l.text || l.invite) this.h.heard(friend, l) }
    } else if (kind === MSG.people) {
      for (const p of decode(PEOPLE, body).friends) {
        const id = String(p.id), app = p.gameid && p.gameid !== '0' && BigInt(p.gameid) < 4294967296n ? String(p.gameid) : p.app ? String(p.app) : ''
        const connect = (p.rich as { key: string; value: string }[]).find((x) => x.key === 'connect')?.value, lobby = p.lobby && p.lobby !== '0' ? String(p.lobby) : undefined
        const server = p.ip && p.port ? `${[24, 16, 8, 0].map((n) => Math.floor(p.ip / 2 ** n) % 256).join('.')}:${p.port}` : undefined
        if (app && (connect || lobby || server)) this.joins.set(id, { app, connect, lobby, server }); else this.joins.delete(id)
      }
      this.h.moved()
    } else if (kind === MSG.invite) {
      const m = decode({ to: [1, 'long'], from: [2, 'long'], words: [3, 'text'] }, body), friend = String(m.from), app = head.app ? String(head.app) : this.joins.get(friend)?.app
      if (friend !== this.me && app) this.h.heard(friend, { id: `invite${Date.now()}`, mine: false, text: '', at: Date.now(), invite: { ref: app, title: this.h.title(app), link: joinLink({ ...this.joins.get(friend), app, connect: m.words }, friend) } })
    }
  }

  private line(raw: string, at: number, n: number | undefined, mine: boolean, friend: string): Line {
    const { text, invite } = plainText(raw)
    if (invite && !invite.link && !mine) { const j = this.joins.get(friend); if (j && (!invite.ref || j.app === invite.ref)) { invite.link = joinLink(j, friend); invite.ref ??= j.app } }
    if (invite) invite.title = invite.ref && this.h.title(invite.ref)
    return { id: `${at}.${n ?? 0}`, mine, text: invite ? '' : text, at: at * 1000 + (n ?? 0), invite }
  }

  /** Waits a moment for the line, so a message that is written right after the start isn't lost. */
  private async online() {
    if (this.ready) return
    if (!this.off && this.tries > 0) { clearTimeout(this.again); this.tries = 0; void this.connect() }
    await Promise.race([new Promise<void>((ok) => this.hopes.push(ok)), new Promise<void>((ok) => setTimeout(ok, 12_000))])
    if (!this.ready) throw new Error(this.trouble ?? 'Steam’s chat can’t be reached right now.')
  }
  private async call<N extends keyof typeof CALLS>(name: N, what: Record<string, unknown>): Promise<any> {
    await this.online()
    const [ask, shape] = CALLS[name] as unknown as [Shape, Shape], id = String(++this.job)
    return new Promise((ok, no) => {
      this.asked.set(id, { ok, no, shape, late: setTimeout(() => { this.asked.delete(id); no(new Error('Steam didn’t answer.')) }, 15_000) })
      this.post(MSG.ask, encode(ask, what), { from: id, name })
    })
  }

  private async sessions() {
    const r = await this.call('FriendMessages.GetActiveMessageSessions#1', { some: true }).catch(() => null)
    for (const s of r?.sessions ?? []) this.h.waiting(String(BASE + BigInt(s.who)), s.unread ?? 0, (s.last ?? 0) * 1000)
  }
  private async fetch(friend: string, more: object): Promise<Line[]> {
    const r = await this.call('FriendMessages.GetRecentMessages#1', { me: this.me, friend, count: 60, bbcode: true, last: 2147483647, ...more }), mine = BigInt(this.me) - BASE
    return r.messages.map((m: any) => this.line(m.text ?? '', m.at ?? 0, m.n, BigInt(m.who ?? 0) === mine, friend)).filter((l: Line) => l.text || l.invite)
  }
  history(friend: string) { return this.fetch(friend, {}) }
  older(friend: string, before: Line) { const [last, n] = before.id.split('.'); return /^\d+$/.test(last!) ? this.fetch(friend, { last: Number(last), n: Number(n) || 0 }) : Promise.resolve([]) }
  async send(friend: string, text: string): Promise<Line> {
    const r = await this.call('FriendMessages.SendMessage#1', { friend, kind: 1, text: text.replace(/\\/g, '\\\\').replace(/\[/g, '\\['), bbcode: true })
    return { id: `${r.at ?? Math.floor(Date.now() / 1000)}.${r.n ?? 0}`, mine: true, text, at: (r.at ? r.at * 1000 : Date.now()) + (r.n ?? 0) }
  }
  async seen(friend: string, last: Line) { if (this.ready) this.post(MSG.ask, encode(CALLS['FriendMessages.AckMessage#1'][0], { friend, at: Math.floor(last.at / 1000) }), { from: String(++this.job), name: 'FriendMessages.AckMessage#1' }) }
  async invite(friend: string): Promise<boolean> {
    const mine = this.joins.get(this.me), words = mine && joinWords(mine)
    if (!this.ready || !words) return false
    this.post(MSG.invite, encode({ to: [1, 'long'], from: [2, 'long'], words: [3, 'text'] }, { to: friend, from: this.me, words }), { app: Number(mine.app) })
    return true
  }
}
