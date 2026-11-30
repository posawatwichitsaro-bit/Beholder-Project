import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultPrefs, readPrefs } from './prefs.ts'

test('missing or broken storage gives the defaults', () => {
  assert.deepEqual(readPrefs(null), defaultPrefs)
  assert.deepEqual(readPrefs('{not json'), defaultPrefs)
  assert.deepEqual(readPrefs('null'), defaultPrefs)
})

test('stored settings are kept, and out-of-range or wrong-typed values fall back', () => {
  assert.deepEqual(readPrefs(JSON.stringify({ sound: false, uiScale: 1.1, reduceMotion: true, showGrid: false, tourSeen: { dm: true }, layout: { 'dice-tray': { x: -40, y: 12.4 } } })),
    { sound: false, uiScale: 1.1, reduceMotion: true, showGrid: false, dice3d: true, railLabels: true, attackPace: 'normal', dicePin: false, diceEdge: 'bottom', seenNews: '', tourSeen: { dm: true, player: false }, layout: { 'dice-tray': { x: -40, y: 12 } } })
  assert.deepEqual(readPrefs(JSON.stringify({ layout: { 'dock': { x: 1e9, y: 0 }, 'BAD id!': { x: 1, y: 1 }, 'board-tools': { x: 'a', y: 1 } } })).layout, {}, 'bad offsets are dropped')
  const odd = readPrefs(JSON.stringify({ sound: 'no', uiScale: 3, showGrid: 1, tourSeen: 'yes' }))
  assert.equal(odd.sound, true)
  assert.equal(odd.uiScale, 1.25)
  assert.equal(odd.showGrid, true)
  assert.deepEqual(odd.tourSeen, { dm: false, player: false })
  assert.equal(readPrefs(JSON.stringify({ uiScale: 0.5 })).uiScale, 0.9)
  // 0.22: attack pace falls back to normal; rail labels stay a flag.
  assert.equal(readPrefs(JSON.stringify({ attackPace: 'warp', railLabels: false })).attackPace, 'normal')
  assert.equal(readPrefs(JSON.stringify({ railLabels: false })).railLabels, false)
  // 0.23: the dice bar's pin is a flag; its edge falls back to the bottom.
  assert.deepEqual([readPrefs(JSON.stringify({ dicePin: true, diceEdge: 'right' })).dicePin, readPrefs(JSON.stringify({ diceEdge: 'top' })).diceEdge], [true, 'bottom'])
})

test('settings saved before step 9 (sound only) still load', () => {
  assert.deepEqual(readPrefs(JSON.stringify({ sound: false })), { ...defaultPrefs, sound: false })
})
