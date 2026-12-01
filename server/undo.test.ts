import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blankSheet } from '../shared/model.ts'
import type { Actor, Member, Room } from '../shared/model.ts'
import { applyCommand } from './commands.ts'

function table() {
  const dm: Member = { id: 'dm', name: 'DM', role: 'dm' }
  const mira: Member = { id: 'm', name: 'Mira', role: 'player' }
  const hero: Actor = { ...blankSheet(), id: 'hero', ownerId: 'm', name: 'Hero', hp: 20, maxHp: 20, slots: 'L1 2/2', spellAttack: 50,
    inventory: [{ id: 'rope', name: 'Rope', description: '' }] }
  const goblin: Actor = { ...blankSheet('monster'), id: 'gob', ownerId: 'dm', name: 'Goblin', hp: 7, maxHp: 7, ac: 1, attack: 50, damage: '1d4' }
  const room: Room = {
    id: 'r', name: 'R', invite: 'i', revision: 0, activeSceneId: 's', members: [dm, mira], templates: [], rolls: [], actors: [hero, goblin],
    settings: { autoDamage: true },
    scenes: [{ id: 's', name: 'Hall', cell: 48, originX: 0, originY: 0,
      tokens: [{ id: 't1', actorId: 'hero', x: 0, y: 0, role: 'character' }, { id: 't2', actorId: 'gob', x: 1, y: 0 }] }]
  }
  const run = (who: Member, body: Record<string, unknown>) => applyCommand(room, who, { sceneId: 's', ...body })
  return { dm, mira, hero, goblin, room, run }
}

test('a step someone else built on is dropped with a message, and the next undo goes one step further back', () => {
  const { dm, mira, room, run } = table()
  run(mira, { type: 'move', tokenId: 't1', x: 0, y: 3 })
  run(mira, { type: 'move', tokenId: 't1', x: 0, y: 5 })
  run(dm, { type: 'move', tokenId: 't1', x: 4, y: 4 })
  const blocked = run(mira, { type: 'undo' }) as { notice: string }
  assert.match(blocked.notice, /ย้อนการเดินไม่ได้ เพราะมีคนแก้ต่อแล้ว/)
  assert.deepEqual([room.scenes[0].tokens[0].x, room.scenes[0].tokens[0].y], [4, 4], "the DM's move is kept")
  assert.match((run(mira, { type: 'undo' }) as { notice: string }).notice, /ไม่ได้/, 'the older move is blocked too (same token)')
  assert.throws(() => run(mira, { type: 'undo' }), /ไม่มีอะไรให้ย้อน/)
})

test("a player's dice stand: undoing a spell attack gives back the slot, not the damage or the roll", () => {
  const { mira, hero, goblin, room, run } = table()
  run(mira, { type: 'sheetRoll', rollType: 'spellAttack', actorId: 'hero', targetId: 'gob', slotLevel: 1, formula: '1d4' })
  assert.equal(hero.slots, 'L1 1/2')
  const hp = goblin.hp
  const rolls = room.rolls.length
  run(mira, { type: 'undo' })
  assert.equal(hero.slots, 'L1 2/2', 'the slot comes back')
  assert.equal(goblin.hp, hp, 'the damage the roll did stays')
  assert.equal(room.rolls.length, rolls)
  assert.ok(!room.rolls.some(roll => roll.undone))
})

test('the DM can take back their own roll: it stays in the log marked undone, and the HP comes back', () => {
  const { dm, hero, room, run } = table()
  // A natural 1 always misses: attack until it lands.
  for (let tries = 0; tries < 50 && hero.hp === 20; tries++) run(dm, { type: 'sheetRoll', rollType: 'attack', actorId: 'gob', targetId: 'hero' })
  assert.ok(hero.hp < 20, 'the hit landed (auto damage)')
  run(dm, { type: 'undo' })
  assert.equal(hero.hp, 20)
  assert.ok(room.rolls.slice(-2).every(roll => roll.undone), 'both the attack and its damage roll are struck through')
})

test('undo covers inventory, removed tokens and walls; a new round or another scene clears everyone', () => {
  const { dm, mira, hero, room, run } = table()
  run(mira, { type: 'inventoryRemove', actorId: 'hero', itemId: 'rope' })
  run(mira, { type: 'undo' })
  assert.deepEqual(hero.inventory!.map(item => item.name), ['Rope'])
  run(dm, { type: 'removeToken', tokenId: 't2' })
  assert.equal(room.scenes[0].tokens.length, 1)
  run(dm, { type: 'undo' })
  assert.deepEqual(room.scenes[0].tokens.map(token => token.id).sort(), ['t1', 't2'])
  run(dm, { type: 'walls', add: [{ a: { x: 0, y: 0 }, b: { x: 3, y: 0 } }] })
  run(dm, { type: 'undo' })
  assert.equal(room.scenes[0].vision!.walls!.length, 0)
  run(mira, { type: 'move', tokenId: 't1', x: 2, y: 0 })
  run(dm, { type: 'combat', participants: ['hero', 'gob'] })
  run(dm, { type: 'next' }); run(dm, { type: 'next' })
  assert.equal(room.undoSteps, undefined, 'round 2 started: everyone starts fresh')
  run(mira, { type: 'move', tokenId: 't1', x: 3, y: 0 })
  applyCommand(room, dm, { type: 'scene', name: 'Yard', cell: 48, originX: 0, originY: 0 })
  const yard = room.scenes.find(scene => scene.name === 'Yard')!
  run(dm, { type: 'activate', sceneId: yard.id })
  assert.equal(room.undoSteps, undefined, 'the table moved to another scene')
})

test('a step survives the room being saved and loaded (jsonb reorders keys)', () => {
  const { mira, room, run } = table()
  run(mira, { type: 'move', tokenId: 't1', x: 0, y: 3 })
  // Simulate a save + load with keys in a different order, as PostgreSQL jsonb does.
  const shuffle = (value: unknown): unknown => Array.isArray(value) ? value.map(shuffle)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, shuffle(item)])) : value
  const reloaded = shuffle(JSON.parse(JSON.stringify(room))) as Room
  Object.assign(room, reloaded)
  assert.deepEqual(applyCommand(room, mira, { sceneId: 's', type: 'undo' }), { notice: 'ย้อนการเดินแล้ว' })
  assert.equal(room.scenes[0].tokens.find(token => token.id === 't1')!.y, 0)
})

test('redo (0.13): puts back your own last undo, step by step; doing something else clears it; DM rolls come back un-struck', async () => {
  const { snapshot } = await import('./commands.ts')
  const { dm, mira, goblin, room, run } = table()
  const at = () => [room.scenes[0].tokens[0].x, room.scenes[0].tokens[0].y]
  run(mira, { type: 'move', tokenId: 't1', x: 0, y: 3 })
  run(mira, { type: 'move', tokenId: 't1', x: 0, y: 5 })
  run(mira, { type: 'undo' })
  run(mira, { type: 'undo' })
  assert.deepEqual(at(), [0, 0])
  assert.equal((snapshot(room, mira) as unknown as { redoSteps?: unknown }).redoSteps, undefined, 'never sent to the table')
  assert.throws(() => run(dm, { type: 'redo' }), /ไม่มีอะไรให้ทำซ้ำ/, 'each member redoes only their own')
  assert.match((run(mira, { type: 'redo' }) as { notice: string }).notice, /ทำซ้ำการเดินแล้ว/)
  assert.deepEqual(at(), [0, 3])
  run(mira, { type: 'redo' })
  assert.deepEqual(at(), [0, 5])
  assert.throws(() => run(mira, { type: 'redo' }), /ไม่มีอะไรให้ทำซ้ำ/)
  // Redone steps can be undone again.
  run(mira, { type: 'undo' })
  assert.deepEqual(at(), [0, 3])
  // A new action clears the redo list.
  run(mira, { type: 'move', tokenId: 't1', x: 2, y: 2 })
  assert.throws(() => run(mira, { type: 'redo' }), /ไม่มีอะไรให้ทำซ้ำ/)
  // Someone else changed it since: redo is refused, not forced.
  run(mira, { type: 'undo' })
  run(dm, { type: 'move', tokenId: 't1', x: 6, y: 6 })
  assert.match((run(mira, { type: 'redo' }) as { notice: string }).notice, /ไม่ได้/)
  assert.deepEqual(at(), [6, 6])
  // The DM's damage roll: undo strikes it and returns the HP; redo takes the HP again and clears the strike.
  run(dm, { type: 'adjustHp', actorId: 'gob', mode: 'damage', amount: 3 })
  run(dm, { type: 'sheetRoll', rollType: 'attack', actorId: 'gob', targetId: 'hero' })
  const hit = room.rolls.at(-1)!
  run(dm, { type: 'undo' })
  assert.equal(room.rolls.find(roll => roll.id === hit.id)!.undone, true)
  run(dm, { type: 'redo' })
  assert.equal(room.rolls.find(roll => roll.id === hit.id)!.undone, undefined)
  assert.equal(goblin.hp, 4)
})

test('0.27: a saved step on a Temp creature replays only while its member still controls it (pre-0.27 history included)', () => {
  const { mira, room, run } = table()
  const wolf: Actor = { ...blankSheet('monster'), id: 'wolf', ownerId: '', temp: true, placedBy: 'm', name: 'Wolf' }
  room.actors.push(wolf)
  room.scenes[0].tokens.push({ id: 't3', actorId: 'wolf', x: 5, y: 5 })
  // The placer moves and undoes freely.
  run(mira, { type: 'move', tokenId: 't3', x: 6, y: 5 })
  run(mira, { type: 'undo' })
  assert.deepEqual([room.scenes[0].tokens[2].x, room.scenes[0].tokens[2].y], [5, 5])
  run(mira, { type: 'redo' })
  assert.equal(room.scenes[0].tokens[2].x, 6)
  // History saved before 0.27 (the Wolf then had no placedBy, so it is now the DM's): Mira's step no longer replays,
  // also after the room goes through storage (jsonb reorders keys).
  run(mira, { type: 'move', tokenId: 't3', x: 7, y: 5 })
  delete wolf.placedBy
  const saved: Room = JSON.parse(JSON.stringify(room, (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).reverse()) : value))
  const result = applyCommand(saved, mira, { sceneId: 's', type: 'undo' }) as { notice: string }
  assert.match(result.notice, /ไม่ได้/)
  assert.equal(saved.scenes[0].tokens.find(token => token.id === 't3')!.x, 7, 'the Wolf stays where it is')
  // Her own character still undoes as before.
  applyCommand(saved, mira, { sceneId: 's', type: 'move', tokenId: 't1', x: 0, y: 2 })
  applyCommand(saved, mira, { sceneId: 's', type: 'undo' })
  assert.equal(saved.scenes[0].tokens[0].y, 0)
})

test('0.27: combat history (ended turns, Action uses, feet moved) on a Temp creature replays only for whoever controls it now', () => {
  const { dm, mira, room, run } = table()
  const wolf: Actor = { ...blankSheet('monster'), id: 'wolf', ownerId: '', temp: true, placedBy: 'm', name: 'Wolf', speed: 40 }
  room.actors.push(wolf)
  room.scenes[0].tokens.push({ id: 't3', actorId: 'wolf', x: 5, y: 5 })
  run(dm, { type: 'combat', participants: ['wolf', 'hero', 'gob'] })
  const combat = room.scenes[0].combat!
  // The Wolf goes first, so ending its turn never starts a new round (which clears everyone's history).
  combat.order.sort((a, b) => (a.actorId === 'wolf' ? -1 : 0) - (b.actorId === 'wolf' ? -1 : 0))
  combat.turn = 0
  const wolfTurn = combat.turn
  // While Mira runs the Wolf her combat steps undo normally.
  run(mira, { type: 'move', tokenId: 't3', x: 6, y: 5 })
  run(mira, { type: 'undo' })
  assert.equal(room.scenes[0].tokens[2].x, 5)
  run(mira, { type: 'endTurn', actorId: 'wolf' })
  run(mira, { type: 'undo' })
  // (undo puts back a fresh combat object, so read it again)
  assert.equal(room.scenes[0].combat!.turn, wolfTurn, 'her End Turn on the Wolf undoes')
  // A step saved while the Wolf was shared, replayed after it became the DM's (pre-0.27 history), stays put.
  run(mira, { type: 'move', tokenId: 't3', x: 7, y: 5 })
  run(mira, { type: 'endTurn', actorId: 'wolf' })
  assert.notEqual(room.scenes[0].combat!.turn, wolfTurn)
  delete wolf.placedBy
  const saved: Room = JSON.parse(JSON.stringify(room, (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).reverse()) : value))
  const turn = saved.scenes[0].combat!.turn
  assert.match((applyCommand(saved, mira, { sceneId: 's', type: 'undo' }) as { notice: string }).notice, /ไม่ได้/)
  assert.equal(saved.scenes[0].combat!.turn, turn, 'the ended turn is not handed back')
  assert.match((applyCommand(saved, mira, { sceneId: 's', type: 'undo' }) as { notice: string }).notice, /ไม่ได้/)
  assert.equal(saved.scenes[0].tokens.find(token => token.id === 't3')!.x, 7, 'the move is not taken back')
  // Unrelated history is untouched: Mira's own character and the DM still undo.
  applyCommand(saved, mira, { sceneId: 's', type: 'move', tokenId: 't1', x: 0, y: 2 })
  applyCommand(saved, mira, { sceneId: 's', type: 'undo' })
  assert.equal(saved.scenes[0].tokens[0].y, 0)
  applyCommand(saved, dm, { sceneId: 's', type: 'move', tokenId: 't3', x: 9, y: 9 })
  applyCommand(saved, dm, { sceneId: 's', type: 'undo' })
  assert.equal(saved.scenes[0].tokens.find(token => token.id === 't3')!.x, 7)
})

test('0.27 (review): ending a turn undoes and redoes by whose turn it ended, even when a DM Temp creature is next', () => {
  const { dm, mira, room, run } = table()
  const fox: Actor = { ...blankSheet('monster'), id: 'fox', ownerId: '', temp: true, placedBy: 'm', name: 'Fox' }
  const bat: Actor = { ...blankSheet('monster'), id: 'bat', ownerId: '', temp: true, placedBy: 'dm', name: 'Bat' }
  room.actors.push(fox, bat)
  room.scenes[0].tokens.push({ id: 't3', actorId: 'fox', x: 5, y: 5 }, { id: 't4', actorId: 'bat', x: 6, y: 6 })
  run(dm, { type: 'combat', participants: ['hero', 'bat', 'fox', 'gob'] })
  const order = (...ids: string[]) => {
    const combat = room.scenes[0].combat!
    combat.order.sort((a, b) => ids.indexOf(a.actorId) - ids.indexOf(b.actorId))
    combat.turn = 0
  }
  const turn = () => room.scenes[0].combat!.turn
  // Her own character ends its turn; the DM's Temp Bat is next. Undo and redo both work.
  order('hero', 'bat', 'fox', 'gob')
  run(mira, { type: 'endTurn', actorId: 'hero' })
  assert.equal(turn(), 1)
  run(mira, { type: 'undo' })
  assert.equal(turn(), 0, 'undo hands Hero the turn back')
  run(mira, { type: 'redo' })
  assert.equal(turn(), 1, 'redo ends it again')
  // Her own Temp Fox ends its turn; the Bat is next. Undo and redo both work.
  order('fox', 'bat', 'hero', 'gob')
  run(mira, { type: 'endTurn', actorId: 'fox' })
  run(mira, { type: 'undo' })
  assert.equal(turn(), 0)
  run(mira, { type: 'redo' })
  assert.equal(turn(), 1)
  // Advancing never hands her the Bat: she cannot end the Bat's turn, and a Bat step is never hers to replay.
  assert.throws(() => run(mira, { type: 'endTurn', actorId: 'bat' }), /เทิร์น/)
})

test('0.27 (review): steps saved without `ended` still undo and redo by whose turn it ended; a legacy Temp turn stays the DM\'s', () => {
  const { dm, mira, room, run } = table()
  const fox: Actor = { ...blankSheet('monster'), id: 'fox', ownerId: '', temp: true, placedBy: 'm', name: 'Fox' }
  const bat: Actor = { ...blankSheet('monster'), id: 'bat', ownerId: '', temp: true, placedBy: 'dm', name: 'Bat' }
  room.actors.push(fox, bat)
  room.scenes[0].tokens.push({ id: 't3', actorId: 'fox', x: 5, y: 5 }, { id: 't4', actorId: 'bat', x: 6, y: 6 })
  run(dm, { type: 'combat', participants: ['hero', 'bat', 'fox', 'gob'] })
  const order = (...ids: string[]) => {
    const combat = room.scenes[0].combat!
    combat.order.sort((a, b) => ids.indexOf(a.actorId) - ids.indexOf(b.actorId))
    combat.turn = 0
  }
  const turn = () => room.scenes[0].combat!.turn
  // Pre-0.27 history: no `ended` on any saved step (and the room went through storage).
  const legacy = () => {
    for (const list of [room.undoSteps, room.redoSteps]) for (const steps of Object.values(list ?? {})) for (const step of steps) delete step.ended
    const saved = JSON.parse(JSON.stringify(room)) as Room
    Object.assign(room, saved)
  }
  order('hero', 'bat', 'fox', 'gob')
  // A legacy undo step on her character's End Turn (DM Temp Bat next): undo, then redo.
  run(mira, { type: 'endTurn', actorId: 'hero' })
  legacy()
  run(mira, { type: 'undo' })
  assert.equal(turn(), 0, 'legacy undo works')
  legacy()
  run(mira, { type: 'redo' })
  assert.equal(turn(), 1, 'a saved legacy redo works')
  // A redo created by undoing a legacy step works too.
  legacy()
  run(mira, { type: 'undo' })
  run(mira, { type: 'redo' })
  assert.equal(turn(), 1)
  // Her Fox, now a legacy Temp (DM only): its ended turn is not hers to undo or redo.
  order('fox', 'bat', 'hero', 'gob')
  run(mira, { type: 'endTurn', actorId: 'fox' })
  // (legacy() swapped in stored copies, so find the Fox again)
  delete room.actors.find(actor => actor.id === 'fox')!.placedBy
  legacy()
  assert.match((run(mira, { type: 'undo' }) as { notice: string }).notice, /ไม่ได้/)
  assert.equal(turn(), 1, 'the Fox does not get its turn back')
})
