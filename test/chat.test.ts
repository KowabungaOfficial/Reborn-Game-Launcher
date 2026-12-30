import { createPublicKey, verify } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Chats, type Line, type Talk } from '../src/main/online/chat'
import { EpicChat, unwrap } from '../src/main/online/epicchat'
import { docOf, docText, JoltGrid } from '../src/main/online/joltgrid'
import { decode, encode, type Shape } from '../src/main/online/pb'
import { RiotChat } from '../src/main/online/riotchat'
import { Steam } from '../src/main/online/steam'
import { joinLink, plainText, SteamChat } from '../src/main/online/steamchat'
import { XboxChat } from '../src/main/online/xboxchat'
import { inviteText, readInvite } from '../src/shared/invite'
import type { FriendView } from '../src/shared/types'
import { fakeWindows } from './helpers'
import { soon, wire, type Peer } from './wire'

let ends: (() => unknown)[] = []
afterEach(async () => { for (const e of ends.splice(0).reverse()) await e(); vi.useRealTimers() })
const line = async (opened: (p: Peer) => void) => { const w = await wire(opened); w.catch(); ends.push(() => w.end()); return w }

describe('64-bit numbers on the wire', () => {
  const S: Shape = { id: [1, 'long'], n: [2, 'signed'], t: [3, 'short'], x: [4, 'int'] }
  it('come back as they were', () => {
    expect(decode(S, encode(S, { id: '76561198000000002', n: -1, t: 4294967295, x: 7 }))).toEqual({ id: '76561198000000002', n: -1, t: 4294967295, x: 7 })
    expect(encode(S, { n: -1 }).toString('hex')).toBe('10ffffffffffffffffff01')
  })
})

describe('invites in plain words', () => {
  it('are understood by the launcher on the other side', () => {
    expect(readInvite(inviteText('Lantern Keep', 'https://store.steampowered.com/app/1000/'))).toEqual({ title: 'Lantern Keep', from: 'steam', ref: '1000', link: undefined })
    expect(readInvite(inviteText('Lantern Keep', undefined, 'steam://joinlobby/1000/109775240000000000/76561198000000002'))).toEqual({ title: 'Lantern Keep', from: 'steam', ref: '1000', link: 'steam://joinlobby/1000/109775240000000000/76561198000000002' })
    expect(readInvite('come: steam://connect/10.0.0.5:27015')).toMatchObject({ link: 'steam://connect/10.0.0.5:27015' })
    expect(readInvite('steam://run/440//-exec bad')).toBeUndefined()
    expect(readInvite('Do you want to play tomorrow?')).toBeUndefined()
  })
})

describe('Steam’s chat', () => {
  const ME = '76561198000000001', ADA = '76561198000000002', BASE = 76561197960265728n
  const HEAD: Shape = { steamid: [1, 'long'], session: [2, 'signed'], app: [3, 'int'], from: [10, 'long'], to: [11, 'long'], name: [12, 'text'], result: [13, 'signed'] }
  const pack = (kind: number, body: Buffer, head = {}) => { const h = encode(HEAD, { steamid: ME, session: 5, ...head }), s = Buffer.alloc(8); s.writeUInt32LE((kind | 0x80000000) >>> 0, 0); s.writeUInt32LE(h.length, 4); return Buffer.concat([s, h, body]) }
  const open = (b: Buffer) => { const n = b.readUInt32LE(4); return { kind: b.readUInt32LE(0) & 0x7fffffff, head: decode(HEAD, b.subarray(8, 8 + n)), body: b.subarray(8 + n) } }
  const PERSON: Shape = { id: [1, 'long'], state: [2, 'int'], app: [3, 'int'], ip: [4, 'int'], port: [5, 'int'], gameid: [56, 'long'], rich: [71, { key: [1, 'text'], value: [2, 'text'] }, 'many'], lobby: [73, 'long'] }
  async function start(more: (m: ReturnType<typeof open>, p: Peer) => void = () => {}, result = 1) {
    const got = { heard: [] as [string, Line][], waiting: [] as [string, number][], typing: [] as string[], moved: 0 }, seen: ReturnType<typeof open>[] = []
    let peer: Peer | undefined
    await line((p) => { peer = p; p.on = (x) => { const m = open(x as Buffer); seen.push(m); if (m.kind === 5514) p.send(pack(751, encode({ result: [1, 'signed'], beat: [3, 'signed'] }, { result, beat: 9 }), { session: 77 })); else more(m, p) } })
    const c = new SteamChat({ key: async () => ({ id: ME, account: 'joe', token: 'web-key' }), servers: async () => ['ext1-fra1.steamserver.net'], presence: async () => 7, heard: (f, l) => got.heard.push([f, l]), waiting: (f, n) => got.waiting.push([f, n]), typing: (f) => got.typing.push(f), moved: () => { got.moved++ }, title: (a) => (a === '1000' ? 'Lantern Keep' : undefined), changed: () => {} })
    ends.push(() => c.stop())
    c.start()
    await soon(() => (result === 1 ? c.on : c.trouble))
    return { c, got, seen, peer: () => peer! }
  }
  it('signs in with the key of the chat page, and stays invisible for people who are offline', async () => {
    const { seen, peer } = await start()
    expect(peer().path).toBe('/ext1-fra1.steamserver.net/cmsocket/')
    expect(decode({ protocol: [1, 'int'], os: [7, 'int'], account: [50, 'text'], nonce: [103, 'text'] }, seen[0]!.body)).toEqual({ protocol: 65580, os: 4294966596, account: 'joe', nonce: 'web-key' })
    const status = await soon(() => seen.find((m) => m.kind === 716))
    expect(decode({ state: [1, 'int'], answer: [7, 'bool'] }, status.body)).toEqual({ state: 7, answer: true })
    expect(status.head.session).toBe(77)
  })
  it('sends, reads what was written, and marks it as seen', async () => {
    const SENT: Shape = { friend: [1, 'long'], kind: [2, 'int'], text: [3, 'text'], bbcode: [4, 'bool'] }
    const { c, seen, got } = await start((m, p) => {
      if (m.kind !== 151) return
      const answer = (shape: Shape, v: object, result = 1) => p.send(pack(147, encode(shape, v), { to: m.head.from, result }))
      if (m.head.name === 'FriendMessages.SendMessage#1') answer({ text: [1, 'text'], at: [2, 'int'], n: [3, 'int'] }, { at: 1_790_000_100, n: 2 }, decode(SENT, m.body).text === 'spam' ? 84 : 1)
      if (m.head.name === 'FriendMessages.GetRecentMessages#1') answer({ messages: [1, { who: [1, 'int'], at: [2, 'int'], text: [3, 'text'], n: [4, 'int'] }, 'many'] }, { messages: [{ who: Number(BigInt(ADA) - BASE), at: 1_790_000_000, text: 'hi [emoticon]steamhappy[/emoticon]' }, { who: Number(BigInt(ME) - BASE), at: 1_790_000_050, text: 'hey', n: 1 }] })
      if (m.head.name === 'FriendMessages.GetActiveMessageSessions#1') answer({ sessions: [1, { who: [1, 'int'], last: [2, 'int'], unread: [4, 'int'] }, 'many'] }, { sessions: [{ who: Number(BigInt(ADA) - BASE), last: 1_790_000_050, unread: 3 }] })
    })
    expect(await c.send(ADA, 'look [here]')).toMatchObject({ id: '1790000100.2', mine: true, text: 'look [here]', at: 1_790_000_100_002 })
    expect(decode(SENT, seen.find((m) => m.head.name === 'FriendMessages.SendMessage#1')!.body)).toEqual({ friend: ADA, kind: 1, text: 'look \\[here]', bbcode: true })
    await expect(c.send(ADA, 'spam')).rejects.toThrow('too many')
    const h = await c.history(ADA)
    expect(h.map((l) => [l.mine, l.text])).toEqual([[false, 'hi :steamhappy:'], [true, 'hey']])
    await soon(() => got.waiting.length)
    expect(got.waiting).toEqual([[ADA, 3]])
    await c.seen(ADA, h[1]!)
    expect(decode({ friend: [1, 'long'], at: [2, 'int'] }, (await soon(() => seen.find((m) => m.head.name === 'FriendMessages.AckMessage#1'))).body)).toEqual({ friend: ADA, at: 1_790_000_050 })
  })
  it('hears messages, also packed ones, and invites with a link into the game', async () => {
    const { got, peer, c, seen } = await start(), IN: Shape = { friend: [1, 'long'], kind: [2, 'int'], text: [4, 'text'], at: [5, 'short'], n: [6, 'int'], echo: [7, 'bool'] }
    const said = (v: object) => pack(146, encode(IN, v), { name: 'FriendMessagesClient.IncomingMessage#1' })
    const inner = said({ friend: ADA, kind: 1, text: 'packed', at: 1_790_000_000 }), size = Buffer.alloc(4); size.writeUInt32LE(inner.length)
    peer().send(pack(1, encode({ size: [1, 'int'], body: [2, 'bytes'] }, { size: inner.length + 4, body: gzipSync(Buffer.concat([size, inner])) })))
    peer().send(said({ friend: ADA, kind: 2, at: 1_790_000_001 }))
    peer().send(said({ friend: ADA, kind: 1, text: 'from my phone', at: 1_790_000_002, echo: true }))
    peer().send(pack(766, encode({ friends: [2, PERSON, 'many'] }, { friends: [{ id: ADA, state: 1, app: 1000, gameid: '1000', lobby: '109775240000000000' }] })))
    await soon(() => got.moved)
    expect(c.joins.get(ADA)).toMatchObject({ app: '1000', lobby: '109775240000000000' })
    peer().send(pack(7005, encode({ to: [1, 'long'], from: [2, 'long'], words: [3, 'text'] }, { to: ME, from: ADA, words: '+connect_lobby 109775240000000000' }), { app: 1000 }))
    await soon(() => got.heard.length === 3)
    expect(got.heard.map(([f, l]) => [f === ADA, l.mine, l.text])).toEqual([[true, false, 'packed'], [true, true, 'from my phone'], [true, false, '']])
    expect(got.heard[2]![1].invite).toEqual({ ref: '1000', title: 'Lantern Keep', link: `steam://joinlobby/1000/109775240000000000/${ADA}` })
    expect(got.typing).toEqual([ADA])
    // Inviting only works from inside a game that can be joined.
    expect(await c.invite(ADA)).toBe(false)
    peer().send(pack(766, encode({ friends: [2, PERSON, 'many'] }, { friends: [{ id: ME, state: 1, app: 1000, gameid: '1000', rich: [{ key: 'connect', value: '+connect 10.0.0.5:27015' }] }] })))
    await soon(() => c.joins.get(ME))
    expect(await c.invite(ADA)).toBe(true)
    const inv = await soon(() => seen.find((m) => m.kind === 7005))
    expect(decode({ to: [1, 'long'], words: [3, 'text'] }, inv.body)).toEqual({ to: ADA, words: '+connect 10.0.0.5:27015' })
    expect(inv.head.app).toBe(1000)
  })
  it('renews the community’s sign-in when it is a day old', async () => {
    const asked: string[] = [], key = { logged_in: true, steamid: ME, account_name: 'joe', token: 'k' }
    let fresh = false
    const s = new Steam({ get: () => ({ who: { id: ME, name: 'Joe' }, token: 't', at: Date.now() }) } as any, (async () => new Response('{}')) as any, (async (u: string) => { asked.push(u); if (u.startsWith('https://login.steampowered.com/jwt/refresh?redir=')) { fresh = true; return new Response('<html>') } return new Response(JSON.stringify(fresh ? key : { logged_in: false })) }) as any)
    expect(await s.chatKey()).toEqual({ id: ME, account: 'joe', token: 'k' })
    expect(asked).toEqual(['https://steamcommunity.com/chat/clientjstoken', 'https://login.steampowered.com/jwt/refresh?redir=https%3A%2F%2Fsteamcommunity.com%2Fchat%2Fclientjstoken', 'https://steamcommunity.com/chat/clientjstoken'])
  })
  it('says why when Steam says no', async () => { expect((await start(undefined, 5)).c.trouble).toBe('Steam didn’t let the launcher into the chat.') })
  it('makes links only from what looks right', () => {
    expect(joinLink({ app: '730', server: '10.1.2.3:27015' }, ADA)).toBe('steam://connect/10.1.2.3:27015')
    expect(joinLink({ app: '730', connect: '-map x y' }, ADA)).toBe('steam://run/730//-map%20x%20y/')
    expect(joinLink({ app: '730/../x', lobby: '1' }, ADA)).toBeUndefined()
    expect(plainText('[url=https://a.example/b]look[/url] [b]now[/b]').text).toBe('look https://a.example/b now')
    expect(plainText('[gameinvite steamid="76561198000000002" appid="1000" lobbyid="109775240000000000"][/gameinvite]').invite).toEqual({ ref: '1000', link: `steam://joinlobby/1000/109775240000000000/${ADA}` })
  })
})

describe('Xbox messages', () => {
  const msg = (id: string, sender: string, text: string, at: string) => ({ messageId: id, sender, type: 'ContentMessage', timestamp: at, contentPayload: { content: { parts: [{ contentType: 'text', text }] } } })
  it('finds what is new, and tells the first time only that something waits', async () => {
    let rows = [msg('1', '7', 'hello', '2026-12-30T10:00:00Z')]
    const asked: { url: string; o?: any }[] = [], heard: [string, string][] = [], waiting: unknown[] = []
    const x = new XboxChat((async (url: string, o?: any) => {
      asked.push({ url, o })
      if (url.includes('/inbox')) return { primary: { conversations: [{ type: 'OneToOne', conversationId: 'c1', participants: ['2533', '7'], isRead: false, lastMessage: rows.at(-1) }, { type: 'Group', participants: ['1'] }] } }
      if (o?.method === 'POST') return { messageId: '9', conversationId: 'c1' }
      return { conversationId: 'c1', messages: rows }
    }) as any, () => '2533', { heard: (f, l) => heard.push([f, l.text]), waiting: (...a) => waiting.push(a) })
    await x.look()
    expect(waiting).toEqual([['7', 1, Date.parse('2026-12-30T10:00:00Z'), 'hello']])
    rows = [...rows, msg('2', '7', 'are you there?', '2026-12-30T10:01:00Z'), msg('3', '7', 'one more', '2026-12-30T10:01:05Z')]
    await x.look(); await x.look()
    expect(heard).toEqual([['7', 'are you there?'], ['7', 'one more']])
    expect(await x.send('7', 'yes')).toMatchObject({ id: '9', mine: true, text: 'yes' })
    await x.seen('7', { id: '3', mine: false, text: '', at: 0 })
    expect(asked.at(-1)!.o.body.conversations[0]).toMatchObject({ conversationId: 'c1', horizonType: 'Read', horizon: '3' })
  })
})

describe('Game Jolt’s rooms', () => {
  it('opens the friend’s room, writes, and hears', async () => {
    const heard: [string, string][] = [], waiting: unknown[] = []
    let peer: Peer | undefined
    const doc = (t: string) => docOf(t)
    await line((p) => { peer = p; p.on = (x) => {
      const [join, ref, topic, event, body] = JSON.parse(String(x)), ok = (response: object) => p.send(JSON.stringify([join, ref, topic, 'phx_reply', { status: 'ok', response }]))
      if (event === 'phx_join' && topic === 'user:5') ok({ friends: [{ id: 8, username: 'mira', display_name: 'Mira', room_id: 80 }], notifications: { 80: 2 } })
      if (event === 'phx_join' && topic === 'room:80') ok({ messages: [{ id: 1, user_id: 8, room_id: 80, content: doc('hi\nthere'), logged_on: '2026-12-30T10:00:00Z' }] })
      if (event === 'message') { ok({ id: 2, user_id: 5, room_id: 80, content: body.content, logged_on: '2026-12-30T10:02:00Z' }); p.send(JSON.stringify([null, null, topic, 'message', { id: 3, user_id: 8, room_id: 80, content: doc('great'), logged_on: '2026-12-30T10:03:00Z' }])) }
    } })
    const g = new JoltGrid(async (what) => (what === 'host' ? 'grid.gamejolt.com' : { token: 't' }), () => {}, { heard: (f, l) => heard.push([f, l.text]), waiting: (...a) => waiting.push(a) })
    ends.push(() => g.close())
    expect((await g.friends({ id: '5', name: 'Joe' }, 'k')).map((f) => f.name)).toEqual(['Mira'])
    expect(waiting).toEqual([['8', 2]])
    expect((await g.history('8')).map((l) => [l.mine, l.text])).toEqual([[false, 'hi\nthere']])
    expect(await g.send('8', 'shall we play?')).toMatchObject({ id: '2', mine: true, text: 'shall we play?' })
    await soon(() => heard.length)
    expect(heard).toEqual([['8', 'great']])
    expect(peer!.path).toMatch(/^\/grid\.gamejolt\.com\/grid\/socket\/websocket\?token=t/)
  })
  it('reads documents with pictures and stickers', () => { expect(docText({ content: [{ type: 'paragraph', content: [{ type: 'text', text: 'see ' }, { type: 'text', text: 'this', marks: [{ type: 'link', attrs: { href: 'https://a.example' } }] }] }, { type: 'mediaItem' }] })).toBe('see this https://a.example\n(a picture)') })
})

describe('Epic’s chat', () => {
  it('signs every message, and hears whispers', async () => {
    const heard: [string, Line][] = []
    let peer: Peer | undefined, pub = '', sent: any
    await line((p) => { peer = p; p.on = (x) => { if (String(x).startsWith('CONNECT\n')) p.send('CONNECTED\nversion:1.2\n\n\0'); if (String(x).startsWith('SUBSCRIBE')) p.send(`MESSAGE\ndestination:x\n\n${JSON.stringify({ type: 'core.connect.v1.connected' })}\0`) } })
    const token = `eg1~h.${Buffer.from(JSON.stringify({ pfdid: 'place1' })).toString('base64url')}.s`
    const c = new EpicChat((async (u: string, i: any) => {
      const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } })
      if (u.includes('/oauth/v2/token')) return new URLSearchParams(i.body).get('exchange_code') === 'one-time' ? j({ access_token: token, refresh_token: 'r', expires_in: 7200 }) : j({}, 400)
      if (u.includes('publickey')) { pub = JSON.parse(i.body).key; return j({ jwt: 'signed-by-epic' }) }
      if (u.includes('createIfExists')) return j({ conversationId: 'room9' })
      if (u.includes('/messages') && i.method === 'POST') { sent = JSON.parse(i.body); return j({}) }
      return j({ messages: [{ message: { senderId: 'ada', body: Buffer.from(JSON.stringify({ msg: 'old one' })).toString('base64'), time: 1_790_000_000_000 } }] })
    }) as any, { code: async () => ({ id: 'me', code: 'one-time', basic: 'b' }), key: async () => ({ id: 'me', token: 'usual' }), heard: (f, l) => heard.push([f, l]), changed: () => {} })
    ends.push(() => c.stop())
    c.start()
    await soon(() => peer?.heard.some((x) => String(x).startsWith('SUBSCRIBE')))
    expect(String(peer!.heard.find((x) => String(x).startsWith('SUBSCRIBE')))).toContain('destination:deploymentId/place1/epicAccountId/me')
    expect((await c.history('ada')).map((l) => [l.mine, l.text])).toEqual([[false, 'old one']])
    await c.send('ada', 'on my way')
    expect(unwrap(sent.message.body)).toBe('on my way')
    const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(pub, 'base64')]), format: 'der', type: 'spki' })
    expect(verify(null, Buffer.concat([Buffer.from(sent.message.body), Buffer.from([0])]), key, Buffer.from(sent.metadata.Sig, 'base64'))).toBe(true)
    peer!.send(`MESSAGE\n\n${JSON.stringify({ type: 'social.chat.v1.NEW_WHISPER', id: 'm1', payload: { message: { senderId: 'ada', body: Buffer.from(JSON.stringify({ msg: 'hey' })).toString('base64'), time: 1_790_000_100_000 }, conversation: { conversationId: 'room9', type: 'dm' } } })}\0`)
    await soon(() => heard.length)
    expect(heard[0]).toEqual(['ada', { id: 'm1', mine: false, text: 'hey', at: 1_790_000_100_000 }])
  })
  it('says plainly when Epic refuses', async () => {
    const c = new EpicChat((async () => new Response('{}', { status: 403 })) as any, { code: async () => ({ id: 'me', code: 'x', basic: 'b' }), key: async () => ({ id: 'me', token: 'u' }), heard: () => {}, changed: () => {} })
    ends.push(() => c.stop())
    c.start()
    await soon(() => c.trouble)
    expect(c.trouble).toBe('Epic didn’t let the launcher into its chat.')
    await expect(c.history('ada')).rejects.toThrow('Epic didn’t let the launcher into its chat.')
  })
})

describe('Riot’s chat on this PC', () => {
  it('reads, writes, and takes League lobbies', async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'rglc-')); ends.push(() => fs.rm(home, { recursive: true, force: true }))
    const env = await fakeWindows(home), meta = path.join(env.programData, 'Riot Games', 'Metadata', 'league_of_legends.live'), dir = path.join(home, 'LoL')
    await fs.mkdir(meta, { recursive: true }); await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(meta, 'league_of_legends.live.product_settings.yaml'), `product_install_full_path: "${dir}"\nproduct_install_root: "${path.dirname(dir)}"\n`)
    let rows: any[] = [{ id: 'a', cid: 'ada@na1', puuid: 'ada', body: 'before', time: '1790000000000', type: 'chat', read: false }], lobbies: any[] = []
    const heard: [string, Line][] = [], waiting: unknown[] = [], asked: string[] = []
    const r = new RiotChat(env, (async (_note: string, where: string, method = 'GET', body?: any) => {
      asked.push(`${method} ${where}`)
      if (where === '/chat/v1/session') return { puuid: 'me' }
      if (where === '/chat/v4/friends') return { friends: [{ puuid: 'ada', pid: 'ada@na1' }] }
      if (where.startsWith('/chat/v6/messages')) { if (method === 'POST') { const m = { id: 'mine', cid: body.cid, puuid: 'me', body: body.message, time: '1790000200000', type: 'chat' }; rows.push(m); return { messages: rows } } return { messages: rows } }
      if (where === '/lol-lobby/v2/received-invitations') return lobbies
      if (where === '/lol-chat/v1/friends') return [{ puuid: 'ada', summonerId: 42 }]
      if (where === '/lol-lobby/v2/lobby') return {}
      if (where === '/lol-lobby/v2/lobby/invitations') return body
      return {}
    }) as any, { heard: (f, l) => heard.push([f, l]), waiting: (...a) => waiting.push(a) })
    await r.look()
    expect(waiting).toEqual([['ada', 1, 1790000000000, 'before']])
    expect((await r.send('ada', 'hi'))).toMatchObject({ id: 'mine', mine: true })
    rows.push({ id: 'b', cid: 'ada@na1', puuid: 'ada', body: 'new', time: '1790000300000', type: 'chat' })
    await r.look()
    expect(heard.map(([f, l]) => [f, l.text])).toEqual([['ada', 'new']])
    const { riotInstalled } = await import('../src/main/online/riot')
    if (!(await riotInstalled(env)).some((x) => x.id === 'league_of_legends')) throw new Error('League isn’t found in the test')
    lobbies = [{ invitationId: 'L1', state: 'Pending', fromSummonerId: 42, timestamp: '1790000400000' }]
    await r.lookForInvites(); await r.lookForInvites()
    expect(heard.at(-1)).toMatchObject(['ada', { invite: { title: 'League of Legends', key: 'L1' } }])
    expect(heard).toHaveLength(2)
    await r.answer('L1', true)
    expect(asked.at(-1)).toBe('POST /lol-lobby/v2/received-invitations/L1/accept')
    expect(await r.invite('ada')).toBe(true)
  })
})

describe('conversations', () => {
  const ada = { id: 'steam:1', from: 'steam', name: 'Ada', state: 'online' } as FriendView
  function make(talk: Partial<Talk> = {}) {
    const t = { limit: 20, history: async () => [], send: async (_f: string, text: string) => ({ id: `s${text}`, mine: true, text, at: Date.now() }), ...talk } as Talk, log = { notes: [] as string[], front: true }
    const c = new Chats({ talk: (f) => (f === 'steam' ? t : undefined), trouble: () => undefined, friend: (id) => (id === ada.id ? ada : undefined), changed: () => {}, tell: () => {}, notify: (_f, x) => log.notes.push(x), inFront: () => log.front, gameOf: (_f, ref, title) => (ref === '1000' || title === 'Lantern Keep' ? { id: 'epic:Lantern', title: 'Lantern Keep' } : undefined) })
    return { c, log }
  }
  it('counts what wasn’t read, and only marks it as read when it is seen', async () => {
    const seen: string[] = [], { c, log } = make({ seen: async (_f, l) => { seen.push(l.id) } })
    c.heard('steam', '1', { id: 'a', mine: false, text: 'hello', at: Date.now() })
    expect(c.heads()).toMatchObject([{ id: 'steam:1', unread: 1, last: 'hello' }])
    expect(log.notes).toEqual(['hello'])
    log.front = false
    await c.enter('steam:1')
    expect(c.heads()[0]!.unread).toBe(1)
    await soon(() => !c.view('steam:1').loading)
    expect(c.heads()[0]!.unread).toBe(1)
    log.front = true
    c.seen()
    expect(c.heads()[0]!.unread).toBe(0)
    expect(seen).toEqual(['a'])
    c.heard('steam', '1', { id: 'a', mine: false, text: 'hello', at: Date.now() })
    expect(c.view('steam:1').messages).toHaveLength(1)
  })
  it('keeps a message that didn’t get through', async () => {
    let fails = true
    const { c } = make({ send: async (_f, text) => { if (fails) throw new Error('No line.'); return { id: 'x', mine: true, text, at: Date.now() } } })
    await c.say('steam:1', 'hi')
    const m = c.view('steam:1').messages[0]!
    expect(m).toMatchObject({ state: 'failed', why: 'No line.' })
    fails = false
    await c.again('steam:1', m.id, true)
    expect(c.view('steam:1').messages.map((x) => [x.text, x.state])).toEqual([['hi', undefined]])
    await expect(c.say('steam:1', 'x'.repeat(21))).rejects.toThrow('21 of 20')
  })
  it('shows an invite once, with the same game from another store', () => {
    const { c } = make(), text = inviteText('Lantern Keep', 'https://store.steampowered.com/app/1000/')
    c.heard('steam', '1', { id: 'i1', mine: false, text, at: Date.now() })
    c.heard('steam', '1', { id: 'i2', mine: false, text, at: Date.now() })
    expect(c.notices).toMatchObject([{ friend: 'steam:1', name: 'Ada', title: 'Lantern Keep', gameId: 'epic:Lantern', joins: false }])
    expect(c.heads()[0]!.last).toBe('Invites you to Lantern Keep')
    c.dismiss(c.notices[0]!.id)
    expect(c.notices).toEqual([])
    c.heard('steam', '1', { id: 'old', mine: false, text: inviteText('Old Game'), at: Date.now() - 3600_000 })
    expect(c.notices).toEqual([])
  })
  it('knows which stores keep their chat to themselves', () => { const { c } = make(); expect([c.view('ea:1').how, c.view('gog:1').how, c.view('steam:1').how, c.view('rockstar:1').app?.name]).toEqual(['app', 'page', 'here', 'the Rockstar Games Launcher']) })
})
