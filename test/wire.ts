import crypto from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'

/** A web socket server in a few lines, to play the other side of a chat. Plays no part in the launcher itself. */
export interface Peer { path: string; headers: http.IncomingHttpHeaders; send(x: string | Buffer): void; close(): void; heard: (string | Buffer)[]; on?: (x: string | Buffer) => void }
export async function wire(opened: (p: Peer) => void, port = 0) {
  const peers = new Set<Peer>()
  const s = http.createServer((_q, r) => { r.writeHead(404); r.end() })
  s.on('upgrade', (q, sock: Duplex) => {
    sock.on('error', () => {})
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${crypto.createHash('sha1').update(`${q.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')}\r\n\r\n`)
    const frame = (kind: number, b: Buffer) => { const h = b.length < 126 ? Buffer.from([128 | kind, b.length]) : b.length < 65536 ? Buffer.from([128 | kind, 126, b.length >> 8, b.length & 255]) : (() => { const x = Buffer.alloc(10); x[0] = 128 | kind; x[1] = 127; x.writeBigUInt64BE(BigInt(b.length), 2); return x })(); sock.write(Buffer.concat([h, b])) }
    const p: Peer = { path: q.url ?? '', headers: q.headers, heard: [], send: (x) => frame(typeof x === 'string' ? 1 : 2, Buffer.from(x as string)), close: () => { frame(8, Buffer.alloc(0)); sock.end() } }
    peers.add(p)
    sock.on('close', () => peers.delete(p))
    let rest = Buffer.alloc(0), parts: Buffer[] = [], first = 0
    sock.on('data', (d) => {
      rest = Buffer.concat([rest, d as Buffer])
      for (;;) {
        if (rest.length < 6) return
        let n = rest[1]! & 127, at = 2
        if (n === 126) { n = rest.readUInt16BE(2); at = 4 } else if (n === 127) { n = Number(rest.readBigUInt64BE(2)); at = 10 }
        if (rest.length < at + 4 + n) return
        const mask = rest.subarray(at, at + 4), body = Buffer.from(rest.subarray(at + 4, at + 4 + n)), kind = rest[0]! & 15, fin = !!(rest[0]! & 128)
        for (let i = 0; i < n; i++) body[i]! ^= mask[i % 4]!
        rest = rest.subarray(at + 4 + n)
        if (kind === 8) { p.close(); return }
        if (kind === 9) { frame(10, body); continue }
        if (kind > 8) continue
        if (kind) first = kind
        parts.push(body)
        if (!fin) continue
        const whole = Buffer.concat(parts), x = first === 1 ? whole.toString('utf8') : whole
        parts = []
        p.heard.push(x)
        p.on?.(x)
      }
    })
    opened(p)
  })
  await new Promise<void>((ok) => s.listen(port, '127.0.0.1', ok))
  const at = (s.address() as AddressInfo).port, own = globalThis.WebSocket
  return {
    port: at, peers,
    /** From here on every web socket ends up here, with the real address in its path. */
    catch() { globalThis.WebSocket = class extends own { constructor(u: string | URL, o?: any) { super(String(u).replace(/^wss?:\/\/([^/]+)/, `ws://127.0.0.1:${at}/$1`), o) } } as typeof WebSocket },
    async end() { globalThis.WebSocket = own; for (const p of peers) p.close(); s.closeAllConnections(); await new Promise((ok) => s.close(ok)) },
  }
}

/** Waits until something is true. */
export async function soon<T>(f: () => T | Promise<T>, what = 'it', ms = 4000): Promise<NonNullable<T>> { const t = Date.now(); for (;;) { const v = await f(); if (v) return v as NonNullable<T>; if (Date.now() - t > ms) throw new Error(`waited for ${what}`); await new Promise((r) => setTimeout(r, 10)) } }
