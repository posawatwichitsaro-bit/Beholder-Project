import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hpPopoverPlace } from './hpPopoverPlace.ts'
import type { Rect } from './hpPopoverPlace.ts'

const square = (x: number, y: number, size: number): Rect => ({ left: x - size / 2, top: y - size / 2, right: x + size / 2, bottom: y + size / 2 })
const placed = (place: { left: number; top: number; maxHeight?: number }, box: { width: number; height: number }) =>
  ({ left: place.left, top: place.top, right: place.left + box.width, bottom: place.top + Math.min(box.height, place.maxHeight ?? Infinity) })
const overlaps = (a: Rect, b: Rect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top

test('0.28: the HP box sits beside the token, never over it, and inside the window (desktop, phone, opened fold)', () => {
  const desktop = { width: 1280, height: 800 }, phone = { width: 390, height: 844 }
  const small = { width: 288, height: 300 }, tall = { width: 288, height: 470 }
  const cases: [Rect, typeof small, typeof desktop][] = [
    [square(300, 400, 48), small, desktop], [square(1200, 400, 48), small, desktop], [square(640, 770, 48), tall, desktop], [square(640, 30, 48), tall, desktop],
    // A phone, the board zoomed in (a 110 px token), the fold closed and open.
    [square(195, 300, 110), small, phone], [square(195, 600, 110), small, phone], [square(195, 506, 110), tall, phone], [square(195, 422, 110), tall, phone],
    [square(60, 700, 110), tall, phone], [square(330, 120, 110), tall, phone]
  ]
  for (const [token, box, view] of cases) {
    const place = hpPopoverPlace(token, box, view)
    const rect = placed(place, box)
    assert.ok(!overlaps(rect, token), 'covers the token ' + JSON.stringify(token) + ' ' + JSON.stringify(rect))
    assert.ok(rect.left >= 8 && rect.right <= view.width - 8 && rect.top >= 8 && rect.bottom <= view.height - 8, 'outside the window ' + JSON.stringify(rect))
  }
  // Desktop with room: just right of the token.
  assert.equal(hpPopoverPlace(square(300, 400, 48), small, desktop).left, 332)
})
