import fs from 'node:fs/promises'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { exists } from '../src/main/fsx'
import { put, read, tmp } from './helpers'
vi.mock('electron', () => ({ app: {} }))
const { takeOver } = await import('../src/main/takeover')

it('takes over everything from Savepoint and corrects the paths inside', async () => {
  const root = await tmp(), old = path.join(root, 'Savepoint'), now = path.join(root, 'Reborn Game Launcher')
  await put(path.join(old, 'settings.json'), JSON.stringify({ setupDone: true, settings: { cloudFolder: 'Savepoint', gameFolders: ['/games/Savepoint'] } }))
  await put(path.join(old, 'library.json'), JSON.stringify([{ exe: path.join(old, 'prefixes/a/drive_c/Game/game.exe'), winePrefix: path.join(old, 'prefixes/a') }]))
  await put(path.join(old, 'saves/x/1.zip'), 'a save'); await put(path.join(old, 'key.bin'), 'k'); await put(path.join(now, 'Cache/x'), 'left by a first start')
  expect(takeOver(old, now)).toBe(true)
  expect(JSON.parse((await read(path.join(now, 'library.json')))!)).toEqual([{ exe: path.join(now, 'prefixes/a/drive_c/Game/game.exe'), winePrefix: path.join(now, 'prefixes/a') }])
  expect(JSON.parse((await read(path.join(now, 'settings.json')))!).settings).toEqual({ cloudFolder: 'Savepoint', gameFolders: ['/games/Savepoint'] })
  expect(await read(path.join(now, 'saves/x/1.zip'))).toBe('a save'); expect(await read(path.join(now, 'key.bin'))).toBe('k'); expect(await exists(old)).toBe(false)
  expect(takeOver(old, now)).toBe(false)
})
it('leaves an own library alone, and starts empty without Savepoint', async () => {
  const root = await tmp(), old = path.join(root, 'Savepoint'), now = path.join(root, 'new')
  expect(takeOver(old, now)).toBe(false); expect(await fs.readdir(root)).toEqual([])
  await put(path.join(old, 'settings.json'), 'old'); await put(path.join(now, 'settings.json'), 'mine')
  expect(takeOver(old, now)).toBe(false); expect(await read(path.join(now, 'settings.json'))).toBe('mine'); expect(await read(path.join(old, 'settings.json'))).toBe('old')
})
it('corrects Windows paths too', async () => {
  const root = await tmp(), old = path.join(root, 'C:\\Users\\J\\Savepoint'), now = path.join(root, 'C:\\Users\\J\\Reborn Game Launcher')
  await put(path.join(old, 'settings.json'), '{}'); await put(path.join(old, 'sync.json'), JSON.stringify({ p: `${old}\\saves\\1.zip` }))
  takeOver(old, now); expect(JSON.parse((await read(path.join(now, 'sync.json')))!)).toEqual({ p: `${now}\\saves\\1.zip` })
})
