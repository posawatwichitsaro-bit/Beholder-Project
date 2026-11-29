import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blankSheet } from '../shared/model.ts'
import type { Actor, Member, Room } from '../shared/model.ts'
import { acOf, acSources } from '../shared/effects.ts'
import { applyCommand, snapshot } from './commands.ts'

const dm: Member = { id: 'dm', name: 'DM', role: 'dm' }
const mira: Member = { id: 'm', name: 'Mira', role: 'player' }

function table() {
  const hero: Actor = { ...blankSheet(), id: 'hero', ownerId: 'm', name: 'Hero', classLevel: 'Wizard 5', hp: 30, maxHp: 30, ac: 12, slots: 'L1 3/3',
    spellbook: [{ id: 'srd-5.2.1:spell:shield', prepared: true }, { id: 'srd-5.2.1:spell:shield-of-faith', prepared: true }] }
  const goblin = (id: string, hp = 20): Actor => ({ ...blankSheet('monster'), id, ownerId: 'dm', name: id, hp, maxHp: hp, ac: 15 })
  const barb: Actor = { ...goblin('barb'), effects: [{ id: 'r', condition: 'Raging' }] }
  const room: Room = { id: 'r', name: 'R', invite: 'i', revision: 0, activeSceneId: 's', members: [dm, mira], templates: [], rolls: [],
    actors: [hero, goblin('g1'), goblin('g2'), barb],
    scenes: [{ id: 's', name: 'S', cell: 48, originX: 0, originY: 0,
      tokens: [{ id: 't1', actorId: 'hero', x: 0, y: 0 }, { id: 't2', actorId: 'g1', x: 2, y: 0 }, { id: 't3', actorId: 'g2', x: 3, y: 0 }, { id: 't4', actorId: 'barb', x: 4, y: 0 }],
      combat: { round: 1, turn: 0, order: [{ actorId: 'hero', initiative: 20 }, { actorId: 'g1', initiative: 10 }, { actorId: 'g2', initiative: 5 }] } }] }
  const run = (who: Member, body: Record<string, unknown>) => applyCommand(room, who, { sceneId: 's', ...body })
  const actor = (id: string) => room.actors.find(item => item.id === id)!
  return { room, run, actor }
}

test('ongoing damage is rolled and taken at the start of the creature\'s own turn, each effect on its own', () => {
  const { room, run, actor } = table()
  run(dm, { type: 'addEffect', targetIds: ['g1'], condition: 'Bleeding', damage: { formula: '3', kind: 'slashing', at: 'start' } })
  run(dm, { type: 'addEffect', targetIds: ['g1'], condition: 'Burning', damage: { formula: '2', kind: 'fire', at: 'start' } })
  assert.throws(() => run(dm, { type: 'addEffect', targetIds: ['g1'], condition: 'Bad', damage: { formula: 'lots', kind: 'fire', at: 'start' } }), /สูตรเต๋า/)
  assert.equal(actor('g1').hp, 20)
  run(dm, { type: 'next' })
  assert.equal(actor('g1').hp, 15, 'Bleeding 3 and Burning 2 at the start of its turn')
  assert.equal(actor('g2').hp, 20)
  assert.ok(room.log!.some(entry => /g1 เสีย 3 HP \(ฟัน\) จาก Bleeding/.test(entry.text)))
  // The DM takes it back with undo (same round).
  run(dm, { type: 'undo' })
  assert.equal(actor('g1').hp, 20)
})

test('group HP: one amount for every picked creature, Resistance each, one undo; DM only', () => {
  const { run, actor } = table()
  run(dm, { type: 'groupHp', actorIds: ['g1', 'g2', 'barb'], mode: 'damage', amount: 8, damageKind: 'slashing' })
  assert.deepEqual(['g1', 'g2', 'barb'].map(id => actor(id).hp), [12, 12, 16], 'the raging one halves slashing')
  run(dm, { type: 'groupHp', actorIds: ['g1', 'g2'], mode: 'heal', amount: 5 })
  assert.deepEqual(['g1', 'g2'].map(id => actor(id).hp), [17, 17])
  run(dm, { type: 'undo' })
  run(dm, { type: 'undo' })
  assert.deepEqual(['g1', 'g2', 'barb'].map(id => actor(id).hp), [20, 20, 20])
  assert.throws(() => run(mira, { type: 'groupHp', actorIds: ['g1'], mode: 'damage', amount: 1 }), /DM/)
})

test('temporary AC: Shield +5 until the caster\'s next turn, Shield of Faith +2 on Concentration, owners change only their own, monster AC stays hidden', () => {
  const { room, run, actor } = table()
  run(mira, { type: 'cast', actorId: 'hero', spellId: 'srd-5.2.1:spell:shield', slotLevel: 1 })
  assert.equal(acOf(actor('hero')), 17)
  assert.equal(acSources(actor('hero')), '12 · Shield +5')
  run(mira, { type: 'cast', actorId: 'hero', spellId: 'srd-5.2.1:spell:shield-of-faith', slotLevel: 1 })
  assert.equal(acOf(actor('hero')), 19)
  // The hero's next turn: Shield ends, Shield of Faith stays.
  run(dm, { type: 'next' })
  run(dm, { type: 'next' })
  run(dm, { type: 'next' })
  assert.equal(acOf(actor('hero')), 14)
  // A hand-made AC change: the owner on their own creature; never on a monster.
  run(mira, { type: 'addEffect', targetIds: ['hero'], condition: 'AC', ac: -2, sourceLabel: 'Cover broke' })
  assert.equal(acOf(actor('hero')), 12)
  assert.throws(() => run(mira, { type: 'addEffect', targetIds: ['g1'], condition: 'AC', ac: 2 }))
  run(dm, { type: 'addEffect', targetIds: ['g1'], condition: 'AC', ac: 2, sourceLabel: 'Shield' })
  // Mira sees the hero's AC and its sources, but nothing of the goblin's AC.
  const view = snapshot(room, mira)
  assert.equal(view.publicActors.find(item => item.id === 'hero')!.ac, 12)
  const goblin = view.publicActors.find(item => item.id === 'g1')!
  assert.equal(goblin.ac, undefined)
  assert.ok(goblin.effects!.every(effect => effect.ac === undefined))
  assert.equal(snapshot(room, dm).publicActors.find(item => item.id === 'g1')!.ac, 15)
})
