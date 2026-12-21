import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode, RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, ChevronUp, GripVertical, PanelRightClose, PictureInPicture2, Pin, PinOff, X } from 'lucide-react'
import type { PanelId } from './panelRegistry.ts'
import { MoveHandle, arrowStep, followPointer, useMovable } from '../../ui/index.ts'
import { detachedPlace, fitWindow, resizeWindow } from './windows.ts'
import type { Area, Box, PanelWindow, WindowPlace } from './windows.ts'
import { panelIcons, panelTabs } from './panelIcons.tsx'

/** `key`: a sheet is keyed by its character, so it keeps its state when it moves up in the dock.
 * `scroll`: where the panel was scrolled to, and a callback to remember it. */
export type DockItem = { id: PanelId; key?: string; title: string; body: ReactNode; scroll?: { top: number; save: (top: number) => void } }

/** Some of this panel's window lies under another window, or under the dock. */
export function isCovered(id: PanelId) {
  const own = document.querySelector<HTMLElement>('.hud-window[data-window="' + id + '"]')
  if (!own) return false
  const box = own.getBoundingClientRect()
  const above = [...document.querySelectorAll<HTMLElement>('.hud-window')].filter(item => Number(item.style.zIndex) > Number(own.style.zIndex))
  return [...above, ...document.querySelectorAll('.hud-dock:not([hidden], [data-behind])')].some(item => {
    const over = item.getBoundingClientRect()
    return over.left < box.right && over.right > box.left && over.top < box.bottom && over.bottom > box.top
  })
}

/** HUD pieces that stay above the windows; a title bar may not end up under one of them. */
const coverSelector = '.initiative-bar, .turn-banner'

/**
 * The right-hand dock: up to two panels stacked. Keeps the old drawer's id and
 * class so panel content styled for the drawer looks the same until each
 * panel is rebuilt with the UI kit.
 *
 * Phones only: `hidden` panels stay mounted but out of sight, and `tab`, named
 * after its character, brings one hidden sheet back exactly as it was.
 *
 * Desktop: `windows` are panels detached from the dock, over the board and
 * under the HUD. Every panel is drawn into an element of its own, which moves
 * between the dock and the windows, so a half-typed line, an open tab and the
 * scroll all come along.
 */
export function Dock({ items, pinned, pin, close, tuck, tab, hidden, windows, dockFront, raiseDock, detach, attach, raise, place }: {
  items: DockItem[]; pinned: PanelId | null; pin: (id: PanelId) => void; close: (id: PanelId) => void
  /** Phones only: tuck the sheets away. */
  tuck?: () => void
  tab?: { name: string; show: () => void }; hidden: PanelId[]
  /** Open windows, back to front. */
  windows: PanelWindow[]
  /** The dock lies over the windows where they overlap; pressing on it asks for that. */
  dockFront: boolean; raiseDock: () => void
  /** Absent where windows do not fit (narrow and short screens). */
  detach?: (id: PanelId, place: WindowPlace) => void
  attach: (id: PanelId) => void; raise: (id: PanelId) => void; place: (id: PanelId, place: WindowPlace) => void
}) {
  const movable = useMovable('dock')
  const slots = useRef<HTMLDivElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  const hosts = useRef(new Map<string, HTMLElement>())
  const [space, setSpace] = useState<{ area: Area; covers: Box[] }>()
  const keyOf = (item: DockItem) => item.key ?? item.id
  const hostOf = (key: string) => {
    let host = hosts.current.get(key)
    if (!host) { host = document.createElement('div'); host.className = 'hud-panel-host'; hosts.current.set(key, host) }
    return host
  }
  const windowFor = (item: DockItem) => windows.find(entry => entry.id === item.id)
  const docked = items.filter(item => !windowFor(item))
  const shown = docked.filter(item => !hidden.includes(item.id))

  /** The room windows have now, and what of the HUD covers it. */
  const measure = () => {
    const box = layer.current?.getBoundingClientRect()
    if (!box) return
    const covers = [...layer.current!.parentElement!.querySelectorAll(coverSelector)].map(item => item.getBoundingClientRect())
      .filter(rect => rect.width && rect.bottom > box.top)
      .map(rect => ({ left: rect.left - box.left, top: rect.top - box.top, right: rect.right - box.left, bottom: rect.bottom - box.top }))
    const next = { area: { width: box.width, height: box.height }, covers }
    setSpace(now => JSON.stringify(now) === JSON.stringify(next) ? now : next)
  }
  // The turn order comes, goes and grows with the fight, so what is watched is looked up again on each render.
  useLayoutEffect(() => {
    if (!windows.length || !layer.current) return
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(layer.current)
    for (const cover of layer.current.parentElement!.querySelectorAll(coverSelector)) watch.observe(cover)
    return () => watch.disconnect()
  })

  const back = tab && <button type="button" className="sheet-tab" aria-label={'กลับไปที่ชีต ' + tab.name} onClick={tab.show}>
    <span aria-hidden="true" className="hud-dock-icon">{panelIcons.actor}</span><span className="sheet-tab-name"><span className="sheet-tab-word">ชีต </span>{tab.name}</span><ChevronUp size={16} aria-hidden="true" />
  </button>

  function detachPanel(item: DockItem) {
    const from = hostOf(keyOf(item)).firstElementChild?.getBoundingClientRect()
    const box = layer.current?.getBoundingClientRect()
    if (!from || !box) return
    detach?.(item.id, detachedPlace({ x: from.left - box.left, y: from.top - box.top, width: from.width, height: from.height }, windows, { width: box.width, height: box.height }))
  }
  return <>
    <aside className="table-drawer panel hud-dock" id="table-drawer" aria-label="แผงเครื่องมือ" hidden={!shown.length} data-count={shown.length}
      data-behind={windows.length && !dockFront ? '' : undefined} {...movable}>
      {/* Another panel is open: the tab stands right above it. */}
      {shown.length > 0 && back}
      <div ref={slots} className="hud-dock-slots" />
    </aside>
    {!shown.length && back}
    <div ref={layer} className="hud-windows" />
    {/* Before the panels, so each one is on the page by the time its own effects (focus, measuring) run. */}
    <PanelPlaces hosts={hosts.current} slots={slots} layer={layer} docked={docked.map(keyOf)} floating={items.filter(windowFor).map(keyOf)} />
    {items.map(item => {
      const at = windowFor(item)
      const head = <>
        <span aria-hidden="true" className="hud-dock-icon">{panelIcons[item.id]}</span>
        <h2>{item.title}</h2>
      </>
      const closeButton = <button type="button" className="hud-dock-action" aria-label={'ปิด ' + item.title} title="ปิด (Esc)" onClick={() => close(item.id)}>
        <X size={16} aria-hidden="true" />
      </button>
      const fitted = at && (space ? fitWindow(at, space.area, space.covers) : at)
      return createPortal(<section className={'hud-dock-panel' + (at ? ' hud-window' : '')} aria-label={item.title} hidden={!at && !shown.includes(item)}
        data-front={at && windows.at(-1) === at ? '' : undefined} data-window={at ? item.id : undefined} tabIndex={at ? -1 : undefined}
        onPointerDownCapture={at ? () => raise(item.id) : windows.length ? raiseDock : undefined} onFocusCapture={at && (() => raise(item.id))}
        style={{ '--_tab': panelTabs[item.id], ...(fitted ? { ...placeStyle(fitted), zIndex: windows.indexOf(at!) + 1 } : {}) } as CSSProperties}>
        {at && fitted ? <WindowHead title={item.title} at={fitted} area={space?.area} place={next => place(item.id, next)}>
          {head}
          <button type="button" className="hud-dock-action" aria-label={'เก็บ ' + item.title + ' กลับเข้าแผงด้านขวา'} title="เก็บกลับเข้าแผงด้านขวา" onClick={() => attach(item.id)}>
            <PanelRightClose size={16} aria-hidden="true" />
          </button>
          {closeButton}
        </WindowHead> : <header className="hud-dock-head">
          {item === shown[0] && <MoveHandle id="dock" label="แผงเครื่องมือ" />}
          {head}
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
          {detach && <button type="button" className="hud-dock-action" aria-label={'แยก ' + item.title + ' เป็นหน้าต่างลอย'} title="แยกเป็นหน้าต่างลอยบนกระดาน" onClick={() => detachPanel(item)}>
            <PictureInPicture2 size={16} aria-hidden="true" />
          </button>}
          {closeButton}
        </header>}
        <DockBody scroll={item.scroll} shown={at !== undefined || shown.includes(item)}>{item.body}</DockBody>
        {at && fitted && (['left', 'right'] as const).map(side => <ResizeCorner key={side} side={side} title={item.title} at={fitted} area={space?.area} place={next => place(item.id, next)} />)}
      </section>, hostOf(keyOf(item)), keyOf(item))
    })}
  </>
}

/** Puts each panel's element in the dock or among the windows, keeping its scroll and focus. */
function PanelPlaces({ hosts, slots, layer, docked, floating }: {
  hosts: Map<string, HTMLElement>; slots: RefObject<HTMLElement | null>; layer: RefObject<HTMLElement | null>; docked: string[]; floating: string[]
}) {
  const scrolls = useRef(new Map<Element, { top: number; left: number }>())
  useLayoutEffect(() => {
    for (const [key, host] of hosts) if (!docked.includes(key) && !floating.includes(key)) { host.remove(); hosts.delete(key) }
    for (const element of scrolls.current.keys()) if (!element.isConnected) scrolls.current.delete(element)
    const settle = (parent: HTMLElement | null, keys: string[], ordered: boolean) => {
      if (!parent) return
      keys.forEach((key, index) => {
        const host = hosts.get(key)
        if (!host || (host.parentElement === parent && (!ordered || parent.children[index] === host))) return
        const focused = host.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined
        const before = ordered ? parent.children[index] ?? null : null
        const mover = parent as HTMLElement & { moveBefore?: (node: Node, child: Node | null) => void }
        // moveBefore keeps scroll, focus and running media by itself; older browsers get them put back here.
        if (host.isConnected && mover.moveBefore) mover.moveBefore(host, before)
        else parent.insertBefore(host, before)
        for (const [element, at] of scrolls.current) if (host.contains(element)) { element.scrollTop = at.top; element.scrollLeft = at.left }
        if (focused && document.activeElement !== focused) focused.focus({ preventScroll: true })
      })
    }
    settle(slots.current, docked, true)
    settle(layer.current, floating, false)
  })
  useEffect(() => {
    const remember = (event: Event) => {
      const element = event.target
      if (element instanceof HTMLElement && element.offsetParent && element.closest('.hud-panel-host')) scrolls.current.set(element, { top: element.scrollTop, left: element.scrollLeft })
    }
    document.addEventListener('scroll', remember, { capture: true, passive: true })
    return () => document.removeEventListener('scroll', remember, true)
  }, [])
  return null
}

const placeStyle = (at: WindowPlace) => ({ left: at.x, top: at.y, width: at.width, height: at.height })

/** Drags write straight to the element, so the window stays under the pointer; the table hears of it once, at the end. */
function drag(event: ReactPointerEvent<HTMLElement>, at: WindowPlace, next: (dx: number, dy: number) => WindowPlace, place: (at: WindowPlace) => void) {
  const frame = event.currentTarget.closest('.hud-window') as HTMLElement | null
  if (event.button !== 0 || !frame) return
  let current = at
  frame.dataset.moving = ''
  followPointer(event, (dx, dy) => {
    current = next(dx, dy)
    for (const [side, value] of Object.entries(placeStyle(current))) frame.style.setProperty(side, value + 'px')
  }, () => {
    delete frame.dataset.moving
    if (current !== at) place(current)
  })
}
const screenArea = { width: 10000, height: 10000 }

/** A window's title bar: drag it anywhere but its buttons, or focus the grip and use the arrow keys. */
function WindowHead({ title, at, area = screenArea, place, children }: { title: string; at: WindowPlace; area?: Area; place: (at: WindowPlace) => void; children: ReactNode }) {
  const moved = (dx: number, dy: number) => fitWindow({ ...at, x: at.x + dx, y: at.y + dy }, area)
  return <header className="hud-dock-head" onPointerDown={event => {
    if (!(event.target as Element).closest('button:not(.move-handle)')) drag(event, at, moved, place)
  }}>
    <button type="button" className="move-handle" aria-label={'ย้ายหน้าต่าง ' + title} title="ลากแถบหัวเพื่อย้าย · ปุ่มลูกศรก็ได้" onKeyDown={event => {
      const step = arrowStep(event)
      if (step) { event.preventDefault(); event.stopPropagation(); place(moved(...step)) }
    }}><GripVertical size={14} aria-hidden="true" /></button>
    {children}
  </header>
}

function ResizeCorner({ side, title, at, area = screenArea, place }: { side: 'left' | 'right'; title: string; at: WindowPlace; area?: Area; place: (at: WindowPlace) => void }) {
  const sized = (dx: number, dy: number) => resizeWindow(at, side, dx, dy, area)
  return <button type="button" className={'hud-window-corner ' + side} aria-label={'ปรับขนาดหน้าต่าง ' + title + (side === 'left' ? ' จากมุมซ้าย' : ' จากมุมขวา')} title="ลากเพื่อปรับขนาด"
    onPointerDown={event => drag(event, at, sized, place)} onKeyDown={event => {
      const step = arrowStep(event)
      if (step) { event.preventDefault(); event.stopPropagation(); place(sized(...step)) }
    }} />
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
