import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { Activity, ChevronRight, Circle, Copy, Hand, Heart, HeartPulse, LogOut, ScrollText, Search, Shield, Sparkles, Swords, Users } from 'lucide-react'
import type { Odds, RollMode } from '../../../shared/advantage.ts'
import { rollMenuProps } from '../../ui/index.ts'

export type WheelAction = { label: string; run: () => void; disabled?: boolean; pressed?: boolean; roll?: (mode: RollMode) => void; odds?: () => Odds | undefined }

/** Six commands fit around a token; more go on further pages. */
export const wheelPageSize = 6

export function wheelPages<T>(items: T[], size = wheelPageSize): T[][] {
  const pages: T[][] = []
  for (let start = 0; start < items.length; start += size) pages.push(items.slice(start, start + size))
  return pages.length ? pages : [[]]
}

/** What matters most in play comes first (page 1): attacks, then reviving or looting, HP and conditions; sharing and roles last. */
export function wheelOrder<T extends { label: string }>(actions: T[]) {
  const rank = (label: string) => /\([+-]\d+\)$/.test(label) ? 0 : /ชุบชีวิต|ค้นศพ|โต้ตอบ/.test(label) ? 1 : label === 'สภาพ' ? 2
    : label === 'ปรับ HP' ? 3 : label === 'Condition' ? 4 : label === 'เปิดชีต' ? 5 : label === 'เปิดการต่อสู้' ? 6 : 7
  return actions.map((action, index) => ({ action, index })).sort((a, b) => rank(a.action.label) - rank(b.action.label) || a.index - b.index).map(item => item.action)
}

const shortLabels: Record<string, string> = {
  'เปิดชีต': 'ชีต', 'นำ Token ออกจากฉาก': 'นำออก', 'ตั้งเป็น Companion Token': 'Companion', 'ตั้งเป็น Character Token': 'Character',
  'เปิดการต่อสู้': 'ต่อสู้', 'ปรับ HP': 'ปรับ HP', 'โต้ตอบกับ Object': 'โต้ตอบ', 'ค้นศพ / Loot': 'ค้นศพ', 'ดูผลค้นศพ': 'ผลค้นศพ',
  'อนุญาตให้คนในห้องคัดลอก': 'ให้คัดลอก', 'ปิดสิทธิ์คัดลอก': 'ปิดคัดลอก'
}

/** The words under a wheel button: a short name; the full label stays the button's accessible name. */
export function shortLabel(label: string) {
  if (shortLabels[label]) return shortLabels[label]
  const attack = /^(?:โจมตีด้วย )?(.+?) \(([+-]\d+)\)$/.exec(label)
  if (attack) return (attack[1].length > 10 ? attack[1].slice(0, 9) + '…' : attack[1]) + ' ' + attack[2]
  return label.length > 11 ? label.slice(0, 10) + '…' : label
}

function icon(label: string) {
  if (/\([+-]\d+\)$/.test(label)) return Swords
  if (/ค้นศพ/.test(label)) return Search
  if (label === 'เปิดชีต') return ScrollText
  if (label === 'Condition') return Sparkles
  if (label === 'สภาพ') return Activity
  if (label === 'ชุบชีวิต') return HeartPulse
  if (label === 'ปรับ HP') return Heart
  if (/ออกจากฉาก/.test(label)) return LogOut
  if (/Token$/.test(label)) return Users
  if (/คัดลอก/.test(label)) return Copy
  if (label === 'เปิดการต่อสู้') return Shield
  if (/โต้ตอบ/.test(label)) return Hand
  return Circle
}

type Props = {
  /** Centre of the token on screen and the token's radius (pixels). */
  center: { x: number; y: number }; radius: number; bounds: { x: number; y: number }
  title: string; actions: WheelAction[]
  /** Name, HP, conditions, ±HP and the rest, in the plate under the wheel. */
  info: ReactNode; extra?: ReactNode
}

/**
 * The selected token's commands as a ring around it (0.18, after prototype C):
 * up to six buttons per page, a plate underneath with name, HP and ±HP, and a
 * page button when there are more. The middle stays empty, so the token under
 * it can still be dragged.
 */
export function ActionWheel({ center, radius, bounds, title, actions, info, extra }: Props) {
  const pages = wheelPages(actions)
  const [page, setPage] = useState(0)
  useEffect(() => setPage(0), [title])
  const shown = pages[Math.min(page, pages.length - 1)]
  const ring = Math.max(radius + 34, 74)
  const reach = ring + 30
  // Keep the whole wheel (and the plate under it) inside the board.
  const x = Math.max(reach + 4, Math.min(bounds.x - reach - 4, center.x))
  const y = Math.max(reach + 4, Math.min(bounds.y - reach - 110, center.y))
  // The plate hangs under the wheel; with no room left above the dice bar it goes over the wheel instead (0.32.1).
  const plate = useRef<HTMLDivElement>(null)
  const [plateHeight, setPlateHeight] = useState(0)
  useLayoutEffect(() => setPlateHeight(plate.current?.offsetHeight ?? 0))
  const floor = bounds.y - (bounds.x > 760 ? 88 : 8)
  const above = y + ring + 36 + plateHeight > floor && y - ring - 36 - plateHeight > 64
  return <div className="action-wheel" role="toolbar" aria-label={title}
    style={{ left: x, top: y, '--ring': ring + 'px', '--hub': radius * 2 + 10 + 'px',
      '--wheel-x': x + 'px', '--board-width': bounds.x + 'px' } as CSSProperties}>
    <span className="action-wheel-hub" aria-hidden="true" />
    <span className="action-wheel-track" aria-hidden="true" />
    {shown.map((action, index) => {
      const angle = -90 + index * (360 / Math.max(shown.length, 3))
      const Icon = icon(action.label)
      return <button key={page + ':' + action.label} type="button" className={'action-wheel-item' + (Icon === Swords ? ' attack' : '')}
        style={{ '--angle': angle + 'deg', '--delay': index * 25 + 'ms' } as CSSProperties}
        aria-label={action.label} title={action.label} disabled={action.disabled} aria-pressed={action.pressed}
        {...(action.roll ? rollMenuProps(action.roll, { odds: action.odds, title: action.label }) : {})} onClick={action.run}>
        <Icon size={20} aria-hidden="true" /><span>{shortLabel(action.label)}</span>
      </button>
    })}
    <div className="action-wheel-plate" ref={plate} style={{ [above ? 'bottom' : 'top']: 'calc(50% + ' + (ring + 36) + 'px)' }}>
      {info}
      {pages.length > 1 && <button type="button" className="action-wheel-page" aria-label="หน้าถัดไปของคำสั่ง"
        title="คำสั่งหน้าถัดไป" onClick={() => setPage((page + 1) % pages.length)}>
        {page + 1}/{pages.length}<ChevronRight size={14} aria-hidden="true" /></button>}
      {extra}
    </div>
  </div>
}
