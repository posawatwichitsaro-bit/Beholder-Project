type Point = { x: number; y: number }
export type WheelSpace = { left: number; top: number; right: number; bottom: number }

/** Keep the usual orbit if it fits. Otherwise put the plate at the far end
 * and fill rows beside the piece, keeping the nearest clear cells first. */
export function phoneWheel(space: WheelSpace, center: Point, half: number, ring: number, count: number, plateHeight: number) {
  const { left, right, top, bottom } = space
  const { x, y } = center
  const reach = ring + 32
  if (x - reach >= left && x + reach <= right && y - reach >= top &&
      y + reach + 4 + plateHeight <= bottom && ring >= half + 32) return

  // Try the normal button size first. Only shrink to 44px when necessary.
  const normal = fit(space, center, half, count, plateHeight, 64)
  if (normal.clear) return normal
  const small = fit(space, center, half, count, plateHeight, 50)
  return small.clear || small.misses < normal.misses ? small : normal
}

function fit(space: WheelSpace, { x, y }: Point, half: number, count: number, plateHeight: number, step: number) {
  const { left, right, top, bottom } = space
  const width = right - left
  const height = bottom - top
  const above = y > (top + bottom) / 2
  // A short strip above an open bottom sheet can still take two rows.
  const columns = Math.max(1, Math.floor(width / step))
  const rows = Math.max(2, Math.ceil(count / columns))
  const limit = Math.max(40, Math.min(height - rows * step, height / 3))
  const plate = Math.min(plateHeight, limit)
  const available = Math.max(rows, Math.floor((height - plate) / step))
  const start = above ? bottom - available * step : top
  const cells = []
  for (let row = 0; row < available; row++) {
    for (let column = 0; column < columns; column++) {
      const cx = (left + right) / 2 + (column - (columns - 1) / 2) * step
      const cy = start + (row + .5) * step
      const clearance = Math.max(Math.abs(cx - x), Math.abs(cy - y)) - step / 2
      // If the piece fills the screen, sacrifice the outermost parts first.
      const rotate = Math.abs(cx - x) < step / 2 + 10 && Math.abs(cy - (y - half - 20)) < step / 2 + 10
      const blocked = clearance < half || rotate
      cells.push({ x: cx, y: cy, blocked, score: blocked ? -clearance : Math.hypot(cx - x, cy - y) })
    }
  }
  const buttons = cells.sort((a, b) => Number(a.blocked) - Number(b.blocked) || a.score - b.score).slice(0, count)
    .sort((a, b) => a.y - b.y || a.x - b.x)
  const first = buttons.at(0)?.y ?? y
  const last = buttons.at(-1)?.y ?? y
  const plateY = above
    ? Math.max(top, Math.min(first - step / 2, y - half - 32) - plate)
    : Math.min(bottom - plate, Math.max(last + step / 2, y + half + 8))
  const misses = buttons.filter(button => button.blocked).length + (height < rows * step + plate ? count + 1 : 0)
  return { buttons, size: step - 6, limit, plateY, misses, clear: misses === 0 }
}
