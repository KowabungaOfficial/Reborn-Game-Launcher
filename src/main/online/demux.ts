import tls from 'node:tls'
import { decode, encode, type Shape } from './pb'

const HOST = 'dmx.upc.ubisoft.com'

// Only the fields that are used here. Names and numbers from UplayDB's descriptions of the protocol.
const TOKEN: Shape = { ticket: [3, 'text'] }
const UP: Shape = {
  request: [1, { id: [1, 'int'], signIn: [2, { token: [1, TOKEN], client: [2, 'text'], keepAlive: [4, 'bool'] }], open: [3, { service: [2, 'text'] }], patch: [5, { track: [1, 'text'], test: [2, 'bool'] }] }],
  push: [2, { data: [1, { connection: [1, 'int'], data: [2, 'bytes'] }], keepAlive: [3, {}], version: [4, { version: [1, 'int'] }] }],
}
const DOWN: Shape = {
  response: [1, { id: [1, 'int'], signIn: [2, { success: [1, 'bool'], expired: [2, 'bool'], banned: [3, 'bool'] }], open: [3, { connection: [1, 'int'], success: [2, 'bool'] }], patch: [5, { success: [1, 'bool'], latest: [5, 'int'] }] }],
  push: [2, { data: [1, { connection: [1, 'int'], data: [2, 'bytes'] }], closed: [2, { connection: [1, 'int'] }], keepAlive: [3, {}], outdated: [5, {}] }],
}

const framed = (b: Buffer) => { const n = Buffer.alloc(4); n.writeUInt32BE(b.length); return Buffer.concat([n, b]) }
/** Cuts a stream into messages: four bytes of length, then the message. */
class Frames {
  private buf: Buffer = Buffer.alloc(0)
  constructor(private each: (b: Buffer) => void) {}
  push(d: Buffer) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d
    while (this.buf.length >= 4) {
      const n = this.buf.readUInt32BE(0)
      if (n > 256 * 1024 * 1024) throw new Error('Too long.')
      if (this.buf.length < 4 + n) return
      const m = this.buf.subarray(4, 4 + n)
      this.buf = this.buf.subarray(4 + n)
      this.each(m)
    }
  }
}

export class DemuxError extends Error { constructor(message: string, readonly over = false) { super(message) } }

/** One of Ubisoft's services behind the connection. */
export interface Channel<T = any> { ask(request: Record<string, any>): Promise<T>; readonly open: boolean }

/** The connection that Ubisoft Connect itself uses. Everything goes through one encrypted line. */
export class Demux {
  private sock: tls.TLSSocket
  private next = 1
  private waits = new Map<number, { ok(v: any): void; no(e: Error): void; timer: NodeJS.Timeout }>()
  private channels = new Map<number, { frames: Frames; end(): void }>()
  private gone: Error | null = null

  private constructor(sock: tls.TLSSocket, private timeout: number) {
    this.sock = sock
    const frames = new Frames((b) => this.heard(decode(DOWN, b)))
    sock.on('data', (d: Buffer) => { try { frames.push(d) } catch { this.end(new DemuxError('Ubisoft sent something that the launcher doesn’t understand.')) } })
    for (const e of ['error', 'close', 'end'] as const) sock.on(e, () => this.end(new DemuxError('The connection to Ubisoft was lost.')))
  }

  /** `at` is only for tests: another machine that has a certificate for the same name. */
  static connect(at = process.env.RGL_DEMUX, timeout = 25_000): Promise<Demux> {
    const [host, port] = (at || `${HOST}:443`).split(':')
    return new Promise((ok, no) => {
      const sock = tls.connect({ host, port: Number(port), servername: HOST, ALPNProtocols: undefined })
      const fail = () => { sock.destroy(); no(new DemuxError('Ubisoft can’t be reached right now.')) }
      const timer = setTimeout(fail, timeout)
      sock.once('error', fail)
      sock.once('secureConnect', () => { clearTimeout(timer); sock.off('error', fail); sock.setKeepAlive(true, 30_000); ok(new Demux(sock, timeout)) })
    })
  }

  get open() { return !this.gone }
  close() { this.end(new DemuxError('closed')) }
  private end(e: Error) {
    if (this.gone) return
    this.gone = e
    for (const w of this.waits.values()) { clearTimeout(w.timer); w.no(e) }
    this.waits.clear()
    for (const c of this.channels.values()) c.end()
    this.sock.destroy()
  }

  private send(m: Record<string, any>) { if (this.gone) throw this.gone; this.sock.write(framed(encode(UP, m))) }

  private ask(request: Record<string, any>): Promise<any> {
    const id = this.next++
    return new Promise((ok, no) => {
      const timer = setTimeout(() => { this.waits.delete(id); no(new DemuxError('Ubisoft didn’t answer.')) }, this.timeout)
      this.waits.set(id, { ok, no, timer })
      try { this.send({ request: { id, ...request } }) } catch (e) { clearTimeout(timer); this.waits.delete(id); no(e as Error) }
    })
  }

  private heard(m: any) {
    if (m.response) { const w = this.waits.get(m.response.id); if (w) { this.waits.delete(m.response.id); clearTimeout(w.timer); w.ok(m.response) } }
    const p = m.push
    if (p?.keepAlive) { try { this.send({ push: { keepAlive: {} } }) } catch { /* over anyway */ } }
    if (p?.data) this.channels.get(p.data.connection)?.frames.push(p.data.data)
    if (p?.closed) this.channels.get(p.closed.connection)?.end()
  }

  /** `known`: the number of the client that Ubisoft handed out last. */
  async signIn(ticket: string, known: number) {
    this.send({ push: { version: { version: known } } })
    const latest = (await this.ask({ patch: { track: 'DEFAULT', test: false } }).catch(() => null))?.patch?.latest
    if (latest && latest !== known) this.send({ push: { version: { version: latest } } })
    const r = (await this.ask({ signIn: { token: { ticket }, client: 'uplay_pc', keepAlive: false } })).signIn
    if (r?.banned) throw new DemuxError('Ubisoft has blocked this account.')
    if (!r?.success) throw new DemuxError('Ubisoft didn’t accept the sign-in.', true)
  }

  /** Opens a service. Its requests are numbered on their own. */
  async channel(service: string, up: Shape, down: Shape): Promise<Channel> {
    const r = (await this.ask({ open: { service } })).open
    if (!r?.success || !r.connection) throw new DemuxError('Ubisoft didn’t open what the launcher needs.')
    const waits = new Map<number, { ok(v: any): void; no(e: Error): void; timer: NodeJS.Timeout }>(), id: number = r.connection
    let next = 1, over = false
    const end = () => { over = true; this.channels.delete(id); for (const w of waits.values()) { clearTimeout(w.timer); w.no(new DemuxError('The connection to Ubisoft was lost.')) } waits.clear() }
    const frames = new Frames((b) => { const a = decode(down, b).response, w = a && waits.get(a.id); if (w) { waits.delete(a.id); clearTimeout(w.timer); w.ok(a) } })
    this.channels.set(id, { frames, end })
    const self = this
    return {
      get open() { return !over && self.open },
      ask: (request) => new Promise((ok, no) => {
        if (over) return no(new DemuxError('The connection to Ubisoft was lost.'))
        const n = next++, timer = setTimeout(() => { waits.delete(n); no(new DemuxError('Ubisoft didn’t answer.')) }, this.timeout * 2)
        waits.set(n, { ok, no, timer })
        try { this.send({ push: { data: { connection: id, data: framed(encode(up, { request: { id: n, ...request } })) } } }) } catch (e) { clearTimeout(timer); waits.delete(n); no(e as Error) }
      }),
    }
  }
}
