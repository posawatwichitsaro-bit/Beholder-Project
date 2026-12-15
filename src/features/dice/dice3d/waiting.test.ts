import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Roll } from '../../../../shared/model.ts'
import { paceTimes } from '../../../state/pacing.ts'
import { enqueue, fadeTime, flatLanding, hold, inAttack, landsWithHp, loadLimit, logWaits, readingTime, readyLabels, release, rollLimit, useWaiting, waitingSince } from './waiting.ts'

const roll = (id: string, extra: Partial<Roll> = {}): Roll =>
  ({ id, name: 'DM', label: 'ทอยเต๋า', formula: '1d20', faces: [7], total: 7, modifier: 0, ...extra })
const arrive = (...rolls: Roll[]) => new Map(rolls.map(item => [item.id, item]))
const held = () => useWaiting.getState().ids

test('a label waits for its own dice and then appears once', () => {
  const rolls = [roll('a'), roll('b')]
  const pending = arrive(...rolls)
  hold(['a', 'b'])
  assert.deepEqual(readyLabels(pending, rolls, held()), [])
  release(['a'])
  assert.deepEqual(readyLabels(pending, rolls, held()).map(item => item.id), ['a'])
  assert.deepEqual(readyLabels(pending, rolls, held()), [], 'not shown twice')
  release(['b'])
  assert.deepEqual(readyLabels(pending, rolls, held()).map(item => item.id), ['b'])
  assert.equal(held().size, 0)
})

test('a roll with no 3D dice is never held, so its label appears at once', () => {
  const rolls = [roll('flat', { faces: [] })]
  assert.deepEqual(readyLabels(arrive(...rolls), rolls, held()).map(item => item.id), ['flat'])
})

test('six rolls at once: the three without a reveal show now and the others follow their dice', () => {
  const rolls = ['1', '2', '3', '4', '5', '6'].map(id => roll(id))
  const pending = arrive(...rolls)
  const { queue, skipped } = enqueue([], rolls.map(item => item.id))
  hold(queue)
  release(skipped)
  const shown = [readyLabels(pending, rolls, held()).map(item => item.id)]
  for (const id of queue) {
    release([id])
    shown.push(readyLabels(pending, rolls, held()).map(item => item.id))
  }
  assert.deepEqual(shown, [['1', '2', '3'], ['4'], ['5'], ['6']])
})

test('a queued roll pushed out by newer ones shows its label instead of losing it', () => {
  hold(['1', '2', '3'])
  const { queue, skipped } = enqueue(['1', '2', '3'], ['4', '5'])
  assert.deepEqual(queue, ['3', '4', '5'])
  hold(queue)
  release(skipped)
  const rolls = ['1', '2', '3', '4', '5'].map(id => roll(id))
  assert.deepEqual(readyLabels(arrive(...rolls), rolls, held()).map(item => item.id), ['1', '2'])
  release(queue)
})

test('a label shows the roll as it is now, and survives one that has left the recent list', () => {
  const pending = arrive(roll('a', { applied: false }), roll('old'))
  const ready = readyLabels(pending, [roll('a', { applied: true })], new Set())
  assert.equal(ready[0].applied, true)
  assert.equal(ready[1].id, 'old')
})

test('a stuck load or a hidden tab delays a result by seconds at most, and a queue shortens the wait', () => {
  assert.ok(loadLimit + rollLimit < 6500)
  assert.ok(rollLimit > 2750, 'the longest throw still finishes by itself')
  assert.ok(readingTime(false, true) < readingTime(false, false))
  assert.ok(readingTime(false, true) >= 700 && readingTime(false, false) + fadeTime >= 1700)
})

test('only damage already taken off waits for the HP drop; a to-hit roll and pending damage follow their dice', () => {
  const hit = { sourceId: 'a', targetId: 'b' }
  assert.equal(landsWithHp({ ...hit, applied: true }), true)
  assert.equal(landsWithHp({ ...hit, applied: false }), false, 'the DM has not confirmed it, so HP stays')
  assert.equal(landsWithHp(hit), false)
  assert.equal(landsWithHp({ applied: true }), false)
})

test('attack rolls and their damage keep the fixed clock; the pace settings are unchanged', () => {
  assert.equal(inAttack({ sourceId: 'a', targetId: 'b' }), true)
  assert.equal(inAttack({ sourceId: 'a' }), false)
  assert.equal(inAttack({}), false)
  assert.deepEqual(paceTimes, { normal: { strike: 1100, damage: 2300 }, slow: { strike: 1650, damage: 3450 }, fast: { strike: 0, damage: 0 } })
})

test('0.32.1: what a roll did in the log ("Ghoul เสีย 27 HP") waits for the oldest roll still rolling, chat never waits', () => {
  const rolls = [roll('old', { at: 1000 }), roll('attack', { at: 5000 }), roll('damage', { at: 5000 })]
  assert.equal(waitingSince(rolls, new Set()), undefined)
  const since = waitingSince(rolls, new Set(['damage', 'attack']))
  assert.equal(since, 5000)
  assert.equal(logWaits({ kind: 'hp', at: 5003 }, since), true, 'written in the same command, a moment later')
  assert.equal(logWaits({ kind: 'combat', at: 5003 }, since), true)
  assert.equal(logWaits({ kind: 'hp', at: 4000 }, since), false, 'older lines stay')
  assert.equal(logWaits({ kind: 'chat', at: 6000 }, since), false)
  assert.equal(logWaits({ kind: 'join', at: 6000 }, since), false)
  assert.equal(logWaits({ kind: 'hp', at: 6000 }, waitingSince(rolls, new Set())), false, 'nothing rolling: everything shows')
  assert.equal(waitingSince([roll('untimed')], new Set(['untimed'])), undefined, 'rolls from before times were kept never hold the log')
})

test('0.32.1: the flat die holds its result only until it lands, well inside the reveal', () => {
  assert.ok(flatLanding >= 600 && flatLanding <= 900)
})
