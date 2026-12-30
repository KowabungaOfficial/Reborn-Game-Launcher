export type Vdf = { [k: string]: string | Vdf }

/** Valve's text key/value format. Keys are lower-cased because Steam's casing varies. */
export function parseVdf(text: string): Vdf {
  const root: Vdf = {}
  const stack: Vdf[] = [root]
  let key: string | null = null
  const re = /"((?:[^"\\]|\\.)*)"|([{}])|\/\/[^\n]*|([^\s{}"]+)/g
  for (let m; (m = re.exec(text)); ) {
    const top = stack[stack.length - 1]!
    if (m[2] === '{') {
      const o: Vdf = {}
      if (key !== null) top[key.toLowerCase()] = o
      stack.push(o)
      key = null
    } else if (m[2] === '}') {
      if (stack.length > 1) stack.pop()
      key = null
    } else {
      const tok = m[1] !== undefined ? m[1].replace(/\\(["\\nt])/g, (_, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : c)) : m[3]
      if (tok === undefined) continue
      if (key === null) key = tok
      else { top[key.toLowerCase()] = tok; key = null }
    }
  }
  return root
}

export function dig(v: Vdf | undefined, ...keys: string[]): Vdf | undefined {
  let cur: string | Vdf | undefined = v
  for (const k of keys) {
    if (!cur || typeof cur === 'string') return undefined
    cur = cur[k.toLowerCase()]
  }
  return typeof cur === 'string' ? undefined : cur
}

export const str = (v: Vdf | undefined, k: string): string | undefined => {
  const x = v?.[k.toLowerCase()]
  return typeof x === 'string' ? x : undefined
}
