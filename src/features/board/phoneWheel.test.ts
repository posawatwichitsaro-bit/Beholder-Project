import assert from 'node:assert/strict'
import test from 'node:test'
import { phoneWheel } from './phoneWheel.ts'

const phone = { left: 72, right: 384, top: 6, bottom: 592 }

test('a phone keeps the original orbit when the token and plate have room', () => {
  assert.equal(phoneWheel(phone, { x: 195, y: 300 }, 30, 84, 6, 76), undefined)
})

test('edge commands clear the token, each other, the plate and the phone HUD at different zoom levels', () => {
  for (const bottom of [592, 330, 172]) {
    for (const x of [24, 102, 195, 348, 372]) {
      for (const y of [24, bottom / 2, bottom - 24]) {
        for (const half of [18, 30, ...(bottom === 592 ? [93, 126] : [])]) {
          for (const count of [1, 5, 6]) {
            const layout = phoneWheel({ ...phone, bottom }, { x, y }, half, Math.max(74, half * 1.42 + 42), count, 76)
            if (!layout) {
              assert.ok(x === 195 && y === 296)
              continue
            }
            const { size, buttons, plateY, limit } = layout
            const context = JSON.stringify({ x, y, bottom, half, count, layout })
            assert.equal(buttons.length, count)
            assert.ok(size >= 44)
            const r = size / 2
            const end = plateY + Math.min(limit, 76)
            assert.ok(plateY >= phone.top && end <= bottom, context)
            for (const [index, button] of buttons.entries()) {
              assert.ok(button.x - r >= phone.left && button.x + r <= phone.right, context)
              assert.ok(button.y - r >= phone.top && button.y + r <= bottom, context)
              assert.ok(button.y + r <= plateY || button.y - r >= end, context)
              assert.ok(Math.max(Math.abs(button.x - x), Math.abs(button.y - y)) >= r + half - 6, context)
              for (const other of buttons.slice(0, index)) {
                assert.ok(Math.hypot(button.x - other.x, button.y - other.y) >= size, context)
              }
            }
          }
        }
      }
    }
  }
})

test('a piece larger than the screen retains a central grab area', () => {
  const layout = phoneWheel(phone, { x: 195, y: 300 }, 600, 900, 6, 76)!
  for (const button of layout.buttons) {
    assert.ok(Math.hypot(button.x - 195, button.y - 300) > layout.size / 2 + 30)
  }
})