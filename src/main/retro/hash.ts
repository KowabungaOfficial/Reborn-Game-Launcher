import fs from 'node:fs'
import path from 'node:path'

/** A file that lies in memory, for games that come in a zip. */
export type Extra = Record<string, Uint8Array>

/**
 * Recognizes a game the way RetroAchievements does it, with RetroAchievements' own code (rahash.wasm).
 * Reads at most 64 MB of a file. Returns nothing when the file isn't a game of that console.
 */
export async function makeHasher(wasm: Uint8Array): Promise<(console: number, file: string, extra?: Extra) => string | null> {
  const files: ({ fd: number; size: number } | { data: Uint8Array; size: number } | null)[] = []
  let memory: WebAssembly.Memory, extra: Extra = {}
  const text = (at: number) => { const m = new Uint8Array(memory.buffer); return Buffer.from(m.subarray(at, m.indexOf(0, at))).toString('utf8') }
  const none = () => 8 // "bad file": the C library's own files are never used
  const js = {
    open(at: number) {
      const p = text(at), data = extra[p]
      if (data) return files.push({ data, size: data.length }) - 1
      try { const fd = fs.openSync(p, 'r'); return files.push({ fd, size: fs.fstatSync(fd).size }) - 1 } catch { return -1 }
    },
    size: (f: number) => files[f]?.size ?? 0,
    read(f: number, at: number, to: number, len: number) {
      const x = files[f]
      if (!x || at < 0 || at >= x.size || len <= 0) return 0
      const out = new Uint8Array(memory.buffer, to, Math.min(len, x.size - at))
      if ('data' in x) { out.set(x.data.subarray(at, at + out.length)); return out.length }
      let n = 0
      while (n < out.length) { const got = fs.readSync(x.fd, out, n, out.length - n, at + n); if (!got) break; n += got }
      return n
    },
    close(f: number) { const x = files[f]; if (x && 'fd' in x) fs.closeSync(x.fd); files[f] = null },
  }
  const { instance } = await WebAssembly.instantiate(wasm as BufferSource, { js, wasi_snapshot_preview1: new Proxy({}, { get: () => none }) }) as unknown as { instance: WebAssembly.Instance }
  const x = instance.exports as any
  memory = x.memory
  x._initialize()
  return (console, file, more = {}) => {
    extra = more
    const name = Buffer.from(`${file}\0`), at = x.room(name.length), out = x.room(40)
    try {
      new Uint8Array(memory.buffer).set(name, at)
      return x.hash(console, at, out) ? text(out).toLowerCase() : null
    } catch { return null } finally {
      x.drop(at); x.drop(out)
      for (const f of files) if (f && 'fd' in f) try { fs.closeSync(f.fd) } catch { /* closed */ }
      files.length = 0
    }
  }
}

/** RetroAchievements' numbers for the launcher's consoles. Others have no achievements there. */
export const RA_CONSOLE: Record<string, number> = {
  genesis: 1, n64: 2, snes: 3, gb: 4, gba: 5, gbc: 6, nes: 7, pce: 8, segacd: 9, '32x': 10, sms: 11, ps1: 12, lynx: 13, ngp: 14, ngpc: 14, gg: 15, gc: 16, jaguar: 17, nds: 18, wii: 19,
  ps2: 21, pokemini: 24, atari2600: 25, arcade: 27, vb: 28, msx: 29, sg1000: 33, saturn: 39, dreamcast: 40, psp: 41, '3do': 43, coleco: 44, intv: 45, vectrex: 46, pcfx: 49, atari7800: 51,
  ws: 53, wsc: 53, neogeocd: 56, fds: 81, pcecd: 76,
}

const PACKED = /\.(zip|7z)$/i
export const isPackedRom = (console: number, rom: string) => console !== 27 && PACKED.test(rom)
export const romName = (p: string) => path.basename(p)
