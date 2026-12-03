import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blankSheet } from '../shared/model.ts'
import type { Actor, Member, Room, Roll } from '../shared/model.ts'
import { applyCommand, snapshot } from './commands.ts'
import { riderOptions } from '../shared/combatRiders.ts'
import { attackOdds, rollOdds } from '../shared/advantage.ts'
import { hasCondition } from '../shared/effects.ts'
import { sizeWarning, unarmedDc } from '../shared/combatActions.ts'

const markId = 'srd-5.2.1:spell:hunters-mark'
const bow = { name: 'Longbow', bonus: 5, damage: '1d8+3', damageKind: 'piercing' as const, notes: 'DEX · Ammunition (Range 150/600)', ranged: true }

function table() {
  const dm: Member = { id: 'dm', name: 'DM', role: 'dm' }
  const mira: Member = { id: 'm', name: 'Mira', role: 'player' }
  const rin: Actor = { ...blankSheet(), id: 'rin', ownerId: 'm', name: 'Rin', classLevel: 'Ranger 3', slots: 'L1 3/3', proficiency: 2,
    abilities: { ...blankSheet().abilities, STR: 14 }, attacks: [bow], spellbook: [{ id: markId, prepared: true }] }
  const tor: Actor = { ...blankSheet(), id: 'tor', ownerId: 'm', name: 'Tor', hp: 30, maxHp: 30 }
  const orc: Actor = { ...blankSheet('monster'), id: 'orc', ownerId: 'dm', name: 'Orc', hp: 200, maxHp: 200, ac: 1,
    abilities: { ...blankSheet().abilities, STR: 16, DEX: 6 } }
  const wolf: Actor = { ...blankSheet('monster'), id: 'wolf', ownerId: 'dm', name: 'Wolf', hp: 11, maxHp: 11, ac: 1 }
  const room: Room = {
    id: 'r', name: 'R', invite: 'i', revision: 0, activeSceneId: 's', members: [dm, mira], templates: [], rolls: [], actors: [rin, tor, orc, wolf],
    scenes: [{ id: 's', name: 'Wood', cell: 48, originX: 0, originY: 0, tokens: [
      { id: 't1', actorId: 'rin', x: 0, y: 0, role: 'character' }, { id: 't2', actorId: 'tor', x: 0, y: 1, role: 'character' },
      { id: 't3', actorId: 'orc', x: 1, y: 0 }, { id: 't4', actorId: 'wolf', x: 1, y: 1 }] }]
  }
  const run = (who: Member, body: Record<string, unknown>) => applyCommand(room, who, { sceneId: 's', ...body })
  const hit = (who: Member, body: Record<string, unknown>) => {
    for (let tries = 0; tries < 50; tries++) {
      run(who, { type: 'sheetRoll', rollType: 'attack', ...body })
      const attack = [...room.rolls].reverse().find(roll => roll.attack)!
      if (attack.outcome !== 'พลาด') return attack
    }
    throw new Error('never hit')
  }
  const fight = () => {
    run(dm, { type: 'combat', participants: ['rin', 'tor', 'orc', 'wolf'] })
    const combat = room.scenes[0].combat!
    while (combat.order[combat.turn].actorId !== 'rin') run(dm, { type: 'next' })
    return combat
  }
  return { dm, mira, rin, tor, orc, wolf, room, run, hit, fight }
}
const last = (room: Room) => room.rolls.at(-1) as Roll

test("0.30: Hunter's Mark marks one target with Concentration, adds 1d6 Force on every hit, and moves with a Bonus Action", () => {
  const { dm, mira, room, run, hit, fight } = table()
  const combat = fight()
  run(mira, { type: 'cast', actorId: 'rin', spellId: markId, slotLevel: 1, targetIds: ['orc'] })
  const [rin, , orc, wolf] = room.actors
  assert.equal(rin.slots, 'L1 2/3')
  assert.equal(combat.uses?.rin?.bonus, 1, 'a Bonus Action')
  assert.ok(hasCondition(rin, 'Concentration'))
  assert.ok(orc.effects?.some(effect => effect.condition === 'Marked' && effect.sourceId === 'rin' && effect.concentration))
  assert.ok(!room.rolls.some(roll => roll.applied === false), 'casting rolls no damage by itself')
  // Two hits, a rider on each.
  for (let index = 0; index < 2; index++) {
    const shot = hit(mira, { actorId: 'rin', weaponIndex: 0, targetId: 'orc' })
    assert.ok(riderOptions(shot, rin, combat, undefined, orc).includes('huntersMark'))
    run(mira, { type: 'rider', rollId: shot.id, kind: 'huntersMark' })
    const extra = last(room)
    assert.match(extra.label, /^Hunter’s Mark · Orc/)
    assert.deepEqual([extra.damageKind, extra.faces.length], ['force', shot.outcome === 'คริติคัล' ? 2 : 1])
    assert.throws(() => run(mira, { type: 'rider', rollId: shot.id, kind: 'huntersMark' }), /ไม่ได้แล้ว/, 'once per hit')
  }
  // No mark on the Wolf: nothing offered.
  const other = hit(mira, { actorId: 'rin', weaponIndex: 0, targetId: 'wolf' })
  assert.ok(!riderOptions(other, rin, combat, undefined, wolf).includes('huntersMark'))
  // The mark moves only once its creature is down (QA 0.30), with a Bonus Action, and the old target is clear.
  assert.throws(() => run(mira, { type: 'moveMark', actorId: 'rin', targetId: 'wolf' }), /0 HP/)
  orc.hp = 0
  run(mira, { type: 'moveMark', actorId: 'rin', targetId: 'wolf' })
  assert.ok(!orc.effects?.some(effect => effect.condition === 'Marked'))
  assert.ok(wolf.effects?.some(effect => effect.condition === 'Marked' && effect.sourceId === 'rin'))
  assert.equal(combat.uses?.rin?.bonus, 2)
  // Losing Concentration ends the mark.
  run(dm, { type: 'removeEffect', actorId: 'rin', effectId: rin.effects!.find(effect => effect.condition === 'Concentration')!.id })
  assert.ok(!wolf.effects?.some(effect => effect.condition === 'Marked'), 'tied to Concentration')
  assert.throws(() => run(mira, { type: 'moveMark', actorId: 'rin', targetId: 'orc' }), /ไม่ได้ตั้งสมาธิ/)
  assert.ok(snapshot(room, mira).actors.length > 0)
})

test('0.30: Grapple and Shove take an attack, ask the target for its better STR or DEX save, and offer the condition', () => {
  const { dm, mira, room, run, fight } = table()
  const combat = fight()
  assert.equal(unarmedDc(room.actors[0]), 12, '8 + STR +2 + PB 2')
  run(mira, { type: 'unarmed', actorId: 'rin', targetId: 'orc', option: 'grapple' })
  assert.equal(combat.uses?.rin?.weaponAttacks, 1)
  const ask = last(room)
  assert.deepEqual([ask.cast?.dc, ask.cast?.condition, ask.cast?.bestOf], [12, 'Grappled', ['STR', 'DEX']])
  assert.ok(snapshot(room, dm).combatQueue!.some(roll => roll.id === ask.id), 'on the DM card')
  run(dm, { type: 'spellSave', rollId: ask.id })
  const save = last(room)
  assert.match(save.label, /^Grapple Save STR · Orc/, 'the Orc saves with STR (+3), not DEX (-2)')
  if (save.outcome === 'พลาด') assert.equal(save.offer?.condition, 'Grappled')
  // Shove: Prone, or a push with no condition.
  run(mira, { type: 'unarmed', actorId: 'rin', targetId: 'orc', option: 'shove', shove: 'push' })
  assert.equal(last(room).cast?.condition, undefined)
  run(mira, { type: 'unarmed', actorId: 'rin', targetId: 'orc', option: 'shove' })
  assert.equal(last(room).cast?.condition, 'Prone')
  assert.throws(() => run(mira, { type: 'unarmed', actorId: 'rin', targetId: 'orc', option: 'trip' }), /Grapple หรือ Shove/)
  assert.throws(() => run(mira, { type: 'unarmed', actorId: 'orc', targetId: 'rin', option: 'grapple' }))
  // Size: a warning only.
  assert.equal(sizeWarning({ size: 'Medium' }, { size: 'Large', name: 'Ogre' }), undefined)
  assert.match(sizeWarning({ size: 'Small' }, { size: 'Huge', name: 'Giant' })!, /ใหญ่กว่า/)
})

test('0.30: Dodge gives attackers Disadvantage and DEX saves Advantage until the next turn; Help gives one Advantage', () => {
  const { dm, mira, room, run, fight } = table()
  const combat = fight()
  const [rin, tor, orc] = room.actors
  run(mira, { type: 'dodge', actorId: 'rin' })
  assert.equal(combat.uses?.rin?.manualActions, 1, 'an Action')
  assert.ok(attackOdds(orc, rin, true).disadvantage.includes('เป้าหมาย Dodge'))
  assert.ok(rollOdds(rin, 'save', 'DEX').advantage.includes('Dodge'))
  assert.ok(!rollOdds(rin, 'save', 'STR').advantage.includes('Dodge'))
  // Help on Tor: one attack roll, then it is gone.
  run(mira, { type: 'help', actorId: 'rin', targetId: 'tor' })
  assert.ok(attackOdds(tor, orc, true).advantage.includes('ได้รับ Help'))
  assert.throws(() => run(mira, { type: 'help', actorId: 'rin', targetId: 'rin' }), /คนอื่น/)
  run(mira, { type: 'sheetRoll', rollType: 'attack', actorId: 'tor', targetId: 'orc' })
  assert.match(room.rolls.find(roll => roll.attack || /Tor/.test(roll.label))!.label, /ได้รับ Help/)
  assert.ok(!hasCondition(tor, 'Helped'), 'spent on the attack')
  // Help on a check is spent by the check.
  run(mira, { type: 'help', actorId: 'rin', targetId: 'tor' })
  run(mira, { type: 'sheetRoll', rollType: 'check', actorId: 'tor', ability: 'STR' })
  assert.match(last(room).label, /ได้รับ Help/)
  assert.ok(!hasCondition(tor, 'Helped'))
  // Dodge lasts until the start of Rin's next turn.
  for (let turns = 0; turns < combat.order.length; turns++) run(dm, { type: 'next' })
  assert.ok(!hasCondition(rin, 'Dodging'))
})

test('0.30: undo takes back Dodge and a moved mark', () => {
  const { mira, room, run, fight } = table()
  fight()
  run(mira, { type: 'cast', actorId: 'rin', spellId: markId, slotLevel: 1, targetIds: ['orc'] })
  room.actors[2].hp = 0
  run(mira, { type: 'moveMark', actorId: 'rin', targetId: 'wolf' })
  run(mira, { type: 'undo' })
  assert.ok(room.actors[2].effects?.some(effect => effect.condition === 'Marked'))
  assert.ok(!room.actors[3].effects?.some(effect => effect.condition === 'Marked'))
  run(mira, { type: 'dodge', actorId: 'rin' })
  run(mira, { type: 'undo' })
  assert.ok(!hasCondition(room.actors[0], 'Dodging'))
})

test('0.30 QA: Dodge ends when its creature becomes Incapacitated and does not come back when that ends', () => {
  const { dm, mira, room, run, fight } = table()
  fight()
  const rin = room.actors[0]
  run(mira, { type: 'dodge', actorId: 'rin' })
  run(dm, { type: 'addEffect', targetIds: ['rin'], condition: 'Stunned' })
  assert.ok(!hasCondition(rin, 'Dodging'), 'lost on Incapacitated')
  run(dm, { type: 'removeEffect', actorId: 'rin', effectId: rin.effects!.find(effect => effect.condition === 'Stunned')!.id })
  assert.ok(!rollOdds(rin, 'save', 'DEX').advantage.includes('Dodge'), 'no DEX save Advantage after the stun ends')
  // A Dodge with nothing in the way still lasts until the start of Rin's next turn.
  run(mira, { type: 'dodge', actorId: 'rin' })
  assert.ok(hasCondition(rin, 'Dodging'))
})
