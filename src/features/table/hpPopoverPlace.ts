export type Rect = { left: number; top: number; right: number; bottom: number }

/**
 * 0.28: where the HP box goes, given the token's rectangle on screen (`token`).
 * Right, left, below, above the token in that order, first that fits whole (8 px gap); else the taller
 * band above or below the token, with the box's height capped to it (the box scrolls, its buttons stay reachable).
 */
export function hpPopoverPlace(token: Rect, box: { width: number; height: number }, view: { width: number; height: number }) {
  const gap = 8, edge = 8
  const middle = { x: (token.left + token.right) / 2, y: (token.top + token.bottom) / 2 }
  const clampX = (x: number) => Math.min(Math.max(edge, x), view.width - box.width - edge)
  const clampY = (y: number) => Math.min(Math.max(edge, y), Math.max(edge, view.height - box.height - edge))
  const tallEnough = box.height <= view.height - 2 * edge
  const options = [
    { left: token.right + gap, top: clampY(middle.y - box.height / 2), fits: tallEnough && token.right + gap + box.width <= view.width - edge },
    { left: token.left - gap - box.width, top: clampY(middle.y - box.height / 2), fits: tallEnough && token.left - gap - box.width >= edge },
    { left: clampX(middle.x - box.width / 2), top: token.bottom + gap, fits: token.bottom + gap + box.height <= view.height - edge },
    { left: clampX(middle.x - box.width / 2), top: token.top - gap - box.height, fits: token.top - gap - box.height >= edge }
  ]
  const chosen = options.find(option => option.fits)
  if (chosen) return { left: chosen.left, top: chosen.top }
  const below = view.height - (token.bottom + gap) - edge, above = token.top - gap - edge
  return below >= above ? { left: clampX(middle.x - box.width / 2), top: token.bottom + gap, maxHeight: below }
    : { left: clampX(middle.x - box.width / 2), top: edge, maxHeight: above }
}

/** A token's rectangle on screen from the board canvas (its data-camera / data-zoom), or a square around the pointer. */
export function tokenRect(canvas: HTMLCanvasElement | null, cell: number, piece: { x: number; y: number; span: number } | undefined, pointer: { x: number; y: number }): Rect {
  const camera = canvas?.dataset.camera?.split(',').map(Number)
  const zoom = Number(canvas?.dataset.zoom)
  if (!canvas || !piece || !camera || camera.length !== 2 || !zoom) return { left: pointer.x - 30, top: pointer.y - 30, right: pointer.x + 30, bottom: pointer.y + 30 }
  const frame = canvas.getBoundingClientRect()
  const size = cell * zoom
  const left = frame.left + camera[0] + piece.x * size, top = frame.top + camera[1] + piece.y * size
  return { left, top, right: left + piece.span * size, bottom: top + piece.span * size }
}
