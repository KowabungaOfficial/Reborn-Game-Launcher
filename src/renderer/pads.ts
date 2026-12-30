import type { BatteryView } from '../shared/types'
import { padCharge, padModel, PLAYSTATION_FULL, SWITCH_ASK } from '../shared/pads'
import { api } from './lib'

// WebHID isn't part of TypeScript's own types.
interface Hid { vendorId: number; productId: number; productName: string; opened: boolean; collections: { inputReports?: { reportId: number }[] }[]; open(): Promise<void>; close(): Promise<void>; sendReport(id: number, d: Uint8Array): Promise<void>; receiveFeatureReport(id: number): Promise<DataView>; oninputreport: ((e: { reportId: number; data: DataView }) => void) | null }
const hid = (navigator as any).hid as { getDevices(): Promise<Hid[]>; addEventListener(t: 'connect' | 'disconnect', f: () => void): void; removeEventListener(t: 'connect' | 'disconnect', f: () => void): void } | undefined

async function read(d: Hid, id: string, full: boolean): Promise<BatteryView | null> {
  const m = padModel(d.vendorId, d.productId)
  // One controller can show up as several devices; only the one with input reports counts.
  if (!m || !d.collections.some((c) => c.inputReports?.length)) return null
  try {
    if (!d.opened) await d.open()
    const once = (ms: number) => new Promise<BatteryView | null>((ok) => {
      const t = setTimeout(() => { d.oninputreport = null; ok(null) }, ms)
      d.oninputreport = (e) => {
        const c = padCharge(m.family, e.reportId, new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength))
        if (!c) return
        clearTimeout(t); d.oninputreport = null
        ok({ id, name: d.productName && !/^wireless controller$/i.test(d.productName) ? d.productName : m.name, kind: 'controller', percent: c.percent, charging: c.charging || undefined, rough: c.rough })
      }
    })
    if (m.family === 'switch') { const got = once(900); await d.sendReport(SWITCH_ASK.report, SWITCH_ASK.data as Uint8Array<ArrayBuffer>).catch(() => {}); return await got }
    const got = await once(500)
    if (got || !full) return got
    await d.receiveFeatureReport(PLAYSTATION_FULL)
    return await once(900)
  } catch { return null } finally { await d.close().catch(() => {}) }
}

async function own(): Promise<BatteryView[]> {
  const b = await (navigator as any).getBattery?.().catch(() => null)
  // A desktop PC answers "full and charging".
  return b && !(b.level === 1 && b.charging && b.dischargingTime === Infinity && b.chargingTime === 0) ? [{ id: 'pc', name: 'This PC', kind: 'pc', percent: Math.round(b.level * 100), charging: b.charging || undefined }] : []
}

/** Reads the controllers that only this window can read, now and every minute, and tells the main process. */
export function watchPads(known: () => boolean, full: () => boolean): () => void {
  let live = true, busy = false, soon: number | undefined
  const go = async () => {
    if (busy || !live || document.hidden) return
    busy = true
    const list = await own()
    // Linux and SDL know these controllers already.
    if (hid && !known()) for (const [i, d] of (await hid.getDevices().catch(() => [])).entries()) { const b = await read(d, `hid${d.vendorId}:${d.productId}:${i}`, full()); if (b) list.push(b) }
    busy = false
    if (live) await api.batteryReport(list).catch(() => {})
  }
  const changed = () => { clearTimeout(soon); soon = window.setTimeout(() => { void go(); void api.batteryRefresh().catch(() => {}) }, 2500) }
  void go()
  const t = setInterval(() => void go(), 60_000)
  addEventListener('gamepadconnected', changed); addEventListener('gamepaddisconnected', changed); hid?.addEventListener('connect', changed); hid?.addEventListener('disconnect', changed)
  return () => { live = false; clearInterval(t); clearTimeout(soon); removeEventListener('gamepadconnected', changed); removeEventListener('gamepaddisconnected', changed); hid?.removeEventListener('connect', changed); hid?.removeEventListener('disconnect', changed) }
}
