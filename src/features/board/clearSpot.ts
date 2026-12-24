type Point = { x: number; y: number }

/** A token shows if its middle is free and at most one of its four sides is covered. */
export const shows = (free: number) => free >= 4

/**
 * How many of five points of a token centred `at` are free (its middle and four sides); 0 when its middle is covered,
 * as such a token cannot be made out.
 */
export function freePoints(at: Point, reach: number, isFree: (at: Point) => boolean) {
  if (!isFree(at)) return 0
  return 1 + [[-reach, 0], [reach, 0], [0, -reach], [0, reach]].filter(([dx, dy]) => isFree({ x: at.x + dx, y: at.y + dy })).length
}

/**
 * Where to put a token so it is seen: the wholly free spot nearest the middle of the board, or, on a small screen with
 * none, the one that shows most of it. None at all: undefined.
 */
export function clearSpot(size: Point, reach: number, isFree: (at: Point) => boolean): Point | undefined {
  const middle = { x: size.x / 2, y: size.y / 2 }
  const spots: (Point & { far: number })[] = []
  // Finer up and down: held sideways, a phone has only a low strip left under the turn pieces.
  for (let dx = -Math.floor(middle.x / 20) * 20; dx <= middle.x; dx += 20) for (let dy = -Math.floor(middle.y / 6) * 6; dy <= middle.y; dy += 6) {
    spots.push({ x: middle.x + dx, y: middle.y + dy, far: Math.hypot(dx, dy) })
  }
  spots.sort((a, b) => a.far - b.far)
  let best: Point | undefined, most = 0
  for (const { x, y } of spots) {
    const free = freePoints({ x, y }, reach, isFree)
    if (free > most) { best = { x, y }; most = free }
    if (most === 5) break
  }
  return best
}
