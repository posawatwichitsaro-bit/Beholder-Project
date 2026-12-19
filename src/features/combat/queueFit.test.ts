import assert from 'node:assert/strict'
import test from 'node:test'
import { queueFit } from './queueFit.ts'

test('0.32.2: the room left of the DM queue decides where the bar and the result card go', () => {
  // 1280 px, combat panel open: the queue starts at 423 px, the 320 px bar fits beside it.
  assert.equal(queueFit(423), 'wide')
  assert.equal(queueFit(76 + 12 + 320), 'wide')
  // 1100 px: the bar runs under the queue, the card still fits beside it.
  assert.equal(queueFit(299), 'crowded')
  // 1024 px with the labelled rail: only 151 px beside the queue, the card goes under it.
  assert.equal(queueFit(239), 'stacked')
  assert.equal(queueFit(-20), 'stacked')
})
