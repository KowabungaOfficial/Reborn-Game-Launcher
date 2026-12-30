/**
 * Battery levels that Windows doesn't know: PlayStation and Switch controllers put them in their own input reports.
 * Byte positions are those of the Linux drivers hid-playstation.c and hid-nintendo.c, minus the report number in front.
 */
export interface PadModel { vendor: number; product: number; name: string; family: 'dualsense' | 'dualshock4' | 'switch' }
const SONY = 0x054c, NINTENDO = 0x057e
export const PADS: PadModel[] = [
  { vendor: SONY, product: 0x0ce6, name: 'DualSense', family: 'dualsense' }, { vendor: SONY, product: 0x0df2, name: 'DualSense Edge', family: 'dualsense' },
  { vendor: SONY, product: 0x05c4, name: 'DualShock 4', family: 'dualshock4' }, { vendor: SONY, product: 0x09cc, name: 'DualShock 4', family: 'dualshock4' }, { vendor: SONY, product: 0x0ba0, name: 'DualShock 4', family: 'dualshock4' },
  { vendor: NINTENDO, product: 0x2009, name: 'Switch Pro Controller', family: 'switch' }, { vendor: NINTENDO, product: 0x2006, name: 'Joy-Con (L)', family: 'switch' }, { vendor: NINTENDO, product: 0x2007, name: 'Joy-Con (R)', family: 'switch' },
  { vendor: NINTENDO, product: 0x200e, name: 'Joy-Con grip', family: 'switch' }, { vendor: NINTENDO, product: 0x2017, name: 'Super NES Controller', family: 'switch' }, { vendor: NINTENDO, product: 0x2019, name: 'Nintendo 64 Controller', family: 'switch' }, { vendor: NINTENDO, product: 0x201e, name: 'Mega Drive Controller', family: 'switch' },
]
export const padModel = (vendor: number, product: number) => PADS.find((p) => p.vendor === vendor && p.product === product)

export interface Charge { percent: number; charging: boolean; rough?: boolean }

/** null: this report doesn't hold the battery. */
export function padCharge(family: PadModel['family'], report: number, d: Uint8Array): Charge | null {
  if (family === 'dualsense') {
    // Wired: report 0x01 with 63 bytes. Bluetooth: 0x31, one byte later. The short Bluetooth report 0x01 has no battery.
    const at = report === 0x31 ? 53 : report === 0x01 && d.length >= 63 ? 52 : -1
    if (at < 0 || d.length <= at) return null
    const level = d[at]! & 15, state = d[at]! >> 4
    if (state === 2) return { percent: 100, charging: true }
    if (state > 1) return null
    return { percent: Math.min(100, level * 10 + 5), charging: state === 1 }
  }
  if (family === 'dualshock4') {
    const at = report === 0x11 ? 31 : report === 0x01 && d.length >= 63 ? 29 : -1
    if (at < 0 || d.length <= at) return null
    const level = d[at]! & 15, cable = !!(d[at]! & 16)
    if (cable && level > 11) return null
    return { percent: level >= 10 ? 100 : level * 10 + 5, charging: cable }
  }
  // Switch: full reports and answers to commands. Five steps only.
  if (![0x21, 0x30, 0x31].includes(report) || d.length < 2) return null
  return { percent: [5, 15, 40, 70, 100][Math.min(4, d[1]! >> 5)]!, charging: !!(d[1]! & 16), rough: true }
}
/** Asks a Switch controller who it is. The answer carries the battery and changes nothing on the controller. */
export const SWITCH_ASK = { report: 0x01, data: Uint8Array.of(0, 0x00, 0x01, 0x40, 0x40, 0x00, 0x01, 0x40, 0x40, 0x02) }
/** Reading this makes a PlayStation controller send full reports over Bluetooth, until it is turned off. */
export const PLAYSTATION_FULL = 0x05
