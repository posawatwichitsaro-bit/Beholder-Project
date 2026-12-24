import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BarAction } from './types.ts'
import { blankSheet } from '../../../shared/model.ts'
import type { Actor, Scene } from '../../../shared/model.ts'
import { asksOptions, onlySlot } from './slotChoice.ts'
import { aimPick, maxTargets, pickWarnings, sendsOnPick, withOptions } from './aim.ts'
import type { Aim } from './aim.ts'

const def = (extra: Partial<BarAction>): BarAction => ({ id: 'x', name: 'X', source: 'spell', cost: ['action'], consumes: [], target: 'enemy', steps: [], warnings: [], ...extra })
const aim = (action: BarAction, picked: string[] = []): Aim => ({ actorId: 'me', def: action, options: {}, picked })
const missile = def({ id: 'spell:magic-missile', repeatTargets: true, maxTargets: 3,
  spell: { id: 'magic-missile', level: 1, castingTime: 'Action', range: '120 feet', duration: 'Instantaneous', concentration: false, ritual: false, description: '', beams: { base: 3, perSlot: 1 } } })

test('0.32: a dart spell takes one more dart per click, the same creature included, and counts the upcast slot', () => {
  let next = aim(withOptions(missile, { slotLevel: 3 }))
  assert.equal(maxTargets(next.def), 5)
  for (const id of ['goblin', 'goblin', 'orc', 'goblin']) next = aimPick(next, id)
  assert.deepEqual(next.picked, ['goblin', 'goblin', 'orc', 'goblin'])
  next = aimPick(aimPick(next, 'orc'), 'wolf')
  // All five placed: the oldest moves to the new click.
  assert.deepEqual(next.picked, ['goblin', 'orc', 'goblin', 'orc', 'wolf'])
  assert.equal(maxTargets(withOptions(missile, {})), 3)
  assert.equal(maxTargets(withOptions(missile, { ritual: true })), 3)
})

test('0.32: a several-target action toggles a creature; a one-target action swaps or clears it', () => {
  const bless = def({ target: 'ally', maxTargets: 3 })
  let next = aimPick(aimPick(aim(bless), 'a'), 'b')
  assert.deepEqual(next.picked, ['a', 'b'])
  next = aimPick(next, 'a')
  assert.deepEqual(next.picked, ['b'])
  const bolt = def({})
  assert.deepEqual(aimPick(aim(bolt, ['a']), 'b').picked, ['b'])
  assert.deepEqual(aimPick(aim(bolt, ['a']), 'a').picked, [])
  // An attack never picks its own creature.
  assert.deepEqual(aimPick(aim(bolt), 'me').picked, [])
})

test('one target is the whole choice: the click sends it, unless the pick itself brings a warning', () => {
  const creature = (id: string, kind: 'pc' | 'monster'): Actor => ({ ...blankSheet(), id, ownerId: 'x', name: id, kind })
  const me = creature('me', 'pc')
  const actors = [me, creature('near', 'monster'), creature('far', 'monster'), creature('friend', 'pc')]
  const scene = { id: 's', name: 'S', cell: 48, originX: 0, originY: 0, tokens: [
    { id: '1', actorId: 'me', x: 0, y: 0 }, { id: '2', actorId: 'near', x: 1, y: 0 }, { id: '3', actorId: 'far', x: 20, y: 0 }, { id: '4', actorId: 'friend', x: 0, y: 1 }] } as Scene
  const state = { actor: me, scene, actors }
  const sword = def({ source: 'weapon', range: { reach: 5 } })
  assert.equal(sendsOnPick(aim(sword, ['near']), state), true)
  assert.equal(sendsOnPick(aim(sword), state), false, 'nothing picked')
  assert.equal(sendsOnPick(aim(sword, ['far']), state), false, 'out of reach asks first')
  assert.match(pickWarnings(aim(sword, ['friend']), state).join(), /ฝ่ายเดียวกัน/)
  assert.equal(sendsOnPick(aim(sword, ['friend']), state), false)
  // A warning the button already showed does not ask again.
  const spent = def({ consumes: [{ kind: 'resource', name: 'Focus Points', amount: 1 }] })
  assert.equal(sendsOnPick(aim(spent, ['near']), state), true)
  // Several targets or darts still wait for the confirm; healing takes a friend or yourself.
  assert.equal(sendsOnPick(aim(def({ maxTargets: 3 }), ['near']), state), false)
  assert.equal(sendsOnPick(aim(missile, ['near']), state), false)
  const heal = def({ target: 'ally' })
  assert.equal(sendsOnPick(aim(heal, ['friend']), state), true)
  assert.equal(sendsOnPick(aim(heal, ['me']), state), true)
  assert.equal(sendsOnPick(aim(heal, ['near']), state), false)
})

test('the slot panel is skipped only when one kind of slot is left and nothing else is to choose', () => {
  const info = { ...missile.spell!, beams: undefined }
  const spell = (choices: { level: number; pact: boolean; left: number; max: number }[], extra: Partial<BarAction> = {}) => def({ spell: info, options: [{ key: 'slot', choices }], ...extra })
  const slot = (level: number, left: number, pact = false) => ({ level, pact, left, max: 4 })
  assert.deepEqual(onlySlot(spell([slot(1, 2)])), { slotLevel: 1 })
  assert.deepEqual(onlySlot(spell([slot(1, 2), slot(2, 0)])), { slotLevel: 1 })
  assert.deepEqual(onlySlot(spell([slot(3, 2, true)])), { slotLevel: 3, pact: true })
  for (const ask of [spell([slot(1, 2), slot(2, 1)]), spell([slot(1, 0), slot(2, 1)]), spell([slot(1, 0)])]) assert.equal(asksOptions(ask, true), true)
  assert.equal(asksOptions(spell([slot(1, 2)]), true), false)
  // Loop r6: a cast whose slot may be spent already never moves on to another slot by itself.
  assert.equal(asksOptions(spell([slot(1, 0), slot(1, 2, true)]), true, { level: 1, pact: false }), true)
  assert.equal(asksOptions(spell([slot(1, 2)]), true, { level: 1, pact: false }), false)
  const ritual = spell([slot(1, 2)], { spell: { ...info, ritual: true } })
  assert.equal(asksOptions(ritual, false), true, 'Ritual is a choice outside a fight')
  assert.equal(asksOptions(ritual, true), false)
  // Nothing to pick after it (Mage Armor on yourself, Shield): the panel stays, so one press never spends the slot. An area is still placed first.
  assert.equal(asksOptions(spell([slot(1, 2)], { target: 'self' }), true), true)
  assert.equal(asksOptions(spell([slot(1, 2)], { target: 'none' }), true), true)
  assert.equal(asksOptions(spell([slot(1, 2)], { target: 'none', spell: { ...info, area: { kind: 'circle', squares: 4, label: 'x' } } }), true), false)
  // Hold Person one slot up takes a second creature, so it goes back to picking and confirming.
  const hold = def({ maxTargets: 1, spell: { ...info, level: 2, targetPerSlot: true } })
  assert.equal(maxTargets(withOptions(hold, { slotLevel: 2 })), 1)
  assert.equal(maxTargets(withOptions(hold, { slotLevel: 4 })), 3)
})
