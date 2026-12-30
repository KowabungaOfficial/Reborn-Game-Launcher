import path from 'node:path'
import { utilityProcess, type UtilityProcess } from 'electron'
import type { FromPads, PadHome, PadInfo, PadMode, PadState, RawState, ToPads } from '../shared/pad'

export interface PadsHost {
  koffi: string
  sdl: string
  /** The list of controllers that players put together. */
  list: string
  home: PadHome
  /** The controllers changed: another one, one less, a battery. */
  changed(): void
  state(s: PadState): void
  raw(r: RawState): void
}

/** The controllers, read by SDL3 in a process of its own. */
export class Pads {
  list: PadInfo[] = []
  /** SDL's version once it runs. Until then, or if it can't, the window reads controllers in the simpler way of a browser. */
  version?: string
  failed = false
  private child: UtilityProcess | null = null
  private want: Extract<ToPads, { do: 'mode' }> = { do: 'mode', mode: 'off', full: true, steam: false }
  private lines: string[] = []
  private falls: number[] = []
  private over = false
  constructor(private h: PadsHost) {}

  start() {
    if (this.child || this.over || this.failed) return
    const child = utilityProcess.fork(path.join(__dirname, 'pads-worker.cjs'), [this.h.koffi, this.h.sdl, this.h.list, this.h.home], { serviceName: 'Controllers', stdio: 'ignore' })
    this.child = child
    child.on('message', (m: FromPads) => this.got(m))
    child.on('exit', () => {
      if (this.child !== child) return
      this.child = null
      if (this.over) return
      const now = Date.now()
      this.falls = [...this.falls.filter((t) => now - t < 120_000), now]
      this.none()
      // Three times in two minutes: something on this PC doesn't go together with it.
      if (this.falls.length > 2) { this.failed = true; this.version = undefined; this.h.changed() } else setTimeout(() => this.start(), 800)
    })
  }
  stop() { this.over = true; this.child?.kill(); this.child = null }

  mode(mode: PadMode, full: boolean, steam: boolean) { this.want = { do: 'mode', mode, full, steam }; this.send(this.want) }
  get now(): PadMode { return this.want.mode }
  maps(lines: string[]) { this.lines = lines; this.send({ do: 'maps', maps: lines }) }
  learn(id?: number) { this.send({ do: 'learn', id }) }
  rumble(id: number) { this.send({ do: 'rumble', id }) }

  private send(m: ToPads) { this.child?.postMessage(m) }
  private none() { if (this.list.length) { this.list = []; this.h.changed() } }
  private got(m: FromPads) {
    if ('state' in m) this.h.state(m.state)
    else if ('raw' in m) this.h.raw(m.raw)
    else if ('list' in m) { this.list = m.list; this.h.changed() }
    else if ('ready' in m) { this.version = m.ready; this.send({ do: 'maps', maps: this.lines }); this.send(this.want); this.h.changed() }
    else {
      console.error('controllers:', m.error)
      if (!this.version) { this.failed = true; this.over = true; this.child?.kill(); this.h.changed() }
    }
  }
}
