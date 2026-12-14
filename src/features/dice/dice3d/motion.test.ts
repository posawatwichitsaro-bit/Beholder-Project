import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Quaternion, Vector3 } from 'three'
import { diceFor } from './plan.ts'
import { duration, pose, throwPlan } from './motion.ts'
import { bevel, labels } from './resin.ts'
import { wood } from './wood.ts'

test('the upward polygon in the rendered mesh carries the server value, including all 100 percentile pairs', () => {
  for (const sides of [4, 6, 8, 10, 12, 20, 100]) {
    const faces = Array.from({ length: sides }, (_, i) => i + 1)
    const dice = diceFor({ formula: sides + 'd' + sides, faces })!
    const plan = throwPlan(dice, 2)
    const result = plan.paths.map((path, i) => {
      const geometry = bevel(dice[i])
      const normals = geometry.getAttribute('normal')
      const ink = geometry.getAttribute('ink')
      const position = new Vector3(), rotation = new Quaternion()
      pose(path, duration - .001, position, rotation)
      const before = rotation.clone()
      assert.equal(pose(path, duration, position, rotation), 0)
      assert.ok(before.angleTo(rotation) < .001, 'no final snap')
      const top = new Set<string>()
      for (let j = 0; j < normals.count; j++) {
        if (ink.getZ(j) < 0) continue
        const normal = new Vector3().fromBufferAttribute(normals, j).applyQuaternion(rotation)
        if (normal.z > .99999) top.add(labels[ink.getZ(j)])
      }
      assert.equal(top.size, 1)
      return Number([...top][0])
    })
    assert.deepEqual(sides === 100 ? faces.map((_, i) => (result[i * 2] + result[i * 2 + 1]) || 100)
      : result.map(n => n || 10), faces)
  }
})

test('contact audio follows the motion timeline and has headroom on a crowded tray', () => {
  const dice = diceFor({ formula: '100d100', faces: Array(100).fill(47) })!
  const { paths, impacts } = throwPlan(dice, 2)
  assert.ok(impacts.some(hit => hit.collision))
  for (const path of paths) {
    for (const hit of path.hits) {
      assert.ok(impacts.includes(hit))
      assert.equal(pose(path, hit.time, new Vector3(), new Quaternion()), 0)
    }
  }
  const samples = wood(impacts, 48000)
  assert.equal(samples.findIndex(x => x !== 0), Math.round(impacts[0].time * 48000))
  assert.ok(samples.every(x => Math.abs(x) <= .8))
})
