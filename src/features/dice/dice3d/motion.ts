import { Quaternion, Vector3 } from 'three'
import { bevelRadius, landing, shapeOf } from './shapes.ts'
import type { Die } from './plan.ts'

export type Impact = { time: number; speed: number; sides: number; collision?: boolean }
type Sample = { x: number; y: number; height: number; twist: number; rotation: Quaternion }
type Path = {
  die: Die; vertices: Vector3[]; bevel: number; samples: Sample[]; dt: number
}
type Body = {
  path: Path; x: number; y: number; vx: number; vy: number; height: number; vz: number
  twist: number; drag: number; mass: number; radius: number; lastMoving: number
}

const gravity = 50
const drag = { 4: 12, 6: 8.3, 8: 7.6, 10: 6.8, 12: 5.9, 20: 5.1 }
const random = (span: number) => (Math.random() - .5) * span
const down = new Vector3()
const turn = new Quaternion()
const inverse = new Quaternion()

/** Support distance of the bevelled solid along the table normal. */
function support(path: Path, q: Quaternion) {
  down.set(0, 0, -1).applyQuaternion(inverse.copy(q).invert())
  let h = 0
  for (const v of path.vertices) h = Math.max(h, v.dot(down))
  return h * (1 - path.bevel) + path.bevel
}

function release(die: Die, x: number, y: number, angle: number, speed: number, dt: number): Body {
  const bevel = bevelRadius(die.sides)
  const vertices = shapeOf(die.sides).faces.flatMap(f => f.corners)
    .filter((p, i, points) => points.findIndex(q => p.distanceToSquared(q) < 1e-9) === i)
  const radius = Math.max(...vertices.map(v => v.length())) * (1 - bevel) + bevel
  const vz = 2 + random(4)
  return {
    path: { die, vertices, bevel, samples: [], dt },
    x, y, vx: speed * Math.cos(angle), vy: speed * Math.sin(angle),
    height: 2.35 + random(.85), vz, twist: random(9), drag: drag[die.sides] + random(1.1),
    mass: radius ** 3, radius, lastMoving: 0
  }
}

/** Dissipate angular momentum and horizontal energy at the wood. Airborne
 * dice keep moving between impacts. Static bodies still enter the contact solver. */
function advance(b: Body, dt: number, time: number, impacts: Impact[]) {
  let scale = 1
  if (b.height > 0 || b.vz > 0) {
    b.height += (b.vz - gravity * dt / 2) * dt
    b.vz -= gravity * dt
    if (b.height <= 0) {
      impacts.push({ time, speed: -b.vz, sides: b.path.die.sides })
      // An off-axis corner strike redirects part of the spin sideways.
      const kick = Math.max(-.35, Math.min(.35, b.twist * .052 + random(.22))) * Math.min(1, -b.vz / 8)
      const cos = Math.cos(kick), sin = Math.sin(kick)
      const vx = b.vx
      b.vx = vx * cos - b.vy * sin
      b.vy = vx * sin + b.vy * cos
      scale = (b.vz < -10 ? .61 : .83) + random(.08)
      b.vz *= -(.39 + random(.06))
      b.height = 0
      if (b.vz <= .95) b.vz = 0
    }
  } else {
    scale = Math.max(0, 1 - dt * b.drag / Math.max(.001, Math.hypot(b.vx, b.vy)))
  }
  b.x += b.vx * dt * (1 + scale) / 2
  b.y += b.vy * dt * (1 + scale) / 2
  b.vx *= scale
  b.vy *= scale
  b.twist *= scale * (b.height ? 1 : .92)
}

/** Circumscribed contact discs with finite mass and Coulomb friction at
 * the rim. A glancing collision transfers both linear and angular impulse. */
function collide(a: Body, b: Body, time: number, impacts: Impact[]) {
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
  const vx = a.vx - b.vx, vy = a.vy - b.vy
  const closing = vx * nx + vy * ny
  if (closing <= 0) return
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
  b.path.samples.push({ x: b.x, y: b.y, height: b.height, twist: b.twist, rotation: new Quaternion() })
}

// The last face is a boundary condition. Integrate the no-slip constraint
// backwards through the velocity history: omega = normal × velocity / support.
// This lets a struck die roll again while preserving the exact server face.
function orient(b: Body, impacts: Impact[]) {
  const { path } = b
  const { samples, die, dt } = path
  const last = samples.length - 1
  const face = shapeOf(die.sides).faces[die.value - 1]
  samples[last].rotation.copy(landing(face, random(1.21)))
  const axis = new Vector3()
  let h = support(path, samples[last].rotation)
  let nextH = h
  for (let i = last - 1; i >= 0; i--) {
    const a = samples[i], z = samples[i + 1]
    const dx = z.x - a.x, dy = z.y - a.y
    const radius = a.height ? .75 : h
    axis.set(dy / radius, -dx / radius, -a.twist * dt)
    const angle = axis.length()
    a.rotation.copy(z.rotation)
    if (angle > 0) a.rotation.premultiply(turn.setFromAxisAngle(axis.divideScalar(angle), angle))
    const previousH = support(path, a.rotation)
    // A face falling flat reverses the vertical motion of the centre.
    if (!a.height && !z.height && previousH > h && h <= nextH) {
      const speed = (previousH - h) / dt
      if (speed > .48) impacts.push({ time: (i + 1) * dt, sides: die.sides, speed })
    }
    nextH = h
    h = previousH
  }
}

function rock(b: Body, impacts: Impact[]) {
  const { samples, dt, die } = b.path
  const end = b.lastMoving
  const from = samples[Math.max(0, end - Math.round(.13 / dt))]
  const to = samples[end]
  const angle = Math.atan2(to.y - from.y, to.x - from.x)
  const length = Math.round((.22 + random(.06)) / dt)
  const amplitude = die.sides === 4 ? .075 : .178 + random(.065)
  // The last pivot overshoots the flat contact twice, with less energy on
  // the return. Displacement and rotation go through the same integrator.
  for (let i = 1; i <= length; i++) {
    const t = i / length
    // Ease into the pivot instead of kicking a stopped die back to speed.
    const offset = amplitude * Math.sin(2 * Math.PI * t) * (1 - t) ** 2 * Math.min(1, 8 * t)
    samples.push({ ...to, x: to.x + offset * Math.cos(angle), y: to.y + offset * Math.sin(angle),
      twist: 0, rotation: new Quaternion() })
  }
  impacts.push({ time: end * dt, speed: .95, sides: die.sides })
}

/** Simulate in table units before the first frame. Fit the camera to the
 * actual scatter, without changing where a die stops or pulling it to a slot. */
export function throwPlan(list: Die[], aspect: number, leftInset = 0) {
  const large = list.length > 32
  const dt = large ? 1 / 40 : 1 / 120
  const heading = (Math.random() < .5 ? 0 : Math.PI) + random(.68)
  const speed = 13.4 + random(2)
  const rotation = Math.random() * 2 * Math.PI
  const impacts: Impact[] = []
  const bodies = list.map((die, i) => {
    // A compact handful, rotated and jittered on every release.
    const angle = rotation + i * 2.399963
    const radius = 1.42 * Math.sqrt(i + .55)
    const x = radius * Math.cos(angle), y = radius * Math.sin(angle)
    const direction = heading + random(.28) - .066 * (y * Math.cos(heading) - x * Math.sin(heading))
    const boost = -.72 * (x * Math.cos(heading) + y * Math.sin(heading))
    return release(die, x, y, direction, speed + random(3) + Math.max(-2, Math.min(2, boost)), dt)
  })
  const sweep = [...bodies]
  for (let step = 0; ; step++) {
    const time = step * dt
    if (step) for (const b of bodies) advance(b, dt, time, impacts)
    for (let pass = 0; pass < (step ? 2 : 8); pass++) {
      sweep.sort((a, b) => a.x - b.x)
      for (let i = 0; i < sweep.length; i++) {
        const a = sweep[i]
        for (let j = i - 1; j >= 0 && a.x - sweep[j].x < 2.25; j--) collide(a, sweep[j], time, impacts)
      }
    }
    let moving = false
    for (const b of bodies) {
      if (!b.height && Math.abs(b.vx) + Math.abs(b.vy) < .025) b.vx = b.vy = b.twist = 0
      sample(b)
      if (b.height || b.vz || b.vx || b.vy) {
        moving = true
        b.lastMoving = step + 1
      }
    }
    if (!moving) break
  }
  for (const b of bodies) {
    b.path.samples.length = b.lastMoving + 1
    rock(b, impacts)
    orient(b, impacts)
  }
  const paths = bodies.map(b => b.path)
  const seconds = Math.max(...paths.map(p => (p.samples.length - 1) * dt))
  const scale = Math.min(1, 1.96 / seconds)
  for (const p of paths) p.dt *= scale
  for (const hit of impacts) hit.time *= scale
  const xs = bodies.map(b => b.x), ys = bodies.map(b => b.y)
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.max(...ys), bottom = Math.min(...ys)
  // Leave room on the approach side to see the first landing. The resting
  // scatter always has at least a full radius of clearance on all sides.
  const midX = (left + right) / 2, midY = (bottom + top) / 2
  const direction = Math.sign(Math.cos(heading))
  let cx = midX - direction * (1.15 + random(.9))
  const cy = midY + random(.68)
  let half = Math.max(2.95, (right - left) / (2 * aspect) + (Math.abs(cx - midX) + 1.45) / aspect,
    (top - bottom) / 2 + Math.abs(cy - midY) + 1.45)
  for (const path of paths) {
    const first = path.samples.findIndex(s => s.height === 0)
    for (let i = first; i < path.samples.length; i++) {
      const s = path.samples[i]
      half = Math.max(half, Math.abs(s.y - cy) + 1.2, (Math.abs(s.x - cx) + .9) / aspect)
    }
  }
  // Reserve the phone's tool rail at rest, while still letting dice fly
  // through that side of the canvas on entry.
  if (leftInset > 0) {
    half = Math.max(half, (right - left + 2.6) / (2 * aspect * (1 - leftInset)))
    cx = Math.min(cx, left + half * aspect * (1 - 2 * leftInset) - 1.3)
  }
  for (const path of paths) for (const s of path.samples) {
    s.x -= cx
    s.y -= cy
  }
  return { paths, impacts: impacts.sort((a, b) => a.time - b.time), half, duration: seconds * scale }
}

export function pose(path: Path, time: number, position: Vector3, rotation: Quaternion) {
  const t = Math.max(0, Math.min(path.samples.length - 1, time / path.dt))
  const i = Math.floor(t)
  const a = path.samples[i], b = path.samples[Math.ceil(t)]
  rotation.slerpQuaternions(a.rotation, b.rotation, t - i)
  const height = a.height + (b.height - a.height) * (t - i)
  position.set(a.x + (b.x - a.x) * (t - i), a.y + (b.y - a.y) * (t - i), height + support(path, rotation))
  return height
}
