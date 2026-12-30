import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { connect, type ConnectUi } from '../src/main/cloud/connect'
import { Rclone } from '../src/main/cloud/rclone'
import { PROVIDERS } from '../src/shared/providers'
import { tmp } from './helpers'

const BIN = path.resolve('vendor/linux/rclone/rclone')
const stop: (() => unknown)[] = []
afterAll(async () => { for (const s of stop) await s() })
const freePort = () => new Promise<number>((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as any).port; s.close(() => ok(p)) }) })
async function rclone() { const home = await tmp(); const rc = new Rclone(BIN, path.join(home, 'rclone.conf'), 'k'); stop.push(() => rc.stop()); return { rc, t: path.join(home, 't') } }

it('signs in to Nextcloud through the browser, and uses the real user id', async () => {
  const store = await tmp(), dav = await freePort(), base = '/remote.php/dav/files/ana'
  const p: ChildProcess = spawn(BIN, ['serve', 'webdav', store, '--addr', `127.0.0.1:${dav}`, '--baseurl', base, '--user', 'ana@example.com', '--pass', 'app-pass'], { stdio: 'ignore' }); stop.push(() => p.kill())
  let polls = 0, approved = false, port = 0
  const srv = http.createServer((q, r) => {
    const json = (x: object) => r.setHeader('content-type', 'application/json').end(JSON.stringify(x))
    if (q.url === '/index.php/login/v2') return json({ poll: { token: 'tok', endpoint: `http://127.0.0.1:${port}/login/v2/poll` }, login: `http://127.0.0.1:${port}/approve` })
    if (q.url === '/login/v2/poll') { polls++; if (!approved) { r.statusCode = 404; return r.end() } return json({ server: `http://127.0.0.1:${port}`, loginName: 'ana@example.com', appPassword: 'app-pass' }) }
    if (q.url?.startsWith('/ocs/')) return json({ ocs: { data: { id: 'ana' } } })
    // Nextcloud reports checksums; the plain WebDAV server behind this doesn't know that question.
    if (q.method === 'PROPFIND' && q.headers.depth === '0') {
      let body = ''
      q.on('data', (d) => { body += d })
      q.on('end', async () => {
        const f = path.join(store, decodeURIComponent(q.url!.slice(base.length))), st = await fs.stat(f).catch(() => null)
        if (!st) { r.statusCode = 404; return r.end() }
        const sum = body.includes('checksums') && st.isFile() ? `<oc:checksums><oc:checksum>SHA1:${createHash('sha1').update(await fs.readFile(f)).digest('hex')}</oc:checksum></oc:checksums>` : ''
        r.writeHead(207, { 'content-type': 'application/xml' }).end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:response><d:href>${q.url}</d:href><d:propstat><d:prop><d:getlastmodified>${st.mtime.toUTCString()}</d:getlastmodified><d:getcontentlength>${st.size}</d:getcontentlength><d:resourcetype>${st.isDirectory() ? '<d:collection/>' : ''}</d:resourcetype>${sum}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`)
      })
      return
    }
    q.pipe(http.request({ host: '127.0.0.1', port: dav, path: q.url, method: q.method, headers: q.headers }, (x) => { r.writeHead(x.statusCode!, x.headers); x.pipe(r) }).on('error', () => r.destroy()))
  })
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok)); port = (srv.address() as any).port; stop.push(() => srv.close())
  const { rc, t } = await rclone()
  const opened: string[] = []
  const ui: ConnectUi = { status() {}, ask: async () => '', open: (u) => { opened.push(u); setTimeout(() => { approved = true }, 2000) }, cancelled: () => false, fetch: (u, i) => fetch(u, i), deviceName: 'PC' }
  const c = await connect(rc, 'nextcloud', 'signin', { server: `http://127.0.0.1:${port}/index.php/apps/files` }, 'Reborn Game Launcher', t, ui)
  expect(opened).toEqual([`http://127.0.0.1:${port}/approve`]); expect(polls).toBeGreaterThan(1)
  expect(c.account).toBe(`ana on 127.0.0.1:${port}`); expect(await fs.readdir(store)).toEqual(['Reborn Game Launcher'])
  await expect(connect(rc, 'nextcloud', 'signin', { server: '127.0.0.1:9' }, 'S', t, ui)).rejects.toThrow(/No Nextcloud answered/)
}, 40_000)

it.each(['gdrive', 'onedrive', 'dropbox', 'box', 'pcloud'])('opens the browser sign-in of %s, and can be cancelled', async (id) => {
  const { rc, t } = await rclone()
  let cancelled = false, link = ''
  const ui: ConnectUi = { status: (_, l) => { if (l && !cancelled) { link = l; cancelled = true; void rc.stop() } }, ask: async () => '', open() {}, cancelled: () => cancelled, fetch: (u, i) => fetch(u, i), deviceName: 'PC' }
  await expect(connect(rc, id, 'signin', {}, 'S', t, ui)).rejects.toThrow('cancelled')
  expect(link).toMatch(/^http:\/\/127\.0\.0\.1:53682\/auth\?state=/)
}, 30_000)

it('offers every requested cloud, open source ones first', () => {
  expect(PROVIDERS.map((p) => p.name)).toEqual(['Nextcloud', 'Proton Drive', 'Filen', 'Internxt', 'Google Drive', 'Microsoft OneDrive', 'Dropbox', 'Apple iCloud Drive', 'MEGA', 'Icedrive', 'pCloud', 'Koofr', 'Box', 'IDrive', 'Sync.com', 'Jottacloud', 'Tresorit', 'Custom WebDAV server', 'Custom S3-compatible storage', 'Custom synced folder'])
  for (const p of PROVIDERS) expect(p.methods.length && (!p.methods.includes('signin') || p.signin)).toBeTruthy()
})
