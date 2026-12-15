import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Actor, Roll, Snapshot } from '../../shared/model.ts'
import { autoDamageFor, hpHolds, hpSafety, unheldCommand, vitalsOf, withHolds } from './pacing.ts'
import { hold, release, useWaiting, whenReleased } from '../features/dice/dice3d/waiting.ts'

const galen = { id: 'galen', name: 'Galen', kind: 'pc', hp: 32, maxHp: 41, tempHp: 20, life: 'active', successes: 0, failures: 0, conditions: '',
  effects: [{ id: 'c', condition: 'Concentration', source: 'Bless' }] } as unknown as Actor
const hit = { ...galen, hp: 0, tempHp: 0, life: 'dying', effects: [] } as unknown as Actor
const roomWith = (actor: Actor) => ({ actors: [actor], publicActors: [{ ...actor }] }) as unknown as Snapshot
const was = { sheet: vitalsOf(galen), view: vitalsOf(galen) }
const seen = (room: Snapshot) => ({ sheet: room.actors[0], view: room.publicActors[0] })

test('0.32.1 r4: a held creature shows all its old vitals, on its sheet and to everyone, until its damage dice are done', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  hpHolds.clear()
  const done = hpHolds.holdForDice('galen', was)
  const room = roomWith(hit)
  for (const side of Object.values(seen(withHolds(room)))) {
    assert.equal(side.hp, 32, 'HP')
    assert.equal(side.tempHp, 20, 'Temp HP')
    assert.deepEqual(side.effects, galen.effects, 'Concentration (and its CON save)')
  }
  assert.equal(withHolds(room).actors[0].life, 'active', 'not falling yet: no 0 HP, no Death Saves')
  assert.equal(withHolds(room).actors[0].name, 'Galen', 'the rest of the creature is as it is')
  t.mock.timers.tick(5000)
  assert.equal(withHolds(room).actors[0].hp, 32, 'no fixed pace ends it')
  done()
  assert.equal(withHolds(room), room, 'the dice are done: the true room, the very same object')
  done()
  assert.equal(withHolds(room), room, 'a second call changes nothing')
})

test('0.32.1 r4: two hits on one creature keep the oldest vitals until both of their dice are done', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  hpHolds.clear()
  const first = hpHolds.holdForDice('galen', was)
  const second = hpHolds.holdForDice('galen', { sheet: vitalsOf({ ...galen, hp: 20 }) })
  first()
  assert.equal(withHolds(roomWith(hit)).actors[0].hp, 32, 'the second hit\'s dice still roll')
  second()
  assert.equal(withHolds(roomWith(hit)).actors[0].hp, 0)
})

test('0.32.1 r4: a paced hold (HP changed by hand) and a dice-bound one end with the later of the two', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  hpHolds.clear()
  hpHolds.hold('galen', was, Date.now() + 2300)
  hpHolds.holdForDice('galen', was)()
  assert.equal(withHolds(roomWith(hit)).actors[0].hp, 32, 'the paced moment has not come')
  t.mock.timers.tick(2300)
  assert.equal(withHolds(roomWith(hit)).actors[0].hp, 0)
})

test('0.32.1 r4: nothing sticks: a dice-bound hold ends by itself after the safety time, and a late release leaves later holds alone', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  hpHolds.clear()
  let told = 0
  const stop = hpHolds.subscribe(() => told++)
  const lost = hpHolds.holdForDice('galen', was)
  t.mock.timers.tick(hpSafety - 1)
  assert.equal(withHolds(roomWith(hit)).actors[0].hp, 32)
  const before = told
  t.mock.timers.tick(100)
  assert.equal(withHolds(roomWith(hit)).actors[0].hp, 0, 'the dice never finished here (hidden tab, blocked bundle): it shows anyway')
  assert.ok(told > before, 'and the table is told to draw it')
  const later = hpHolds.holdForDice('galen', { sheet: vitalsOf(hit) })
  lost()
  assert.equal(withHolds(roomWith({ ...hit, hp: -1 } as Actor)).actors[0].hp, 0, 'the old release belongs to the hold that ran out')
  later()
  stop()
})

test('0.32.1 r4: the auto damage roll behind a damage event; none for HP changed by hand or applied from the DM queue', () => {
  const damage: Roll = { id: 'd1', name: 'Ghoul', label: 'Damage · Galen', formula: '2d6+4', faces: [4, 5], total: 13, modifier: 4, sourceId: 'ghoul', targetId: 'galen', applied: true, at: 5000 }
  const event = { actorId: 'galen', at: 5002 }
  assert.equal(autoDamageFor([damage], event, new Set())?.id, 'd1')
  assert.equal(autoDamageFor([damage], event, new Set(['d1'])), undefined, 'it waited in the DM queue: applied from there')
  assert.equal(autoDamageFor([{ ...damage, applied: false }], event, new Set()), undefined, 'not applied')
  assert.equal(autoDamageFor([damage], { actorId: 'ghoul', at: 5002 }, new Set()), undefined, 'another creature')
  assert.equal(autoDamageFor([damage], { actorId: 'galen', at: 9000 }, new Set()), undefined, 'a later change by hand')
  assert.equal(autoDamageFor([damage, { ...damage, id: 'd2', at: 5001 }], event, new Set())?.id, 'd2', 'the newest one before the event')
})

test('0.32.1 r4: a sheet saved while held keeps the real vitals, unless the user changed them', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  hpHolds.clear()
  const done = hpHolds.holdForDice('galen', was)
  const real = roomWith(hit)
  const shown = withHolds(real).actors[0]
  const { id: _id, ...sheet } = shown
  const out = unheldCommand({ type: 'sheet', actorId: 'galen', sheet: { ...sheet, speed: 25 } }, real).sheet as Record<string, unknown>
  assert.equal(out.hp, 0, 'HP as it really is, not the held 32')
  assert.equal(out.tempHp, 0)
  assert.equal(out.life, 'dying')
  assert.deepEqual(out.effects, [])
  assert.equal(out.speed, 25, 'the change the user made')
  const typed = unheldCommand({ type: 'sheet', actorId: 'galen', sheet: { ...sheet, hp: 5 } }, real).sheet as Record<string, unknown>
  assert.equal(typed.hp, 5, 'HP the user typed goes out as typed')
  const other = { type: 'roll', formula: '1d20' }
  assert.equal(unheldCommand(other, real), other)
  done()
  const after = { type: 'sheet', actorId: 'galen', sheet: { ...sheet } }
  assert.equal(unheldCommand(after, real), after, 'nothing held: as sent')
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
