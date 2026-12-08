import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BarAction } from './types.ts'
import { aimPick, maxTargets, withOptions } from './aim.ts'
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
