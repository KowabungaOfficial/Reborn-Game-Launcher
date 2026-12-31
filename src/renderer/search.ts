import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

/** Other words that people look for. What stands on the page is found anyway. */
const ALSO: Record<string, string> = {
  profile: 'name picture avatar account user device pc', colors: 'theme dark light mode appearance style design background accent look frutiger liquid clear transparent transparency tinted', controllers: 'gamepad joystick buttons xbox playstation nintendo guide overlay game bar battery',
  accounts: 'sign in log in login sign out stores steam epic gog ea ubisoft battle.net amazon itch', medals: 'trophies points retroachievements notification popup pop-up sound overlay', copies: 'backup save history versions restore undo',
  cloud: 'backup sync google drive onedrive dropbox nextcloud webdav restore settings artwork', games: 'steam gog epic library folder scan add import installers network drive nas', downloads: 'install folder location path update', launchers: 'epic ea app ubisoft connect battle.net rockstar install',
  emulators: 'roms retroarch dolphin console', art: 'covers pictures images steamgriddb igdb background hero', mods: 'reborn revived', proton: 'wine umu linux compatibility ge-proton', deck: 'steam deck decky gaming mode', handheld: 'rog ally legion go startup',
  app: 'version update updates tray fullscreen startup autostart battery batteries headset earbuds airpods minimize language',
}
const plain = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[’']/g, '').replace(/\s+/g, ' ')

/**
 * Shows only what matches, by hiding the rest of what the page has drawn. So every setting is found, also those that a part of the page
 * loads later, without a second list of settings that somebody would have to keep up to date.
 */
export function useSearch(root: RefObject<HTMLElement | null>): { words: string; look(s: string): void; hits: number } {
  const [words, look] = useState(''), [hits, setHits] = useState(-1), last = useRef('')
  useLayoutEffect(() => {
    const body = root.current?.querySelector('.settings-body')
    if (!body) return
    // Battery finds batteries, and the other way round.
    const want = plain(words).split(' ').filter(Boolean).map((w) => (w.length > 4 ? w.replace(/(ies|y|s)$/, '') : w))
    const mark = (globalThis as any).CSS?.highlights as Map<string, unknown> | undefined
    const hide = (e: Element, v: boolean) => { if (e.hasAttribute('data-miss') !== v) e.toggleAttribute('data-miss', v) }
    const run = () => {
      let n = 0
      const found: Range[] = []
      for (const part of body.querySelectorAll<HTMLElement>(':scope > section')) {
        const title = plain(part.querySelector('h2')?.textContent ?? ''), also = `${title} ${ALSO[part.id] ?? ''}`
        const text = (e: Element) => plain([e.textContent, ...[...e.querySelectorAll('input[placeholder], [aria-label]')].map((x) => `${x.getAttribute('placeholder') ?? ''} ${x.getAttribute('aria-label') ?? ''}`)].join(' '))
        // Everything between two small headings belongs together.
        const groups: { head?: Element; all: Element[] }[] = [{ all: [] }]
        for (const e of part.children) if (e.tagName === 'H3') groups.push({ head: e, all: [] }); else if (e.tagName !== 'H2') groups.at(-1)!.all.push(e)
        const whole = !want.length || want.every((w) => title.includes(w))
        let some = false
        for (const g of groups) {
          const head = plain(g.head?.textContent ?? ''), all = whole || (!!head && want.every((w) => `${title} ${head}`.includes(w)))
          let any = false
          for (const e of g.all) { const t = all ? '' : text(e), hit = all || want.every((w) => t.includes(w) || head.includes(w) || title.includes(w)) && want.some((w) => t.includes(w)); hide(e, !hit); any ||= hit; if (hit && want.length && !all) n++ }
          if (g.head) hide(g.head, !any)
          some ||= any
        }
        // Only another word for it: the whole section it is.
        if (!some && want.every((w) => also.includes(w))) { for (const e of part.children) hide(e, false); some = true }
        if (some && want.length) n++
        hide(part, !some)
        const link = root.current!.querySelector(`nav a[href="#${part.id}"]`)
        if (link) hide(link, !some)
      }
      if (mark && want.length) {
        const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
        for (let t; (t = walk.nextNode()); ) {
          if ((t.parentElement as HTMLElement | null)?.closest('[data-miss], select, script')) continue
          const s = t.textContent!.toLowerCase()
          for (const w of want) for (let i = s.indexOf(w); i >= 0 && found.length < 400; i = s.indexOf(w, i + w.length)) { const r = new Range(); r.setStart(t, i); r.setEnd(t, i + w.length); found.push(r) }
        }
        mark.set('found', new (globalThis as any).Highlight(...found))
      } else mark?.delete('found')
      setHits(want.length ? n : -1)
    }
    run()
    if (last.current !== words) { last.current = words; if (want.length) body.parentElement?.parentElement?.scrollTo({ top: 0 }) }
    if (!want.length) return
    // Lists that arrive later, and settings that appear when another one is turned on.
    let soon = 0
    const later = new MutationObserver(() => { cancelAnimationFrame(soon); soon = requestAnimationFrame(run) })
    later.observe(body, { childList: true, subtree: true, characterData: true })
    return () => { later.disconnect(); cancelAnimationFrame(soon); mark?.delete('found') }
  }, [words, root])
  return { words, look, hits }
}
