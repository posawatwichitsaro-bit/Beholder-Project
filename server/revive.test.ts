import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blankSheet, nextLivingTurn } from '../shared/model.ts'
import type { Sheet } from '../shared/model.ts'
import { harm, heal } from './rules.ts'

test('0.18: a DM heal brings the dead back at once; other healing still cannot', () => {
  const goblin: Sheet = { ...blankSheet('monster'), name: 'Goblin', hp: 7, maxHp: 7 }
  harm(goblin, 10)
  assert.equal(goblin.life, 'dead')
  assert.throws(() => heal(goblin, 5), /เสียชีวิตแล้ว/, 'a cure wounds spell does not raise the dead')
  heal(goblin, 5, true)
  assert.equal(goblin.life, 'active')
  assert.equal(goblin.hp, 5)

  const hero: Sheet = { ...blankSheet(), name: 'Mira', hp: 3, maxHp: 20 }
  harm(hero, 3); harm(hero, 1); harm(hero, 1); harm(hero, 1)
  assert.equal(hero.life, 'dead', 'three failed death saves')
  heal(hero, 40, true)
  assert.deepEqual([hero.life, hero.hp, hero.successes, hero.failures], ['active', 20, 0, 0], 'capped at max HP, saves cleared')

  // Back in the fight: the turn order no longer skips them.
  const combat = { order: [{ actorId: 'a', initiative: 20 }, { actorId: 'b', initiative: 10 }], turn: 0, round: 1 } as never
  const dead = new Set<string>()
  assert.equal(nextLivingTurn(combat, id => dead.has(id))?.turn, 1)
})
