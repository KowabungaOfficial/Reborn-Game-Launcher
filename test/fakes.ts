import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { deflateSync, zstdCompressSync } from 'node:zlib'
import { ZipFile } from 'yazl'
import { decode, encode, type Shape } from '../src/main/online/pb'
import { MANIFEST, slicePath } from '../src/main/online/ubisoft'

// Pretend servers, for tests only: they answer the way the real ones are described.

/** A certificate for Ubisoft's name that only the test trusts. Nothing without openssl. */
export function testCert(name = 'dmx.upc.ubisoft.com'): { key: string; cert: string; ca: string; caFile: string } | null {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rgl-cert-')), f = (n: string) => path.join(d, n), ssl = (...a: string[]) => execFileSync('openssl', a, { stdio: 'ignore' })
  try {
    ssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-subj', '/CN=RGL test CA', '-keyout', f('ca.key'), '-out', f('ca.pem'))
    ssl('req', '-newkey', 'rsa:2048', '-nodes', '-subj', `/CN=${name}`, '-keyout', f('k.key'), '-out', f('k.csr'))
    fs.writeFileSync(f('ext'), `subjectAltName=DNS:${name}`)
    ssl('x509', '-req', '-in', f('k.csr'), '-CA', f('ca.pem'), '-CAkey', f('ca.key'), '-CAcreateserial', '-days', '30', '-extfile', f('ext'), '-out', f('k.pem'))
    return { key: fs.readFileSync(f('k.key'), 'utf8'), cert: fs.readFileSync(f('k.pem'), 'utf8'), ca: fs.readFileSync(f('ca.pem'), 'utf8'), caFile: f('ca.pem') }
  } catch { return null }
}

const TOP_UP: Shape = { request: [1, { id: [1, 'int'], signIn: [2, { token: [1, { ticket: [3, 'text'] }], client: [2, 'text'], keepAlive: [4, 'bool'] }], open: [3, { service: [2, 'text'] }], patch: [5, { track: [1, 'text'], test: [2, 'bool'] }] }], push: [2, { data: [1, { connection: [1, 'int'], data: [2, 'bytes'] }], keepAlive: [3, {}], version: [4, { version: [1, 'int'] }] }] }
const TOP_DOWN: Shape = { response: [1, { id: [1, 'int'], signIn: [2, { success: [1, 'bool'], expired: [2, 'bool'], banned: [3, 'bool'] }], open: [3, { connection: [1, 'int'], success: [2, 'bool'] }], patch: [5, { success: [1, 'bool'], latest: [5, 'int'] }] }], push: [2, { data: [1, { connection: [1, 'int'], data: [2, 'bytes'] }], closed: [2, { connection: [1, 'int'] }], keepAlive: [3, {}] }] }
const OWN_UP: Shape = { request: [1, { id: [1, 'int'], start: [2, { associations: [2, 'bool'], version: [3, 'int'] }], token: [28, { product: [1, 'int'] }], ticket: [30, 'text'], session: [31, 'text'] }] }
const OWN_DOWN: Shape = { response: [1, { id: [1, 'int'], start: [2, { success: [1, 'bool'], owned: [2, { games: [1, { id: [1, 'int'], owned: [20, 'bool'], type: [8, 'int'], state: [13, 'int'], config: [17, 'text'], uplay: [19, 'int'], manifest: [21, 'text'], partner: [38, 'int'] }, 'many'] }] }], token: [27, { success: [1, 'bool'], token: [2, 'text'], until: [3, 'int'] }] }] }
const DL_UP: Shape = { request: [1, { id: [1, 'int'], start: [2, { token: [5, 'text'] }], urls: [3, { wanted: [1, { product: [1, 'int'], paths: [2, 'text', 'many'] }, 'many'] }] }] }
const DL_DOWN: Shape = { response: [1, { id: [1, 'int'], start: [2, { ok: [1, 'bool'] }], urls: [3, { answers: [1, { result: [1, 'int'], files: [2, { urls: [1, 'text', 'many'] }, 'many'] }, 'many'], ttl: [2, 'int'] }] }] }

export interface UbiGame { id: number; uplay?: number; title: string; manifest?: string; config?: string; type?: number; partner?: number; owned?: boolean }
export const ubiConfig = (title: string, more = '') => `version: 2.0\nroot:\n  name: l1\n  thumb_image: thumb.jpg\n  background_image: wide.jpg\n  start_game:\n    online:\n      executables:\n        - path:\n            relative: Game.exe\n${more}localizations:\n  default:\n    l1: "${title}"\n`

/** Ubisoft's connection. `url` says where a file is; `heard` gets everything that was asked. */
export function ubiServer(cert: { key: string; cert: string }, o: { games(): UbiGame[]; ticket(t: string): boolean; url(p: string): string[]; heard?(what: string, more?: any): void; ttl?: number; drop?(): boolean }) {
  const framed = (b: Buffer) => { const n = Buffer.alloc(4); n.writeUInt32BE(b.length); return Buffer.concat([n, b]) }
  const cutter = (each: (b: Buffer) => void) => { let buf: Buffer = Buffer.alloc(0); return (d: Buffer) => { buf = Buffer.concat([buf, d]); while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32BE(0)) { const n = buf.readUInt32BE(0), m = buf.subarray(4, 4 + n); buf = buf.subarray(4 + n); each(m) } } }
  return tls.createServer({ key: cert.key, cert: cert.cert }, (sock) => {
    let signed = false, next = 7, version = 0
    const services = new Map<number, (d: Buffer) => void>()
    const send = (m: any) => { const b = framed(encode(TOP_DOWN, m)); sock.write(b.subarray(0, 3)); sock.write(b.subarray(3)) } // in two pieces, as real networks do
    sock.on('error', () => {})
    sock.on('data', cutter((b) => {
      const m = decode(TOP_UP, b), r = m.request
      if (m.push?.version) version = m.push.version.version
      if (m.push?.data) services.get(m.push.data.connection)?.(m.push.data.data)
      if (!r) return
      if (r.patch) return send({ response: { id: r.id, patch: { success: true, latest: 14000 } } })
      if (r.signIn) { signed = version === 14000 && o.ticket(r.signIn.token.ticket); o.heard?.('sign-in', { ok: signed, version }); send({ push: { keepAlive: {} } }); return send({ response: { id: r.id, signIn: { success: signed, expired: !signed } } }) }
      if (r.open) {
        const id = next++, own = r.open.service === 'ownership_service', up = own ? OWN_UP : DL_UP, down = own ? OWN_DOWN : DL_DOWN
        let ready = false
        services.set(id, cutter((x) => {
          const q = decode(up, x).request, answer = (a: any) => { const d = framed(encode(down, { response: { id: q.id, ...a } })); send({ push: { data: { connection: id, data: d.subarray(0, 2) } } }); send({ push: { data: { connection: id, data: d.subarray(2) } } }) }
          if (own && q.start) { ready = true; o.heard?.('library'); return answer({ start: { success: true, owned: { games: o.games().map((g) => ({ owned: g.owned ?? true, type: g.type ?? 0, state: 3, ...g })) } } }) }
          if (own && q.token) return answer({ token: { success: o.games().some((g) => g.id === q.token.product), token: `own-${q.token.product}`, until: Math.floor(Date.now() / 1000) + 600 } })
          if (q.start) { ready = /^own-\d+$/.test(q.start.token); return answer({ start: { ok: ready } }) }
          if (q.urls) { const paths: string[] = q.urls.wanted[0].paths; o.heard?.('urls', paths.length); if (o.drop?.()) return sock.destroy(); answer({ urls: { answers: [ready ? { result: 0, files: paths.map((p) => ({ urls: o.url(p) })) } : { result: 1 }], ttl: o.ttl ?? 300 } }) }
        }))
        return send({ response: { id: r.id, open: { connection: id, success: signed } } })
      }
    }))
  })
}

/** Cuts files into slices and packs them, like Ubisoft does. */
export function ubiBuild(files: { name: string; data: Buffer; language?: string; uplay?: number; optional?: boolean }[], o: { method?: 1 | 3; slice?: number; runs?: any[]; registry?: any[] } = {}): { sha: string; files: Map<string, Buffer> } {
  const out = new Map<string, Buffer>(), size = o.slice ?? 64 * 1024, chunks = new Map<string, any>()
  for (const f of files) {
    const k = `${f.language}/${f.uplay}/${f.optional}`, c = chunks.get(k) ?? { id: chunks.size + 1, type: f.optional ? 1 : 0, files: [], language: f.language, uplay: f.uplay, uplays: [] }
    chunks.set(k, c)
    const hashes: Buffer[] = [], slices: any[] = []
    for (let i = 0; i < f.data.length; i += size) {
      const part = f.data.subarray(i, i + size), h = createHash('sha1').update(part).digest(), z = o.method === 3 ? zstdCompressSync(part) : deflateSync(part)
      out.set(slicePath(h.toString('hex')), z)
      hashes.push(h)
      slices.push({ size: part.length, packed: z.length, at: i })
    }
    c.files.push({ name: f.name, size: f.data.length, dir: false, hashes, slices })
  }
  const raw = Buffer.concat([Buffer.alloc(356, 7), deflateSync(encode(MANIFEST, { licenses: [], runs: o.runs ?? [], registry: o.registry ?? [], chunks: [...chunks.values()], packed: true, version: '1.0', method: o.method ?? 1, languages: [{ code: 'en-US' }, { code: 'de-DE' }] }))]), sha = createHash('sha1').update(raw).digest('hex').toUpperCase()
  out.set(`manifests/${sha}.manifest`, raw)
  return { sha, files: out }
}

/** One large archive, with stored and packed files, and with the longer numbers that large games need. */
export async function zipOf(files: { name: string; data: Buffer; store?: boolean }[], long = false): Promise<Buffer> {
  const z = new ZipFile(), bits: Buffer[] = []
  for (const f of files) if (f.name.endsWith('/')) z.addEmptyDirectory(f.name); else z.addBuffer(f.data, f.name, { compress: !f.store, forceZip64Format: long })
  z.end({ forceZip64Format: long } as any)
  for await (const b of z.outputStream as any) bits.push(b)
  return Buffer.concat(bits)
}

/** Serves files with ranges, slowly or badly when a test wants that. */
export function fileServer(get: (path: string) => Buffer | undefined, o: { before?(path: string, range?: [number, number]): number | void } = {}) {
  return http.createServer((q, r) => {
    const p = decodeURIComponent(q.url!.split('?')[0]!.slice(1)), b = get(p), m = /^bytes=(\d+)-(\d+)$/.exec(q.headers.range ?? '')
    const say = o.before?.(p, m ? [Number(m[1]), Number(m[2])] : undefined)
    if (say === -1) return void q.socket.destroy()
    if (say) { r.writeHead(say); return void r.end() }
    if (!b) { r.writeHead(404); return void r.end() }
    if (!m) { r.writeHead(200, { 'Content-Length': b.length }); return void r.end(b) }
    const from = Number(m[1]), to = Math.min(b.length - 1, Number(m[2]))
    r.writeHead(206, { 'Content-Range': `bytes ${from}-${to}/${b.length}`, 'Content-Length': to - from + 1 })
    r.end(b.subarray(from, to + 1))
  })
}

/** Battle.net's download service. It writes a small game into the folder it is told. */
export function agentServer(o: { heard: { method: string; path: string; body: any; auth?: string }[]; step?: number; refuse?: Record<string, any>; done?(dir: string, uid: string): void }) {
  const at = new Map<string, number>(), dirs = new Map<string, string>()
  return http.createServer((q, r) => {
    const bits: Buffer[] = []
    q.on('data', (c) => bits.push(c))
    q.on('end', () => {
      const body = bits.length ? JSON.parse(Buffer.concat(bits).toString()) : undefined, p = q.url!.slice(1), json = (v: any, s = 200) => { r.writeHead(s, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(v)) }
      if (p !== 'agent') o.heard.push({ method: q.method!, path: p, body, auth: q.headers.authorization })
      if (p === 'agent') return json(q.method === 'DELETE' ? {} : { pid: 1, authorization: '4242' })
      if (q.headers['user-agent'] !== 'phoenix-agent/1.0' || q.headers.authorization !== '4242') return json({ error: 1004 }, 401)
      const no = o.refuse?.[`${q.method} ${p} ${body?.uid ?? ''}`.trim()] ?? o.refuse?.[`${q.method} ${p}`]
      if (no) return json(no, 400)
      const [kind, uid] = p.split('/')
      if (q.method === 'POST' && !uid) return json({ response_uri: `/${kind}/${body.uid}`, result_uri: `/game/${body.uid}` })
      if (q.method === 'POST') { dirs.set(uid!, body.game_dir); return json({}) }
      const n = Math.min(1, (at.get(uid!) ?? 0) + (o.step ?? 0.25))
      at.set(uid!, n)
      if (n === 1) o.done?.(dirs.get(uid!) ?? '', uid!)
      json({ progress: n, download_complete: n === 1, playable: n > 0.5 })
    })
  })
}
export const listen = (s: { listen(p: number, h: string, cb: () => void): unknown; address(): any }) => new Promise<number>((ok) => s.listen(0, '127.0.0.1', () => ok(s.address().port)))
