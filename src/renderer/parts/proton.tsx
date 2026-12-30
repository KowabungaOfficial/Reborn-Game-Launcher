import { useEffect, useState } from 'react'
import type { ProtonRelease } from '../../shared/types'
import { ago, api, bytes, useUi } from '../lib'
import { Select, type Option } from './bits'

/** What a choice is called, for example "Newest GE-Proton". */
export function useProtonName() {
  const { s } = useUi()
  return (c: string) => (c.startsWith('latest:') ? `Newest ${s.proton?.families.find((f) => f.id === c.slice(7))?.name ?? 'Proton'}` : s.proton?.builds.find((b) => b.id === c)?.name ?? 'Missing version')
}

export function ProtonSelect({ value, onChange, allowDefault }: { value: string | undefined; onChange(v: string | undefined): void; allowDefault?: boolean }) {
  const { s } = useUi()
  const name = useProtonName()
  const p = s.proton!
  const FROM = { Launcher: 'Downloaded', 'Steam folder': 'Downloaded', Steam: 'From Steam', System: 'From your system', Heroic: 'From Heroic', Lutris: 'From Lutris' } as const
  const order = ['Downloaded', 'From your system', 'From Steam', 'From Heroic', 'From Lutris']
  const options: Option[] = [
    ...(allowDefault ? [{ value: '', label: `Default: ${name(s.settings.proton)}` }] : []),
    ...p.families.map((f) => ({ value: `latest:${f.id}`, label: `Newest ${f.name}`, note: f.id === 'ge' ? 'Recommended. Downloads and updates itself' : 'Downloads and updates itself', group: 'Always the newest' })),
    ...[...p.builds].sort((a, b) => order.indexOf(FROM[a.from]) - order.indexOf(FROM[b.from])).map((b) => ({ value: b.id, label: b.name, group: FROM[b.from] })),
  ]
  return <Select wide label="Proton version" value={value ?? (allowDefault ? '' : undefined)} options={options} onChange={(v) => onChange(v || undefined)} />
}

/** Every published version of every popular Proton, to download or delete. */
export function ProtonLibrary() {
  const { s, fail } = useUi()
  const p = s.proton!
  const [family, setFamily] = useState(p.families[0]!.id)
  const [rows, setRows] = useState<ProtonRelease[]>()
  const [error, setError] = useState<string>()
  const [all, setAll] = useState(false)
  const load = (fresh?: boolean) => { setRows(undefined); setError(undefined); api.protonVersions(family, fresh).then(setRows, (e) => setError(e.message)) }
  useEffect(() => { setAll(false); load() }, [family])
  const f = p.families.find((x) => x.id === family)!
  const have = (n: string) => p.builds.find((b) => { const d = b.path.split('/').pop()!.toLowerCase(); return d === n.toLowerCase() || d === `${n.toLowerCase()}-x86_64` })
  return (
    <div className="proton-library">
      <div className="segments" role="tablist" aria-label="Proton family">{p.families.map((x) => <button key={x.id} role="tab" aria-selected={x.id === family} onClick={() => setFamily(x.id)}>{x.name}</button>)}</div>
      <p className="help">{f.about} Made by {f.by}.</p>
      {error ? <p className="bad">{error} <button className="link" onClick={() => load(true)}>Try again</button></p> : !rows ? <p className="quiet-note">Loading versions…</p> : <ul className="lines">
        {(all ? rows : rows.slice(0, 6)).map((r) => {
          const b = have(r.name), share = p.downloads[r.name]
          return (
            <li key={r.name}>
              <div><b>{r.name}</b><small className="faint">{ago(r.date)}{r.size ? `, ${bytes(r.size)}` : ''}{r.preview ? ', test version' : ''}</small></div>
              {share !== undefined ? <progress value={share} max={1} aria-label={`Downloading ${r.name}`} /> : b ? (b.removable ? <button className="ghost" onClick={() => void api.protonRemove(b.id).catch(fail)}>Delete</button> : <span className="faint">Installed</span>)
                : <button className="secondary" onClick={() => void api.protonDownload(family, r.name).catch(fail)}>Download</button>}
            </li>
          )
        })}
      </ul>}
      {rows && rows.length > 6 && !all && <button className="link" onClick={() => setAll(true)}>Show all {rows.length} versions</button>}
    </div>
  )
}
