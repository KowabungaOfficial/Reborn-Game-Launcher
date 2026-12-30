// Reads every controller with SDL3, in a process of its own: a controller's driver that hangs or fails can't touch the launcher.
import { createRequire } from 'node:module'
import { faceOf, kindOf, type FromPads, type PadHome, type PadInfo, type PadMode, type PadState, type RawState, type ToPads } from '../shared/pad'

const port = (process as unknown as { parentPort: { on(e: 'message', f: (m: { data: ToPads }) => void): void; postMessage(m: FromPads): void } }).parentPort
const [koffiFile, sdlFile, listFile, home] = process.argv.slice(2) as [string, string, string, PadHome]
const WIN = process.platform === 'win32', GAMEPAD = 0x2000
type Ptr = object | null

function load() {
  const koffi = createRequire(__filename)(koffiFile), lib = koffi.load(sdlFile)
  koffi.struct('SDL_GUID', { data: koffi.array('uint8_t', 16) })
  const f = (s: string) => lib.func(s)
  return {
    koffi,
    hint: f('bool SDL_SetHint(const char *name, const char *value)'), init: f('bool SDL_InitSubSystem(uint32_t flags)'), quit: f('void SDL_Quit()'), error: f('const char *SDL_GetError()'), version: f('int SDL_GetVersion()'),
    padEvents: f('void SDL_SetGamepadEventsEnabled(bool on)'), stickEvents: f('void SDL_SetJoystickEventsEnabled(bool on)'), update: f('void SDL_UpdateGamepads()'), flush: f('void SDL_FlushEvents(uint32_t from, uint32_t to)'),
    all: f('uint32_t *SDL_GetJoysticks(_Out_ int *count)'), free: f('void SDL_free(void *p)'), isPad: f('bool SDL_IsGamepad(uint32_t id)'), open: f('void *SDL_OpenGamepad(uint32_t id)'), close: f('void SDL_CloseGamepad(void *pad)'), connected: f('bool SDL_GamepadConnected(void *pad)'),
    name: f('const char *SDL_GetGamepadName(void *pad)'), type: f('int SDL_GetRealGamepadType(void *pad)'), vendor: f('uint16_t SDL_GetGamepadVendor(void *pad)'), product: f('uint16_t SDL_GetGamepadProduct(void *pad)'), label: f('int SDL_GetGamepadButtonLabel(void *pad, int button)'),
    button: f('bool SDL_GetGamepadButton(void *pad, int button)'), axis: f('int16_t SDL_GetGamepadAxis(void *pad, int axis)'), power: f('int SDL_GetGamepadPowerInfo(void *pad, _Out_ int *percent)'), link: f('int SDL_GetGamepadConnectionState(void *pad)'), rumble: f('bool SDL_RumbleGamepad(void *pad, uint16_t low, uint16_t high, uint32_t ms)'),
    guid: f('SDL_GUID SDL_GetJoystickGUIDForID(uint32_t id)'), nameOf: f('const char *SDL_GetJoystickNameForID(uint32_t id)'), vendorOf: f('uint16_t SDL_GetJoystickVendorForID(uint32_t id)'), productOf: f('uint16_t SDL_GetJoystickProductForID(uint32_t id)'), typeOf: f('int SDL_GetJoystickTypeForID(uint32_t id)'),
    addFile: f('int SDL_AddGamepadMappingsFromFile(const char *file)'), add: f('int SDL_AddGamepadMapping(const char *line)'),
    stick: f('void *SDL_OpenJoystick(uint32_t id)'), stickClose: f('void SDL_CloseJoystick(void *stick)'), nButtons: f('int SDL_GetNumJoystickButtons(void *stick)'), nAxes: f('int SDL_GetNumJoystickAxes(void *stick)'), nHats: f('int SDL_GetNumJoystickHats(void *stick)'),
    stickButton: f('bool SDL_GetJoystickButton(void *stick, int n)'), stickAxis: f('int16_t SDL_GetJoystickAxis(void *stick, int n)'), stickHat: f('uint8_t SDL_GetJoystickHat(void *stick, int n)'),
  }
}

let sdl: ReturnType<typeof load>
let mode: PadMode = 'off', full = true, steam = false, maps: string[] = [], running = false
let timer: NodeJS.Timeout | undefined, looked = 0, asked = 0
const open = new Map<number, { pad: Ptr; info: PadInfo; last: string }>(), strange = new Map<number, PadInfo>()
let learn: { id: number; stick: Ptr; last: string } | undefined
let told = ''

function hints() {
  const watch = mode === 'watch', h = (name: string, value: string) => sdl.hint(`SDL_${name}`, value), on = (v: boolean) => (v ? '1' : '0')
  // The launcher itself decides when controllers count. This process has no window that could be in front.
  h('JOYSTICK_ALLOW_BACKGROUND_EVENTS', '1')
  h('NO_SIGNAL_HANDLERS', '1')
  h('JOYSTICK_ENHANCED_REPORTS', on(full && !watch))
  // Colors and lights on the controller stay as they are.
  for (const n of ['PS5_PLAYER_LED', 'SWITCH_HOME_LED', 'JOYCON_HOME_LED', 'SWITCH_PLAYER_LED', 'XBOX_ONE_HOME_LED', 'XBOX_360_PLAYER_LED']) h(`JOYSTICK_HIDAPI_${n}`, '0')
  // Steam reads its own controllers, and turns them into mouse and keys outside of games. Both at once would press everything twice.
  h('JOYSTICK_HIDAPI_STEAM', on(!steam && !watch)); h('JOYSTICK_HIDAPI_STEAMDECK', on(!steam && !watch))
  h('JOYSTICK_HIDAPI_WII', on(!watch))
  if (WIN) h('JOYSTICK_HIDAPI_PS3_SIXAXIS_DRIVER', on(!watch))
  // While a game runs, only look at what can be read without telling the controller anything.
  h('JOYSTICK_DIRECTINPUT', on(!watch))
  for (const n of ['SWITCH', 'JOY_CONS', 'SWITCH2', 'GAMECUBE', 'NINTENDO_CLASSIC', 'LUNA', 'STADIA', 'SHIELD', 'STEAM_HORI', 'LG4FF', '8BITDO', 'SINPUT', 'ZUIKI', 'FLYDIGI']) h(`JOYSTICK_HIDAPI_${n}`, on(!watch))
}

function start() {
  if (running || mode === 'off') return
  hints()
  if (!sdl.init(GAMEPAD)) return port.postMessage({ error: sdl.error() || 'SDL did not start' })
  running = true
  sdl.padEvents(false); sdl.stickEvents(false)
  sdl.addFile(listFile)
  for (const m of maps) sdl.add(m)
  looked = 0
  loop()
}
function stop() {
  clearTimeout(timer); timer = undefined
  if (!running) return
  endLearn()
  for (const { pad } of open.values()) sdl.close(pad)
  open.clear(); strange.clear()
  sdl.quit(); running = false
}
/** After a change of the options, which SDL only reads at its start. */
function again() { stop(); start(); if (!running) tell() }

const guidOf = (id: number) => Buffer.from(sdl.guid(id).data).toString('hex')
function battery(pad: Ptr): PadInfo['battery'] {
  const p = [0], state = sdl.power(pad, p) as number
  return p[0]! < 0 || state <= 0 || state === 2 ? undefined : { percent: Math.min(100, p[0]!), charging: state >= 3 }
}
function look() {
  const n = [0], at = sdl.all(n)
  const ids: number[] = at && n[0] ? [...(sdl.koffi.decode(at, sdl.koffi.array('uint32_t', n[0]!)) as number[] | Uint32Array)] : []
  if (at) sdl.free(at)
  for (const [id, o] of open) if (!ids.includes(id) || !sdl.connected(o.pad)) { sdl.close(o.pad); open.delete(id) }
  for (const id of strange.keys()) if (!ids.includes(id) || sdl.isPad(id)) strange.delete(id)
  for (const id of ids) {
    if (open.has(id) || strange.has(id) || learn?.id === id) continue
    const guid = guidOf(id), own = maps.some((m) => m.startsWith(guid)) || undefined
    if (sdl.isPad(id)) {
      const pad = sdl.open(id) as Ptr
      if (!pad) continue
      const name = (sdl.name(pad) as string | null) ?? 'Controller', vendor = sdl.vendor(pad) as number, product = sdl.product(pad) as number
      open.set(id, { pad, last: '', info: { id, name, guid, vendor, product, own, known: true, kind: kindOf(sdl.type(pad), vendor, product, name, home), face: [0, 1, 2, 3].map((b) => (own && sdl.type(pad) < 2 ? '' : faceOf(sdl.label(pad, b)))) as PadInfo['face'], battery: battery(pad), wireless: sdl.link(pad) === 2 || undefined } })
    } else if ([0, 1, 3, 5, 8].includes(sdl.typeOf(id))) {
      // Steering wheels, flight sticks, guitars and the like aren't for menus.
      strange.set(id, { id, name: (sdl.nameOf(id) as string | null) ?? 'Controller', guid, vendor: sdl.vendorOf(id), product: sdl.productOf(id), known: false, kind: 'other', face: ['', '', '', ''] })
    }
  }
}
function tell() {
  const list = [...[...open.values()].map((o) => o.info), ...strange.values()], text = JSON.stringify(list)
  if (text === told) return
  told = text
  port.postMessage({ list })
}

const part = (v: number) => Math.round((v / 32767) * 1000) / 1000
function read() {
  for (const [id, o] of open) {
    let buttons = 0
    for (let b = 0; b < 15; b++) if (sdl.button(o.pad, b)) buttons |= 1 << b
    const a = [0, 1, 2, 3, 4, 5].map((n) => part(sdl.axis(o.pad, n)))
    // A stick that isn't held trembles a little all the time.
    const state = [id, buttons, ...a.map((v) => (Math.abs(v) < .08 ? 0 : v))] as unknown as PadState, text = state.join()
    if (text === o.last) continue
    o.last = text
    port.postMessage({ state })
  }
  if (learn) {
    const s = learn.stick, many = (n: number) => Array.from({ length: Math.min(128, Math.max(0, n)) }, (_, i) => i)
    const raw: RawState = { id: learn.id, buttons: many(sdl.nButtons(s)).map((i) => sdl.stickButton(s, i)), axes: many(sdl.nAxes(s)).map((i) => part(sdl.stickAxis(s, i))), hats: many(sdl.nHats(s)).map((i) => sdl.stickHat(s, i)) }, text = JSON.stringify(raw)
    if (text !== learn.last) { learn.last = text; port.postMessage({ raw }) }
  }
}
function loop() {
  timer = undefined
  if (!running) return
  try { step() } catch (e) { port.postMessage({ error: String(e) }) }
  timer = setTimeout(loop, !open.size && !learn ? 300 : mode === 'watch' ? 60 : 7)
}
function step() {
  sdl.update()
  const now = Date.now()
  if (now - looked > 300) {
    looked = now
    look(); sdl.flush(0x600, 0x6ff)
    if (now - asked > 15_000) { asked = now; for (const o of open.values()) o.info.battery = battery(o.pad) }
    tell()
  }
  read()
}
function endLearn() { if (learn) sdl.stickClose(learn.stick); learn = undefined }

function act(m: ToPads) {
  if (m.do === 'mode') {
    const same = m.mode === mode && m.full === full && m.steam === steam
    if (same && running === (mode !== 'off')) return
    mode = m.mode; full = m.full; steam = m.steam
    if (mode === 'off') return stop()
    again()
  } else if (m.do === 'maps') {
    if (JSON.stringify(m.maps) === JSON.stringify(maps)) return
    maps = m.maps
    if (running) again()
  } else if (m.do === 'learn') {
    endLearn()
    if (m.id === undefined || !running) return
    const o = open.get(m.id)
    if (o) { sdl.close(o.pad); open.delete(m.id) }
    const stick = sdl.stick(m.id) as Ptr
    if (stick) learn = { id: m.id, stick, last: '' }
  } else if (m.do === 'rumble') { const o = open.get(m.id); if (o) sdl.rumble(o.pad, 0x6000, 0xa000, 350) }
}

try {
  sdl = load()
  const v = sdl.version() as number
  port.on('message', (e) => { try { act(e.data) } catch (x) { port.postMessage({ error: String(x) }) } })
  port.postMessage({ ready: `${Math.floor(v / 1e6)}.${Math.floor(v / 1000) % 1000}.${v % 1000}` })
} catch (e) { port.postMessage({ error: String(e) }) }
