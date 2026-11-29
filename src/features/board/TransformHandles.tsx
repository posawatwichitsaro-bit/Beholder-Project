import { useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { FlipHorizontal2, RotateCcw, RotateCw } from 'lucide-react'

/**
 * Canva / Owlbear style handles (0.22) around the one picked token or object: corners resize keeping the
 * shape, object edges stretch one side, the knob on top turns it. A label shows the size in whole feet
 * ("6 ฟุต", "6 × 10 ฟุต") or the angle while dragging. Sizes near a whole square (5, 10, 15 ft) stick a little;
 * hold Alt to ignore that, Shift to turn freely instead of by 15°. The look only: rules are unchanged.
 */
export type Shape = { x: number; y: number; width: number; height: number; rotation: number }
export type TransformDraft = { width: number; height: number; x: number; y: number; rotation: number }

type Props = {
  /** The piece on screen: left/top/width/height in pixels, rotation in degrees. */
  rect: Shape
  /** Screen pixels per foot. */
  pxPerFoot: number
  /** Tokens keep a square shape (one size); objects stretch each side. */
  kind: 'token' | 'object'
  /** Feet now (token: its drawn size; object: width × height). */
  feet: { width: number; height: number }
  preview: (draft: { feet?: { width: number; height: number }; anchor?: { dx: number; dy: number }; rotation?: number } | undefined) => void
  commit: (change: { feet?: { width: number; height: number }; anchor?: { dx: number; dy: number }; rotation?: number }) => void
}

const snapFeet = (feet: number, free: boolean) => {
  const whole = Math.round(feet)
  if (free) return whole
  const square = Math.round(feet / 5) * 5
  return square > 0 && Math.abs(feet - square) < .8 ? square : whole
}

export function TransformHandles({ rect, pxPerFoot, kind, feet, preview, commit }: Props) {
  const [label, setLabel] = useState<{ text: string; x: number; y: number }>()
  const drag = useRef<{ handle: string; result?: Parameters<Props['commit']>[0] }>(undefined)
  const cx = rect.x + rect.width / 2
  const cy = rect.y + rect.height / 2
  const min = kind === 'token' ? 2 : 2
  const max = kind === 'token' ? 60 : 250

  function start(handle: string) {
    return (event: ReactPointerEvent) => {
      event.preventDefault()
      event.stopPropagation()
      ;(event.currentTarget as Element).setPointerCapture(event.pointerId)
      drag.current = { handle }
    }
  }
  function move(event: ReactPointerEvent) {
    const action = drag.current
    if (!action) return
    const host = (event.currentTarget as HTMLElement).offsetParent?.getBoundingClientRect()
    const px = event.clientX - (host?.left ?? 0)
    const py = event.clientY - (host?.top ?? 0)
    if (action.handle === 'rotate') {
      let angle = Math.atan2(py - cy, px - cx) * 180 / Math.PI + 90
      angle = ((event.shiftKey ? Math.round(angle) : Math.round(angle / 15) * 15) % 360 + 360) % 360
      action.result = { rotation: angle }
      setLabel({ text: angle + '°', x: px, y: py - 24 })
      preview(action.result)
      return
    }
    const free = event.altKey
    if (kind === 'token' || action.handle.length === 2) {
      // Corners: keep the shape. Tokens grow from the middle; objects from the opposite corner.
      const corner = { x: action.handle.includes('w') ? -1 : 1, y: action.handle.includes('n') ? -1 : 1 }
      if (kind === 'token') {
        const across = Math.max(Math.abs(px - cx), Math.abs(py - cy)) * 2 / pxPerFoot
        const size = Math.max(min, Math.min(max, snapFeet(across, free)))
        action.result = { feet: { width: size, height: size } }
        setLabel({ text: size + ' ฟุต', x: px, y: py - 24 })
      } else {
        const fixedX = corner.x > 0 ? rect.x : rect.x + rect.width
        const fixedY = corner.y > 0 ? rect.y : rect.y + rect.height
        const ratio = feet.width / feet.height
        let width = Math.abs(px - fixedX) / pxPerFoot
        let height = Math.abs(py - fixedY) / pxPerFoot
        if (width / height > ratio) height = width / ratio
        else width = height * ratio
        const w = Math.max(min, Math.min(max, snapFeet(width, free)))
        const h = Math.max(min, Math.min(max, snapFeet(w / ratio, true)))
        action.result = { feet: { width: w, height: h }, anchor: { dx: corner.x < 0 ? feet.width - w : 0, dy: corner.y < 0 ? feet.height - h : 0 } }
        setLabel({ text: w + ' × ' + h + ' ฟุต', x: px, y: py - 24 })
      }
    } else {
      // Edges (objects): one side moves, the other stays.
      const side = action.handle
      let w = feet.width
      let h = feet.height
      let dx = 0
      let dy = 0
      if (side === 'e') w = (px - rect.x) / pxPerFoot
      if (side === 'w') { w = (rect.x + rect.width - px) / pxPerFoot }
      if (side === 's') h = (py - rect.y) / pxPerFoot
      if (side === 'n') { h = (rect.y + rect.height - py) / pxPerFoot }
      w = Math.max(min, Math.min(max, snapFeet(w, free)))
      h = Math.max(min, Math.min(max, snapFeet(h, free)))
      if (side === 'w') dx = feet.width - w
      if (side === 'n') dy = feet.height - h
      action.result = { feet: { width: w, height: h }, anchor: { dx, dy } }
      setLabel({ text: w + ' × ' + h + ' ฟุต', x: px, y: py - 24 })
    }
    preview(action.result)
  }
  function end() {
    const result = drag.current?.result
    drag.current = undefined
    setLabel(undefined)
    preview(undefined)
    if (result) commit(result)
  }
  const corners = ['nw', 'ne', 'sw', 'se']
  const edges = kind === 'object' ? ['n', 's', 'e', 'w'] : []
  const spot = (handle: string) => ({
    left: handle.includes('w') ? rect.x : handle.includes('e') ? rect.x + rect.width : cx,
    top: handle.includes('n') ? rect.y : handle.includes('s') ? rect.y + rect.height : cy
  })
  return <div className="transform-handles" onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
    <div className="transform-frame" style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }} />
    {[...corners, ...edges].map(handle => <span key={handle} className={'transform-handle ' + (handle.length === 2 ? 'corner' : 'edge')} data-handle={handle}
      style={spot(handle)} onPointerDown={start(handle)} role="slider" aria-label={'ปรับขนาด (' + handle + ')'} aria-valuenow={feet.width} />)}
    <span className="transform-rotate" style={{ left: cx, top: rect.y - 26 }} onPointerDown={start('rotate')} role="slider" aria-label="หมุน" aria-valuenow={rect.rotation}>
      <RotateCw size={12} aria-hidden="true" /></span>
    {label && <span className="transform-label" style={{ left: label.x, top: label.y }}>{label.text}</span>}
  </div>
}

/** The wheel's "ปรับรูป" panel: size in feet, angle, mirror and reset, for touch screens and exact numbers. */
export function TransformControls({ kind, feet, rotation, flip, change }: {
  kind: 'token' | 'object'; feet: { width: number; height: number }; rotation: number; flip: boolean
  change: (patch: { size?: number | null; widthFeet?: number; heightFeet?: number; rotation?: number; flip?: boolean; reset?: boolean }) => void
}) {
  const [width, setWidth] = useState(String(feet.width))
  const [height, setHeight] = useState(String(feet.height))
  return <form className="transform-controls" role="group" aria-label="ปรับรูป" onSubmit={event => {
    event.preventDefault()
    if (kind === 'token') change({ size: Math.round(Number(width)) || null })
    else change({ widthFeet: Math.max(2, Math.round(Number(width))), heightFeet: Math.max(2, Math.round(Number(height))) })
  }}>
    <label>ขนาด<input value={width} onChange={event => setWidth(event.target.value)} inputMode="numeric" aria-label={kind === 'token' ? 'ขนาด (ฟุต)' : 'กว้าง (ฟุต)'} size={3} /></label>
    {kind === 'object' && <label>×<input value={height} onChange={event => setHeight(event.target.value)} inputMode="numeric" aria-label="ยาว (ฟุต)" size={3} /></label>}
    <span>ฟุต</span><button type="submit">ใช้</button>
    <button type="button" aria-label="หมุนซ้าย 15°" onClick={() => change({ rotation: rotation - 15 })}><RotateCcw size={13} aria-hidden="true" /></button>
    <button type="button" aria-label="หมุนขวา 15°" onClick={() => change({ rotation: rotation + 15 })}><RotateCw size={13} aria-hidden="true" /></button>
    <button type="button" aria-label="พลิก" aria-pressed={flip} onClick={() => change({ flip: !flip })}><FlipHorizontal2 size={13} aria-hidden="true" /></button>
    <button type="button" onClick={() => change({ reset: true })}>คืนค่าเดิม</button>
  </form>
}
