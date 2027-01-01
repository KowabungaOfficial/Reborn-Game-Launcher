import marks from '../logos/marks.json'
import { Icon, type IconName } from './bits'

/** Logos with colors of their own. Where they come from is written down next to them. */
const PICTURES = Object.fromEntries(Object.entries(import.meta.glob<string>('../logos/*.{svg,webp}', { eager: true, query: '?url', import: 'default' })).map(([f, url]) => [/([\w-]+)\.\w+$/.exec(f)![1]!, url]))
const MARKS: Record<string, { d: string; tint?: string }> = marks
/** What has no logo, because it isn't a company's. */
const OWN: Record<string, IconName> = { mystore: 'shop', webdav: 'globe', s3: 'cloud', folder: 'folder', recomp: 'cartridge', recompmedals: 'trophy', own: 'trophy' }
const SAME: Record<string, string> = { 'gog-offline': 'gog' }

/** The logo of a store, an account, a cloud or an emulator. The name stands beside it, so it says nothing by itself. */
export function Logo({ id, small }: { id: string; small?: boolean }) {
  const k = SAME[id] ?? id, m = MARKS[k], cls = small ? 'logo small' : 'logo'
  if (m) return <span className={cls} data-logo={k} aria-hidden="true"><svg viewBox="-.8 -.8 25.6 25.6" fill="currentColor" style={m.tint ? { color: m.tint } : undefined}><path d={m.d} /></svg></span>
  if (PICTURES[k]) return <span className={cls} data-logo={k} aria-hidden="true"><img src={PICTURES[k]} alt="" draggable={false} /></span>
  return <span className={cls} data-logo={k} aria-hidden="true"><Icon name={OWN[k] ?? 'shop'} /></span>
}
