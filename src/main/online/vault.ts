import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { readJson, writeAtomic } from '../fsx'

/** Sign-ins, encrypted with the key that Windows or the Linux keyring protects. */
export class Vault {
  private data: Record<string, any> = {}
  private key: Buffer
  private lent = new Map<string, { users: number; ready: Promise<void> }>()

  constructor(private file: string, secret: string) { this.key = createHash('sha256').update(`${secret}/accounts`).digest() }

  async load() {
    try {
      const b = await fs.readFile(this.file)
      const d = createDecipheriv('aes-256-gcm', this.key, b.subarray(0, 12))
      d.setAuthTag(b.subarray(12, 28))
      this.data = JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'))
    } catch { this.data = {} } // none yet, or from another PC: sign in again
  }

  private save() {
    const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', this.key, iv)
    const body = Buffer.concat([c.update(JSON.stringify(this.data)), c.final()])
    return writeAtomic(this.file, Buffer.concat([iv, c.getAuthTag(), body]))
  }

  get<T = any>(id: string): T | undefined { return this.data[id] }
  async set(id: string, value: unknown) { if (value === null || value === undefined) delete this.data[id]; else this.data[id] = value; await this.save() }

  /**
   * The download tools read their sign-in from a plain file. It only exists while one of them runs,
   * and what they renewed comes back into the vault.
   */
  async lend<T>(id: string, file: string, wrap: (v: any) => unknown, back: (j: any) => unknown, fn: () => Promise<T>): Promise<T> {
    let l = this.lent.get(file)
    if (!l) {
      const value = this.get(id)
      l = { users: 0, ready: value ? fs.mkdir(path.dirname(file), { recursive: true }).then(() => fs.writeFile(file, JSON.stringify(wrap(value)), { mode: 0o600 })) : Promise.resolve() }
      this.lent.set(file, l)
    }
    l.users++
    try { await l.ready; return await fn() } finally {
      if (--l.users === 0) {
        this.lent.delete(file)
        const now = back((await readJson(file)) ?? null)
        await fs.rm(file, { force: true }).catch(() => {})
        // Signed out in the meantime: don't bring it back.
        if (now && this.get(id)) await this.set(id, now)
      }
    }
  }
}
