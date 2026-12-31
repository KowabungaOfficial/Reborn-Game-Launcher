import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { Batteries, fromWindows, kernelBatteries, kindByName, parseUpower, type Node } from '../src/main/batteries'
import { padCharge, padModel } from '../src/shared/pads'
import { kindByName as padKind, live, pressed, setPads } from '../src/renderer/gamepad'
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
    const b = new Batteries({ linux: true, koffi: '', changed: () => { n++ }, wanted: () => false })
    const list = [{ id: 'pc', name: 'This PC', kind: 'pc' as const, percent: 60 }, { id: 'h', name: 'DualSense', kind: 'controller' as const, percent: 75 }]
    b.report(list); b.report(structuredClone(list)); expect(n).toBe(1); expect(b.list.map((x) => x.kind)).toEqual(['controller', 'pc'])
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
