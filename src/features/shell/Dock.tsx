import { useEffect, useLayoutEffect, useRef } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { ChevronDown, ChevronUp, Pin, PinOff, X } from 'lucide-react'
import type { PanelId } from './panelRegistry.ts'
import { MoveHandle, useMovable } from '../../ui/index.ts'
import { panelIcons, panelTabs } from './panelIcons.tsx'

/** `key`: a sheet is keyed by its character, so it keeps its state when it moves up in the dock.
 * `scroll`: where the panel was scrolled to, and a callback to remember it. */
export type DockItem = { id: PanelId; key?: string; title: string; body: ReactNode; scroll?: { top: number; save: (top: number) => void } }

/**
 * The right-hand dock: up to two panels stacked. Keeps the old drawer's id and
 * class so panel content styled for the drawer looks the same until each
 * panel is rebuilt with the UI kit.
 *
 * Phones only: `hidden` panels stay mounted but out of sight, and `tab`, named
 * after its character, brings one hidden sheet back exactly as it was.
 */
export function Dock({ items, pinned, pin, close, tuck, tab, hidden }: {
  items: DockItem[]; pinned: PanelId | null; pin: (id: PanelId) => void; close: (id: PanelId) => void
  /** Phones only: tuck the sheets away. */
  tuck?: () => void
  tab?: { name: string; show: () => void }; hidden: PanelId[]
}) {
  const movable = useMovable('dock')
  const shown = items.filter(item => !hidden.includes(item.id))
  const back = tab && <button type="button" className="sheet-tab" aria-label={'กลับไปที่ชีต ' + tab.name} onClick={tab.show}>
    <span aria-hidden="true" className="hud-dock-icon">{panelIcons.actor}</span><span className="sheet-tab-name"><span className="sheet-tab-word">ชีต </span>{tab.name}</span><ChevronUp size={16} aria-hidden="true" />
  </button>
  return <>
    <aside className="table-drawer panel hud-dock" id="table-drawer" aria-label="แผงเครื่องมือ" hidden={!shown.length} data-count={shown.length} {...movable}>
      {/* Another panel is open: the tab stands right above it. */}
      {shown.length > 0 && back}
      {items.map(item => <section key={item.key ?? item.id} className="hud-dock-panel" aria-label={item.title} hidden={!shown.includes(item)} style={{ '--_tab': panelTabs[item.id] } as CSSProperties}>
        <header className="hud-dock-head">
          {item === shown[0] && <MoveHandle id="dock" label="แผงเครื่องมือ" />}
          <span aria-hidden="true" className="hud-dock-icon">{panelIcons[item.id]}</span>
          <h2>{item.title}</h2>
          {/* The dock holds two panels, so while a sheet is pinned the one under it cannot be. */}
          {(pinned !== 'actor' || item.id === 'actor') && <button type="button" className={'hud-dock-action' + (item.id === 'actor' ? ' hud-dock-keep' : '')} aria-pressed={pinned === item.id}
            aria-label={pinned === item.id ? 'เลิกปักหมุด ' + item.title : 'ปักหมุด ' + item.title}
            title={pinned === item.id ? 'เปิดค้างไว้อยู่ · กดเพื่อเลิกปักหมุด' : 'ปักหมุดไว้ เปิดแผงอื่นแล้วแผงนี้ยังอยู่'} onClick={() => pin(item.id)}>
            {pinned === item.id && item.id !== 'actor' ? <PinOff size={16} aria-hidden="true" /> : <Pin size={16} aria-hidden="true" />}
            {item.id === 'actor' && <span aria-hidden="true">{pinned === 'actor' ? 'ค้างอยู่' : 'เปิดค้าง'}</span>}
          </button>}
          {tuck && (item.id === 'actor' || item.id === 'actor2') && <button type="button" className="hud-dock-action" aria-label={'ย่อ ' + item.title} title="ย่อเป็นแท็บเล็ก" onClick={tuck}>
            <ChevronDown size={16} aria-hidden="true" />
          </button>}
          <button type="button" className="hud-dock-action" aria-label={'ปิด ' + item.title} title="ปิด (Esc)" onClick={() => close(item.id)}>
            <X size={16} aria-hidden="true" />
          </button>
        </header>
        <DockBody scroll={item.scroll} shown={shown.includes(item)}>{item.body}</DockBody>
      </section>)}
    </aside>
    {!shown.length && back}
  </>
}

/** A panel's scrolling body. With `scroll` it returns to that place when it appears, also when its content loads in late. */
function DockBody({ scroll, shown, children }: { scroll: DockItem['scroll']; shown: boolean; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null)
  const latest = useRef(scroll)
  latest.current = scroll
  // Until the wanted place is reached (or the user scrolls), a clamped position is not saved over it.
  const wanted = useRef<number>(undefined)
  const keeps = Boolean(scroll)
  useLayoutEffect(() => {
    const element = body.current
    if (!element || !shown || !keeps) return
    wanted.current = latest.current?.top || undefined
    const settle = () => {
      if (wanted.current === undefined) return
      element.scrollTop = wanted.current
      if (Math.abs(element.scrollTop - wanted.current) < 2) wanted.current = undefined
    }
    settle()
    const give = () => { wanted.current = undefined }
    const watch = new ResizeObserver(settle)
    for (const child of element.children) watch.observe(child)
    const timer = setTimeout(give, 4000)
    const gestures = ['wheel', 'pointerdown', 'keydown'] as const
    for (const name of gestures) element.addEventListener(name, give, { passive: true })
    return () => {
      watch.disconnect(); clearTimeout(timer)
      for (const name of gestures) element.removeEventListener(name, give)
    }
  }, [shown, keeps])
  useEffect(() => {
    const element = body.current
    if (!element || !keeps) return
    const remember = () => { if (wanted.current === undefined && element.offsetParent) latest.current?.save(element.scrollTop) }
    element.addEventListener('scroll', remember, { passive: true })
    return () => element.removeEventListener('scroll', remember)
  }, [keeps])
  return <div ref={body} className="drawer-content hud-dock-body">{children}</div>
}
