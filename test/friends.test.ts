import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { SevenZip } from '../src/main/archives'
import { Ea } from '../src/main/online/ea'
import { GameJolt } from '../src/main/online/gamejolt'
import { fetchHelper } from '../src/main/online/helpers'
import { JoltGrid } from '../src/main/online/joltgrid'
import { unpackAll } from '../src/main/online/pull'
import { Riot } from '../src/main/online/riot'
import { Rockstar } from '../src/main/online/rockstar'
import type { AskSignIn } from '../src/main/online/types'
import { gameOf, Ubisoft } from '../src/main/online/ubisoft'
import { Vault } from '../src/main/online/vault'
import { SignInOver } from '../src/main/online/web'
import { realmSlug, wowTrophies } from '../src/main/online/wow'
import { distroOf, LINUX_APPS, linuxCommand } from '../src/shared/linux'
import { zipOf } from './fakes'
import { fakeWindows } from './helpers'

const dirs: string[] = []
const tmp = async () => { const d = await fs.mkdtemp(path.join(os.tmpdir(), 'rglf-')); dirs.push(d); return d }
afterAll(async () => { for (const d of dirs) await fs.rm(d, { recursive: true, force: true }) })
const vault = async (d: string) => { const v = new Vault(path.join(d, 'accounts.bin'), 'secret'); await v.load(); return v }
type Heard = { url: URL; method: string; headers: Record<string, string>; body?: string }
/** A service on the other side. Nothing means that it doesn't know the address. */
function server(answer: (h: Heard) => unknown) {
  const heard: Heard[] = []
  const fetch = async (u: string, i: any = {}): Promise<Response> => {
    const h = { url: new URL(u), method: i.method ?? 'GET', headers: i.headers ?? {}, body: i.body }
    heard.push(h)
    const a = await answer(h)
    return a instanceof Response ? a : a === undefined ? new Response('{}', { status: 404 }) : new Response(JSON.stringify(a), { headers: { 'Content-Type': 'application/json' } })
  }
  return { heard, fetch: fetch as any }
}

describe('Ubisoft', () => {
  const make = async (more: (h: Heard) => unknown) => {
    const dir = await tmp(), v = await vault(dir)
    await v.set('ubisoft', { ticket: 'web', sessionId: 'sid', until: Date.now() + 3 * 3600_000, who: { id: 'me', name: 'Joe' } })
    const s = server(more)
    return { ...s, u: new Ubisoft(v, s.fetch, dir, async () => undefined) }
  }
  it('lists friends with what they play, and leaves invitations out', async () => {
    const { u, heard } = await make(({ url: { pathname: p, searchParams: q } }) =>
      p === '/v3/profiles/me/friends' ? { friends: [{ pid: 'a', nameOnPlatform: 'Ada', state: 'Friends' }, { pid: 'b', nameOnPlatform: 'Bo', state: 'Friends' }, { pid: 'c', state: 'Friends' }, { pid: 'd', nameOnPlatform: 'Dee' }, { pid: 'x', nameOnPlatform: 'Invited', state: 'PendingSentInvite' }] }
      : p === '/v3/profiles' ? { profiles: [{ profileId: q.get('profileIds'), nameOnPlatform: 'Cy' }] }
      : p === '/v1/users/onlineStatuses' ? { onlineStatuses: [{ userId: 'a', onlineStatus: 'online', connections: [{ applicationId: 'club' }, { applicationId: 'acm' }] }, { userId: 'b', onlineStatus: 'dnd', connections: [{ applicationId: 'club' }] }, { userId: 'c', onlineStatus: 'offline', connections: [] }] }
      : p === '/v1/applications' ? { applications: [{ applicationId: 'club', name: 'Ubisoft Connect PC Client' }, { applicationId: 'acm', name: 'Assassin’s Creed® Mirage - PC' }] } : undefined)
    expect((await u.friends()).map((f) => [f.name, f.state, f.game])).toEqual([['Ada', 'playing', 'Assassin’s Creed Mirage'], ['Bo', 'away', undefined], ['Cy', 'offline', undefined], ['Dee', 'unknown', undefined]])
    await u.friends()
    expect(heard.filter((h) => h.url.pathname === '/v1/applications')).toHaveLength(1)
    expect(heard[0]!.headers).toMatchObject({ Authorization: 'Ubi_v1 t=web', 'Ubi-SessionId': 'sid' })
  })
  it('uses the older address when the new one is gone', async () => {
    const { u } = await make(({ url }) => (url.pathname === '/v2/profiles/me/friends' ? { friends: [{ pid: 'a', nameOnPlatform: 'Ada' }] } : undefined))
    expect((await u.friends()).map((f) => f.name)).toEqual(['Ada'])
  })
  it('gets achievements as Ubisoft Connect does', async () => {
    const node = (id: number, at?: string) => ({ achievementId: id, title: `T${id}`, description: 'D', icon: 'https://i/x.png', viewer: { meta: { isCompleted: !!at, completionDate: at } } })
    const { u, heard } = await make((h) =>
      h.method === 'PUT' ? { ticket: 'connect', sessionId: 'sid2' } : h.url.pathname.endsWith('/entitlements') ? { entitlements: [{ productId: 635, type: 'addon', spaceId: 'no' }, { productId: 635, type: 'game', spaceId: 'space-1' }, { productId: 7, type: 'game', spaceId: 'gone' }] }
      : h.url.pathname.endsWith('/graphql') ? (JSON.parse(h.body!).variables.spaceId === 'gone' ? { data: { game: null }, errors: [{ extensions: { code: 'NOT_FOUND' } }] } : { data: { game: { viewer: { meta: { achievements: { nodes: [node(1, '2026-03-01T10:00:00'), node(2)] } } } } } }) : undefined)
    expect(await u.trophies('635')).toEqual([{ id: '1', name: 'T1', about: 'D', icon: 'https://i/x.png', done: true, at: Date.UTC(2026, 2, 1, 10) }, { id: '2', name: 'T2', about: 'D', icon: 'https://i/x.png', done: false, at: undefined }])
    expect(heard.at(-1)!.headers.Authorization).toBe('Ubi_v1 t=connect')
    expect([await u.trophies('7'), await u.trophies('999')]).toEqual([[], []])
    expect(heard.filter((h) => h.method === 'PUT')).toHaveLength(1)
  })
  it('tells games from Ubisoft’s own apps', () => {
    expect(['Far Cry 6 (PC)', 'Tom Clancy’s Rainbow Six Siege - PC LIVE', 'Anno 1800', 'Ubisoft Connect', 'Uplay PC', '', 'Watch Dogs: Legion PS5'].map(gameOf)).toEqual(['Far Cry 6', 'Tom Clancy’s Rainbow Six Siege', 'Anno 1800', undefined, undefined, undefined, 'Watch Dogs: Legion'])
  })
})

it('EA’s friends come without a word on who is there', async () => {
  const dir = await tmp(), v = await vault(dir)
  await v.set('ea', { who: { id: '1', name: 'Joe' }, persona: '2' })
  const s = server(({ url }) => (url.hostname === 'accounts.ea.com' ? { access_token: 'k', expires_in: '3600' } : { data: { me: { friends: { items: [{ player: { pd: '9', displayName: 'Ada', avatar: { medium: { path: 'https://a/9.png' } } } }, { player: null }] } } } }))
  expect(await new Ea(v, s.fetch, s.fetch, async () => {}, dir).friends()).toEqual([{ id: '9', name: 'Ada', avatar: 'https://a/9.png', state: 'unknown' }])
})

describe('Rockstar’s site', () => {
  const key = (minutes: number, n = 1) => `h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + minutes * 60, n })).toString('base64url')}.s`
  const make = async (jar: { key?: string }, answer: (h: Heard) => unknown) => {
    const dir = await tmp(), v = await vault(dir), s = server(answer), r = new Rockstar(v, async () => null, s.fetch, async () => jar.key, async () => {})
    await r.signIn()
    return { ...s, r, v }
  }
  const ask: AskSignIn = async (p) => { for (let i = 0; i < 3; i++) { const x = await p.found('https://socialclub.rockstargames.com/', async () => '', async () => ({})); if (x) return x } throw new Error('closed') }
  const site = (jar: { key?: string }) => (h: Heard): unknown => {
    const p = h.url.pathname
    if (p === '/connect/refreshaccess') { if (jar.key === 'dead') return new Response('', { status: 401 }); jar.key = key(5, 2); return {} }
    if (h.headers.Authorization !== `Bearer ${jar.key}` || h.headers['X-Requested-With'] !== 'XMLHttpRequest') return new Response('{"status":false,"error":{"code":"401"}}', { status: 401 })
    if (p === '/profile/getbasicprofile') return { accounts: [{ rockstarAccount: { rockstarId: 77, displayName: 'JoeStar' } }] }
    if (p === '/friends/getFriendsFiltered') { const page = Number(h.url.searchParams.get('pageIndex')), all = Array.from({ length: 31 }, (_, i) => ({ rockstarId: i + 1, displayName: `F${i + 1}` })); return { rockstarAccountList: { totalFriends: 31, rockstarAccounts: all.slice(page * 30, page * 30 + 30) } } }
    if (p === '/achievements/all') return { achievements: [{ name: 'Welcome', description: 'Arrive' }, { name: 'Loot', imageUrl: '//s.rsg.sc/2.png' }] }
    if (p === '/achievements/awardedAchievements') return h.url.searchParams.get('rockstarId') === '77' ? { awardedAchievements: { 2: { dateAchieved: '2026-02-03T04:05:06.123' } } } : undefined
    return undefined
  }
  it('signs in, renews its short key, and lists friends', async () => {
    const jar: { key?: string } = { key: key(5) }, { r, heard } = await make(jar, site(jar))
    expect(await r.friends()).toEqual([])
    expect(await r.signInWeb(ask)).toMatchObject({ id: '77', name: 'JoeStar' })
    jar.key = key(-1)
    const f = await r.friends()
    expect([f.length, f[0]!.state, f[30]!.name]).toEqual([31, 'unknown', 'F31'])
    expect(heard.filter((h) => h.url.pathname === '/connect/refreshaccess')).toHaveLength(1)
    expect([r.who()?.name, r.person()?.name]).toEqual(['Rockstar Games Launcher', 'JoeStar'])
  })
  it('matches achievements by their number', async () => {
    const jar = { key: key(5) }, { r } = await make(jar, site(jar))
    await r.signInWeb(ask)
    expect(await r.trophies('gta5')).toEqual([{ id: '1', name: 'Welcome', about: 'Arrive', icon: undefined, done: false, at: undefined }, { id: '2', name: 'Loot', about: undefined, icon: 'https://s.rsg.sc/2.png', done: true, at: Date.UTC(2026, 1, 3, 4, 5, 6, 123) }])
    expect(await r.trophies('bully')).toEqual([])
  })
  it('notices when the sign-in is over', async () => {
    const jar: { key?: string } = { key: key(5) }, { r } = await make(jar, site(jar))
    await r.signInWeb(ask); jar.key = 'dead'
    await expect(r.friends()).rejects.toBeInstanceOf(SignInOver)
    await r.signOutWeb()
    expect([r.person(), !!r.who()]).toEqual([undefined, true])
  })
})

describe('the Riot Client', () => {
  it('tells friends while it is open, and only then who is there', async () => {
    const home = await tmp(), v = await vault(home)
    let open = true
    const r = new Riot(v, fakeWindows(home), async (_note, where) => (!open ? null : where === '/chat/v4/friends' ? { friends: [{ puuid: 'a', game_name: 'Ada', game_tag: 'EU1' }, { puuid: 'b', game_name: 'Bo' }, { puuid: 'c', game_name: 'Cy', last_online_ts: 5 }] } : { presences: [{ puuid: 'a', product: 'riot_client', state: 'chat' }, { puuid: 'a', product: 'valorant', state: 'dnd' }, { puuid: 'b', product: 'keystone', state: 'mobile' }] }))
    expect((await r.friends())!.map((f) => [f.name, f.state, f.game])).toEqual([['Ada#EU1', 'playing', 'VALORANT'], ['Bo', 'away', undefined], ['Cy', 'offline', undefined]])
    open = false
    expect((await r.friends())!.map((f) => f.state)).toEqual(['offline', 'offline', 'offline'])
    expect(await new Riot(v, fakeWindows(home), async () => null).friends()).toBeNull()
  })
  it('reads League’s challenges', async () => {
    const home = await tmp(), env = fakeWindows(home), dir = path.join(home, 'League of Legends'), meta = path.join(env.programData, 'Riot Games', 'Metadata', 'league_of_legends.live')
    await fs.mkdir(dir, { recursive: true }); await fs.mkdir(meta, { recursive: true })
    await fs.writeFile(path.join(meta, 'league_of_legends.live.product_settings.yaml'), `product_install_full_path: "${dir}"\n`)
    const r = new Riot(await vault(home), env, async (_n, where) => (where.includes('challenges') ? { 1: { id: 1, name: 'Farm', descriptionShort: 'Get <b>gold</b>', currentLevel: 'GOLD', currentLevelAchievedTime: 1700000000000, levelToIconPath: { GOLD: '/lol-game-data/assets/ASSETS/Challenges/Gold.png' } }, 2: { id: 2, name: 'Win', currentLevel: 'NONE', currentValue: 5, nextThreshold: 10 }, 3: { id: 3, name: 'Group', isCapstone: true } } : null))
    expect(await r.trophies('league_of_legends')).toEqual([
      { id: '1', name: 'Farm, Gold', about: 'Get gold', icon: 'https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default/assets/challenges/gold.png', done: true, at: 1700000000000, share: undefined },
      { id: '2', name: 'Win', about: undefined, icon: undefined, done: false, at: undefined, share: 0.5 }])
    expect(await r.trophies('valorant')).toBeNull()
  })
})

describe('Game Jolt’s line', () => {
  class Line {
    static OPEN = 1
    static last: Line
    readyState = 0
    sent: any[] = []
    onopen?: () => void; onmessage?: (e: { data: string }) => void; onclose?: () => void; onerror?: () => void
    constructor(public url: string) { Line.last = this; setTimeout(() => { this.readyState = 1; this.onopen?.() }, 1) }
    send(t: string) {
      const m = JSON.parse(t); this.sent.push(m)
      if (m[3] === 'phx_join') setTimeout(() => { this.say([m[0], m[1], m[2], 'phx_reply', { status: 'ok', response: { friends: [{ id: 5, username: 'ada', display_name: 'Ada', img_avatar: 'https://a/5.png' }, { id: 6, username: 'bo' }] } }]); this.say([m[0], null, m[2], 'presence_state', { 5: { metas: [{}] } }]) }, 1)
    }
    say(m: unknown) { this.onmessage?.({ data: JSON.stringify(m) }) }
    close() { this.readyState = 3; this.onclose?.() }
  }
  afterEach(() => vi.unstubAllGlobals())
  const who = { id: '42', name: 'Joe' }
  it('gets the friends and hears who comes and goes', async () => {
    vi.stubGlobal('WebSocket', Line)
    const asked: any[] = []; let news = 0
    const g = new JoltGrid(async (what, body) => { asked.push([what, body]); return what === 'host' ? 'wss://s3.grid.gamejolt.com' : { token: 't k' } }, () => { news++ })
    await g.friends(who, 'secret')
    await new Promise((r) => setTimeout(r, 5))
    expect(g.list()).toEqual([{ id: '5', name: 'Ada', avatar: 'https://a/5.png', state: 'online' }, { id: '6', name: 'bo', avatar: undefined, state: 'offline' }])
    expect(asked).toEqual([['host', undefined], ['token', { auth_token: 'secret', user_id: 42 }]])
    expect(Line.last.url).toMatch(/^wss:\/\/s3\.grid\.gamejolt\.com\/grid\/socket\/websocket\?token=t\+k&/)
    expect(Line.last.url).not.toContain('secret')
    Line.last.say([null, null, 'user:42', 'presence_diff', { joins: { 6: {} }, leaves: { 5: {} } }]); Line.last.say([null, null, 'user:42', 'friend_remove', { user_id: 5 }])
    expect(g.list().map((f) => [f.name, f.state])).toEqual([['bo', 'online']])
    expect(news).toBeGreaterThan(2)
    g.close()
    expect(g.open).toBe(false)
  })
  it('hands the key to nobody else', async () => {
    vi.stubGlobal('WebSocket', Line)
    await expect(new JoltGrid(async (w) => (w === 'host' ? 'wss://evil.example' : { token: 't' }), () => {}).friends(who, 'secret')).rejects.toThrow('unknown server')
    await expect(new JoltGrid(async (w) => (w === 'host' ? 'wss://gamejolt.com.evil.example' : { token: 't' }), () => {}).friends(who, 'secret')).rejects.toThrow('unknown server')
  })
  it('asks for a new sign-in when the site forgot it', async () => {
    const dir = await tmp(), v = await vault(dir)
    await v.set('gamejolt', { who, user: 'joe' })
    await expect(new GameJolt(v, (async () => new Response('{}')) as any, (async () => new Response('{}')) as any, async () => {}, null as any, dir).friends()).rejects.toBeInstanceOf(SignInOver)
  })
})

describe('World of Warcraft', () => {
  it('reads a character’s achievements from Blizzard’s site', async () => {
    const s = server(({ url: { pathname: p } }) => (p === '/en-us/character/eu/twisting-nether/m%C3%A4x/achievements/quests/model.json' ? { subcategories: { a: { achievements: [{ id: 1, name: 'Loremaster', description: 'All of it', point: 10, time: '2026-01-02T03:04:05Z', icon: { url: 'https://i/1.jpg' } }, { id: 2, name: 'Not yet', point: 5 }] } } } : p.includes('/quests/') ? undefined : { subcategories: {} }))
    expect(await wowTrophies(s.fetch, { region: 'eu', realm: 'Twisting Nether', name: 'Mäx' })).toEqual([{ id: '1', name: 'Loremaster', about: 'All of it', icon: 'https://i/1.jpg', done: true, at: Date.UTC(2026, 0, 2, 3, 4, 5), points: 10 }, { id: '2', name: 'Not yet', about: undefined, icon: undefined, done: false, at: undefined, points: 5 }])
    await expect(wowTrophies(server(() => undefined).fetch, { region: 'us', realm: 'Area 52', name: 'Nobody' })).rejects.toThrow('Nobody on Area 52')
    expect(['Area 52', 'Kel’Thuzad', 'Aggra (Português)', 'Mal\'Ganis'].map(realmSlug)).toEqual(['area-52', 'kelthuzad', 'aggra-portugues', 'malganis'])
  })
})

describe('commands for Linux', () => {
  const all = LINUX_APPS.map((a) => a.id), os = (id: string, like = '', more = '') => `NAME="X"\nPRETTY_NAME="${id} test"\nID=${id}\nID_LIKE="${like}"\n${more}`
  const cmd = (id: string, like = '', more = '', image = false) => linuxCommand(distroOf(os(id, like, more), image), all).text
  it('knows the families', () => {
    const f = (id: string, like = '', image = false) => distroOf(os(id, like), image).family
    expect([f('ubuntu', 'debian'), f('linuxmint', 'ubuntu debian'), f('pop', 'ubuntu debian'), f('debian'), f('cachyos', 'arch'), f('endeavouros', 'arch'), f('fedora'), f('nobara', 'fedora'), f('opensuse-tumbleweed', 'opensuse suse'), f('nixos'), f('steamos', 'arch'), f('bazzite', 'fedora', true), f('silverblue', 'fedora', true), f('void'), f('whatever')])
      .toEqual(['debian', 'debian', 'debian', 'debian', 'arch', 'arch', 'fedora', 'fedora', 'suse', 'nixos', 'steamos', 'atomic', 'atomic', 'void', 'other'])
    expect([distroOf(os('bazzite', 'fedora'), true).steam, distroOf(os('fedora', '', 'VARIANT_ID=silverblue'), true).steam]).toEqual([true, undefined])
  })
  it('gets Steam from the system where it has it', () => {
    expect(cmd('cachyos', 'arch')).toMatch(/multilib[\s\S]*sudo pacman -Syu --needed steam flatpak && \\\nflatpak remote-add/)
    expect(cmd('ubuntu', 'debian')).toContain('sudo apt install -y /tmp/steam.deb')
    expect(cmd('fedora')).toContain('rpmfusion-nonfree-release-$(rpm -E %fedora)')
    expect(cmd('nobara', 'fedora')).toMatch(/^sudo dnf install -y steam flatpak &&/)
    expect(cmd('opensuse-tumbleweed', 'suse')).toContain('zypper --non-interactive install steam flatpak')
    for (const id of ['cachyos arch', 'ubuntu debian', 'fedora', 'void']) expect(cmd(id.split(' ')[0]!, id.split(' ')[1])).not.toContain('com.valvesoftware.Steam')
  })
  it('takes everything from Flathub elsewhere', () => {
    expect(cmd('alma', 'rhel centos fedora')).toContain('com.valvesoftware.Steam')
    expect(cmd('silverblue', 'fedora', '', true)).toBe('flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo && \\\nflatpak install --user -y flathub com.valvesoftware.Steam io.itch.itch')
    expect(cmd('steamos', 'arch')).not.toMatch(/sudo|valvesoftware/)
    expect(cmd('nixos')).toContain('programs.steam.enable = true;\nenvironment.systemPackages = with pkgs; [ itch ];')
  })
  it('only has what was chosen', () => {
    const d = distroOf(os('arch'))
    expect(linuxCommand(d, [])).toEqual({ text: '', how: 'terminal' })
    expect(linuxCommand(d, ['itch']).text).toBe('sudo pacman -Syu --needed flatpak && \\\nflatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo && \\\nflatpak install --user -y flathub io.itch.itch')
    expect(linuxCommand(d, ['steam']).text).toMatch(/pacman -Syu --needed steam$/)
  })
})

describe('a store’s own setup', () => {
  const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(2000, 1)]), h = { name: 'X', url: 'https://x/', file: 'x-setup.exe', args: [], signer: /O="?X Corp/i }
  const env = (sign: string) => ({ ...fakeWindows('/nowhere'), platform: 'win32', powershell: async () => sign }) as any
  const net = (b: Buffer) => (async () => new Response(new Uint8Array(b))) as any
  it('is only kept when the store signed it', async () => {
    const dir = await tmp()
    expect(await fs.readFile(await fetchHelper(h, { dir, fetch: net(exe), env: env('Valid|CN="X", O="X Corp", C=US') }))).toEqual(exe)
    for (const bad of ['Valid|CN="Y", O="Y Ltd", C=US', 'NotSigned|', 'HashMismatch|CN="X", O="X Corp"']) await expect(fetchHelper(h, { dir, fetch: net(exe), env: env(bad) })).rejects.toThrow('isn’t signed by its maker')
    expect(await fs.readdir(dir)).toEqual([])
  })
  it('can be an MSI, or come in an archive', async () => {
    const dir = await tmp(), ok = env('Valid|O="X Corp"'), msi = Buffer.concat([Buffer.from('d0cf11e0', 'hex'), Buffer.alloc(2000)])
    expect(path.basename(await fetchHelper({ ...h, file: 'x.msi' }, { dir, fetch: net(msi), env: ok }))).toBe('x.msi')
    await expect(fetchHelper({ ...h, file: 'x.msi' }, { dir, fetch: net(exe), env: ok })).rejects.toThrow('isn’t a program')
    const zip = await zipOf([{ name: 'x-setup.exe', data: exe }]), seven = new SevenZip(path.resolve('vendor/linux/7zip/7zz'))
    expect(await fs.readFile(await fetchHelper({ ...h, zip: true }, { dir, fetch: net(zip), env: ok, unzip: (a, to) => unpackAll(seven, a, to) }))).toEqual(exe)
    expect((await fs.readdir(dir)).sort()).toEqual(['x-setup.exe', 'x.msi'])
  })
})
