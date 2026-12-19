import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lowHpEdge } from './lowHp.ts'

const player = { role: 'player', id: 'me' } as const
const pc = { ownerId: player.id, kind: 'pc', hp: 10, maxHp: 40 } as const

test('only owned full PCs contribute to a player’s warning', () => {
  assert.equal(lowHpEdge({ ...player, role: 'dm' }, [pc]), undefined)
  assert.equal(lowHpEdge(player, [{ ...pc, temp: true }, { ...pc, kind: 'monster' },
    { ...pc, ownerId: 'other' }, { ...pc, maxHp: 0 }, { ...pc, hp: 11 }]), undefined)
})

test('25% is included, lower fractions intensify the edge, zero has its own state', () => {
  const low = lowHpEdge(player, [pc])!
  const lower = lowHpEdge(player, [{ ...pc, hp: 1 }, pc])!
  const down = lowHpEdge(player, [pc, { ...pc, hp: 0 }])!
  assert.ok(!low.down && !lower.down && down.down)
  assert.ok(low.opacity < lower.opacity && lower.opacity < down.opacity)
})
