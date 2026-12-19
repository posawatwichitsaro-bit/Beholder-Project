import assert from 'node:assert/strict'
import { test } from 'node:test'
import { downTag } from './downTag.ts'

test('0.32.2: a downed creature whose numbers the viewer may not read is "ล้มแล้ว", never "0 HP"', () => {
  // A monster for a player (or hidden HP): the down state is a word.
  assert.equal(downTag('', true, true), 'ล้มแล้ว')
  assert.equal(downTag('เล่น', true, true), 'เล่น · ล้มแล้ว')
  assert.equal(downTag('ถัดไป', true, true), 'ถัดไป · ล้มแล้ว')
  for (const turn of ['', 'เล่น', 'ถัดไป'] as const) assert.doesNotMatch(downTag(turn, true, true), /\d/)
  // The DM, or anyone looking at a character whose HP they see, keeps the number.
  assert.equal(downTag('', true, false), '0 HP')
  assert.equal(downTag('เล่น', true, undefined), 'เล่น · 0 HP')
  // Standing: just the turn.
  assert.equal(downTag('เล่น', false, true), 'กำลังเล่น')
  assert.equal(downTag('ถัดไป', false, false), 'ถัดไป')
  assert.equal(downTag('', false, true), '')
})
