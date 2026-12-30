/** Things that players start their games with. `token` is what stands before %command% in the launch options. */
export interface LaunchTool { id: string; name: string; about: string; token: string }

/** A name or a path before the game: "gamemoderun mangohud %command%". Settings such as X=1 come first, as a shell wants it. */
export function withTool(options: string, token: string, on: boolean): string {
  const at = options.indexOf('%command%'), setting = /^\w+=/.test(token)
  const before = (at < 0 ? '' : options.slice(0, at)).split(/\s+/).filter(Boolean), after = (at < 0 ? options : options.slice(at + 9)).trim()
  const rest = before.filter((x) => !sameTool(x, token))
  if (on) { if (setting) rest.unshift(token); else { let i = 0; while (i < rest.length && /^\w+=/.test(rest[i]!)) i++; rest.splice(i, 0, token) } }
  // Nothing before the game is left: then it needs no %command% either.
  return [...rest, ...(rest.length ? ['%command%'] : []), after].filter(Boolean).join(' ')
}
export const hasTool = (options: string, token: string) => { const at = options.indexOf('%command%'); return at >= 0 && options.slice(0, at).split(/\s+/).some((x) => sameTool(x, token)) }
/** Someone may have written the full path: /home/deck/.local/bin/vkpost is vkpost. */
const sameTool = (a: string, b: string) => { const n = (x: string) => (/^\w+=/.test(x) ? x : x.replace(/^["']|["']$/g, '').split('/').pop()!); return n(a) === n(b) }
