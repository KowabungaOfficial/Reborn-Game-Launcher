import fs from 'node:fs/promises'
import path from 'node:path'
import type { Env } from './env'
import { list, readText, writeAtomic } from './fsx'
import { splitArgs } from './play'
import { steamRoot } from './stores/steam'
import { dig, parseVdf, str } from './vdf'

/** What a mod needs on Linux: variables for Proton, another program to start, and prerequisites. */
export interface LinuxNeeds { env: Record<string, string>; /** Steam and the game's old launcher start the first one, the mod needs the second. */ start?: [string, string]; parts: string[] }

const NAME = /^(WINEDLLOVERRIDES|WINE_[A-Z0-9_]+|WINEESYNC|WINEFSYNC|PROTON_[A-Z0-9_]+|DXVK_[A-Z0-9_]+|VKD3D_[A-Z0-9_]+|RADV_[A-Z0-9_]+|AMD_[A-Z0-9_]+|MESA_[A-Z0-9_]+|mesa_glthread|__GL_[A-Z0-9_]+|SDL_[A-Z0-9_]+|STAGING_[A-Z0-9_]+)$/
const NEVER = /^(PROTON_REMOTE_DEBUG_CMD|PROTON_VERB|WINE_[A-Z]*LOADER)$/
const fine = (k: string, v: string) => NAME.test(k) && !NEVER.test(k) && /^[\w=;,.\-+:*/ ]{0,200}$/.test(v)
const EXE = /^[\w .\-]+\.exe$/i

/** Reads a mod's page on GitHub: the launch options and Protontricks lines that it tells people to use on Linux. */
export function readPage(md: string): LinuxNeeds {
  const out: LinuxNeeds = { env: {}, parts: [] }
  const code = [...md.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].flatMap((m) => m[1]!.split('\n')).concat([...md.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!)).map((l) => l.trim())
  for (const l of code) {
    if (l.includes('%command%')) {
      for (const part of splitArgs(l.slice(0, l.indexOf('%command%')))) {
        const m = /^([A-Za-z_]\w*)=(.*)$/.exec(part)
        if (!m) break
        if (fine(m[1]!, m[2]!)) out.env[m[1]!] = m[1] === 'WINEDLLOVERRIDES' ? overrides(out.env.WINEDLLOVERRIDES, m[2]!) : m[2]!
      }
      const swap = /\$\{@\/([^/}]+)\/([^/}]+)\}/.exec(l)
      if (swap && EXE.test(swap[1]!) && EXE.test(swap[2]!)) out.start = [swap[1]!, swap[2]!]
    }
    const tricks = /^protontricks\s+\d+\s+([a-z0-9_ ]+)$/.exec(l)
    if (tricks) out.parts.push(...tricks[1]!.split(' ').filter(Boolean))
  }
  out.parts = [...new Set(out.parts)]
  return out
}

/** Puts lists such as "d3d9=n,b;dinput8=n,b" together. The first one wins where both name the same library. */
export function overrides(...all: (string | undefined)[]): string {
  const by = new Map<string, string>()
  for (const l of all) for (const x of (l ?? '').split(';').map((t) => t.trim()).filter(Boolean)) { const [names, how = ''] = x.split('='); for (const n of names!.split(',').map((t) => t.trim()).filter(Boolean)) if (!by.has(n.toLowerCase())) by.set(n.toLowerCase(), `${n}=${how}`) }
  return [...by.values()].join(';')
}
export const combine = (a: LinuxNeeds, b: LinuxNeeds): LinuxNeeds => { const env = { ...a.env, ...b.env }; if (a.env.WINEDLLOVERRIDES || b.env.WINEDLLOVERRIDES) env.WINEDLLOVERRIDES = overrides(b.env.WINEDLLOVERRIDES, a.env.WINEDLLOVERRIDES); return { env, start: b.start ?? a.start, parts: [...new Set([...a.parts, ...b.parts])] } }

// ---------------------------------------------------------------- Steam's launch options

const swapLine = ([from, to]: [string, string]) => `bash -c 'exec "\${@/${from}/${to}}"' --`
const quoted = (v: string) => (/^[\w=,.\-+:*/]+$/.test(v) && !v.includes(';') && !v.includes('=') ? v : `"${v}"`)

/** Adds what a mod needs to the launch options that somebody has already. Everything of theirs stays. */
export function addOptions(now: string, n: LinuxNeeds): string {
  let rest = now.trim()
  if (rest && !rest.includes('%command%')) rest = `%command% ${rest}`
  if (!rest) rest = '%command%'
  const add: string[] = []
  for (const [k, v] of Object.entries(n.env)) {
    const have = new RegExp(`(^|\\s)${k}=("[^"]*"|'[^']*'|\\S*)`).exec(rest)
    if (!have) { add.push(`${k}=${quoted(v)}`); continue }
    const old = have[2]!.replace(/^["']|["']$/g, ''), next = k === 'WINEDLLOVERRIDES' ? overrides(v, old) : v
    if (next !== old) rest = rest.replace(have[0], `${have[1]}${k}=${quoted(next)}`)
  }
  if (n.start && !rest.includes(`/${n.start[0]}/${n.start[1]}}`)) rest = rest.replace('%command%', `${swapLine(n.start)} %command%`)
  return [...add, rest].join(' ')
}
/** Takes exactly that out again. */
export function dropOptions(now: string, n: LinuxNeeds): string {
  let rest = now
  for (const [k, v] of Object.entries(n.env)) {
    const have = new RegExp(`(^|\\s)${k}=("[^"]*"|'[^']*'|\\S*)\\s*`).exec(rest)
    if (!have) continue
    const old = have[2]!.replace(/^["']|["']$/g, ''), mine = new Set(v.split(';').map((x) => x.split('=')[0]!.toLowerCase()))
    const left = k === 'WINEDLLOVERRIDES' ? old.split(';').filter((x) => !mine.has(x.split('=')[0]!.trim().toLowerCase())).join(';') : old === v ? '' : old
    rest = rest.replace(have[0], left ? `${have[1]}${k}=${quoted(left)} ` : have[1]!)
  }
  if (n.start) rest = rest.replace(`${swapLine(n.start)} `, '')
  rest = rest.replace(/\s+/g, ' ').trim()
  return rest === '%command%' ? '' : rest
}
export const hasOptions = (now: string, n: LinuxNeeds) => addOptions(now, n) === (now.trim() || '%command%')

const escaped = (t: string) => t.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
/** Changes one game's launch options in Steam's localconfig.vdf, and leaves every other character as it is. */
export function writeOptions(text: string, app: string, line: string): string {
  const nl = text.includes('\r\n') ? '\r\n' : '\n', want = ['userlocalconfigstore', 'software', 'valve', 'steam', 'apps', app]
  const re = /"((?:[^"\\]|\\.)*)"|([{}])/g, at: string[] = [], here = (n: number) => at.length === n && at.every((k, i) => k === want[i])
  let key: { t: string; from: number } | undefined, close = -1, appClose = -1
  for (const m of text.matchAll(re)) {
    if (m[2] === '{') { at.push(key?.t.toLowerCase() ?? ''); key = undefined; continue }
    if (m[2] === '}') {
      if (here(5)) close = m.index
      if (here(6)) { appClose = m.index; break }
      at.pop()
      key = undefined
      continue
    }
    if (!key) { key = { t: m[1]!, from: m.index }; continue }
    if (here(6) && key.t.toLowerCase() === 'launchoptions') {
      // The whole line goes, or only its value changes.
      if (line) return `${text.slice(0, m.index)}"${escaped(line)}"${text.slice(m.index + m[0].length)}`
      const from = text.lastIndexOf('\n', key.from) + 1, end = text.indexOf('\n', m.index)
      return text.slice(0, from) + text.slice(end < 0 ? text.length : end + 1)
    }
    key = undefined
  }
  if (!line) return text
  const t = (n: number) => '\t'.repeat(n), put = (pos: number, what: string) => { const from = text.lastIndexOf('\n', pos) + 1; return text.slice(0, from) + what + text.slice(from) }
  if (appClose >= 0) return put(appClose, `${t(6)}"LaunchOptions"\t\t"${escaped(line)}"${nl}`)
  if (close >= 0) return put(close, `${t(5)}"${app}"${nl}${t(5)}{${nl}${t(6)}"LaunchOptions"\t\t"${escaped(line)}"${nl}${t(5)}}${nl}`)
  throw new Error('Steam’s settings file has a layout that the launcher doesn’t know, so nothing was changed.')
}
export const readOptions = (text: string, app: string) => str(dig(parseVdf(text), 'userlocalconfigstore', 'software', 'valve', 'steam', 'apps', app), 'launchoptions') ?? ''

/** The settings of the person who used Steam last on this PC. */
export async function localConfig(env: Env): Promise<string | undefined> {
  const root = await steamRoot(env)
  if (!root) return undefined
  const all: { file: string; at: number }[] = []
  for (const u of await list(path.join(root, 'userdata'))) { const file = path.join(root, 'userdata', u.name, 'config', 'localconfig.vdf'), s = /^[1-9]\d*$/.test(u.name) ? await fs.stat(file).catch(() => null) : null; if (s) all.push({ file, at: s.mtimeMs }) }
  return all.sort((a, b) => b.at - a.at)[0]?.file
}
/** Only while Steam is closed: it writes this file from its own memory. */
export async function changeOptions(file: string, app: string, how: (now: string) => string): Promise<boolean> {
  const text = await readText(file)
  if (text === null) throw new Error('Steam’s settings file was not found.')
  const now = readOptions(text, app), next = how(now)
  if (next === now) return false
  const out = writeOptions(text, app, next)
  if (readOptions(out, app) !== next) throw new Error('Steam’s settings file has a layout that the launcher doesn’t know, so nothing was changed.')
  await writeAtomic(`${file}.rgl-backup`, text)
  await writeAtomic(file, out)
  return true
}
