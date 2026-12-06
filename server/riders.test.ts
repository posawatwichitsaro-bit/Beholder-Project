import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blankSheet } from '../shared/model.ts'
import type { Actor, Member, Room, Roll } from '../shared/model.ts'
import { applyCommand, snapshot } from './commands.ts'
import { masteryOffer, weaponMasteries } from '../shared/weaponMastery.ts'
import { offHandDamage, riderOptions, sneakDice, smiteDice, weaponTraits } from '../shared/combatRiders.ts'

const dagger = { name: 'Dagger', bonus: 5, damage: '1d4+3', damageKind: 'piercing' as const, notes: 'DEX · Finesse · Light', ability: 'DEX' as const, light: true, finesse: true, ranged: false }
const shortsword = { name: 'Shortsword', bonus: 5, damage: '1d6+3', damageKind: 'piercing' as const, notes: 'DEX · Finesse · Light' }
const maul = { name: 'Maul', bonus: 5, damage: '2d6+3', damageKind: 'bludgeoning' as const, notes: 'STR · Heavy' }

function table() {
  const dm: Member = { id: 'dm', name: 'DM', role: 'dm' }
  const mira: Member = { id: 'm', name: 'Mira', role: 'player' }
  const vex: Actor = { ...blankSheet(), id: 'vex', ownerId: 'm', name: 'Vex', classLevel: 'Rogue 5', abilities: { ...blankSheet().abilities, DEX: 16 }, attacks: [dagger, shortsword, maul] }
  const sol: Actor = { ...blankSheet(), id: 'sol', ownerId: 'm', name: 'Sol', classLevel: 'Paladin 3', slots: 'L1 3/3', attacks: [maul] }
  const ghoul: Actor = { ...blankSheet('monster'), id: 'ghoul', ownerId: 'dm', name: 'Ghoul', hp: 200, maxHp: 200, ac: 1,
    monsterReference: { statBlock: 'Ghoul\nMedium Undead, Chaotic Evil\nAC 12' } }
  const room: Room = {
    id: 'r', name: 'R', invite: 'i', revision: 0, activeSceneId: 's', members: [dm, mira], templates: [], rolls: [], actors: [vex, sol, ghoul],
    scenes: [{ id: 's', name: 'Crypt', cell: 48, originX: 0, originY: 0, tokens: [
      { id: 't1', actorId: 'vex', x: 0, y: 0, role: 'character' }, { id: 't2', actorId: 'sol', x: 0, y: 1, role: 'character' }, { id: 't3', actorId: 'ghoul', x: 1, y: 0 }] }]
  }
  const run = (who: Member, body: Record<string, unknown>) => applyCommand(room, who, { sceneId: 's', ...body })
  /** Attack until it hits (a natural 1 always misses); returns the attack roll. */
  const hit = (who: Member, body: Record<string, unknown>) => {
    for (let tries = 0; tries < 50; tries++) {
      run(who, { type: 'sheetRoll', rollType: 'attack', targetId: 'ghoul', ...body })
      const attack = [...room.rolls].reverse().find(roll => roll.attack)!
      if (attack.outcome !== 'พลาด') return attack
    }
    throw new Error('never hit')
  }
  return { dm, mira, vex, sol, ghoul, room, run, hit }
}
test('Weapon Mastery offers follow attack results and stay with the controller', () => {
  for (const kind of weaponMasteries) {
    const { dm, mira, vex, ghoul, room, run, hit } = table()
    vex.attacks![0] = { ...dagger, mastery: kind }
    run(dm, { type: 'combat', participants: [vex.id, ghoul.id] })
    const rolled = hit(mira, { actorId: vex.id, weaponIndex: 0 })
    // Restore the room as JSONB can return it, with object keys in a different order.
    const restored: Room = JSON.parse(JSON.stringify(room, (_key, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).reverse()) : value))
    Object.assign(room, restored)
    const attack = room.rolls.find(roll => roll.id === rolled.id)!
    const victim = room.actors.find(actor => actor.id === ghoul.id)!
    assert.equal(attack.attack?.mastery?.kind, kind)
    assert.equal(snapshot(room, dm).rolls.find(roll => roll.id === attack.id)?.attack?.mastery, undefined)
    assert.equal(snapshot(room, mira).publicActors.find(actor => actor.id === ghoul.id)?.ac, undefined)
    const combat = room.scenes[0].combat
    assert.equal(masteryOffer(attack, combat)?.kind, kind === 'Graze' ? undefined : kind)
    assert.equal(masteryOffer({ ...attack, outcome: 'พลาด' }, combat)?.kind, kind === 'Graze' ? kind : undefined)

    if (kind === 'Graze') attack.outcome = 'พลาด'
    const command = { type: 'weaponMastery', rollId: attack.id }
    assert.throws(() => run(dm, command))
    run(mira, command)
    assert.throws(() => run(mira, command))
    assert.equal(victim.hp, 200)
    if (kind === 'Graze') {
      assert.equal(room.rolls.at(-1)?.total, 3)
      assert.equal(room.rolls.at(-1)?.applied, false)
      assert.equal(room.rolls.at(-1)?.damageKind, 'piercing')
    } else {
      if (kind === 'Topple') {
        const save = room.rolls.at(-1)!
        assert.equal(save.cast?.ability, 'CON')
        assert.equal(save.cast?.dc, 13)
        victim.abilities.CON = 1
        save.cast!.dc = 31
        run(dm, { type: 'spellSave', rollId: save.id })
        assert.equal(room.rolls.at(-1)?.offer?.condition, 'Prone')
      }
      assert.equal(victim.effects?.length ?? 0, 0)
    }
  }
})

const last = (room: Room) => room.rolls.at(-1) as Roll

test('0.29 helpers: weapon traits from fields or notes, Off-hand damage, Sneak Attack and Smite dice', () => {
  assert.deepEqual(weaponTraits(shortsword), { light: true, finesse: true, ranged: false, ability: 'DEX' })
  assert.deepEqual(weaponTraits({ ...maul, notes: 'DEX · Ammunition (Range 80/320)' }).ranged, true)
  const sheet = { abilities: { ...blankSheet().abilities, DEX: 16 }, feats: [] as string[] }
  assert.equal(offHandDamage(sheet, dagger), '1d4')
  assert.equal(offHandDamage({ ...sheet, feats: ['Fighting Style: Two-Weapon Fighting'] }, dagger), '1d4+3')
  assert.equal(offHandDamage({ ...sheet, abilities: { ...sheet.abilities, DEX: 8 } }, { ...dagger, damage: '1d4-1' }), '1d4-1', 'a negative modifier stays')
  assert.equal(offHandDamage(sheet, { ...dagger, damage: '1d4+5' }), '1d4+2', 'a magic +2 stays')
  assert.deepEqual([sneakDice({ classLevel: 'Rogue 1' }), sneakDice({ classLevel: 'Rogue 5' }), sneakDice({ classLevel: 'Fighter 5' })], [1, 3, 0])
  assert.deepEqual([smiteDice(1, false), smiteDice(3, false), smiteDice(1, true)], [2, 4, 3])
})

test('0.29: Sneak Attack is a separate Pending Damage after a Finesse hit, once per turn; the DM rejects or applies it', () => {
  const { dm, mira, room, run, hit } = table()
  run(dm, { type: 'combat', participants: ['vex', 'ghoul'] })
  const combat = room.scenes[0].combat!
  while (combat.order[combat.turn].actorId !== 'vex') run(dm, { type: 'next' })
  // A Maul (no Finesse, melee) offers no Sneak Attack.
  const heavy = hit(mira, { actorId: 'vex', weaponIndex: 2 })
  assert.deepEqual(riderOptions(heavy, room.actors[0], combat), [])
  assert.throws(() => run(mira, { type: 'rider', rollId: heavy.id, kind: 'sneakAttack' }), /ใช้กับการโจมตีนี้ไม่ได้/)
  // The Dagger does: 3d6 (Rogue 5), its own line on the Ghoul, waiting for the DM.
  const stab = hit(mira, { actorId: 'vex', weaponIndex: 0 })
  run(mira, { type: 'rider', rollId: stab.id, kind: 'sneakAttack' })
  const sneak = last(room)
  assert.match(sneak.label, /^Sneak Attack · Ghoul/)
  assert.equal(sneak.faces.length, stab.outcome === 'คริติคัล' ? 6 : 3, 'a critical doubles the rider dice')
  assert.deepEqual([sneak.targetId, sneak.applied, sneak.damageKind], ['ghoul', false, 'piercing'])
  assert.ok(snapshot(room, dm).combatQueue!.some(roll => roll.id === sneak.id), 'on the DM card')
  // Once per turn: not again this turn, on any hit.
  assert.throws(() => run(mira, { type: 'rider', rollId: stab.id, kind: 'sneakAttack' }), /ไม่ได้แล้ว/)
  const again = hit(mira, { actorId: 'vex', weaponIndex: 1 })
  assert.deepEqual(riderOptions(again, room.actors[0], room.scenes[0].combat!, room.scenes[0].combat!.uses?.vex?.sneakTurn), [])
  // The DM rejects it: no HP lost, marked, logged for everyone.
  const hp = room.actors[2].hp
  run(dm, { type: 'damage', rollId: sneak.id, actorId: 'ghoul', reject: true })
  assert.deepEqual([room.actors[2].hp, sneak.applied, sneak.rejected], [hp, true, true])
  assert.match(snapshot(room, mira).log!.at(-1)!.text, /DM ไม่ให้เกิดผล: Sneak Attack/)
  assert.ok(!snapshot(room, dm).combatQueue!.some(roll => roll.id === sneak.id))
  assert.throws(() => run(mira, { type: 'damage', rollId: sneak.id, actorId: 'ghoul', reject: true }), /DM/)
  // Next turn (the Ghoul's), a hit by Vex (say an Opportunity Attack) may Sneak Attack again.
  run(dm, { type: 'next' })
  const reaction = hit(mira, { actorId: 'vex', weaponIndex: 0 })
  assert.deepEqual(riderOptions(reaction, room.actors[0], room.scenes[0].combat!, room.scenes[0].combat!.uses?.vex?.sneakTurn), ['sneakAttack'])
})

test('0.29: Divine Smite spends a slot and a Bonus Action, 2d8 + 1d8 per level above 1, +1d8 against Undead', () => {
  const { dm, mira, room, run, hit } = table()
  run(dm, { type: 'combat', participants: ['sol', 'ghoul'] })
  const combat = room.scenes[0].combat!
  while (combat.order[combat.turn].actorId !== 'sol') run(dm, { type: 'next' })
  const swing = hit(mira, { actorId: 'sol', weaponIndex: 0 })
  assert.deepEqual(riderOptions(swing, room.actors[1], combat), ['divineSmite'])
  run(mira, { type: 'rider', rollId: swing.id, kind: 'divineSmite', slotLevel: 1 })
  const smite = last(room)
  assert.match(smite.label, /^Divine Smite · Ghoul/)
  assert.equal(smite.faces.length, swing.outcome === 'คริติคัล' ? 6 : 3, '2d8 + 1d8 Undead')
  assert.equal(smite.damageKind, 'radiant')
  assert.equal(room.actors[1].slots, 'L1 2/3')
  assert.equal(room.scenes[0].combat!.uses!.sol.bonus, 1)
  assert.throws(() => run(mira, { type: 'rider', rollId: swing.id, kind: 'divineSmite', slotLevel: 1 }), /ไม่ได้แล้ว/)
  // A Fighter gets no Smite; a ranged hit gets none either.
  room.actors[1].classLevel = 'Fighter 3'
  const plain = hit(mira, { actorId: 'sol', weaponIndex: 0 })
  assert.deepEqual(riderOptions(plain, room.actors[1], room.scenes[0].combat!), [])
})

test('0.29: an Off-hand Attack uses a Light weapon, a Bonus Action, and drops the positive modifier unless Two-Weapon Fighting', () => {
  const { dm, mira, vex, room, run } = table()
  run(dm, { type: 'combat', participants: ['vex', 'ghoul'] })
  const combat = room.scenes[0].combat!
  while (combat.order[combat.turn].actorId !== 'vex') run(dm, { type: 'next' })
  /**
   * One Off-hand Attack (one logical action, no retries): a miss or a hit each spend exactly one Bonus Action and
   * no Attack-action swing; a hit's damage uses the off-hand formula, a miss rolls no damage.
   */
  const offHand = (weaponIndex: number, formula: string, bonusAfter: number) => {
    const from = room.rolls.length
    run(mira, { type: 'sheetRoll', rollType: 'attack', targetId: 'ghoul', actorId: 'vex', weaponIndex, offHand: true })
    const made = room.rolls.slice(from)
    const attack = made.find(roll => roll.attack)!
    assert.equal(attack.attack?.offHand, true)
    assert.equal(room.scenes[0].combat!.uses!.vex.bonus, bonusAfter, 'one Bonus Action per Off-hand Attack, hit or miss')
    assert.equal(room.scenes[0].combat!.uses!.vex.weaponAttacks ?? 0, 0, 'not an Attack action swing')
    const damage = made.find(roll => roll.applied !== undefined)
    if (attack.outcome === 'พลาด') assert.equal(damage, undefined, 'a miss rolls no damage')
    else assert.equal(damage?.formula, formula)
    return attack
  }
  assert.match(offHand(1, '1d6', 1).label, /Shortsword \(มือรอง\)/, 'no +3 without Two-Weapon Fighting')
  vex.feats = ['Two-Weapon Fighting']
  offHand(0, '1d4+3', 2)
  assert.throws(() => run(mira, { type: 'sheetRoll', rollType: 'attack', targetId: 'ghoul', actorId: 'vex', weaponIndex: 2, offHand: true }), /Light/)
  vex.attacks = [dagger, maul]
  assert.throws(() => run(mira, { type: 'sheetRoll', rollType: 'attack', targetId: 'ghoul', actorId: 'vex', weaponIndex: 0, offHand: true }), /สองชิ้น/)
})

test('0.29: damage rolled from a sheet or a saved roll in a fight with a target is Pending Damage; outside a fight it is just a roll', () => {
  const { dm, mira, room, run } = table()
  run(mira, { type: 'sheetRoll', rollType: 'damage', actorId: 'vex', weaponIndex: 0, targetId: 'ghoul' })
  assert.equal(last(room).applied, undefined, 'no fight: a plain roll')
  run(dm, { type: 'combat', participants: ['vex', 'ghoul'] })
  run(mira, { type: 'sheetRoll', rollType: 'damage', actorId: 'vex', weaponIndex: 0, targetId: 'ghoul' })
  assert.deepEqual([last(room).targetId, last(room).applied, last(room).label], ['ghoul', false, 'Damage · Dagger → Ghoul'])
  run(mira, { type: 'roll', formula: '3d6', label: 'Sneak Attack · Vex', actorId: 'vex', targetId: 'ghoul' })
  assert.deepEqual([last(room).targetId, last(room).applied], ['ghoul', false])
  run(mira, { type: 'roll', formula: '3d6', label: 'Sneak Attack · Vex', actorId: 'vex' })
  assert.equal(last(room).applied, undefined, 'no target: a plain roll')
  assert.throws(() => run(mira, { type: 'roll', formula: '3d6', actorId: 'ghoul', targetId: 'vex' }), /ควบคุม/)
  // The table's autoDamage rule applies it at once.
  run(dm, { type: 'settings', settings: { autoDamage: true } })
  const hp = room.actors[2].hp
  run(mira, { type: 'sheetRoll', rollType: 'damage', actorId: 'vex', weaponIndex: 0, targetId: 'ghoul' })
  assert.equal(last(room).applied, true)
  assert.equal(room.actors[2].hp, hp - last(room).total)
})

test('0.29 QA: a hit from an earlier encounter offers no rider in a new one, even on the same round and turn', () => {
  const { dm, mira, room, run, hit } = table()
  run(dm, { type: 'combat', participants: ['vex', 'ghoul'] })
  while (room.scenes[0].combat!.order[room.scenes[0].combat!.turn].actorId !== 'vex') run(dm, { type: 'next' })
  const stab = hit(mira, { actorId: 'vex', weaponIndex: 0 })
  run(dm, { type: 'end' })
  run(dm, { type: 'combat', participants: ['vex', 'ghoul'] })
  const combat = room.scenes[0].combat!
  // Line the new fight up on the very round and turn the old hit was made in.
  const [round, turn] = stab.attack!.turnKey.split('@').at(-1)!.split(':').map(Number)
  combat.round = round; combat.turn = turn
  assert.deepEqual(riderOptions(stab, room.actors[0], combat), [])
  assert.throws(() => run(mira, { type: 'rider', rollId: stab.id, kind: 'sneakAttack' }), /ใช้กับการโจมตีนี้ไม่ได้/)
})

test('0.29 QA: an Opportunity Attack from the card strikes with a melee weapon, so a Finesse Dagger can Sneak Attack', () => {
  const { dm, mira, room, run } = table()
  room.actors[0].attacks = [{ ...maul, notes: 'DEX · Ammunition (Range 80/320)', ranged: true }, dagger]
  run(dm, { type: 'combat', participants: ['vex', 'ghoul'] })
  const combat = room.scenes[0].combat!
  while (combat.order[combat.turn].actorId !== 'ghoul') run(dm, { type: 'next' })
  for (let tries = 0; tries < 50; tries++) {
    combat.prompts = [{ id: 'p' + tries, attackerId: 'vex', targetId: 'ghoul', at: Date.now() }]
    run(mira, { type: 'opportunity', promptId: 'p' + tries, attack: true })
    const attack = [...room.rolls].reverse().find(roll => roll.attack)!
    assert.equal(attack.attack!.weaponIndex, 1, 'the Dagger, not the bow')
    if (attack.outcome === 'พลาด') { delete combat.uses; continue }
    assert.deepEqual(riderOptions(attack, room.actors[0], combat, combat.uses?.vex?.sneakTurn), ['sneakAttack'])
    return
  }
  throw new Error('never hit')
})

test('0.30: undoing Sneak Attack takes back the rider as one piece: the once-per-turn use and its Pending Damage together', () => {
  const { dm, mira, room, run, hit } = table()
  run(dm, { type: 'combat', participants: ['vex', 'ghoul'] })
  const combat = room.scenes[0].combat!
  while (combat.order[combat.turn].actorId !== 'vex') run(dm, { type: 'next' })
  const stab = hit(mira, { actorId: 'vex', weaponIndex: 0 })
  run(mira, { type: 'rider', rollId: stab.id, kind: 'sneakAttack' })
  const sneak = last(room)
  run(mira, { type: 'undo' })
  const queue = () => snapshot(room, dm).combatQueue!.map(roll => roll.id)
  assert.ok(sneak.undone, 'the rider roll is struck through')
  assert.ok(!queue().includes(sneak.id), 'off the DM card')
  assert.throws(() => run(dm, { type: 'damage', rollId: sneak.id, actorId: 'ghoul', amount: 5 }), /ใช้กับเป้าหมายไม่ได้/)
  assert.deepEqual(stab.attack!.riders ?? [], [])
  // 0.31: one undo per action: the stab itself is struck too, so nothing is offered on it.
  assert.ok(stab.undone, 'the attack goes back with its rider')
  assert.deepEqual(riderOptions(stab, room.actors[0], combat, combat.uses?.vex?.sneakTurn), [])
  // Redo brings back the same roll (no re-rolling), the use and the mark.
  run(mira, { type: 'redo' })
  assert.ok(!sneak.undone && queue().includes(sneak.id))
  assert.deepEqual(riderOptions(stab, room.actors[0], combat, combat.uses?.vex?.sneakTurn), [])
  // Once the DM applied it, the player can no longer take it back.
  run(dm, { type: 'damage', rollId: sneak.id, actorId: 'ghoul', amount: sneak.total })
  assert.match((run(mira, { type: 'undo' }) as { notice: string }).notice, /ไม่ได้/)
  assert.equal(sneak.undone, undefined)
})

test('0.30: undoing Divine Smite gives back the slot and the Bonus Action only with its damage', () => {
  const { dm, mira, sol, room, run, hit } = table()
  run(dm, { type: 'combat', participants: ['sol', 'ghoul'] })
  const combat = room.scenes[0].combat!
  while (combat.order[combat.turn].actorId !== 'sol') run(dm, { type: 'next' })
  const blow = hit(mira, { actorId: 'sol', weaponIndex: 0 })
  run(mira, { type: 'rider', rollId: blow.id, kind: 'divineSmite', slotLevel: 1 })
  const smite = last(room)
  assert.equal(sol.slots, 'L1 2/3')
  run(mira, { type: 'undo' })
  assert.deepEqual([room.actors[1].slots, combat.uses?.sol?.bonus ?? 0, smite.undone], ['L1 3/3', 0, true])
  run(mira, { type: 'redo' })
  assert.deepEqual([room.actors[1].slots, combat.uses?.sol?.bonus, smite.undone], ['L1 2/3', 1, undefined])
})

test('0.30: the DM undoing an Apply puts the HP back and the damage back on the card; redo applies it again', () => {
  const { dm, mira, ghoul, room, run, hit } = table()
  run(dm, { type: 'combat', participants: ['vex', 'ghoul'] })
  const combat = room.scenes[0].combat!
  while (combat.order[combat.turn].actorId !== 'vex') run(dm, { type: 'next' })
  const stab = hit(mira, { actorId: 'vex', weaponIndex: 0 })
  run(mira, { type: 'rider', rollId: stab.id, kind: 'sneakAttack' })
  const sneak = last(room)
  const hp = room.actors[2].hp
  run(dm, { type: 'damage', rollId: sneak.id, actorId: 'ghoul', amount: 7 })
  assert.equal(room.actors[2].hp, hp - 7)
  run(dm, { type: 'undo' })
  assert.deepEqual([room.actors[2].hp, sneak.applied], [hp, false])
  assert.ok(snapshot(room, dm).combatQueue!.some(roll => roll.id === sneak.id), 'waiting on the card again')
  run(dm, { type: 'redo' })
  assert.deepEqual([room.actors[2].hp, sneak.applied], [hp - 7, true])
  void ghoul
})
