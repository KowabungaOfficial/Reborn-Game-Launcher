import type { Env } from './env'
import type { RegTree } from './reg'

/** What a PC says about itself in its firmware. */
export interface Pc { maker?: string; product?: string; board?: string; family?: string; version?: string; /** 46: its maker told Windows that it is a gaming handheld. */ form?: number }

/** The name of a Windows handheld, or nothing for any other PC. Several only have a number there instead of a name. */
export function handheldOf(p: Pc): string | undefined {
  const maker = p.maker ?? '', product = (p.product ?? '').trim(), all = [product, p.board, p.family, p.version].join(' ')
  const asus = /\bRC7(\d)([A-Z])/.exec(all)
  if (/asus/i.test(maker) && asus) return asus[1] === '1' ? 'ROG Ally' : asus[1] === '2' ? 'ROG Ally X' : asus[2] === 'Y' ? 'ROG Xbox Ally' : 'ROG Xbox Ally X'
  if (/lenovo/i.test(maker)) {
    if (/\b(83N0|83N1)\b|Legion Go 2/i.test(all)) return 'Legion Go 2'
    if (/\b(83L3|83N6|83Q2|83Q3)\b|Legion Go S/i.test(all)) return 'Legion Go S'
    if (/\b83E1\b|Legion Go/i.test(all)) return 'Legion Go'
  }
  if (/micro-?star|msi/i.test(maker) && (/\bclaw\b/i.test(all) || /\bMS-1T\w\w/i.test(p.board ?? ''))) return 'MSI Claw'
  if (/valve/i.test(maker)) return /jupiter|galileo/i.test(all) ? 'Steam Deck' : undefined
  // AYANEO also makes small desktop PCs, called AM and AG with a number.
  if (/aya ?neo|ayadevice/i.test(maker) && !/^(AYANEO )?A[MG]\d/i.test(product)) return /aya ?neo/i.test(product) ? product : `AYANEO ${product}`.trim()
  if (/^gpd/i.test(maker)) { const g = /G16(17|18|19)/.exec(product); if (g) return g[1] === '17' ? 'GPD Win Mini' : g[1] === '19' ? 'GPD Win Max' : 'GPD Win' }
  if (/one-netbook|onexplayer/i.test(maker) && /one ?x ?(player|fly)/i.test(all)) return 'OneXPlayer'
  if (/aokzoe/i.test(maker)) return 'AOKZOE'
  if (/^ayn$/i.test(maker) && /loki/i.test(product)) return 'AYN Loki'
  if (/zotac/i.test(maker) && /\bG[01]A1W\b|zone/i.test(all)) return 'Zotac Zone'
  if (/acer/i.test(maker) && /blaze|F900_PTG|atlas 8/i.test(all)) return 'Acer handheld'
  if (/anbernic/i.test(maker) && /win600/i.test(product)) return 'Win600'
  if (/konkr/i.test(maker)) return product || 'KONKR'
  return p.form === 46 ? 'this handheld' : undefined
}

const BIOS = 'HKLM\\HARDWARE\\DESCRIPTION\\System', OEM = 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'
export async function readPc(env: Env): Promise<Pc> {
  const one = async (key: string) => (await env.reg(key).catch((): RegTree => ({})))[key.replace(/^HKLM/, 'HKEY_LOCAL_MACHINE').toUpperCase()]?.values ?? {}
  const [b, o] = await Promise.all([one(`${BIOS}\\BIOS`), one(`${OEM}\\OEM`)])
  return { maker: b.systemmanufacturer, product: b.systemproductname, board: b.baseboardproduct, family: b.systemfamily, version: b.systemversion, form: o.deviceform ? Number(o.deviceform) : undefined }
}

const BACK = 0x20, LB = 0x100, RB = 0x200
/** LB, RB and View. Windows' own Xbox mode uses View and Menu, and games rarely want these three at once. */
export const COMBO = BACK | LB | RB

/** Times the three buttons: true once, when they have been held long enough. */
export class Combo {
  private since = 0
  private done = false
  constructor(private hold = 500) {}
  see(buttons: number[], now = Date.now()): boolean {
    if (!buttons.some((b) => (b & COMBO) === COMBO)) { this.since = 0; this.done = false; return false }
    this.since ||= now
    if (this.done || now - this.since < this.hold) return false
    return (this.done = true)
  }
}

export interface Desk {
  /** What is pressed on every controller, also while a game is in front. */
  buttons(): number[]
  /** The window in front, as a number that `front` takes. */
  now(): number
  /** Windows only lets the program change the front window that was used last. This makes it this one. */
  nudge(): Promise<void>
  /** Brings a window to the front, and says if that worked. */
  front(window: number): Promise<boolean>
  /** Lets the next program come to the front, also when another one starts it, as Steam does. */
  allow(): void
  /** Where the window in front is, in real pixels. */
  rect(): { x: number; y: number; width: number; height: number } | undefined
  /** Windows' Xbox mode, also called full screen experience: no desktop and no taskbar. */
  xboxMode(): boolean
}
/** Asks Windows itself, without another program. */
export function openDesk(koffiFile: string): Desk {
  const koffi = require(koffiFile), user = koffi.load('user32.dll')
  const now = user.func('intptr_t GetForegroundWindow()'), allow = user.func('int AllowSetForegroundWindow(uint32_t process)'), rect = user.func('int GetWindowRect(intptr_t w, void *rect)'), front = user.func('int SetForegroundWindow(intptr_t w)'), small = user.func('int IsIconic(intptr_t w)'), show = user.func('int ShowWindow(intptr_t w, int how)'), send = user.func('uint32_t SendInput(uint32_t n, void *input, int size)')
  let state: ((i: number, out: Buffer) => number) | undefined, mode: (() => number) | undefined
  for (const dll of ['xinput1_4.dll', 'xinput9_1_0.dll']) try { state ??= koffi.load(dll).func('uint32_t XInputGetState(uint32_t user, void *state)') } catch { /* the next one */ }
  try { mode = koffi.load('api-ms-win-gaming-experience-l1-1-0.dll').func('int IsGamingFullScreenExperienceActive()') } catch { /* an older Windows */ }
  const buf = Buffer.alloc(16), empty = new Map<number, number>()
  // On a thread of their own: the launcher's window gets messages from these, and has to answer them as usual.
  const run = (f: { async(...a: unknown[]): void }, ...a: unknown[]) => new Promise<void>((ok) => f.async(...a, () => ok()))
  const nudge = () => run(send, 1, Buffer.alloc(40), 40) // a mouse movement by nothing
  return {
    buttons() {
      const out: number[] = []
      for (let i = 0; i < 4; i++) {
        // Asking for a controller that isn't there is slow, so that only happens now and then.
        if ((empty.get(i) ?? 0) > Date.now()) continue
        if (state?.(i, buf) === 0) out.push(buf.readUInt16LE(4)); else empty.set(i, Date.now() + 3000)
      }
      return out
    },
    now: () => Number(now()),
    nudge,
    async front(w) {
      if (!w) return false
      await nudge()
      if (small(w)) await run(show, w, 9)
      await run(front, w)
      await new Promise((r) => setTimeout(r, 150))
      return Number(now()) === w
    },
    allow: () => void allow(0xffffffff),
    rect() { const b = Buffer.alloc(16); if (!rect(now(), b)) return undefined; const [x, y, r, d] = [0, 4, 8, 12].map((i) => b.readInt32LE(i)) as [number, number, number, number]; return r > x && d > y ? { x, y, width: r - x, height: d - y } : undefined },
    xboxMode: () => { try { return !!mode?.() } catch { return false } },
  }
}

/** Folders for games on the other drives of a Windows PC, such as an SD card. */
export async function windowsDrives(system: string, there: (p: string) => Promise<boolean>): Promise<string[]> {
  const out: string[] = []
  for (const l of 'DEFGHIJKLMNOPQRSTUVWXYZ') if (l !== system.slice(0, 1).toUpperCase() && (await there(`${l}:\\`))) out.push(`${l}:\\Games`)
  return out
}
