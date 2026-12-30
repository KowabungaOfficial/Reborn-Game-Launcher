import fs from 'node:fs'
import path from 'node:path'

/** Small made-up files with the same headers and layout as real disc images and packages. */
export const write = (f: string, d: Buffer | string = 'x') => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, d) }

export function gamecube(id: string) { const b = Buffer.alloc(0x500); b.write(id, 0, 'latin1'); b.writeUInt32BE(0xc2339f3d, 0x1c); return b }
export function wii(id: string) { const b = Buffer.alloc(0x500); b.write(id, 0, 'latin1'); b.writeUInt32BE(0x5d1c9ea3, 0x18); return b }
export function rvz(id: string, disc: 1 | 2) { const b = Buffer.alloc(0x500); b.write('RVZ\x01', 0, 'latin1'); b.writeUInt32BE(disc, 0x48); b.write(id, 0x58, 'latin1'); return b }

/** An ISO 9660 image with files in its top folder. `raw`: 2352 bytes per sector, as in a .bin. */
export function iso(files: Record<string, string>, system = 'PLAYSTATION', raw = false) {
  const n = 24 + Object.keys(files).length, sec = Array.from({ length: n }, () => Buffer.alloc(2048))
  const v = sec[16]!
  v[0] = 1; v.write('CD001', 1, 'latin1'); v.write(system.padEnd(32), 8, 'latin1'); v.writeUInt32LE(20, 158); v.writeUInt32LE(2048, 166)
  let p = 0, at = 22
  for (const [name, text] of [['\0', ''], ['\x01', ''], ...Object.entries(files)] as [string, string][]) {
    const dir = name.length === 1 || !name.includes('.'), nm = dir ? name : `${name};1`, len = 33 + nm.length + ((33 + nm.length) % 2), d = sec[20]!
    d[p] = len; d.writeUInt32LE(dir ? 20 : at, p + 2); d.writeUInt32LE(text.length || 2048, p + 10); d[p + 25] = dir ? 2 : 0; d[p + 32] = nm.length; d.write(nm, p + 33, 'latin1')
    if (!dir) sec[at++]!.write(text, 0, 'latin1')
    p += len
  }
  if (!raw) return Buffer.concat(sec)
  return Buffer.concat(sec.map((s) => { const b = Buffer.alloc(2352); b.fill(0xff, 1, 11); b[15] = 2; s.copy(b, 24); return b }))
}
export const ps2 = (id: string) => iso({ 'SYSTEM.CNF': `BOOT2 = cdrom0:\\${id.slice(0, 4)}_${id.slice(4, 7)}.${id.slice(7)};1\r\nVER = 1.00\r\n` })
export const ps1 = (id: string) => iso({ 'SYSTEM.CNF': `BOOT = cdrom:\\${id.slice(0, 4)}_${id.slice(4, 7)}.${id.slice(7)};1\r\n` }, 'PLAYSTATION', true)
export const psp = (id: string) => iso({ 'UMD_DATA.BIN': `${id.slice(0, 4)}-${id.slice(4)}|1234567890|0001|G` }, 'PSP GAME')
export const sega = (tag: string) => { const b = Buffer.alloc(0x9300); b.write(tag, 16, 'latin1'); return b }

export function xiso(exe: 'default.xbe' | 'default.xex', title = '4D5307E6') {
  const b = Buffer.alloc(0x24000)
  b.write('MICROSOFT*XBOX*MEDIA', 0x10000, 'latin1'); b.writeUInt32LE(40, 0x10014); b.writeUInt32LE(2048, 0x10018)
  const d = 40 * 2048
  b.writeUInt32LE(44, d + 4); b.writeUInt32LE(8192, d + 8); b[d + 12] = 0x80; b[d + 13] = exe.length; b.write(exe, d + 14, 'latin1')
  if (exe.endsWith('xex')) xex(title).copy(b, 44 * 2048)
  return b
}
export function xex(title: string) { const b = Buffer.alloc(0x200); b.write('XEX2', 0, 'latin1'); b.writeUInt32BE(1, 0x14); b.writeUInt32BE(0x40006, 0x18); b.writeUInt32BE(0x100, 0x1c); Buffer.from(title, 'hex').copy(b, 0x10c); return b }
export function sfo(v: Record<string, string>) {
  const e = Object.entries(v), keys = Buffer.from(e.map(([k]) => k + '\0').join(''), 'latin1'), kt = 20 + e.length * 16, dt = kt + keys.length + (4 - (keys.length % 4)), data: Buffer[] = [], h = Buffer.alloc(dt)
  h.write('\0PSF', 0, 'latin1'); h.writeUInt32LE(0x101, 4); h.writeUInt32LE(kt, 8); h.writeUInt32LE(dt, 12); h.writeUInt32LE(e.length, 16); keys.copy(h, kt)
  let ko = 0, off = 0
  e.forEach(([k, t], i) => { const b = Buffer.from(t + '\0', 'utf8'), at = 20 + i * 16; h.writeUInt16LE(ko, at); h.writeUInt16LE(0x204, at + 2); h.writeUInt32LE(b.length, at + 4); h.writeUInt32LE(b.length, at + 8); h.writeUInt32LE(off, at + 12); ko += k.length + 1; off += b.length; data.push(b) })
  return Buffer.concat([h, ...data])
}
export function ncsd(id: string) { const b = Buffer.alloc(0x400); b.write('NCSD', 0x100, 'latin1'); Buffer.from(id, 'hex').reverse().copy(b, 0x108); return b }
export function nsp(id: string) { const b = Buffer.alloc(0x400); b.write('PFS0', 0, 'latin1'); b.write(`${'a'.repeat(32)}.nca\0${id.toLowerCase()}${'0'.repeat(15)}a.tik\0`, 0x80, 'latin1'); return b }
/** A zip with empty entries: names are all that counts. */
export function zip(names: string[]) {
  const local: Buffer[] = [], dir: Buffer[] = []
  let at = 0
  for (const n of names) {
    const nb = Buffer.from(n), l = Buffer.alloc(30), c = Buffer.alloc(46)
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(nb.length, 26); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(nb.length, 28); c.writeUInt32LE(at, 42)
    local.push(l, nb); dir.push(c, nb); at += 30 + nb.length
  }
  const d = Buffer.concat(dir), e = Buffer.alloc(22)
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(names.length, 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(at, 16)
  return Buffer.concat([...local, d, e])
}
export const md = () => { const b = Buffer.alloc(0x400); b.write('SEGA MEGA DRIVE ', 0x100, 'latin1'); return b }
/** A folder full of games for many consoles, some of it messy. */
export function collection(root: string) {
  const w = (p: string, d?: Buffer | string) => write(path.join(root, p), d)
  w('snes/Super Metroid (Japan, USA) (En,Ja).sfc'); w('snes/Chrono Trigger (USA).sfc'); w('snes/Legend of Zelda, The - A Link to the Past (USA).sfc')
  w('snes/Legend of Zelda, The - A Link to the Past (Europe).sfc'); w('snes/Star Fox (USA) (Beta).sfc'); w('snes/Star Fox (USA) (Rev 2).zip', zip(['Star Fox (USA) (Rev 2).sfc'])); w('snes/media/box.png'); w('snes/gamelist.xml')
  w('Game Boy Advance/Metroid Fusion (USA).gba'); w('Game Boy Advance/gba_bios.bin'); w('Game Boy Advance/Golden Sun (USA, Europe).7z')
  w('psx/Final Fantasy VII (USA) (Disc 1).cue', 'FILE "Final Fantasy VII (USA) (Disc 1).bin" BINARY\n  TRACK 01 MODE2/2352\n'); w('psx/Final Fantasy VII (USA) (Disc 1).bin', ps1('SCUS94163'))
  w('psx/Final Fantasy VII (USA) (Disc 2).cue', 'FILE "Final Fantasy VII (USA) (Disc 2).bin" BINARY\n'); w('psx/Final Fantasy VII (USA) (Disc 2).bin', ps1('SCUS94164'))
  w('psx/Final Fantasy VII (USA) (Disc 3).cue', 'FILE "Final Fantasy VII (USA) (Disc 3).bin" BINARY\n'); w('psx/Final Fantasy VII (USA) (Disc 3).bin', ps1('SCUS94165'))
  w('psx/Castlevania - Symphony of the Night (USA)/Castlevania - Symphony of the Night (USA).cue', 'FILE "Castlevania - Symphony of the Night (USA) (Track 1).bin" BINARY\nFILE "Castlevania - Symphony of the Night (USA) (Track 2).bin" BINARY\n')
  w('psx/Castlevania - Symphony of the Night (USA)/Castlevania - Symphony of the Night (USA) (Track 1).bin', ps1('SLUS00067')); w('psx/Castlevania - Symphony of the Night (USA)/Castlevania - Symphony of the Night (USA) (Track 2).bin'); w('psx/scph1001.bin')
  w('ps2/Okami (USA).iso', ps2('SLUS21115')); w('ps2/SLUS_203.12.Final Fantasy X.iso', ps2('SLUS20312'))
  w('gc/Metroid Prime (USA) (Rev 2).rvz', rvz('GM8E01', 1)); w('gc/Super Mario Galaxy (USA).rvz', rvz('RMGE01', 2)); w('gc/Wind Waker/game.iso', gamecube('GZLE01'))
  w('Discs/Persona 4.iso', ps2('SLUS21782')); w('Discs/Crisis Core.iso', psp('ULUS10336')); w('Discs/Halo 2.iso', xiso('default.xbe')); w('Discs/Fable II.iso', xiso('default.xex', '4D5307F1')); w('Discs/Super Smash Bros. Melee.iso', gamecube('GALE01')); w('Discs/Mystery.chd', Buffer.alloc(200)); w('Discs/notes.md')
  w('dreamcast/Sonic Adventure (USA)/disc.gdi', '3\n1 0 4 2352 track01.bin 0\n2 756 0 2352 track02.raw 0\n3 45000 4 2352 "track03.bin" 0\n'); w('dreamcast/Sonic Adventure (USA)/track01.bin'); w('dreamcast/Sonic Adventure (USA)/track03.bin'); w('dreamcast/Crazy Taxi (USA).cdi'); w('dreamcast/dc_boot.bin')
  w('ps3/Demons Souls [BLUS30443]/PS3_GAME/PARAM.SFO', sfo({ CATEGORY: 'DG', TITLE: "Demon's Souls™", TITLE_ID: 'BLUS30443' })); w('ps3/Demons Souls [BLUS30443]/PS3_GAME/USRDIR/EBOOT.BIN'); w('ps3/Demons Souls [BLUS30443]/PS3_DISC.SFB')
  w('wiiu/The Wind Waker HD/code/cking.rpx'); w('wiiu/The Wind Waker HD/content/a.bin'); w('wiiu/The Wind Waker HD/meta/meta.xml', '<menu><title_id type="hexBinary" length="8">0005000010143500</title_id><longname_en type="string" length="512">THE LEGEND OF ZELDA\nThe Wind Waker HD</longname_en></menu>')
  w('switch/Celeste [01002B30028F6000][v0].nsp', nsp('01002B30028F6000')); w('switch/Celeste [01002B30028F6800][v65536].nsp'); w('switch/Hades.nsp', nsp('0100535012974000')); w('switch/Hades [DLC].nsp')
  w('n3ds/Pokemon X (USA).3ds', ncsd('0004000000055D00')); w('n64/Super Mario 64 (USA).z64'); w('genesis/Sonic The Hedgehog (USA, Europe).md', md()); w('genesis/readme.md', 'hello')
  w('arcade/sf2.zip', zip(['sf2.01'])); w('arcade/sf2ce.zip', zip(['a'])); w('arcade/neogeo.zip', zip(['b'])); w('arcade/mslug.zip', zip(['c']))
  w('bios/scph5501.bin'); w('saves/snes/Chrono Trigger (USA).srm')
}
