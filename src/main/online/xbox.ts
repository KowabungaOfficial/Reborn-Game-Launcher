import { spawn } from 'node:child_process'
import path from 'node:path'
import { powershellPath, run, type Env } from '../env'
import type { Fetch } from '../saves/manifest'
import { cleanTitle } from './ea'
import type { AskSignIn, Friend, Meterable, Owned, Plan, Trophy, Who } from './types'
import type { Vault } from './vault'
import type { XboxAsk } from './xboxchat'
import { chunks, FORM, form, HttpError, SignInOver, Web } from './web'

// The public id that Playnite registered with Microsoft for signing in to Xbox.
const CLIENT = '38cd2fa8-66fd-4760-afb2-405eb65d5b0c', BACK = 'https://login.live.com/oauth20_desktop.srf', SCOPE = 'Xboxlive.signin Xboxlive.offline_access'
const CATALOG = 'https://displaycatalog.mp.microsoft.com/v7.0/products', PASS = 'https://catalog.gamepass.com/sigls/v2?id=fdd9e2a7-0fee-49f6-ad69-4354098401ff&language=en-us&market=US'

interface Saved { refresh: string; token: string; hash: string; xid: string; until: number; who: Who }
interface Product { id: string; pfn?: string; title: string; cover?: string; hero?: string; download?: number; disk?: number }

const JSONH = { 'Content-Type': 'application/json' }
const tidy = (t: string) => cleanTitle(t.replace(/\((PC|Windows)( Edition)?\)|for Windows( 10)?|- Windows 10|\bWindows( 10)? Edition$/gi, '')).replace(/[\s:–-]+$/, '')
const pick = (list: any[] | undefined, key: string, kinds: string[]) => { for (const k of kinds) { const i = list?.find((x) => String(x?.[key]).toLowerCase() === k.toLowerCase()); if (i) return String(i.url ?? i.Uri).replace(/^\/\//, 'https://').replace(/^http:/, 'https:') } return undefined }

/** One product of Microsoft's store, as its catalogue describes it. */
export function product(p: any): Product | null {
  const text = p?.LocalizedProperties?.[0]
  if (!p?.ProductId || !text?.ProductTitle) return null
  const packs: any[] = (p.DisplaySkuAvailabilities ?? []).flatMap((s: any) => s?.Sku?.Properties?.Packages ?? []), pc = packs.filter((x) => (x.PlatformDependencies ?? []).some((d: any) => /^Windows\.(Desktop|Universal)$/i.test(d?.PlatformName)))
  if (packs.length && !pc.length) return null
  const best = pc.sort((a, b) => (b.MaxDownloadSizeInBytes ?? 0) - (a.MaxDownloadSizeInBytes ?? 0))[0]
  return { id: p.ProductId, pfn: best?.PackageFamilyName ?? p.Properties?.PackageFamilyName, title: tidy(text.ProductTitle), cover: pick(text.Images, 'ImagePurpose', ['Poster', 'BoxArt']), hero: pick(text.Images, 'ImagePurpose', ['SuperHeroArt', 'TitledHeroArt']), download: best?.MaxDownloadSizeInBytes || undefined, disk: best?.MaxInstallSizeInBytes || undefined }
}

/** Why Microsoft's store said no. */
export function storeError(code: string): string {
  const c = code.toUpperCase().replace(/^0X/, '')
  if (['803F8001', '803FB005', '803FB107', '803F8003', '87E10BD0'].includes(c)) return 'Microsoft’s store says this account has no licence for the game. Is Game Pass active, and is the Microsoft Store app signed in with the same account?'
  if (['80070070', '87E00005'].includes(c)) return 'There isn’t enough free space on this drive.'
  if (['80070005', '80073D02'].includes(c)) return 'Windows didn’t allow it. Close the game and the Xbox app, then try again.'
  if (/^8007(2EE|2EFD|2EFE|2EFF|2F|274)|^80072/.test(c)) return 'Microsoft’s store can’t be reached right now.'
  return `Microsoft’s store refused (0x${c}). Open the Microsoft Store once, then try again.`
}

const q = (s: string) => `'${s.replace(/'/g, "''")}'`
/** Windows' own service for store games, reached from Windows PowerShell, which every Windows has. */
const PRELUDE = `
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.ApplicationModel.Store.Preview.InstallControl.AppInstallManager,Windows.ApplicationModel.Store.Preview.InstallControl,ContentType=WindowsRuntime]
$null = [Windows.ApplicationModel.Store.Preview.InstallControl.AppInstallItem,Windows.ApplicationModel.Store.Preview.InstallControl,ContentType=WindowsRuntime]
$null = [Windows.ApplicationModel.Store.Preview.InstallControl.AppInstallOptions,Windows.ApplicationModel.Store.Preview.InstallControl,ContentType=WindowsRuntime]
$null = [Windows.Management.Deployment.PackageManager,Windows.Management.Deployment,ContentType=WindowsRuntime]
$asTask = @([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Await($op, [Type]$type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $null = $t.Wait(-1); $t.Result }
function Code($e) { while ($e.InnerException) { $e = $e.InnerException }; '0x{0:X8}' -f $e.HResult }
function Say($o) { [Console]::Out.WriteLine((ConvertTo-Json -Compress -InputObject $o)); [Console]::Out.Flush() }
$m = New-Object Windows.ApplicationModel.Store.Preview.InstallControl.AppInstallManager
`
/** Starts the download, or goes on with it, and reports every second. The service itself doesn't need this script. */
export const installScript = (id: string, drive: string, repair: boolean) => `${PRELUDE}
$id = ${q(id)}; $drive = ${q(drive)}
$list = [System.Collections.Generic.IReadOnlyList\`1].MakeGenericType([Windows.ApplicationModel.Store.Preview.InstallControl.AppInstallItem])
try {
  try { $null = Await ($m.GetFreeUserEntitlementAsync($id, '', '')) ([Windows.ApplicationModel.Store.Preview.InstallControl.GetEntitlementResult,Windows.ApplicationModel.Store.Preview.InstallControl,ContentType=WindowsRuntime]) } catch { }
  $o = New-Object Windows.ApplicationModel.Store.Preview.InstallControl.AppInstallOptions
  $quiet = [Windows.ApplicationModel.Store.Preview.InstallControl.AppInstallationToastNotificationMode,Windows.ApplicationModel.Store.Preview.InstallControl,ContentType=WindowsRuntime]::NoToast
  try { $o.InstallInProgressToastNotificationMode = $quiet; $o.CompletedInstallToastNotificationMode = $quiet } catch { }
  ${repair ? '$o.Repair = $true' : `if ($drive) {
    $v = @((New-Object Windows.Management.Deployment.PackageManager).FindPackageVolumes() | Where-Object { -not $_.IsOffline -and ([string]$_.PackageStorePath).StartsWith($drive, 'OrdinalIgnoreCase') })[0]
    if ($v) { $o.TargetVolume = $v } else { Say @{ x = 'volume' }; exit 3 }
  }`}
  $items = @()
  for ($i = 0; $i -lt 3; $i++) {
    $items = @(Await ($m.StartProductInstallAsync($id, '', 'RebornGameLauncher', '', $o)) $list)
    $states = @($items | ForEach-Object { [int]$_.GetCurrentStatus().InstallState })
    if ($states | Where-Object { $_ -eq 7 -or $_ -eq 9 }) { $m.Cancel($id); Start-Sleep -Seconds 2 }
    elseif ($states | Where-Object { $_ -eq 8 -or ($_ -ge 10 -and $_ -le 13) }) { $m.Restart($id); break }
    else { break }
  }
  if (-not $items.Count) { Say @{ x = 'nothing' }; exit 4 }
} catch { Say @{ x = 'refused'; e = (Code $_.Exception) }; exit 2 }
while ($true) {
  $p = 0; $b = [uint64]0; $t = [uint64]0; $done = $true; $state = 0
  foreach ($i in $items) {
    $s = $i.GetCurrentStatus(); $n = [int]$s.InstallState
    if ($n -eq 9 -or ($s.ErrorCode -and $s.ErrorCode.HResult -lt 0)) { Say @{ x = 'failed'; e = (Code $s.ErrorCode) }; exit 2 }
    if ($n -eq 7) { Say @{ x = 'cancelled' }; exit 5 }
    if ($n -ne 6 -and $s.PercentComplete -lt 100) { $done = $false; $state = $n }
    $p += $s.PercentComplete; $b += $s.BytesDownloaded; $t += $s.DownloadSizeInBytes
  }
  Say @{ p = $p / $items.Count; b = $b; t = $t; s = $state }
  if ($done) { exit 0 }
  Start-Sleep -Seconds 1
}`
const tellScript = (id: string, what: 'Pause' | 'Cancel') => `${PRELUDE}\n$m.${what}(${q(id)})`

/** Runs a script and hands over its lines as they come. */
export type Stream = (script: string, line: (l: string) => void, signal: AbortSignal) => Promise<number>
export const streamPowershell: Stream = (script, line, signal) => new Promise((ok, no) => {
  const p = spawn(powershellPath(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(`$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8;${script}`, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  let buf = ''
  const stop = () => p.kill()
  signal.addEventListener('abort', stop, { once: true })
  p.stdout!.setEncoding('utf8').on('data', (d: string) => { buf += d; const l = buf.split(/\r?\n/); buf = l.pop()!; for (const x of l) if (x.trim()) line(x.trim()) })
  p.once('error', () => { signal.removeEventListener('abort', stop); no(new Error('Windows PowerShell can’t be started, which this needs.')) })
  p.once('close', (c) => { signal.removeEventListener('abort', stop); if (buf.trim()) line(buf.trim()); ok(c ?? 1) })
})

/** Xbox: the account, and the games that Windows' own store service puts on this PC. */
export class Xbox {
  readonly id = 'xbox' as const
  readonly name = 'Xbox'
  private web: Web
  private titles = new Map<string, string>()
  private products = new Map<string, Product>()

  constructor(private vault: Vault, fetch: Fetch, private env: Env, private o: { stream?: Stream; elevated?(script: string): Promise<void> } = {}) { this.web = new Web(fetch, 'Xbox') }

  private get saved() { return this.vault.get<Saved>('xbox') }
  who(): Who | undefined { return this.saved?.who }

  async signIn(ask: AskSignIn): Promise<Who> {
    const code = await ask({ store: 'Xbox', partition: 'signin-xbox', url: `https://login.live.com/oauth20_authorize.srf?${form({ client_id: CLIENT, response_type: 'code', approval_prompt: 'auto', scope: SCOPE, redirect_uri: BACK })}`, found: (url) => (url.startsWith(BACK) ? new URL(url).searchParams.get('code') ?? undefined : undefined) })
    const s = await this.trade({ grant_type: 'authorization_code', code })
    const who: Who = { id: s.xid, name: 'Xbox' }
    try {
      const r = await this.web.json('https://profile.xboxlive.com/users/batch/profile/settings', { method: 'POST', headers: { ...this.head(s), ...JSONH }, body: JSON.stringify({ settings: ['GameDisplayPicRaw', 'Gamertag'], userIds: [s.xid] }) }), of = (k: string) => r?.profileUsers?.[0]?.settings?.find((x: any) => x.id === k)?.value
      who.name = of('Gamertag') ?? who.name
      who.avatar = of('GameDisplayPicRaw')?.replace(/^http:/, 'https:')
    } catch { /* the name is only for show */ }
    await this.vault.set('xbox', { ...s, who } satisfies Saved)
    return who
  }
  async signOut() { this.titles.clear(); await this.vault.set('xbox', null) }

  /** Three steps: Microsoft's sign-in, the Xbox profile that belongs to it, and the right to ask Xbox for things. */
  private async trade(what: Record<string, string>): Promise<Omit<Saved, 'who'>> {
    const t = await this.web.json('https://login.live.com/oauth20_token.srf', { method: 'POST', headers: FORM, body: form({ ...what, scope: SCOPE, client_id: CLIENT, redirect_uri: BACK }) }).catch((e) => { if (e instanceof HttpError && [400, 401].includes(e.status)) throw new SignInOver('Xbox'); throw e })
    const head = { ...JSONH, 'x-xbl-contract-version': '1' }
    const u = await this.web.json('https://user.auth.xboxlive.com/user/authenticate', { method: 'POST', headers: head, body: JSON.stringify({ RelyingParty: 'http://auth.xboxlive.com', TokenType: 'JWT', Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: `d=${t.access_token}` } }) })
    const x = await this.web.json('https://xsts.auth.xboxlive.com/xsts/authorize', { method: 'POST', headers: head, body: JSON.stringify({ RelyingParty: 'http://xboxlive.com', TokenType: 'JWT', Properties: { SandboxId: 'RETAIL', UserTokens: [u.Token] } }) })
      .catch((e) => { const n = e instanceof HttpError && Number(e.body?.XErr); throw n === 2148916233 ? new Error('This Microsoft account has no Xbox profile yet. Make one on xbox.com, then sign in again.') : n === 2148916238 ? new Error('This is a child’s account. An adult has to add it to a family on xbox.com first.') : e })
    const me = x?.DisplayClaims?.xui?.[0]
    if (!x?.Token || !me?.uhs) throw new Error('Xbox didn’t say who signed in. Try again.')
    return { refresh: t.refresh_token, token: x.Token, hash: me.uhs, xid: String(me.xid), until: Date.parse(x.NotAfter) || Date.now() + 8 * 3600_000 }
  }
  private head(s: Omit<Saved, 'who'>, version = 2) { return { Authorization: `XBL3.0 x=${s.hash};${s.token}`, 'x-xbl-contract-version': String(version), 'Accept-Language': 'en-US', Accept: 'application/json' } }

  private renewing: Promise<Saved> | null = null
  private session(fresh = false): Promise<Saved> {
    const s = this.saved
    if (!s) return Promise.reject(new SignInOver('Xbox'))
    if (!fresh && s.until > Date.now() + 10 * 60_000) return Promise.resolve(s)
    return (this.renewing ??= (async () => { const n = { ...s, ...(await this.trade({ grant_type: 'refresh_token', refresh_token: s.refresh })) }; if (this.saved) await this.vault.set('xbox', n); return n })().finally(() => { this.renewing = null }))
  }
  private async call<T = any>(url: (xid: string) => string, o: { method?: string; body?: unknown; version?: number } = {}): Promise<T> {
    const go = (s: Saved) => this.web.json<T>(url(s.xid), { method: o.method ?? (o.body ? 'POST' : 'GET'), headers: { ...this.head(s, o.version), ...(o.body ? JSONH : {}) }, body: o.body ? JSON.stringify(o.body) : undefined })
    try { return await go(await this.session()) } catch (e) { if (e instanceof HttpError && e.status === 401) return go(await this.session(true)); throw e }
  }

  // ------------------------------------------------------------ games

  /** Every PC game that was played with this account. Xbox has no list of what was only bought. */
  async owned(pass = false): Promise<Owned[]> {
    const ask = (d: string) => this.call((x) => `https://titlehub.xboxlive.com/users/xuid(${x})/titles/titlehistory/decoration/${d}`)
    const r = await ask('achievement,detail,image').catch((e) => { if (e instanceof HttpError && e.status === 400) return ask('detail'); throw e })
    const mine = (r?.titles ?? []).filter((t: any) => t?.pfn && t.type === 'Game' && t.devices?.includes('PC')), out = new Map<string, Owned>()
    for (const t of mine) {
      this.titles.set(t.pfn, String(t.titleId))
      out.set(t.pfn, { id: t.pfn, title: tidy(t.name), ids: [t.pfn], cover: pick(t.images, 'type', ['Poster', 'BoxArt']) ?? undefined, hero: pick(t.images, 'type', ['SuperHeroArt', 'TitledHeroArt', 'BrandedKeyArt']), last: Date.parse(t.titleHistory?.lastTimePlayed) || undefined })
    }
    if (pass) for (const p of await this.pass()) if (p.pfn && !out.has(p.pfn)) out.set(p.pfn, { id: p.pfn, title: p.title, ids: [p.pfn], cover: p.cover, hero: p.hero })
    return [...out.values()]
  }

  private passed: { at: number; list: Product[] } | null = null
  /** What PC Game Pass has in it right now. */
  private async pass(): Promise<Product[]> {
    if (this.passed && Date.now() - this.passed.at < 12 * 3600_000) return this.passed.list
    const ids: string[] = ((await this.web.json<any[]>(PASS)) ?? []).map((x) => x?.id).filter(Boolean), list: Product[] = []
    for (const part of chunks(ids, 20)) for (const p of (await this.web.json(`${CATALOG}?${form({ bigIds: part.join(','), market: 'US', languages: 'en-US' })}`))?.Products ?? []) { const x = product(p); if (x?.pfn) { list.push(x); this.products.set(x.pfn, x) } }
    this.passed = { at: Date.now(), list }
    return list
  }

  async minutes(ids: string[]): Promise<Map<string, { minutes: number; last?: number }>> {
    const out = new Map<string, { minutes: number; last?: number }>(), by = new Map(ids.filter((i) => this.titles.has(i)).map((i) => [this.titles.get(i)!, i]))
    for (const part of chunks([...by.keys()], 100)) {
      const r = await this.call(() => 'https://userstats.xboxlive.com/batch', { body: { arrangebyfield: 'xuid', stats: part.map((t) => ({ name: 'MinutesPlayed', titleid: t })), xuids: [this.saved!.xid] } })
      for (const s of r?.statlistscollection?.[0]?.stats ?? []) { const id = by.get(String(s.titleid)), n = Number(s.value); if (id && n > 0) out.set(id, { minutes: n }) }
    }
    return out
  }

  async trophies(id: string): Promise<Trophy[]> {
    let title = this.titles.get(id)
    if (!title) {
      title = String((await this.call(() => 'https://titlehub.xboxlive.com/titles/batch/decoration/detail', { body: { pfns: [id], windowsPhoneProductIds: [] } }).catch(() => null))?.titles?.[0]?.titleId ?? '')
      if (!title) return []
      this.titles.set(id, title)
    }
    const r = await this.call((x) => `https://achievements.xboxlive.com/users/xuid(${x})/achievements?titleId=${title}&maxItems=1000`).catch((e) => { if (e instanceof HttpError && [400, 403, 404].includes(e.status)) return null; throw e })
    return (r?.achievements ?? []).map((a: any): Trophy => {
      const done = a.progressState === 'Achieved', at = Date.parse(a.progression?.timeUnlocked), icon = a.mediaAssets?.find((m: any) => m.type === 'Icon')?.url
      return { id: String(a.id), name: a.name, about: (done ? a.description : a.lockedDescription || a.description) || undefined, icon, gray: icon, done, at: done && at > 0 ? at : undefined, hidden: !!a.isSecret && !done, rarity: a.rarity?.currentPercentage ?? undefined }
    })
  }

  /** For the messages: Xbox' chat takes the same key. */
  readonly chat: XboxAsk = (url, o = {}) => this.call(() => url, { version: 1, ...o })
  get xid() { return this.saved?.xid }

  async friends(): Promise<Friend[]> {
    const r = await this.call(() => 'https://peoplehub.xboxlive.com/users/me/people/social/decoration/detail,preferredColor,presenceDetail', { version: 5 }).catch((e) => { if (e instanceof HttpError && [400, 403, 404].includes(e.status)) return null; throw e })
    return (r?.people ?? []).map((p: any): Friend => {
      const on = p.presenceState === 'Online', d = (p.presenceDetails ?? []).find((x: any) => x?.IsGame && x.State === 'Active') ?? (p.presenceDetails ?? []).find((x: any) => x?.IsPrimary && x.State === 'Active' && !/^(home|online|xbox app|dashboard)$/i.test(x.PresenceText ?? ''))
      const text = d && String(d.PresenceText ?? '').split(' - '), game = on && d?.IsGame !== false ? text?.[0]?.trim() || undefined : undefined
      return { id: String(p.xuid), name: p.modernGamertag || p.gamertag, avatar: p.displayPicRaw?.replace(/^http:/, 'https:'), state: game ? 'playing' : on ? 'online' : 'offline', game, note: text?.slice(1).join(' - ') || undefined, last: Date.parse(p.lastSeenDateTimeUtc) || undefined }
    })
  }

  // ------------------------------------------------------------ on this PC

  private async product(pfn: string): Promise<Product> {
    const have = this.products.get(pfn)
    if (have) return have
    const r = await this.web.json(`${CATALOG}/lookup?${form({ alternateId: 'PackageFamilyName', Value: pfn, market: 'US', languages: 'en-US' })}`).catch((e) => { if (e instanceof HttpError && [400, 404].includes(e.status)) return null; throw e })
    const p = (r?.Products ?? []).map(product).find((x: Product | null) => x)
    if (!p) throw new Error('Microsoft’s store doesn’t have this game for PCs any more.')
    this.products.set(pfn, p)
    return p
  }
  async page(pfn: string): Promise<string> { const p = await this.product(pfn).catch(() => null); return p ? `msxbox://game/?productId=${p.id}` : 'msxbox://' }
  async plan(pfn: string): Promise<Plan> { const p = await this.product(pfn); return { download: p.download, disk: p.disk } }

  /** Drives that Windows can put games on: every fixed drive in its own format. */
  async drives(): Promise<{ path: string; free?: number }[]> {
    const out = await this.env.powershell(`ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Where-Object { $_.FileSystem -eq 'NTFS' } | ForEach-Object { [pscustomobject]@{ d = $_.DeviceID; f = $_.FreeSpace } })`).catch(() => '')
    const rows: any[] = (() => { try { return [JSON.parse(out)].flat() } catch { return [] } })()
    return rows.filter((r) => /^[A-Z]:$/i.test(r?.d)).map((r) => ({ path: `${r.d}\\`, free: Number(r.f) || undefined }))
  }

  async install(o: { pfn: string; title: string; base: string; kind: 'install' | 'repair' | 'update'; signal: AbortSignal; tell(m: Meterable): void }): Promise<void> {
    o.tell({ note: 'Asking Windows for it' })
    const p = await this.product(o.pfn), drive = o.base ? path.win32.parse(o.base).root : '', stream = this.o.stream ?? streamPowershell
    for (let added = false; ; added = true) {
      let end: any = null, last = { at: Date.now(), b: 0 }, speed = 0
      const code = await stream(installScript(p.id, drive, o.kind === 'repair'), (l) => {
        let m: any
        try { m = JSON.parse(l) } catch { return }
        if (m.x) { end = m; return }
        const now = Date.now(), total = m.t || p.download, share = m.t ? Math.min(1, m.b / m.t) : Math.max(0, m.p) / 100
        if (m.b > last.b) { if (last.b) speed = speed * 0.7 + (((m.b - last.b) * 1000) / Math.max(1, now - last.at)) * 0.3; last = { at: now, b: m.b } } else if (now - last.at > 15_000) speed = 0
        o.tell({ share, got: m.b || undefined, total, speed: speed ? Math.round(speed) : undefined, left: speed > 1000 && m.t ? Math.round((m.t - m.b) / speed) : undefined, note: m.s === 2 ? 'Checking your licence' : m.s === 5 || (m.t && m.b >= m.t) ? 'Windows is installing it' : m.p === 0 && !m.b ? 'Waiting for Windows' : [8, 10, 11, 12].includes(m.s) ? 'Windows has paused it' : undefined })
      }, o.signal)
      if (o.signal.aborted) throw new Error('stopped')
      if (code === 0 && !end) return
      if (end?.x === 'volume' && !added) { o.tell({ note: 'Getting the drive ready' }); await this.o.elevated?.(`Add-AppxVolume -Path ${q(drive)}`); continue }
      if (end?.x === 'volume') throw new Error(`Windows can’t put store games on drive ${drive.slice(0, 2)}. Pick another drive.`)
      if (end?.x === 'cancelled') throw new Error('The download was cancelled in Windows.')
      // Some PCs don't let other programs use the service. Windows' own installer may still do it.
      if (!end || (end.x === 'refused' && /80070005|80040154|80131501/i.test(end.e ?? '')) || end.x === 'nothing') { if (await this.winget(p.id, o)) return }
      throw new Error(end?.e ? storeError(end.e) : 'Windows’ store service didn’t answer. Open the Microsoft Store once, then try again.')
    }
  }
  private async winget(id: string, o: { signal: AbortSignal; tell(m: Meterable): void }): Promise<boolean> {
    if (this.env.platform !== 'win32') return false
    o.tell({ note: 'Windows is downloading it', share: undefined })
    try { await run('winget.exe', ['install', '--id', id, '--source', 'msstore', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity', '--silent'], 12 * 3600_000); return true } catch { return false }
  }

  async pause(pfn: string) { await this.env.powershell(tellScript((await this.product(pfn)).id, 'Pause')).catch(() => {}) }
  async cancel(pfn: string) { await this.env.powershell(tellScript((await this.product(pfn)).id, 'Cancel')).catch(() => {}) }
  /** Windows takes it off for this person, saves in the cloud stay. */
  async remove(pfn: string) {
    const out = await this.env.powershell(`$ErrorActionPreference = 'Stop'; try { Get-AppxPackage | Where-Object { $_.PackageFamilyName -eq ${q(pfn)} } | Remove-AppxPackage; 'ok' } catch { $_.Exception.Message }`, 10 * 60_000)
    if (!/^ok\s*$/m.test(out)) throw new Error('Windows couldn’t uninstall it. Close the game and try again.')
  }
}
