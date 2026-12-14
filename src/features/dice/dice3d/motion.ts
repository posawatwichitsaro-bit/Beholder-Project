import { Quaternion, Vector3 } from 'three'
import { bevelRadius, landing, shapeOf } from './shapes.ts'
import type { Die } from './plan.ts'

export type Impact = { time: number; speed: number; sides: number; collision?: boolean }
export const duration = 1.23
const gravity = 44
const random = (range: number) => (Math.random() - .5) * range
const up = new Vector3(0, 0, 1)
const clamp = (t: number) => Math.max(0, Math.min(1, t))

/** Times are seconds from launch. Solve the diminishing ballistic arcs once,
 * so Web Audio can schedule sample-accurate contacts even at a low frame rate. */
export function throwPlan(list: Die[], aspect: number) {
  const count = list.length
  const lanes = count <= 3 ? count : Math.min(count, Math.round(Math.sqrt(count * aspect)))
  const columns = Math.ceil(count / Math.ceil(count / lanes))
  const rows = Math.ceil(count / columns)
  const impacts: Impact[] = []
  const paths = list.map((die, i) => {
    const row = Math.floor(i / columns)
    const col = i % columns
    const width = Math.min(columns, count - row * columns)
    const partner = col % 2 ? -1 : col + 1 < width ? 1 : 0
    const pair = i + (partner < 0 ? -1 : 0)
    const x = (col - (width - 1) / 2) * 2.42
    const y = ((rows - 1) / 2 - row) * 2.37
    const shape = shapeOf(die.sides)
    const end = landing(shape.faces[die.value - 1], random(.46))
    const axis = new Vector3(-1, random(1.6), random(.85)).normalize()
    const spin = 13 + random(5)
    const first = .355 + random(.125)
    const hits: Impact[] = []
    let time = first, speed = first * gravity * .68
    const restitution = .46 + random(.08)
    while (speed > .58 && time < 1.12) {
      hits.push({ time, speed, sides: die.sides })
      speed *= restitution
      time += 2 * speed / gravity
    }
    impacts.push(...hits)
    return { x, y, partner, pair, first, hits, end, spin, axis, shape, sides: die.sides,
      drift: random(.34), contact: 0, separation: 0, speed: 0 }
  })
  // Adjacent lanes converge in pairs. At contact reverse the relative
  // horizontal velocity, then let sliding friction exhaust the rebound.
  for (const a of paths) {
    if (a.partner !== 1) continue
    const b = paths[a.pair + 1]
    const aim = Math.max(a.first, b.first) + .04
    const radius = (s: number) => s === 6 ? .84 : s === 4 ? .88 : .96
    const distance = radius(a.sides) + radius(b.sides)
    const dy = (a.drift - b.drift) * .58
    const closing = 3.4 + random(.8)
    // Sweep bounding spheres in 2 ms increments through the first bounce.
    for (let time = aim - .1; time < aim + .13; time += .002) {
      const dx = distance + closing * (aim - time)
      const dz = altitude(a.hits, time) - altitude(b.hits, time)
      if (dx * dx + dy * dy + dz * dz > distance * distance) continue
      a.contact = b.contact = time
      a.separation = b.separation = (2.42 - dx) * .5
      a.speed = b.speed = closing / 2
      impacts.push({ time, speed: closing * dx / distance, sides: a.sides, collision: true })
      break
    }
  }
  return { paths, impacts: impacts.sort((a, b) => a.time - b.time), columns, rows }
}

function altitude(hits: Impact[], time: number) {
  const before = hits[0].time - time
  if (before > 0) return before * (hits[0].speed - gravity * before / 2)
  for (let i = 1; i < hits.length; i++) {
    if (time <= hits[i].time) return gravity / 2 * (time - hits[i - 1].time) * (hits[i].time - time)
  }
  return 0
}

type Path = ReturnType<typeof throwPlan>['paths'][number]
const inverse = new Quaternion(), down = new Vector3(), turn = new Quaternion()

/** Integrate the spin backwards from the server face. No late change of
 * target, texture swap or quaternion interpolation across the long arc. */
export function pose(path: Path, time: number, position: Vector3, rotation: Quaternion) {
  const { hits, partner, contact, separation } = path
  const t = clamp(time / duration)
  const remaining = 1 - t
  const height = altitude(hits, time)
  const approach = contact - time
  const spread = Math.max(0, 1 - time / .4) ** 2
  const lane = path.x + partner * 1.21
  const shift = approach > 0 ? separation - path.speed * approach :
    separation * Math.max(0, 1 + approach * 2.3) ** 2
  const deflection = partner * (contact ? Math.max(0, -approach) : 0) * remaining ** 2
  rotation.setFromAxisAngle(path.axis, path.spin * (.69 * remaining ** 2 + .31 * Math.max(0, 1 - time / path.first))).multiply(path.end)
  rotation.premultiply(turn.setFromAxisAngle(up, deflection * 5))
  // Lift the centre by the support distance of the currently lowest corner.
  down.set(0, 0, -1).applyQuaternion(inverse.copy(rotation).invert())
  let support = 0
  for (const f of path.shape.faces) for (const p of f.corners) support = Math.max(support, p.dot(down))
  const radius = bevelRadius(path.sides)
  position.set(path.x + lane * .43 * spread + partner * shift + path.drift * Math.max(0, 1 - time / path.first) ** 2,
    path.y - 4.3 * remaining ** 3 + path.drift * .58, height + support * (1 - radius) + radius)
  return height
}
