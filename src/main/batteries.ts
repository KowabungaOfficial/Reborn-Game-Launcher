import fs from 'node:fs/promises'
import path from 'node:path'
import type { PadInfo } from '../shared/pad'
import type { BatteryKind, BatteryView } from '../shared/types'
import { budsOnLinux, budsOnWindows, Earbuds, Headsets, sameThing } from './earbuds'
import { run } from './env'

/** Battery levels of wireless devices: controllers, headphones, mice, keyboards, phones and more. */

const NAMES: [BatteryKind, RegExp][] = [
  ['controller', /controller|gamepad|joy-?con|dualsense|dualshock|8bitdo|gamesir|stadia|xbox/i],
  ['keyboard', /keyboard|\bkeys\b|keychron|\bk\d{3}\b|craft/i],
  ['mouse', /mouse|trackball|mx (master|anywhere|ergo|vertical)|\bm\d{3}\b|viper|deathadder|basilisk/i],
  ['watch', /watch|\bband\b|fitbit|garmin/i],
  ['speaker', /speaker|soundlink|sound ?bar|boom|\bflip\b|\bcharge \d|soundcore (mini|motion)|homepod|\bhome\b|stanmore|acton/i],
  ['headphones', /head(phone|set)|ear(bud|phone)|\bbuds?\d*\b|airpods|\bpods\b|beats|wh-|wf-|quietcomfort|\bqc ?\d|arctis|cloud (ii|iii|alpha|mix|flight)|jabra|momentum|freebuds/i],
  ['pen', /\bpen\b|pencil|stylus/i],
  ['phone', /phone|galaxy|pixel \d|oneplus|xperia/i],
]
export const kindByName = (name: string): BatteryKind | undefined => NAMES.find(([, r]) => r.test(name))?.[0]

// ------------------------------------------------------------ Linux

const UPOWER: Record<string, BatteryKind> = {
  'gaming-input': 'controller', mouse: 'mouse', keyboard: 'keyboard', headset: 'headphones', headphones: 'headphones', speakers: 'speaker', phone: 'phone', wearable: 'watch', pen: 'pen', tablet: 'pen', touchpad: 'mouse', 'other-audio': 'headphones',
}
const LEVELS: Record<string, number> = { full: 100, high: 80, normal: 60, low: 20, critical: 5 }

/** `upower --dump`: everything the desktop knows, including Bluetooth headphones. */
export function parseUpower(text: string): BatteryView[] {
  const out: BatteryView[] = []
  for (const block of text.split(/^Device: /m).slice(1)) {
    const v = Object.fromEntries([...block.matchAll(/^\s+([a-z][a-z -]*):[ \t]*(.*)$/gm)].map((m) => [m[1]!, m[2]!.trim()]))
    if (v['power supply'] !== 'no') continue // the computer's own battery and charger
    const type = /^ {2}([a-z][a-z -]*)$/m.exec(block)?.[1]?.replace(/ /g, '-') ?? ''
    if (v.present === 'no' || type === 'line-power') continue
    const rough = /ignored/.test(v.percentage ?? '') || !v.percentage
    const percent = rough ? LEVELS[v['battery-level'] ?? ''] : parseFloat(v.percentage!)
    if (percent === undefined || Number.isNaN(percent)) continue
    const name = v.model || type.replace(/-/g, ' ') || 'Device'
    out.push({ id: v.serial || v['native-path'] || block.split('\n')[0]!, name, kind: UPOWER[type] ?? kindByName(name) ?? 'other', percent: Math.round(percent), rough: rough || undefined, charging: ['charging', 'fully-charged', 'pending-charge'].includes(v.state ?? '') || undefined })
  }
  return out
}

/** Straight from the kernel, for systems without upower. */
export async function kernelBatteries(root = '/sys/class/power_supply'): Promise<BatteryView[]> {
  const out: BatteryView[] = []
  for (const n of await fs.readdir(root).catch(() => [])) {
    const get = async (f: string) => (await fs.readFile(path.join(root, n, f), 'utf8').catch(() => '')).trim()
    if ((await get('scope')) !== 'Device') continue
    const level = await get('capacity'), word = (await get('capacity_level')).toLowerCase()
    const percent = level ? Number(level) : LEVELS[word]
    if (percent === undefined || Number.isNaN(percent)) continue
    const name = (await get('model_name')) || n.replace(/[-_]battery.*$/i, '').replace(/[-_]/g, ' ')
    out.push({ id: (await get('serial_number')) || n, name, kind: kindByName(`${name} ${n}`) ?? 'other', percent, rough: level ? undefined : true, charging: /^(charging|full)$/i.test(await get('status')) || undefined })
  }
  return out
}

// ------------------------------------------------------------ Windows

/** One entry of Windows' device tree. A Bluetooth device is several of them, held together by `container`. */
export interface Node { id: string; container: string; name?: string; battery?: number; connected?: boolean; class?: string; hardware?: string[] }

const KEY = { battery: ['104ea319-6ee2-4701-bd47-8ddbf425bbe5', 2], connected: ['83da6326-97a6-4088-9453-a1923f573b29', 15], container: ['8c7ed206-3f8a-4827-b3ab-ae9e1faefc6c', 2], name: ['a45c254e-df1c-4efd-8020-67d146a850e0', 14], description: ['a45c254e-df1c-4efd-8020-67d146a850e0', 2], class: ['a45c254e-df1c-4efd-8020-67d146a850e0', 9], hardware: ['a45c254e-df1c-4efd-8020-67d146a850e0', 3], compatible: ['a45c254e-df1c-4efd-8020-67d146a850e0', 4] } as const

function guid(s: string): Buffer {
  const h = s.replace(/-/g, ''), b = Buffer.from(h, 'hex')
  return Buffer.concat([Buffer.from(b.subarray(0, 4)).reverse(), Buffer.from(b.subarray(4, 6)).reverse(), Buffer.from(b.subarray(6, 8)).reverse(), b.subarray(8)])
}

export interface Windows { nodes(): Node[]; pads(): { type: number; level: number }[] }

/** Asks Windows itself, through the functions that its own settings use. No extra program is started. */
export function openWindows(koffiFile: string): Windows {
  const koffi = require(koffiFile)
  const cm = koffi.load('cfgmgr32.dll')
  const listSize = cm.func('uint32_t CM_Get_Device_ID_List_SizeW(void *len, void *filter, uint32_t flags)')
  const list = cm.func('uint32_t CM_Get_Device_ID_ListW(void *filter, void *buffer, uint32_t len, uint32_t flags)')
  const locate = cm.func('uint32_t CM_Locate_DevNodeW(void *inst, void *id, uint32_t flags)')
  const property = cm.func('uint32_t CM_Get_DevNode_PropertyW(uint32_t inst, void *key, void *type, void *buffer, void *size, uint32_t flags)')
  const keys = Object.fromEntries(Object.entries(KEY).map(([k, [g, pid]]) => { const b = Buffer.alloc(20); guid(g).copy(b); b.writeUInt32LE(pid, 16); return [k, b] })) as Record<keyof typeof KEY, Buffer>
  const wide = (s: string) => Buffer.from(`${s}\0`, 'utf16le')
  const type = Buffer.alloc(4), size = Buffer.alloc(4), buf = Buffer.alloc(4096)
  const get = (inst: number, k: keyof typeof KEY): Buffer | null => {
    size.writeUInt32LE(buf.length)
    return property(inst, keys[k], type, buf, size, 0) === 0 ? Buffer.from(buf.subarray(0, size.readUInt32LE(0))) : null // a copy: the next call writes over it
  }
  const text = (b: Buffer | null) => b?.toString('utf16le').replace(/\0+$/, '') || undefined
  let pads: ((i: number, dev: number, out: Buffer) => number) | null = null
  try { pads = koffi.load('xinput1_4.dll').func('uint32_t XInputGetBatteryInformation(uint32_t user, uint8_t dev, void *info)') } catch { /* no controller support */ }
  /** Things about a device that never change, so they are asked once. */
  const known = new Map<string, Pick<Node, 'container' | 'class' | 'hardware'>>()
  return {
    nodes() {
      const PRESENT = 0x100, len = Buffer.alloc(4)
      if (listSize(len, null, PRESENT) !== 0) return []
      const all = Buffer.alloc((len.readUInt32LE(0) + 1024) * 2)
      if (list(null, all, all.length / 2, PRESENT) !== 0) return []
      const ids = all.toString('utf16le').split('\0').filter(Boolean)
      const inst = (id: string) => { const b = Buffer.alloc(4); return locate(b, wide(id), 0) === 0 ? b.readUInt32LE(0) : 0 }
      const about = (id: string, i: number) => {
        let k = known.get(id)
        if (!k) {
          const c = get(i, 'container')
          k = { container: c?.length === 16 ? c.toString('hex') : '', class: text(get(i, 'class')), hardware: [...(text(get(i, 'hardware')) ?? '').split('\0'), ...(text(get(i, 'compatible')) ?? '').split('\0')].filter(Boolean) }
          known.set(id, k)
        }
        return k
      }
      const nodes: Node[] = []
      for (const id of ids) {
        if (!/^BTH/i.test(id)) continue
        const i = inst(id)
        if (!i) continue
        const battery = get(i, 'battery')?.[0], c = get(i, 'connected')
        nodes.push({ id, ...about(id, i), name: text(get(i, 'name')) ?? text(get(i, 'description')), battery, connected: c ? c[0] !== 0 : undefined })
      }
      // What kind of device it is shows in the parts that aren't Bluetooth any more, such as its keyboard or its sound card.
      const wanted = new Set(nodes.filter((n) => n.battery !== undefined && n.container).map((n) => n.container))
      if (wanted.size) for (const id of ids) {
        if (/^BTH/i.test(id) || !/^(HID|SWD|USB|XUSB|INTELAUDIO|HDAUDIO)/i.test(id)) continue
        const i = known.has(id) ? 1 : inst(id)
        if (!i) continue
        const k = about(id, i)
        if (wanted.has(k.container)) nodes.push({ id, ...k })
      }
      for (const id of known.keys()) if (!ids.includes(id)) known.delete(id)
      return nodes
    },
    pads() {
      if (!pads) return []
      const out: { type: number; level: number }[] = []
      for (let i = 0; i < 4; i++) { const b = Buffer.alloc(2); if (pads(i, 0, b) === 0) out.push({ type: b[0]!, level: b[1]! }) }
      return out
    },
  }
}

/** Puts the parts of each device together. */
export function fromWindows(nodes: Node[], pads: { type: number; level: number }[]): BatteryView[] {
  const groups = new Map<string, Node[]>()
  for (const n of nodes) { const k = n.container || n.id; groups.set(k, [...(groups.get(k) ?? []), n]) }
  const out: BatteryView[] = []
  for (const [key, g] of groups) {
    const withLevel = g.filter((n) => n.battery !== undefined && n.battery <= 100)
    if (!withLevel.length) continue
    // Windows remembers the last level of a device that is switched off.
    const link = g.map((n) => n.connected).filter((c) => c !== undefined)
    if (link.length && !link.includes(true)) continue
    const main = g.find((n) => /\\DEV_/i.test(n.id) && n.name) ?? withLevel[0]!
    const name = (main.name ?? 'Bluetooth device').replace(/\s+(hands-?free( ag)?( audio)?|avrcp transport|stereo|a2dp.*)$/i, '').trim()
    const has = (c: string) => g.some((n) => n.class?.toLowerCase() === c)
    const game = g.some((n) => n.hardware?.some((h) => /HID_DEVICE_SYSTEM_GAME|UP:0001_U:000[45]\b/i.test(h)) || /&IG_/i.test(n.id))
    const kind = game ? 'controller' : kindByName(name) ?? (has('media') || has('audioendpoint') || g.some((n) => /0000111E|0000110B/i.test(n.id)) ? 'headphones' : has('mouse') ? 'mouse' : has('keyboard') ? 'keyboard' : 'other')
    out.push({ id: key, name, kind, percent: (withLevel.find((n) => /^BTHLE/i.test(n.id)) ?? withLevel[0]!).battery! })
  }
  // Xbox controllers on the wireless adapter only say "empty, low, medium or full". The same controller on Bluetooth is already in the list.
  const WIRELESS = [2, 3]
  const extra = pads.filter((p) => WIRELESS.includes(p.type)).slice(out.filter((b) => /xbox/i.test(b.name)).length)
  extra.forEach((p, i) => out.push({ id: `xinput${i}`, name: 'Xbox controller', kind: 'controller', percent: [5, 25, 60, 100][p.level] ?? 60, rough: true }))
  return out
}

// ------------------------------------------------------------ all together

const XBOX = 0x045e

export class Batteries {
  private system: BatteryView[] = []
  private window: BatteryView[] = []
  private pads: BatteryView[] = []
  private windows: Windows | null | undefined
  private timer: NodeJS.Timeout | undefined
  private usb: BatteryView[] = []
  private usbAt = 0
  /** Exact levels of Xbox controllers, which XInput only has in four steps. */
  private xbox: { vendor: number; percent: number; charging: boolean }[] = []
  private xboxAt = 0
  private ears: Earbuds
  readonly headsets: Headsets
  constructor(private o: { linux: boolean; koffi: string; /** rgl-batteries */ helper: string; /** Where HeadsetControl goes. */ dir: string; changed(): void; wanted(): boolean }) {
    this.ears = new Earbuds({ linux: o.linux, exe: o.helper, changed: o.changed })
    this.headsets = new Headsets({ linux: o.linux, dir: o.dir })
  }

  get list(): BatteryView[] {
    const seen = new Set<string>()
    const rank: BatteryKind[] = ['controller', 'headphones', 'speaker', 'mouse', 'keyboard', 'pen', 'phone', 'watch', 'other', 'pc']
    // Two ways to the same controllers. Linux knows them best itself, and on Windows SDL does.
    const heard = this.ears.into(this.system.filter((b) => b.kind !== 'controller')), system = [...heard, ...this.usb.filter((u) => !heard.some((b) => b.kind === 'headphones' && sameThing(b.name, u.name)))], known = this.system.filter((b) => b.kind === 'controller')
    const controllers = this.o.linux ? (known.length ? known : this.pads) : this.pads.length ? this.pads : known
    return [...controllers, ...system, ...this.window].filter((b) => !seen.has(b.id) && seen.add(b.id)).sort((a, b) => rank.indexOf(a.kind) - rank.indexOf(b.kind) || a.name.localeCompare(b.name)).slice(0, 10)
  }

  /** Levels that only the window can read: controllers through WebHID, and this computer's own battery. */
  report(list: BatteryView[]) { this.keep('window', list) }

  private listed: PadInfo[] = []
  /** What SDL says about the controllers. While a game has them, the last known levels stay. */
  controllers(list: PadInfo[]) {
    if (!list.length) return
    this.listed = list
    const xbox = list.filter((p) => p.vendor === XBOX && p.battery && p.wireless), exact = (p: PadInfo) => (this.xbox.length === xbox.length ? this.xbox[xbox.indexOf(p)] : undefined)
    this.pads = list.filter((p) => p.battery && p.wireless !== undefined).map((p) => { const b = exact(p) ?? p.battery!; return { id: `pad${p.guid}:${p.id}`, name: p.name, kind: 'controller', percent: b.percent, charging: b.charging || undefined } })
  }

  start() {
    clearInterval(this.timer)
    void this.refresh()
    this.timer = setInterval(() => void this.refresh(), 45_000)
    this.timer.unref()
  }

  async refresh() {
    if (!this.o.wanted()) return
    void this.more().catch(() => {})
    this.keep('system', await this.read().catch(() => []))
  }

  get headsetCount() { return this.usb.length }
  /** Nothing is asked any more: the setting was turned off, or the launcher closes. */
  stop() { this.ears.close(); this.usb = []; this.usbAt = 0 }
  /** Things that take a program of their own, so they are asked less often. */
  async more(now = false) {
    if (now || Date.now() - this.usbAt > 170_000) {
      this.usbAt = Date.now()
      const usb = await this.headsets.read()
      if (JSON.stringify(usb) !== JSON.stringify(this.usb)) { this.usb = usb; this.o.changed() }
    }
    if (!this.o.linux && Date.now() - this.xboxAt > 110_000 && this.listed.some((p) => p.vendor === XBOX && p.wireless)) {
      this.xboxAt = Date.now()
      const was = JSON.stringify(this.xbox), all = JSON.parse(await run(this.o.helper, ['pads'], 15_000)).list as typeof this.xbox
      this.xbox = all.filter((p) => p.vendor === XBOX)
      if (JSON.stringify(this.xbox) !== was) { this.controllers(this.listed); this.o.changed() }
    }
  }

  private async read(): Promise<BatteryView[]> {
    if (this.o.linux) {
      void run('busctl', ['--json=short', 'call', 'org.bluez', '/', 'org.freedesktop.DBus.ObjectManager', 'GetManagedObjects'], 5000).then((t) => this.ears.see(budsOnLinux(t))).catch(() => this.ears.see([]))
      const text = await run('upower', ['--dump'], 8000).catch(() => null)
      const list = text === null ? [] : parseUpower(text)
      return list.length ? list : kernelBatteries()
    }
    if (this.windows === undefined) try { this.windows = openWindows(this.o.koffi) } catch { this.windows = null }
    if (!this.windows) return []
    const nodes = this.windows.nodes()
    this.ears.see(budsOnWindows(nodes))
    return fromWindows(nodes, this.windows.pads())
  }

  private keep(which: 'system' | 'window', list: BatteryView[]) {
    if (JSON.stringify(this[which]) === JSON.stringify(list)) return
    this[which] = list
    this.o.changed()
  }
}
