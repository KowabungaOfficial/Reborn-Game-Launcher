import { useEffect, useRef, useState } from 'react'
import type { GameView, StoreId } from '../../shared/types'
import { ago, api, played, fromName, useTick, useUi, useWindow, type Sort } from '../lib'
import { ContextMenu, Cover, Dialog, Icon, saveLine } from '../parts/bits'
import { downloadOf, Meter, shortLine } from '../parts/downloads'
import { GamePage } from './Game'
import { StoreChecks } from './Setup'

export function Library({ query, clear }: { query: string; clear(): void }) {
  const { s, go, play, addGames, fail, browse: b } = useUi()
  const [menu, setMenu] = useState<{ x: number; y: number; id: string }>()
  const root = useRef<HTMLElement>(null), ul = useRef<HTMLUListElement>(null)
  const part = useWindow(ul, b.games.length, b.games.findIndex((g) => g.id === b.selected), `${b.view}/${b.names}/${s.settings.playButtons}`)
  const drawn = b.games.slice(part.from, part.to)
  useTick(60_000)
  // Coming back, or picking at random: the chosen game is on screen.
  useEffect(() => { root.current?.querySelector('[data-chosen]')?.scrollIntoView({ block: 'nearest' }) }, [b.selected, b.view])

  if (!s.games.some((g) => !g.missing)) return (
    <section className="empty">
      <h1>{s.scanning ? 'Looking for your games…' : 'No games yet'}</h1>
      {!s.scanning && <><p>Turn on a store you use, or add games from a folder.</p><div className="actions"><button className="primary" onClick={() => go({ page: 'settings', section: 'games' })}>Choose stores</button><button className="secondary" onClick={() => addGames('folder')}>Scan a folder</button><button className="secondary" onClick={() => addGames('emulator')}>Import emulator games</button><button className="secondary" onClick={() => addGames('installers')}>Run installers</button></div></>}
    </section>
  )
  if (!b.games.length) return <section className="empty"><p>{query ? `Nothing in your library matches “${query}”.` : 'Nothing here.'}</p><button className="secondary" onClick={() => { clear(); b.set({ show: 'all', have: 'all' }) }}>Show all games</button></section>

  const about = (id: string) => (b.view === 'details' ? b.set({ selected: id }) : go({ page: 'game', id }))
  /** What stands under a cover, and on the button that belongs to it. */
  const line = (g: GameView) => { const d = downloadOf(s.downloads, g.id); return s.run?.gameId === g.id ? 'Running' : d ? shortLine(d) : g.away && !g.minutes ? 'Not installed' : played(g.minutes, g.lastPlayed) }
  const verb = (g: GameView) => (g.away ? (downloadOf(s.downloads, g.id) ? 'Downloading' : g.needs ? `Needs ${g.needs}` : 'Download') : 'Play')
  /** One click on the artwork starts the game. The second half of a double click does nothing. */
  const launch = (g: GameView, e: React.MouseEvent) => { b.set({ selected: g.id }); if (e.detail < 2 && s.run?.gameId !== g.id) play(g.id) }
  /** The same on a cover and in a list: right button for more, arrows to move, Enter to play. */
  const row = (g: GameView) => ({
    'data-chosen': g.id === b.selected || undefined, 'aria-pressed': g.id === b.selected,
    onClick: () => b.set({ selected: g.id }),
    onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); b.set({ selected: g.id }); setMenu({ x: e.clientX, y: e.clientY, id: g.id }) },
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => { if (e.key === 'Enter') { e.preventDefault(); play(g.id) } else if (e.key === 'i') about(g.id); else moveFocus(e) },
    onFocus: (e: React.FocusEvent<HTMLElement>) => { if (e.currentTarget.matches(':focus-visible')) b.set({ selected: g.id }) },
  })
  const m = menu && s.games.find((g) => g.id === menu.id)
  const update = (id: string, p: Parameters<typeof api.updateGame>[1]) => void api.updateGame(id, p).catch(fail)
  const over = m && <ContextMenu at={menu} onClose={() => setMenu(undefined)} items={[
    ...(m.away ? (m.needs || downloadOf(s.downloads, m.id) ? [] : [{ label: 'Download', onClick: () => play(m.id) }]) : s.run ? [] : [{ label: 'Play', onClick: () => play(m.id) }]), { label: m.away ? 'More about it' : 'Saves and options', onClick: () => go({ page: 'game', id: m.id }) },
    { label: m.favorite ? 'Remove from favorites' : 'Add to favorites', onClick: () => update(m.id, { favorite: !m.favorite }) }, ...(m.away ? [] : [{ label: 'Open the game’s folder', onClick: () => void api.openPath(m.installDir) }]),
    { label: m.hidden ? 'Show in the library again' : 'Hide from the library', onClick: () => update(m.id, { hidden: !m.hidden }) },
  ]} />

  if (b.view === 'details') return (
    <section className="split" ref={root}>
      <ul className="side windowed" ref={ul} style={part.style}>{drawn.map((g) => <li key={g.id} className={g.away ? 'away' : undefined}><button className="side-row" {...row(g)} onDoubleClick={() => play(g.id)}><Cover g={g} small /><span>{g.title}</span><Flags g={g} /></button></li>)}</ul>
      <div className="split-page">{b.selected && <GamePage id={b.selected} key={b.selected} />}</div>
      {over}
    </section>
  )
  if (b.view === 'list') return (
    <section className="rows" ref={root}>
      <div className="rows-head"><Head sort="name" label="Name" /><span>From</span><Head sort="recent" label="Last played" /><Head sort="time" label="Time played" /><span>Achievements</span><span>Save</span></div>
      <ul className="windowed" ref={ul} style={part.style}>{drawn.map((g) => {
        const l = saveLine(g.save, s.cloud.status !== 'off')
        return <li key={g.id} className={g.away ? 'game-row away' : 'game-row'}><button className="row-open" title={g.title} {...row(g)} onClick={(e) => { if ((e.target as Element).closest('.cover')) launch(g, e); else b.set({ selected: g.id }) }} onDoubleClick={(e) => { if (!(e.target as Element).closest('.cover')) play(g.id) }}><span className="row-name"><Cover g={g} small /><b>{g.title}</b>{g.favorite && <Icon name="star" fill />}</span><span>{fromName(g)}</span><span>{g.lastPlayed ? ago(g.lastPlayed) : ''}</span><span>{line(g)}</span><span>{g.trophies ? `${g.trophies.unlocked} of ${g.trophies.total}` : ''}</span><span className={g.away ? '' : l.tone}>{g.away && !g.save.blocks.length ? '' : l.text}</span></button>
          <span className="row-buttons"><button className="tool" data-tip="Saves and options" aria-label={`Saves and options of ${g.title}`} onClick={() => about(g.id)}><Icon name="info" /></button><button className="play-dot" aria-label={`${verb(g)} ${g.title}`} disabled={(!!s.run && !g.away) || !!g.needs || !!downloadOf(s.downloads, g.id)} onClick={() => play(g.id)}><Icon name={g.away ? 'download' : 'play'} fill={!g.away} /></button></span></li>
      })}</ul>
      {over}
    </section>
  )
  return (
    <section className="library" ref={root}>
      <ul className="grid windowed" ref={ul} style={part.style}>{drawn.map((g) => (
        <li key={g.id} className={g.away ? 'tile away' : 'tile'}>
          <div className="frame">
            <button className="tile-open" {...row(g)} aria-pressed={undefined} aria-label={`${verb(g)} ${g.title}, ${line(g)}`} title={g.needs ? `${g.title} has to be installed with ${g.needs}` : `${verb(g)} ${g.title}`} onClick={(e) => launch(g, e)}><Cover g={g} />{g.away && !downloadOf(s.downloads, g.id) && !g.needs && <span className="tile-get"><Icon name="download" /></span>}{downloadOf(s.downloads, g.id) && <span className="tile-meter"><Meter d={downloadOf(s.downloads, g.id)!} /></span>}</button>
            <button className="tile-info" aria-label={`Saves and options of ${g.title}`} data-tip="Saves and options" onClick={() => about(g.id)}><Icon name="info" /></button>
          </div>
          {s.settings.playButtons && <button className="tile-play" aria-label={`${verb(g)} ${g.title}`} disabled={(!!s.run && !g.away) || !!g.needs || !!downloadOf(s.downloads, g.id)} onClick={(e) => launch(g, e)}><Icon name={g.away ? 'download' : 'play'} fill={!g.away} />{s.run?.gameId === g.id ? 'Running' : g.needs ? 'Other app' : verb(g)}</button>}
          {b.names && <b className="tile-name">{g.title}</b>}
          <p className="tile-line"><Icon name={g.away && !g.minutes || downloadOf(s.downloads, g.id) ? 'download' : 'clock'} /><span>{line(g)}</span><Flags g={g} /></p>
        </li>
      ))}</ul>
      {over}
    </section>
  )

  function Head({ sort, label }: { sort: Sort; label: string }) {
    const on = b.sort === sort
    return <button aria-pressed={on} onClick={() => b.set({ sort, flipped: on ? !b.flipped : false })}>{label}{on && <Icon name={(sort === 'name') === b.flipped ? 'down' : 'up'} />}</button>
  }
}

/** Small signs next to a game: a favorite, or a save that needs a look. */
function Flags({ g }: { g: GameView }) {
  const { s } = useUi()
  const l = saveLine(g.save, s.cloud.status !== 'off')
  return <span className="flags">{['conflict', 'error'].includes(g.save.state) && <span className={l.tone} title={l.text} aria-label={l.text}><Icon name="alert" /></span>}{g.favorite && <span title="Favorite" aria-label="Favorite"><Icon name="star" fill /></span>}</span>
}

/** Arrow keys walk through the games. */
function moveFocus(e: React.KeyboardEvent<HTMLElement>) {
  if (!e.key.startsWith('Arrow')) return
  const all = [...document.querySelectorAll<HTMLElement>('.tile-open, .row-open, .side-row')], i = all.indexOf(e.currentTarget)
  const top = all[0]!.getBoundingClientRect().top, first = all.findIndex((x) => x.getBoundingClientRect().top > top + 5), cols = first < 0 ? all.length : first
  const to = { ArrowLeft: i - 1, ArrowRight: i + 1, ArrowUp: i - cols, ArrowDown: i + cols }[e.key]!
  if (all[to]) { e.preventDefault(); all[to].focus({ focusVisible: true } as FocusOptions) }
}

export function ChooseStores({ onClose, fail }: { onClose(): void; fail(e: unknown): void }) {
  const { s } = useUi()
  const [on, set] = useState<Set<StoreId>>(() => new Set([...(s.settings.stores ?? []), ...s.newStores]))
  return <Dialog title="Which stores should the launcher use?" onClose={onClose} actions={<button className="primary" onClick={() => void api.chooseStores([...on]).then(onClose, fail)}>Save</button>}><StoreChecks stores={s.stores} on={on} set={set} /></Dialog>
}
