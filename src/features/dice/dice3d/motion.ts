import { Quaternion, Vector3 } from 'three'
import { bevelRadius, landing, shapeOf } from './shapes.ts'
import type { Die } from './plan.ts'

export type Impact = { time: number; speed: number; sides: number; collision?: boolean }
/** The part of the table the dice may use, in pixels. `inset` is the tool rail on the left of a phone. */
export type Tray = { width: number; height: number; inset?: number }
/** `z` is the centre of the die, `height` the gap under its lowest point. `ux`/`uy` is
 * the spin, written as the speed the surface would roll at. It differs from the travel in the air. */
type Sample = { x: number; y: number; z: number; height: number; ux: number; uy: number; twist: number; rotation: Quaternion }
type Path = {
  die: Die; vertices: Vector3[]; bevel: number; samples: Sample[]; dt: number; rest: number
}
type Walls = { left: number; right: number; bottom: number; top: number; hits: number }
type Body = {
  path: Path; x: number; y: number; vx: number; vy: number; height: number; vz: number; ux: number; uy: number
  twist: number; drag: number; mass: number; radius: number; lastMoving: number; lastTouch: number; bounces: number; inside: boolean
}

const gravity = 50
const longest = 2.72
const drag = { 4: 12, 6: 8.4, 8: 7.4, 10: 6.7, 12: 5.8, 20: 4.9 }
const random = (span: number) => (Math.random() - .5) * span
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const down = new Vector3()
const turn = new Quaternion()
const inverse = new Quaternion()
const axis = new Vector3()

/** Support distance of the bevelled solid along the table normal. */
function support(path: Path, q: Quaternion) {
  down.set(0, 0, -1).applyQuaternion(inverse.copy(q).invert())
  let h = 0
  for (const v of path.vertices) h = Math.max(h, v.dot(down))
  return h * (1 - path.bevel) + path.bevel
}

function release(die: Die, x: number, y: number, angle: number, speed: number, dt: number, life: number): Body {
  const bevel = bevelRadius(die.sides)
  const vertices = shapeOf(die.sides).faces.flatMap(f => f.corners)
    .filter((p, i, points) => points.findIndex(q => p.distanceToSquared(q) < 1e-9) === i)
  const radius = Math.max(...vertices.map(v => v.length())) * (1 - bevel) + bevel
  const vx = speed * Math.cos(angle), vy = speed * Math.sin(angle)
  // The hand rarely lets go with the spin that matches the travel.
  const spin = .92 + random(.78), lean = random(1.18)
  return {
    path: { die, vertices, bevel, samples: [], dt, rest: 0 },
    x, y, vx, vy, ux: vx * spin - vy * lean, uy: vy * spin + vx * lean,
    height: mix(2.35, 3.3, life) + random(.7), vz: mix(2, -1.6, life) + random(2.4),
    twist: random(12), drag: (drag[die.sides] * (1 + random(.3))) * mix(1.25, 1, life),
    mass: radius ** 3, radius, lastMoving: 0, lastTouch: 0, bounces: 0, inside: false
  }
}

/** Dissipate angular momentum and horizontal energy at the wood. Airborne
 * dice keep moving between impacts. Static bodies still enter the contact solver. */
function advance(b: Body, dt: number, time: number, step: number, impacts: Impact[], life: number) {
  let scale = 1
  if (b.height > 0 || b.vz > 0) {
    b.height += (b.vz - gravity * dt / 2) * dt
    b.vz -= gravity * dt
    if (b.height <= 0) {
      const hit = -b.vz
      impacts.push({ time, speed: hit, sides: b.path.die.sides })
      // An off-axis corner strike redirects part of the spin sideways. A
      // throw that drifts up or down the tray tends back to its middle.
      const strength = Math.min(1, hit / 8)
      const drift = -.045 * b.y * Math.sign(b.vx)
      const kick = Math.max(-.35, Math.min(.35, b.twist * .04 + random(.24) + drift)) * strength
      const cos = Math.cos(kick), sin = Math.sin(kick)
      const vx = b.vx
      b.vx = vx * cos - b.vy * sin
      b.vy = vx * sin + b.vy * cos
      scale = mix(.95, hit > 10 ? mix(.64, .79, life) : .87, strength) + random(.07)
      // Friction trades spin for travel while the corner digs in.
      const grip = .75 * strength
      b.ux += (b.vx * scale - b.ux) * grip
      b.uy += (b.vy * scale - b.uy) * grip
      // Each bounce keeps clearly less than the last, as hard resin on wood does.
      b.vz = hit * (mix(.4, .56, life) - .035 * b.bounces++ + random(.07))
      b.height = 0
      b.lastTouch = step
      if (b.vz <= 1.1) b.vz = 0
    }
  } else {
    scale = Math.max(0, 1 - dt * b.drag / Math.max(.001, Math.hypot(b.vx, b.vy)))
    // It skids for a few hundredths before the roll catches up with the travel.
    const grip = 1 - Math.exp(-dt / .028)
    b.ux += (b.vx * scale - b.ux) * grip
    b.uy += (b.vy * scale - b.uy) * grip
  }
  b.x += b.vx * dt * (1 + scale) / 2
  b.y += b.vy * dt * (1 + scale) / 2
  b.vx *= scale
  b.vy *= scale
  b.twist *= scale * (b.height ? 1 : .94)
}

/** The edges of the tray. Dice fly in over them, and rebound once they are inside. */
function contain(b: Body, walls: Walls, time: number, step: number, impacts: Impact[]) {
  const { left, right, bottom, top } = walls
  const x = Math.max(left, Math.min(right, b.x)), y = Math.max(bottom, Math.min(top, b.y))
  if (x === b.x && y === b.y) { b.inside = true; return }
  const outX = b.x - x, outY = b.y - y
  if (outX && !b.inside) {
    // Still on its way in. A knock from behind the edge cannot turn it away.
    b.vx = -Math.sign(outX) * Math.max(6, Math.abs(b.vx))
  } else if (outX) {
    b.x = x
    b.lastTouch = step
    if (outX * b.vx > 0 && Math.abs(b.vx) < .6) b.vx = 0
    else if (outX * b.vx > 0) {
      impacts.push({ time, speed: Math.abs(b.vx) * .7, sides: b.path.die.sides })
      b.twist += .5 * b.vy * Math.sign(b.vx)
      b.vx *= -.62 + random(.1)
      b.vy = b.vy * .88 + random(.12) * Math.abs(b.vx)
      walls.hits++
    }
  }
  if (outY) {
    b.y = y
    b.lastTouch = step
    if (outY * b.vy > 0 && Math.abs(b.vy) < .6) b.vy = 0
    else if (outY * b.vy > 0) {
      impacts.push({ time, speed: Math.abs(b.vy) * .7, sides: b.path.die.sides })
      b.twist -= .5 * b.vx * Math.sign(b.vy)
      b.vy *= -.62 + random(.1)
      b.vx *= .93
      walls.hits++
    }
  }
}

/** Circumscribed contact discs with finite mass and Coulomb friction at
 * the rim. A glancing collision transfers both linear and angular impulse. */
function collide(a: Body, b: Body, time: number, step: number, impacts: Impact[]) {
  const dx = b.x - a.x, dy = b.y - a.y
  const radii = a.radius + b.radius
  if (dx * dx + dy * dy >= radii * radii) return
  const distance = Math.hypot(dx, dy) || .00001
  const nx = dx / distance, ny = dy / distance
  const wa = 1 / a.mass, wb = 1 / b.mass
  const overlap = (radii - distance) / (wa + wb)
  a.x -= nx * overlap * wa
  a.y -= ny * overlap * wa
  b.x += nx * overlap * wb
  b.y += ny * overlap * wb
  a.lastTouch = b.lastTouch = step
  const vx = a.vx - b.vx, vy = a.vy - b.vy
  const closing = vx * nx + vy * ny
  if (closing <= 0) {
    // Dice pressed together in a crowd roll apart instead of settling stacked.
    const push = Math.min(1.2, 9 * (radii - distance - .03)) + closing
    if (time > 0 && push > 0) {
      a.vx -= nx * push / 2
      a.vy -= ny * push / 2
      b.vx += nx * push / 2
      b.vy += ny * push / 2
    }
    return
  }
  const impulse = 1.57 * closing / (wa + wb)
  const slip = vy * nx - vx * ny + a.twist * a.radius + b.twist * b.radius
  const tangent = Math.max(-.32 * impulse, Math.min(.32 * impulse, slip / (3 * (wa + wb))))
  const jx = nx * impulse - ny * tangent, jy = ny * impulse + nx * tangent
  a.vx -= jx * wa
  a.vy -= jy * wa
  b.vx += jx * wb
  b.vy += jy * wb
  a.twist -= 2 * tangent * wa / a.radius
  b.twist -= 2 * tangent * wb / b.radius
  if (time > 0 && closing > .55) impacts.push({ time, speed: closing, sides: a.path.die.sides, collision: true })
}

function sample(b: Body) {
  const { x, y, height, ux, uy, twist } = b
  b.path.samples.push({ x, y, z: 0, height, ux, uy, twist, rotation: new Quaternion() })
}

// The last face is a boundary condition. Integrate the spin backwards from
// it: omega = normal x u / support. On the wood u follows the travel, so this
// is rolling contact. A struck die can roll again and the server face still holds.
function orient(b: Body) {
  const { path } = b
  const { samples, die, dt } = path
  const last = samples.length - 1
  const face = shapeOf(die.sides).faces[die.value - 1]
  samples[last].rotation.copy(landing(face, random(1.21)))
  let h = samples[last].z = path.rest = support(path, samples[last].rotation)
  for (let i = last - 1; i >= 0; i--) {
    const a = samples[i], next = samples[i + 1]
    const k = dt / (2 * (a.height ? .72 : h))
    axis.set((a.uy + next.uy) * k, -(a.ux + next.ux) * k, -a.twist * dt)
    const angle = axis.length()
    a.rotation.copy(next.rotation)
    if (angle > 0) a.rotation.premultiply(turn.setFromAxisAngle(axis.divideScalar(angle), angle))
    h = a.z = support(path, a.rotation)
  }
  // Between contacts the centre follows a parabola whatever corner points down.
  for (let i = 0; i < samples.length; i++) {
    if (!samples[i].height) continue
    const from = i - 1
    while (samples[i].height) i++
    const b = samples[i].z, a = from < 0 ? b : samples[from].z
    for (let j = from + 1; j < i; j++) {
      const s = samples[j]
      const centre = Math.max(s.z, s.height + mix(a, b, (j - from) / (i - from)))
      s.height = centre - s.z
      s.z = centre
    }
  }
}

/** Give the last free roll its rhythm. A die slows as it climbs each edge and
 * speeds up as it falls onto the next face, so its last edge is a real
 * teeter. Only the timing along the path changes. Returns the speed of the last fall. */
function teeter(b: Body) {
  const { path } = b
  const { samples, dt } = path
  const last = samples.length - 1
  let from = last
  while (from > 0 && from > b.lastTouch && !samples[from - 1].height) from--
  if (last - from < 8) return 0
  const tail = samples.slice(from)
  const steps = tail.map((s, i) => i ? Math.hypot(s.x - tail[i - 1].x, s.y - tail[i - 1].y) : 0)
  // Five sevenths of g drives a rolling solid. The d4 only stands on its
  // readable tip, so it feels little of that climb.
  const climb = gravity * .7 * (path.die.sides === 4 ? .12 : 1)
  const speeds = steps.map((s, i) => Math.max(s, steps[i + 1] ?? 0) / dt)
  const crest = (1.15 + random(.6)) ** 2 / 2
  const potential = tail.map(s => climb * (s.z - path.rest))
  // Just enough energy to clear every edge that is left.
  let spare = 0
  for (let i = 0; i < tail.length; i++) spare = Math.max(spare, potential[i] - speeds[i] ** 2 / 2)
  spare += crest
  const pace = tail.map((_, i) => Math.sqrt(2 * Math.max(crest, speeds[i] ** 2 / 2 + (spare - potential[i]) * Math.min(1, i * dt / .12))))
  const times = [0]
  for (let i = 1; i < tail.length; i++) times.push(times[i - 1] + (steps[i] ? 2 * steps[i] / (pace[i] + pace[i - 1]) : 0))
  const end = times[times.length - 1]
  samples.length = from + 1
  for (let t = dt, i = 1; t < end; t += dt) {
    while (times[i] < t) i++
    const a = tail[i - 1], z = tail[i], k = (t - times[i - 1]) / (times[i] - times[i - 1])
    const rotation = new Quaternion().slerpQuaternions(a.rotation, z.rotation, k)
    samples.push({ ...z, x: mix(a.x, z.x, k), y: mix(a.y, z.y, k), z: support(path, rotation), rotation })
  }
  samples.push(tail[tail.length - 1])
  return pace[pace.length - 1]
}

/** The fall onto the last face tips the die over the far edge, then back, in
 * quickly shrinking hops. Each slap keeps part of the speed and nothing is eased. */
function rock(b: Body, fall: number) {
  const { path } = b
  const { samples, dt, die } = path
  const to = samples[samples.length - 1]
  const back = samples[Math.max(0, samples.length - 9)]
  const angle = Math.atan2(to.y - back.y, to.x - back.x)
  const tip = die.sides === 4 ? .35 : 1
  let speed = Math.max(1.5, Math.min(3.1, fall * .62)) * tip
  let length = mix(.15, .2, Math.random()) * (tip < 1 ? .6 : 1)
  for (let side = 1; speed > .62 * tip; side = -side) {
    const n = Math.max(3, Math.round(length / dt))
    for (let i = 1; i <= n; i++) {
      const t = i / n
      const offset = side * speed * length * t * (1 - t)
      const rotation = to.rotation.clone().premultiply(
        turn.setFromAxisAngle(axis.set(-Math.sin(angle), Math.cos(angle), 0), offset / path.rest))
      samples.push({ ...to, x: to.x + offset * Math.cos(angle), y: to.y + offset * Math.sin(angle), z: support(path, rotation), rotation })
    }
    speed *= .52
    length *= .68
  }
  // One still frame: the top face is exact and the last motion has ended.
  samples.push({ ...to, rotation: to.rotation.clone() })
}

/** Every face that falls flat while rolling reverses the centre's vertical motion. */
function slaps({ die, samples, dt }: Path, impacts: Impact[]) {
  for (let i = 1; i < samples.length - 1; i++) {
    const a = samples[i - 1], b = samples[i], c = samples[i + 1]
    if (a.height || b.height || c.height || b.z >= a.z || b.z > c.z) continue
    const speed = (a.z - b.z) / dt
    if (speed > .42) impacts.push({ time: i * dt, sides: die.sides, speed })
  }
}

/** Half the visible depth of the tray in die radii. One or two dice keep one
 * size on every screen. A pool gets enough room to scatter without stacking. */
function zoom(count: number, aspect: number, inset: number) {
  let half = count < 3 ? 3.5 : 4
  const room = () => (Math.min(17, 2 * half * aspect * (1 - inset)) - 2.4) * (2 * half - 2.4)
  while (room() < count * 9) half += .05
  return half
}

/** Simulate in table units before the first frame. Fit the camera to the
 * actual scatter, without changing where a die stops or pulling it to a slot.
 * `budget` is the time an attack leaves for its dice: a shorter one is thrown
 * lower and harder instead of playing a long roll in fast motion.
 * Ends early, with nothing, once it has touched the edges `limit` times. */
function tumble(list: Die[], tray: Tray, budget: number, limit = Infinity) {
  const aspect = tray.width / tray.height
  const inset = tray.inset ? tray.inset / tray.width : 0
  const large = list.length > 32
  const dt = large ? 1 / 40 : 1 / 120
  const life = Math.max(0, Math.min(1, (budget - 1.1) / 1.4))
  const side = Math.random() < .5 ? 1 : -1
  const heading = (side > 0 ? 0 : Math.PI) + random(large ? .68 : .52)
  const speed = 13.8 + random(3.2)
  const impacts: Impact[] = []
  const half = zoom(list.length, aspect, inset)
  const walls: Walls = {
    left: -half * aspect * (1 - 2 * inset) + 1.25, right: half * aspect - 1.25, bottom: -half + 1.4, top: half - 1.4, hits: 0
  }
  const rotation = Math.random() * 2 * Math.PI
  const rows = Math.max(1, Math.min(4, Math.floor((walls.top - walls.bottom) / 2.2) + 1))
  const bodies = list.map((die, i) => {
    if (large) {
      // A compact handful, rotated and jittered on every release.
      const angle = rotation + i * 2.399963
      const radius = 1.42 * Math.sqrt(i + .55)
      const x = radius * Math.cos(angle), y = radius * Math.sin(angle)
      const direction = heading + random(.28) - .066 * (y * Math.cos(heading) - x * Math.sin(heading))
      const boost = -.72 * (x * Math.cos(heading) + y * Math.sin(heading))
      return release(die, x, y, direction, speed + random(3) + Math.max(-2, Math.min(2, boost)), dt, life)
    }
    // Let go just outside the tray as a loose, uneven cluster. Neighbours
    // cross on the way in and knock each other off their lines.
    const column = Math.floor(i / rows), few = list.length < 3
    const back = half * aspect + 1.65 + column * 1.7 + Math.random() * (few ? .9 : 1.6)
    const y = few ? (i - (list.length - 1) / 2) * 2.2 + random(1.6) : random(2 * (walls.top - 1))
    const direction = heading + side * (random(few ? .14 : .8) - (few ? .05 : .085) * y)
    return release(die, -side * back, y, direction, speed + random(few ? 2.6 : 6.5) + Math.min(2.6, column * .9), dt, life)
  })
  const sweep = [...bodies]
  for (let step = 0; ; step++) {
    const time = step * dt
    if (step) for (const b of bodies) advance(b, dt, time, step, impacts, life)
    for (let pass = 0; pass < (step ? 2 : 24); pass++) {
      sweep.sort((a, b) => a.x - b.x)
      for (let i = 0; i < sweep.length; i++) {
        const a = sweep[i]
        for (let j = i - 1; j >= 0 && a.x - sweep[j].x < 2.25; j--) collide(a, sweep[j], time, step, impacts)
      }
      if (!large) for (const b of bodies) contain(b, walls, time, step, impacts)
    }
    if (walls.hits >= limit) return
    // Separating overlapping dice in the hand can push a neighbour over the lip.
    if (!step && !large) {
      const advance = Math.max(0, ...bodies.map(b => side * b.x + half * aspect + 1.65))
      for (const b of bodies) b.x -= side * advance
    }
    let moving = false
    for (const b of bodies) {
      if (!b.height && Math.abs(b.vx) + Math.abs(b.vy) < .025) b.vx = b.vy = b.ux = b.uy = b.twist = 0
      sample(b)
      if (b.height || b.vz || b.vx || b.vy) {
        moving = true
        b.lastMoving = step + 1
      }
    }
    if (!moving) break
  }
  return { bodies, impacts, half, aspect, inset, side, large, dt, rebounds: walls.hits }
}

/** Turn the dice of the chosen throw onto their faces and fit it to its time and the camera. */
function settle({ bodies, impacts, half, aspect, inset, side, large, dt, rebounds }: NonNullable<ReturnType<typeof tumble>>, budget: number) {
  for (const b of bodies) {
    b.path.samples.length = b.lastMoving + 1
    orient(b)
    rock(b, teeter(b))
    slaps(b.path, impacts)
  }
  const paths = bodies.map(b => b.path)
  const seconds = Math.max(...paths.map(p => (p.samples.length - 1) * dt))
  const scale = Math.min(1, Math.min(budget, longest) / seconds)
  for (const p of paths) p.dt *= scale
  for (const hit of impacts) hit.time *= scale
  if (large) {
    const xs = bodies.map(b => b.x), ys = bodies.map(b => b.y)
    const left = Math.min(...xs), right = Math.max(...xs), top = Math.max(...ys), bottom = Math.min(...ys)
    // Centre the resting scatter with at least a full radius of clearance.
    half = Math.max((right - left + 3) / (2 * aspect * (1 - inset)), (top - bottom + 3) / 2)
    const cx = (left + right) / 2 - half * aspect * inset, cy = (top + bottom) / 2
    // A very large handful uses an unbounded contact solver. Track the
    // incoming cluster until first impact, then leave the camera stationary.
    const edge = half * aspect + 1.65
    const offset = side * edge + Math.max(...paths.map(p => side * (p.samples[0].x - cx))) * side
    const flight = Math.min(...paths.map(p => p.samples.findIndex(s => !s.height)))
    for (const path of paths) for (const [i, s] of path.samples.entries()) {
      s.x -= cx + offset * Math.max(0, 1 - i / flight) ** 2
      s.y -= cy
    }
  }
  return { paths, impacts: impacts.sort((a, b) => a.time - b.time), half, duration: seconds * scale, natural: seconds, rebounds }
}

/** On a wide table there is nothing to rebound from, so take a throw that stays clear of the edges.
 * A try stops as soon as it cannot beat the best one, and only the throw that is shown gets its faces and last wobble. */
export function throwPlan(list: Die[], tray: Tray, budget = longest) {
  let best = tumble(list, tray, budget)!
  if (tray.width >= 600 && list.length < 7) {
    for (let i = 0; i < 12 && best.rebounds; i++) best = tumble(list, tray, budget, best.rebounds) ?? best
  }
  return settle(best, budget)
}

export function pose(path: Path, time: number, position: Vector3, rotation: Quaternion) {
  const t = Math.max(0, Math.min(path.samples.length - 1, time / path.dt))
  const i = Math.floor(t)
  const a = path.samples[i], b = path.samples[Math.ceil(t)]
  rotation.slerpQuaternions(a.rotation, b.rotation, t - i)
  position.set(mix(a.x, b.x, t - i), mix(a.y, b.y, t - i), mix(a.z, b.z, t - i))
  return mix(a.height, b.height, t - i)
}
