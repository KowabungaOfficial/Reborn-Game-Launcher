import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ConflictInfo, Place, SaveBlock, SaveLocation, SaveSummary, SnapshotMeta, SnapshotReason, SnapshotView } from './engine-types'
import type { Cloud } from '../cloud/types'
import { run, type Env } from '../env'
import { exists, list, readJson, renameRetry, writeAtomic } from '../fsx'
import { errorText } from '../../shared/util'
import { combineHashes, hashFile, unpack, writeZip } from './archive'
import { isInside } from '../fsx'
import { locate, portableName, slugOf, spacesFor, targetFor, type SaveFile, type SaveSubject } from './locate'
import type { ManifestGame } from './manifest-index'

export interface EngineGame extends SaveSubject {
  id: string
  minutes?: number
  /** Something else (Steam Cloud) already moves this game's saves between PCs: only keep copies, never compare. */
  backupOnly?: boolean
}

export interface EngineOptions {
  dir: string
  env: Env
  /** For what only holds for this PC, when `dir` can be used on several. */
  pcDir?: string
  device: { id: string; name: string }
  lookup(g: EngineGame): ManifestGame | null
  /** How many saves of each game stay on this PC. */
  keep(): number
  /** Do as many stay in the cloud? Otherwise it only has this PC's newest one, for the other PCs. */
  cloudCopies?(): boolean
  includeConfig(): boolean
  changed(): void
}

/** What this PC last agreed on with the cloud, per game. */
interface Sync {
  /** Newest cloud save this PC has seen and dealt with. */
  head?: string
  /** What the save files on this PC looked like at that moment. */
  hash?: string
  conflict?: boolean
}

interface Known { meta: SnapshotMeta; local: boolean }
interface Current { files: SaveFile[]; places: Place[]; hash: string | null; savedAt?: number; size: number; known: boolean; cleanup(): Promise<void> }

export type PrepareResult =
  | { action: 'none' } | { action: 'offline'; error: string } | { action: 'fetched'; from: string; savedAt: number }
  | { action: 'conflict'; info: ConflictInfo }

const SAFETY_KEEP = 5

/**
 * Keeps a history of saves on this PC and in the cloud.
 *
 * Every save is its own zip with a small .json beside it, named by time, PC and content, and is never
 * changed after it is written. Two PCs can therefore never overwrite each other's files, and "which save
 * is newest" is worked out from the list instead of from a shared index that could go stale.
 */
export class SaveEngine {
  private known = new Map<string, Map<string, Known>>()
  private remote = new Map<string, Set<string>>()
  private sync: Record<string, Sync> = {}
  private busy = new Set<string>()
  private errors = new Map<string, string>()
  private hasPlace = new Map<string, boolean>()
  private cloud: Cloud | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private savesDir: string

  private pcDir: string

  constructor(private o: EngineOptions) { this.savesDir = path.join(o.dir, 'saves'); this.pcDir = o.pcDir ?? o.dir }

  // ------------------------------------------------------------ state on disk

  async init() {
    this.sync = (await readJson(path.join(this.pcDir, 'sync.json'))) ?? {}
    const remote = await readJson<Record<string, string[]>>(path.join(this.pcDir, 'cloud-list.json'))
    for (const [slug, ids] of Object.entries(remote ?? {})) this.remote.set(slug, new Set(ids))
    for (const d of await list(this.savesDir)) {
      if (!d.isDirectory()) continue
      const names = new Set((await list(path.join(this.savesDir, d.name))).map((f) => f.name))
      for (const n of names) {
        if (!n.endsWith('.json')) continue
        const meta = await readJson<SnapshotMeta>(path.join(this.savesDir, d.name, n))
        if (valid(meta, n.slice(0, -5))) this.slugMap(d.name).set(meta.id, { meta, local: names.has(`${meta.id}.zip`) })
      }
    }
  }

  private slugMap(slug: string) {
    let m = this.known.get(slug)
    if (!m) this.known.set(slug, (m = new Map()))
    return m
  }
  private saveSync() { return writeAtomic(path.join(this.pcDir, 'sync.json'), JSON.stringify(this.sync, null, 1)) }
  private saveRemote() {
    return writeAtomic(path.join(this.pcDir, 'cloud-list.json'), JSON.stringify(Object.fromEntries([...this.remote].map(([k, v]) => [k, [...v]]))))
  }
  private file(slug: string, id: string, ext: 'zip' | 'json') { return path.join(this.savesDir, slug, `${id}.${ext}`) }

  /** Switching clouds starts the comparison over; the history on this PC stays. */
  async setCloud(cloud: Cloud | null, fresh: boolean) {
    this.cloud = cloud
    if (fresh) {
      this.sync = {}
      this.remote.clear()
      this.errors.clear()
      await Promise.all([this.saveSync(), this.saveRemote()])
      for (const m of this.known.values()) for (const [id, k] of m) if (!k.local) m.delete(id)
    }
    this.o.changed()
  }

  /** One thing at a time, so a backup never runs into a restore. */
  private lock<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn)
    this.queue = p.catch(() => {})
    return p
  }
  idle() { return this.queue }

  private async working<T>(g: EngineGame, fn: () => Promise<T>): Promise<T> {
    this.busy.add(g.id)
    this.errors.delete(g.id)
    this.o.changed()
    try { return await fn() } catch (e) { this.errors.set(g.id, errorText(e)); throw e } finally { this.busy.delete(g.id); this.o.changed() }
  }

  // ------------------------------------------------------------ what is on this PC right now

  private async current(g: EngineGame): Promise<Current> {
    const found = await locate(g, this.o.lookup(g), this.o.env, { includeConfig: this.o.includeConfig(), also: await this.settledFiles(g) })
    const files = [...found.files]
    let tmp: string | null = null
    for (const key of found.registry) {
      tmp ??= await this.tempDir()
      const abs = path.join(tmp, `${files.length}.reg`)
      const ok = await run('reg.exe', ['export', key, abs, '/y']).then(() => true, () => false)
      if (ok && (await exists(abs))) files.push({ abs, name: `registry/${key.replace(/\\/g, '_').replace(/[:*?"<>|/]/g, '')}.reg`, size: (await fs.stat(abs)).size, mtime: 0 })
    }
    const hashed = []
    for (const f of files) hashed.push({ name: f.name, sha: await hashFile(f.abs) })
    const newest = Math.max(0, ...files.map((f) => f.mtime))
    return {
      files, places: found.places, known: found.known, size: files.reduce((n, f) => n + f.size, 0),
      hash: files.length ? combineHashes(hashed) : null, savedAt: newest || undefined,
      cleanup: async () => { if (tmp) await fs.rm(tmp, { recursive: true, force: true }) },
    }
  }

  /** An emulator may not have shown yet which files are the game's. A save that was fetched from another PC tells. */
  private async settledFiles(g: EngineGame): Promise<string[]> {
    const meta = g.spots && this.slugMap(slugOf(g)).get(this.sync[g.id]?.head ?? '')?.meta
    if (!meta) return []
    const spaces = await spacesFor(g, this.o.env)
    return (await Promise.all(meta.files.map((f) => targetFor(f.p, spaces, g.savePaths ?? [], g.spots!.stem)))).filter((p): p is string => !!p)
  }

  private async tempDir() {
    const d = path.join(this.o.dir, 'tmp', randomBytes(6).toString('hex'))
    await fs.mkdir(d, { recursive: true })
    return d
  }

  // ------------------------------------------------------------ making a save

  private async capture(g: EngineGame, cur: Current, reason: SnapshotReason, at?: number): Promise<SnapshotMeta | null> {
    if (!cur.hash) return null
    const slug = slugOf(g)
    if (at === undefined) {
      const remote = this.remote.get(slug)
      const same = [...this.slugMap(slug).values()]
        .filter((k) => k.meta.hash === cur.hash && (k.local || remote?.has(k.meta.id)) && (!k.meta.diverged || this.sync[g.id]?.conflict)).sort(newestFirst)
      const real = same.find((k) => k.meta.reason !== 'before-restore') ?? (reason === 'before-restore' ? same[0] : undefined)
      if (real) return real.meta
    }
    const now = Date.now()
    const id = `${new Date(now).toISOString().replace(/[-:]/g, '').replace(/\.(\d{3})Z/, '$1Z')}-${this.o.device.id}-${cur.hash.slice(0, 8)}`
    const meta: SnapshotMeta = {
      v: 1, id, game: { title: g.title, slug, source: g.source, steamAppId: g.steamAppId }, createdAt: now,
      savedAt: at ?? Math.min(cur.savedAt ?? now, now), device: { ...this.o.device, os: this.o.env.platform === 'win32' ? 'Windows' : 'Linux' },
      hash: cur.hash, size: cur.size, files: cur.files.map((f) => ({ p: f.name, s: f.size, m: f.mtime })), reason, minutes: g.minutes,
    }
    const spaces = g.savesFound?.length ? await spacesFor(g, this.o.env) : [], win = this.o.env.platform === 'win32'
    const places = (g.savesFound ?? []).filter((p) => spaces.some((s) => Object.values(s.dirs).some((d) => isInside(p, d, win)))).map((p) => portableName(p, spaces, [], win))
    if (places.length) meta.places = places
    await writeZip(this.file(slug, id, 'zip'), cur.files)
    // The game may have written while we were copying: check that the archive holds what we hashed.
    const dir = await this.tempDir()
    try {
      const back = await unpack(this.file(slug, id, 'zip'), dir)
      if (combineHashes(back) !== cur.hash) {
        await fs.rm(this.file(slug, id, 'zip'), { force: true })
        throw new Error('The save changed while it was being copied. Try again when the game is closed.')
      }
    } finally { await fs.rm(dir, { recursive: true, force: true }) }
    await writeAtomic(this.file(slug, id, 'json'), JSON.stringify(meta))
    this.slugMap(slug).set(id, { meta, local: true })
    return meta
  }

  /** Saves a copy if anything changed, then uploads it. `listed`: the cloud's list was read a moment ago. `here`: only a copy on this PC. */
  backup(g: EngineGame, reason: SnapshotReason, listed = false, here = false): Promise<{ made: boolean; uploaded: boolean; conflict: boolean }> {
    return this.lock(() => this.working(g, async () => {
      const cur = await this.current(g)
      try {
        this.hasPlace.set(g.id, cur.known)
        const before = this.slugMap(slugOf(g)).size
        await this.capture(g, cur, reason)
        const made = this.slugMap(slugOf(g)).size > before
        await this.pruneLocal(slugOf(g))
        const r = this.cloud && !here && !(listed && this.isSettled(g, cur)) ? await this.push(g, cur) : { uploaded: false, conflict: !!this.sync[g.id]?.conflict && !!this.cloud }
        if (r.uploaded) await this.pruneLocal(slugOf(g))
        return { made, ...r }
      } finally { await cur.cleanup() }
    }))
  }

  /** Nothing changed since this PC and the cloud last agreed, and nothing waits to be sent. */
  private isSettled(g: EngineGame, cur: Current) {
    const st = this.sync[g.id], slug = slugOf(g), remote = this.remote.get(slug)
    return !st?.conflict && (st?.hash ?? null) === cur.hash && !this.unsent(slug).some((k) => !remote?.has(k.meta.id))
  }

  /** What belongs in the cloud. The save that the other PCs go on from always does. */
  private stays(slug: string): Set<string> {
    const remote = this.remote.get(slug), all = [...(this.known.get(slug)?.values() ?? [])].filter((k) => (k.local || remote?.has(k.meta.id)) && k.meta.reason !== 'before-restore').sort(newestFirst)
    const head = all.find((k) => !k.meta.diverged)
    return new Set([...all.slice(0, this.few ? 1 : this.o.keep()), ...(head ? [head] : [])].map((k) => k.meta.id))
  }
  private get few() { return this.o.cloudCopies?.() === false }
  /** Saves on this PC that should be in the cloud and aren't, newest first. `hash`: this one in any case. */
  private unsent(slug: string, hash?: string | null): Known[] {
    const remote = this.remote.get(slug), stays = this.stays(slug)
    return [...(this.known.get(slug)?.values() ?? [])].filter((k) => k.local && !remote?.has(k.meta.id) && k.meta.reason !== 'before-restore' && (stays.has(k.meta.id) || (!!hash && k.meta.hash === hash))).sort(newestFirst)
  }

  // ------------------------------------------------------------ cloud

  private async refresh(slug?: string) {
    const cloud = this.cloud!
    const files = await cloud.list(slug ?? '', !slug)
    const bySlug = new Map<string, Set<string>>()
    if (slug) bySlug.set(slug, new Set())
    const have = new Set(files.map((f) => (slug ? `${slug}/${f.path}` : f.path)))
    for (const f of have) {
      const m = /^([^/]+)\/([\w-]+)\.json$/.exec(f)
      if (!m || !have.has(`${m[1]}/${m[2]}.zip`)) continue // still being uploaded by another PC
      if (!bySlug.has(m[1]!)) bySlug.set(m[1]!, new Set())
      bySlug.get(m[1]!)!.add(m[2]!)
    }
    for (const [s, ids] of bySlug) {
      const map = this.slugMap(s)
      for (const id of [...ids]) {
        if (map.has(id)) continue
        const file = this.file(s, id, 'json')
        await fs.mkdir(path.dirname(file), { recursive: true })
        await cloud.download(`${s}/${id}.json`, file)
        const meta = await readJson<SnapshotMeta>(file)
        if (valid(meta, id)) map.set(id, { meta, local: await exists(this.file(s, id, 'zip')) })
        else { ids.delete(id); await fs.rm(file, { force: true }) }
      }
      this.remote.set(s, ids)
      // Deleted from the cloud by another PC, and never downloaded here: forget it.
      for (const [id, k] of map) if (!k.local && !ids.has(id)) { map.delete(id); await fs.rm(this.file(s, id, 'json'), { force: true }) }
    }
    if (!slug) for (const s of [...this.remote.keys()]) if (!bySlug.has(s)) this.remote.set(s, new Set())
    await this.saveRemote()
  }

  refreshAll() { return this.lock(async () => { if (this.cloud) { await this.refresh(); this.o.changed() } }) }

  private head(slug: string): SnapshotMeta | null {
    const ids = this.remote.get(slug)
    if (!ids) return null
    return [...this.slugMap(slug).values()].filter((k) => ids.has(k.meta.id) && !k.meta.diverged && k.meta.reason !== 'before-restore').sort(newestFirst)[0]?.meta ?? null
  }

  private async settle(g: EngineGame, hash: string | null) {
    this.sync[g.id] = { head: this.head(slugOf(g))?.id, hash: hash ?? undefined }
    await this.saveSync()
  }

  private async send(slug: string, meta: SnapshotMeta) {
    await this.cloud!.upload(this.file(slug, meta.id, 'zip'), `${slug}/${meta.id}.zip`)
    await this.cloud!.upload(this.file(slug, meta.id, 'json'), `${slug}/${meta.id}.json`) // last: marks the save as complete
    if (!this.remote.has(slug)) this.remote.set(slug, new Set())
    this.remote.get(slug)!.add(meta.id)
    await this.saveRemote()
  }

  private async push(g: EngineGame, cur: Current): Promise<{ uploaded: boolean; conflict: boolean }> {
    const slug = slugOf(g)
    await this.refresh(slug)
    const st = this.sync[g.id] ?? {}
    const head = this.head(slug)
    const remote = this.remote.get(slug) ?? new Set<string>()
    await this.dropTwins(slug, remote)
    const pending = this.unsent(slug, cur.hash)
    const newer = !g.backupOnly && head && head.id !== st.head && head.hash !== cur.hash
    if (newer && cur.hash === (st.hash ?? null)) return { uploaded: false, conflict: false } // nothing new here; the next play fetches it
    if (newer) {
      // Both PCs moved on. Keep this PC's save safe in the cloud, but let the person choose which one goes on.
      for (const { meta } of pending) {
        if (!meta.diverged) {
          meta.diverged = true
          await writeAtomic(this.file(slug, meta.id, 'json'), JSON.stringify(meta))
        }
        await this.send(slug, meta)
      }
      this.sync[g.id] = { ...st, conflict: true }
      await this.saveSync()
      return { uploaded: pending.length > 0, conflict: true }
    }
    if (head && cur.hash && cur.hash !== head.hash && cur.hash !== st.hash) {
      // This PC carries on from the latest cloud save, so its save is the newer one even if the game wrote odd file dates.
      const at = Math.max(Date.now(), head.savedAt + 1)
      const mine = pending.find((k) => k.meta.hash === cur.hash)
      if (!mine) {
        const meta = await this.capture(g, cur, 'kept', at)
        if (meta) pending.unshift({ meta, local: true })
      } else if (mine.meta.savedAt <= head.savedAt) {
        mine.meta.savedAt = at
        await writeAtomic(this.file(slug, mine.meta.id, 'json'), JSON.stringify(mine.meta))
      }
    }
    for (const { meta } of pending.reverse()) await this.send(slug, meta)
    await this.settle(g, cur.hash)
    await this.pruneCloud(slug)
    return { uploaded: pending.length > 0, conflict: false }
  }

  /** Another PC already uploaded exactly this save: use that one instead of a second copy. */
  private async dropTwins(slug: string, remote: Set<string>) {
    const map = this.slugMap(slug)
    for (const [id, k] of [...map]) {
      if (remote.has(id) || !k.local || ['kept', 'before-restore'].includes(k.meta.reason)) continue
      const twin = [...map.values()].find((x) => remote.has(x.meta.id) && x.meta.hash === k.meta.hash && !x.meta.diverged)
      if (!twin) continue
      if (twin.local) await fs.rm(this.file(slug, id, 'zip'), { force: true })
      else { await renameRetry(this.file(slug, id, 'zip'), this.file(slug, twin.meta.id, 'zip')); twin.local = true }
      await fs.rm(this.file(slug, id, 'json'), { force: true })
      map.delete(id)
    }
  }

  /** Before playing: fetch a newer save from the cloud, or report that both sides changed. */
  prepare(g: EngineGame): Promise<PrepareResult> {
    return this.lock(async (): Promise<PrepareResult> => {
      if (!this.cloud) return { action: 'none' }
      const slug = slugOf(g)
      try { await this.refresh(slug) } catch (e) { return { action: 'offline', error: errorText(e) } }
      return this.working(g, async (): Promise<PrepareResult> => {
        const head = this.head(slug)
        if (!head) return { action: 'none' }
        const cur = await this.current(g)
        try {
          const st = this.sync[g.id] ?? {}
          if (head.hash === cur.hash) { await this.settle(g, cur.hash); return { action: 'none' } }
          if (head.id === st.head && !st.conflict) return { action: 'none' }
          // A save that is already in the cloud's history is only behind: replacing it loses nothing. This happens on a PC that
          // sees these files for the first time, such as an emulator on a USB stick.
          const behind = !st.head && [...this.slugMap(slug).values()].some((k) => k.meta.hash === cur.hash && !k.meta.diverged && k.meta.savedAt < head.savedAt && this.remote.get(slug)?.has(k.meta.id))
          const untouched = behind || (cur.hash === null ? !st.head : cur.hash === st.hash)
          if (untouched && !st.conflict) {
            const r = await this.apply(g, head, cur)
            if (r.restored === 0) return { action: 'none' }
            return { action: 'fetched', from: head.device.name, savedAt: head.savedAt }
          }
          this.sync[g.id] = { ...st, conflict: true }
          await this.saveSync()
          return { action: 'conflict', info: this.describe(g, cur, head) }
        } finally { await cur.cleanup() }
      })
    })
  }

  private describe(g: EngineGame, cur: Current, head: SnapshotMeta): ConflictInfo {
    return {
      gameId: g.id, title: g.title, local: { savedAt: cur.savedAt, size: cur.size, files: cur.files.length },
      cloud: { id: head.id, savedAt: head.savedAt, size: head.size, files: head.files.length, device: head.device.name },
    }
  }

  conflict(g: EngineGame): Promise<ConflictInfo | null> {
    return this.lock(async () => {
      const slug = slugOf(g)
      if (this.cloud) await this.refresh(slug).catch(() => {})
      const head = this.head(slug)
      if (!this.sync[g.id]?.conflict || !head) return null
      const cur = await this.current(g)
      await cur.cleanup()
      if (cur.hash === head.hash) { await this.settle(g, cur.hash); this.o.changed(); return null }
      return this.describe(g, cur, head)
    })
  }

  /** The person chose which save goes on. The other one stays in the history. */
  resolve(g: EngineGame, choice: 'local' | 'cloud') {
    return this.lock(() => this.working(g, async () => {
      if (!this.cloud) throw new Error('No cloud is connected.')
      const slug = slugOf(g)
      await this.refresh(slug)
      const head = this.head(slug)
      const cur = await this.current(g)
      try {
        if (choice === 'cloud' && head) {
          const mine = await this.capture(g, cur, 'before-restore')
          if (mine) await this.pruneLocal(slug)
          await this.apply(g, head, cur)
        } else {
          const m = await this.capture(g, cur, 'kept', Math.max(Date.now(), (head?.savedAt ?? 0) + 1))
          if (m) await this.send(slug, m)
          await this.settle(g, cur.hash)
          await this.pruneLocal(slug)
          await this.pruneCloud(slug)
        }
      } finally { await cur.cleanup() }
    }))
  }

  // ------------------------------------------------------------ putting a save back

  /** Restores any save from the list, and makes it the latest one for the other PCs too. */
  restore(g: EngineGame, id: string): Promise<{ restored: number; skipped: number }> {
    return this.lock(() => this.working(g, async () => {
      const slug = slugOf(g)
      const k = this.slugMap(slug).get(id)
      if (!k) throw new Error('This save no longer exists.')
      const cur = await this.current(g)
      let r
      try { r = await this.apply(g, k.meta, cur) } finally { await cur.cleanup() }
      if (r.restored === 0) throw new Error(r.skipped ? 'This save belongs to another system or folder that this PC doesn’t have.' : 'This save is empty.')
      if (this.cloud) {
        // A failed upload doesn't undo the restore: it stays "waiting to upload".
        const after = await this.current(g)
        try {
          await this.refresh(slug)
          if (this.head(slug)?.hash !== after.hash) {
            const m = await this.capture(g, after, 'kept', Date.now())
            if (m) await this.send(slug, m)
          }
          await this.settle(g, after.hash)
          await this.pruneCloud(slug)
        } finally { await after.cleanup() }
      }
      return r
    }))
  }

  private async fetchZip(slug: string, meta: SnapshotMeta): Promise<string> {
    const zip = this.file(slug, meta.id, 'zip')
    if (await exists(zip)) return zip
    if (!this.cloud) throw new Error('This save is only in the cloud. Connect the cloud to get it.')
    const tmp = zip + '.part'
    await this.cloud.download(`${slug}/${meta.id}.zip`, tmp)
    await renameRetry(tmp, zip)
    const k = this.slugMap(slug).get(meta.id)
    if (k) k.local = true
    return zip
  }

  /** Replaces the save files on this PC with a stored save. The files that were there are kept in the history first. */
  private async apply(g: EngineGame, meta: SnapshotMeta, cur: Current): Promise<{ restored: number; skipped: number }> {
    const slug = slugOf(g)
    const zip = await this.fetchZip(slug, meta)
    const dir = await this.tempDir()
    try {
      const entries = await unpack(zip, dir)
      if (combineHashes(entries) !== meta.hash) {
        await fs.rm(zip, { force: true })
        const k = this.slugMap(slug).get(meta.id)
        if (k) k.local = false
        throw new Error('This save is damaged, so nothing was changed.')
      }
      const spaces = await spacesFor(g, this.o.env)
      const times = new Map(meta.files.map((f) => [f.p, f.m]))
      const plan: { tmp: string; target: string; mtime: number }[] = []
      const reg: string[] = []
      let skipped = 0
      for (const e of entries) {
        if (e.name.startsWith('registry/')) {
          if (await this.safeReg(g, e.tmp)) reg.push(e.tmp); else skipped++
          continue
        }
        const target = await targetFor(e.name, spaces, g.savePaths ?? [], g.spots?.stem)
        if (target) plan.push({ tmp: e.tmp, target, mtime: times.get(e.name) ?? meta.savedAt }); else skipped++
      }
      if (!plan.length && !reg.length) return { restored: 0, skipped }
      if (cur.hash && !(await this.capture(g, cur, 'before-restore'))) throw new Error('The saves on this PC could not be kept, so nothing was changed.')
      const undo: { target: string; from: string | null }[] = []
      try {
        // Files the stored save doesn't have would mix two saves together. They are in the safety copy.
        const win = this.o.env.platform === 'win32'
        const norm = (p: string) => (win ? p.toLowerCase() : p)
        const keep = new Set(plan.map((p) => norm(p.target)))
        const covered = new Set(entries.map((e) => e.name.split('/')[0]))
        const extra = cur.files.filter((f) => !f.name.startsWith('registry/') && covered.has(f.name.split('/')[0]) && !keep.has(norm(f.abs)))
        let n = 0
        const setAside = async (target: string) => {
          const from = (await exists(target)) ? path.join(dir, `old-${n++}`) : null
          if (from) await fs.copyFile(target, from)
          undo.push({ target, from })
        }
        for (const p of plan) {
          await fs.mkdir(path.dirname(p.target), { recursive: true })
          await setAside(p.target)
          const part = `${p.target}.rgl-tmp`
          await fs.copyFile(p.tmp, part)
          if (p.mtime) await fs.utimes(part, new Date(p.mtime), new Date(p.mtime))
          await renameRetry(part, p.target)
        }
        for (const f of extra) { await setAside(f.abs); await fs.rm(f.abs, { force: true }) }
        for (const r of reg) await run('reg.exe', ['import', r])
      } catch (e) {
        for (const u of undo.reverse()) {
          if (u.from) await fs.copyFile(u.from, u.target).catch(() => {}); else await fs.rm(u.target, { force: true }).catch(() => {})
        }
        const busy = ['EBUSY', 'EPERM', 'EACCES'].includes((e as any)?.code)
        throw new Error(busy ? 'A save file is in use. Close the game and try again. Nothing was changed.' : `The save could not be put back, so nothing was changed. ${errorText(e)}`)
      }
      // These files are known to be the game's from now on.
      if (g.spots) this.sync[g.id] = { ...this.sync[g.id], head: meta.id }
      const after = await this.current(g)
      await after.cleanup()
      await this.settle(g, after.hash)
      await this.pruneLocal(slug)
      return { restored: plan.length + reg.length, skipped }
    } finally { await fs.rm(dir, { recursive: true, force: true }) }
  }

  /** A registry file may only touch the keys that this game is known to use. */
  private async safeReg(g: EngineGame, file: string): Promise<boolean> {
    if (this.o.env.platform !== 'win32') return false
    const allowed = (this.o.lookup(g)?.registry ?? []).map((r) => r.p.replace(/\//g, '\\').toUpperCase()).filter((k) => /^HKEY_CURRENT_USER\\.+\\.+/.test(k))
    const text = (await fs.readFile(file, 'utf16le').catch(() => '')).replace(/^\uFEFF/, '')
    const keys = text.split(/\r?\n/).filter((l) => l.startsWith('[')).map((l) => l.replace(/^\[-?|\]\s*$/g, '').toUpperCase())
    return keys.length > 0 && !/^\[-/m.test(text) && keys.every((k) => allowed.some((a) => k === a || k.startsWith(a + '\\')))
  }

  // ------------------------------------------------------------ tidying up

  private async pruneLocal(slug: string) {
    // The copy made last always stays, also when the files in it are older than the other copies.
    const all = [...this.slugMap(slug).values()].filter((k) => k.local).sort(newestFirst), last = Math.max(...all.map((k) => k.meta.createdAt))
    all.sort((a, b) => Number(b.meta.createdAt === last) - Number(a.meta.createdAt === last))
    const remote = this.remote.get(slug) ?? new Set()
    const old = [
      ...all.filter((k) => k.meta.reason !== 'before-restore').slice(this.o.keep()),
      ...all.filter((k) => k.meta.reason === 'before-restore').slice(SAFETY_KEEP),
    ]
    for (const k of old) {
      await fs.rm(this.file(slug, k.meta.id, 'zip'), { force: true })
      k.local = false
      if (!remote.has(k.meta.id)) {
        await fs.rm(this.file(slug, k.meta.id, 'json'), { force: true })
        this.slugMap(slug).delete(k.meta.id)
      }
    }
  }

  private async pruneCloud(slug: string) {
    const ids = this.remote.get(slug), stays = this.stays(slug)
    if (!ids) return
    // Another PC may want to keep more in the cloud than this one, so its saves are left alone then.
    const old = [...this.slugMap(slug).values()].filter((k) => ids.has(k.meta.id) && !stays.has(k.meta.id) && (!this.few || k.meta.device.id === this.o.device.id))
    for (const k of old) {
      await this.cloud!.remove(`${slug}/${k.meta.id}.json`)
      await this.cloud!.remove(`${slug}/${k.meta.id}.zip`)
      ids.delete(k.meta.id)
      if (!k.local) { await fs.rm(this.file(slug, k.meta.id, 'json'), { force: true }); this.slugMap(slug).delete(k.meta.id) }
    }
    await this.saveRemote()
  }

  // ------------------------------------------------------------ for the interface

  /** How much room the copies on this PC take. */
  async used(): Promise<{ copies: number; bytes: number }> {
    const sizes = await Promise.all([...this.known].flatMap(([slug, m]) => [...m.values()].filter((k) => k.local).map((k) => fs.stat(this.file(slug, k.meta.id, 'zip')).then((s) => s.size, () => 0))))
    return { copies: sizes.length, bytes: sizes.reduce((n, x) => n + x, 0) }
  }

  summary(g: EngineGame): SaveSummary {
    const slug = slugOf(g)
    const remote = this.remote.get(slug) ?? new Set<string>()
    const shown = [...(this.known.get(slug)?.values() ?? [])].filter((k) => (k.meta.reason !== 'before-restore') && (k.local || remote.has(k.meta.id))).sort(newestFirst)
    const blocks: SaveBlock[] = shown.map((k) => ({ id: k.meta.id, cloud: remote.has(k.meta.id), at: k.meta.savedAt }))
    const base = { blocks, lastSavedAt: shown[0]?.meta.savedAt }
    if (this.busy.has(g.id)) return { ...base, state: 'working' }
    if (this.sync[g.id]?.conflict && this.cloud) return { ...base, state: 'conflict' }
    const err = this.errors.get(g.id)
    if (err) return { ...base, state: 'error', message: err }
    if (!shown.length) {
      const known = !!g.spots || !!g.savePaths?.length || (this.hasPlace.get(g.id) ?? !!this.o.lookup(g)?.files.length)
      return { ...base, state: known ? 'none' : 'unknown-location' }
    }
    if (!this.cloud) return { ...base, state: 'local' }
    if (!remote.has(shown[0]!.meta.id)) return { ...base, state: 'pending' }
    const head = this.head(slug)
    const waiting = !g.backupOnly && head && head.id !== this.sync[g.id]?.head && head.device.id !== this.o.device.id
    return { ...base, state: 'synced', message: waiting ? `A newer save from ${head.device.name} arrives when you play.` : undefined }
  }

  async snapshots(g: EngineGame): Promise<SnapshotView[]> {
    const slug = slugOf(g)
    const remote = this.remote.get(slug) ?? new Set<string>()
    const cur = await this.current(g).catch(() => null)
    await cur?.cleanup()
    let marked = false
    return [...(this.known.get(slug)?.values() ?? [])].filter((k) => k.local || remote.has(k.meta.id)).sort(newestFirst).map((k): SnapshotView => {
      const current = !marked && !!cur?.hash && k.meta.hash === cur.hash
      if (current) marked = true
      return {
        id: k.meta.id, savedAt: k.meta.savedAt, createdAt: k.meta.createdAt, size: k.meta.size, fileCount: k.meta.files.length,
        device: k.meta.device.name, thisDevice: k.meta.device.id === this.o.device.id, local: k.local, cloud: remote.has(k.meta.id),
        current, reason: k.meta.reason, diverged: !!k.meta.diverged,
      }
    })
  }

  async locations(g: EngineGame): Promise<SaveLocation[]> {
    const l = await locate(g, this.o.lookup(g), this.o.env, { includeConfig: this.o.includeConfig() })
    this.hasPlace.set(g.id, l.known)
    return [...l.places, ...l.registry.map((r) => ({ path: r, custom: false, files: 0, size: 0 }))]
  }

  /** Where another PC found this game's saves, as folders on this one. */
  async placesFrom(g: EngineGame): Promise<string[]> {
    const m = [...(this.known.get(slugOf(g))?.values() ?? [])].filter((k) => k.meta.places?.length).sort(newestFirst)[0]?.meta
    if (!m) return []
    const spaces = await spacesFor(g, this.o.env)
    return (await Promise.all(m.places!.map((p) => targetFor(p, spaces, [])))).filter((p): p is string => !!p)
  }

  /** Is there anything on this PC that isn't in the history yet? */
  pendingCount(games: EngineGame[]) { return games.filter((g) => ['pending', 'conflict'].includes(this.summary(g).state)).length }
}

const newestFirst = (a: Known, b: Known) => b.meta.savedAt - a.meta.savedAt || b.meta.createdAt - a.meta.createdAt

function valid(m: SnapshotMeta | null, id: string): m is SnapshotMeta {
  return !!m && m.v === 1 && m.id === id && /^[\w-]+$/.test(id) && typeof m.hash === 'string' && Array.isArray(m.files) && Number.isFinite(m.savedAt) && !!m.device
}
