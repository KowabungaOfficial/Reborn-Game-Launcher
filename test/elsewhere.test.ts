import { describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'; import os from 'node:os'; import path from 'node:path'
import { Elsewhere, linuxLook, tooBroad } from '../src/main/elsewhere'
import type { Proc } from '../src/main/play'
import type { Game } from '../src/shared/types'

const lin = { platform: 'linux', home: '/home/me' } as any
const game = (id: string, installDir: string, more: Partial<Game> = {}) => ({ id, source: 'manual', sourceId: id, title: id, installDir, ...more }) as Game
function world(games: Game[], emulators: { key: string; exe: string }[] = []) {
  const w = { procs: [] as Proc[], own: undefined as string | undefined, ended: [] as [string, number][] }
  const e = new Elsewhere({ env: lin, look: async () => w.procs, games: () => games, emulators: () => emulators, own: () => w.own, ended: (x, began) => { w.ended.push(['game' in x ? x.game.id : `emulator ${x.emulator}`, began]) } })
  return Object.assign(w, { e, async rounds(n: number, at = 0) { for (let i = 0; i < n; i++) await e.round(at + i) } })
}

describe('games that were started without the launcher', () => {
  const list = [game('one', '/games/One'), game('two', '/games/One/Two'), game('steam:7', '/steam/common/Seven', { source: 'steam', steamAppId: '7' }), game('wide', '/usr/bin'), game('away', '/games/Away', { missing: true })]
  it('are noticed when they end, once', async () => {
    const w = world(list)
    w.procs = [{ pid: 90001, name: 'one', exe: '/games/One/bin/one', extra: '' }, { pid: 90002, name: 'ls', exe: '/usr/bin/ls', extra: '' }]
    await w.rounds(3, 100); expect(w.e.running).toEqual(['one']); expect(w.ended).toEqual([])
    w.procs = []; await w.rounds(1, 200); expect(w.ended).toEqual([]) // its launcher closed, maybe the game opens now
    w.procs = [{ pid: 90003, name: 'one-x64', exe: '/games/One/one-x64', extra: '' }]; await w.rounds(2, 300)
    w.procs = []; await w.rounds(4, 400); expect(w.ended).toEqual([['one', 100]])
  })
  it('belong to the deepest folder, and Steam and Wine games are known by what started them', async () => {
    const w = world(list)
    w.procs = [
      { pid: 90001, name: 'two', exe: '/games/One/Two/two', extra: '' },
      { pid: 90002, name: 'wine64-preloader', exe: '/proton/wine64-preloader', extra: ['steam:7', 'S:\\common\\Seven\\seven.exe'].join('\0') },
      { pid: 90003, name: 'wine64-preloader', exe: '/proton/wine64-preloader', extra: ['', 'C:\\windows\\system32\\services.exe'].join('\0') },
      { pid: 90004, name: 'x', exe: '/games/Away/x', extra: '' },
    ]
    await w.rounds(1); expect(w.e.running.sort()).toEqual(['steam:7', 'two'])
    const z = world(list); z.procs = [{ pid: 90005, name: 'wine64-preloader', exe: '/proton/wine64-preloader', extra: ['', 'Z:\\games\\One\\one.exe'].join('\0') }]
    await z.rounds(1); expect(z.e.running).toEqual(['one'])
  })
  it('leave alone what the launcher follows itself', async () => {
    const w = world(list); w.own = 'one'
    w.procs = [{ pid: 90001, name: 'one', exe: '/games/One/one', extra: '' }]; await w.rounds(3)
    w.procs = []; await w.rounds(3); expect(w.ended).toEqual([])
  })
  it('can be an emulator, also a flatpak', async () => {
    const w = world(list, [{ key: 'pcsx2', exe: '/apps/pcsx2.AppImage' }, { key: 'dolphin', exe: 'org.DolphinEmu.dolphin-emu' }])
    w.procs = [{ pid: 90001, name: 'pcsx2.AppImage', exe: '/apps/pcsx2.AppImage' }, { pid: 90002, name: 'dolphin-emu', exe: '/app/bin/dolphin-emu', app: 'org.DolphinEmu.dolphin-emu' }]
    await w.rounds(1, 5); w.procs = []; await w.rounds(2, 9); expect(w.ended).toEqual([['emulator pcsx2', 5], ['emulator dolphin', 5]])
  })
  it('never take a folder with everything in it for a game', () => {
    for (const d of ['/', '/usr/bin', '/home/me', '/home', '/usr/games', '/opt', '']) expect(tooBroad(d, lin), d).toBe(true)
    for (const d of ['/opt/game', '/home/me/Games/One', '/usr/share/games/one', '/usr/lib/one']) expect(tooBroad(d, lin), d).toBe(false)
  })
  it.runIf(process.platform === 'linux')('are seen among the real programs of this PC', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rgl-else-')); await fs.copyFile('/bin/sleep', path.join(dir, 'mygame')); await fs.chmod(path.join(dir, 'mygame'), 0o755)
    const ended: string[] = [], e = new Elsewhere({ env: { platform: 'linux', home: os.homedir() } as any, look: linuxLook(), games: () => [game('real', dir)], emulators: () => [], own: () => undefined, ended: (x) => { ended.push('game' in x ? x.game.id : '') } })
    const p = spawn('/bin/sh', ['-c', `sleep .3; exec ${dir}/mygame 30`]); await e.round(); expect(e.running).toEqual([])
    await new Promise((r) => setTimeout(r, 700)); await e.round(); expect(e.running).toEqual(['real'])
    p.kill(); await new Promise((r) => p.once('exit', r)); await e.round(); await e.round(); expect(ended).toEqual(['real'])
    await fs.rm(dir, { recursive: true, force: true })
  })
})
