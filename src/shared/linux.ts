/** Which Linux this is, as far as installing programs goes. */
export type Family = 'arch' | 'debian' | 'fedora' | 'suse' | 'atomic' | 'steamos' | 'nixos' | 'void' | 'solus' | 'gentoo' | 'alpine' | 'other'
export interface Distro { name: string; family: Family; id: string; /** Steam came with the system. */ steam?: boolean }

/** Reads /etc/os-release. `image`: the system itself can't be changed, as on Bazzite or Fedora Silverblue. */
export function distroOf(text: string, image = false): Distro {
  const v = (k: string) => new RegExp(`^${k}=["']?([^"'\n]*)`, 'm').exec(text)?.[1]?.trim() ?? ''
  const id = v('ID').toLowerCase(), all = [id, ...v('ID_LIKE').toLowerCase().split(/\s+/)], name = v('PRETTY_NAME') || v('NAME') || 'Linux', is = (...x: string[]) => all.some((a) => x.includes(a) || x.some((y) => y.endsWith('*') && a.startsWith(y.slice(0, -1))))
  const family: Family = id === 'steamos' || id === 'chimeraos' ? 'steamos' : id === 'nixos' ? 'nixos' : image ? 'atomic' : is('artix') ? 'other' : is('arch', 'archlinux', 'cachyos', 'manjaro') ? 'arch' : is('debian', 'ubuntu') ? 'debian'
    : is('fedora', 'rhel', 'centos') ? 'fedora' : is('suse', 'opensuse*', 'sles') ? 'suse' : is('void') ? 'void' : is('solus') ? 'solus' : is('gentoo') ? 'gentoo' : is('alpine') ? 'alpine' : 'other'
  return { name, family, id, steam: family === 'steamos' || /bazzite/.test(`${id} ${v('VARIANT_ID').toLowerCase()} ${v('IMAGE_ID').toLowerCase()}`) || undefined }
}

/** Launchers that have a version for Linux. All of them are on Flathub, and Valve has Steam in most systems' own lists. */
export const LINUX_APPS = [
  { id: 'steam', name: 'Steam', about: 'Valve’s own app. Steam games need it.', flatpak: 'com.valvesoftware.Steam', bin: ['steam'], nix: '' },
  { id: 'itch', name: 'itch', about: 'itch.io’s own app.', flatpak: 'io.itch.itch', bin: ['itch'], nix: 'itch' },
] as const

const FUSION = (part: string) => `https://mirrors.rpmfusion.org/${part}/fedora/rpmfusion-${part}-release-$(rpm -E %fedora).noarch.rpm`
/** One command that installs all of them. It is a single one, so that asking for the password doesn't swallow the rest. */
export function linuxCommand(d: Distro, ids: string[]): { text: string; how: 'terminal' | 'file' } {
  const want = LINUX_APPS.filter((a) => ids.includes(a.id) && !(a.id === 'steam' && d.steam)), steam = want.some((a) => a.id === 'steam')
  if (!want.length) return { text: '', how: 'terminal' }
  if (d.family === 'nixos') {
    const pk = want.map((a) => a.nix).filter(Boolean)
    return { how: 'file', text: [...(steam ? ['nixpkgs.config.allowUnfree = true;', 'programs.steam.enable = true;'] : []), ...(pk.length ? [`environment.systemPackages = with pkgs; [ ${pk.join(' ')} ];`] : [])].join('\n') }
  }
  // Steam from the system's own list where there is one, everything else from Flathub: those are the versions that their makers look after.
  let own = steam
  const flat = want.filter((a) => a.id !== 'steam'), need = (steamToo: boolean) => { own = steamToo && steam; return flat.length || (steam && !own) ? ' flatpak' : '' }, out: string[] = []
  if (d.family === 'arch') {
    const f = need(true)
    // Steam needs 32-bit parts, which plain Arch keeps on a list that is switched off.
    if (own) out.push('(grep -q \'^\\[multilib\\]\' /etc/pacman.conf || printf \'\\n[multilib]\\nInclude = /etc/pacman.d/mirrorlist\\n\' | sudo tee -a /etc/pacman.conf > /dev/null)')
    out.push(`sudo pacman -Syu --needed${own ? ' steam' : ''}${f}`)
  } else if (d.family === 'debian') {
    const f = need(true)
    if (own) out.push('sudo dpkg --add-architecture i386', 'sudo apt update', `sudo apt install -y curl${f}`, 'curl -fLo /tmp/steam.deb https://cdn.akamai.steamstatic.com/client/installer/steam.deb', 'sudo apt install -y /tmp/steam.deb')
    else out.push('sudo apt update', `sudo apt install -y${f}`)
  } else if (d.family === 'fedora') {
    const real = ['fedora', 'nobara'].includes(d.id), f = need(real)
    if (own && d.id === 'fedora') out.push(`sudo dnf install -y ${FUSION('free')} ${FUSION('nonfree')}`)
    if (own || f) out.push(`sudo dnf install -y${own ? ' steam' : ''}${f}`)
  } else if (d.family === 'suse') {
    const f = need(/tumbleweed|slowroll/.test(d.id))
    out.push(`sudo zypper --non-interactive install${own ? ' steam' : ''}${f}`)
  } else if (d.family === 'void') {
    const f = need(true)
    if (own) out.push('sudo xbps-install -Sy void-repo-nonfree void-repo-multilib void-repo-multilib-nonfree')
    out.push(`sudo xbps-install -Sy${own ? ' steam' : ''}${f}`)
  } else if (d.family === 'solus') { const f = need(true); out.push(`sudo eopkg install -y${own ? ' steam' : ''}${f}`) } else {
    need(false)
    if (d.family === 'gentoo') out.push('sudo emerge --noreplace sys-apps/flatpak')
    if (d.family === 'alpine') out.push('doas apk add flatpak')
  }
  const apps = [...(steam && !own ? [LINUX_APPS[0].flatpak] : []), ...flat.map((a) => a.flatpak)]
  if (apps.length) out.push('flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo', `flatpak install --user -y flathub ${apps.join(' ')}`)
  return { text: out.join(' && \\\n'), how: 'terminal' }
}
