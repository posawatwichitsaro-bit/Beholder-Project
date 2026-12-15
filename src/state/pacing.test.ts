import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Roll } from '../../shared/model.ts'
import { hpSafety, shownHp, useHpHold } from './pacing.ts'
import { hold, release, rollingDamageFor, useWaiting, whenReleased } from '../features/dice/dice3d/waiting.ts'

const reset = () => useHpHold.setState({ holds: {}, tick: 0 })

test('0.32.1 r3: HP bound to the damage dice shows its old value until they are done, then the true one', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  reset()
  const done = useHpHold.getState().holdForDice('ghoul', 40)
  assert.equal(shownHp('ghoul', 19), 40, 'the dice are still rolling')
  t.mock.timers.tick(5000)
  assert.equal(shownHp('ghoul', 19), 40, 'no fixed pace ends it')
  done()
  assert.equal(shownHp('ghoul', 19), 19, 'it drops when the dice are done')
  done()
  assert.equal(shownHp('ghoul', 19), 19, 'a second call changes nothing')
})

test('0.32.1 r3: two hits on one creature keep the oldest HP until both of their dice are done', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  reset()
  const first = useHpHold.getState().holdForDice('ghoul', 40)
  const second = useHpHold.getState().holdForDice('ghoul', 30)
  first()
  assert.equal(shownHp('ghoul', 12), 40, 'the second hit\'s dice still roll: its HP must not show yet')
  second()
  assert.equal(shownHp('ghoul', 12), 12)
})

test('0.32.1 r3: a paced hold (HP changed by hand) and a dice-bound one end with the later of the two', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  reset()
  useHpHold.getState().hold('ghoul', 40, Date.now() + 2300)
  const done = useHpHold.getState().holdForDice('ghoul', 35)
  done()
  assert.equal(shownHp('ghoul', 20), 40, 'the paced moment has not come')
  t.mock.timers.tick(2300)
  assert.equal(shownHp('ghoul', 20), 20)
})

test('0.32.1 r3: nothing sticks: a dice-bound hold ends by itself after the safety time, and a late release leaves later holds alone', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  reset()
  const lost = useHpHold.getState().holdForDice('ghoul', 40)
  t.mock.timers.tick(hpSafety - 1)
  assert.equal(shownHp('ghoul', 19), 40)
  const tick = useHpHold.getState().tick
  t.mock.timers.tick(100)
  assert.equal(shownHp('ghoul', 19), 19, 'the dice never finished here (hidden tab, blocked bundle): the HP shows anyway')
  assert.ok(useHpHold.getState().tick > tick, 'and the screens that show it are told')
  const later = useHpHold.getState().holdForDice('ghoul', 19)
  lost()
  assert.equal(shownHp('ghoul', 7), 19, 'the old release belongs to the hold that ran out')
  later()
  assert.equal(shownHp('ghoul', 7), 7)
})

test('0.32.1 r3: the damage roll that took the HP is found only while it still rolls on this screen', () => {
  const damage: Roll = { id: 'd1', name: 'Galen', label: 'Damage · Ghoul', formula: '1d8+50', faces: [4], total: 54, modifier: 50, sourceId: 'galen', targetId: 'ghoul', applied: true, at: 5000 }
  const event = { actorId: 'ghoul', at: 5002 }
  assert.equal(rollingDamageFor([damage], event, new Set(['d1']))?.id, 'd1')
  assert.equal(rollingDamageFor([damage], event, new Set()), undefined, 'its dice are done (or never moved: reduced motion)')
  assert.equal(rollingDamageFor([{ ...damage, applied: false }], event, new Set(['d1'])), undefined, 'waiting in the DM queue: applied later, by hand')
  assert.equal(rollingDamageFor([damage], { actorId: 'galen', at: 5002 }, new Set(['d1'])), undefined, 'another creature')
  assert.equal(rollingDamageFor([damage], { actorId: 'ghoul', at: 9000 }, new Set(['d1'])), undefined, 'a later change by hand')
  assert.equal(rollingDamageFor([damage, { ...damage, id: 'd2', at: 5001 }], event, new Set(['d1', 'd2']))?.id, 'd2', 'the newest one before the event')
})

test('0.32.1 r3: whenReleased calls back once the roll stops waiting, or at once', () => {
  let calls = 0
  whenReleased('none', () => calls++)
  assert.equal(calls, 1)
  hold(['r1'])
  const cancel = whenReleased('r1', () => calls++)
  hold(['r2'])
  assert.equal(calls, 1)
  release(['r1'])
  assert.equal(calls, 2)
  release(['r2'])
  cancel()
  assert.equal(calls, 2)
  assert.equal(useWaiting.getState().ids.size, 0)
})
