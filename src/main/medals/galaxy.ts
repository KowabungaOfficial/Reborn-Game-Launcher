import net from 'node:net'

/**
 * GOG games ask GOG Galaxy for their achievements, over a line inside the PC. While Galaxy isn't running, the launcher answers there.
 * The messages were worked out by Comet (https://github.com/imLinguin/comet, Apache License 2.0); this is a version of its own.
 */

export const GALAXY_PORT = 9977
/** One achievement as Galaxy sends it. Its numbers are too long for a JavaScript number. */
export interface GalaxyMedal { id: string; key: string; name: string; about: string; icon: string; gray: string; visible: boolean; at?: number; rarity?: number }
export interface GalaxyStat { id: string; key: string; kind: 'int' | 'float' | 'avgrate'; value: number; only?: boolean; window?: number; from?: number; min?: number; max?: number; change?: number }
/** What a game gets to see. */
export interface GalaxyData {
  /** The key that the game's own part signs in with. Without one it works as if the PC was offline. */
  refresh?: string
  user: string
  name: string
  mode: string
  medals: GalaxyMedal[]
  stats: GalaxyStat[]
}
export interface GalaxyHost {
  /** The folder with GOG's library for games, made with this version of Microsoft's compiler. */
  peer(version: string): Promise<string>
  open(client: string, secret: string): Promise<GalaxyData>
  unlocked(client: string, m: GalaxyMedal): void
  cleared(client: string, m: GalaxyMedal): void
  stat(client: string, s: GalaxyStat): void
  /** Minutes in this game so far. */
  minutes(): number
  language(): string
}

// ---------------------------------------------------------------- the messages: Protocol Buffers, by hand

type Value = bigint | Buffer
export function unpack(b: Buffer): Map<number, Value[]> {
  const out = new Map<number, Value[]>()
  let i = 0
  const varint = () => { let v = 0n; for (let s = 0n; ; s += 7n) { const x = b[i++]; if (x === undefined || s > 63n) throw new Error('cut off'); v |= BigInt(x & 127) << s; if (x < 128) return v } }
  while (i < b.length) {
    const tag = Number(varint()), no = tag >>> 3, wire = tag & 7
    let v: Value
    if (wire === 0) v = varint()
    else if (wire === 1) { v = b.readBigUInt64LE(i); i += 8 } else if (wire === 5) { v = BigInt(b.readUInt32LE(i)); i += 4 } else if (wire === 2) { const n = Number(varint()); if (i + n > b.length) throw new Error('cut off'); v = b.subarray(i, i + n); i += n } else throw new Error('unknown')
    out.set(no, [...(out.get(no) ?? []), v])
  }
  return out
}
const varint = (v: bigint | number): Buffer => { let n = BigInt.asUintN(64, BigInt(v)); const out: number[] = []; do { const x = Number(n & 127n); n >>= 7n; out.push(n ? x | 128 : x) } while (n); return Buffer.from(out) }
const tag = (no: number, wire: number) => varint((no << 3) | wire)
export const put = {
  num: (no: number, v?: number | bigint) => (v === undefined ? Buffer.alloc(0) : Buffer.concat([tag(no, 0), varint(v)])),
  yes: (no: number, v?: boolean) => (v === undefined ? Buffer.alloc(0) : Buffer.concat([tag(no, 0), varint(v ? 1 : 0)])),
  long: (no: number, v: string | bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt.asUintN(64, BigInt(v))); return Buffer.concat([tag(no, 1), b]) },
  word: (no: number, v?: number) => { if (v === undefined) return Buffer.alloc(0); const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return Buffer.concat([tag(no, 5), b]) },
  real: (no: number, v?: number) => { if (v === undefined) return Buffer.alloc(0); const b = Buffer.alloc(4); b.writeFloatLE(v); return Buffer.concat([tag(no, 5), b]) },
  wide: (no: number, v?: number) => { if (v === undefined) return Buffer.alloc(0); const b = Buffer.alloc(8); b.writeDoubleLE(v); return Buffer.concat([tag(no, 1), b]) },
  text: (no: number, v?: string | Buffer) => { if (v === undefined) return Buffer.alloc(0); const b = Buffer.isBuffer(v) ? v : Buffer.from(v); return Buffer.concat([tag(no, 2), varint(b.length), b]) },
}
/** A message with its head: how long that is, whose service, which kind, how much follows, and which question it answers. */
export function frame(sort: number, type: number, body: Buffer, answers?: bigint, code?: number): Buffer {
  const head = Buffer.concat([put.num(1, sort), put.num(2, type), put.num(3, body.length), ...(answers === undefined ? [] : [put.num(100, answers)]), put.num(101, code)]), n = Buffer.alloc(2)
  n.writeUInt16BE(head.length)
  return Buffer.concat([n, head, body])
}

const SORT = 1
const KIND = { library: 1, auth: 3, stats: 15, setStat: 17, dropStats: 19, globalStats: 21, medals: 23, unlock: 25, clear: 27, dropMedals: 29, boards: 31, entries: 33, around: 34, ofUsers: 35, score: 37, boardsByKey: 40, makeBoard: 41, time: 43, session: 49, overlay: 58 } as const
const VALUE = { int: 1, float: 2, avgrate: 3 } as const
/** Galaxy marks what a number stands for in its first byte. 2 is a person. */
const person = (id: string) => (2n << 56n) | (BigInt(id) & ((1n << 56n) - 1n))
const str = (v?: Value) => (Buffer.isBuffer(v) ? v.toString('utf8') : '')
const signed = (v: bigint) => Number(BigInt.asIntN(32, v))
const real = (v: bigint) => { const b = Buffer.alloc(4); b.writeUInt32LE(Number(v)); return b.readFloatLE() }

/** The line that games look for. Only one program can have it, so while Galaxy runs this one steps aside. */
export class GalaxyLine {
  private server: net.Server | null = null
  private lines = new Set<net.Socket>()
  constructor(private h: GalaxyHost) {}

  start(port = GALAXY_PORT): Promise<boolean> {
    return new Promise((ok) => {
      const s = net.createServer((c) => this.serve(c))
      s.once('error', () => ok(false))
      s.listen(port, '127.0.0.1', () => { this.server = s; ok(true) })
    })
  }
  async stop() {
    const s = this.server
    this.server = null
    for (const c of this.lines) c.destroy()
    if (s) await new Promise<void>((ok) => s.close(() => ok()))
  }

  private serve(c: net.Socket) {
    this.lines.add(c)
    c.on('error', () => {})
    c.on('close', () => this.lines.delete(c))
    let got: Buffer = Buffer.alloc(0), turn: Promise<unknown> = Promise.resolve()
    const game: { client: string; data?: GalaxyData } = { client: '' }
    c.on('data', (x) => {
      const d = Buffer.from(x as Buffer)
      got = got.length ? Buffer.concat([got, d]) : d
      for (;;) {
        if (got.length < 2) return
        const n = got.readUInt16BE(0)
        if (got.length < 2 + n) return
        let head: Map<number, Value[]>
        try { head = unpack(got.subarray(2, 2 + n)) } catch { c.destroy(); return }
        const size = Number((head.get(3)?.[0] as bigint) ?? 0n)
        if (size > 8_000_000) { c.destroy(); return }
        if (got.length < 2 + n + size) return
        const body = Buffer.from(got.subarray(2 + n, 2 + n + size)), sort = Number((head.get(1)?.[0] as bigint) ?? 0n), type = Number((head.get(2)?.[0] as bigint) ?? 0n), ask = head.get(4)?.[0] as bigint | undefined
        got = got.subarray(2 + n + size)
        // One after the other, because a game counts on what it said before.
        turn = turn.then(async () => {
          const r = await this.answer(game, sort, type, body, c).catch((e) => { console.error('galaxy', type, e instanceof Error ? e.message : e); return null })
          if (r && !c.destroyed) c.write(frame(sort, r.type, r.body ?? Buffer.alloc(0), ask, r.code))
        })
      }
    })
  }

  private async answer(g: { client: string; data?: GalaxyData }, sort: number, type: number, body: Buffer, c: net.Socket): Promise<{ type: number; body?: Buffer; code?: number } | null> {
    if (process.env.RGL_GALAXY_LOG) console.error('galaxy asked', sort, type, body.toString('hex').slice(0, 200))
    if (sort !== SORT) return null // chats, news and Galaxy's own overlay
    const q = unpack(body), num = (no: number) => q.get(no)?.[0] as bigint | undefined, d = g.data
    switch (type) {
      case KIND.library: {
        const version = str(q.get(3)?.[0])
        return { type: 2, body: Buffer.concat([put.text(1, await this.h.peer(/^\d{2}$/.test(version) ? version : '18')), put.num(2, 3)]) }
      }
      case KIND.auth: {
        g.client = str(q.get(1)?.[0]).slice(0, 40)
        g.data = await this.h.open(g.client, str(q.get(2)?.[0]))
        // Games wait until the overlay says how it is.
        c.write(frame(SORT, KIND.overlay, put.num(1, 3)))
        return { type: 4, body: Buffer.concat([put.text(1, g.data.refresh), put.num(2, 0), put.long(3, person(g.data.user)), put.text(4, g.data.name), put.num(5, 0)]) }
      }
      case KIND.stats: return { type: 16, body: Buffer.concat((d?.stats ?? []).map((s) => put.text(1, Buffer.concat([
        put.long(1, s.id), put.text(2, s.key), put.num(3, VALUE[s.kind]), ...(s.kind === 'int' ? [put.num(5, s.value), put.num(8, s.from), put.num(10, s.min), put.num(12, s.max), put.num(14, s.change)] : [put.real(4, s.value), put.real(7, s.from), put.real(9, s.min), put.real(11, s.max), put.real(13, s.change)]), put.wide(6, s.window), put.yes(15, !!s.only)])))) }
      case KIND.setStat: {
        const id = String(num(1) ?? 0n), s = d?.stats.find((x) => x.id === id)
        if (s) { s.value = s.kind === 'int' ? signed(num(4) ?? 0n) : real(num(3) ?? 0n); this.h.stat(g.client, s) }
        return { type: 18 }
      }
      case KIND.dropStats: { for (const s of d?.stats ?? []) { s.value = s.from ?? 0; this.h.stat(g.client, s) } return { type: 20 } }
      case KIND.globalStats: return { type: 22 }
      case KIND.medals: return { type: 24, body: Buffer.concat([...(d?.medals ?? []).map((m) => put.text(1, Buffer.concat([put.long(1, m.id), put.text(2, m.key), put.text(3, m.name), put.text(4, m.about), put.text(5, m.gray), put.text(6, m.icon), put.yes(7, m.visible), ...(m.at ? [put.word(8, Math.floor(m.at / 1000))] : []), put.real(9, m.rarity ?? 0), put.text(10, ''), put.text(11, '')]))), put.text(2, this.h.language()), put.text(3, d?.mode ?? 'all_visible')]) }
      case KIND.unlock: {
        const id = String(num(1) ?? 0n), m = d?.medals.find((x) => x.id === id), at = Number(num(2) ?? 0n) * 1000
        if (m && !m.at) { m.at = at > 946_684_800_000 && at < Date.now() + 86_400_000 ? at : Date.now(); this.h.unlocked(g.client, m) }
        return { type: 26 }
      }
      case KIND.clear: { const id = String(num(1) ?? 0n), m = d?.medals.find((x) => x.id === id); if (m?.at) { m.at = undefined; this.h.cleared(g.client, m) } return { type: 28 } }
      case KIND.dropMedals: { for (const m of d?.medals ?? []) if (m.at) { m.at = undefined; this.h.cleared(g.client, m) } return { type: 30 } }
      // Tables with the scores of all players are with GOG alone.
      case KIND.boards: case KIND.boardsByKey: return { type: 32 }
      case KIND.entries: case KIND.around: case KIND.ofUsers: return { type: 36, code: 404 }
      case KIND.score: return { type: 38, code: 404 }
      case KIND.makeBoard: return { type: 42, code: 404 }
      case KIND.time: return { type: 44, body: put.num(1, Math.max(0, Math.round(this.h.minutes()))) }
      case KIND.session: return { type: 50 }
      default: return null
    }
  }
}
