import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blankSheet } from '../shared/model.ts'
import type { Actor, Member, Room, Roll } from '../shared/model.ts'
import { applyCommand, snapshot } from './commands.ts'
import { actionBar, actionsAgainst, actionsFor, actionWarnings, findAction, hitPercent, speedAllowance, weaponRange } from '../shared/actions.ts'

const dagger = { name: 'Dagger', bonus: 5, damage: '1d4+3', damageKind: 'piercing' as const, notes: 'Finesse, Light, Thrown (Range 20/60)' }
const shortsword = { name: 'Shortsword', bonus: 5, damage: '1d6+3', damageKind: 'piercing' as const, notes: 'Finesse, Light' }
const bow = { name: 'Longbow', bonus: 5, damage: '1d8+3', damageKind: 'piercing' as const, notes: 'DEX · Ammunition (Range 150/600)', ranged: true }

function table() {
  const dm: Member = { id: 'dm', name: 'DM', role: 'dm' }
  const mira: Member = { id: 'm', name: 'Mira', role: 'player' }
  const vex: Actor = { ...blankSheet(), id: 'vex', ownerId: 'm', name: 'Vex', classLevel: 'Fighter 3', proficiency: 2, speed: 30,
    abilities: { ...blankSheet().abilities, STR: 14, DEX: 16 }, attacks: [shortsword, dagger, bow],
    resources: [{ name: 'Second Wind', max: 2, used: 0, short: 'one' }], hp: 10, maxHp: 30 }
  const tor: Actor = { ...blankSheet(), id: 'tor', ownerId: 'm', name: 'Tor', hp: 30, maxHp: 30 }
  const orc: Actor = { ...blankSheet('monster'), id: 'orc', ownerId: 'dm', name: 'Orc', hp: 200, maxHp: 200, ac: 1 }
  const room: Room = {
    id: 'r', name: 'R', invite: 'i', revision: 0, activeSceneId: 's', members: [dm, mira], templates: [], rolls: [], actors: [vex, tor, orc],
    scenes: [{ id: 's', name: 'Hall', cell: 48, originX: 0, originY: 0, tokens: [
      { id: 't1', actorId: 'vex', x: 0, y: 0, role: 'character' }, { id: 't2', actorId: 'tor', x: 0, y: 1, role: 'character' },
      { id: 't3', actorId: 'orc', x: 1, y: 0 }] }]
  }
  const run = (who: Member, body: Record<string, unknown>) => applyCommand(room, who, { sceneId: 's', ...body }) as Record<string, unknown>
  const use = (body: Record<string, unknown>) => run(mira, { type: 'useAction', actorId: 'vex', ...body }) as { actionId: string; rollIds: string[]; warnings: { code: string }[]; open?: string }
  const fight = () => {
    run(dm, { type: 'combat', participants: ['vex', 'tor', 'orc'] })
    const combat = room.scenes[0].combat!
    while (combat.order[combat.turn].actorId !== 'vex') run(dm, { type: 'next' })
    return combat
  }
  return { dm, mira, room, run, use, fight }
}
const rollOf = (room: Room, key: string) => room.rolls.find(roll => roll.id === key) as Roll

test('0.31: a sheet lists its actions by id — basic actions, every weapon, off-hand only with two Light weapons, class buttons', () => {
  const { room } = table()
  const vex = room.actors[0]
  const ids = actionsFor(vex).map(def => def.id)
  for (const key of ['basic:dash', 'basic:disengage', 'basic:dodge', 'basic:help', 'basic:hide', 'basic:search', 'basic:study', 'basic:influence',
    'basic:utilize', 'basic:magic', 'basic:grapple', 'basic:shove', 'weapon:main', 'weapon:0', 'weapon:1', 'weapon:2', 'offhand:0', 'offhand:1', 'feature:secondWind']) {
    assert.ok(ids.includes(key), key)
  }
  assert.ok(!ids.includes('basic:ready'), 'Ready is left out in 0.31')
  assert.ok(!ids.includes('offhand:2'), 'a Longbow is not Light')
  // QA 0.31: a Finesse off-hand weapon drops the better of STR and DEX (no ability named on the sheet).
  assert.equal((findAction(vex, 'offhand:0')!.steps[0] as { damage: string }).damage, '1d6')
  assert.equal((findAction({ ...vex, feats: ['Two-Weapon Fighting'] }, 'offhand:0')!.steps[0] as { damage: string }).damage, '1d6+3')
  assert.ok(!ids.includes('feature:rage'), 'no Rage on the sheet, no button')
  assert.equal(findAction(vex, 'weapon:2')?.range?.normal, 150)
  assert.deepEqual(weaponRange(dagger, vex), { normal: 20, long: 60, reach: 5 })
  // One Light weapon: no off-hand.
  const single = { ...vex, attacks: [shortsword, bow] }
  assert.ok(!actionsFor(single).some(def => def.source === 'weapon' && def.id.startsWith('offhand:')))
  // Grapple and Shove: DC 8 + STR + PB.
  const grapple = findAction(vex, 'basic:grapple')!
  assert.deepEqual(grapple.steps[0], { kind: 'save', abilities: ['STR', 'DEX'], dc: 12, condition: 'Grappled' })
  assert.equal(hitPercent(5, 15), 55)
  assert.equal(hitPercent(5, 30), 5, 'a natural 20 always hits')
})

test('0.31: the Action Bar model counts the turn, and filters actions for an enemy, an ally or yourself', () => {
  const { room, use, fight } = table()
  const combat = fight()
  use({ actionId: 'basic:dash' })
  const model = actionBar(room.actors[0], { scene: room.scenes[0] })
  assert.ok(model.header.inCombat && model.header.myTurn)
  assert.deepEqual(model.header.action, { used: 1, allowed: 1 })
  assert.deepEqual(model.header.movement, { left: 60, speed: 60 }, 'Dash doubles the speed this turn')
  assert.equal(speedAllowance(room.actors[0], combat), 60)
  const names = (who: 'enemy' | 'ally' | 'self') => actionsAgainst(model, who).map(def => def.id)
  assert.ok(names('enemy').includes('weapon:0') && names('enemy').includes('basic:shove'))
  assert.ok(names('ally').includes('basic:help') && !names('ally').includes('weapon:0'))
  assert.ok(names('self').includes('basic:dodge') && !names('self').includes('basic:help'))
})

test('0.31: useAction attacks with a weapon — one count, one receipt, the roll waits as Pending Damage on the target', () => {
  const { room, use, fight } = table()
  const combat = fight()
  const receipt = use({ actionId: 'weapon:0', targetIds: ['orc'] })
  assert.equal(receipt.actionId, 'weapon:0')
  assert.ok(receipt.rollIds.length >= 1)
  assert.equal(combat.uses?.vex?.weaponAttacks, 1)
  const attack = rollOf(room, receipt.rollIds[0])
  assert.match(attack.label, /^Shortsword · Vex/)
  assert.equal(attack.targetId, 'orc')
  if (attack.outcome !== 'พลาด') assert.equal(room.rolls.at(-1)!.applied, false, 'waits for the DM')
  // Off-hand: a Bonus Action.
  use({ actionId: 'offhand:1', targetIds: ['orc'] })
  assert.equal(combat.uses?.vex?.bonus, 1)
  // The old sheet command is the same path.
  applyCommand(room, room.members[1], { type: 'sheetRoll', sceneId: 's', rollType: 'attack', actorId: 'vex', weaponIndex: 2, targetId: 'orc' })
  assert.equal(combat.uses?.vex?.weaponAttacks, 2)
})

test('0.31: no target picked is always allowed — the attack and its damage are rolled for the DM to judge', () => {
  const { room, use } = table()
  const receipt = use({ actionId: 'weapon:0' })
  assert.equal(receipt.rollIds.length, 2)
  const [hit, damage] = receipt.rollIds.map(key => rollOf(room, key))
  assert.match(hit.label, /ไม่เลือกเป้า/)
  assert.match(damage.label, /^Damage · Shortsword/)
  assert.ok(!room.rolls.some(roll => roll.applied === false), 'nothing pending on anyone')
  // Outside a fight there is nothing to count.
  assert.equal(room.scenes[0].combat, undefined)
})

test('a bow without a range in its notes has its SRD range, and so does the main attack when it is that bow', () => {
  const { room } = table()
  const vex = { ...room.actors[0], attack: 4, damage: '1d8+2', attacks: [{ name: 'Longbow', bonus: 4, damage: '1d8+2', damageKind: 'piercing' as const }] }
  const far = { ...room.scenes[0], tokens: [room.scenes[0].tokens[0], { ...room.scenes[0].tokens[2], x: 12, y: 0 }] }
  for (const key of ['weapon:0', 'weapon:main']) {
    const def = findAction(vex, key)!
    assert.deepEqual(def.range, { normal: 150, long: 600 })
    assert.ok(!actionWarnings(def, { actor: vex, scene: far, actors: room.actors }, ['orc']).some(warning => warning.code === 'range'), key)
  }
  assert.deepEqual(findAction({ ...vex, attacks: [] }, 'weapon:main')!.range, { reach: 5 }, 'no weapon listed: melee as before')
})

test('0.31: warnings never block — a second Action still runs, the receipt says why', () => {
  const { room, use, fight } = table()
  const combat = fight()
  use({ actionId: 'basic:dodge' })
  const again = use({ actionId: 'basic:disengage' })
  assert.ok(again.warnings.some(warning => warning.code === 'cost'))
  assert.equal(combat.uses?.vex?.disengaged, true)
  const far = actionWarnings(findAction(room.actors[0], 'weapon:0')!, { actor: room.actors[0], scene: { ...room.scenes[0], tokens: [room.scenes[0].tokens[0], { ...room.scenes[0].tokens[2], x: 6 }] }, actors: room.actors }, ['orc'])
  assert.ok(far.some(warning => warning.code === 'range'))
})

test('0.31: Hide rolls Stealth against DC 15 and offers Invisible for the DM to confirm; Search rolls the chosen skill', () => {
  const { room, use } = table()
  for (let tries = 0; tries < 60; tries++) {
    const receipt = use({ actionId: 'basic:hide' })
    const roll = rollOf(room, receipt.rollIds[0])
    assert.match(roll.label, /^Hide · Stealth · Vex/)
    if (roll.total >= 15) {
      assert.deepEqual(roll.offer, { condition: 'Invisible', targetId: 'vex', sourceId: 'vex', label: 'Hide', dmOnly: true })
      assert.ok(!room.actors[0].effects?.some(effect => effect.condition === 'Invisible'), 'not applied until the DM confirms')
      break
    }
    assert.equal(roll.offer, undefined)
  }
  const search = use({ actionId: 'basic:search', options: { skill: 'Insight' } })
  assert.match(rollOf(room, search.rollIds[0]).label, /^Search · Insight/)
  const magic = use({ actionId: 'basic:magic' })
  assert.deepEqual([magic.open, magic.rollIds], ['spells', []])
})

test('0.31: Grapple through useAction asks the target for its better STR or DEX save; Help marks the ally', () => {
  const { room, use, fight } = table()
  const combat = fight()
  const receipt = use({ actionId: 'basic:grapple', targetIds: ['orc'] })
  const card = rollOf(room, receipt.rollIds[0])
  assert.deepEqual([card.cast?.dc, card.cast?.condition, card.cast?.bestOf], [12, 'Grappled', ['STR', 'DEX']])
  assert.equal(combat.uses?.vex?.weaponAttacks, 1, 'one attack of the Attack action')
  use({ actionId: 'basic:help', targetIds: ['tor'] })
  assert.ok(room.actors[1].effects?.some(effect => effect.condition === 'Helped'))
  assert.throws(() => use({ actionId: 'basic:help', targetIds: ['vex'] }), /คนอื่น/)
})

test('0.31: class buttons are actions — Second Wind spends its use and the Bonus Action, and stops when none is left', () => {
  const { room, use, fight } = table()
  const combat = fight()
  use({ actionId: 'feature:secondWind' })
  use({ actionId: 'feature:secondWind' })
  assert.equal(room.actors[0].resources![0].used, 2)
  assert.equal(combat.uses?.vex?.bonus, 2)
  assert.throws(() => use({ actionId: 'feature:secondWind' }), /ไม่มี Second Wind เหลือ/)
})

test('0.31: custom actions live on the sheet — add, roll an attack with its own bonus, a save with a condition, then delete', () => {
  const { room, run, use, mira } = table()
  const add = (action: Record<string, unknown>) => run(mira, { type: 'customAction', actorId: 'vex', action }) as { actionId: string }
  const breath = add({ name: 'Frost Breath', cost: 'action', save: { ability: 'CON', dc: 13, damage: '2d6', damageKind: 'cold', half: true, condition: 'Restrained' }, target: 'enemy' })
  const jab = add({ name: 'Jab', cost: 'bonus', attack: { bonus: 7, damage: '1d4+2', damageKind: 'bludgeoning' } })
  assert.equal(room.actors[0].customActions?.length, 2)
  let shot: Roll | undefined
  for (let tries = 0; tries < 40 && !shot; tries++) {
    const receipt = use({ actionId: jab.actionId, targetIds: ['orc'] })
    const roll = rollOf(room, receipt.rollIds[0])
    assert.match(roll.label, /^Jab · Vex/)
    if (roll.outcome !== 'พลาด') shot = roll
  }
  assert.ok(shot, 'hits AC 1 eventually')
  assert.equal(shot!.total - shot!.faces[0], 7, 'its own bonus')
  const save = use({ actionId: breath.actionId, targetIds: ['orc'] })
  const card = rollOf(room, save.rollIds[0])
  assert.deepEqual([card.cast?.ability, card.cast?.dc, card.cast?.damage, card.cast?.half, card.cast?.condition], ['CON', 13, '2d6', true, 'Restrained'])
  // Editing keeps the id; bad dice are refused; delete removes it.
  add({ id: jab.actionId.slice('custom:'.length), name: 'Jab', cost: 'bonus', attack: { bonus: 8, damage: '1d4+2' } })
  assert.equal(room.actors[0].customActions?.find(item => item.name === 'Jab')?.attack?.bonus, 8)
  assert.throws(() => add({ name: 'Bad', attack: { bonus: 1, damage: 'lots' } }))
  run(mira, { type: 'customAction', actorId: 'vex', deleteId: breath.actionId.slice('custom:'.length) })
  assert.deepEqual(room.actors[0].customActions?.map(item => item.name), ['Jab'])
  // Only the owner (or the DM) edits them.
  const other: Member = { id: 'x', name: 'X', role: 'player' }
  room.members.push(other)
  assert.throws(() => run(other, { type: 'customAction', actorId: 'vex', action: { name: 'Mine' } }))
})

test('0.31: one undo per action — a rider taken on the attack goes back together with it', () => {
  const { room, run, use, fight, mira } = table()
  const combat = fight()
  room.actors[0].classLevel = 'Rogue 3'
  let receipt: { rollIds: string[] } | undefined
  for (let tries = 0; tries < 60; tries++) {
    receipt = use({ actionId: 'weapon:0', targetIds: ['orc'] })
    if (rollOf(room, receipt.rollIds[0]).outcome !== 'พลาด') break
  }
  const steps = room.undoSteps?.m?.length ?? 0
  const attack = rollOf(room, receipt!.rollIds[0])
  run(mira, { type: 'rider', rollId: attack.id, kind: 'sneakAttack' })
  assert.equal(room.undoSteps?.m?.length, steps, 'joined the attack step')
  const used = combat.uses?.vex?.weaponAttacks ?? 0
  run(mira, { type: 'undo' })
  assert.equal(combat.uses?.vex?.weaponAttacks ?? 0, used - 1, 'the swing is back')
  assert.deepEqual(attack.attack?.riders ?? [], [], 'and the rider with it')
})

test('0.31 QA: a player undoes an attack with Topple as one piece — Pending Damage and the save leave the DM queue, redo brings them back', () => {
  const { room, run, use, fight, mira, dm } = table()
  const combat = fight()
  room.actors[0].attacks![0] = { ...shortsword, mastery: 'Topple' }
  let attack: Roll | undefined
  for (let tries = 0; tries < 60 && !attack; tries++) {
    const receipt = use({ actionId: 'weapon:0', targetIds: ['orc'] })
    const roll = rollOf(room, receipt.rollIds[0])
    if (roll.outcome !== 'พลาด') attack = roll
  }
  assert.ok(attack, 'hits AC 1 eventually')
  run(mira, { type: 'weaponMastery', rollId: attack!.id })
  const save = room.rolls.at(-1)!
  assert.equal(save.cast?.ability, 'CON')
  const queue = () => snapshot(room, dm).combatQueue!.map(roll => roll.id)
  const damage = room.rolls.find(roll => roll.applied === false && roll.targetId === 'orc' && !roll.undone)!
  assert.ok(queue().includes(damage.id) && queue().includes(save.id))
  const swings = combat.uses?.vex?.weaponAttacks ?? 0
  run(mira, { type: 'undo' })
  assert.equal(combat.uses?.vex?.weaponAttacks ?? 0, swings - 1)
  assert.ok(!queue().includes(damage.id), 'the Pending Damage is struck')
  assert.ok(!queue().includes(save.id), 'the Topple save is struck')
  assert.ok(attack!.undone && damage.undone && save.undone)
  run(mira, { type: 'redo' })
  assert.equal(combat.uses?.vex?.weaponAttacks, swings)
  assert.ok(queue().includes(damage.id) && queue().includes(save.id), 'redo puts both back')
  // Once the DM resolved the save, the player can no longer take the action back.
  run(dm, { type: 'spellSave', rollId: save.id })
  assert.match((run(mira, { type: 'undo' }) as { notice: string }).notice, /ไม่ได้/)
  // A plain roll (an ability check) still stands for a player.
  const before = room.undoSteps?.m?.length ?? 0
  run(mira, { type: 'sheetRoll', rollType: 'check', actorId: 'vex', ability: 'STR' })
  assert.equal(room.undoSteps?.m?.length ?? 0, before)
})

test('0.31 QA: Hide success waits on the DM queue; only the DM applies or dismisses Invisible', () => {
  const { room, run, use, mira, dm } = table()
  let hidden: Roll | undefined
  for (let tries = 0; tries < 200 && !hidden; tries++) {
    const roll = rollOf(room, use({ actionId: 'basic:hide' }).rollIds[0])
    if (roll.offer) hidden = roll
  }
  assert.ok(hidden, 'rolls 15+ eventually')
  assert.deepEqual([hidden!.sceneId, hidden!.targetId, hidden!.offer?.dmOnly], ['s', 'vex', true])
  assert.ok(snapshot(room, dm).combatQueue!.some(roll => roll.id === hidden!.id), 'on the DM card')
  assert.throws(() => run(mira, { type: 'applyOffer', rollId: hidden!.id }), /DM/)
  assert.throws(() => run(mira, { type: 'dismissOffer', rollId: hidden!.id }), /DM/)
  assert.ok(!room.actors[0].effects?.some(effect => effect.condition === 'Invisible'))
  run(dm, { type: 'applyOffer', rollId: hidden!.id })
  assert.ok(room.actors[0].effects?.some(effect => effect.condition === 'Invisible' && effect.sourceLabel === 'Hide'))
  assert.ok(!snapshot(room, dm).combatQueue!.some(roll => roll.id === hidden!.id), 'off the card once applied')
})

test('0.31 QA: players never get a monster HP numbers — only its share of 100 — while their own party keeps real HP', () => {
  const { room, mira, dm } = table()
  const orc = room.actors[2]
  orc.hp = 37
  const seen = (who: Member, key: string) => snapshot(room, who).publicActors.find(actor => actor.id === key)!
  assert.deepEqual([seen(mira, 'orc').hp, seen(mira, 'orc').maxHp, seen(mira, 'orc').hpHidden], [19, 100, true])
  assert.deepEqual([seen(dm, 'orc').hp, seen(dm, 'orc').maxHp, seen(dm, 'orc').hpHidden], [37, 200, undefined])
  assert.deepEqual([seen(mira, 'tor').hp, seen(mira, 'tor').maxHp], [30, 30])
  orc.hp = 1
  assert.equal(seen(mira, 'orc').hp, 1, 'still standing reads as above 0')
  orc.hp = 0
  assert.equal(seen(mira, 'orc').hp, 0)
})

test('0.31 QA round 2: undoing a player action takes back what it did to creatures the player does not run', () => {
  const { room, run, use, mira, dm } = table()
  // A DM-run ally (an NPC character) and a Temp monster another player placed.
  const ally: Actor = { ...blankSheet(), id: 'npc', ownerId: 'dm', name: 'Guard', hp: 24, maxHp: 40 }
  const other: Member = { id: 'x', name: 'X', role: 'player' }
  const imp: Actor = { ...blankSheet('monster'), id: 'imp', ownerId: 'x', placedBy: 'x', temp: true, name: 'Imp', hp: 10, maxHp: 10 }
  room.members.push(other)
  room.actors.push(ally, imp)
  room.scenes[0].tokens.push({ id: 't5', actorId: 'npc', x: 2, y: 0 }, { id: 't6', actorId: 'imp', x: 2, y: 1 })
  const add = (action: Record<string, unknown>) => (run(mira, { type: 'customAction', actorId: 'vex', action }) as { actionId: string }).actionId
  // Custom Heal on the DM's ally: undo puts its HP back.
  const mend = add({ name: 'Mend', cost: 'action', heal: '5', target: 'ally' })
  use({ actionId: mend, targetIds: ['npc'] })
  assert.equal(ally.hp, 29)
  run(mira, { type: 'undo' })
  assert.equal(room.actors.find(actor => actor.id === 'npc')!.hp, 24, 'healing on a creature Mira does not run goes back')
  run(mira, { type: 'redo' })
  assert.equal(room.actors.find(actor => actor.id === 'npc')!.hp, 29)
  // Help on the DM's ally: the Helped effect goes back with the Action.
  use({ actionId: 'basic:help', targetIds: ['npc'] })
  assert.ok(room.actors.find(actor => actor.id === 'npc')!.effects?.some(effect => effect.condition === 'Helped'))
  run(mira, { type: 'undo' })
  assert.ok(!room.actors.find(actor => actor.id === 'npc')!.effects?.some(effect => effect.condition === 'Helped'))
  // Healing another player's Temp monster goes back too.
  room.actors.find(actor => actor.id === 'imp')!.hp = 4
  use({ actionId: mend, targetIds: ['imp'] })
  assert.equal(room.actors.find(actor => actor.id === 'imp')!.hp, 9)
  run(mira, { type: 'undo' })
  assert.equal(room.actors.find(actor => actor.id === 'imp')!.hp, 4)
  // Once the DM changed the creature since, the undo is refused rather than overwriting it.
  use({ actionId: mend, targetIds: ['npc'] })
  run(dm, { type: 'adjustHp', actorId: 'npc', amount: 2, mode: 'damage' })
  assert.match((run(mira, { type: 'undo' }) as { notice: string }).notice, /ไม่ได้/)
})

test('damage from the sheet called a Crit by hand: twice the dice, the same modifier, and a critical hit downstream', () => {
  const { room, run, fight, mira, dm } = table()
  const damage = (extra: object) => {
    run(mira, { type: 'sheetRoll', rollType: 'damage', actorId: 'vex', weaponIndex: 0, ...extra })
    return room.rolls.at(-1)!
  }
  const plain = damage({}), loose = damage({ critical: true })
  assert.deepEqual([plain.faces.length, plain.modifier, plain.critical], [1, 3, undefined])
  assert.deepEqual([loose.faces.length, loose.modifier, loose.critical, loose.formula], [2, 3, true, '1d6+3'])
  assert.equal(loose.total, loose.faces[0] + loose.faces[1] + 3)
  assert.equal(damage({ critical: 'yes' }).critical, undefined)
  // In a fight it waits as Pending Damage on the target; on someone at 0 HP a Crit is two failed Death Saves.
  fight()
  const tor = room.actors.find(actor => actor.id === 'tor')!
  Object.assign(tor, { hp: 0, life: 'dying', successes: 0, failures: 0 })
  const count = room.rolls.length
  const hit = damage({ critical: true, targetId: 'tor' })
  assert.equal(room.rolls.length, count + 1)
  assert.deepEqual([hit.targetId, hit.critical, hit.applied, hit.faces.length], ['tor', true, false, 2])
  run(dm, { type: 'damage', actorId: 'tor', rollId: hit.id, amount: 1, damageKind: 'piercing' })
  assert.equal(tor.failures, 2)
})

test('an attack on no one by a creature with no token is still rolled', () => {
  const { room, use } = table()
  room.scenes[0].tokens = room.scenes[0].tokens.filter(token => token.actorId !== 'vex')
  assert.ok(use({ actionId: 'weapon:0' }).rollIds.length >= 1)
})
