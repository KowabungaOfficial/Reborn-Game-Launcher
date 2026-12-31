import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { run } from '../src/main/env'
import { Batteries, fromWindows, kernelBatteries, kindByName, parseUpower, type Node } from '../src/main/batteries'
import { padCharge, padModel } from '../src/shared/pads'
import { kindByName as padKind, live, pressed, setPads } from '../src/renderer/gamepad'
import { budsOnLinux, budsOnWindows, Earbuds, parseHeadsets, sameThing } from '../src/main/earbuds'
import { put, tmp } from './helpers'

const UPOWER = `Device: /org/freedesktop/UPower/devices/battery_BAT0
  native-path:          BAT0
  power supply:         yes
  battery
    present:             yes
    state:               discharging
    percentage:          71%

Device: /org/freedesktop/UPower/devices/gaming_input_ps_controller_battery_a0oaboa1
  native-path:          ps-controller-battery-a0:ab:a1:00:00:01
  model:                DualSense Wireless Controller
  serial:               a0:ab:a1:00:00:01
  power supply:         no
  updated:              Thu 24 Dec 2026 12:00:00 (10 seconds ago)
  has history:          yes
  has statistics:       no
  gaming-input
    present:             yes
    rechargeable:        yes
    state:               charging
    warning-level:       none
    percentage:          45%
    icon-name:          'battery-good-charging-symbolic'

Device: /org/freedesktop/UPower/devices/headset_dev_AC_80
  native-path:          /org/bluez/hci0/dev_AC_80_0A_00_00_02
  model:                WH-1000XM5
  serial:               AC:80:0A:00:00:02
  power supply:         no
  headset
    warning-level:       none
    percentage:          90%

Device: /org/freedesktop/UPower/devices/mouse_hidpp_battery_0
  native-path:          hidpp_battery_0
  model:                G305
  power supply:         no
  mouse
    present:             yes
    state:               discharging
    battery-level:       low
    percentage:          20% (should be ignored)

Device: /org/freedesktop/UPower/devices/DisplayDevice
  power supply:         yes
  battery
    present:             yes
    percentage:          71%
`

describe('batteries on Linux', () => {
  it('reads what the desktop knows, without the computer’s own battery', () => {
    expect(parseUpower(UPOWER)).toEqual([
      { id: 'a0:ab:a1:00:00:01', name: 'DualSense Wireless Controller', kind: 'controller', percent: 45, charging: true, rough: undefined },
      { id: 'AC:80:0A:00:00:02', name: 'WH-1000XM5', kind: 'headphones', percent: 90, charging: undefined, rough: undefined },
      { id: 'hidpp_battery_0', name: 'G305', kind: 'mouse', percent: 20, rough: true, charging: undefined },
    ])
    expect(parseUpower('')).toEqual([])
  })
  it('falls back to the kernel', async () => {
    const d = await tmp()
    for (const [f, t] of Object.entries({ 'BAT0/capacity': '71', 'BAT0/type': 'Battery', 'nintendo_switch_controller_battery_0/scope': 'Device', 'nintendo_switch_controller_battery_0/capacity_level': 'Normal', 'nintendo_switch_controller_battery_0/status': 'Discharging', 'hid-e4-battery/scope': 'Device', 'hid-e4-battery/capacity': '64', 'hid-e4-battery/model_name': 'MX Master 3', 'hid-e4-battery/status': 'Discharging' })) await put(path.join(d, f), `${t}\n`)
    const l = await kernelBatteries(d)
    expect(l.map((b) => [b.name, b.kind, b.percent, !!b.rough]).sort()).toEqual([['MX Master 3', 'mouse', 64, false], ['nintendo switch controller', 'controller', 60, true]])
  })
})

describe('batteries on Windows', () => {
  const dev = (c: string, id: string, x: Partial<Node>): Node => ({ id, container: c, ...x })
  it('puts the parts of each device together', () => {
    const l = fromWindows([
      dev('1', 'BTHLE\\DEV_F4\\7&1', { name: 'Xbox Wireless Controller', battery: 80, connected: true }), dev('1', 'HID\\{00001812}_VID&02045E&IG_00\\8', { class: 'HIDClass', hardware: ['HID_DEVICE_SYSTEM_GAME'] }),
      dev('2', 'BTHENUM\\DEV_AC\\7&2', { name: 'WH-1000XM5', connected: true }), dev('2', 'BTHENUM\\{0000111E-0000-1000-8000-00805F9B34FB}_VID\\7', { name: 'WH-1000XM5 Hands-Free AG', battery: 70, class: 'System' }),
      dev('3', 'BTHLE\\DEV_E1\\7&3', { name: 'Desk thing', battery: 55, connected: true }), dev('3', 'HID\\x', { class: 'Mouse' }), dev('3', 'HID\\y', { class: 'Keyboard' }),
      dev('4', 'BTHLE\\DEV_AA\\7&4', { name: 'Old headset', battery: 30, connected: false }),
      dev('5', 'BTHENUM\\DEV_BB\\7&5', { name: 'JBL Flip 6', connected: true }), dev('5', 'BTHENUM\\{0000111E}\\7', { battery: 100 }),
      dev('6', 'BTHENUM\\DEV_CC\\7&6', { name: 'No level here', connected: true }),
    ], [])
    expect(l.map((b) => [b.name, b.kind, b.percent])).toEqual([['Xbox Wireless Controller', 'controller', 80], ['WH-1000XM5', 'headphones', 70], ['Desk thing', 'mouse', 55], ['JBL Flip 6', 'speaker', 100]])
  })
  it('adds Xbox controllers on the wireless adapter, but never twice and never wired ones', () => {
    const bt = dev('1', 'BTHLE\\DEV_F4\\7', { name: 'Xbox Wireless Controller', battery: 80, connected: true })
    expect(fromWindows([bt], [{ type: 2, level: 3 }])).toHaveLength(1)
    expect(fromWindows([bt], [{ type: 2, level: 3 }, { type: 3, level: 1 }])).toMatchObject([{ percent: 80 }, { name: 'Xbox controller', percent: 25, rough: true }])
    expect(fromWindows([], [{ type: 1, level: 3 }, { type: 0, level: 0 }])).toEqual([])
  })
  it('knows devices by their names', () => {
    expect(['DualSense Edge', 'Galaxy Buds3 Pro', 'AirPods Pro', 'MX Master 3S', 'Keychron K2', 'Galaxy Watch7', 'Galaxy S25', 'Bose SoundLink Flex', 'Surface Pen', 'Joy-Con (L)', 'Thing'].map(kindByName)).toEqual(['controller', 'headphones', 'headphones', 'mouse', 'keyboard', 'watch', 'phone', 'speaker', 'pen', 'controller', undefined])
  })
})

describe('controllers that tell it themselves', () => {
  const report = (n: number, at: number, v: number) => { const d = new Uint8Array(n); d[at] = v; return d }
  it('reads DualSense, DualShock 4 and Switch', () => {
    expect(padCharge('dualsense', 0x31, report(77, 53, 0x07))).toEqual({ percent: 75, charging: false })
    expect(padCharge('dualsense', 0x31, report(77, 53, 0x13))).toEqual({ percent: 35, charging: true })
    expect(padCharge('dualsense', 0x01, report(63, 52, 0x2a))).toEqual({ percent: 100, charging: true })
    expect(padCharge('dualsense', 0x01, new Uint8Array(9))).toBeNull() // the short Bluetooth report
    expect(padCharge('dualshock4', 0x11, report(77, 31, 0x04))).toEqual({ percent: 45, charging: false })
    expect(padCharge('dualshock4', 0x01, report(63, 29, 0x1b))).toEqual({ percent: 100, charging: true })
    expect(padCharge('dualshock4', 0x01, new Uint8Array(9))).toBeNull()
    expect(padCharge('switch', 0x21, report(48, 1, 0x8e))).toEqual({ percent: 100, charging: false, rough: true })
    expect(padCharge('switch', 0x30, report(48, 1, 0x5e))).toEqual({ percent: 40, charging: true, rough: true })
    expect(padCharge('switch', 0x3f, new Uint8Array(11))).toBeNull()
    expect(padModel(0x054c, 0x0ce6)?.name).toBe('DualSense'); expect(padModel(0x046d, 1)).toBeUndefined()
  })
  it('merges the lists, controllers first, and only speaks up when something changed', () => {
    let n = 0
    const b = new Batteries({ linux: true, koffi: '', helper: '/nowhere', dir: '/nowhere', changed: () => { n++ }, wanted: () => false })
    const list = [{ id: 'pc', name: 'This PC', kind: 'pc' as const, percent: 60 }, { id: 'h', name: 'DualSense', kind: 'controller' as const, percent: 75 }]
    b.report(list); b.report(structuredClone(list)); expect(n).toBe(1); expect(b.list.map((x) => x.kind)).toEqual(['controller', 'pc'])
  })
})

describe('earbuds and headsets', () => {
  const BLUEZ = JSON.stringify({ type: 'a{oa{sa{sv}}}', data: [{
    '/org/bluez/hci0/dev_1': { 'org.bluez.Device1': { Address: { type: 's', data: 'AA:BB:CC:00:00:01' }, Alias: { type: 's', data: 'Joe’s AirPods Pro' }, Connected: { type: 'b', data: true }, Modalias: { type: 's', data: 'bluetooth:v004Cp2027d1234' }, UUIDs: { type: 'as', data: ['0000110b-0000-1000-8000-00805f9b34fb'] } } },
    '/org/bluez/hci0/dev_2': { 'org.bluez.Device1': { Address: { type: 's', data: 'AA:BB:CC:00:00:02' }, Alias: { type: 's', data: 'Pixel Buds Pro' }, Connected: { type: 'b', data: true }, UUIDs: { type: 'as', data: ['df21fe2c-2515-4fdb-8886-f12c4d67927c'] } }, 'org.bluez.Battery1': { Percentage: { type: 'y', data: 70 } } },
    '/org/bluez/hci0/dev_3': { 'org.bluez.Device1': { Address: { type: 's', data: 'AA:BB:CC:00:00:03' }, Alias: { type: 's', data: 'iPhone' }, Connected: { type: 'b', data: true }, Modalias: { type: 's', data: 'bluetooth:v004Cp7109d1234' } } },
    '/org/bluez/hci0/dev_4': { 'org.bluez.Device1': { Address: { type: 's', data: 'AA:BB:CC:00:00:04' }, Alias: { type: 's', data: 'Old AirPods' }, Connected: { type: 'b', data: false }, Modalias: { type: 's', data: 'bluetooth:v004Cp2002d1234' } } },
  }] })
  it('finds connected earbuds, and leaves phones alone', () => {
    expect(budsOnLinux(BLUEZ)).toEqual([{ id: 'AA:BB:CC:00:00:01', name: 'Joe’s AirPods Pro', address: 'AA:BB:CC:00:00:01', apple: 0x2027 }, { id: 'AA:BB:CC:00:00:02', name: 'Pixel Buds Pro', address: 'AA:BB:CC:00:00:02', fast: true, percent: 70 }])
    const n = (id: string, container: string, more = {}): Node => ({ id, container, ...more })
    expect(budsOnWindows([
      n('BTHENUM\\DEV_AABBCC000001\\7&1&0&BLUETOOTHDEVICE_AABBCC000001', 'a', { name: 'AirPods Pro', connected: true }), n('BTHENUM\\{0000110B-0000-1000-8000-00805F9B34FB}_VID&0001004C_PID&2027\\7&1', 'a'),
      n('BTHENUM\\DEV_AABBCC000002\\7&1&0&BLUETOOTHDEVICE_AABBCC000002', 'b', { name: 'Pixel Buds', connected: true }), n('BTHENUM\\{DF21FE2C-2515-4FDB-8886-F12C4D67927C}_LOCALMFG&0000\\7&1', 'b'),
      n('BTHENUM\\DEV_AABBCC000003\\7&1&0&BLUETOOTHDEVICE_AABBCC000003', 'c', { name: 'AirPods Max', connected: false }), n('BTHENUM\\{0000110B-0000-1000-8000-00805F9B34FB}_VID&0001004C_PID&201F\\7&1', 'c'),
    ])).toEqual([{ id: 'a', name: 'AirPods Pro', address: 'AA:BB:CC:00:00:01', apple: 0x2027 }, { id: 'b', name: 'Pixel Buds', address: 'AA:BB:CC:00:00:02', fast: true }])
  })
  it.runIf(process.platform === 'linux')('decodes what they say, with the helper itself', async () => {
    const ask = async (how: string, hex: string) => JSON.parse(await run('native/batteries/bin/linux/rgl-batteries', ['decode', how, hex])), rest = '00'.repeat(16)
    // AirPods Pro 2 from the notes of librepods, and the example of Google's specification.
    expect(await ask('aap', '04000400040003020164020104016301010801110201')).toMatchObject({ l: 99, r: 100, c: 17, s: -1, lc: 1, rc: 0, cc: 0 })
    expect(await ask('fast', '0303000357417F')).toMatchObject({ l: 87, r: 65, c: -1, lc: 0 })
    expect(await ask('fast', '03010003AABBCC03030001E4')).toMatchObject({ s: 100, sc: 1 })
    expect(await ask('near', `0719012720209845010000${rest}`)).toMatchObject({ model: 0x2027, l: 80, r: 90, c: 50, cc: 1, lc: 0 })
    expect(await ask('near', `0719012720009845010000${rest}`)).toMatchObject({ l: 90, r: 80 })
    expect(await ask('near', `1005010203040507190120207506108f010000${rest}`.slice(0, 14) + `0719011f20200610010000${rest}`)).toMatchObject({ model: 0x201f, s: 60, sc: 1, l: -1 })
    expect(await ask('near', '10050102030405')).toBeNull(); expect(await ask('aap', '0400')).toBeNull()
  })
  it.runIf(process.platform === 'linux')('keeps the case, shows the emptier earbud, and picks its own pair', async () => {
    const dir = await tmp(), exe = path.join(dir, 'helper'), said = { how: 'near', c: -1, s: -1, lc: 0, rc: 0, cc: 0, sc: 0 }
    const lines = [{ ...said, model: 0x2027, rssi: -50, l: 80, r: 90, c: 40 }, { ...said, model: 0x2027, rssi: -75, l: 10, r: 10 }, { ...said, model: 0x200e, rssi: -40, l: 20, r: 20 }, { ...said, model: 0x2027, rssi: -49, l: 70, r: 90 }]
    await put(exe, `#!/bin/sh\n${lines.map((l) => `echo '${JSON.stringify(l)}'`).join('\n')}\ncat > /dev/null\n`); await fs.chmod(exe, 0o755)
    let n = 0
    const e = new Earbuds({ linux: false, exe, changed: () => { n++ } })
    e.see([{ id: 'a', name: 'AirPods Pro 3', address: 'AA:BB:CC:00:00:01', apple: 0x2027 }]); for (let i = 0; i < 60 && n < 2; i++) await new Promise((r) => setTimeout(r, 50))
    expect(e.into([{ id: 'A', name: 'AirPods', kind: 'headphones', percent: 50 }])).toEqual([{ id: 'a', name: 'AirPods', kind: 'headphones', percent: 70, charging: undefined, parts: [{ part: 'left', percent: 70 }, { part: 'right', percent: 90 }, { part: 'case', percent: 40 }] }])
    e.see([]); expect(e.into([])).toEqual([]); e.close()
  })
  it('reads HeadsetControl, and knows the same headset from the system', () => {
    const say = (status: string, level: number) => JSON.stringify({ name: 'HeadsetControl', devices: [{ status: 'success', device: 'SteelSeries Arctis Nova 7', product: 'Arctis Nova 7', id_vendor: '0x1038', id_product: '0x2202', battery: { status, level } }] })
    expect(parseHeadsets(say('BATTERY_AVAILABLE', 64))).toEqual([{ id: 'usb0x1038:0x2202', name: 'Arctis Nova 7', kind: 'headphones', percent: 64, charging: undefined }])
    expect(parseHeadsets(say('BATTERY_CHARGING', 20))[0]!.charging).toBe(true); expect(parseHeadsets(say('BATTERY_UNAVAILABLE', -1))).toEqual([]); expect(parseHeadsets('no')).toEqual([])
    expect(sameThing('Logitech G733 Gaming Headset', 'G733')).toBe(true); expect(sameThing('SteelSeries Arctis 7+', 'Cloud III Wireless')).toBe(false)
  })
})

describe('controller input', () => {
  const pad = (on: number[], axes = [0, 0]) => ({ axes, buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: on.includes(i), touched: false, value: on.includes(i) ? 1 : 0 })) })
  it('reads buttons and the stick', () => {
    expect([...pressed(pad([0, 9, 13]))]).toEqual(['a', 'start', 'down'])
    expect([...pressed(pad([], [0.9, 0.6]))]).toEqual(['right']); expect([...pressed(pad([], [0.1, -0.8]))]).toEqual(['up']); expect([...pressed(pad([], [0.3, 0.3]))]).toEqual([])
  })
  it('takes them from the browser when SDL can’t run', () => {
    // Like the real thing, whose parts aren't its own properties.
    class Pad { get id() { return 'DualSense Wireless Controller (Vendor: 054c Product: 0ce6)' } get index() { return 0 } get connected() { return true } get mapping() { return 'standard' } get axes() { return [0, 0, 0, 0] } get buttons() { return pad([0]).buttons } }
    Object.defineProperty(globalThis, 'navigator', { value: { getGamepads: () => [null, new Pad()] }, configurable: true })
    setPads('browser', [])
    expect(live().map((p) => [p.info.kind, p.info.name, ...pressed(p), ...pressed(p, true)])).toEqual([['ps5', 'DualSense Wireless Controller', 'a', 'b']])
  })
  it('knows whose buttons to show', () => {
    expect(['Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)', 'DualSense Wireless Controller (Vendor: 054c Product: 0ce6)', 'Pro Controller (Vendor: 057e Product: 2009)', 'Xbox 360 Controller (XInput STANDARD GAMEPAD)'].map(padKind)).toEqual(['xbox', 'ps5', 'switch', 'xbox'])
  })
})
