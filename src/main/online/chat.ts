import type { AccountId, ChatHead, ChatMessage, ChatView, FriendView, InviteNotice } from '../../shared/types'
import { readInvite } from '../../shared/invite'
import { errorText } from '../../shared/util'

/** An invite that a store itself sent: it leads right to where the friend plays. */
export interface StoreInvite { title?: string; /** The game's number in that store. */ ref?: string; /** What opens it. */ link?: string; /** League of Legends asks for an answer by this number. */ key?: string }
export interface Line { id: string; mine: boolean; text: string; at: number; invite?: StoreInvite }

/** One store's chat, as far as it lets other programs in. */
export interface Talk {
  /** Longest message that the store takes. */
  limit: number
  /** The latest messages, in any order. */
  history(friend: string): Promise<Line[]>
  older?(friend: string, before: Line): Promise<Line[]>
  send(friend: string, text: string): Promise<Line>
  /** The person has seen everything up to this one. */
  seen?(friend: string, last: Line): Promise<void>
  /** Sends the store's own invite into the game that is being played. False when there is nothing to join right now. */
  invite?(friend: string): Promise<boolean>
}

interface Thread { lines: Line[]; unread: number; at: number; hint?: string; loaded?: number; loading?: Promise<void>; error?: string; more?: boolean; typing?: number; waiting: Map<string, ChatMessage> }

/** Where a store's messages are when they can't be here: on its own page, which the launcher shows, or only in its own app. */
export const PAGES: Partial<Record<AccountId, { url(friend?: string): string; partition: string; note: string }>> = {
  steam: { url: (f) => `https://steamcommunity.com/chat/${f ? `friend/${BigInt(f) - 76561197960265728n}` : ''}`, partition: 'persist:signin-steam', note: 'This is Steam’s own chat page.' },
  gog: { url: () => 'https://www.gog.com/account/chat', partition: 'persist:signin-gog', note: 'This is GOG’s own chat page. If it asks, sign in there once.' },
  retro: { url: (f) => (f ? `https://retroachievements.org/messages/create?to=${encodeURIComponent(f)}` : 'https://retroachievements.org/messages'), partition: 'persist:chat-retro', note: 'This is RetroAchievements’ own page for messages. Sign in there once.' },
}
/** Their makers keep the chat to their own app. */
export const APPS: Partial<Record<AccountId, { name: string; why: string }>> = {
  ea: { name: 'the EA app', why: 'EA only has ready-made quick messages, and only in its own apps.' },
  ubisoft: { name: 'Ubisoft Connect', why: 'Ubisoft only lets its own app into its chat.' },
  rockstar: { name: 'the Rockstar Games Launcher', why: 'Rockstar has no chat for other apps.' },
}

export interface ChatHost {
  talk(from: AccountId): Talk | undefined
  /** Something is wrong with this store's line, in plain words. */
  trouble(from: AccountId): string | undefined
  friend(id: string): FriendView | undefined
  changed(): void
  /** This conversation has something new. */
  tell(friend: string): void
  /** Somebody wrote, and the conversation isn't on the screen. */
  notify(f: FriendView, text: string): void
  /** The launcher is in front of the person right now. */
  inFront(): boolean
  /** The game in this library that an invite is about. */
  gameOf(from: AccountId, ref: string | undefined, title: string | undefined): { id: string; title: string } | undefined
}

const KEEP = 400
const split = (id: string): [AccountId, string] => { const n = id.indexOf(':'); return [id.slice(0, n) as AccountId, id.slice(n + 1)] }

/** All conversations of all stores. Nothing of them is written to the drive: the stores keep them. */
export class Chats {
  private threads = new Map<string, Thread>()
  private open: string | undefined
  private n = 0
  notices: InviteNotice[] = []
  constructor(private h: ChatHost) {}

  private of(id: string) { let t = this.threads.get(id); if (!t) this.threads.set(id, (t = { lines: [], unread: 0, at: 0, waiting: new Map() })); return t }

  static how(from: AccountId): 'here' | 'page' | 'app' | undefined { return ['steam', 'epic', 'xbox', 'gamejolt', 'riot'].includes(from) ? 'here' : PAGES[from] ? 'page' : APPS[from] ? 'app' : undefined }

  heads(): ChatHead[] {
    const out: ChatHead[] = []
    for (const [id, t] of this.threads) if (t.unread || t.at) { const l = t.lines.at(-1); out.push({ id, unread: t.unread, at: t.at, last: l ? this.short(l, split(id)[0]) : t.hint, mine: l?.mine, typing: !!t.typing && t.typing > Date.now() }) }
    return out.sort((a, b) => b.at - a.at).slice(0, 200)
  }
  private short(l: Line, from: AccountId) { const i = this.inviteOf(from, l); return i ? (l.mine ? `You invited them to ${i.title}` : `Invites you to ${i.title}`) : l.text.replace(/\s+/g, ' ').slice(0, 120) }

  private inviteOf(from: AccountId, l: Line): ChatMessage['invite'] {
    const said = l.invite ? undefined : readInvite(l.text), ref = l.invite?.ref ?? said?.ref, g = l.invite || said ? this.h.gameOf(said?.from ?? from, ref, l.invite?.title ?? said?.title) : undefined
    if (!l.invite && !said) return undefined
    return { title: g?.title ?? l.invite?.title ?? said?.title ?? 'a game', gameId: g?.id, joins: !!(l.invite?.link || l.invite?.key || said?.link) }
  }
  private show(from: AccountId, l: Line): ChatMessage { return { id: l.id, mine: l.mine, text: l.text, at: l.at, invite: this.inviteOf(from, l) } }

  view(id: string): ChatView {
    const [from, ref] = split(id), t = this.of(id), how = Chats.how(from) ?? 'app', page = PAGES[from], talk = this.h.talk(from)
    return {
      id, how, messages: [...t.lines.map((l) => this.show(from, l)), ...t.waiting.values()].sort((a, b) => a.at - b.at), more: !!t.more, loading: !!t.loading, error: how === 'here' ? t.error ?? this.h.trouble(from) : undefined, limit: talk?.limit ?? 500,
      page: page && { url: page.url(from === 'steam' || from === 'retro' ? ref : undefined), partition: page.partition, note: page.note }, app: how === 'app' ? APPS[from] : undefined, typing: !!t.typing && t.typing > Date.now(),
    }
  }

  /** The conversation comes on the screen. */
  enter(id: string): ChatView { this.open = id; return this.load(id, false) }
  /** It comes on the screen somewhere else, in the Steam Deck's side menu: that counts as read too. */
  glance(id: string): ChatView { return this.load(id, true) }
  private load(id: string, sure: boolean): ChatView {
    const [from, ref] = split(id), t = this.of(id), talk = this.h.talk(from)
    if (talk && !t.loading && Date.now() - (t.loaded ?? 0) > 45_000) {
      t.loading = (async () => {
        try { const lines = await talk.history(ref); t.error = undefined; t.loaded = Date.now(); t.more = !!talk.older && lines.length >= 30; this.put(id, lines) } catch (e) { t.error = errorText(e) }
      })().finally(() => { t.loading = undefined; this.h.tell(id); this.seen(id, sure) })
    }
    this.seen(id, sure)
    return this.view(id)
  }
  hide(id?: string) { if (!id || this.open === id) this.open = undefined }
  /** Everything in the open conversation counts as read while the launcher is in front. */
  seen(id = this.open, sure = false) {
    if (!id || (!sure && (id !== this.open || !this.h.inFront()))) return
    const t = this.of(id), [from, ref] = split(id), last = t.lines.at(-1)
    // What isn't on the screen yet wasn't read.
    if (!t.unread || t.loading) return
    t.unread = 0
    this.h.changed()
    if (last) void this.h.talk(from)?.seen?.(ref, last).catch(() => {})
  }

  async older(id: string) {
    const [from, ref] = split(id), t = this.of(id), first = t.lines[0], talk = this.h.talk(from)
    if (!talk?.older || !first || t.loading) return
    const lines = await talk.older(ref, first), before = t.lines.length
    this.put(id, lines, true)
    t.more = lines.length >= 20 && t.lines.length > before
    this.h.tell(id)
  }

  private put(id: string, lines: Line[], front = false) {
    const t = this.of(id), by = new Map(t.lines.map((l) => [l.id, l]))
    for (const l of lines) by.set(l.id, { ...by.get(l.id), ...l })
    const all = [...by.values()].sort((a, b) => a.at - b.at)
    t.lines = front ? all.slice(0, 2000) : all.slice(-Math.max(KEEP, t.lines.length))
    t.at = Math.max(t.at, t.lines.at(-1)?.at ?? 0)
  }

  /** A message arrived, or one that the person wrote somewhere else. */
  heard(from: AccountId, friend: string, l: Line) {
    const id = `${from}:${friend}`, t = this.of(id)
    if (t.lines.some((x) => x.id === l.id || (x.mine && l.mine && x.text === l.text && Math.abs(x.at - l.at) < 20_000))) return
    this.put(id, [l])
    t.typing = undefined
    if (!l.mine) {
      t.unread++
      const f = this.h.friend(id), i = this.inviteOf(from, l), watching = this.open === id && this.h.inFront()
      if (i && f && !watching && Date.now() - l.at < 10 * 60_000) this.invited({ friend: id, name: f.name, avatar: f.avatar, title: i.title, gameId: i.gameId, joins: i.joins, line: l.id })
      // An invite gets a card of its own while the launcher is in front.
      if (!watching && f && !(i && this.h.inFront())) this.h.notify(f, this.short(l, from))
    } else t.unread = 0
    this.h.tell(id)
    this.h.changed()
    this.seen(id)
  }
  typing(from: AccountId, friend: string) { const id = `${from}:${friend}`, t = this.of(id); t.typing = Date.now() + 8000; this.h.tell(id); setTimeout(() => this.h.tell(id), 8200).unref?.() }
  /** What a store says about messages that came while the launcher was closed. */
  waiting(from: AccountId, friend: string, unread: number, at: number, hint?: string) {
    const id = `${from}:${friend}`, t = this.of(id)
    if (this.open === id && this.h.inFront()) unread = 0
    if (t.unread === unread && t.at >= at) return
    if (at > (t.lines.at(-1)?.at ?? 0) + 1000) t.loaded = undefined
    Object.assign(t, { unread, at: Math.max(t.at, at), hint: hint ?? t.hint })
    this.h.changed()
  }

  async say(id: string, text: string): Promise<void> {
    const [from, ref] = split(id), t = this.of(id), talk = this.h.talk(from), words = text.trim()
    if (!words) return
    if (!talk) throw new Error('This store’s chat isn’t connected right now.')
    if (words.length > talk.limit) throw new Error(`This is too long: ${words.length} of ${talk.limit} characters.`)
    const key = `out${++this.n}`
    t.waiting.set(key, { id: key, mine: true, text: words, at: Date.now(), state: 'sending', invite: this.inviteOf(from, { id: key, mine: true, text: words, at: 0 }) })
    t.at = Date.now()
    this.h.tell(id)
    try {
      const l = await talk.send(ref, words)
      t.waiting.delete(key)
      if (!t.lines.some((x) => x.mine && x.text === l.text && Math.abs(x.at - l.at) < 20_000 && x.id !== l.id)) this.put(id, [l])
      t.error = undefined
    } catch (e) { t.waiting.set(key, { ...t.waiting.get(key)!, state: 'failed', why: errorText(e) }) }
    this.h.tell(id)
    this.h.changed()
  }
  /** Tries a message that didn't get through once more, or takes it away. */
  async again(id: string, key: string, retry: boolean) { const t = this.of(id), m = t.waiting.get(key); t.waiting.delete(key); this.h.tell(id); if (m && retry) await this.say(id, m.text) }

  /** The store's own invite, where one can be sent. */
  async invite(id: string, title: string): Promise<boolean> {
    const [from, ref] = split(id), talk = this.h.talk(from)
    if (!talk?.invite || !(await talk.invite(ref))) return false
    this.put(id, [{ id: `inv${++this.n}`, mine: true, text: '', at: Date.now(), invite: { title } }])
    this.h.tell(id)
    this.h.changed()
    return true
  }
  invited(n: Omit<InviteNotice, 'id' | 'at'>) {
    this.notices = [...this.notices.filter((x) => x.friend !== n.friend || x.title !== n.title), { ...n, id: `n${++this.n}`, at: Date.now() }].slice(-5)
    this.h.changed()
  }
  dismiss(id: string) { this.notices = this.notices.filter((x) => x.id !== id); this.h.changed() }
  /** What an invite in a conversation leads to. */
  find(id: string, line?: string): StoreInvite | undefined {
    const l = this.of(id).lines.findLast((x) => (line ? x.id === line : !x.mine && (!!x.invite || !!readInvite(x.text))))
    if (!l) return undefined
    const s = l.invite ? undefined : readInvite(l.text)
    return l.invite ?? (s && { title: s.title, ref: s.ref, link: s.link })
  }

  /** Signed out, or switched off. */
  drop(from: AccountId) { for (const id of [...this.threads.keys()]) if (id.startsWith(`${from}:`)) this.threads.delete(id); this.notices = this.notices.filter((n) => !n.friend.startsWith(`${from}:`)); this.h.changed() }
}
