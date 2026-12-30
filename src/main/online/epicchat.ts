import { generateKeyPairSync, randomBytes, randomUUID, sign, type KeyObject } from 'node:crypto'
import type { Fetch } from '../saves/manifest'
import type { Line, Talk } from './chat'
import { FORM, form, HttpError, Web } from './web'

const API = 'https://api.epicgames.dev/epic', KEYS = 'https://publickey-service-prod.ecbc.live.use1a.on.epicgames.com/publickey/v2/publickey'
const NO = 'Epic didn’t let the launcher into its chat.'

export interface EpicChatHost {
  /** A one-time code of the account, which the chat's own sign-in takes. */
  code(): Promise<{ id: string; code: string; basic: string }>
  /** The account's usual key. */
  key(): Promise<{ id: string; token: string }>
  heard(friend: string, l: Line): void
  changed(): void
}

/** Messages are wrapped twice: JSON in base64 in JSON. */
export function unwrap(body: string | undefined): string {
  if (!body) return ''
  try { const t = Buffer.from(body, 'base64').toString('utf8').replace(/\0+$/, ''); try { const j = JSON.parse(t); return typeof j?.msg === 'string' ? j.msg : t } catch { return /[\x00-\x08\ufffd]/.test(t) ? body : t } } catch { return body }
}

/**
 * Epic's text chat, which its launcher has since January 2026. It is the social part of Epic Online Services: a sign-in of its own,
 * a line for what comes in (STOMP over a web socket), and signed messages. Epic doesn't document it, so everything here may say no.
 */
export class EpicChat implements Talk {
  readonly limit = 256
  trouble: string | undefined
  private me = ''
  private token: { value: string; refresh?: string; until: number; place: string; basic: string } | null = null
  private ws: WebSocket | null = null
  private off = true
  private tries = 0
  private again: NodeJS.Timeout | undefined
  private beat: NodeJS.Timeout | undefined
  private signer: { key: KeyObject; jwt: string } | null = null
  private rooms = new Map<string, string>()
  private web: Web

  constructor(fetch: Fetch, private h: EpicChatHost, private line = 'wss://connect.epicgames.dev/v2') { this.web = new Web(fetch, 'Epic Games') }

  start() { if (this.off) { this.off = false; this.tries = 0; void this.connect() } }
  stop() { this.off = true; clearTimeout(this.again); this.hang(); this.token = null; this.signer = null; this.rooms.clear(); this.trouble = undefined }
  private hang() { clearInterval(this.beat); const w = this.ws; this.ws = null; try { w?.close() } catch { /* closed already */ } }

  private async session(): Promise<NonNullable<EpicChat['token']>> {
    if (this.token && this.token.until - Date.now() > 5 * 60_000) return this.token
    const ask = (basic: string, more: Record<string, string>) => this.web.json(`${API}/oauth/v2/token`, { method: 'POST', headers: { ...FORM, Authorization: `Basic ${basic}` }, body: form({ token_type: 'epic_id', ...more }) })
    let r: any, basic = this.token?.basic ?? ''
    if (this.token?.refresh) r = await ask(basic, { grant_type: 'refresh_token', refresh_token: this.token.refresh }).catch(() => null)
    if (!r) { const c = await this.h.code(); basic = c.basic; this.me = c.id; r = await ask(basic, { grant_type: 'exchange_code', exchange_code: c.code }) }
    if (!r?.access_token) throw new Error(NO)
    // The key says itself for which part of Epic it is.
    let inside: any = {}
    try { inside = JSON.parse(Buffer.from(String(r.access_token).replace(/^eg1~/, '').split('.')[1] ?? '', 'base64url').toString('utf8')) } catch { /* not that kind of key */ }
    return (this.token = { value: r.access_token, refresh: r.refresh_token, until: Date.parse(r.expires_at) || Date.now() + (Number(r.expires_in) || 3600) * 1000, place: String(inside.pfdid ?? r.deployment_id ?? ''), basic })
  }

  private retry(why?: string) {
    this.hang()
    if (why !== undefined) this.trouble = why || undefined
    this.h.changed()
    if (!this.off) this.again = setTimeout(() => void this.connect(), Math.min(30 * 60_000, 5000 * 3 ** this.tries++))
  }
  private async connect() {
    try {
      const t = await this.session()
      if (this.off) return
      const ws = (this.ws = new (WebSocket as any)(this.line, { headers: { Authorization: `Bearer ${t.value}`, 'Epic-Connect-Device-Id': ' ', 'Epic-Connect-Protocol': 'stomp' } }) as WebSocket), auth = `Bearer ${t.value}`
      const say = (command: string, headers: Record<string, string>) => ws.send(`${command}\n${Object.entries(headers).map(([k, v]) => `${k}:${v}`).join('\n')}\n\n\0`)
      const late = setTimeout(() => { if (this.ws === ws) this.retry(NO) }, 20_000)
      ws.onopen = () => say('CONNECT', { 'accept-version': '1.0,1.1,1.2', 'heart-beat': '30000,0', authorization: auth })
      ws.onerror = () => {}
      ws.onclose = () => { clearTimeout(late); if (this.ws === ws) this.retry(this.tries ? NO : undefined) }
      ws.onmessage = (e) => {
        const x = String(e.data), cut = x.indexOf('\n\n'), command = x.split('\n', 1)[0]!.trim()
        if (command === 'CONNECTED') {
          say('SUBSCRIBE', { id: `sub-${randomBytes(4).toString('hex')}`, destination: `deploymentId/${t.place}/epicAccountId/${this.me}`, authorization: auth, 'ec-coord-accept-language': 'en' })
          clearInterval(this.beat)
          this.beat = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send('\n') }, 30_000)
          return
        }
        if (command === 'ERROR') return this.retry(NO)
        if (command !== 'MESSAGE' || cut < 0) return
        let m: any
        try { m = JSON.parse(x.slice(cut + 2).replace(/\0+\s*$/, '')) } catch { return }
        if (m.type === 'core.connect.v1.connected') { clearTimeout(late); this.tries = 0; this.trouble = undefined; this.h.changed() } else if (m.type === 'core.connect.v1.connect-failed') this.retry(NO)
        else if (/^social\.chat\.v1\.NEW_(WHISPER|MESSAGE)$/.test(m.type ?? '')) {
          const p = m.payload ?? {}, from = String(p.message?.senderId ?? ''), room = p.conversation?.conversationId, text = unwrap(p.message?.body)
          // Groups have no place here: only what a friend writes to this person.
          if (!text || (p.conversation && p.conversation.type !== 'dm')) return
          const friend = from !== this.me ? from : [...this.rooms].find(([, r]) => r === room)?.[0]
          if (!friend) return
          if (room) this.rooms.set(friend, room)
          this.h.heard(friend, { id: String(m.id ?? `${from}:${p.message.time}`), mine: from === this.me, text, at: Number(p.message.time) || Date.now() })
        }
      }
    } catch (e) { if (!this.off) this.retry(e instanceof HttpError && !e.status ? e.message : NO) }
  }

  private async call(url: string, method: string, body?: unknown) {
    const t = await this.session()
    return this.web.json(`${API}/chat/v1/public/_/${url}`, { method, headers: { Authorization: `Bearer ${t.value}`, 'Content-Type': 'application/json', 'X-Epic-Correlation-ID': `EOS-${Date.now()}-${randomUUID()}` }, body: body ? JSON.stringify(body) : undefined })
  }
  private async room(friend: string): Promise<string> {
    let r = this.rooms.get(friend)
    if (!r) { r = (await this.call('conversations?createIfExists=false', 'POST', { title: '', type: 'dm', members: [this.me, friend] }))?.conversationId; if (!r) throw new Error(NO); this.rooms.set(friend, r) }
    return r
  }
  /** Every message is signed with a key that Epic knows. It is made anew each time the launcher runs. */
  private async signing() {
    if (this.signer) return this.signer
    const { privateKey, publicKey } = generateKeyPairSync('ed25519'), raw = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32), a = await this.h.key()
    const r = await this.web.json(KEYS, { method: 'POST', headers: { Authorization: `bearer ${a.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ key: raw.toString('base64'), algorithm: 'ed25519' }) })
    if (!r?.jwt) throw new Error(NO)
    return (this.signer = { key: privateKey, jwt: r.jwt })
  }

  async history(friend: string): Promise<Line[]> {
    await this.session().catch((e) => { throw e instanceof HttpError && !e.status ? e : new Error(NO) })
    const room = await this.room(friend).catch(() => { throw new Error(NO) }), r = await this.call(`conversations/${encodeURIComponent(room)}/messages`, 'GET').catch(() => null), rows: any[] = Array.isArray(r) ? r : r?.messages ?? r?.elements ?? r?.data ?? []
    return rows.map((m): Line => { const x = m?.message ?? m, at = x?.time ?? x?.createdAt ?? x?.timestamp; return { id: String(m?.id ?? x?.id ?? x?.messageId ?? `${x?.senderId}:${at}`), mine: x?.senderId === this.me, text: unwrap(x?.body), at: Number(at) || Date.parse(at) || 0 } }).filter((l) => l.text && l.at)
  }
  async send(friend: string, text: string): Promise<Line> {
    try {
      await this.session()
      const [room, s] = [await this.room(friend), await this.signing()], at = Date.now()
      const body = Buffer.from(JSON.stringify({ mid: randomUUID(), sid: this.me, rid: room, msg: text, tst: at, seq: 1, rec: false, mts: [], cty: 'Persistent' }), 'utf8').toString('base64')
      const signature = sign(null, Buffer.concat([Buffer.from(body, 'utf8'), Buffer.from([0])]), s.key).toString('base64')
      await this.call(`conversations/${encodeURIComponent(room)}/messages?fromAccountId=${this.me}`, 'POST', { allowedRecipients: [friend, this.me], message: { body }, isReportable: false, metadata: { TmV: '2', Pub: s.jwt, Sig: signature, PlfNm: 'WIN', PlfId: this.me } })
      return { id: `${this.me}:${at}`, mine: true, text, at }
    } catch (e) { throw new Error(e instanceof HttpError && [0, 429].includes(e.status) ? e.message : 'Epic didn’t take this message.') }
  }
}
