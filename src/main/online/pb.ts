/** Just enough of Google's Protocol Buffers for the few messages that Ubisoft's and Steam's servers speak. `long`: 64 bits, as text. `signed`: may be below zero. */
export type Kind = 'int' | 'bool' | 'text' | 'bytes' | 'long' | 'short' | 'signed' | Shape
export interface Shape { [name: string]: readonly [number, Kind] | readonly [number, Kind, 'many'] }

function varint(out: number[], n: number) {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('Not a number that fits.')
  while (n > 127) { out.push((n % 128) | 128); n = Math.floor(n / 128) }
  out.push(n)
}
const head = (field: number, wire: number) => { const o: number[] = []; varint(o, field * 8 + wire); return Buffer.from(o) }

export function encode(shape: Shape, value: Record<string, any>): Buffer {
  const out: Buffer[] = []
  for (const [name, [field, kind, many]] of Object.entries(shape)) {
    const v = value[name]
    if (v === undefined || v === null) continue
    for (const x of many ? (v as any[]) : [v]) {
      if (kind === 'int' || kind === 'bool') { const n: number[] = []; varint(n, Number(x)); out.push(head(field, 0), Buffer.from(n)); continue }
      if (kind === 'long') { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(x)); out.push(head(field, 1), b); continue }
      if (kind === 'short') { const b = Buffer.alloc(4); b.writeUInt32LE(Number(x) >>> 0); out.push(head(field, 5), b); continue }
      if (kind === 'signed') { const n: number[] = []; let v = BigInt.asUintN(64, BigInt(x)); while (v > 127n) { n.push(Number(v & 127n) | 128); v >>= 7n } n.push(Number(v)); out.push(head(field, 0), Buffer.from(n)); continue }
      const b = kind === 'text' ? Buffer.from(String(x), 'utf8') : kind === 'bytes' ? Buffer.from(x) : encode(kind, x), n: number[] = []
      varint(n, b.length)
      out.push(head(field, 2), Buffer.from(n), b)
    }
  }
  return Buffer.concat(out)
}

export function decode<T = any>(shape: Shape, data: Uint8Array): T {
  const b = Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength), by = new Map(Object.entries(shape).map(([name, [field, kind, many]]) => [field, { name, kind, many: !!many }]))
  const out: Record<string, any> = {}
  for (const f of by.values()) if (f.many) out[f.name] = []
  let at = 0
  const broken = () => new Error('The server sent something that the launcher doesn’t understand.')
  const num = (end: number) => { let n = 0, m = 1; for (;;) { if (at >= end) throw broken(); const c = b[at++]!; n += (c & 127) * m; if (c < 128) return n; m *= 128 } }
  while (at < b.length) {
    const tag = num(b.length), f = by.get(Math.floor(tag / 8)), wire = tag % 8
    let v: any
    if (wire === 0 && f?.kind === 'signed') { let n = 0n, by = 0n; for (;;) { if (at >= b.length || by > 63n) throw broken(); const c = b[at++]!; n |= BigInt(c & 127) << by; if (c < 128) break; by += 7n } v = Number(BigInt.asIntN(64, n)) } else if (wire === 0) { v = num(b.length); if (f?.kind === 'bool') v = v !== 0 } else if (wire === 2) {
      const end = num(b.length) + at
      if (end > b.length) throw broken()
      if (f && (f.kind === 'int' || f.kind === 'bool')) { while (at < end) { const n = num(end), x = f.kind === 'bool' ? n !== 0 : n; if (f.many) out[f.name].push(x); else out[f.name] = x } continue } // several numbers in one
      const part = b.subarray(at, end)
      at = end
      if (f) v = f.kind === 'text' ? part.toString('utf8') : f.kind === 'bytes' ? part : decode(f.kind as Shape, part)
    } else if (wire === 1 || wire === 5) { const from = at; at += wire === 1 ? 8 : 4; if (at > b.length) throw broken(); if (f?.kind === 'long' && wire === 1) v = b.readBigUInt64LE(from).toString(); else if (f?.kind === 'short' && wire === 5) v = b.readUInt32LE(from); else continue } else throw broken()
    if (!f) continue
    if (f.many) out[f.name].push(v); else out[f.name] = v
  }
  return out as T
}
