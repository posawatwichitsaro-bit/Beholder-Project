import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clearSpot, freePoints, shows } from './clearSpot.ts'

type Box = [left: number, top: number, right: number, bottom: number]
const board = (width: number, height: number, ...hud: Box[]) => (at: { x: number; y: number }) =>
  at.x >= 0 && at.y >= 0 && at.x < width && at.y < height && !hud.some(([left, top, right, bottom]) => at.x >= left && at.x < right && at.y >= top && at.y < bottom)

test('a phone held sideways: the token goes under the turn banner, beside the folded bar, not to the covered middle', () => {
  const free = board(844, 332, [130, 116, 714, 208], [534, 262, 714, 308])
  assert.equal(freePoints({ x: 422, y: 166 }, 22, free), 0)
  const spot = clearSpot({ x: 844, y: 332 }, 22, free)!
  assert.equal(freePoints(spot, 22, free), 5)
  assert.ok(spot.y >= 230 && Math.abs(spot.x - 422) < 20, JSON.stringify(spot))
})

test('no room for a whole token: as much of it as there is; no room at all: nowhere', () => {
  const low = board(667, 317, [0, 0, 667, 285])
  const spot = clearSpot({ x: 667, y: 317 }, 22, low)!
  assert.equal(shows(freePoints(spot, 22, low)), true)
  assert.equal(clearSpot({ x: 667, y: 317 }, 22, () => false), undefined)
})
