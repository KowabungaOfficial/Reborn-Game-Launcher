import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import catalogue from '../mods.json'
import { readLnk, startsOf } from '../src/main/lnk'
import { addOptions, changeOptions, dropOptions, hasOptions, overrides, readOptions, readPage, writeOptions } from '../src/main/modlinux'
import { Mods, readCatalogue } from '../src/main/mods'
import { gameNeeds, isThere, readProgram, verbOf } from '../src/main/needs'
import { changesSince, Releases } from '../src/main/releases'
import { UmuIds, umuKey } from '../src/main/umu'
import type { Game } from '../src/shared/types'
import { fakeEnv, put, read, tmp } from './helpers'

/** A Windows program that asks for these libraries. `late`: only when it needs them. */
function program(bits: 32 | 64, wants: string[], late: string[] = []): Buffer {
  const b = Buffer.alloc(0x2000), wide = bits === 64, opt = wide ? 240 : 224, VA = 0x1000, RAW = 0x400
  b.write('MZ'); b.writeUInt32LE(0x80, 0x3c); b.write('PE\0\0', 0x80, 'latin1'); b.writeUInt16LE(wide ? 0x8664 : 0x14c, 0x84); b.writeUInt16LE(1, 0x86); b.writeUInt16LE(opt, 0x94)
  const o = 0x98, dirs = o + (wide ? 112 : 96), sec = o + opt
  b.writeUInt16LE(wide ? 0x20b : 0x10b, o)
  b.write('.rdata', sec); b.writeUInt32LE(0x1800, sec + 8); b.writeUInt32LE(VA, sec + 12); b.writeUInt32LE(0x1800, sec + 16); b.writeUInt32LE(RAW, sec + 20)
  let names = 0x900
  const name = (n: string) => { b.write(`${n}\0`, RAW + names, 'latin1'); const at = VA + names; names += n.length + 1; return at }
  if (wants.length) { b.writeUInt32LE(VA, dirs + 8); wants.forEach((n, i) => b.writeUInt32LE(name(n), RAW + i * 20 + 12)) }
  if (late.length) { b.writeUInt32LE(VA + 0x400, dirs + 13 * 8); late.forEach((n, i) => b.writeUInt32LE(name(n), RAW + 0x400 + i * 32 + 4)) }
  return b
}
const dll = (mark?: string) => { const b = Buffer.alloc(0x200); b.write('MZ'); if (mark) b.write(mark, 0x40, 'latin1'); return b }

describe('what a game needs', () => {
  it('reads it from the programs, and leaves out what lies next to them', async () => {
    const dir = path.join(await tmp(), 'Game')
    await put(path.join(dir, 'x'), '')
    await fs.writeFile(path.join(dir, 'Game.exe'), program(64, ['KERNEL32.dll', 'VCRUNTIME140.dll', 'd3dx9_43.dll', 'OpenAL32.dll'], ['D3DCOMPILER_47.dll']))
    await fs.writeFile(path.join(dir, 'OpenAL32.dll'), program(64, ['MSVCR100.dll']))
    await fs.mkdir(path.join(dir, 'Tools'), { recursive: true }); await fs.writeFile(path.join(dir, 'Tools', 'edit.exe'), program(32, ['MSVCP140.dll']))
    await fs.mkdir(path.join(dir, '_Redist'), { recursive: true }); await fs.writeFile(path.join(dir, '_Redist', 'old.exe'), program(32, ['msvcr71.dll']))
    await put(path.join(dir, 'Launcher.runtimeconfig.json'), JSON.stringify({ runtimeOptions: { framework: { name: 'Microsoft.WindowsDesktop.App', version: '8.0.0' } } }))
    expect(await readProgram(path.join(dir, 'Game.exe'))).toEqual({ bits: 64, wants: ['kernel32.dll', 'vcruntime140.dll', 'd3dx9_43.dll', 'openal32.dll', 'd3dcompiler_47.dll'], net: undefined })
    expect(await gameNeeds(dir, path.join(dir, 'Game.exe'))).toEqual({ vcrun2022: [64, 32], d3dx9: [64], d3dcompiler_47: [64], vcrun2010: [64], dotnetdesktop8: [64] })
    expect(await readProgram(path.join(dir, 'x'))).toBeNull()
  })
  it('knows Windows’ own files from Wine’s stand-ins', async () => {
    const root = await tmp(), win = path.join(root, 'drive_c/windows'), file = async (p: string, m?: string) => { await fs.mkdir(path.dirname(path.join(win, p)), { recursive: true }); await fs.writeFile(path.join(win, p), dll(m)) }
    for (const f of ['vcruntime140.dll', 'msvcp140.dll']) { await file(`system32/${f}`, 'Wine builtin DLL'); await file(`syswow64/${f}`, 'Wine builtin DLL') }
    expect(await isThere('vcrun2022', root, [64])).toBe(false)
    // The game's setup brought the 64-bit version: a 64-bit game needs no more, a 32-bit one does.
    for (const f of ['vcruntime140.dll', 'msvcp140.dll']) await file(`system32/${f}`)
    expect(await isThere('vcrun2022', root, [64])).toBe(true); expect(await isThere('vcrun2022', root, [64, 32])).toBe(false)
    await fs.mkdir(path.join(win, 'winsxs/x86_microsoft.vc90.crt_1fc8b3b9a1e18e3b_9.0.30729.1_none_deadbeef'), { recursive: true })
    expect(await isThere('vcrun2008', root, [32])).toBe(false)
    await fs.mkdir(path.join(win, 'winsxs/x86_microsoft.vc90.crt_1fc8b3b9a1e18e3b_9.0.30729.6161_x-ww_31a54e43'), { recursive: true })
    expect(await isThere('vcrun2008', root, [32])).toBe(true); expect(await isThere('vcrun2008', root, [64])).toBe(false)
    expect(await isThere('dotnetdesktop8', root)).toBe(false)
    await fs.mkdir(path.join(root, 'drive_c/Program Files/dotnet/shared/Microsoft.WindowsDesktop.App/8.0.11'), { recursive: true })
    expect(await isThere('dotnetdesktop8', root)).toBe(true); expect(await isThere('xna40', root)).toBeUndefined()
    expect(verbOf('Visual C++ 2015 (64-bit)')).toEqual({ verb: 'vcrun2022', bits: [64] }); expect(verbOf('DirectX')).toBeUndefined()
  })
})

describe('launch options for mods', () => {
  const asm = { env: { WINEDLLOVERRIDES: 'd3d9=n,b' }, start: ['ASMLauncher.exe', 'Game.exe'] as [string, string], parts: [] }
  it('reads them from the mod’s page', () => {
    const page = 'Text\n   ```\n   WINEDLLOVERRIDES="d3d9=n,b" bash -c \'exec "${@/ASMLauncher.exe/Game.exe}"\' -- %command%\n   ```\nIf not:\n  ```\n  protontricks 212580 d3dcompiler_47\n  ```\n- `DXVK_ASYNC=1 WINEPREFIX=/etc LD_PRELOAD=x.so %command%`'
    expect(readPage(page)).toEqual({ env: { WINEDLLOVERRIDES: 'd3d9=n,b', DXVK_ASYNC: '1' }, start: ['ASMLauncher.exe', 'Game.exe'], parts: ['d3dcompiler_47'] })
    expect(readPage('nothing about it')).toEqual({ env: {}, parts: [] })
  })
  it('adds them to what somebody has, and takes only them out again', () => {
    const line = `WINEDLLOVERRIDES="d3d9=n,b" bash -c 'exec "\${@/ASMLauncher.exe/Game.exe}"' -- %command%`
    expect(addOptions('', asm)).toBe(line); expect(dropOptions(line, asm)).toBe(''); expect(hasOptions(line, asm)).toBe(true); expect(hasOptions('', asm)).toBe(false)
    const theirs = 'gamemoderun WINEDLLOVERRIDES="dinput8=n,b" %command% -windowed', both = addOptions(theirs, asm)
    expect(both).toBe(`gamemoderun WINEDLLOVERRIDES="d3d9=n,b;dinput8=n,b" bash -c 'exec "\${@/ASMLauncher.exe/Game.exe}"' -- %command% -windowed`)
    expect(addOptions(both, asm)).toBe(both); expect(dropOptions(both, asm)).toBe(theirs)
    expect(addOptions('-novid', { env: { A: '1' }, parts: [] })).toBe('A=1 %command% -novid')
    expect(overrides('d3d9=n,b', 'D3D9=b;x,y=n')).toBe('d3d9=n,b;x=n;y=n')
  })
  it('writes them into Steam’s file, and leaves the rest alone', async () => {
    const vdf = '"UserLocalConfigStore"\n{\n\t"Broadcast"\n\t{\n\t\t"apps"\t\t"0"\n\t}\n\t"Software"\n\t{\n\t\t"Valve"\n\t\t{\n\t\t\t"Steam"\n\t\t\t{\n\t\t\t\t"apps"\n\t\t\t\t{\n\t\t\t\t\t"730"\n\t\t\t\t\t{\n\t\t\t\t\t\t"LastPlayed"\t\t"1"\n\t\t\t\t\t\t"LaunchOptions"\t\t"-novid \\"a b\\""\n\t\t\t\t\t}\n\t\t\t\t\t"212580"\n\t\t\t\t\t{\n\t\t\t\t\t\t"LastPlayed"\t\t"2"\n\t\t\t\t\t}\n\t\t\t\t}\n\t\t\t}\n\t\t}\n\t}\n}\n'
    expect(readOptions(vdf, '730')).toBe('-novid "a b"')
    const line = addOptions('', asm), a = writeOptions(vdf, '212580', line)
    expect(readOptions(a, '212580')).toBe(line); expect(readOptions(a, '730')).toBe('-novid "a b"'); expect(writeOptions(a, '212580', '')).toBe(vdf)
    const fresh = writeOptions(vdf, '999', line); expect(readOptions(fresh, '999')).toBe(line)
    expect(readOptions(writeOptions(vdf, '730', 'x %command%'), '730')).toBe('x %command%')
    const f = path.join(await tmp(), 'localconfig.vdf'); await put(f, vdf)
    expect(await changeOptions(f, '212580', (n) => addOptions(n, asm))).toBe(true); expect(await changeOptions(f, '212580', (n) => (hasOptions(n, asm) ? n : ''))).toBe(false)
    expect(await read(`${f}.rgl-backup`)).toBe(vdf)
    expect(() => writeOptions('"x"\n{\n}\n', '1', 'y')).toThrow('nothing was changed')
  })
})

describe('Decksplash Revived without its Windows installer', () => {
  it('does what the page says, updates, and takes it all out again', async () => {
    const root = await tmp(), g = path.join(root, 'game'), src = path.join(root, 'zip')
    for (const [f, t] of [['Decksplash.exe', 'game'], ['launch_Decksplash.exe', 'eac'], ['Decksplash_Data/globalgamemanagers', 'old'], ['Decksplash_Data/Managed/Assembly-CSharp.dll', 'old'], ['Decksplash_Data/level0', 'level']]) await put(path.join(g, f!), t!)
    const zip = async (v: string) => { await fs.rm(src, { recursive: true, force: true }); for (const [f, t] of [['Install Decksplash Revived.bat', 'bat'], ['DeckSplashRevival.ini', 'default'], ['files/Decksplash_Data/globalgamemanagers', `new ${v}`], ['files/Decksplash_Data/Managed/Assembly-CSharp.dll', `new ${v}`], ['files/Decksplash_Data/Managed/DeckSplashRevival.dll', `mod ${v}`], ['files/Music/a.ogg', 'song']]) await put(path.join(src, 'Decksplash Revived', f!), t!) }
    let v = '1.9.1'
    const env = fakeEnv(path.join(root, 'home')), seven = { unpack: async (_: string, to: string) => { await zip(v); await fs.cp(src, to, { recursive: true }) } } as any
    const releases = { newest: async () => ({ version: v, tag: v, notes: '', file: 'x.zip', url: 'x', page: '' }), download: async () => {} } as any
    const mods = new Mods({ dir: path.join(root, 'data'), env, seven, releases, fetch: async () => new Response('```\nbash -c \'exec "${@/launch_Decksplash.exe/Decksplash.exe}"\' -- %command%\n```'), changed() {}, options: async () => '' })
    await mods.init()
    const game = { id: 'steam:709310', source: 'steam', sourceId: '709310', steamAppId: '709310', title: 'Decksplash', installDir: g, addedAt: 0, trackedMinutes: 0 } as Game
    await mods.match([game])
    expect(mods.views([])[0]).toMatchObject({ state: 'offer', manual: false, steam: undefined })
    await mods.install(game.id, 'decksplash-revived')
    const has = (f: string) => read(path.join(g, f))
    expect([await has('launch_Decksplash.exe'), await has('Decksplash_Data/globalgamemanagers'), await has('Decksplash_Data/Managed/DeckSplashRevival.dll'), await has('DeckSplashRevival.ini'), await has('Decksplash Revived Backup/Assembly-CSharp.dll'), await has('Decksplash Revived Backup/launch_Decksplash.exe')]).toEqual([null, 'new 1.9.1', 'mod 1.9.1', 'default', 'old', 'eac'])
    expect((await fs.readdir(path.join(g, 'Decksplash Revived Backup'))).sort()).toEqual(['Assembly-CSharp.dll', 'globalgamemanagers', 'launch_Decksplash.exe'])
    expect(mods.linux(game.id)).toMatchObject({ start: ['launch_Decksplash.exe', 'Decksplash.exe'], parts: ['d3dcompiler_47'] })
    expect(mods.views([])[0]!.steam).toEqual({ line: `bash -c 'exec "\${@/launch_Decksplash.exe/Decksplash.exe}"' -- %command%`, done: false })
    await put(path.join(g, 'DeckSplashRevival.ini'), 'mine'); v = '1.9.2'
    await mods.install(game.id, 'decksplash-revived')
    expect([await has('Decksplash_Data/globalgamemanagers'), await has('DeckSplashRevival.ini'), await has('Decksplash Revived Backup/globalgamemanagers')]).toEqual(['new 1.9.2', 'mine', 'old'])
    expect(await fs.readdir(path.join(g, 'Decksplash Revived Backup'))).toHaveLength(3)
    await mods.remove(game.id)
    expect([await has('launch_Decksplash.exe'), await has('Decksplash_Data/globalgamemanagers'), await has('Decksplash_Data/Managed/DeckSplashRevival.dll'), await has('Decksplash_Data/level0')]).toEqual(['eac', 'old', null, 'level'])
    expect((await fs.readdir(g)).sort()).toEqual(['DeckSplashRevival.ini', 'Decksplash.exe', 'Decksplash_Data', 'launch_Decksplash.exe'])
  })
  it('doesn’t take odd things from the online list', () => {
    const one = catalogue.mods.find((m) => m.id === 'decksplash-revived')!
    expect(readCatalogue({ mods: [one] })).toHaveLength(1)
    for (const linux of [{ start: ['a.exe', '../../x.exe'] }, { start: ['a.exe', 'x; rm'] }, { parts: ['a b'] }, { install: { folder: '../x', files: 'y', backup: 'z' } }, { install: { folder: 'x', files: 'y', backup: 'z', away: ['/etc/x'] } }]) expect(readCatalogue({ mods: [{ ...one, linux }] }), JSON.stringify(linux)).toHaveLength(0)
  })
})

/** The way Windows writes a shortcut: no list of items, a plain path, then texts. */
function lnk(target: string, o: { args?: string; cwd?: string } = {}) {
  const head = Buffer.alloc(76); head.writeUInt32LE(0x4c, 0); head.writeUInt32LE(2 | 0x80 | (o.cwd ? 0x10 : 0) | (o.args ? 0x20 : 0), 20)
  const p = Buffer.from(`${target}\0`, 'latin1'), info = Buffer.alloc(0x1c + 0x11 + p.length + 1)
  info.writeUInt32LE(info.length, 0); info.writeUInt32LE(0x1c, 4); info.writeUInt32LE(1, 8); info.writeUInt32LE(0x1c, 12); info.writeUInt32LE(0x2d, 16); info.writeUInt32LE(info.length - 1, 24); p.copy(info, 0x2d)
  const text = (t?: string) => { if (!t) return Buffer.alloc(0); const n = Buffer.alloc(2); n.writeUInt16LE(t.length); return Buffer.concat([n, Buffer.from(t, 'utf16le')]) }
  return Buffer.concat([head, info, text(o.cwd), text(o.args)])
}
describe('ZOOM Platform on Linux', () => {
  it('starts games the way their start menu says', async () => {
    const home = await tmp(), dir = path.join(home, 'Games/Old Hero'), menu = path.join(home, 'ProgramData/Microsoft/Windows/Start Menu/Programs/Old Hero')
    for (const f of ['DOSBOX/dosbox.exe', 'setup.exe', 'unins000.exe']) await put(path.join(dir, f), 'x')
    await fs.mkdir(menu, { recursive: true })
    const env = fakeEnv(home, { local: (p) => path.join(home, ...p.replace(/^C:\\/, '').split('\\')) }), at = (p: string) => `C:\\Games\\Old Hero\\${p}`
    await fs.writeFile(path.join(menu, 'Old Hero.lnk'), lnk(at('DOSBOX\\dosbox.exe'), { args: '-conf "..\\hero.conf" -noconsole', cwd: at('DOSBOX') }))
    await fs.writeFile(path.join(menu, 'Old Hero Setup.lnk'), lnk(at('setup.exe')))
    await fs.writeFile(path.join(menu, 'Uninstall Old Hero.lnk'), lnk(at('unins000.exe')))
    await fs.writeFile(path.join(menu, 'Manual.lnk'), lnk(at('manual.pdf')))
    expect(readLnk(lnk(at('a.exe'), { args: '-x' }))).toEqual({ target: at('a.exe'), args: '-x', cwd: undefined }); expect(readLnk(Buffer.from('no'))).toBeNull()
    expect(await startsOf(env, dir, 'Old Hero')).toEqual([
      { name: 'Old Hero', exe: path.join(dir, 'DOSBOX/dosbox.exe'), args: '-conf "..\\hero.conf" -noconsole', cwd: path.join(dir, 'DOSBOX') },
      { name: 'Old Hero Setup', exe: path.join(dir, 'setup.exe'), args: undefined, cwd: dir },
    ])
  })
  it('asks umu’s list once which fixes belong to a game', async () => {
    const asked: string[] = [], dir = await tmp(), fetcher = async (u: string) => { asked.push(u); return Response.json([{ title: 'Duke', umu_id: 'umu-240200', codename: 'E87704E6-e558', store: 'zoomplatform' }, { codename: 'bad', umu_id: 'x; rm' }]) }
    const ids = new UmuIds(dir, fetcher), key = umuKey({ source: 'zoom', sourceId: 'e87704e6-e558@a1b2c3' })
    expect(key).toEqual({ store: 'zoomplatform', code: 'e87704e6-e558' }); expect(await ids.of(key)).toBe('umu-240200')
    expect(await ids.of({ store: 'zoomplatform', code: 'bad' })).toBeUndefined(); expect(await new UmuIds(dir, fetcher).of(key)).toBe('umu-240200'); expect(asked).toHaveLength(1)
    expect(umuKey({ source: 'folder', sourceId: 'x' })).toBeUndefined(); expect(umuKey({ source: 'mystore', sourceId: 'x', umu: { store: 'gog', code: '1' } })).toEqual({ store: 'gog', code: '1' })
    expect(await new UmuIds(await tmp(), async () => { throw new Error('offline') }).of(key)).toBeUndefined()
  })
})

it('lists what every version since the installed one has brought', async () => {
  const row = (v: string, body: string, more = {}) => ({ tag_name: `v${v}`, body, html_url: 'p', published_at: '2027-01-0' + v.at(-1) + 'T00:00:00Z', assets: v === '1.0.2' ? [] : [{ name: `S-${v}.exe`, size: 1, browser_download_url: 'u' }], ...more })
  const list = [row('1.0.0', 'first'), row('1.0.3', 'third'), row('1.0.1', 'one'), row('1.0.2', 'two'), row('1.0.4', 'test', { prerelease: true }), row('0.9.9', 'old')]
  const r = (await new Releases(async () => Response.json(list)).newest('a/b', (v) => `S-${v}.exe`, /^S-[\d.]+\.exe$/))!
  expect(r.version).toBe('1.0.3')
  expect(changesSince(r, '1.0.0').map((c) => [c.version, c.notes])).toEqual([['1.0.3', 'third'], ['1.0.2', 'two'], ['1.0.1', 'one']])
  expect(changesSince(r, '1.0.2')).toHaveLength(1); expect(changesSince(r, '1.0.2')[0]!.at).toBe(Date.parse('2027-01-03T00:00:00Z'))
})
