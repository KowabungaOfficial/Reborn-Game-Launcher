/** Just enough of Google's Protocol Buffers for the few messages that Ubisoft's servers speak. */
export type Kind = 'int' | 'bool' | 'text' | 'bytes' | Shape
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
  const broken = () => new Error('Ubisoft sent something that the launcher doesn’t understand.')
  const num = (end: number) => { let n = 0, m = 1; for (;;) { if (at >= end) throw broken(); const c = b[at++]!; n += (c & 127) * m; if (c < 128) return n; m *= 128 } }
  while (at < b.length) {
    const tag = num(b.length), f = by.get(Math.floor(tag / 8)), wire = tag % 8
    let v: any
    if (wire === 0) { v = num(b.length); if (f?.kind === 'bool') v = v !== 0 } else if (wire === 2) {
      const end = num(b.length) + at
      if (end > b.length) throw broken()
      if (f && (f.kind === 'int' || f.kind === 'bool')) { while (at < end) { const n = num(end), x = f.kind === 'bool' ? n !== 0 : n; if (f.many) out[f.name].push(x); else out[f.name] = x } continue } // several numbers in one
      const part = b.subarray(at, end)
      at = end
      if (f) v = f.kind === 'text' ? part.toString('utf8') : f.kind === 'bytes' ? part : decode(f.kind as Shape, part)
    } else if (wire === 1 || wire === 5) { at += wire === 1 ? 8 : 4; if (at > b.length) throw broken(); continue } else throw broken()
    if (!f) continue
    if (f.many) out[f.name].push(v); else out[f.name] = v
  }
  return out as T
}
