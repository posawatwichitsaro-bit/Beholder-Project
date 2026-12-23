import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blankSheet } from '../shared/model.ts'
import type { Actor, Member, Room } from '../shared/model.ts'
import { applyCommand, rememberSeen, snapshot } from './commands.ts'

const dm: Member = { id: 'dm', name: 'DM', role: 'dm' }
const mira: Member = { id: 'm', name: 'Mira', role: 'player' }

function table() {
  const lyra: Actor = { ...blankSheet(), id: 'lyra', ownerId: 'm', name: 'Lyra' }
  const bandit: Actor = { ...blankSheet('monster'), id: 'bandit', ownerId: 'dm', name: 'Bandit' }
  const room: Room = { id: 'r', name: 'R', invite: 'i', revision: 0, activeSceneId: 's', members: [dm, mira], templates: [], rolls: [], actors: [lyra, bandit],
    scenes: [{ id: 's', name: 'Road', cell: 48, originX: 0, originY: 0, tokens: [{ id: 't1', actorId: 'lyra', x: 0, y: 0 }],
      objects: [{ id: 'o1', kind: 'item', name: 'Lantern', description: '', width: 1, height: 1, x: 6, y: 0, item: { id: 'i1', name: 'Lantern, Hooded', description: '' } }] }] }
  const run = (who: Member, body: Record<string, unknown>) => applyCommand(room, who, { sceneId: 's', ...body })
  return { room, run }
}
// The stored room goes through JSON (jsonb reorders keys): check after a round trip too.
const roundTrip = (room: Room) => JSON.parse(JSON.stringify(room)) as Room

test('the DM layer: an ambush placed there never reaches players, not even in the turn order, until revealed', () => {
  const { room, run } = table()
  run(dm, { type: 'place', actorId: 'bandit', x: 3, y: 0, layer: 'dm' })
  assert.equal(room.scenes[0].tokens[1].layer, 'dm')
  run(dm, { type: 'combat', participants: ['lyra', 'bandit'] })
  const hidden = JSON.stringify(snapshot(roundTrip(room), mira))
  assert.ok(!hidden.includes('Bandit'), 'no name, token or turn-order entry for players')
  assert.equal(snapshot(room, mira).scenes[0].tokens.length, 1)
  assert.equal(snapshot(room, dm).scenes[0].tokens.length, 2, 'the DM sees it')
  // Reveal: one click moves it to the board.
  const bandit = room.scenes[0].tokens.find(token => token.actorId === 'bandit')!
  run(dm, { type: 'setLayer', tokenIds: [bandit.id], layer: 'board' })
  assert.equal(room.scenes[0].tokens[1].layer, undefined)
  assert.ok(JSON.stringify(snapshot(room, mira)).includes('Bandit'))
  assert.ok(room.log!.some(entry => entry.text === 'Bandit ปรากฏตัว'))
  assert.throws(() => run(mira, { type: 'setLayer', tokenIds: [bandit.id], layer: 'dm' }), /DM/)
  // A player's own creature moved to the DM layer: they still see it, others do not.
  run(dm, { type: 'setLayer', tokenIds: ['t1'], layer: 'dm' })
  assert.ok(snapshot(room, mira).scenes[0].tokens.some(token => token.actorId === 'lyra'))
})

test('hiding, locking and ordering layers; a hidden lantern lights nothing for players', () => {
  const { room, run } = table()
  run(dm, { type: 'layers', hidden: ['board'] })
  assert.equal(snapshot(room, mira).scenes[0].objects?.length ?? 0, 0, 'a hidden board layer: the lantern is gone for players')
  assert.equal(snapshot(room, mira).scenes[0].tokens.length, 1, 'own token still there')
  run(dm, { type: 'layers', hidden: [] })
  // The background is locked from the start: nothing on it moves, the DM included.
  run(dm, { type: 'setLayer', objectIds: ['o1'], layer: 'background' })
  assert.throws(() => run(dm, { type: 'moveObject', objectId: 'o1', x: 2, y: 2 }), /ล็อก/)
  run(dm, { type: 'layers', locked: [] })
  run(dm, { type: 'moveObject', objectId: 'o1', x: 7, y: 0 })
  run(dm, { type: 'layers', locked: ['board'], backgroundAbove: true })
  assert.throws(() => run(mira, { type: 'move', tokenId: 't1', x: 1, y: 0 }), /ล็อก/)
  assert.deepEqual(room.scenes[0].layers, { hidden: [], locked: ['board'], backgroundAbove: true })
  assert.throws(() => run(mira, { type: 'layers', hidden: ['board'] }), /DM/)
  // Vision on in a cave: a bandit carrying a lit torch lights the squares around it for Lyra...
  run(dm, { type: 'layers', locked: [] })
  run(dm, { type: 'visionSettings', enabled: true, ambient: 'cave' })
  const bandit = room.actors.find(actor => actor.id === 'bandit')!
  bandit.inventory = [{ id: 'torch', name: 'Torch', description: '', ref: 'srd-5.2.1:equipment:torch', lit: true }]
  run(dm, { type: 'place', actorId: 'bandit', x: 6, y: 3 })
  const seen = () => { room.scenes[0].vision!.explored = {}; rememberSeen(room); return new Set(room.scenes[0].vision?.explored?.m ?? []) }
  assert.ok(seen().has('6,3'), 'the torch lights its own square')
  // ...but not once the bandit hides on the DM layer.
  run(dm, { type: 'setLayer', tokenIds: [room.scenes[0].tokens.find(token => token.actorId === 'bandit')!.id], layer: 'dm' })
  assert.ok(!seen().has('6,3'), 'a hidden torch gives players no light')
})

test('older pages of the roll history hide the same names as the first', () => {
  const { room, run } = table()
  run(dm, { type: 'place', actorId: 'bandit', x: 3, y: 0, layer: 'dm' })
  const roll = { name: 'DM', formula: '1d20', faces: [9], modifier: 0, total: 9 }
  room.rolls = Array.from({ length: 60 }, (_, index) => ({ ...roll, id: 'roll' + index, label: 'Shortsword · Bandit' }))
  const player = snapshot(roundTrip(room), mira, true)
  assert.equal(player.rolls.length, 60)
  assert.ok(player.rolls.every(entry => !entry.label.includes('Bandit')))
  assert.equal(snapshot(room, mira).rolls.length, 40, 'a normal snapshot keeps the last 40')
  assert.ok(snapshot(room, dm, true).rolls[0].label.includes('Bandit'))
})
