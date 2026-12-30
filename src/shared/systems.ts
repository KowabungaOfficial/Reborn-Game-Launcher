/** Consoles and computers whose games run in an emulator. */
export interface System {
  id: string
  name: string
  /** Name of its box art collection at github.com/libretro-thumbnails. */
  art?: string
  /** File types that only this system uses. */
  own: string[]
  /** File types it shares with others: they count inside a folder with the system's name, or after a look into the file. */
  shared?: string[]
  /** Folder names people and other launchers use, without spaces and signs. */
  folders: string[]
  /** RetroArch cores that play it, best first. */
  cores?: string[]
}

const DISC = ['cue', 'chd', 'iso', 'bin', 'img', 'm3u', 'ccd', 'mds', 'mdf']
const ROM = ['zip', '7z', 'bin', 'rom']

export const SYSTEMS: System[] = [
  { id: 'nes', name: 'NES', art: 'Nintendo - Nintendo Entertainment System', own: ['nes', 'unf', 'unif'], shared: ROM, folders: ['nes', 'famicom', 'fc', 'nintendoentertainmentsystem', 'nintendonintendoentertainmentsystem'], cores: ['mesen', 'fceumm', 'nestopia', 'quicknes', 'bnes'] },
  { id: 'fds', name: 'Famicom Disk System', art: 'Nintendo - Family Computer Disk System', own: ['fds'], shared: ROM, folders: ['fds', 'famicomdisksystem', 'familycomputerdisksystem', 'nintendofamilycomputerdisksystem'], cores: ['mesen', 'fceumm', 'nestopia'] },
  { id: 'snes', name: 'Super Nintendo', art: 'Nintendo - Super Nintendo Entertainment System', own: ['sfc', 'smc', 'swc', 'fig'], shared: ROM, folders: ['snes', 'sfc', 'superfamicom', 'supernintendo', 'supernes', 'snesna', 'supernintendoentertainmentsystem', 'nintendosupernintendoentertainmentsystem'], cores: ['snes9x', 'bsnes', 'bsnes_hd_beta', 'mesen-s', 'bsnes_mercury_balanced', 'snes9x2010'] },
  { id: 'n64', name: 'Nintendo 64', art: 'Nintendo - Nintendo 64', own: ['n64', 'z64', 'v64', 'ndd'], shared: ROM, folders: ['n64', 'nintendo64', 'nintendonintendo64', 'n64dd'], cores: ['mupen64plus_next', 'parallel_n64'] },
  { id: 'gc', name: 'GameCube', art: 'Nintendo - GameCube', own: ['gcm', 'tgc'], shared: ['iso', 'rvz', 'gcz', 'ciso', 'dol', 'elf', 'm3u'], folders: ['gc', 'gamecube', 'ngc', 'gcn', 'nintendogamecube'], cores: ['dolphin'] },
  { id: 'wii', name: 'Wii', art: 'Nintendo - Wii', own: ['wbfs', 'wia'], shared: ['iso', 'rvz', 'gcz', 'ciso', 'wad', 'dol', 'elf'], folders: ['wii', 'nintendowii', 'wiiware'], cores: ['dolphin'] },
  { id: 'wiiu', name: 'Wii U', art: 'Nintendo - Wii U', own: ['wud', 'wux', 'wua', 'rpx'], folders: ['wiiu', 'nintendowiiu'] },
  { id: 'switch', name: 'Nintendo Switch', own: ['nsp', 'xci', 'nsz', 'xcz', 'nro'], folders: ['switch', 'nintendoswitch', 'ns', 'nsw'] },
  { id: 'gb', name: 'Game Boy', art: 'Nintendo - Game Boy', own: ['gb', 'dmg'], shared: ROM, folders: ['gb', 'gameboy', 'nintendogameboy'], cores: ['gambatte', 'sameboy', 'mgba', 'gearboy', 'tgbdual'] },
  { id: 'gbc', name: 'Game Boy Color', art: 'Nintendo - Game Boy Color', own: ['gbc', 'cgb'], shared: ROM, folders: ['gbc', 'gameboycolor', 'nintendogameboycolor'], cores: ['gambatte', 'sameboy', 'mgba', 'gearboy', 'tgbdual'] },
  { id: 'gba', name: 'Game Boy Advance', art: 'Nintendo - Game Boy Advance', own: ['gba', 'agb'], shared: ROM, folders: ['gba', 'gameboyadvance', 'nintendogameboyadvance'], cores: ['mgba', 'vbam', 'vba_next', 'gpsp'] },
  { id: 'nds', name: 'Nintendo DS', art: 'Nintendo - Nintendo DS', own: ['nds', 'dsi', 'ids'], shared: ROM, folders: ['nds', 'ds', 'nintendods', 'nintendonintendods', 'dsi', 'nintendodsi'], cores: ['melondsds', 'melonds', 'desmume'] },
  { id: '3ds', name: 'Nintendo 3DS', art: 'Nintendo - Nintendo 3DS', own: ['3ds', 'cci', 'zcci', 'cxi', '3dsx'], shared: ['app', 'zip', '7z'], folders: ['3ds', 'n3ds', 'nintendo3ds', 'nintendonintendo3ds'], cores: ['citra', 'panda3ds'] },
  { id: 'vb', name: 'Virtual Boy', art: 'Nintendo - Virtual Boy', own: ['vb', 'vboy'], shared: ROM, folders: ['vb', 'virtualboy', 'nintendovirtualboy'], cores: ['mednafen_vb'] },
  { id: 'pokemini', name: 'Pokémon mini', art: 'Nintendo - Pokemon Mini', own: [], shared: [...ROM, 'min'], folders: ['pokemini', 'pokemonmini', 'nintendopokemonmini'], cores: ['pokemini'] },
  { id: 'ps1', name: 'PlayStation', art: 'Sony - PlayStation', own: ['psexe'], shared: [...DISC, 'pbp', 'ecm'], folders: ['psx', 'ps1', 'psone', 'playstation', 'playstation1', 'sonyplaystation'], cores: ['mednafen_psx_hw', 'swanstation', 'pcsx_rearmed', 'mednafen_psx', 'duckstation'] },
  { id: 'ps2', name: 'PlayStation 2', art: 'Sony - PlayStation 2', own: [], shared: [...DISC, 'cso', 'zso', 'gz', 'nrg'], folders: ['ps2', 'playstation2', 'sonyplaystation2'], cores: ['pcsx2', 'play'] },
  { id: 'ps3', name: 'PlayStation 3', art: 'Sony - PlayStation 3', own: [], shared: ['iso'], folders: ['ps3', 'playstation3', 'sonyplaystation3'] },
  { id: 'ps4', name: 'PlayStation 4', own: [], folders: ['ps4', 'playstation4', 'sonyplaystation4'] },
  { id: 'psp', name: 'PSP', art: 'Sony - PlayStation Portable', own: [], shared: ['iso', 'cso', 'chd', 'pbp', 'zip', '7z'], folders: ['psp', 'playstationportable', 'sonyplaystationportable', 'pspminis'], cores: ['ppsspp'] },
  { id: 'vita', name: 'PS Vita', art: 'Sony - PlayStation Vita', own: [], folders: ['psvita', 'vita', 'playstationvita', 'sonyplaystationvita'] },
  { id: 'xbox', name: 'Xbox', art: 'Microsoft - Xbox', own: [], shared: ['iso', 'xiso'], folders: ['xbox', 'microsoftxbox', 'ogxbox', 'xboxoriginal'] },
  { id: 'xbox360', name: 'Xbox 360', art: 'Microsoft - Xbox 360', own: ['xex', 'zar'], shared: ['iso'], folders: ['xbox360', 'x360', 'microsoftxbox360', 'xbla'] },
  { id: 'genesis', name: 'Genesis / Mega Drive', art: 'Sega - Mega Drive - Genesis', own: ['md', 'gen', 'smd', 'sgd', '68k'], shared: ROM, folders: ['genesis', 'megadrive', 'md', 'segagenesis', 'segamegadrive', 'segamegadrivegenesis', 'smd'], cores: ['genesis_plus_gx', 'picodrive', 'blastem', 'genesis_plus_gx_wide'] },
  { id: '32x', name: 'Sega 32X', art: 'Sega - 32X', own: ['32x'], shared: ROM, folders: ['32x', 'sega32x', 'sega32', 'megadrive32x', 'mega32x'], cores: ['picodrive'] },
  { id: 'segacd', name: 'Sega CD / Mega-CD', art: 'Sega - Mega-CD - Sega CD', own: [], shared: DISC, folders: ['segacd', 'megacd', 'mcd', 'segamegacd', 'segamegacdsegacd'], cores: ['genesis_plus_gx', 'picodrive'] },
  { id: 'saturn', name: 'Sega Saturn', art: 'Sega - Saturn', own: [], shared: DISC, folders: ['saturn', 'segasaturn', 'ss'], cores: ['mednafen_saturn', 'kronos', 'yabasanshiro', 'yabause'] },
  { id: 'dreamcast', name: 'Dreamcast', art: 'Sega - Dreamcast', own: ['gdi', 'cdi'], shared: ['chd', 'cue', 'm3u'], folders: ['dreamcast', 'dc', 'segadreamcast'], cores: ['flycast'] },
  { id: 'sms', name: 'Master System', art: 'Sega - Master System - Mark III', own: ['sms', 'bms'], shared: ROM, folders: ['mastersystem', 'sms', 'segamastersystem', 'segamastersystemmarkiii', 'mark3'], cores: ['genesis_plus_gx', 'gearsystem', 'smsplus', 'picodrive'] },
  { id: 'gg', name: 'Game Gear', art: 'Sega - Game Gear', own: ['gg'], shared: ROM, folders: ['gamegear', 'gg', 'segagamegear'], cores: ['genesis_plus_gx', 'gearsystem', 'smsplus'] },
  { id: 'sg1000', name: 'SG-1000', art: 'Sega - SG-1000', own: ['sg'], shared: ROM, folders: ['sg1000', 'segasg1000'], cores: ['genesis_plus_gx', 'gearsystem'] },
  { id: 'arcade', name: 'Arcade', art: 'MAME', own: [], shared: ['zip', '7z', 'chd'], folders: ['arcade', 'mame', 'fbneo', 'fba', 'fbalpha', 'finalburnneo', 'finalburn', 'cps1', 'cps2', 'cps3', 'neogeo', 'naomi', 'atomiswave', 'mame2003', 'mame2003plus', 'mame2010', 'mamelibretro', 'snkneogeo'], cores: ['fbneo', 'mame2003_plus', 'mame', 'mame2010', 'fbalpha2012'] },
  { id: 'model3', name: 'Sega Model 3', own: [], shared: ['zip'], folders: ['model3', 'segamodel3', 'supermodel'] },
  { id: 'neogeocd', name: 'Neo Geo CD', art: 'SNK - Neo Geo CD', own: [], shared: DISC, folders: ['neogeocd', 'ngcd', 'snkneogeocd'], cores: ['neocd', 'fbneo'] },
  { id: 'ngp', name: 'Neo Geo Pocket', art: 'SNK - Neo Geo Pocket', own: ['ngp'], shared: ROM, folders: ['ngp', 'neogeopocket', 'snkneogeopocket'], cores: ['mednafen_ngp', 'race'] },
  { id: 'ngpc', name: 'Neo Geo Pocket Color', art: 'SNK - Neo Geo Pocket Color', own: ['ngc', 'npc', 'ngpc'], shared: ROM, folders: ['ngpc', 'neogeopocketcolor', 'snkneogeopocketcolor'], cores: ['mednafen_ngp', 'race'] },
  { id: 'pce', name: 'PC Engine / TurboGrafx-16', art: 'NEC - PC Engine - TurboGrafx 16', own: ['pce', 'sgx'], shared: ROM, folders: ['pcengine', 'pce', 'tg16', 'turbografx16', 'turbografx', 'supergrafx', 'necpcengineturbografx16'], cores: ['mednafen_pce', 'mednafen_pce_fast', 'mednafen_supergrafx'] },
  { id: 'pcecd', name: 'PC Engine CD', art: 'NEC - PC Engine CD - TurboGrafx-CD', own: [], shared: DISC, folders: ['pcenginecd', 'pcecd', 'tgcd', 'turbografxcd', 'tg16cd', 'necpcenginecdturbografxcd'], cores: ['mednafen_pce', 'mednafen_pce_fast', 'mednafen_supergrafx'] },
  { id: 'pcfx', name: 'PC-FX', art: 'NEC - PC-FX', own: [], shared: DISC, folders: ['pcfx', 'necpcfx'], cores: ['mednafen_pcfx'] },
  { id: '3do', name: '3DO', art: 'The 3DO Company - 3DO', own: [], shared: DISC, folders: ['3do', 'the3docompany3do'], cores: ['opera'] },
  { id: 'atari2600', name: 'Atari 2600', art: 'Atari - 2600', own: ['a26'], shared: ROM, folders: ['atari2600', 'a2600', '2600'], cores: ['stella', 'stella2014'] },
  { id: 'atari5200', name: 'Atari 5200', art: 'Atari - 5200', own: ['a52'], shared: ROM, folders: ['atari5200', '5200'], cores: ['a5200', 'atari800'] },
  { id: 'atari7800', name: 'Atari 7800', art: 'Atari - 7800', own: ['a78'], shared: ROM, folders: ['atari7800', '7800'], cores: ['prosystem'] },
  { id: 'jaguar', name: 'Atari Jaguar', art: 'Atari - Jaguar', own: ['j64', 'jag'], shared: ROM, folders: ['atarijaguar', 'jaguar'], cores: ['virtualjaguar'] },
  { id: 'lynx', name: 'Atari Lynx', art: 'Atari - Lynx', own: ['lnx', 'lyx'], shared: ROM, folders: ['atarilynx', 'lynx'], cores: ['handy', 'mednafen_lynx'] },
  { id: 'coleco', name: 'ColecoVision', art: 'Coleco - ColecoVision', own: ['col'], shared: [...ROM, 'cv'], folders: ['colecovision', 'coleco', 'colecocolecovision'], cores: ['gearcoleco', 'bluemsx'] },
  { id: 'intv', name: 'Intellivision', art: 'Mattel - Intellivision', own: ['int'], shared: ROM, folders: ['intellivision', 'mattelintellivision'], cores: ['freeintv'] },
  { id: 'vectrex', name: 'Vectrex', art: 'GCE - Vectrex', own: ['vec'], shared: ROM, folders: ['vectrex', 'gcevectrex'], cores: ['vecx'] },
  { id: 'ws', name: 'WonderSwan', art: 'Bandai - WonderSwan', own: ['ws'], shared: ROM, folders: ['wonderswan', 'ws', 'bandaiwonderswan'], cores: ['mednafen_wswan'] },
  { id: 'wsc', name: 'WonderSwan Color', art: 'Bandai - WonderSwan Color', own: ['wsc'], shared: ROM, folders: ['wonderswancolor', 'wsc', 'bandaiwonderswancolor'], cores: ['mednafen_wswan'] },
  { id: 'c64', name: 'Commodore 64', art: 'Commodore - 64', own: ['d64', 't64', 'g64', 'x64', 'd81'], shared: ['zip', '7z', 'crt', 'prg', 'tap', 'm3u'], folders: ['c64', 'commodore64'], cores: ['vice_x64sc', 'vice_x64'] },
  { id: 'amiga', name: 'Amiga', art: 'Commodore - Amiga', own: ['adf', 'adz', 'hdf', 'dms', 'ipf'], shared: ['zip', '7z', 'lha', 'm3u'], folders: ['amiga', 'commodoreamiga', 'amiga500', 'amiga1200', 'amigacd32'], cores: ['puae', 'puae2021'] },
  { id: 'msx', name: 'MSX', art: 'Microsoft - MSX', own: ['mx1', 'mx2'], shared: [...ROM, 'dsk', 'cas', 'm3u'], folders: ['msx', 'msx1', 'msx2', 'microsoftmsx', 'microsoftmsx2'], cores: ['bluemsx', 'fmsx'] },
  { id: 'zx', name: 'ZX Spectrum', art: 'Sinclair - ZX Spectrum', own: ['tzx', 'z80', 'szx', 'scl', 'trd'], shared: ['zip', '7z', 'tap', 'sna', 'dsk'], folders: ['zxspectrum', 'spectrum', 'zx', 'sinclairzxspectrum'], cores: ['fuse'] },
  { id: 'dos', name: 'DOS', art: 'DOS', own: ['dosz'], shared: ['zip', '7z', 'conf'], folders: ['dos', 'msdos', 'pcdos', 'dosbox'], cores: ['dosbox_pure', 'dosbox_core'] },
  { id: 'scummvm', name: 'ScummVM', art: 'ScummVM', own: ['scummvm'], folders: ['scummvm'], cores: ['scummvm'] },
]

const byId = new Map(SYSTEMS.map((s) => [s.id, s]))
export const system = (id: string) => byId.get(id)
export const systemName = (id: string) => byId.get(id)?.name ?? id
const byFolder = new Map(SYSTEMS.flatMap((s) => s.folders.map((f) => [f, s.id])))
/** "Sony - PlayStation 2", "ps2" and "PlayStation 2 ROMs" are the same folder. */
export function systemOfFolder(name: string): string | undefined {
  const plain = name.replace(/[([].*?[)\]]/g, '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '')
  return byFolder.get(plain) ?? byFolder.get(plain.replace(/(roms?|isos?|games?|collection|discs?)$/, '')) ?? byFolder.get(plain.replace(/^(roms?|games?)/, ''))
}
const byExt = new Map<string, string>()
for (const s of SYSTEMS) for (const e of s.own) byExt.set(e, s.id)
export const systemOfExt = (ext: string) => byExt.get(ext)
export const plays = (s: System, ext: string) => s.own.includes(ext) || !!s.shared?.includes(ext)
