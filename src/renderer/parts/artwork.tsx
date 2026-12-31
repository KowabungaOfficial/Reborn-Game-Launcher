import { useEffect, useRef, useState } from 'react'
import type { ArtId, ArtLook, ArtSourceView, GameView } from '../../shared/types'
import { api, useUi, web } from '../lib'
import { Dialog, Icon, Select } from './bits'

type Kind = 'cover' | 'hero'
const LINKS: Partial<Record<ArtId, string>> = { steamgriddb: 'https://www.steamgriddb.com', igdb: 'https://www.igdb.com', screenscraper: 'https://www.screenscraper.fr', gametdb: 'https://www.gametdb.com', gog: 'https://www.gog.com', libretro: 'https://github.com/libretro-thumbnails', thegamesdb: 'https://thegamesdb.net', wikipedia: 'https://en.wikipedia.org', steam: 'https://store.steampowered.com' }
/** Which groups the person opened or closed. Kept on this PC only. */
const memory = (): Partial<Record<ArtId, boolean>> => { try { return JSON.parse(localStorage.getItem('art-open') ?? '{}') } catch { return {} } }

/** Another cover or background: from one of many places, or a file. */
export function Artwork({ g, kind, onClose }: { g: GameView; kind: Kind; onClose(): void }) {
  const { s, fail } = useUi()
  const [ids, setIds] = useState<ArtId[]>(), [words, setWords] = useState(''), [search, setSearch] = useState(''), [open, setOpen] = useState(memory)
  useEffect(() => { void api.artFor(g.id, kind).then(setIds, fail) }, [g.id, kind])
  const shown = (ids ?? []).flatMap((id) => s.art.find((a) => a.id === id) ?? [])
  // The first two are open, and the next ones until something is there without connecting anything.
  const usual = new Set<ArtId>(shown.slice(0, 2).map((a) => a.id))
  if (!shown.some((a) => usual.has(a.id) && a.on)) { const first = shown.find((a) => a.on); if (first) usual.add(first.id) }
  const flip = (id: ArtId, v: boolean) => { const n = { ...open, [id]: v }; setOpen(n); try { localStorage.setItem('art-open', JSON.stringify(n)) } catch { /* only a convenience */ } }
  return <Dialog wide title={kind === 'cover' ? `Cover of ${g.title}` : `Background of ${g.title}`} onClose={onClose} actions={<button className="secondary" onClick={() => void api.setCover(g.id, kind).then(onClose, fail)}>Choose a file</button>}>
    <form className="with-button" onSubmit={(e) => { e.preventDefault(); setSearch(words.trim()) }}><label className="search grow"><Icon name="search" /><input type="search" placeholder="Look for another name" aria-label="Look for another name" value={words} onChange={(e) => { setWords(e.target.value); if (!e.target.value) setSearch('') }} /></label><button className="secondary">Search</button></form>
    <div className="art-groups">{shown.map((a, i) => <Group key={a.id} a={a} g={g} kind={kind} words={search} first={i === 0} open={open[a.id] ?? usual.has(a.id)} onFlip={(v) => flip(a.id, v)} onDone={onClose} />)}</div>
  </Dialog>
}

/** One place with its pictures. It is only asked once it is open. */
function Group({ a, g, kind, words, open, first, onFlip, onDone }: { a: ArtSourceView; g: GameView; kind: Kind; words: string; open: boolean; first: boolean; onFlip(v: boolean): void; onDone(): void }) {
  const [look, setLook] = useState<ArtLook>(), [error, setError] = useState<string>(), [busy, setBusy] = useState<string>(), [connect, setConnect] = useState(false), [bad, setBad] = useState<string[]>([])
  const asked = useRef('')
  const find = (game?: string) => {
    const key = `${words}/${game ?? ''}`
    asked.current = key
    setError(undefined); setBad([]); if (!game) setLook(undefined)
    api.artLook(g.id, kind, a.id, game, words || undefined).then((l) => { if (asked.current === key) setLook(l) }, (e) => { if (asked.current === key) setError((e as Error).message) })
  }
  useEffect(() => { if (open && a.on) find() }, [open, a.on, words])
  const use = async (p: ArtLook['pictures'][number]) => { setBusy(p.id); try { await api.artUse(g.id, kind, a.id, p.url); return onDone() } catch (e) { setError((e as Error).message) } setBusy(undefined) }
  const pictures = look?.pictures.filter((p) => !bad.includes(p.id)) ?? [], count = look && !error ? pictures.length : undefined
  return <section className="art-group" data-open={open || undefined}>
    <button type="button" className="art-head" data-first={first || undefined} aria-expanded={open} onClick={() => onFlip(!open)}><Icon name="down" /><b>{a.name}</b><small>{!a.on ? 'Not connected' : !open ? a.about : error ? '' : count === undefined ? 'Looking…' : count === 1 ? '1 picture' : `${count} pictures`}</small></button>
    {open && <div className="art-body">
      {!a.on ? <div className="art-connect"><p>{a.about}</p><button type="button" className="secondary" onClick={() => setConnect(true)}>Connect {a.name}</button></div> : <>
        {look && look.games.length > 1 && <Select label={`Game at ${a.name}`} value={look.game} options={look.games.map((x) => ({ value: x.id, label: x.year ? `${x.name} (${x.year})` : x.name }))} onChange={(v) => find(v)} />}
        {error ? <p className="bad">{error}</p> : look && !pictures.length && <p className="quiet-note">{look.games.length ? 'Nothing of this kind for this game.' : `${a.name} doesn’t know this name. Try another one.`}</p>}
        {!!pictures.length && <ul className={kind === 'hero' ? 'artworks broad' : 'artworks'}>{pictures.map((p, i) => <li key={p.id}><button type="button" disabled={busy !== undefined} aria-label={`${a.name}, picture ${i + 1}${p.by ? ` by ${p.by}` : p.note ? `, ${p.note}` : ''}`} title={p.by ? `By ${p.by}` : p.note} onClick={() => void use(p)}><img src={web(p.thumb)} alt="" loading="lazy" draggable={false} onError={() => setBad((x) => [...x, p.id])} />{busy === p.id && <span>Getting it…</span>}</button></li>)}</ul>}
      </>}
    </div>}
    {connect && <ArtForm a={a} onClose={() => setConnect(false)} />}
  </section>
}

const FORMS: Partial<Record<ArtId, { fields: { id: string; label: string; secret?: boolean; developer?: boolean }[]; page: string; button: string }>> = {
  steamgriddb: { fields: [{ id: 'key', label: 'API key', secret: true }], page: '', button: 'Open SteamGridDB' },
  igdb: { fields: [{ id: 'id', label: 'Client ID' }, { id: 'secret', label: 'Client secret', secret: true }], page: 'https://dev.twitch.tv/console/apps/create', button: 'Open Twitch’s page' },
  screenscraper: { fields: [{ id: 'user', label: 'User name' }, { id: 'password', label: 'Password', secret: true }, { id: 'dev', label: 'Developer ID', developer: true }, { id: 'devPassword', label: 'Developer password', secret: true, developer: true }], page: 'https://www.screenscraper.fr/membreinscription.php', button: 'Open ScreenScraper' },
  thegamesdb: { fields: [{ id: 'key', label: 'API key', secret: true }], page: 'https://thegamesdb.net', button: 'Open TheGamesDB' },
}

/** Some places want everybody to have a key of their own. */
export function ArtForm({ a, onClose }: { a: ArtSourceView; onClose(): void }) {
  const [values, setValues] = useState<Record<string, string>>({}), [error, setError] = useState<string>(), [busy, setBusy] = useState(false)
  const f = FORMS[a.id]!, page = a.needs === 'page', fields = f.fields.filter((x) => !x.developer || a.developer), full = fields.every((x) => values[x.id]?.trim())
  const go = async () => { setBusy(true); setError(undefined); try { await api.artConnect(a.id, page && !full ? undefined : values); if ((await api.state()).art.find((x) => x.id === a.id)?.on) return onClose() } catch (e) { if ((e as Error).message !== 'closed') setError((e as Error).message) } setBusy(false) }
  const inputs = fields.map((x, i) => <label className="field" key={x.id}><span>{x.label}</span><input type={x.secret ? 'password' : 'text'} spellCheck={false} autoComplete="off" autoFocus={!page && !i} value={values[x.id] ?? ''} onChange={(e) => setValues({ ...values, [x.id]: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter' && full) void go() }} /></label>)
  return <Dialog title={`Connect ${a.name}`} onClose={onClose} actions={<>
    {!page && <button className="ghost" onClick={() => void api.openLink(f.page)}>{f.button}</button>}
    <button className="primary" autoFocus={page} data-first="" disabled={busy || (!page && !full)} onClick={() => void go()}>{busy ? (page ? 'Waiting…' : 'Connecting…') : page && !full ? f.button : 'Connect'}</button></>}>
    {a.id === 'steamgriddb' && <p>SteamGridDB opens in a small window. Sign in there with Steam, then press <b>Generate API key</b> if you don’t have one yet. The launcher takes the key from the page and closes the window.</p>}
    {a.id === 'igdb' && <><p>IGDB is free, and belongs to Twitch. It wants everybody to have a key of their own:</p>
      <ol className="steps"><li>Sign in on Twitch’s page for developers. Twitch asks for two-factor sign-in there.</li><li>Create an application with any name, <span className="path">https://localhost</span> as the redirect address, and “Confidential” as the client type.</li><li>Open it, press <b>New Secret</b>, and copy the client ID and the secret here.</li></ol></>}
    {a.id === 'screenscraper' && <p>Use your free account from ScreenScraper’s site.{a.developer ? ' It also wants a developer ID, which its team gives out on its forum on request.' : ''}</p>}
    {a.id === 'thegamesdb' && <p>TheGamesDB gives out free keys on request, on its site and its forum.</p>}
    {page ? <details className="where"><summary>I have a key already</summary>{inputs}</details> : inputs}
    {error && <p className="bad">{error}</p>}
  </Dialog>
}

/** Where artwork comes from, in the settings. */
export function ArtSettings() {
  const { s, fail } = useUi(), [form, setForm] = useState<ArtSourceView>()
  return <>
    <p className="help">Every game gets its pictures by itself. To choose others, open a game’s page and go to Options, Pictures.</p>
    <ul className="lines">{s.art.map((a) => <li key={a.id}><div><b><button className="link plain" onClick={() => void api.openLink(LINKS[a.id]!)}>{a.name}</button></b><small className="faint">{a.about}</small></div>
      {!a.needs ? <span className="faint">Ready</span> : a.on && a.own ? <button className="ghost" onClick={() => void api.artForget(a.id).catch(fail)}>Disconnect</button> : a.on ? <span className="faint">Ready</span> : <button className="secondary" onClick={() => setForm(a)}>Connect</button>}</li>)}</ul>
    {form && <ArtForm a={form} onClose={() => setForm(undefined)} />}
  </>
}
