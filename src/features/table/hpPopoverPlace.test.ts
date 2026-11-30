import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hpPopoverPlace } from './hpPopoverPlace.ts'

/** The token: 30 px around the pointer. */
const covers = (at: { x: number; y: number }, place: { left: number; top: number; maxHeight?: number }, box: { width: number; height: number }) => {
  const height = Math.min(box.height, place.maxHeight ?? Infinity)
  return place.left < at.x + 30 && place.left + box.width > at.x - 30 && place.top < at.y + 30 && place.top + height > at.y - 30
}
const inside = (place: { left: number; top: number; maxHeight?: number }, box: { width: number; height: number }, view: { width: number; height: number }) =>
  place.left >= 8 && place.left + box.width <= view.width - 8 && place.top >= 8 && place.top + Math.min(box.height, place.maxHeight ?? Infinity) <= view.height - 8

test('0.28: the HP box sits beside the token, never over it, and inside the window (desktop, phone, opened fold)', () => {
  const desktop = { width: 1280, height: 800 }, phone = { width: 390, height: 844 }
  const small = { width: 288, height: 300 }, tall = { width: 288, height: 470 }, narrow = { width: 374, height: 300 }, narrowTall = { width: 374, height: 470 }
  const cases: [{ x: number; y: number }, typeof small, typeof desktop][] = [
    [{ x: 300, y: 400 }, small, desktop], [{ x: 1200, y: 400 }, small, desktop], [{ x: 640, y: 780 }, tall, desktop], [{ x: 640, y: 20 }, tall, desktop],
    [{ x: 195, y: 300 }, narrow, phone], [{ x: 195, y: 600 }, narrow, phone], [{ x: 195, y: 422 }, narrowTall, phone], [{ x: 40, y: 700 }, narrowTall, phone]
  ]
  for (const [at, box, view] of cases) {
    const place = hpPopoverPlace(at, box, view)
    assert.ok(!covers(at, place, box), 'covers the token at ' + JSON.stringify(at) + ' ' + JSON.stringify(place))
    assert.ok(inside(place, box, view), 'outside the window at ' + JSON.stringify(at) + ' ' + JSON.stringify(place))
  }
  // Desktop with room: to the right of the pointer.
  assert.equal(hpPopoverPlace({ x: 300, y: 400 }, small, desktop).left, 330)
})
