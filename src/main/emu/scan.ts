import type { Dirent } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { plays, system, systemOfExt, systemOfFolder } from '../../shared/systems'
import { normTitle } from '../../shared/util'
import { isFile, list, readText } from '../fsx'
import { discInfo, isText, readSfo, startsWith, zipNames } from './disc'

/** A game for an emulator, found in a folder. */
export interface Rom {
  system: string
  /** What the emulator opens. */
  rom: string
  title: string
  /** File name without its ending: box art is filed under it. */
  name: string
  /** Region, revision and so on, as written in the name. */
  tags: string
  /** All discs, in order, when there is more than one. */
  discs?: string[]
  /** The files that belong to a .cue or .gdi. */
  parts?: string[]
  titleId?: string
  /** An archive that has to be unpacked before most emulators can open it. */
  packed?: boolean
  /** Another version of a game that is also in the list, or a demo. */
  extra?: boolean
}
export interface Unsure { dir: string; count: number; examples: string[] }
export interface ScanResult { roms: Rom[]; unsure: Unsure[] }
export interface ArcadeName { title: string; skip?: boolean; clone?: boolean }
export interface ScanOptions {
  /** What the person said about a folder that didn't tell its system. */
  assign?: Record<string, string>
  arcade?: Map<string, ArcadeName>
  /** For a folder that an emulator has in its own list: its system, where the files don't tell. */
  hint?: Record<string, string>
  /** The system of a file that is in the library already, to save a look into it. */
  known?(file: string): string | undefined
  onProgress?(found: number): void
}

const SKIP = /^(bios|firmware|keys|system volume information|saves?|savestates?|states?|sram|nvram|cfg|images?|media|videos?|manuals?|box ?art|covers?|screenshots?|snaps?|titles?|wheel|marquees?|artwork|downloaded_(images|media)|cheats?|textures?|shaders?.*|updates?|dlcs?|patch(es)?|samples|gamelists?|playlists|thumbnails|info|cores|assets|\$.*|\..*)$/i
const DISC = new Set(['cue', 'gdi', 'cdi', 'chd', 'iso', 'bin', 'img', 'ccd', 'mds', 'mdf', 'm3u', 'cso', 'zso', 'gcm', 'rvz', 'gcz', 'ciso', 'wbfs', 'wia', 'nrg', 'pbp', 'ecm', 'gz', 'xiso'])
const LOOK = new Set(['iso', 'bin', 'img', 'cue', 'chd', 'cso', 'ciso', 'rvz', 'gcz', 'ccd', 'mds'])
/** Endings that ordinary files have as well. */
const COMMON = new Set(['md', 'gen', 'sg', 'int', 'col', 'vb', 'vec', 'ws', 'fig', 'z80', 'dms', 'hdf', 'npc', 'ids', 'dmg', 'nro', 'smd', 'swc', 'adf', '3ds'])
const PACKED = new Set(['zip', '7z', 'rar'])
const BIOS = /^(\[bios\].*|scph.*|ps-?\d+[a-z]?(\(.*)?|bios.*|dc_(boot|flash).*|sega_?101|mpr-\d.*|syscard\d.*|kick\d.*|gba_bios|bios7|bios9|firmware|disksys|neogeo|neocdz?|qsound(_hle)?|pgm|ym2608|cdimono1|skns|stvbios|naomi2?|naomigd|awbios|hikaru|segasp|f355bios|f355dlx|airlbios|hod2bios|coh\w+|decocass|isgsm|midssio|nmk004|konamigx|taitofx1|atarisy1|megaplay|megatech|playch10|nss|cvs)$/i
const extOf = (n: string) => path.extname(n).slice(1).toLowerCase()
const stem = (n: string) => n.slice(0, n.length - path.extname(n).length)

/** "Legend of Zelda, The - A Link to the Past (USA) (Rev 1) [!]" is The Legend of Zelda: A Link to the Past. */
export function cleanName(name: string): { title: string; tags: string; disc?: number } {
  let t = name.replace(/^[A-Z]{4}[_-]\d{3}\.?\d{2}[ ._-]+(?=\S)/, '') // SLUS_203.12.Title
  if (!t.includes(' ')) t = t.replace(/_/g, ' ').replace(/(?<=\D)\.(?=\S)/g, ' ')
  const tags: string[] = []
  let disc: number | undefined
  t = t.replace(/[([]([^()[\]]*)[)\]]/g, (_, x: string) => {
    const d = /^(?:disc|disk|cd|side|dvd)\s*([1-9a-h])(?:\s*of\s*\d+)?$/i.exec(x.trim())
    if (d) disc = /\d/.test(d[1]!) ? Number(d[1]) : d[1]!.toLowerCase().charCodeAt(0) - 96
    else if (x.trim()) tags.push(x.trim())
    return ' '
  })
  const loose = /[\s-]+(?:disc|disk|cd)\s*([1-9])\s*$/i.exec(t)
  if (loose && disc === undefined) { disc = Number(loose[1]); t = t.slice(0, loose.index) }
  t = t.replace(/\s+/g, ' ').trim()
  t = t.replace(/^(.+?), (The|A|An|Der|Die|Das|Les?|La|El|Los|Las|Il)(?=$| -|:)(.*)$/i, (_, a, the, rest) => `${the} ${a}${rest}`)
  t = t.replace(/\s+-\s+/, ': ').replace(/[\s:-]+$/, '').trim()
  return { title: t || name, tags: tags.join(', '), disc }
}

const DEMO = /\b(beta|proto(type)?|demo|sample|kiosk|promo|taikenban|trial|preview|pirate|hack|bad dump|b\d*|unl)\b/i
/** Which of several versions a person most likely wants. */
export function versionRank(tags: string): number {
  const t = `,${tags.toLowerCase()},`
  let r = /[, ](usa|us|u|world|w)[, ]/.test(t) ? 0 : /[, ](europe|eur?|e|uk|australia)[, ]/.test(t) ? 10 : /[, ](japan|jpn?|j)[, ]/.test(t) ? 30 : tags ? 20 : 5
  if (DEMO.test(tags)) r += 100
  if (/virtual console|reprint|collection|aftermarket|switch online/i.test(tags)) r += 4
  return r - Math.min(3, Number(/rev(?:ision)? ?([0-9])/i.exec(tags)?.[1] ?? 0)) * 0.5
}

/** Reads the files a .cue, .gdi or .m3u names. */
async function references(file: string, ext: string): Promise<string[]> {
  const text = (await readText(file)) ?? ''
  if (ext === 'cue') return [...text.matchAll(/^\s*FILE\s+(?:"([^"]+)"|(\S+))/gim)].map((m) => m[1] ?? m[2]!)
  if (ext === 'gdi') return [...text.matchAll(/^\s*\d+\s+\d+\s+\d+\s+\d+\s+(?:"([^"]+)"|(\S+))/gm)].map((m) => m[1] ?? m[2]!)
  return text.split(/\r?\n/).map((l) => l.replace(/^\uFEFF/, '').trim()).filter((l) => l && !l.startsWith('#'))
}

/** Some games shout their name. The folder's name is used if it looks like one, otherwise the capitals are toned down. */
function calm(title: string, folder: string): string {
  if (!title) return folder
  if ((title.match(/\b[A-Z]{3,}\b/g) ?? []).length < 3) return title
  if (/[a-z]{3}/.test(folder) && !/^[0-9a-f]{16}$/i.test(folder)) return folder.replace(/\s*\[[^\]]*\]/g, '')
  return title.replace(/\b([A-Z])([A-Z]{2,})\b/g, (_, a, b) => a + b.toLowerCase())
}

export async function scanRoms(roots: string[], opt: ScanOptions = {}): Promise<ScanResult> {
  const found: (Rom & { dir: string; disc?: number; alone?: boolean })[] = []
  const unsure = new Map<string, Unsure>()
  const seen = new Set<string>()
  let budget = 300_000

  const add = (r: Rom & { dir: string; disc?: number }) => { found.push(r); if (found.length % 50 === 0) opt.onProgress?.(found.length) }
  const doubt = (dir: string, name: string) => {
    const u = unsure.get(dir) ?? { dir, count: 0, examples: [] }
    u.count++
    if (u.examples.length < 3) u.examples.push(name)
    unsure.set(dir, u)
  }

  /** Games that are a folder: PlayStation 3 and 4, Vita, Wii U, extracted Xbox 360 games, ScummVM. */
  const folderGame = async (dir: string, names: Map<string, Dirent>, ctx: string | undefined): Promise<boolean> => {
    const has = (n: string) => names.has(n)
    const from = (sys: string, rom: string, sfo: Record<string, string>, title?: string) => add({ system: sys, rom, dir, name: path.basename(dir), ...pick(cleanName(calm(title || sfo.TITLE?.replace(/\s+/g, ' ') || '', path.basename(dir)))), titleId: sfo.TITLE_ID || undefined })
    const pick = ({ title, tags }: ReturnType<typeof cleanName>) => ({ title: title.replace(/[™®©]/g, ''), tags })
    if (has('ps3_game')) {
      const g = path.join(dir, names.get('ps3_game')!.name), boot = path.join(g, 'USRDIR', 'EBOOT.BIN')
      if (await isFile(boot)) { from('ps3', boot, await readSfo(path.join(g, 'PARAM.SFO'))); return true }
    }
    if (has('usrdir') && has('param.sfo')) {
      const sfo = await readSfo(path.join(dir, names.get('param.sfo')!.name)), boot = path.join(dir, names.get('usrdir')!.name, 'EBOOT.BIN')
      if (['HG', 'DG', 'AP', 'AM', 'AS', 'AV', 'AT'].includes(sfo.CATEGORY ?? '') && (await isFile(boot))) from('ps3', boot, sfo)
      return true
    }
    if (has('eboot.bin') && has('sce_sys')) {
      const sfo = await readSfo(path.join(dir, names.get('sce_sys')!.name, 'param.sfo'))
      if (/^PCS/.test(sfo.TITLE_ID ?? '') || ctx === 'vita') from('vita', path.join(dir, names.get('eboot.bin')!.name), sfo)
      else if (!/^gp/.test(sfo.CATEGORY ?? '')) from('ps4', path.join(dir, names.get('eboot.bin')!.name), sfo) // "gp" is an update
      return true
    }
    if (has('code') && has('meta')) {
      const code = path.join(dir, names.get('code')!.name), rpx = (await list(code)).find((f) => /\.rpx$/i.test(f.name))
      const xml = (await readText(path.join(dir, names.get('meta')!.name, 'meta.xml'))) ?? ''
      const tag = (n: string) => new RegExp(`<${n}[^>]*>([^<]+)<`).exec(xml)?.[1]?.replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()
      const id = tag('title_id')
      if (rpx) { if (!id || /^00050000/.test(id)) from('wiiu', path.join(code, rpx.name), { TITLE_ID: id ?? '' }, tag('longname_en')); return true }
    }
    if (has('default.xex')) { from('xbox360', path.join(dir, names.get('default.xex')!.name), {}); return true }
    return false
  }

  const walk = async (dir: string, ctx: string | undefined, depth: number, hint?: string): Promise<void> => {
    hint = opt.assign?.[dir] ?? opt.hint?.[dir] ?? hint
    const real = await fs.realpath(dir).catch(() => dir)
    if (seen.has(real) || budget <= 0) return
    seen.add(real)
    const entries = await list(dir)
    budget -= entries.length
    const names = new Map(entries.map((e) => [e.name.toLowerCase(), e]))
    if (await folderGame(dir, names, ctx)) return
    const isLink = async (e: Dirent) => (e.isSymbolicLink() ? (await fs.stat(path.join(dir, e.name)).catch(() => null)) : e)
    const files: string[] = [], dirs: string[] = []
    for (const e of entries) { const s = await isLink(e); if (s?.isDirectory()) dirs.push(e.name); else if (s?.isFile()) files.push(e.name) }

    if (ctx === 'scummvm') {
      const note = files.find((f) => /\.(scummvm|svm)$/i.test(f)), here = systemOfFolder(path.basename(dir)) === 'scummvm'
      if (note) { const id = (await readText(path.join(dir, note)))?.trim(); add({ system: ctx, rom: path.join(dir, note), dir, name: here ? stem(note) : path.basename(dir), ...cleanName(here ? stem(note) : path.basename(dir)), titleId: id || undefined }); if (!here) return } else if (!here) {
        if (files.length) { add({ system: ctx, rom: dir, dir, name: path.basename(dir), ...cleanName(path.basename(dir)) }); return }
      }
    }

    // A list of tracks or discs stands for the files it names.
    const inside = new Set<string>(), parts = new Map<string, string[]>()
    for (const f of files) {
      const ext = extOf(f)
      if (!['cue', 'gdi', 'm3u'].includes(ext)) continue
      const refs = (await references(path.join(dir, f), ext)).map((r) => path.resolve(dir, r.replace(/\\/g, path.sep)))
      for (const r of refs) inside.add(r.toLowerCase())
      parts.set(f, refs)
    }
    for (const f of files) {
      const s = stem(f).toLowerCase(), ext = extOf(f)
      if (ext === 'ccd') for (const x of ['img', 'sub']) inside.add(path.resolve(dir, `${s}.${x}`).toLowerCase())
      if (ext === 'mds') inside.add(path.resolve(dir, `${s}.mdf`).toLowerCase())
    }
    // Tracks without a list: only the first one starts.
    const loose = files.filter((f) => /\(track 0?[2-9]\)|\(track [1-9]\d\)/i.test(f))
    for (const f of loose) inside.add(path.resolve(dir, f).toLowerCase())

    for (const f of files) {
      const ext = extOf(f), full = path.join(dir, f)
      if (inside.has(path.resolve(full).toLowerCase()) || BIOS.test(stem(f)) || f.startsWith('.')) continue
      let sys: string | undefined, packed = false
      const c = ctx && system(ctx)
      if (c && plays(c, ext)) sys = ctx
      else if (c && PACKED.has(ext) && !(ctx === 'switch' || ctx === 'ps4')) { sys = ctx; packed = true }
      if (!sys && systemOfExt(ext)) {
        if (!ctx && COMMON.has(ext)) {
          const size = (await fs.stat(full).catch(() => null))?.size ?? 0
          const genesis = ['md', 'gen'].includes(ext) && (await startsWith(full, 0x100, 'SEGA'))
          const card = ext === '3ds' && ((await startsWith(full, 0x100, 'NCSD')) || (await startsWith(full, 0x100, 'NCCH'))) // also a file type for 3D models
          if (genesis || card || (!['md', 'gen', '3ds'].includes(ext) && size >= 8192 && (size & (size - 1)) === 0)) sys = systemOfExt(ext)
        } else if (!(ctx && COMMON.has(ext))) sys = systemOfExt(ext)
      }
      // The folder can be wrong about discs: "Dolphin" holds two consoles, "PlayStation" sometimes all of them.
      const known = LOOK.has(ext) ? opt.known?.(full) : undefined
      if (known) sys = known
      else if (LOOK.has(ext) && (!sys || sys === 'gc' || sys === 'wii' || (hint && hint === ctx))) {
        const first = parts.get(f)?.[0]
        const said = await discInfo(first && (await isFile(first)) ? first : full)
        if (said) sys = said.system
        else if (!sys && hint && plays(system(hint)!, ext)) sys = hint
        else if (!sys) { if (ext !== 'bin' && ext !== 'img') doubt(dir, f); continue }
      }
      if (!sys && ext === 'zip') {
        const n = await zipNames(full), inner = n.map((x) => systemOfExt(extOf(x))).find(Boolean)
        if (inner && n.length < 40 && !n.some((x) => /\.(exe|dll|js|html)$/i.test(x))) sys = inner
      }
      if (!sys && ext === 'm3u') { const first = parts.get(f)?.find((r) => DISC.has(extOf(r))); if (first) { sys = (await discInfo(first))?.system; if (!sys) doubt(dir, f) } }
      if (!sys || (['md', 'gen', 'int', 'smd'].includes(ext) && (await isText(full)))) continue
      if (sys === 'switch' && (/\[(upd|update|dlc)[^\]]*\]|\((update|dlc)[^)]*\)/i.test(f) || /\[v[1-9]\d*\]/i.test(f) || /\[0100[0-9a-f]{9}[0-9a-f]{3}\]/i.test(f) && !/000\]/.test(/\[0100[0-9a-f]{12}\]/i.exec(f)![0]))) continue
      const name = stem(f)
      if (sys === 'arcade') {
        const a = opt.arcade?.get(name.toLowerCase())
        if (a?.skip) continue
        const { title, tags } = cleanName(a?.title.split(/ \/ | \|/)[0] ?? name)
        add({ system: sys, rom: full, dir, name: a?.title ?? name, title, tags, extra: a?.clone || undefined })
        continue
      }
      const refs = parts.get(f)
      const n = cleanName(name)
      add({ system: sys, rom: full, dir, name, ...n, packed: packed || undefined, ...(refs?.length ? (ext === 'm3u' ? { discs: refs } : { parts: refs }) : {}) })
    }
    if (depth <= 0) return
    for (const d of dirs) {
      if (SKIP.test(d)) continue
      const sub = path.join(dir, d)
      await walk(sub, opt.assign?.[sub] ?? systemOfFolder(d) ?? ctx, depth - 1, hint)
    }
  }

  for (const r of roots) {
    const up = [r, path.dirname(r), path.dirname(path.dirname(r))].map((d) => systemOfFolder(path.basename(d))).find(Boolean)
    await walk(r, opt.assign?.[r] ?? up, 9)
  }

  // "Final Fantasy VII/ff7.bin": the folder has the better name when the file's own says little.
  const perDir = new Map<string, number>()
  for (const f of found) perDir.set(f.dir, (perDir.get(f.dir) ?? 0) + 1)
  for (const f of found) {
    const folder = path.basename(f.dir)
    if (perDir.get(f.dir) !== 1 || f.system === 'arcade' || systemOfFolder(folder) || roots.includes(f.dir) || path.dirname(f.rom) !== f.dir) continue
    if (/^(game|disc|disk|image|rom|track|cd|dvd|boot|main|default|eboot)[\s_-]*\d*$/i.test(f.name) || /^[A-Z]{4}[_-]?\d{3}\.?\d{2}$/i.test(f.name) || (!/[\s_(]/.test(f.name) && f.name.length <= 12 && folder.length > f.name.length)) Object.assign(f, { name: folder, title: cleanName(folder).title, tags: cleanName(folder).tags || f.tags })
  }

  // Discs of one game become one entry.
  const groups = new Map<string, typeof found>()
  const out: (Rom & { dir: string })[] = []
  for (const f of found) {
    if (f.disc === undefined) { out.push(f); continue }
    const k = `${f.system}|${normTitle(f.title)}|${f.tags.toLowerCase()}`
    groups.set(k, [...(groups.get(k) ?? []), f])
  }
  for (const g of groups.values()) {
    g.sort((a, b) => a.disc! - b.disc!)
    const first = g[0]!, one = new Map(g.map((x) => [x.disc!, x.rom]))
    out.push({ ...first, discs: one.size > 1 ? [...one.values()] : first.discs })
  }

  // Of several versions, the first in line is ticked.
  const same = new Map<string, Rom[]>()
  for (const f of out) { const k = `${f.system}|${normTitle(f.title)}`; same.set(k, [...(same.get(k) ?? []), f]) }
  for (const v of same.values()) {
    v.sort((a, b) => Number(!!a.extra) - Number(!!b.extra) || versionRank(a.tags) - versionRank(b.tags) || Number(!!b.discs) - Number(!!a.discs) || a.rom.length - b.rom.length)
    v.forEach((r, i) => { if (i > 0 || (DEMO.test(r.tags) && r.system !== 'arcade')) r.extra = true })
  }
  const roms = out.map(({ dir: _d, ...r }) => { delete (r as { disc?: number }).disc; return r }).sort((a, b) => a.system.localeCompare(b.system) || a.title.localeCompare(b.title) || Number(!!a.extra) - Number(!!b.extra))
  return { roms, unsure: [...unsure.values()] }
}
