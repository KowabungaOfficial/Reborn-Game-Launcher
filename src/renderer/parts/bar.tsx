import { Fragment, useState } from 'react'
import { api, sourceName, useUi, type Route, type Sort, type View } from '../lib'
import { ChooseStores } from '../views/Library'
import { Batteries } from './Batteries'
import { DownloadsButton } from './downloads'
import { MeChip } from './people'
import { Icon, IconButton, MenuItems, Pop, type IconName } from './bits'

const SORTS: { value: Sort; label: string }[] = [{ value: 'recent', label: 'Last played' }, { value: 'name', label: 'Name' }, { value: 'time', label: 'Time played' }, { value: 'added', label: 'Date added' }]
const VIEWS: { value: View; label: string; icon: IconName }[] = [{ value: 'details', label: 'Details', icon: 'details' }, { value: 'grid', label: 'Covers', icon: 'grid' }, { value: 'list', label: 'List', icon: 'list' }]

export function Bar({ route, query, setQuery, search }: { route: Route; query: string; setQuery(q: string): void; search: React.RefObject<HTMLInputElement | null> }) {
  const { s, go } = useUi()
  const flip = (page: 'saves' | 'settings' | 'stores' | 'trophies') => go({ page: route.page === page ? 'library' : page })
  return (
    <header className="bar">
      <div className="bar-start">
        <button className="brand" aria-label="Reborn Game Launcher, open the library" disabled={!s.setupDone} onClick={() => go({ page: 'library' })}><i /><i /><i /><i /></button>
        {!s.setupDone && <b>Reborn Game Launcher</b>}
        {s.setupDone && <>
          <label className="search"><Icon name="search" /><input ref={search} type="search" placeholder="Search" aria-label="Search your games" value={query} onChange={(e) => { setQuery(e.target.value); if (route.page !== 'library') go({ page: 'library' }) }} /></label>
          <MeChip short={route.page !== 'library'} />
          {route.page !== 'library' && <button className="ghost to-library" onClick={() => go({ page: 'library' })}><Icon name="back" />Library</button>}
        </>}
      </div>
      {s.setupDone && <>
        <div className="tools">{route.page === 'library' && !!s.games.length && <Tools />}</div>
        <div className="bar-end">
          <Batteries />
          <DownloadsButton />
          <IconButton icon="shop" label="Stores" on={route.page === 'stores'} aria-current={route.page === 'stores' ? 'page' : undefined} onClick={() => flip('stores')} />
          <IconButton icon="trophy" label="Achievements" on={route.page === 'trophies'} aria-current={route.page === 'trophies' ? 'page' : undefined} onClick={() => flip('trophies')} />
          <IconButton icon="cloud" label="Saves" on={route.page === 'saves'} aria-current={route.page === 'saves' ? 'page' : undefined} onClick={() => flip('saves')} />
          <News />
          <IconButton icon="gear" label="Settings" on={route.page === 'settings'} aria-current={route.page === 'settings' ? 'page' : undefined} onClick={() => flip('settings')} />
          <IconButton icon="expand" label="Fullscreen" onClick={() => void api.fullscreen(true)} />
        </div>
      </>}
    </header>
  )
}

/** What the library shows, in the middle of the bar. */
function Tools() {
  const { s, browse: b, addGames } = useUi()
  const away = s.games.some((g) => g.away)
  const show = (value: string, label: string) => ({ label, checked: b.show === value, onClick: () => b.set({ show: value }) })
  const random = () => { const o = b.games.filter((g) => g.id !== b.selected), g = o[Math.floor(Math.random() * o.length)]; if (g) b.set({ selected: g.id }) }
  return <>
    <Pop icon="filter" label="Filter" on={b.show !== 'all' || (b.have !== 'all' && away)}>{(close) => <>
      {away && <><MenuItems close={close} items={([['all', 'Installed and not installed'], ['here', 'Only installed'], ['away', 'Only not installed']] as const).map(([v, label]) => ({ label, checked: b.have === v, onClick: () => b.set({ have: v }) }))} /><p className="pop-title">Show</p></>}
      <MenuItems close={close} items={[show('all', 'All games'), show('favorites', 'Favorites'), ...(s.games.some((g) => g.hidden) ? [show('hidden', 'Hidden')] : [])]} />
      {b.sources.length > 1 && [['From', b.sources.filter((x) => !x.startsWith('sys:'))], ['Consoles', b.sources.filter((x) => x.startsWith('sys:'))]].map(([title, list]) => !!list!.length && <Fragment key={title as string}><p className="pop-title">{title}</p><MenuItems close={close} items={(list as string[]).map((x) => show(x, sourceName(x)))} /></Fragment>)}
    </>}</Pop>
    <Pop icon="sort" label="Sort">{(close) => <>
      <MenuItems close={close} items={SORTS.map((x) => ({ label: x.label, checked: b.sort === x.value, onClick: () => b.set({ sort: x.value, flipped: false }) }))} />
      <p className="pop-title">Under the covers</p>
      <MenuItems close={close} items={[{ label: 'Time played', checked: !b.names, onClick: () => b.set({ names: false }) }, { label: 'Name and time played', checked: b.names, onClick: () => b.set({ names: true }) }]} />
    </>}</Pop>
    <IconButton icon="order" label="Turn the order around" on={b.flipped} aria-pressed={b.flipped} onClick={() => b.set({ flipped: !b.flipped })} />
    <span className="gap" />
    {VIEWS.map((v) => <IconButton key={v.value} icon={v.icon} label={v.label} on={b.view === v.value} aria-pressed={b.view === v.value} onClick={() => b.set({ view: v.value })} />)}
    <span className="gap" />
    <IconButton icon="shuffle" label="Pick a random game" disabled={b.games.length < 2} onClick={random} />
    <Pop icon="plus" label="Add games">{(close) => <MenuItems close={close} items={[
      { label: 'Scan a folder', note: 'Find games and pick their programs', onClick: () => addGames('folder') },
      { label: 'Import emulator games', note: 'ROMs, sorted by console', onClick: () => addGames('emulator') },
      { label: 'Run installers', note: 'Setups, archives and disc images', onClick: () => addGames('installers') },
      { label: 'Add one game', note: 'Pick a program yourself', onClick: () => addGames('one') },
    ]} />}</Pop>
  </>
}

/** Everything that waits for the person, behind the bell. */
function News() {
  const { s, go, fail, chooseSave } = useUi()
  const [stores, setStores] = useState(false)
  const items: { key: string; title: string; note: string; button: string; quiet?: boolean; onClick(): void }[] = []
  if (s.update.status === 'available') items.push({ key: 'update', title: `Reborn Game Launcher ${s.update.version} is out`, note: `${s.update.current} --> ${s.update.version}`, button: 'Update', onClick: () => void api.updateCheck().catch(fail) })
  if (s.cloud.status === 'error') items.push({ key: 'cloud', title: 'Your cloud can’t be reached', note: s.cloud.message ?? '', button: 'Open', onClick: () => go({ page: 'settings', section: 'cloud' }) })
  if (s.cloudBefore && s.cloud.status === 'off') items.push({ key: 'cloud', title: `Connect ${s.cloudBefore} on this PC too`, note: 'Then your saves come along. Every PC signs in once.', button: 'Connect', onClick: () => go({ page: 'settings', section: 'cloud' }) })
  const cards = new Set<string>()
  for (const g of s.games) {
    if (g.sharedSave) { if (cards.has(g.sharedSave)) continue; cards.add(g.sharedSave) }
    if (g.save.state === 'conflict') items.push({ key: `c${g.id}`, title: g.sharedSave ?? g.title, note: 'Two different saves', button: 'Choose', onClick: () => chooseSave(g.id) })
    if (g.save.state === 'error') items.push({ key: `e${g.id}`, title: g.sharedSave ?? g.title, note: g.save.message ?? 'Its save couldn’t be backed up', button: 'Open', onClick: () => go({ page: 'game', id: g.id }) })
  }
  for (const a of s.accounts) if (a.status === 'over') items.push({ key: `a${a.id}`, title: `Sign in to ${a.name} again`, note: 'Your sign-in there is over', button: 'Open', onClick: () => go({ page: 'settings', section: a.id === 'retro' ? 'medals' : 'accounts' }) })
  if (s.device.name && s.device.steam === false) items.push({ key: 'steam', title: 'Add the launcher to Steam', note: 'Then it also opens in Gaming Mode.', button: 'Add', onClick: () => void api.steamAdd().catch(fail) })
  for (const d of s.downloads) if (d.status === 'failed' || (d.status === 'paused' && d.message)) items.push({ key: `d${d.gameId}`, title: d.title, note: d.message ?? 'The download didn’t work', button: d.status === 'paused' ? 'Go on' : 'Try again', onClick: () => void api.download(d.gameId, 'resume').catch(fail) })
  if (s.newStores.length) items.push({ key: 'stores', title: s.newStores.map((id) => s.stores.find((x) => x.id === id)?.name).join(' and '), note: `New on this PC. Add ${s.newStores.length === 1 ? 'its' : 'their'} games?`, button: 'Choose', onClick: () => setStores(true) })
  for (const m of s.mods) {
    if (m.state === 'update') items.push({ key: m.id, title: m.name, note: `${m.installed} --> ${m.version}`, button: 'Update', onClick: () => void api.modInstall(m.gameId, m.id).catch(fail) })
    if (m.state === 'offer' && !m.muted) items.push({ key: m.id, title: m.name, note: `A mod for ${m.game}`, button: 'Look', quiet: true, onClick: () => go({ page: 'game', id: m.gameId }) })
  }
  return <>
    <Pop icon="bell" label="News" className="news" badge={items.filter((i) => !i.quiet).length}>{(close) => items.length
      ? <ul>{items.map((i) => <li key={i.key}><div><b>{i.title}</b><small>{i.note}</small></div><button className="secondary" role="menuitem" onClick={() => { close(); i.onClick() }}>{i.button}</button></li>)}</ul>
      : <p className="faint">Nothing new.</p>}</Pop>
    {stores && <ChooseStores onClose={() => { setStores(false); void api.dismissNewStores() }} fail={fail} />}
  </>
}
