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

const desk = (count: number) => ({ width: 1060, height: count < 3 ? 272 : 316 })
const phone = (count: number) => ({ width: 366, height: count < 3 ? 272 : 316, inset: 56 })
const one = (sides: number) => diceFor({ formula: 'd' + sides, faces: [1] })!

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
        const { paths, duration } = throwPlan(dice, trial % 2 ? phone(dice.length) : desk(dice.length), trial % 3 ? undefined : 1.04)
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
  for (const screen of [desk, phone]) {
    for (const [formula, faces] of [
      ['1d20', [3, 19]], ['8d6', [1, 6, 5, 3, 5, 4, 3, 6]], ['2d6+1d4', [6, 3, 4]],
      ['d4+d6+d8+d10+d12+d20', [2, 4, 6, 8, 10, 12]], ['20d20', Array.from({ length: 20 }, (_, i) => i + 1)],
      ['40d6', Array.from({ length: 40 }, (_, i) => 1 + i % 6)]
    ] as [string, number[]][]) {
      const dice = diceFor({ formula, faces })!
      const tray = screen(dice.length)
      const aspect = tray.width / tray.height
      const inset = screen === phone ? 56 / tray.width : 0
      for (let trial = 0; trial < 80; trial++) {
        const { paths, half, duration } = throwPlan(dice, tray)
        assert.ok(duration <= 2.75)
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
            // Discs around each die, so five thousandths of a unit still leaves the solids apart.
            assert.ok(distance >= radius + other.radius - .005, 'no overlap')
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

test('rolling follows travel once the skid ends, and d20s carry farther and longer than d4s', t => {
  seed(t)
  const runs = [4, 20].map(sides => {
    let travel = 0, seconds = 0
    for (let trial = 0; trial < 80; trial++) {
      const { paths: [path], duration } = throwPlan(one(sides), desk(1))
      const { samples } = path
      const first = samples.findIndex(s => s.height === 0)
      for (let i = first + 1; i < samples.length; i++) travel += Math.hypot(samples[i].x - samples[i - 1].x, samples[i].y - samples[i - 1].y)
      seconds += duration
      const contact = samples.findLastIndex(s => s.height > 0) + Math.round(.1 / path.dt)
      for (let i = contact; i < samples.length; i++) {
        const a = samples[i - 1], b = samples[i]
        const rotation = b.rotation.clone().multiply(a.rotation.clone().invert())
        const dx = b.x - a.x, dy = b.y - a.y
        if (Math.hypot(dx, dy) > .001) assert.ok(Math.sign(rotation.w) * (rotation.y * dx - rotation.x * dy) > 0)
      }
    }
    return { travel: travel / 80, seconds: seconds / 80 }
  })
  assert.ok(runs[1].travel > runs[0].travel)
  assert.ok(runs[1].seconds > runs[0].seconds + .3)
  assert.ok(runs[1].travel > 10, 'about twice the roll of the 0.32 dice')
})

test('every d20 bounces clearly, then lower, then lower still, and rebounds only on a phone', t => {
  seed(t)
  for (const screen of [desk, phone]) {
    let clear = 0
    for (let trial = 0; trial < 120; trial++) {
      const { paths: [{ samples }], rebounds } = throwPlan(one(20), screen(1))
      const hops: number[] = []
      for (let i = samples.findIndex(s => s.height === 0), top = 0; i < samples.length; i++) {
        if (samples[i].height) top = Math.max(top, samples[i].height)
        else if (top) { hops.push(top); top = 0 }
      }
      assert.ok(hops.length >= 3)
      assert.ok(hops[1] < .6 * hops[0])
      assert.ok(hops.slice(2).every(h => h < hops[1]))
      if (hops[0] > .8 && hops[1] > .2) clear++
      if (screen === phone) assert.ok(rebounds > 0)
      else assert.equal(rebounds, 0)
    }
    assert.ok(clear > 100, 'the first two bounces are easy to see')
  }
})

test('an attack rests inside its budget, with its sounds', t => {
  seed(t)
  for (const budget of [.65, 1.04, 1.59, 2.1]) {
    for (let trial = 0; trial < 40; trial++) {
      const { duration, impacts } = throwPlan(one(20), desk(1), budget)
      assert.ok(duration <= budget + 1e-9)
      assert.ok(impacts.every(hit => hit.time <= duration))
    }
  }
})

test('sampled impact timing and audio headroom hold for a crowded tray', t => {
  seed(t)
  const dice = diceFor({ formula: '100d100', faces: Array(100).fill(47) })!
  const { paths, impacts } = throwPlan(dice, desk(dice.length))
  assert.ok(impacts.some(hit => hit.collision))
  for (const path of paths) {
    const first = path.samples.findIndex(s => s.height === 0)
    assert.ok(impacts.some(hit => !hit.collision && Math.abs(hit.time - first * path.dt) < 1e-6))
  }
  const samples = wood(impacts, 48000)
  assert.equal(samples.findIndex(x => x !== 0), Math.round(impacts[0].time * 48000))
  assert.ok(samples.every(x => Math.abs(x) <= .8))
})

test('fresh handfuls enter beyond either edge and never repeat the same release', t => {
  seed(t)
  for (const screen of [desk, phone]) {
    for (const dice of [one(20), diceFor({ formula: '2d6+1d8', faces: [1, 3, 8] })!,
      diceFor({ formula: '40d6', faces: Array(40).fill(2) })!]) {
      const tray = screen(dice.length)
      const starts = new Set<number>(), edges = new Set<number>()
      for (let i = 0; i < 12; i++) {
        const { paths, half } = throwPlan(dice, tray)
        const first = paths[0].samples[0]
        starts.add(first.twist)
        edges.add(Math.sign(first.x))
        for (const path of paths) {
          assert.ok(Math.abs(path.samples[0].x) > half * tray.width / tray.height + 1.3)
        }
      }
      assert.equal(starts.size, 12)
      assert.equal(edges.size, 2)
    }
  }
})

test('a pool that tries many throws only finishes the one it shows', t => {
  seed(t)
  // Finishing turns every die once per sample. The tries that are thrown away must not pay for that.
  const turns = t.mock.method(Quaternion.prototype, 'setFromAxisAngle')
  const dice = diceFor({ formula: '6d6', faces: [1, 2, 3, 4, 5, 6] })!
  for (let trial = 0; trial < 20; trial++) {
    turns.mock.resetCalls()
    const { paths } = throwPlan(dice, desk(dice.length))
    const shown = paths.reduce((sum, path) => sum + path.samples.length, 0)
    assert.ok(turns.mock.callCount() < 2 * shown, turns.mock.callCount() + ' turns for ' + shown + ' samples')
  }
})
