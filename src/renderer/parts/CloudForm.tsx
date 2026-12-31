import { useEffect, useState } from 'react'
import { PROVIDER_GROUPS, PROVIDERS, providerById, type Field } from '../../shared/providers'
import type { ConnectMethod } from '../../shared/types'
import { api, useUi } from '../lib'
import { Icon, Select } from './bits'

const OPTIONS = PROVIDER_GROUPS.flatMap((g) => PROVIDERS.filter((p) => p.group === g.id).map((p) => ({ value: p.id, label: p.name, group: g.label, logo: p.id })))

/** The cloud dropdown, and whatever the chosen cloud needs to connect. */
export function CloudForm({ onDone }: { onDone?(): void }) {
  const { s } = useUi()
  const c = s.cloud
  const [id, setId] = useState<string | undefined>(c.provider)
  const [method, setMethod] = useState<ConnectMethod>(c.method ?? 'signin')
  const [v, setV] = useState<Record<string, string>>({})
  const [error, setError] = useState<string>()
  const [reply, setReply] = useState('')
  const p = providerById(id)
  useEffect(() => { if (c.status === 'connecting') { setId(c.provider); setMethod(c.method!) } }, [])
  useEffect(() => { setReply('') }, [c.prompt?.label])
  useEffect(() => {
    if (!p || method !== 'folder' || v.path) return
    let live = true
    void api.cloudGuessFolder(p.id).then((f) => live && f && setV((x) => (x.path ? x : { ...x, path: f })))
    return () => { live = false }
  }, [id, method])
  const choose = (x: string) => { setId(x); setMethod(providerById(x)!.methods[0]!); setV({}); setError(undefined) }
  const connect = async () => {
    setError(undefined)
    try { await api.cloudConnect(p!.id, method, v); onDone?.() } catch (e) { setError((e as Error).message) }
  }
  const field = (f: Field) => (
    <label className="field" key={f.key}><span>{f.label}{f.optional && <i> (optional)</i>}</span>
      <input type={f.type === 'password' ? 'password' : 'text'} spellCheck={false} autoComplete="off" placeholder={f.placeholder} value={v[f.key] ?? ''} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} />
      {f.help && <small className="faint">{f.help}</small>}
    </label>
  )
  const connecting = c.status === 'connecting'
  const fields = p?.fields ?? []
  const complete = method === 'folder' ? !!v.path : fields.every((f) => f.optional || v[f.key]?.trim())

  if (connecting) return (
    <div className="connecting" role="status">
      <p><span className="lamp on" />{c.message}</p>
      {c.link && !c.prompt && <button className="link" onClick={() => void api.openLink(c.link!)}>Open the sign-in page again</button>}
      {c.prompt && <form onSubmit={(e) => { e.preventDefault(); void api.cloudAnswer(reply) }}>
        <div className="field"><span>{c.prompt.label}</span>
          {c.prompt.options ? <Select wide label={c.prompt.label} value={reply || undefined} options={c.prompt.options} onChange={setReply} />
            : <input autoFocus data-first="" type={c.prompt.secret ? 'password' : 'text'} aria-label={c.prompt.label} value={reply} onChange={(e) => setReply(e.target.value)} />}
          {c.prompt.help && <small className="faint">{c.prompt.help}</small>}
        </div>
        <button className="primary" disabled={!reply}>Continue</button>
      </form>}
      <button className="ghost" onClick={() => void api.cloudCancel()}>Cancel</button>
    </div>
  )

  return (
    <form className="cloud-form" onSubmit={(e) => { e.preventDefault(); if (complete) void connect() }}>
      <Select wide label="Cloud" placeholder="Choose a cloud" value={id} options={OPTIONS} onChange={choose} />
      {p && <>
        {p.methods.length > 1 && <div className="segments" role="radiogroup" aria-label="How to connect">
          {p.methods.map((m) => <button type="button" key={m} role="radio" aria-checked={m === method} aria-selected={m === method} onClick={() => { setMethod(m); setError(undefined) }}>{m === 'signin' ? 'Sign in' : 'Use its app’s folder'}</button>)}
        </div>}
        <p>{method === 'folder' ? p.folderIntro : p.intro}</p>
        {method === 'signin' ? <>
          {p.link && <button type="button" className="link" onClick={() => void api.openLink(p.link!.url)}>{p.link.label}</button>}
          {fields.map(field)}
          {p.warning && <p className="note">{p.warning}</p>}
          {p.advanced && <details><summary>{p.advanced.label}</summary><p>{p.advanced.intro} {p.advanced.link && <button type="button" className="link" onClick={() => void api.openLink(p.advanced!.link!.url)}>{p.advanced.link.label}</button>}</p>{p.advanced.fields.map(field)}</details>}
        </> : <div className="field"><span>Folder</span><div className="with-button">
          <input readOnly aria-label="Folder" value={v.path ?? ''} placeholder="Nothing chosen" />
          <button type="button" className="secondary" onClick={() => void api.pickFolder('Choose the synced folder', v.path).then((f) => f && setV({ ...v, path: f }))}><Icon name="folder" />Choose…</button>
        </div></div>}
        {error && <p className="bad" role="alert">{error}</p>}
        <button className="primary" disabled={!complete}>{method === 'signin' && p.signin !== 'form' ? 'Sign in in your browser' : 'Connect'}</button>
      </>}
    </form>
  )
}
