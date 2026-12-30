import type { ReactNode } from 'react'
import { api } from '../lib'

/** Bold, code and links inside one line. */
function inline(t: string): ReactNode[] {
  const out: ReactNode[] = []
  const re = /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\((https:\/\/[^)\s]+)\)|(https:\/\/[^\s)]+)/g
  let at = 0
  for (let m; (m = re.exec(t)); at = re.lastIndex) {
    if (m.index > at) out.push(t.slice(at, m.index))
    const k = m.index
    if (m[1]) out.push(<b key={k}>{m[1]}</b>)
    else if (m[2]) out.push(<code key={k}>{m[2]}</code>)
    else { const url = m[4] ?? m[5]!; out.push(<button key={k} className="link" onClick={() => void api.openLink(url)}>{m[3] ?? url}</button>) }
  }
  if (at < t.length) out.push(t.slice(at))
  return out
}

/** A release description: headings, lists and paragraphs. Pictures and HTML are left out. */
export function Notes({ text }: { text: string }) {
  const blocks: ReactNode[] = []
  let items: string[] = []
  const flush = () => { if (items.length) { blocks.push(<ul key={`u${blocks.length}`}>{items.map((x, i) => <li key={i}>{inline(x)}</li>)}</ul>); items = [] } }
  for (const raw of text.replace(/<!--[\s\S]*?-->/g, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/<[^>]+>/g, '').split('\n')) {
    const line = raw.trimEnd()
    const li = /^\s*[-*+]\s+(.*)$/.exec(line) ?? /^\s*\d+[.)]\s+(.*)$/.exec(line)
    if (li) { items.push(li[1]!); continue }
    if (/^\s{2,}\S/.test(line) && items.length) { items[items.length - 1] += ' ' + line.trim(); continue }
    flush()
    const h = /^#{1,6}\s+(.*)$/.exec(line)
    if (h) blocks.push(<h3 key={blocks.length}>{inline(h[1]!)}</h3>)
    else if (line.trim() && !/^\s*(-{3,}|_{3,})\s*$/.test(line)) blocks.push(<p key={blocks.length}>{inline(line.replace(/^>\s?(\[![A-Z]+\])?/, '').trim())}</p>)
  }
  flush()
  return <div className="notes">{blocks}</div>
}
