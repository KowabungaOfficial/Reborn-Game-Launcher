import type { BatteryView } from '../../shared/types'
import { useUi } from '../lib'
import { Icon } from './bits'

const PARTS = { left: 'left', right: 'right', case: 'case' }
const words = (b: BatteryView) => b.parts ? b.parts.map((p) => `${p.part ? PARTS[p.part] + ' ' : ''}${p.percent}%${p.charging ? ' (charging)' : ''}`).join(', ') : (b.rough ? (b.percent >= 90 ? 'full' : b.percent >= 50 ? 'about half' : b.percent > 12 ? 'low' : 'almost empty') : `${b.percent}%`) + (b.charging ? ', charging' : '')

/** One icon per wireless device, each with a battery that fills up. */
export function Batteries({ big }: { big?: boolean }) {
  const { s } = useUi()
  if (!s.batteries.length) return null
  return <ul className={big ? 'batteries big-batteries' : 'batteries'} aria-label="Batteries">{s.batteries.map((b) => (
    <li key={b.id} className={b.percent <= 15 && !b.charging ? 'empty-soon' : ''} data-tip={`${b.name}, ${words(b)}`} aria-label={`${b.name}, ${words(b)}`}>
      <Icon name={b.kind} />
      <svg className="cell" viewBox="0 0 22 12" aria-hidden="true"><rect x=".75" y=".75" width="18" height="10.500" rx="3" fill="none" stroke="currentColor" strokeWidth="1.500" /><path d="M20.800 4.300v3.400" stroke="currentColor" strokeWidth="1.800" strokeLinecap="round" /><rect x="2.700" y="2.700" width={Math.max(1.2, 14.1 * b.percent / 100)} height="6.600" rx="1.400" fill="currentColor" />{b.charging && <path className="bolt" d="M10.600 1.600 6.800 6.700h2.500l-.6 3.700 3.900-5.100h-2.500l.5-3.700Z" />}</svg>
      {big && !b.rough && <span>{b.percent}</span>}
    </li>
  ))}</ul>
}
