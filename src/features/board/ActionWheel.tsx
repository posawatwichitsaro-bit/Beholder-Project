import { phoneWheel, type WheelSpace } from './phoneWheel.ts'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode, RefObject } from 'react'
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
  /** Half the drawn width plus the six pixels occupied by corner handles. */
  tokenHalf?: number
  title: string; actions: WheelAction[]
  /** Name, HP, conditions, ±HP and the rest, in the plate under the wheel. */
  info: ReactNode; extra?: ReactNode
}

const hudParts = '.board-tools, .hud-rail, .initiative-bar, .turn-banner, .action-bar, .dice-bar, .combat-panel, .hud-dock, .damage-queue'
/** The part of the board no HUD piece lies over, in board pixels. */
export function clearSpace(board: Element): WheelSpace {
  const frame = board.getBoundingClientRect()
  const next = { left: 6, top: 6, right: frame.width - 6, bottom: frame.height - 6 }
  for (const element of board.closest('.table')!.querySelectorAll(hudParts)) {
    const box = element.getBoundingClientRect()
    if (!box.height || getComputedStyle(element).visibility === 'hidden') continue
    if (element.matches('.board-tools, .hud-rail, .dice-bar.edge-right')) {
      if (box.left < frame.left + frame.width / 2) next.left = Math.max(next.left, box.right - frame.left + 6)
      else next.right = Math.min(next.right, box.left - frame.left - 6)
    } else if (element.matches('.initiative-bar, .turn-banner')) next.top = Math.max(next.top, box.bottom - frame.top + 6)
    else next.bottom = Math.min(next.bottom, box.top - frame.top - 6)
  }
  return next
}

// The phone HUD can change size without resizing the board (e.g. expanding the Action Bar).
function useWheelSpace(plate: RefObject<HTMLDivElement | null>, phone: boolean, bounds: Props['bounds']) {
  const [space, setSpace] = useState<WheelSpace>()
  useLayoutEffect(() => {
    if (!phone) return
    const board = plate.current!.closest('.board')!
    const table = board.closest('.table')!
    const selector = hudParts
    const measure = () => {
      const next = clearSpace(board)
      setSpace(old => old && old.left === next.left && old.right === next.right &&
        old.top === next.top && old.bottom === next.bottom ? old : next)
    }
    const resize = new ResizeObserver(measure)
    const observe = () => {
      resize.disconnect()
      table.querySelectorAll(selector).forEach(el => resize.observe(el))
      measure()
    }
    observe()
    const changes = new MutationObserver(records => {
      if (records.some(r => r.target instanceof Element && r.target.matches(selector))) measure()
      if (records.some(r => [...r.addedNodes, ...r.removedNodes].some(node =>
        node instanceof Element && (node.matches(selector) || node.querySelector(selector))))) observe()
    })
    changes.observe(table, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] })
    return () => { changes.disconnect(); resize.disconnect() }
  }, [phone, bounds.x, bounds.y])
  return phone ? space : undefined
}

/**
 * The selected token's commands as a ring around it (0.18, after prototype C):
 * up to six buttons per page, a plate underneath with name, HP and ±HP, and a
 * page button when there are more. The middle stays empty, so the token under
 * it can still be dragged.
 */
export function ActionWheel({ tokenHalf, center, radius, bounds, title, actions, info, extra }: Props) {
  // Tapping a token opens the ring under the finger, and the click of that same tap then lands on a ring button
  // (it opened the sheet by itself). Only a press that began on the ring may use it.
  const wheel = useRef<HTMLDivElement>(null)
  const armed = useRef(false)
  useEffect(() => {
    const press = (event: PointerEvent) => { armed.current = wheel.current?.contains(event.target as Node) ?? false }
    window.addEventListener('pointerdown', press, true)
    return () => window.removeEventListener('pointerdown', press, true)
  }, [])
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
  const phone = tokenHalf !== undefined && bounds.x <= 760
  useLayoutEffect(() => {
    const element = plate.current!
    setPlateHeight(phone ? Math.max(element.offsetHeight, element.scrollHeight) : element.offsetHeight)
  })
  const space = useWheelSpace(plate, phone, bounds)
  const compact = phone && space && phoneWheel(space, center, tokenHalf, ring, shown.length, plateHeight)
  // Keep the same wrap width in both layouts so measuring the plate cannot change its layout back.
  const plateWidth = phone && space ? Math.min(440, bounds.x * .8, space.right - space.left) : undefined
  const plateStyle = compact && space ? {
    left: (space.left + space.right) / 2, top: compact.plateY, maxWidth: plateWidth, maxHeight: compact.limit,
    overflowY: 'auto', transform: 'translateX(-50%)', animation: 'none'
  } : space ? {
    '--_left': space.left + 'px', '--_right': bounds.x - space.right + 'px', maxWidth: plateWidth
  } : {}
  const floor = bounds.y - (bounds.x > 760 ? 88 : 8)
  const above = y + ring + 36 + plateHeight > floor && y - ring - 36 - plateHeight > 64
  return <div ref={wheel} className="action-wheel" role="toolbar" aria-label={title}
    // detail 0 is a keyboard press, which never comes from a finger lifting.
    onClickCapture={event => { if (event.detail !== 0 && !armed.current) { event.preventDefault(); event.stopPropagation() } }}
    style={compact ? { inset: 0, width: '100%', height: '100%', transform: 'none' } : {
      left: x, top: y, '--ring': ring + 'px', '--hub': radius * 2 + 10 + 'px',
      '--wheel-x': x + 'px', '--board-width': bounds.x + 'px' } as CSSProperties}>
    {!compact && <>
      <span className="action-wheel-hub" aria-hidden="true" />
      <span className="action-wheel-track" aria-hidden="true" />
    </>}
    {shown.map((action, index) => {
      const angle = -90 + index * (360 / Math.max(shown.length, 3))
      const Icon = icon(action.label)
      return <button key={page + ':' + action.label} type="button" className={'action-wheel-item' + (Icon === Swords ? ' attack' : '')}
        style={compact ? { left: compact.buttons[index].x, top: compact.buttons[index].y, '--size': compact.size + 'px',
          transform: 'translate(-50%, -50%)', animation: 'none' } as CSSProperties : { '--angle': angle + 'deg', '--delay': index * 25 + 'ms' } as CSSProperties}
        aria-label={action.label} title={action.label} disabled={action.disabled} aria-pressed={action.pressed}
        {...(action.roll ? rollMenuProps(action.roll, { odds: action.odds, title: action.label }) : {})} onClick={action.run}>
        <Icon size={20} aria-hidden="true" /><span>{shortLabel(action.label)}</span>
      </button>
    })}
    <div className="action-wheel-plate" ref={plate} style={(compact ? plateStyle : {
      ...plateStyle, [above ? 'bottom' : 'top']: 'calc(50% + ' + (ring + 36) + 'px)'
    }) as CSSProperties}>
      {info}
      {pages.length > 1 && <button type="button" className="action-wheel-page" aria-label="หน้าถัดไปของคำสั่ง"
        title="คำสั่งหน้าถัดไป" onClick={() => setPage((page + 1) % pages.length)}>
        {page + 1}/{pages.length}<ChevronRight size={14} aria-hidden="true" /></button>}
      {extra}
    </div>
  </div>
}
