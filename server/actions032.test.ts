import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { blankSheet } from '../shared/model.ts'
import type { Actor, Member, Room, Roll } from '../shared/model.ts'
import { applyCommand, snapshot } from './commands.ts'
import { actionBar, actionsFor, actionWarnings, findAction, knownCreatures } from '../shared/actions.ts'
import { beamsAt, slotChoices, spellAction, spellTargetCount } from '../shared/spellActions.ts'
import { monsterActions, statBlockEntries } from '../shared/monsterActions.ts'
import { serverSpell } from './spellCatalog.ts'
import { parseSlots } from '../shared/conditions.ts'

const spell = (slug: string) => 'srd-5.2.1:spell:' + slug
const dm: Member = { id: 'dm', name: 'DM', role: 'dm' }
const mira: Member = { id: 'm', name: 'Mira', role: 'player' }
const context = (room: Room) => ({ spells: (key: string) => serverSpell(key), actors: room.actors })

/** Mira's caster and martial friends, and two goblins next to them. */
function table() {
  const wizard: Actor = { ...blankSheet(), id: 'wiz', ownerId: 'm', name: 'Wizard', classLevel: 'Wizard 5', proficiency: 3, spellAttack: 99, spellDC: 40,
    slots: 'L1 4/4, L2 3/3, L3 2/2', hp: 30, maxHp: 30,
    spellbook: [{ id: spell('fire-bolt') }, { id: spell('magic-missile'), prepared: true }, { id: spell('fireball'), prepared: true },
      { id: spell('hold-person'), prepared: true }, { id: spell('detect-magic'), prepared: true }, { id: spell('shield') }, { id: spell('cure-wounds'), always: true }] }
  const monk: Actor = { ...blankSheet(), id: 'monk', ownerId: 'm', name: 'Monk', classLevel: 'Monk 5', proficiency: 3, speed: 40, hp: 30, maxHp: 30,
    abilities: { ...blankSheet().abilities, STR: 10, DEX: 18, WIS: 14 }, resources: [{ name: 'Focus Points', max: 5, used: 0, short: 'all' }] }
  const rogue: Actor = { ...blankSheet(), id: 'rog', ownerId: 'm', name: 'Rogue', classLevel: 'Rogue 3', proficiency: 2, speed: 30, hp: 20, maxHp: 20,
    attacks: [{ name: 'Shortbow', bonus: 99, damage: '1d6+3', damageKind: 'piercing', notes: 'Ammunition (Range 80/320)', ranged: true }] }
  const goblin = (id: string, x: number): Actor => ({ ...blankSheet('monster'), id, ownerId: 'dm', name: id, hp: 200, maxHp: 200, ac: 1 })
  const room: Room = { id: 'r', name: 'R', invite: 'i', revision: 0, activeSceneId: 's', members: [dm, mira], templates: [], rolls: [],
    actors: [wizard, monk, rogue, goblin('g1', 1), goblin('g2', 2)],
    scenes: [{ id: 's', name: 'S', cell: 48, originX: 0, originY: 0, tokens: [
      { id: 't1', actorId: 'wiz', x: 0, y: 0 }, { id: 't2', actorId: 'monk', x: 0, y: 1 }, { id: 't3', actorId: 'rog', x: 0, y: 2 },
      { id: 't4', actorId: 'g1', x: 1, y: 1 }, { id: 't5', actorId: 'g2', x: 1, y: 2 }] }] }
  const run = (who: Member, body: Record<string, unknown>) => applyCommand(room, who, { sceneId: 's', ...body }) as Record<string, unknown>
  const use = (actorId: string, body: Record<string, unknown>) =>
    run(mira, { type: 'useAction', actorId, ...body }) as { actionId: string; rollIds: string[]; warnings: { code: string; text: string }[] }
  const fight = (first: string) => {
    run(dm, { type: 'combat', participants: ['wiz', 'monk', 'rog', 'g1', 'g2'] })
    const combat = room.scenes[0].combat!
    while (combat.order[combat.turn].actorId !== first) run(dm, { type: 'next' })
    return combat
  }
  return { room, run, use, fight, wizard: () => room.actors[0], monk: () => room.actors[1], rogue: () => room.actors[2] }
}
const rollOf = (room: Room, key: string) => room.rolls.find(roll => roll.id === key) as Roll
const slotsLeft = (actor: Actor, level: number) => parseSlots(actor.slots)!.find(slot => slot.level === level)!.left

test('0.32: the bar lists cantrips and prepared spells with their cost, slot choices and beams', () => {
  const { room, wizard } = table()
  const ids = actionsFor(wizard(), context(room)).filter(def => def.source === 'spell').map(def => def.id)
  for (const key of ['fire-bolt', 'magic-missile', 'fireball', 'hold-person', 'detect-magic', 'cure-wounds']) assert.ok(ids.includes('spell:' + spell(key)), key)
  assert.ok(!ids.includes('spell:' + spell('shield')), 'a level 1 spell not prepared stays off the bar')
  assert.deepEqual(actionsFor(wizard()).filter(def => def.source === 'spell'), [], 'no catalog, no spells (the client loads it first)')
  const missile = findAction(wizard(), 'spell:' + spell('magic-missile'), context(room))!
  assert.deepEqual(missile.cost, ['action'])
  assert.equal(missile.maxTargets, 3)
  assert.ok(missile.repeatTargets)
  assert.equal(beamsAt(missile, 3), 5, 'one more dart per slot level above 1')
  assert.deepEqual(missile.options?.[0], { key: 'slot', choices: slotChoices(wizard(), 1) })
  assert.equal(slotChoices(wizard(), 2).length, 2, 'level 2 and 3 slots')
  const fireball = findAction(wizard(), 'spell:' + spell('fireball'), context(room))!
  assert.equal(fireball.target, 'none')
  assert.equal(fireball.spell?.area?.kind, 'circle')
  const bolt = findAction(wizard(), 'spell:' + spell('fire-bolt'), context(room))!
  assert.equal((bolt.steps[0] as { damage: string }).damage, '2d10', 'cantrip scales at character level 5')
  assert.deepEqual(bolt.consumes, [])
  // Pact Magic offers only its own level.
  const warlock: Actor = { ...wizard(), classLevel: 'Warlock 5', slots: '', pactSlots: 'L3 2/2', spellbook: [{ id: spell('eldritch-blast') }, { id: spell('hex'), prepared: true }] }
  assert.deepEqual(slotChoices(warlock, 1), [{ level: 3, pact: true, left: 2, max: 2 }])
  const blast = findAction(warlock, 'spell:' + spell('eldritch-blast'), context(room))!
  assert.equal(blast.maxTargets, 2, 'two beams at level 5')
  assert.deepEqual(findAction(warlock, 'spell:' + spell('hex'), context(room))!.cost, ['bonus'])
})

test('0.32: casting from the bar picks the slot, scales the dice, spends it and counts the cast once', () => {
  const { room, use, fight, wizard } = table()
  const combat = fight('wiz')
  const receipt = use('wiz', { actionId: 'spell:' + spell('hold-person'), targetIds: ['g1'], options: { slotLevel: 3 } })
  assert.equal(slotsLeft(wizard(), 3), 1)
  assert.equal(slotsLeft(wizard(), 2), 3)
  assert.equal(combat.uses?.wiz?.spellActions, 1)
  const card = rollOf(room, receipt.rollIds[0])
  assert.equal(card.cast?.condition, 'Paralyzed')
  assert.ok(wizard().effects?.some(effect => effect.condition === 'Concentration'), 'Concentration starts')
  assert.equal(actionBar(wizard(), { scene: room.scenes[0], ...context(room) }).header.concentration?.label, 'Hold Person')
  // Default slot: the lowest left.
  use('wiz', { actionId: 'spell:' + spell('magic-missile'), targetIds: ['g1'] })
  assert.equal(slotsLeft(wizard(), 1), 3)
  // A slot the sheet doesn't have is refused before anything is spent.
  assert.throws(() => use('wiz', { actionId: 'spell:' + spell('fireball'), options: { slotLevel: 3, pact: true } }), /Pact/)
  assert.throws(() => use('wiz', { actionId: 'spell:' + spell('fireball'), options: { slotLevel: 2 } }))
})

test('0.32: Magic Missile throws one dart per target entry (the same goblin twice), up to its darts', () => {
  const { room, use, wizard } = table()
  const receipt = use('wiz', { actionId: 'spell:' + spell('magic-missile'), targetIds: ['g1', 'g1', 'g2'] })
  const darts = receipt.rollIds.map(key => rollOf(room, key)).filter(roll => roll.applied === false)
  assert.equal(darts.length, 3)
  assert.deepEqual(darts.map(roll => roll.targetId), ['g1', 'g1', 'g2'])
  assert.ok(darts.every(roll => roll.formula.startsWith('1d4') && roll.damageKind === 'force'))
  assert.throws(() => use('wiz', { actionId: 'spell:' + spell('magic-missile'), targetIds: ['g1', 'g1', 'g1', 'g2'] }), /3 ลูก/)
  const four = use('wiz', { actionId: 'spell:' + spell('magic-missile'), targetIds: ['g1', 'g1', 'g1', 'g2'], options: { slotLevel: 2 } })
  assert.equal(four.rollIds.filter(key => rollOf(room, key).applied === false).length, 4, 'a level 2 slot gives four darts')
  assert.equal(slotsLeft(wizard(), 2), 2)
})

test('0.32: area spells take everyone in the drawn area; no target is still a roll for the DM; rituals skip the slot outside a fight', () => {
  const { room, run, use, wizard } = table()
  const area = { kind: 'circle', from: { x: 1.5, y: 1.5 }, to: { x: 1.5, y: 2.5 } }
  const receipt = use('wiz', { actionId: 'spell:' + spell('fireball'), area })
  const saves = receipt.rollIds.map(key => rollOf(room, key)).filter(roll => roll.cast)
  assert.deepEqual(saves.map(roll => roll.targetId).sort(), ['g1', 'g2', 'monk', 'rog'].filter(id => saves.some(roll => roll.targetId === id)).sort())
  assert.ok(saves.some(roll => roll.targetId === 'g1') && saves.every(roll => roll.cast?.damage === '8d6'))
  const loose = use('wiz', { actionId: 'spell:' + spell('fire-bolt') })
  assert.match(rollOf(room, loose.rollIds[0]).label, /ไม่เลือกเป้า/)
  const before = wizard().slots
  use('wiz', { actionId: 'spell:' + spell('detect-magic'), options: { ritual: true } })
  assert.equal(wizard().slots, before, 'a ritual takes no slot')
  run(dm, { type: 'combat', participants: ['wiz', 'g1'] })
  assert.throws(() => use('wiz', { actionId: 'spell:' + spell('detect-magic'), options: { ritual: true } }), /Ritual/)
})

test('0.32: one undo takes a cast back — slot, count, Concentration and its rolls', () => {
  const { room, run, use, fight, wizard } = table()
  const combat = fight('wiz')
  const receipt = use('wiz', { actionId: 'spell:' + spell('hold-person'), targetIds: ['g1'] })
  run(mira, { type: 'undo' })
  assert.equal(slotsLeft(wizard(), 2), 3)
  assert.equal(combat.uses?.wiz?.spellActions ?? 0, 0)
  assert.ok(!wizard().effects?.some(effect => effect.condition === 'Concentration'))
  assert.ok(rollOf(room, receipt.rollIds[0]).undone)
  run(mira, { type: 'redo' })
  assert.equal(slotsLeft(wizard(), 2), 2)
  // End Concentration shows up only while concentrating, and ends it.
  assert.ok(findAction(wizard(), 'situational:endConcentration', context(room)))
  use('wiz', { actionId: 'situational:endConcentration' })
  assert.ok(!wizard().effects?.some(effect => effect.condition === 'Concentration'))
  assert.ok(!findAction(wizard(), 'situational:endConcentration', context(room)))
})

test('0.32 Monk: Martial Arts, Flurry of Blows (Focus, the same target twice), Patient Defense and Step of the Wind, Stunning Strike', () => {
  const { room, use, fight, monk } = table()
  const combat = fight('monk')
  const art = findAction(monk(), 'feature:martialArts')!
  assert.deepEqual(art.steps[0], { kind: 'attack', bonus: 7, damage: '1d8+4', damageKind: 'bludgeoning' }, 'DEX and the Martial Arts die at level 5')
  const flurry = use('monk', { actionId: 'feature:flurry', targetIds: ['g1', 'g1'] })
  assert.equal(flurry.rollIds.filter(key => / · Monk/.test(rollOf(room, key).label) && rollOf(room, key).label.startsWith('Flurry')).length, 2, 'two strikes')
  assert.equal(monk().resources![0].used, 1)
  assert.equal(combat.uses?.monk?.bonus, 1, 'one Bonus Action for both strikes')
  use('monk', { actionId: 'feature:patientDefense', options: { mode: 'focus' } })
  assert.ok(combat.uses?.monk?.disengaged)
  assert.ok(monk().effects?.some(effect => effect.condition === 'Dodging'))
  assert.equal(monk().resources![0].used, 2)
  use('monk', { actionId: 'feature:stepOfTheWind' })
  assert.equal(combat.uses?.monk?.dashes, 1)
  assert.equal(monk().resources![0].used, 2, 'the free Step of the Wind costs no Focus')
  const stun = use('monk', { actionId: 'feature:stunningStrike', targetIds: ['g1'] })
  const card = rollOf(room, stun.rollIds[0])
  assert.deepEqual([card.cast?.ability, card.cast?.dc, card.cast?.condition], ['CON', 13, 'Stunned'])
  assert.equal(monk().resources![0].used, 3)
})

test('0.32 Rogue and Barbarian: Cunning Action costs a Bonus Action, Steady Aim and Reckless Attack give Advantage', () => {
  const { room, use, fight, rogue } = table()
  const combat = fight('rog')
  use('rog', { actionId: 'feature:cunningDisengage' })
  assert.deepEqual([combat.uses?.rog?.bonus, combat.uses?.rog?.disengaged, combat.uses?.rog?.manualActions ?? 0], [1, true, 0])
  const aim = findAction(rogue(), 'feature:steadyAim')!
  assert.ok(!actionWarnings(aim, { actor: rogue(), scene: room.scenes[0] }).some(warning => warning.code === 'condition'), 'not moved yet')
  use('rog', { actionId: 'feature:steadyAim' })
  assert.equal(actionBar(rogue(), { scene: room.scenes[0] }).header.movement?.left, 0, 'Speed 0 for the rest of the turn')
  const shot = use('rog', { actionId: 'weapon:0', targetIds: ['g1'] })
  assert.match(rollOf(room, shot.rollIds[0]).label, /Steady Aim/)
  assert.ok(!rogue().effects?.some(effect => effect.condition === 'Steady Aim'), 'one attack only')
  // Reckless: a Barbarian's Strength attack gets Advantage, and so do attacks against it.
  const barbarian = rogue()
  barbarian.classLevel = 'Barbarian 2'
  barbarian.attacks = [{ name: 'Greataxe', bonus: 99, damage: '1d12+3', damageKind: 'slashing', notes: 'Heavy, Two-Handed' }]
  combat.uses = {}
  use('rog', { actionId: 'feature:reckless' })
  const swing = use('rog', { actionId: 'weapon:0', targetIds: ['g1'] })
  assert.match(rollOf(room, swing.rollIds[0]).label, /Reckless Attack/)
  assert.ok(actionWarnings(findAction(barbarian, 'feature:reckless')!, { actor: barbarian, scene: room.scenes[0] }).some(warning => /ก่อนโจมตี/.test(warning.text)))
})

test('0.32 Paladin and Fighter: Lay On Hands heals from the pool or cures Poisoned; Action Surge; Tactical Mind', () => {
  const { room, run, use, fight, monk, rogue } = table()
  const paladin = rogue()
  paladin.classLevel = 'Paladin 3'
  paladin.resources = [{ name: 'Lay On Hands', max: 15, used: 0, short: 'none' }]
  const friend = monk()
  friend.hp = 10
  const lay = findAction(paladin, 'feature:layOnHands')!
  assert.deepEqual(lay.options?.[0], { key: 'amount', min: 1, max: 15 })
  use('rog', { actionId: 'feature:layOnHands', targetIds: ['monk'], options: { amount: 7 } })
  assert.deepEqual([friend.hp, paladin.resources[0].used], [17, 7])
  friend.conditions = 'Poisoned'
  use('rog', { actionId: 'feature:layOnHands', targetIds: ['monk'], options: { mode: 'cure' } })
  assert.equal(friend.conditions, '')
  assert.equal(paladin.resources[0].used, 12)
  assert.throws(() => use('rog', { actionId: 'feature:layOnHands', targetIds: ['monk'], options: { amount: 4 } }), /เหลือ/)
  run(mira, { type: 'undo' })
  assert.deepEqual([friend.conditions, paladin.resources[0].used], ['Poisoned', 7], 'undo gives the cure back')
  paladin.resources = [{ name: 'Lay On Hands', max: 201, used: 0, short: 'none' }]
  friend.hp = 10
  friend.maxHp = 250
  const paladinHp = paladin.hp
  for (const { targetIds, healedHp } of [{ targetIds: ['monk'], healedHp: 211 }, { targetIds: undefined, healedHp: 10 }]) {
    use('rog', { actionId: 'feature:layOnHands', targetIds, options: { amount: 201 } })
    assert.deepEqual([paladin.resources[0].used, friend.hp, paladin.hp], [201, healedHp, paladinHp])
    run(mira, { type: 'undo' })
    assert.deepEqual([paladin.resources[0].used, friend.hp, paladin.hp], [0, 10, paladinHp])
  }
  // Fighter: Action Surge adds an Action; a spell on it is warned about.
  const fighter = rogue()
  fighter.classLevel = 'Fighter 2'
  fighter.resources = [{ name: 'Second Wind', max: 2, used: 0, short: 'one' }, { name: 'Action Surge', max: 1, used: 0, short: 'all' }]
  const combat = fight('rog')
  use('rog', { actionId: 'basic:dodge' })
  use('rog', { actionId: 'feature:actionSurge' })
  assert.deepEqual([combat.uses?.rog?.extraActions, fighter.resources[1].used], [1, 1])
  assert.ok(actionWarnings(findAction(fighter, 'feature:actionSurge')!, { actor: fighter, scene: room.scenes[0] }).length)
  // Tactical Mind: +1d10 on the latest check; with a DC, Second Wind goes only on a success.
  assert.throws(() => use('rog', { actionId: 'feature:tacticalMind' }), /Ability Check/)
  fighter.abilities = { ...fighter.abilities, DEX: 1 }
  const hide = use('rog', { actionId: 'basic:hide' })
  const check = rollOf(room, hide.rollIds[0])
  assert.equal(check.check?.dc, 15)
  if (check.total < 15) {
    const tactical = use('rog', { actionId: 'feature:tacticalMind' })
    const added = rollOf(room, tactical.rollIds[0])
    assert.equal(fighter.resources[0].used, check.total + added.total >= 15 ? 1 : 0)
    assert.throws(() => use('rog', { actionId: 'feature:tacticalMind' }), /แล้ว/)
    run(mira, { type: 'undo' })
    assert.ok(!check.check?.tactical, 'undo frees the check again')
  }
})

test('0.32 situational: stand up, release and escape a grapple appear only when they apply', () => {
  const { room, run, use, fight, monk, rogue } = table()
  const combat = fight('monk')
  assert.ok(!actionsFor(monk(), context(room)).some(def => def.source === 'situational'))
  monk().conditions = 'Prone'
  use('monk', { actionId: 'situational:standUp' })
  assert.equal(monk().conditions, '')
  assert.equal(combat.moved?.feet, 20, 'half of 40 ft')
  rogue().effects = [{ id: 'e', condition: 'Grappled', sourceId: 'monk' }]
  assert.ok(findAction(monk(), 'situational:releaseGrapple', context(room)))
  assert.ok(findAction(rogue(), 'situational:escapeGrapple', context(room)))
  use('monk', { actionId: 'situational:releaseGrapple' })
  assert.deepEqual(rogue().effects, [])
  rogue().effects = [{ id: 'e', condition: 'Grappled', sourceId: 'monk' }]
  run(dm, { type: 'next' })
  const escape = use('rog', { actionId: 'situational:escapeGrapple', options: { skill: 'Acrobatics' } })
  const roll = rollOf(room, escape.rollIds[0])
  assert.match(roll.label, /Acrobatics DC 11/, 'DC 8 + STR + PB of the Monk who holds it')
  assert.equal(rogue().effects?.length ?? 0, roll.total >= 11 ? 0 : 1)
})

test('0.32 monsters: stat block actions beside the weapons — Multiattack, a breath weapon as a save, legendary actions', () => {
  const catalog = JSON.parse(readFileSync(new URL('../public/data/srd-monsters.json', import.meta.url), 'utf8'))
  const dragon = (catalog.monsters ?? catalog).find((monster: { name: string }) => monster.name === 'Adult Red Dragon')
  const entries = statBlockEntries(dragon.statBlock)
  assert.ok(entries.some(entry => entry.name === 'Fire Breath' && entry.limit === 'Recharge 5–6'))
  const actor: Actor = { ...blankSheet('monster'), id: 'drg', ownerId: 'dm', name: 'Dragon', attacks: dragon.attacks, monsterReference: { statBlock: dragon.statBlock } }
  const defs = monsterActions(actor)
  assert.ok(!defs.some(def => def.name === 'Rend'), 'weapon attacks stay weapons')
  assert.match(defs.find(def => def.id === 'monster:multiattack')!.label!, /3 ครั้ง/)
  const breath = defs.find(def => def.id === 'monster:fire-breath')!
  assert.deepEqual(breath.steps[0], { kind: 'save', abilities: ['DEX'], dc: 21, damage: '17d6', damageKind: 'fire', half: true })
  assert.equal(breath.recharge, 'Recharge 5–6')
  assert.deepEqual(defs.find(def => def.name === 'Pounce')?.cost, ['free'], 'legendary actions cost no Action')
  // Every SRD stat block with a save action reads into a save step.
  const monsters = (catalog.monsters ?? catalog) as { statBlock: string; attacks: Actor['attacks'] }[]
  const saves = monsters.flatMap(monster => monsterActions({ kind: 'monster', attacks: monster.attacks, monsterReference: { statBlock: monster.statBlock } }))
    .filter(def => def.steps[0].kind === 'save')
  assert.ok(saves.length > 100, 'read ' + saves.length)
  // The DM uses one: save cards on each target.
  const { room, run } = table()
  room.actors.push({ ...actor, hp: 200, maxHp: 200 })
  room.scenes[0].tokens.push({ id: 't9', actorId: 'drg', x: 4, y: 4 })
  const receipt = run(dm, { type: 'useAction', actorId: 'drg', actionId: 'monster:fire-breath', targetIds: ['wiz', 'monk'] }) as { rollIds: string[] }
  assert.deepEqual(receipt.rollIds.map(key => rollOf(room, key).cast?.dc), [21, 21])
})

test('QA 0.32: a player sees Release Grapple while holding the DM\'s monster — from the public view, without its sheet', () => {
  const { room, run } = table()
  room.actors[3].effects = [{ id: 'e', condition: 'Grappled', sourceId: 'monk' }]
  const view = snapshot(room, mira)
  assert.ok(!view.actors.some(actor => actor.id === 'g1'), 'the player has no sheet for the goblin')
  const monk = view.actors.find(actor => actor.id === 'monk')!
  assert.ok(!findAction(monk, 'situational:releaseGrapple', { actors: view.actors }), 'own sheets alone miss it (the QA bug)')
  assert.ok(findAction(monk, 'situational:releaseGrapple', { actors: knownCreatures(view) }))
  assert.deepEqual(knownCreatures(view).filter(creature => creature.id === 'g1').map(creature => Object.keys(creature).includes('dmNotes')), [false], 'public data only')
  // A hidden effect stays hidden, so it gives no button either.
  room.actors[3].effects = [{ id: 'e', condition: 'Grappled', sourceId: 'monk', hidden: true }]
  assert.ok(!findAction(monk, 'situational:releaseGrapple', { actors: knownCreatures(snapshot(room, mira)) }))
})

test('QA 0.32: healing with no target from the bar is rolled for the DM; picking yourself or the sheet cast still heals', () => {
  const { room, run, use, fight, wizard, monk } = table()
  const combat = fight('wiz')
  wizard().hp = 5
  const cure = 'spell:' + spell('cure-wounds')
  const loose = use('wiz', { actionId: cure })
  assert.equal(wizard().hp, 5, 'no HP changes without a target')
  const roll = rollOf(room, loose.rollIds[0])
  assert.match(roll.label, /ไม่เลือกเป้า · DM ตัดสิน/)
  assert.ok(roll.total > 0 && !roll.targetId)
  assert.equal(slotsLeft(wizard(), 1), 3, 'the slot is spent as for any cast')
  assert.equal(combat.uses?.wiz?.spellActions, 1)
  run(mira, { type: 'undo' })
  assert.deepEqual([slotsLeft(wizard(), 1), combat.uses?.wiz?.spellActions ?? 0, rollOf(room, loose.rollIds[0]).undone], [4, 0, true], 'one undo takes it back')
  use('wiz', { actionId: cure, targetIds: ['wiz'] })
  assert.ok(wizard().hp > 5, 'picking yourself heals')
  wizard().hp = 5
  run(mira, { type: 'cast', actorId: 'wiz', spellId: spell('cure-wounds'), slotLevel: 1 })
  assert.ok(wizard().hp > 5, 'the sheet cast keeps healing its caster by default')
  // Lay On Hands and a custom heal for an ally: the same rule.
  const paladin = monk()
  paladin.classLevel = 'Paladin 3'
  paladin.resources = [{ name: 'Lay On Hands', max: 15, used: 0, short: 'none' }]
  paladin.hp = 10
  use('monk', { actionId: 'feature:layOnHands', options: { amount: 4 } })
  assert.deepEqual([paladin.hp, paladin.resources[0].used], [10, 4])
  use('monk', { actionId: 'feature:layOnHands', options: { mode: 'cure' } })
  assert.deepEqual([paladin.hp, paladin.resources[0].used], [10, 9], 'the owner may spend the pool with no target at any time')
  const mend = (run(mira, { type: 'customAction', actorId: 'monk', action: { name: 'Mend', cost: 'action', heal: '5', target: 'ally' } }) as { actionId: string }).actionId
  use('monk', { actionId: mend })
  assert.equal(paladin.hp, 10)
  const self = (run(mira, { type: 'customAction', actorId: 'monk', action: { name: 'Breathe', cost: 'bonus', heal: '5', target: 'self' } }) as { actionId: string }).actionId
  use('monk', { actionId: self })
  assert.equal(paladin.hp, 15, 'a self heal lands')
})

/** Fireball over both goblins, and Hold Person on the monk: two monster saves and a player's own. */
function savesWaiting() {
  const t = table()
  t.fight('wiz')
  t.use('wiz', { actionId: 'spell:' + spell('fireball'), area: { kind: 'circle', from: { x: 1.5, y: 2 }, to: { x: 1.5, y: 3 } } })
  const extra = t.use('wiz', { actionId: 'spell:' + spell('hold-person'), targetIds: ['monk'] })
  const waiting = t.room.rolls.filter(roll => roll.cast && !roll.cast.resolved)
  const goblins = waiting.filter(roll => ['g1', 'g2'].includes(roll.cast!.targetId))
  assert.equal(goblins.length, 2)
  return { ...t, goblins, own: rollOf(t.room, extra.rollIds.at(-1)!) }
}
const pendingOf = (room: Room) => room.rolls.filter(roll => roll.applied === false && !roll.undone)
const goblin = (room: Room, key: string) => room.actors.find(actor => actor.id === key)!

test('the DM settles the whole queue at once: monster saves, then their damage, each as one undo', () => {
  const { room, run, goblins, own } = savesWaiting()
  const saves = [...goblins, own].map(roll => ({ rollId: roll.id }))
  assert.throws(() => run(mira, { type: 'settleQueue', saves }), 'players cannot')
  run(dm, { type: 'settleQueue', saves })
  assert.ok(goblins.every(roll => rollOf(room, roll.id).cast!.resolved))
  assert.ok(!rollOf(room, own.id).cast!.resolved, 'a character rolls its own save')
  const hits = pendingOf(room)
  assert.equal(hits.length, 2)
  assert.ok(hits[0].batch && hits[0].batch === hits[1].batch, 'thrown together on screen')
  assert.throws(() => run(dm, { type: 'settleQueue', saves }), /ถูกจัดการไปแล้ว/)
  assert.equal(pendingOf(room).length, 2, 'no second roll')

  // The DM's own number for one of them counts, and a repeat takes nothing more.
  const damage = hits.map((roll, index) => ({ rollId: roll.id, amount: index ? roll.total : 7, damageKind: 'fire' }))
  const lost = Object.fromEntries(hits.map((roll, index) => [roll.targetId!, index ? roll.total : 7]))
  assert.throws(() => run(mira, { type: 'settleQueue', damage }))
  run(dm, { type: 'settleQueue', damage })
  const after = () => ['g1', 'g2'].map(key => 200 - goblin(room, key).hp)
  assert.deepEqual(after(), [lost.g1, lost.g2])
  assert.throws(() => run(dm, { type: 'settleQueue', damage }), /ถูกจัดการไปแล้ว/)
  assert.deepEqual(after(), [lost.g1, lost.g2])

  run(dm, { type: 'undo' })
  assert.deepEqual(after(), [0, 0])
  assert.equal(pendingOf(room).length, 2)
  run(dm, { type: 'redo' })
  assert.deepEqual(after(), [lost.g1, lost.g2])
  assert.equal(pendingOf(room).length, 0)
})

test('one undo takes back the saves rolled together', () => {
  const { room, run, goblins } = savesWaiting()
  run(dm, { type: 'settleQueue', saves: goblins.map(roll => ({ rollId: roll.id })) })
  run(dm, { type: 'undo' })
  assert.ok(goblins.every(roll => !rollOf(room, roll.id).cast!.resolved))
  assert.equal(pendingOf(room).length, 0)
})

test('the autoDamage rule covers damage after a save too', () => {
  const { room, run, goblins } = savesWaiting()
  run(dm, { type: 'settings', settings: { autoDamage: true } })
  run(dm, { type: 'settleQueue', saves: goblins.map(roll => ({ rollId: roll.id })) })
  assert.equal(pendingOf(room).length, 0)
  assert.ok(goblin(room, 'g1').hp < 200 && goblin(room, 'g2').hp < 200)
})

test('a player cannot undo the auto damage of their own failed save; the DM can undo and redo one they rolled', () => {
  const setup = () => {
    const t = table()
    const monk = goblin(t.room, 'monk')
    Object.assign(monk, { hp: 90, maxHp: 90, resources: [{ id: 'focus', name: 'Focus Points', max: 5, used: 1, resets: 'short' }],
      effects: [{ id: 'bard', condition: 'Inspired' }, { id: 'focus', condition: 'Concentration', concentration: true }] })
    goblin(t.room, 'wiz').spellDC = 60
    t.run(dm, { type: 'settings', settings: { autoDamage: true } })
    t.use('wiz', { actionId: 'spell:' + spell('fireball'), area: { kind: 'circle', from: { x: 1.5, y: 2 }, to: { x: 1.5, y: 3 } } })
    // The same ask, for the monk.
    const ask = t.room.rolls.find(roll => roll.cast && !roll.cast.resolved)!
    ask.targetId = ask.cast!.targetId = 'monk'
    t.room.undoSteps = undefined
    return { ...t, monk, ask, now: () => goblin(t.room, 'monk') }
  }
  const { room, run, ask, now } = setup()
  run(mira, { type: 'spellSave', rollId: ask.id })
  const hurt = structuredClone(now())
  assert.ok(hurt.hp < 90 && hurt.effects!.some(effect => effect.pending), 'damage, and the Concentration save it asks for')
  assert.throws(() => run(mira, { type: 'undo' }), /ไม่มีอะไรให้ย้อน/)
  assert.deepEqual(now(), hurt)
  assert.ok(rollOf(room, ask.id).cast!.resolved)
  assert.equal(pendingOf(room).length, 0)

  const other = setup()
  other.run(dm, { type: 'spellSave', rollId: other.ask.id })
  const low = other.now().hp
  assert.ok(low < 90)
  other.run(dm, { type: 'undo' })
  assert.equal(other.now().hp, 90)
  assert.ok(!rollOf(other.room, other.ask.id).cast!.resolved)
  other.run(dm, { type: 'redo' })
  assert.equal(other.now().hp, low)
  assert.ok(rollOf(other.room, other.ask.id).cast!.resolved)

  // What the player spent on that save still goes back, and only that; earlier steps are not a way round it.
  const spent = setup()
  spent.run(mira, { type: 'spellSave', rollId: spent.ask.id, inspiration: true })
  const after = structuredClone(spent.now())
  assert.ok(after.hp < 90 && !after.effects!.some(effect => effect.condition === 'Inspired'))
  spent.run(mira, { type: 'undo' })
  assert.ok(spent.now().effects!.some(effect => effect.condition === 'Inspired'))
  assert.deepEqual([spent.now().hp, spent.now().effects!.some(effect => effect.pending)], [after.hp, true])
  spent.run(mira, { type: 'redo' })
  assert.deepEqual(spent.now(), after)
})

test('one-creature spells take one target; an upcast Hold Person takes more; the rest keep several', () => {
  const count = (slug: string, level: number) => spellTargetCount(serverSpell(spell(slug))!, level)
  assert.equal(count('fire-bolt', 0), 1)
  assert.equal(count('cure-wounds', 3), 1)
  assert.equal(count('hold-person', 2), 1)
  assert.equal(count('hold-person', 4), 3)
  for (const slug of ['bane', 'mass-healing-word', 'beacon-of-hope']) assert.equal(count(slug, 3), undefined)
  // No attack, save or healing: one creature unless the SRD says several, so a first click never casts Bless on one ally only.
  const most = (slug: string) => { const item = serverSpell(spell(slug))!; return spellAction(blankSheet(), item, item.level).maxTargets ?? 1 }
  for (const slug of ['bless', 'aid', 'feather-fall', 'water-breathing', 'fly', 'invisibility']) assert.ok(most(slug) > 1, slug)
  for (const slug of ['mage-armor', 'shield-of-faith', 'guidance', 'lesser-restoration']) assert.equal(most(slug), 1, slug)
  // Every name on the list is a real catalog spell, and none says it reaches several creatures at its own level.
  const { spells } = JSON.parse(readFileSync(new URL('../public/data/srd-spells.json', import.meta.url), 'utf8')) as { spells: { name: string; level: number; attack?: 'melee'; area?: unknown; description: string; higherLevels?: string }[] }
  const single = spells.filter(item => !item.attack && spellTargetCount(item, item.level) === 1)
  assert.equal(single.length, 37)
  for (const item of single) assert.ok(!item.area && !/^[^.]*(up to \w+ creatures|each creature|any number)/i.test(item.description), item.name)
})

test('loop r3: a player\'s undo does not bring back a spell on another creature whose caster the same save dropped to 0 HP', () => {
  const setup = (hp: number) => {
    const t = table()
    const { room, run, use } = t
    const [wizard, monk, rogue] = ['wiz', 'monk', 'rog'].map(key => goblin(room, key))
    run(dm, { type: 'settings', settings: { autoDamage: true } })
    use('wiz', { actionId: 'spell:' + spell('fireball'), area: { kind: 'circle', from: { x: 1.5, y: 2 }, to: { x: 1.5, y: 3 } } })
    // The same ask, for the caster, who holds Bless on the monk; the rogue's Bless comes from someone else.
    const ask = room.rolls.find(roll => roll.cast && !roll.cast.resolved)!
    ask.targetId = ask.cast!.targetId = 'wiz'
    ask.cast!.dc = 60
    wizard.hp = hp
    wizard.effects = [{ id: 'focus', condition: 'Concentration', sourceId: 'wiz', sourceLabel: 'Bless' }, { id: 'bard', condition: 'Inspired' }]
    monk.effects = [{ id: 'bless', condition: 'Blessed', sourceId: 'wiz', sourceLabel: 'Bless', concentration: true }, { id: 'own', condition: 'Dodging' }]
    rogue.effects = [{ id: 'other', condition: 'Blessed', sourceId: 'g1', sourceLabel: 'Bless', concentration: true }]
    room.undoSteps = undefined
    const effects = (key: string) => goblin(room, key).effects!.map(effect => effect.id)
    return { ...t, ask, effects }
  }
  // Nothing spent: nothing to take back. The Bless stays gone with the Concentration.
  const fallen = setup(1)
  fallen.run(mira, { type: 'spellSave', rollId: fallen.ask.id })
  assert.equal(goblin(fallen.room, 'wiz').hp, 0)
  assert.deepEqual([fallen.effects('monk'), fallen.effects('rog')], [['own'], ['other']], 'only the caster\'s spell ended')
  assert.throws(() => fallen.run(mira, { type: 'undo' }), /ไม่มีอะไรให้ย้อน/)
  assert.deepEqual([goblin(fallen.room, 'wiz').hp, fallen.effects('wiz'), fallen.effects('monk')], [0, ['bard'], ['own']])

  // What the player spent on it still comes back, without the Bless; redo spends it again.
  const spent = setup(1)
  spent.run(mira, { type: 'spellSave', rollId: spent.ask.id, inspiration: true })
  const after = structuredClone(spent.room.actors)
  spent.run(mira, { type: 'undo' })
  assert.deepEqual([goblin(spent.room, 'wiz').hp, spent.effects('wiz'), spent.effects('monk')], [0, ['bard'], ['own']])
  spent.run(mira, { type: 'redo' })
  assert.deepEqual(spent.room.actors, after)

  // The DM takes the whole save back: HP, Concentration and the Bless together, and can redo it.
  const ruled = setup(1)
  ruled.run(dm, { type: 'spellSave', rollId: ruled.ask.id })
  assert.deepEqual(ruled.effects('monk'), ['own'])
  ruled.run(dm, { type: 'undo' })
  assert.deepEqual([goblin(ruled.room, 'wiz').hp, ruled.effects('wiz'), ruled.effects('monk')], [1, ['focus', 'bard'], ['bless', 'own']])
  ruled.run(dm, { type: 'redo' })
  assert.deepEqual([goblin(ruled.room, 'wiz').hp, ruled.effects('monk')], [0, ['own']])
})

test('loop r5: a player\'s undo does not take back their own Death Save; the DM\'s does, and can redo it', () => {
  const dying = (start: Partial<Actor> = {}) => {
    const t = table()
    const combat = t.fight('wiz')
    Object.assign(t.wizard(), { hp: 0, life: 'dying', successes: 1, failures: 1, ...start })
    t.room.undoSteps = undefined
    const roll = (who: Member) => t.run(who, { type: 'sheetRoll', rollType: 'death', actorId: 'wiz' })
    const now = () => { const { hp, life, successes, failures } = t.wizard(); return { hp, life, successes, failures } }
    return { ...t, combat, roll, now }
  }
  // Whatever the die says (the last one always decides: stable, dead or back at 1 HP), it stands.
  for (const start of [{}, { successes: 2, failures: 2 }]) for (let i = 0; i < 30; i++) {
    const own = dying(start), before = own.now()
    own.roll(mira)
    const after = own.now()
    assert.notDeepEqual(after, before)
    assert.throws(() => own.run(mira, { type: 'undo' }), /ไม่มีอะไรให้ย้อน/)
    assert.deepEqual(own.now(), after)
    assert.throws(() => own.roll(mira))
    assert.equal(own.room.rolls.length, 1)
  }

  // An earlier step is not a way round it, and what was undone before the roll cannot be redone over it.
  const earlier = dying()
  earlier.run(mira, { type: 'slots', actorId: 'wiz', slots: 'L1 1/4' })
  earlier.run(mira, { type: 'slots', actorId: 'wiz', slots: 'L1 0/4' })
  earlier.run(mira, { type: 'undo' })
  earlier.roll(mira)
  const stands = earlier.now()
  assert.throws(() => earlier.run(mira, { type: 'redo' }))
  earlier.run(mira, { type: 'undo' })
  assert.deepEqual([earlier.now(), earlier.wizard().slots], [stands, 'L1 1/4'])

  // The DM takes back a Death Save the DM rolled, turn mark and all, redoes it, and after an undo may roll it again.
  const ruled = dying(), before = ruled.now()
  ruled.roll(dm)
  const after = ruled.now()
  ruled.run(dm, { type: 'undo' })
  assert.deepEqual([ruled.now(), ruled.room.rolls[0].undone, ruled.room.scenes[0].combat!.deathSaveAt], [before, true, undefined])
  ruled.run(dm, { type: 'redo' })
  assert.deepEqual([ruled.now(), ruled.room.rolls[0].undone], [after, undefined])
  assert.throws(() => ruled.roll(dm))
  ruled.run(dm, { type: 'undo' })
  ruled.roll(dm)
  assert.equal(ruled.room.rolls.length, 2)
})

test('loop r4: a player\'s undo does not take back their own CON save; what they spent on it does, and the DM\'s undo takes it all', () => {
  const setup = (dc: number) => {
    const t = table()
    const [wizard, monk, rogue] = ['wiz', 'monk', 'rog'].map(key => goblin(t.room, key))
    Object.assign(wizard, { slots: 'L1 2/4', effects: [{ id: 'focus', condition: 'Concentration', sourceId: 'wiz', sourceLabel: 'Bless', pending: { ability: 'CON', dc, reason: 'concentration' } }, { id: 'bard', condition: 'Inspired' }] })
    monk.effects = [{ id: 'bless', condition: 'Blessed', sourceId: 'wiz', sourceLabel: 'Bless', concentration: true }, { id: 'own', condition: 'Dodging' }]
    rogue.effects = [{ id: 'other', condition: 'Blessed', sourceId: 'g1', sourceLabel: 'Bless', concentration: true }]
    const save = (who: Member, extra: object = {}) => t.run(who, { type: 'effectSave', actorId: 'wiz', effectId: 'focus', ...extra })
    const effects = (key: string) => goblin(t.room, key).effects!.map(effect => effect.id)
    const waiting = () => Boolean(goblin(t.room, 'wiz').effects!.some(effect => effect.pending))
    return { ...t, save, effects, waiting }
  }
  // Failed: Concentration and its Bless stay gone, and the save cannot be rolled again.
  const failed = setup(99)
  failed.save(mira)
  assert.deepEqual([failed.effects('wiz'), failed.effects('monk'), failed.effects('rog')], [['bard'], ['own'], ['other']])
  const lost = structuredClone(failed.room.actors)
  assert.throws(() => failed.run(mira, { type: 'undo' }), /ไม่มีอะไรให้ย้อน/)
  assert.deepEqual(failed.room.actors, lost)
  assert.throws(() => failed.save(mira))
  assert.equal(failed.room.rolls.length, 1)

  // Made: it stands too, and is not asked again.
  const made = setup(-20)
  made.save(mira)
  assert.throws(() => made.run(mira, { type: 'undo' }), /ไม่มีอะไรให้ย้อน/)
  assert.deepEqual([made.effects('wiz'), made.effects('monk'), made.waiting()], [['focus', 'bard'], ['bless', 'own'], false])

  // A Bardic Inspiration die spent on it still goes back, and only that; redo spends it again.
  const spent = setup(99)
  spent.save(mira, { inspiration: true })
  const after = structuredClone(spent.room.actors)
  assert.deepEqual(spent.effects('wiz'), [])
  spent.run(mira, { type: 'undo' })
  assert.deepEqual([spent.effects('wiz'), spent.effects('monk'), spent.waiting()], [['bard'], ['own'], false])
  spent.run(mira, { type: 'redo' })
  assert.deepEqual(spent.room.actors, after)

  // An earlier step is not a way round it: a slot used before the save is not given back over it.
  const earlier = setup(99)
  earlier.run(mira, { type: 'slots', actorId: 'wiz', slots: 'L1 1/4' })
  earlier.save(mira)
  assert.match(String(earlier.run(mira, { type: 'undo' }).notice), /ย้อน/)
  assert.deepEqual([earlier.effects('wiz'), earlier.waiting(), goblin(earlier.room, 'wiz').slots], [['bard'], false, 'L1 1/4'])

  // The DM takes the whole save back, the Bless too, and can redo it.
  const ruled = setup(99)
  ruled.save(dm)
  ruled.run(dm, { type: 'undo' })
  assert.deepEqual([ruled.effects('wiz'), ruled.effects('monk'), ruled.waiting(), ruled.room.rolls[0].undone], [['focus', 'bard'], ['bless', 'own'], true, true])
  ruled.run(dm, { type: 'redo' })
  assert.deepEqual([ruled.effects('wiz'), ruled.effects('monk')], [['bard'], ['own']])
})
