/** What the launcher tells its Decky plugin, one JSON object per line. */
export interface LinkState {
  v: 1
  version: string
  /** The launcher is open. When it isn't, this is what it said last. */
  running: boolean
  /** What Steam starts, and its number in Steam's library when it is there. */
  exe: string
  steam?: number
  me: string
  /** The person's own color, and what can be read on it. */
  color?: [string, string]
  now?: { id: string; title: string; phase: 'checking' | 'starting' | 'running' | 'saving'; since: number; note?: string }
  /** Played last, installed. `art`: a small cover in the folder of the link. */
  games: { id: string; title: string; minutes: number; last?: number; steam?: number; art?: string }[]
  downloads: { id: string; title: string; status: 'waiting' | 'running' | 'paused' | 'failed' | 'done'; share?: number; speed?: number; left?: number; note?: string }[]
  cloud: { status: 'off' | 'connecting' | 'ready' | 'error'; name?: string; last?: number; note?: string }
  /** Games with two different saves. */
  asks: { id: string; title: string }[]
  friends: { id: string; name: string; from: string; line: string; playing: boolean; unread: number; at: number; last?: string; chat: boolean }[]
  invites: { id: string; friend: string; name: string; title: string }[]
  /** Steam's numbers of games whose launch options have to change for a mod. */
  options?: number[]
  /** The plugin that belongs to this version of the launcher. */
  plugin: { version: string; file: string; sha256: string }
}
export interface LinkChat { id: string; name: string; messages: { id: string; mine: boolean; text: string; at: number; state?: 'sending' | 'failed'; invite?: string }[]; loading: boolean; error?: string; limit: number }
/** Something to show over a game. */
export interface LinkNote { title: string; text: string; kind: 'chat' | 'invite' | 'info' | 'good' | 'bad' | 'medal'; friend?: string }
export type LinkDo = 'play' | 'download' | 'backup' | 'chat' | 'say' | 'invite' | 'open' | 'options'
/** From the plugin. */
export interface LinkAsk { id: number; do: LinkDo; args: unknown[] }
/** To the plugin: an answer, or something new. */
export type LinkLine = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string } | { state: LinkState } | { chat: LinkChat } | { note: LinkNote }
