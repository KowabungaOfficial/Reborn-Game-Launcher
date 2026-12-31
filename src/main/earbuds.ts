import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { BatteryPart, BatteryView } from '../shared/types'
import { cleanEnv, run } from './env'
import { isFile } from './fsx'
import type { Node } from './batteries'

/** Batteries of earbuds and headsets beyond the one number that the system knows: left, right, case, and headsets with a USB receiver. */

/** Earbuds or headphones that are connected over Bluetooth. */
export interface Bud { /** The same as in the list of batteries. */ id: string; name: string; address: string; /** Apple's number for AirPods and Beats. */ apple?: number; /** They have Google's Fast Pair. */ fast?: boolean; /** What the system says. */ percent?: number }
/** One line of rgl-batteries. -1: not known. */
interface Line { how: 'near' | 'aap' | 'fast'; model: number; rssi: number; l: number; r: number; c: number; s: number; lc: number; rc: number; cc: number; sc: number }

const FAST = 'df21fe2c-2515-4fdb-8886-f12c4d67927c'
const spelled = (hex: string) => hex.toUpperCase().match(/../g)!.join(':')
/** iPhones and Macs come from Apple too. Everything for the ears has a number that starts with 0x20. */
const forEars = (n: number) => (n & 0xff00) === 0x2000

export function budsOnWindows(nodes: Node[]): Bud[] {
  const groups = new Map<string, Node[]>()
  for (const n of nodes) if (n.container && /^BTH/i.test(n.id)) groups.set(n.container, [...(groups.get(n.container) ?? []), n])
  return [...groups].flatMap(([id, g]) => {
    const main = g.find((n) => /^BTHENUM\\DEV_[0-9A-F]{12}/i.test(n.id))
    if (!main || !g.some((n) => n.connected)) return []
    const all = g.map((n) => n.id).join('\n'), apple = Number.parseInt(/_VID&0001004C_PID&([0-9A-F]{4})/i.exec(all)?.[1] ?? '', 16), fast = all.toLowerCase().includes(FAST)
    if (!fast && !forEars(apple)) return []
    return [{ id, name: main.name ?? 'Bluetooth headphones', address: spelled(/DEV_([0-9A-F]{12})/i.exec(main.id)![1]!), apple: forEars(apple) ? apple : undefined, fast: fast || undefined }]
  })
}
/** The answer of BlueZ to GetManagedObjects, as busctl writes it. */
export function budsOnLinux(json: string): Bud[] {
  const all = (JSON.parse(json).data?.[0] ?? {}) as Record<string, Record<string, Record<string, { data: any }>>>
  return Object.values(all).flatMap((o) => {
    const d = o['org.bluez.Device1']
    if (!d?.Connected?.data) return []
    const apple = Number.parseInt(/v004Cp([0-9A-F]{4})/i.exec(String(d.Modalias?.data ?? ''))?.[1] ?? '', 16), fast = (d.UUIDs?.data as string[] | undefined)?.some((u) => u.toLowerCase() === FAST)
    if (!fast && !forEars(apple)) return []
    return [{ id: String(d.Address?.data), name: String(d.Alias?.data ?? d.Name?.data ?? 'Bluetooth headphones'), address: String(d.Address?.data), apple: forEars(apple) ? apple : undefined, fast: fast || undefined, percent: o['org.bluez.Battery1']?.Percentage?.data }]
  })
}

interface Ear { bud: Bud; now?: { parts: BatteryPart[]; at: number; rssi: number }; child?: ChildProcess; tries: number; next: number }
/** How long a part stays that isn't told any more, such as the case after the earbuds left it. */
const STAYS = 15 * 60_000

export class Earbuds {
  private ears = new Map<string, Ear>()
  private near: { child: ChildProcess; end: NodeJS.Timeout } | undefined
  private listened = 0
  constructor(private o: { linux: boolean; exe: string; changed(): void }) {}

  /** Called now and then with what is connected. */
  see(list: Bud[]) {
    for (const [id, e] of this.ears) if (!list.some((b) => b.id === id)) { this.stop(e.child); this.ears.delete(id) }
    for (const bud of list) {
      const e = this.ears.get(bud.id) ?? { bud, tries: 0, next: 0 }
      e.bud = bud
      this.ears.set(bud.id, e)
      // AirPods on Linux, and Fast Pair everywhere: one connection that stays, and they speak up when something changes.
      const how = bud.apple ? (this.o.linux ? 'aap' : undefined) : bud.fast ? 'fast' : undefined
      if (how && !e.child && e.tries < 6 && Date.now() >= e.next) this.connect(e, how)
    }
    // On Windows, AirPods are only heard when they tell everybody. A few seconds of listening now and then are enough, and easier on Bluetooth.
    if (!this.o.linux && list.some((b) => b.apple) && !this.near && Date.now() - this.listened > (this.missing() ? 40_000 : 170_000)) this.listen()
  }
  private missing() { return [...this.ears.values()].some((e) => e.bud.apple && !e.now) }

  private start(args: string[], line: (l: Line) => void, gone: (code: number | null) => void): ChildProcess {
    const p = spawn(this.o.exe, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env: cleanEnv() })
    let rest = ''
    p.stdout!.on('data', (d) => { const all = (rest + d).split('\n'); rest = all.pop()!.slice(-2000); for (const l of all) { let x: Line; try { x = JSON.parse(l) } catch { continue } if (x?.how) line(x) } })
    p.stdin!.on('error', () => {})
    let over = false
    const end = (code: number | null) => { if (!over) { over = true; gone(code) } }
    p.once('error', () => end(-1))
    p.once('exit', end)
    return p
  }
  private stop(p?: ChildProcess) { p?.stdin?.end(); if (p) setTimeout(() => { if (p.exitCode === null) p.kill() }, 1500).unref() }
  private connect(e: Ear, how: 'aap' | 'fast') {
    e.tries++
    // 4: they don't have it after all. Otherwise somebody else may be holding the line, or they just went out of reach.
    e.child = this.start([how, e.bud.address], (l) => { e.tries = 1; this.told(e, l) }, (code) => { e.child = undefined; e.next = Date.now() + 90_000 * e.tries; if (code === 4 || code === -1) e.tries = 99 })
  }
  private listen() {
    this.listened = Date.now()
    const child = this.start(['near'], (l) => {
      // Somebody else's can be around too. The closest pair of the right model it is.
      const mine = [...this.ears.values()].filter((e) => e.bud.apple === l.model)
      for (const e of mine) if (l.rssi > -80 && (!e.now || Date.now() - e.now.at > 10_000 || l.rssi >= e.now.rssi - 6)) this.told(e, l)
    }, () => { if (this.near?.child === child) { clearTimeout(this.near.end); this.near = undefined } })
    const end = setTimeout(() => this.stop(child), 9000)
    end.unref()
    this.near = { child, end }
  }

  private told(e: Ear, l: Line) {
    const parts: BatteryPart[] = l.s >= 0 ? [{ percent: l.s, charging: !!l.sc || undefined, at: Date.now() }] : ([['left', l.l, l.lc], ['right', l.r, l.rc], ['case', l.c, l.cc]] as const).flatMap(([part, percent, on]): BatteryPart[] => {
      if (percent >= 0) return [{ part, percent, charging: !!on || undefined, at: Date.now() }]
      const old = e.now?.parts.find((p) => p.part === part)
      return old && Date.now() - old.at! < STAYS ? [{ ...old, charging: undefined }] : []
    })
    const plain = (p?: BatteryPart[]) => JSON.stringify(p?.map(({ at: _, ...x }) => x)), was = plain(e.now?.parts)
    e.now = { parts, at: Date.now(), rssi: l.rssi }
    if (was !== plain(parts)) this.o.changed()
  }

  /** Puts what they said into the list, and adds those that the system has no number for. */
  into(list: BatteryView[]): BatteryView[] {
    const out = [...list]
    for (const { bud, now } of this.ears.values()) {
      const i = out.findIndex((b) => b.id.toLowerCase() === bud.id.toLowerCase()), parts = now?.parts.map(({ at: _, ...p }) => p) ?? []
      const ears = parts.filter((p) => p.part !== 'case'), used = ears.filter((p) => !p.charging)
      // The emptier one of those in use says how long it lasts.
      const low = (used.length ? used : ears.length ? ears : parts).reduce<BatteryPart | undefined>((a, p) => (!a || p.percent < a.percent ? p : a), undefined)
      if (!low) { if (i < 0 && bud.percent !== undefined) out.push({ id: bud.id, name: bud.name, kind: 'headphones', percent: bud.percent }); continue }
      const view: BatteryView = { id: bud.id, name: i < 0 ? bud.name : out[i]!.name, kind: bud.apple === 0x201a ? 'speaker' : 'headphones', percent: low.percent, charging: (!used.length && low.charging) || undefined, parts: parts.length > 1 ? parts : undefined }
      if (i < 0) out.push(view); else out[i] = view
    }
    return out
  }
  close() { for (const e of this.ears.values()) this.stop(e.child); this.stop(this.near?.child); this.ears.clear() }
}

// ------------------------------------------------------------ headsets with a USB receiver

/** HeadsetControl knows how to ask them. It is a program of its own, and people get it from the settings or have it already. */
export const HEADSETS = {
  version: '4.4.0', page: 'https://github.com/Sapd/HeadsetControl',
  win32: { url: 'https://github.com/Sapd/HeadsetControl/releases/download/4.4.0/headsetcontrol-windows-x86_64.exe', sha256: '7655c4f43206a7e53891e86134d5f5b54009c00ec98fd6d6d7095ed218399c96' },
  linux: { url: 'https://github.com/Sapd/HeadsetControl/releases/download/4.4.0/headsetcontrol-x86_64.AppImage', sha256: 'ccdeb07090d2b6c91e1ddbe29e1c955e2e8be49cf7e7c475b97f8ec6aead4470' },
}
/** What it answers to `-b -o json`. */
export function parseHeadsets(text: string): BatteryView[] {
  let all: any
  try { all = JSON.parse(text) } catch { return [] }
  return (Array.isArray(all?.devices) ? all.devices : []).flatMap((d: any) => {
    const b = d?.battery, percent = Number(b?.level)
    if (!b || !/AVAILABLE$|CHARGING$/.test(b.status) || b.status === 'BATTERY_UNAVAILABLE' || !(percent >= 0 && percent <= 100)) return []
    return [{ id: `usb${d.id_vendor}:${d.id_product}`, name: String(d.product || d.device || 'Headset').slice(0, 80), kind: 'headphones' as const, percent: Math.round(percent), charging: b.status === 'BATTERY_CHARGING' || undefined }]
  })
}
/** Linux reads some of these headsets itself, under a slightly different name. */
export const sameThing = (a: string, b: string) => {
  const [x, y] = [a, b].map((s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()) as [string, string]
  if (x.includes(y) || y.includes(x)) return true
  const models = (s: string) => s.split(' ').filter((w) => /\d/.test(w) && w.length > 1)
  return models(x).some((w) => models(y).includes(w))
}

export class Headsets {
  constructor(private o: { linux: boolean; dir: string }) {}
  private get own() { return this.o.linux ? path.join(this.o.dir, 'squashfs-root', 'usr', 'bin', 'headsetcontrol') : path.join(this.o.dir, 'headsetcontrol.exe') }
  /** The program, if there is one: from the settings, or installed on the system. */
  async program(): Promise<string | null> {
    if (await isFile(this.own)) return this.own
    for (const d of (process.env.PATH ?? '').split(path.delimiter)) { const f = path.join(d, this.o.linux ? 'headsetcontrol' : 'headsetcontrol.exe'); if (d && (await isFile(f))) return f }
    return null
  }
  async read(): Promise<BatteryView[]> {
    const p = await this.program()
    return p ? parseHeadsets(await run(p, ['-b', '-o', 'json'], 12_000).catch(() => '')) : []
  }
  async get(fetcher: (u: string, i?: any) => Promise<Response>, check: (b: Buffer, sha: string) => void) {
    const { url, sha256 } = HEADSETS[this.o.linux ? 'linux' : 'win32'], r = await fetcher(url, { signal: AbortSignal.timeout(120_000) })
    if (!r.ok) throw new Error('HeadsetControl can’t be downloaded right now.')
    const b = Buffer.from(await r.arrayBuffer())
    check(b, sha256)
    await fs.rm(this.o.dir, { recursive: true, force: true })
    await fs.mkdir(this.o.dir, { recursive: true })
    const f = path.join(this.o.dir, this.o.linux ? 'headsetcontrol.AppImage' : 'headsetcontrol.exe')
    await fs.writeFile(f, b, { mode: 0o755 })
    // Unpacked, because not every system can start such a file directly.
    if (this.o.linux) { await new Promise<void>((ok, no) => { const p = spawn(f, ['--appimage-extract'], { cwd: this.o.dir, stdio: 'ignore', env: cleanEnv() }); p.once('error', no); p.once('exit', (c) => (c ? no(new Error('HeadsetControl could not be unpacked.')) : ok())) }); await fs.rm(f, { force: true }) }
  }
  async remove() { await fs.rm(this.o.dir, { recursive: true, force: true }) }
}
