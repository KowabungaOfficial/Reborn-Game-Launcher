import { randomBytes } from 'node:crypto'
import type { Friend } from './types'

type Seen = Pick<Friend, 'state' | 'game'>
const DOMAIN = 'prod.ol.epicgames.com'
const unescapeXml = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** What a friend's status line says. Games write their own text; Epic's app writes "Playing <title>". */
export function readStatus(resource: string, show: string | undefined, status: string | undefined): Seen {
  let j: any = null
  try { j = status ? JSON.parse(status) : null } catch { /* plain text */ }
  const text = String(j?.Status ?? (j ? '' : status ?? '')).trim(), title = /^playing\s+(.+)/i.exec(text)?.[1] ?? (j?.bIsPlaying && j.ProductName && !/launcher/i.test(j.ProductName) ? j.ProductName : undefined)
  const app = /^V2:([^:]+):/.exec(resource)?.[1]
  const game = title ?? (app && !/^launcher|EpicGamesLauncher|unattached|[0-9a-f]{32}$/i.test(app) ? app.replace(/([a-z])([A-Z])/g, '$1 $2') : undefined)
  return game ? { state: 'playing', game } : { state: show === 'away' || show === 'xa' ? 'away' : 'online' }
}

/**
 * Epic tells who is online over a chat connection (XMPP), the one its own app keeps open.
 * Nobody documents it, so nothing else depends on it: without it, friends are listed without a status.
 */
export class EpicStatus {
  readonly seen = new Map<string, Map<string, Seen>>()
  private ws: WebSocket | null = null
  private again: NodeJS.Timeout | undefined
  private beat: NodeJS.Timeout | undefined
  private tries = 0
  private off = true
  private playing: string | undefined
  private here = false

  constructor(private key: () => Promise<{ id: string; token: string }>, private changed: () => void, private url = 'wss://xmpp-service-prod.ol.epicgames.com//') {}

  start() { if (this.off) { this.off = false; this.tries = 0; void this.connect() } }
  stop() {
    this.off = true
    clearTimeout(this.again); clearInterval(this.beat)
    const w = this.ws
    this.ws = null
    this.here = false
    this.seen.clear()
    try { w?.close() } catch { /* closed */ }
  }

  of(id: string): Seen | undefined { const all = [...(this.seen.get(id)?.values() ?? [])]; return all.find((s) => s.state === 'playing') ?? all.find((s) => s.state === 'online') ?? all[0] }

  play(title: string | undefined) { this.playing = title; if (this.here) this.present() }
  private present() {
    const status = { Status: this.playing ? `Playing ${this.playing}` : 'Online', bIsPlaying: !!this.playing, bIsJoinable: false, bHasVoiceSupport: false, SessionId: '', ProductName: this.playing ?? 'Epic Games Launcher', Properties: {} }
    this.send(`<presence xmlns="jabber:client"><status>${escapeXml(JSON.stringify(status))}</status></presence>`)
  }
  private send(x: string) { try { this.ws?.send(x) } catch { /* the close event tries again */ } }

  private async connect() {
    try {
      const { id, token } = await this.key()
      if (this.off) return
      const ws = (this.ws = new WebSocket(this.url, 'xmpp'))
      let signedIn = false
      const open = () => this.send(`<open xmlns="urn:ietf:params:xml:ns:xmpp-framing" to="${DOMAIN}" version="1.0"/>`)
      ws.onopen = open
      ws.onerror = () => {}
      ws.onclose = () => { if (this.ws === ws) this.retry() }
      ws.onmessage = (e) => {
        const x = String(e.data)
        if (/<(stream:)?features/.test(x)) {
          if (!signedIn) this.send(`<auth xmlns="urn:ietf:params:xml:ns:xmpp-sasl" mechanism="PLAIN">${Buffer.from(`\0${id}\0${token}`).toString('base64')}</auth>`)
          else this.send(`<iq xmlns="jabber:client" type="set" id="bind"><bind xmlns="urn:ietf:params:xml:ns:xmpp-bind"><resource>V2:launcher:WIN::${randomBytes(16).toString('hex').toUpperCase()}</resource></bind></iq>`)
        } else if (/<success/.test(x)) { signedIn = true; open() } else if (/<failure/.test(x)) { this.tries = 99; ws.close() } else if (/<iq/.test(x) && /id=["']bind["']/.test(x)) {
          this.send('<iq xmlns="jabber:client" type="set" id="session"><session xmlns="urn:ietf:params:xml:ns:xmpp-session"/></iq>')
          this.here = true
          this.tries = 0
          this.present()
          clearInterval(this.beat)
          this.beat = setInterval(() => this.send(`<iq xmlns="jabber:client" type="get" id="ping" to="${DOMAIN}"><ping xmlns="urn:xmpp:ping"/></iq>`), 45_000)
        } else if (/<presence/.test(x)) this.read(x, id)
      }
    } catch { this.retry() }
  }

  private read(x: string, me: string) {
    for (const m of x.matchAll(/<presence\b([^>]*?)(?:\/>|>([\s\S]*?)<\/presence>)/g)) {
      const from = /from=["']([^"'@]+)@[^"'/]+\/([^"']*)["']/.exec(m[1]!)
      if (!from || from[1] === me) continue
      const [, id, resource] = from as unknown as [string, string, string], all = this.seen.get(id) ?? new Map<string, Seen>()
      this.seen.set(id, all)
      if (/type=["']unavailable["']/.test(m[1]!)) all.delete(resource)
      else all.set(resource, readStatus(resource, /<show>([^<]*)/.exec(m[2] ?? '')?.[1], unescapeXml(/<status>([\s\S]*?)<\/status>/.exec(m[2] ?? '')?.[1] ?? '')))
    }
    this.changed()
  }

  private retry() {
    clearInterval(this.beat)
    this.here = false
    this.ws = null
    if (this.seen.size) { this.seen.clear(); this.changed() }
    if (!this.off) this.again = setTimeout(() => void this.connect(), Math.min(30 * 60_000, 5000 * 2 ** this.tries++))
  }
}
