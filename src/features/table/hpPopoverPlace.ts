/**
 * 0.28: where the HP box goes. `at` is the pointer on the token; a 30 px margin around it stands for the token.
 * Right, left, below, above in that order, first that fits whole; else the side with the most room, clamped
 * to the window (the box itself scrolls, so its buttons stay reachable).
 */
export function hpPopoverPlace(at: { x: number; y: number }, box: { width: number; height: number }, view: { width: number; height: number }) {
  const gap = 30, edge = 8
  const clampX = (x: number) => Math.min(Math.max(edge, x), view.width - box.width - edge)
  const clampY = (y: number) => Math.min(Math.max(edge, y), Math.max(edge, view.height - box.height - edge))
  const options = [
    { left: at.x + gap, top: clampY(at.y - box.height / 2), fits: at.x + gap + box.width <= view.width - edge && box.height <= view.height - 2 * edge },
    { left: at.x - gap - box.width, top: clampY(at.y - box.height / 2), fits: at.x - gap - box.width >= edge && box.height <= view.height - 2 * edge },
    { left: clampX(at.x - box.width / 2), top: at.y + gap, fits: at.y + gap + box.height <= view.height - edge },
    { left: clampX(at.x - box.width / 2), top: at.y - gap - box.height, fits: at.y - gap - box.height >= edge }
  ]
  const chosen = options.find(option => option.fits)
  if (chosen) return { left: chosen.left, top: chosen.top }
  // Nothing fits whole: the taller free band (below or above the token), and the box scrolls within it.
  const below = view.height - (at.y + gap) - edge, above = at.y - gap - edge
  return below >= above ? { left: clampX(at.x - box.width / 2), top: at.y + gap, maxHeight: below }
    : { left: clampX(at.x - box.width / 2), top: edge, maxHeight: above }
}
