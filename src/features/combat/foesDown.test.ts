import assert from 'node:assert/strict'
import { test } from 'node:test'
import { foesDown } from './foesDown.ts'

const creature = (id: string, kind: 'pc' | 'monster', hp: number, placedBy?: string) => ({ id, kind, hp, ...(placedBy ? { placedBy } : {}) })
const fight = (...ids: string[]) => ({ order: ids.map(actorId => ({ actorId, initiative: 10 })) })

test('the DM is offered the end of a fight only once every foe in it is down', () => {
  const hero = creature('hero', 'pc', 9)
  assert.equal(foesDown(fight('hero', 'a', 'b'), [hero, creature('a', 'monster', 0), creature('b', 'monster', 1)], 'dm'), false)
  assert.equal(foesDown(fight('hero', 'a', 'b'), [hero, creature('a', 'monster', 0), creature('b', 'monster', 0)], 'dm'), true)
  // A foe beside the fight does not hold it open; a fight without foes is not won.
  assert.equal(foesDown(fight('hero', 'a'), [hero, creature('a', 'monster', 0), creature('b', 'monster', 5)], 'dm'), true)
  assert.equal(foesDown(fight('hero'), [hero, creature('b', 'monster', 0)], 'dm'), false)
})

test("a player's summon is no foe, a Temp monster the DM placed is", () => {
  const dead = creature('a', 'monster', 0)
  assert.equal(foesDown(fight('a', 'wolf'), [dead, creature('wolf', 'monster', 11, 'ann')], 'dm'), true)
  assert.equal(foesDown(fight('wolf'), [creature('wolf', 'monster', 0, 'ann')], 'dm'), false)
  assert.equal(foesDown(fight('a', 'copy'), [dead, creature('copy', 'monster', 11, 'dm')], 'dm'), false)
})

test('a standing ally counts by its kind: one the DM runs as a character does not hold the fight open, one run as a monster does', () => {
  const dead = creature('a', 'monster', 0)
  assert.equal(foesDown(fight('a', 'guard'), [dead, creature('guard', 'pc', 11)], 'dm'), true)
  assert.equal(foesDown(fight('a', 'guard'), [dead, creature('guard', 'monster', 11)], 'dm'), false)
})
