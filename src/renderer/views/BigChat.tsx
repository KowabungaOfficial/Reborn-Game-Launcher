import { QUICK } from '../../shared/quick'
import { useEffect, useImperativeHandle, useRef, type Ref } from 'react'
import { api, useUi } from '../lib'
import { focus, steer, type Press } from '../gamepad'
import { Icon } from '../parts/bits'
import { ChatHead, Messages, OnlyThere, PersonLine, useChat, usePeople, Writer } from '../parts/chat'
import { SERVICE } from '../parts/people'

export interface BigChatPad { press(p: Press): void }

/** The conversations in fullscreen: people on the left, messages on the right. */
export function BigChat({ pad, friend, held, pick, close, calm }: { /** Doesn't take the focus by itself. */ calm?: boolean; pad: Ref<BigChatPad>; friend?: string; held: boolean; pick(id: string): void; close(): void }) {
  const { s, fail } = useUi(), root = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null)
  const people = usePeople(), f = s.friends.find((x) => x.id === friend) ?? people[0]?.f, v = useChat(f?.id)
  const page = () => { if (f) void api.chatPage(f.id).catch(fail) }
  useEffect(() => { if (v && !(calm && !root.current?.contains(document.activeElement))) focus(root.current?.querySelector<HTMLElement>(held ? '.quick button:not(:disabled), .chat-away .primary' : '.writer textarea')) }, [v?.id, v?.how])
  useImperativeHandle(pad, () => ({
    press(p) {
      const q = <T extends HTMLElement>(sel: string) => root.current?.querySelector<T>(sel)
      if (p === 'x') return q<HTMLButtonElement>('.chat-head .invite-to')?.click()
      if (p === 'y') { if (input.current && !input.current.disabled) { input.current.focus(); steer(root.current!, 'a', close) } return }
      if (p === 'lb' || p === 'rb') { const n = people.findIndex((x) => x.f.id === f?.id), to = people[Math.max(0, Math.min(people.length - 1, n + (p === 'lb' ? -1 : 1)))]; if (to) pick(to.f.id); return }
      if (p === 'lt' || p === 'rt') return q('.messages')?.scrollBy({ top: (p === 'rt' ? .7 : -.7) * innerHeight, behavior: 'smooth' })
      steer(root.current!, p, close)
    },
  }), [people, f?.id, v])
  return <div className="big-chat chat" ref={root}>
    <nav aria-label="Conversations"><h2>Messages</h2><ul>{people.slice(0, 200).map(({ f: x, c }) => <li key={x.id} className="friend" data-state={x.state}><button aria-current={x.id === f?.id ? 'page' : undefined} onClick={() => pick(x.id)}><PersonLine f={x} c={c} /></button></li>)}</ul>{!people.length && <p className="people-none">No friends yet. Sign in to your stores under Settings, Accounts.</p>}</nav>
    {f && <div className="chat-main" key={f.id}><ChatHead v={v} f={f} pad />
      {v?.how === 'here' && <>{v.error && <p className="chat-error"><span>{v.error}</span>{v.page && <button className="link" onClick={page}>Use {SERVICE[f.from]}’s own chat page</button>}</p>}<Messages v={v} name={f.name} /><Writer v={v} name={f.name} input={input} quick={QUICK} /></>}
      {v?.how === 'page' && <div className="chat-away"><Icon name="chat" /><h2>{SERVICE[f.from]} shows its messages on a page of its own</h2><p>It opens here in the launcher. {v.page?.note.split('. ').slice(1).join('. ')}</p><button className="primary" onClick={page}>Open the page</button></div>}
      {v?.how === 'app' && <OnlyThere v={v} f={f} />}
    </div>}
  </div>
}
