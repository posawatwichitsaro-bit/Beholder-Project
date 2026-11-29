import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blankSheet } from '../shared/model.ts'
import type { Member, Room } from '../shared/model.ts'
import { applyCommand } from './commands.ts'

const dm: Member = { id: 'dm', name: 'DM', role: 'dm' }
const mira: Member = { id: 'm', name: 'Mira', role: 'player' }

test('0.22: resize, rotate and mirror tokens and objects (the look only), with the usual rights and one undo each', () => {
  const room: Room = { id: 'r', name: 'R', invite: 'i', revision: 0, activeSceneId: 's', members: [dm, mira], templates: [], rolls: [],
    actors: [{ ...blankSheet(), id: 'lyra', ownerId: 'm', name: 'Lyra' }, { ...blankSheet('monster'), id: 'ogre', ownerId: 'dm', name: 'Ogre', size: 'Large' }],
    scenes: [{ id: 's', name: 'S', cell: 48, originX: 0, originY: 0,
      tokens: [{ id: 't1', actorId: 'lyra', x: 0, y: 0 }, { id: 't2', actorId: 'ogre', x: 3, y: 0 }],
      objects: [{ id: 'o1', kind: 'item', name: 'Crate', description: '', width: 1, height: 1, x: 6, y: 6 },
        { id: 'o2', kind: 'item', name: 'Rope', description: '', width: 1, height: 1, x: 8, y: 6, temp: true }] }] }
  const run = (who: Member, body: Record<string, unknown>) => applyCommand(room, who, { sceneId: 's', ...body })
  const token = (id: string) => room.scenes[0].tokens.find(item => item.id === id)!
  const object = (id: string) => room.scenes[0].objects!.find(item => item.id === id)!

  // Mira makes Lyra 6 ft, turns her 45° (her lantern follows) and mirrors her.
  run(mira, { type: 'transform', tokenId: 't1', size: 6 })
  run(mira, { type: 'transform', tokenId: 't1', rotation: 405 })
  run(mira, { type: 'transform', tokenId: 't1', flip: true })
  assert.deepEqual([token('t1').size, token('t1').rotation, token('t1').facing, token('t1').flip], [6, 45, 45, true])
  assert.equal(room.actors[0].size, 'Medium', 'the sheet Size (rules) is untouched')
  assert.throws(() => run(mira, { type: 'transform', tokenId: 't2', size: 30 }))
  assert.throws(() => run(mira, { type: 'transform', tokenId: 't1', size: 61 }), /ช่วง/)
  run(mira, { type: 'undo' })
  assert.equal(token('t1').flip, undefined, 'one undo takes back one change')
  run(mira, { type: 'transform', tokenId: 't1', reset: true })
  assert.deepEqual([token('t1').size, token('t1').rotation], [undefined, undefined])

  // Objects: the DM stretches the crate to 6 × 10 ft from its top edge; anyone may turn the temp rope.
  run(dm, { type: 'transform', objectId: 'o1', widthFeet: 6, heightFeet: 10, x: 6, y: 5 })
  assert.deepEqual([object('o1').width, object('o1').height, object('o1').y], [1.2, 2, 5])
  assert.throws(() => run(mira, { type: 'transform', objectId: 'o1', rotation: 90 }), /DM/)
  run(mira, { type: 'transform', objectId: 'o2', rotation: 90 })
  assert.equal(object('o2').rotation, 90)
  // Nothing on a locked layer changes.
  run(dm, { type: 'setLayer', objectIds: ['o1'], layer: 'background' })
  assert.throws(() => run(dm, { type: 'transform', objectId: 'o1', rotation: 30 }), /ล็อก/)
})
