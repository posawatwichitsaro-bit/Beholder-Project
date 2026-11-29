import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blankSheet } from '../shared/model.ts'
import type { Member, Room } from '../shared/model.ts'
import { applyCommand } from './commands.ts'

test('0.23 saved formulas live on the sheet: owner or DM, formulas the dice can roll, at most 20', () => {
  const dm: Member = { id: 'dm', name: 'DM', role: 'dm' }
  const mira: Member = { id: 'm', name: 'Mira', role: 'player' }
  const room: Room = { id: 'r', name: 'R', invite: 'i', revision: 0, members: [dm, mira], templates: [], rolls: [], scenes: [],
    actors: [{ ...blankSheet(), id: 'nim', ownerId: 'm', name: 'Nim' }, { ...blankSheet('monster'), id: 'ogre', ownerId: 'dm', name: 'Ogre' }] }
  const run = (who: Member, body: Record<string, unknown>) => applyCommand(room, who, body)
  run(mira, { type: 'savedRolls', actorId: 'nim', savedRolls: [{ name: 'Sneak Attack', formula: '3d6' }, { name: 'Dagger + Sneak', formula: '1d4 + 3d6 + 3' }] })
  assert.deepEqual(room.actors[0].savedRolls, [{ name: 'Sneak Attack', formula: '3d6' }, { name: 'Dagger + Sneak', formula: '1d4+3d6+3' }])
  assert.throws(() => run(mira, { type: 'savedRolls', actorId: 'nim', savedRolls: [{ name: 'Bad', formula: 'lots of dice' }] }), /สูตรเต๋า/)
  assert.throws(() => run(mira, { type: 'savedRolls', actorId: 'ogre', savedRolls: [] }))
  assert.throws(() => run(mira, { type: 'savedRolls', actorId: 'nim', savedRolls: Array.from({ length: 21 }, () => ({ name: 'x', formula: 'd6' })) }), /20/)
  // Rolling a saved formula is an ordinary named roll.
  run(mira, { type: 'roll', formula: '3d6', label: 'Sneak Attack · Nim' })
  assert.equal(room.rolls.at(-1)!.label, 'Sneak Attack · Nim')
  run(mira, { type: 'savedRolls', actorId: 'nim', savedRolls: [] })
  assert.equal(room.actors[0].savedRolls, undefined)
})
