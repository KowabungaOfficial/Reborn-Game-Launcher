/** Registry keys (upper-cased paths) to their values. */
export type RegTree = Record<string, { path: string; values: Record<string, string> }>

/** Parses the text that `reg export` writes. */
export function parseReg(text: string): RegTree {
  const out: RegTree = {}
  let cur: { path: string; values: Record<string, string> } | null = null
  const lines = text.replace(/^\uFEFF/, '').replace(/\\\r?\n\s*/g, '').split(/\r?\n/)
  for (const line of lines) {
    if (line.startsWith('[') && line.endsWith(']')) {
      const path = line.slice(1, -1)
      cur = out[path.toUpperCase()] = { path, values: {} }
      continue
    }
    if (!cur) continue
    const m = /^(?:@|"((?:[^"\\]|\\.)*)")=(.*)$/.exec(line)
    if (!m) continue
    const name = (m[1] ?? '').replace(/\\(.)/g, '$1')
    const raw = m[2]!
    let value = ''
    if (raw.startsWith('"')) value = raw.slice(1, raw.lastIndexOf('"')).replace(/\\(.)/g, '$1')
    else if (raw.startsWith('dword:')) value = String(parseInt(raw.slice(6), 16))
    else if (/^hex\((2|7)\):/.test(raw)) {
      value = Buffer.from(raw.slice(7).split(',').map((h) => parseInt(h, 16))).toString('utf16le').replace(/\0+$/, '')
    } else continue
    cur.values[name.toLowerCase()] = value
  }
  return out
}

/** The keys directly below `parent`, with their last path part. */
export function children(tree: RegTree, parent: string) {
  const p = parent.toUpperCase() + '\\'
  return Object.entries(tree)
    .filter(([k]) => k.startsWith(p) && !k.slice(p.length).includes('\\'))
    .map(([, v]) => ({ name: v.path.slice(p.length), values: v.values }))
}
