import fs from 'node:fs/promises'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import type { CloudPrompt, ConnectMethod } from '../../shared/types'
import { providerById, type Provider } from '../../shared/providers'
import type { Env } from '../env'
import { isDir, readJson, subdirs } from '../fsx'
import { RcloneCloud, type Rclone, explain } from './rclone'

export interface CloudConfig { provider: string; method: ConnectMethod; remote?: string; bucket?: string; path?: string; account?: string }

export interface ConnectUi {
  status(message: string, link?: string): void
  ask(p: CloudPrompt): Promise<string>
  open(url: string): void
  cancelled(): boolean
  fetch(url: string, init?: any): Promise<Response>
  deviceName: string
}

/** What rclone calls each cloud, and how the form fields map to its settings. */
function rcloneConfig(p: Provider, v: Record<string, string>): { type: string; parameters: Record<string, unknown> } {
  const url = (s: string) => (/^https?:\/\//i.test(s) ? s : `https://${s}`)
  const drop = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, x]) => x !== undefined && x !== ''))
  switch (p.id) {
    case 'gdrive': return { type: 'drive', parameters: drop({ scope: 'drive.file', client_id: v.client_id, client_secret: v.client_secret }) }
    case 'onedrive': return { type: 'onedrive', parameters: {} }
    case 'dropbox': return { type: 'dropbox', parameters: {} }
    case 'box': return { type: 'box', parameters: {} }
    case 'pcloud': return { type: 'pcloud', parameters: {} }
    case 'jottacloud': return { type: 'jottacloud', parameters: {} }
    case 'icloud': return { type: 'iclouddrive', parameters: { service: 'drive', apple_id: v.apple_id, password: v.password } }
    case 'proton': return { type: 'protondrive', parameters: drop({ username: v.username, password: v.password, '2fa': v['2fa'] }) }
    case 'mega': return { type: 'mega', parameters: drop({ user: v.email, pass: v.password, '2fa': v['2fa'] }) }
    case 'filen': return { type: 'filen', parameters: { email: v.email, password: v.password, api_key: v.api_key } }
    case 'internxt': return { type: 'internxt', parameters: { email: v.email, pass: v.password } }
    case 'koofr': return { type: 'koofr', parameters: { provider: 'koofr', user: v.email, password: v.password } }
    case 'icedrive': return { type: 'webdav', parameters: { url: 'https://webdav.icedrive.io', vendor: 'other', user: v.email, pass: v.password } }
    case 'webdav': return { type: 'webdav', parameters: drop({ url: url(v.url!), vendor: 'other', user: v.user, pass: v.password }) }
    case 'nextcloud': return { type: 'webdav', parameters: { url: v.dav, vendor: 'nextcloud', user: v.user, pass: v.password } }
    case 'idrive':
    case 's3': return {
      type: 's3',
      parameters: drop({ provider: p.id === 'idrive' ? 'IDrive' : 'Other', access_key_id: v.access_key_id, secret_access_key: v.secret_access_key, endpoint: url(v.endpoint!), region: v.region, no_check_bucket: 'true' }),
    }
  }
  throw new Error(`${p.name} can’t sign in directly.`)
}

/** Answers for the questions rclone asks along the way; everything else goes to the person. */
function knownAnswer(p: Provider, name: string, v: Record<string, string>): string | undefined {
  switch (name) {
    case 'config_is_local': return 'true'
    case 'config_shared_client_id': return 'true'
    case 'config_type': return p.id === 'onedrive' ? 'onedrive' : 'standard'
    case 'config_login_token': return v.token
    case 'config_drive_ok': return 'true'
    case 'config_change_team_drive': return 'false'
  }
  return undefined
}

const FRIENDLY: Record<string, Partial<CloudPrompt>> = {
  config_2fa: { label: 'Code from your device', help: 'Type the code Apple sent to your devices, or type “sms” to get it as a text message.' },
  '2fa': { label: 'Two-factor code' },
  config_driveid: { label: 'Which drive should hold your saves?' },
}

async function runConfig(rc: Rclone, p: Provider, name: string, v: Record<string, string>, ui: ConnectUi) {
  const { type, parameters } = rcloneConfig(p, v)
  const opt = { nonInteractive: true, obscure: true }
  let r = await rc.call('config/create', { name, type, parameters, opt }, 0)
  for (let step = 0; r?.State && step < 40; step++) {
    if (ui.cancelled()) throw new Error('cancelled')
    let result = ''
    const o = r.Option
    if (r.Error) ui.status(String(r.Error).split('\n')[0]!)
    if (o) {
      const known = knownAnswer(p, o.Name, v)
      const examples: { value: string; label: string }[] = (o.Examples ?? []).map((e: any) => ({ value: String(e.Value), label: String(e.Help || e.Value).split('\n')[0] }))
      if (known !== undefined && !(r.Error && o.Name === 'config_login_token')) result = known
      else if (o.Name === 'config_driveid' && examples.length === 1) result = examples[0]!.value
      else if (o.DefaultStr && !o.Required && o.Name !== 'config_driveid') result = o.DefaultStr
      else {
        ui.status('One more thing before you’re connected.')
        const f = FRIENDLY[o.Name] ?? {}
        result = await ui.ask({ label: f.label ?? String(o.Help || o.Name).split('\n')[0]!, help: f.help ?? (r.Error ? String(r.Error) : undefined), options: examples.length ? examples : undefined, secret: !!o.IsPassword })
      }
      if (o.Name === 'config_is_local') ui.status(`Finish signing in to ${p.name} in your browser.`)
    }
    r = await rc.call('config/update', { name, parameters: {}, opt: { ...opt, continue: true, state: r.State, result } }, 0)
  }
}

/** Nextcloud's own "approve this app" page: the person never types a password here. */
export async function nextcloudLogin(address: string, ui: ConnectUi): Promise<{ dav: string; user: string; password: string; account: string }> {
  let server = address.trim().replace(/\/+$/, '').replace(/\/(index\.php|apps|login)(\/.*)?$/i, '')
  if (!/^https?:\/\//i.test(server)) server = `https://${server}`
  const headers = { 'User-Agent': `Reborn Game Launcher on ${ui.deviceName}`, 'OCS-APIRequest': 'true' }
  let start: any
  try {
    const r = await ui.fetch(`${server}/index.php/login/v2`, { method: 'POST', headers })
    if (!r.ok) throw new Error(String(r.status))
    start = await r.json()
    if (!start?.poll?.token || !/^https?:\/\//.test(start.login)) throw new Error('unexpected answer')
  } catch {
    throw new Error('No Nextcloud answered at that address. Check it in your browser first.')
  }
  ui.open(start.login)
  ui.status('Approve Reborn Game Launcher in your browser.', start.login)
  const until = Date.now() + 20 * 60_000
  while (Date.now() < until) {
    if (ui.cancelled()) throw new Error('cancelled')
    await new Promise((r) => setTimeout(r, 1500))
    const r = await ui.fetch(start.poll.endpoint, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' }, body: `token=${encodeURIComponent(start.poll.token)}`,
    }).catch(() => null)
    if (!r?.ok) continue
    const got: any = await r.json()
    const root = String(got.server || server).replace(/\/+$/, '')
    const auth = 'Basic ' + Buffer.from(`${got.loginName}:${got.appPassword}`).toString('base64')
    // People can sign in with an email; the file address needs the real user id.
    const me: any = await ui.fetch(`${root}/ocs/v2.php/cloud/user?format=json`, { headers: { ...headers, Authorization: auth } }).then((x) => x.json()).catch(() => null)
    const id = me?.ocs?.data?.id ?? got.loginName
    return { dav: `${root}/remote.php/dav/files/${encodeURIComponent(id)}`, user: got.loginName, password: got.appPassword, account: `${id} on ${new URL(root).host}` }
  }
  throw new Error('The sign-in took too long. Try again.')
}

export const cleanFolder = (s: string) => s.replace(/[\\:*?"<>|]/g, '').split('/').map((x) => x.trim()).filter((x) => x && x !== '.' && x !== '..').join('/') || 'Launcher'

export function openCloud(rc: Rclone, c: CloudConfig, folder: string): RcloneCloud {
  const p = providerById(c.provider)!
  const sub = cleanFolder(folder)
  if (c.method === 'folder') {
    const base = c.path!
    return new RcloneCloud(rc, path.join(base, ...sub.split('/')), p.name, async () => {
      if (!(await isDir(base))) throw new Error(`the folder ${base} isn’t there right now`)
    })
  }
  return new RcloneCloud(rc, c.bucket ? `${c.remote}:${c.bucket}/${sub}` : `${c.remote}:${sub}`, p.name)
}

/** Writes, reads back and deletes a tiny file, so "connected" means saves will really go through. */
async function prove(cloud: RcloneCloud, tmpDir: string) {
  await fs.mkdir(tmpDir, { recursive: true })
  const name = `check-${randomBytes(4).toString('hex')}.txt`
  const a = path.join(tmpDir, name), b = path.join(tmpDir, `back-${name}`)
  const text = `Reborn Game Launcher connection check ${new Date().toISOString()}`
  await fs.writeFile(a, text)
  try {
    await cloud.upload(a, name)
    await cloud.download(name, b)
    if ((await fs.readFile(b, 'utf8')) !== text) throw new Error('The cloud gave back something else than what was uploaded.')
    await cloud.remove(name)
  } finally { await Promise.all([a, b].map((f) => fs.rm(f, { force: true }))) }
}

export async function connect(rc: Rclone, id: string, method: ConnectMethod, values: Record<string, string>, folder: string, tmpDir: string, ui: ConnectUi): Promise<CloudConfig> {
  const p = providerById(id)
  if (!p || !p.methods.includes(method)) throw new Error('Unknown cloud.')
  const v = Object.fromEntries(Object.entries(values).map(([k, x]) => [k, String(x).trim()]))
  if (method === 'folder') {
    if (!v.path || !(await isDir(v.path))) throw new Error('That folder doesn’t exist.')
    ui.status('Checking the folder…')
    const c: CloudConfig = { provider: id, method, path: v.path, account: v.path }
    await prove(openCloud(rc, c, folder), tmpDir)
    return c
  }
  for (const f of p.fields ?? []) if (!f.optional && !v[f.key]) throw new Error(`Fill in “${f.label}”.`)
  const remote = `sp${Date.now().toString(36)}`
  const c: CloudConfig = { provider: id, method, remote, bucket: v.bucket ? v.bucket.replace(/^\/+|\/+$/g, '') : undefined, account: v.email || v.username || v.apple_id || v.user || undefined }
  rc.onLink = (link) => ui.status(`Finish signing in to ${p.name} in your browser.`, link)
  try {
    if (p.signin === 'nextcloud') {
      ui.status('Contacting your server…')
      const n = await nextcloudLogin(v.server!, ui)
      Object.assign(v, n)
      c.account = n.account
    }
    ui.status(p.signin === 'browser' ? `Opening ${p.name} in your browser…` : `Signing in to ${p.name}…`)
    await runConfig(rc, p, remote, v, ui)
    if (ui.cancelled()) throw new Error('cancelled')
    ui.status('Checking that saves can be uploaded…')
    await prove(openCloud(rc, c, folder), tmpDir)
    return c
  } catch (e) {
    await rc.call('config/delete', { name: remote }, 10_000).catch(() => {})
    if (ui.cancelled()) throw new Error('cancelled')
    const m = e instanceof Error ? e.message : String(e)
    throw new Error(m.startsWith(p.name) || /[’.]$/.test(m) ? m : explain(e, p.name))
  } finally { rc.onLink = undefined }
}

/** The usual place of each cloud app's own folder, if it exists on this PC. */
export async function guessFolder(id: string, env: Env): Promise<string | null> {
  const h = (...s: string[]) => path.join(env.home, ...s)
  const win = env.platform === 'win32'
  const guesses: string[] = []
  switch (id) {
    case 'gdrive': guesses.push(...(win ? ['G:\\My Drive', 'H:\\My Drive'] : []), h('My Drive'), h('Google Drive')); break
    case 'onedrive': guesses.push(process.env.OneDriveConsumer ?? '', process.env.OneDrive ?? '', h('OneDrive')); break
    case 'dropbox': {
      const info = (await readJson(path.join(win ? env.localAppData : h('.dropbox'), ...(win ? ['Dropbox'] : []), 'info.json'))) ?? (win ? await readJson(path.join(env.appData, 'Dropbox', 'info.json')) : null)
      guesses.push(info?.personal?.path ?? '', info?.business?.path ?? '', h('Dropbox')); break
    }
    case 'icloud': guesses.push(h('iCloudDrive')); break
    case 'proton': guesses.push(...(await subdirs(h('Proton Drive'))).map((d) => path.join(d, 'My files')), h('Proton Drive')); break
    case 'mega': guesses.push(h('MEGA'), path.join(env.documents, 'MEGA')); break
    case 'pcloud': guesses.push(...(win ? ['P:\\'] : [h('pCloudDrive')])); break
    case 'sync': guesses.push(h('Sync')); break
    case 'idrive': guesses.push(h('IDrive-Sync')); break
    case 'nextcloud': guesses.push(h('Nextcloud')); break
    case 'filen': guesses.push(h('Filen')); break
    case 'internxt': guesses.push(h('Internxt'), h('Internxt Drive')); break
    case 'koofr': guesses.push(h('Koofr')); break
    case 'box': guesses.push(h('Box')); break
    case 'jottacloud': guesses.push(h('Jottacloud')); break
    case 'icedrive': guesses.push(h('Icedrive')); break
    case 'tresorit': guesses.push(h('Tresors'), h('Tresorit')); break
  }
  for (const g of guesses) if (g && (await isDir(g))) return g
  return null
}
