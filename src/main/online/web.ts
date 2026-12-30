import type { Fetch } from '../saves/manifest'

/** The answer said that the sign-in is over. */
export class SignInOver extends Error { constructor(store: string) { super(`Your sign-in to ${store} has expired. Sign in again.`) } }
export class HttpError extends Error { constructor(public status: number, message: string, public body?: any) { super(message) } }

/** Talks to one store and explains what went wrong in plain words. */
export class Web {
  constructor(private fetch: Fetch, private store: string) {}

  async json<T = any>(url: string, init: { method?: string; headers?: Record<string, string>; body?: string; timeout?: number } = {}): Promise<T> {
    const r = await this.raw(url, init), t = await r.text()
    try { return (t ? JSON.parse(t) : null) as T } catch { throw new HttpError(r.status, `${this.store} sent an answer that the launcher doesn’t understand.`) }
  }

  async raw(url: string, { timeout = 25_000, ...init }: { method?: string; headers?: Record<string, string>; body?: string; timeout?: number } = {}): Promise<Response> {
    let r: Response
    try { r = await this.fetch(url, { ...init, signal: AbortSignal.timeout(timeout) }) } catch { throw new HttpError(0, `${this.store} can’t be reached right now.`) }
    if (r.ok) return r
    const body = await r.text().then((t) => { try { return JSON.parse(t) } catch { return t.slice(0, 300) } }, () => undefined)
    if (r.status === 401) throw new HttpError(401, `${this.store} didn’t accept the sign-in.`, body)
    if (r.status === 429) throw new HttpError(429, `${this.store} is limiting requests right now. Try again in a few minutes.`, body)
    throw new HttpError(r.status, `${this.store} answered with an error (${r.status}).`, body)
  }
}

export const form = (o: Record<string, string>) => new URLSearchParams(o).toString()
export const FORM = { 'Content-Type': 'application/x-www-form-urlencoded' }
export const chunks = <T>(a: T[], n: number): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n))

/** Runs `fn` for everything, a few at a time. */
export async function each<T>(items: T[], at: number, fn: (x: T) => Promise<unknown>) {
  const todo = [...items]
  const next = async () => { for (let x; todo.length; ) { x = todo.shift()!; await fn(x) } }
  await Promise.all(Array.from({ length: Math.min(at, items.length) }, next))
}
