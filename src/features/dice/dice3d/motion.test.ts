import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { Quaternion, Vector3 } from 'three'
import { diceFor, type Die } from './plan.ts'
import { pose, throwPlan } from './motion.ts'
import { bevel, labels } from './resin.ts'
import { wood } from './wood.ts'

// Exercise many different releases but keep a failing trajectory reproducible.
function seed(t: TestContext) {
  let state = 1234567
  t.mock.method(Math, 'random', () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return state / 2 ** 32
  })
}

function readTop(die: Die, rotation: Quaternion) {
  const geometry = bevel(die)
  const normals = geometry.getAttribute('normal')
  const ink = geometry.getAttribute('ink')
  const normal = new Vector3()
  const top = new Set<string>()
  for (let j = 0; j < normals.count; j++) {
    if (ink.getZ(j) < 0) continue
    normal.fromBufferAttribute(normals, j).applyQuaternion(rotation)
    if (normal.z > .99999) top.add(labels[ink.getZ(j)])
  }
  assert.equal(top.size, 1)
  return Number([...top][0])
}

test('every server face lands on the upward mesh polygon across random throws, including all percentile pairs', t => {
  seed(t)
  for (const sides of [4, 6, 8, 10, 12, 20, 100]) {
    for (let value = 1; value <= sides; value++) {
      const dice = diceFor({ formula: 'd' + sides, faces: [value] })!
      for (let trial = 0; trial < 12; trial++) {
        const { paths, duration } = throwPlan(dice, trial % 2 ? 1.35 : 2.72)
        const result = paths.map((path, i) => {
          const position = new Vector3(), rotation = new Quaternion()
          pose(path, duration - .001, position, rotation)
          const before = rotation.clone()
          assert.equal(pose(path, duration, position, rotation), 0)
          assert.ok(before.angleTo(rotation) < .001, 'no final snap')
          return readTop(dice[i], rotation)
        })
        assert.equal(sides === 100 ? (result[0] + result[1] || 100) : (result[0] || 10), value)
      }
    }
  }
})

test('scattered pools stay separated, supported and inside the desktop and phone trays', t => {
  seed(t)
  for (const width of [740, 366]) {
    for (const [formula, faces] of [
      ['1d20', [3, 19]], ['8d6', [1, 6, 5, 3, 5, 4, 3, 6]], ['2d6+1d4', [6, 3, 4]],
      ['d4+d6+d8+d10+d12+d20', [2, 4, 6, 8, 10, 12]]
    ] as const) {
      const dice = diceFor({ formula, faces: [...faces] })!
      const aspect = width / (dice.length < 3 ? 272 : 316)
      for (let trial = 0; trial < 80; trial++) {
        const inset = width === 366 ? 56 / width : 0
        const { paths, half, duration } = throwPlan(dice, aspect, inset)
        assert.ok(duration <= 2)
        const circles: { center: Vector3; radius: number }[] = []
        paths.forEach((path, i) => {
          const center = new Vector3(), q = new Quaternion()
          pose(path, duration, center, q)
          assert.equal(readTop(dice[i], q) || 10, dice[i].value)
          const radius = Math.max(...path.vertices.map(v => v.length())) * (1 - path.bevel) + path.bevel
          assert.ok(center.x + radius < half * aspect)
          assert.ok(center.x - radius > -half * aspect * (1 - 2 * inset))
          assert.ok(Math.abs(center.y) + radius + .2 < half)
          for (const other of circles) {
            const distance = Math.hypot(center.x - other.center.x, center.y - other.center.y)
            assert.ok(distance >= radius + other.radius - .001, 'no overlap')
          }
          circles.push({ center: center.clone(), radius })
          for (let i = 0; i < path.samples.length; i += 7) {
            const height = pose(path, path.dt * i, center, q)
            const lowest = Math.min(...path.vertices.map(v => v.clone().applyQuaternion(q).z))
            assert.ok(Math.abs(center.z + lowest * (1 - path.bevel) - path.bevel - height) < 1e-6)
          }
        })
      }
    }
  }
})

test('rolling follows travel and d20s carry farther than d4s after contact', t => {
  seed(t)
  const runs = [4, 20].map(sides => {
    let travel = 0, seconds = 0
    for (let trial = 0; trial < 80; trial++) {
      const { paths: [path], duration } = throwPlan(diceFor({ formula: 'd' + sides, faces: [1] })!, 2)
      const { samples } = path
      const first = samples.find(s => s.height === 0)!
      const end = samples.at(-1)!
      travel += Math.hypot(end.x - first.x, end.y - first.y)
      seconds += duration
      for (let i = 1; i < samples.length; i++) {
        const a = samples[i - 1], b = samples[i]
        if (a.height || b.height) continue
        const rotation = b.rotation.clone().multiply(a.rotation.clone().invert())
        const dx = b.x - a.x, dy = b.y - a.y
        if (Math.hypot(dx, dy) > .0001) assert.ok(rotation.y * dx - rotation.x * dy > 0)
      }
    }
    return { travel, seconds }
  })
  assert.ok(runs[1].travel > runs[0].travel)
  assert.ok(runs[1].seconds > runs[0].seconds)
})

test('sampled impact timing and audio headroom hold for a crowded tray', t => {
  seed(t)
  const dice = diceFor({ formula: '100d100', faces: Array(100).fill(47) })!
  const { paths, impacts } = throwPlan(dice, 2)
  assert.ok(impacts.some(hit => hit.collision))
  for (const path of paths) {
    const first = path.samples.findIndex(s => s.height === 0)
    assert.ok(impacts.some(hit => !hit.collision && Math.abs(hit.time - first * path.dt) < 1e-6))
  }
  const samples = wood(impacts, 48000)
  assert.equal(samples.findIndex(x => x !== 0), Math.round(impacts[0].time * 48000))
  assert.ok(samples.every(x => Math.abs(x) <= .8))
})
