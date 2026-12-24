import { abilities, damageKinds } from '../../shared/model.ts'
import type { Ability, Actor, DamageKind, KnownSpell, Roll, Room, Scene, Token } from '../../shared/model.ts'
import { areaContains, areaLabels, areaOutline, validArea } from '../../shared/area.ts'
import type { Area } from '../../shared/area.ts'
import { d20, die, heal, Invalid, parseDice, rollDice } from '../rules.ts'
import { center } from '../cover.ts'
import { bonusForCheck } from '../../shared/characterStats.ts'
import { formatSlots, parseSlots } from '../../shared/conditions.ts'
import { d20Penalty } from '../../shared/effects.ts'
import { chooseMode, chosenMode, rollOdds } from '../../shared/advantage.ts'
import { characterLevel } from '../../shared/progression.ts'
import { key } from '../../shared/vision.ts'
import { isHuntersMark, markCondition, markedBy } from '../../shared/combatActions.ts'

/** SRD spells that change AC while they last (0.20). */
const acSpells: Record<string, number> = { 'Shield': 5, 'Shield of Faith': 2, 'Haste': 2 }
import { chargeUse } from '../../shared/economy.ts'
import type { Spell } from '../../shared/spells.ts'
import { spellCost } from '../../shared/spellActions.ts'
import { serverSpell } from '../spellCatalog.ts'
import { scaledDice } from '../../shared/spells.ts'
import { Conflict, id, text, number, record, get, modifier, damageKind, sceneOf, addLog, unhandled } from '../commandKit.ts'
import type { CommandContext } from '../commands.ts'

/** Spend one spell slot of `level` (1–9) for a cast; 0 or none means a cantrip or a free cast. */
/** Spend one slot of a level: from Pact Magic when `pact` is set (a Warlock multiclass picks which pool), else the ordinary slots. */
export function spendSlot(caster: Actor, level: unknown, pact = false) {
  if (level === undefined || level === 0) return
  const wanted = number(level, 1, 9)
  const field = pact && caster.pactSlots !== undefined ? 'pactSlots' : 'slots'
  const slots = parseSlots(caster[field] ?? '')
  const slot = slots?.find(entry => entry.level === wanted)
  if (!slots || !slot || slot.left < 1) throw new Invalid('ไม่มีช่องเวท' + (field === 'pactSlots' ? ' Pact ' : '') + 'ระดับ ' + wanted + ' เหลือ')
  caster[field] = formatSlots(slots.map(entry => entry === slot ? { ...entry, left: entry.left - 1 } : entry))
}
/** A sheet's SRD spells: catalog ids only, at most 150, each once. */
export function parseSpellbook(value: unknown): KnownSpell[] {
  if (!Array.isArray(value) || value.length > 150) throw new Invalid('เวทบนชีตได้สูงสุด 150 บท')
  const seen = new Set<string>()
  return value.map(entry => {
    const item = record(entry)
    const spell = serverSpell(item.id)
    if (!spell) throw new Invalid('ไม่พบเวทนี้ในคลัง SRD')
    if (seen.has(spell.id)) throw new Invalid(spell.name + ' อยู่ในชีตแล้ว')
    seen.add(spell.id)
    return { id: spell.id, ...(item.always === true ? { always: true } : item.prepared === true ? { prepared: true } : {}) }
  })
}

/** Casting, spell saves, spellbooks and class features (0.13). Returns `unhandled` for any other command. */
export function spellCommand(ctx: CommandContext): unknown {
  const { room, member, command, active, actor, owns, noteUse, inspired, attackRoll, concentrate, saveRoll } = ctx
  switch (command.type) {
    case 'castSave': {
      const target = active()
      const caster = actor()
      owns(member, caster)
      const victim = get(room.actors, command.targetId)
      if (![caster.id, victim.id].every(key => target.tokens.some(token => token.actorId === key))) throw new Invalid('ผู้ร่ายและเป้าหมายต้องอยู่ในฉาก')
      noteUse(target, caster.id, 'spell')
      const ability = command.ability as typeof abilities[number]
      if (!abilities.includes(ability)) throw new Invalid('เลือกค่าความสามารถสำหรับ Save')
      const damage = command.formula ? text(command.formula) : undefined
      if (damage) parseDice(damage)
      const label = text(command.label)
      spendSlot(caster, command.slotLevel, command.pact === true)
      return saveRoll('Spell · ' + label + (command.slotLevel ? ' (ช่องระดับ ' + command.slotLevel + ')' : ''), { total: caster.spellDC, faces: [], formula: ability + ' Save DC', modifier: 0 }, {
        sceneId: target.id, sourceId: caster.id, targetId: victim.id, cast: { ability, dc: caster.spellDC, targetId: victim.id, damage, half: command.half === true }
      })
    }
    case 'spellbook': {
      const creature = actor()
      owns(member, creature)
      creature.spellbook = parseSpellbook(command.spellbook)
      return {}
    }
    case 'cast': {
      // 0.13: one cast from the sheet. Spends the slot and the Action (or Bonus Action / Reaction), starts
      // Concentration, then rolls the attack, asks for saves, or heals; the dice scale with the slot or level.
      const caster = actor()
      owns(member, caster)
      const spell = serverSpell(command.spellId)
      if (!spell) throw new Invalid('ไม่พบเวทนี้ในคลัง SRD')
      if (member.role !== 'dm' && !caster.spellbook?.some(entry => entry.id === spell.id)) throw new Invalid('เวทนี้ไม่อยู่ในชีต')
      const fighting = room.scenes.some(item => item.combat?.order.some(entry => entry.actorId === caster.id))
      const ritual = command.ritual === true
      if (ritual && !spell.ritual) throw new Invalid(spell.name + ' ร่ายแบบ Ritual ไม่ได้')
      if (ritual && fighting) throw new Invalid('ร่ายแบบ Ritual ระหว่างต่อสู้ไม่ได้')
      const pact = command.pact === true
      const slotLevel = spell.level === 0 || ritual ? spell.level : number(command.slotLevel ?? spell.level, 1, 9)
      if (slotLevel < spell.level) throw new Invalid(spell.name + ' ต้องใช้ช่องเวทระดับ ' + spell.level + ' ขึ้นไป')
      const where = command.sceneId ? active() : undefined
      // Targets: picked ones, or everyone in the drawn area (dead ones are left out).
      const ids = Array.isArray(command.targetIds) ? [...new Set(command.targetIds)] : []
      const { area, targets } = spellTargets(ctx, spell, where, command.area, ids)
      const fight = where?.combat?.order.some(entry => entry.actorId === caster.id) ? where : room.scenes.find(item => item.combat?.order.some(entry => entry.actorId === caster.id))
      return castSpell(ctx, caster, spell, { slotLevel, pact, ritual, targets, area, where,
        charge: () => { if (fight?.combat && !ritual) chargeUse(fight.combat, caster.id, spellCost(spell.castingTime), true) } })
    }
    case 'spellSave': {
      const target = active()
      const roll = get(room.rolls, command.rollId)
      if (roll.cast && !roll.cast.resolved) owns(member, get(room.actors, roll.cast.targetId))
      return resolveSave(ctx, target, roll, command.proficient === true)
    }
  }
  return unhandled
}

/** One save asked for by a spell or an action: rolled for its target, then its damage (`spellSave` and the DM's `settleQueue`). */
export function resolveSave(ctx: CommandContext, target: Scene, roll: Roll, trained: boolean) {
  const { room, command, inspired, saveRoll, pendingDamage } = ctx
  if (!roll.cast || roll.cast.resolved || (roll.sceneId && roll.sceneId !== target.id)) throw new Conflict('คำขอ Save นี้ใช้ไม่ได้ในฉากนี้')
  const victim = get(room.actors, roll.cast.targetId)
  if (!target.tokens.some(token => token.actorId === victim.id)) throw new Invalid('เป้าหมายต้องอยู่ในฉาก')
  const proficient = trained ? victim.proficiency : 0
  const bonusFor = (ability: Ability) => {
    const saved = victim.savingThrows?.[ability]
    return saved ? bonusForCheck(victim, saved) : modifier(victim.abilities[ability]) + proficient
  }
  // 0.30: Grapple and Shove let the target use its better save (STR or DEX).
  const ability = roll.cast.bestOf?.length ? roll.cast.bestOf.reduce((best, item) => bonusFor(item) > bonusFor(best) ? item : best) : roll.cast.ability
  const bonus = bonusFor(ability)
  const saveOdds = rollOdds(victim, 'save', ability)
  const decided = chooseMode(saveOdds, chosenMode(command))
  const result = inspired(victim, d20(bonus + d20Penalty(victim), decided.mode === 'advantage', decided.mode === 'disadvantage'))
  const passed = !saveOdds.autoFail && result.total >= roll.cast.dc
  roll.cast.resolved = true
  const context = { sceneId: target.id, sourceId: roll.sourceId, targetId: victim.id }
  // A failed save against a spell that gives a condition offers a button to apply it (never automatic, Q6).
  const offer = !passed && roll.cast.condition && roll.sourceId
    ? { condition: roll.cast.condition, targetId: victim.id, sourceId: roll.sourceId, label: roll.cast.spell ?? roll.cast.condition, ...(roll.cast.concentration ? { concentration: true } : {}) }
    : undefined
  const saveLabel = ['Topple', 'Grapple', 'Shove'].includes(roll.cast.spell ?? '') ? roll.cast.spell + ' Save' : 'Spell Save'
  if (!passed && roll.cast.spell === 'Shove' && !roll.cast.condition) addLog(room, { kind: 'combat', sceneId: target.id, text: victim.name + ' ถูกผลัก 5 ft · ลาก Token ได้เลย' })
  const saveReceipt = saveRoll(saveLabel + ' ' + ability + ' · ' + victim.name + (decided.note ? ' · ' + decided.note : ''), result,
    { ...context, outcome: saveOdds.autoFail ? 'พลาดอัตโนมัติ (' + saveOdds.autoFail + ')' : passed ? 'ผ่าน' : 'พลาด', ...(offer ? { offer } : {}) })
  if (roll.cast.damage && (!passed || roll.cast.half)) {
    const damage = rollDice(roll.cast.damage)
    // Pending Damage like a hit's: the table's autoDamage rule covers it too.
    return pendingDamage(target, victim, 'Spell Damage · ' + victim.name, {
      ...damage, total: passed ? Math.floor(damage.total / 2) : damage.total
    }, { ...context, damageKind: roll.cast.damageKind })
  }
  return saveReceipt
}

/**
 * 0.32: one cast, shared by the sheet's `cast` command and `useAction` (spell:<id>). Checks targets, spends the slot,
 * counts the cast (`charge`), starts Concentration, then rolls attacks (one per beam), asks for saves, heals, or
 * rolls damage for the DM. `loose`: the Action Bar may cast with no target (the DM decides; principle 5).
 */
export function castSpell(ctx: CommandContext, caster: Actor, spell: Spell, how: {
  slotLevel: number; pact: boolean; ritual: boolean; targets: Actor[]; area?: Area; where?: Scene; charge: () => void; loose?: boolean
}) {
  const { room, attackRoll, saveRoll, concentrate, pendingDamage, decide, inspired } = ctx
  const { slotLevel, pact, ritual, area, where } = how
  let targets = how.targets
  const placed = (creature: Actor) => Boolean(where?.tokens.some(token => token.actorId === creature.id))
  // The sheet's cast heals the caster when no one is picked; the Action Bar's "no target" leaves it to the DM (principle 5, QA 0.32).
  if (spell.healing && !targets.length && !area && !how.loose) targets = [caster]
  const marking = isHuntersMark(spell.name)
  if (marking && new Set(targets.map(creature => creature.id)).size > 1) throw new Invalid('Hunter’s Mark ใส่ได้ทีละตัว')
  if (marking && targets.some(creature => creature.id === caster.id)) throw new Invalid('เลือกเป้าหมายอื่น')
  const needsTarget = Boolean(spell.attack || spell.save)
  if (needsTarget && !area && !targets.length && !how.loose) throw new Invalid('เลือกเป้าหมายของ ' + spell.name)
  if ((needsTarget || spell.damage) && targets.length) {
    if (!where || !placed(caster)) throw new Invalid('วาง Token ของผู้ร่ายในฉากก่อน')
    for (const creature of targets) if (!placed(creature)) throw new Invalid(creature.name + ' ไม่อยู่ในฉากนี้')
  }
  // Check the slot before anything happens, then spend it.
  if (slotLevel > 0 && !ritual) spendSlot(caster, slotLevel, pact)
  const label = spell.name + (ritual ? ' (Ritual)' : slotLevel > spell.level ? ' (ช่องระดับ ' + slotLevel + ')' : '')
  how.charge()
  if (spell.concentration) concentrate(caster, spell.name)
  // 0.30: Hunter's Mark marks its target (tied to Concentration); a new cast moves the caster's mark.
  if (marking) {
    for (const creature of room.actors) if (markedBy(caster.id, creature)) creature.effects = creature.effects!.filter(effect => !(effect.condition === markCondition && effect.sourceId === caster.id))
    for (const creature of targets) creature.effects = [...(creature.effects ?? []), { id: id(), condition: markCondition, sourceId: caster.id, sourceLabel: spell.name, concentration: true }]
  }
  // 0.20: spells that change AC put it on for you (Shield on the caster; the others on the creature touched, else the caster).
  const acBonus = acSpells[spell.name]
  if (acBonus) {
    const wearers = spell.name === 'Shield' || !targets.length ? [caster] : targets
    for (const wearer of wearers) {
      wearer.effects = [...(wearer.effects ?? []).filter(effect => !(effect.ac && effect.sourceLabel === spell.name)), {
        id: id(), condition: 'AC', ac: acBonus, sourceId: caster.id, sourceLabel: spell.name,
        ...(spell.concentration ? { concentration: true } : { ends: { at: 'start' as const, actorId: caster.id, turns: 1 } })
      }]
    }
  }
  const level = characterLevel(caster)
  const damage = scaledDice(spell, spell.damage, slotLevel, level)
  const damageKind = spell.damageType && Object.hasOwn(damageKinds, spell.damageType) ? spell.damageType as DamageKind : undefined
  const sceneId = where?.id ?? sceneOf(room, caster.id)
  addLog(room, { kind: 'combat', sceneId, text: caster.name + ' ร่าย ' + label + (ritual ? ' · ใช้เวลาเพิ่ม 10 นาที' : '') })
  if (area && where) where.areaEffect = { area, kind: damageKind ?? 'force', at: Date.now() }
  if (spell.attack && !targets.length) {
    // No target (Action Bar): the attack and damage are rolled for the DM to judge.
    const mode = decide({ advantage: [], disadvantage: [] })
    const hit = inspired(caster, d20(caster.spellAttack + d20Penalty(caster), mode.advantage, mode.disadvantage))
    saveRoll(spell.name + ' · ' + caster.name + ' (ไม่เลือกเป้า)' + mode.note, hit, { sourceId: caster.id, outcome: hit.natural === 20 ? 'คริติคัล' : hit.natural === 1 ? 'พลาด' : undefined })
    return damage ? saveRoll('Damage · ' + spell.name, rollDice(damage, die, hit.natural === 20), { sourceId: caster.id }) : {}
  }
  if (spell.attack && where) {
    let receipt = {}
    // One attack per target entry: a beam spell lists a creature once per beam.
    for (const victim of targets) receipt = attackRoll(where, caster, victim, { spell: true, formula: damage ?? '0', damageKind, label: spell.name })
    return receipt
  }
  if (spell.save && where) {
    let receipt = {}
    const batch = targets.length > 1 ? { batch: id() } : {}
    for (const victim of targets) {
      receipt = saveRoll('Spell · ' + label, { total: caster.spellDC, faces: [], formula: spell.save + ' Save DC', modifier: 0 }, {
        sceneId: where.id, sourceId: caster.id, targetId: victim.id, ...batch,
        cast: { ability: spell.save, dc: caster.spellDC, targetId: victim.id, damage, half: spell.half === true, spell: spell.name,
          ...(spell.condition ? { condition: spell.condition } : {}), ...(spell.concentration ? { concentration: true } : {}), ...(damageKind ? { damageKind } : {}) }
      })
    }
    if (!targets.length && area) addLog(room, { kind: 'combat', sceneId, text: 'ไม่มีใครอยู่ในพื้นที่ของ ' + spell.name })
    if (!targets.length && !area) receipt = saveRoll('Spell · ' + label + ' · ' + spell.save + ' Save DC ' + caster.spellDC + ' (ไม่เลือกเป้า)',
      { total: caster.spellDC, faces: [], formula: spell.save + ' Save DC', modifier: 0 }, { sourceId: caster.id })
    return receipt
  }
  if (spell.save && !targets.length) {
    return saveRoll('Spell · ' + label + ' · ' + spell.save + ' Save DC ' + caster.spellDC + ' (ไม่เลือกเป้า)', { total: caster.spellDC, faces: [], formula: spell.save + ' Save DC', modifier: 0 }, { sourceId: caster.id })
  }
  if (spell.healing) {
    // Healing lands at once (Q5); the caster's player may undo it.
    const dice = scaledDice(spell, spell.healing, slotLevel, level) as string
    const bonus = spell.healingAddsModifier ? Math.max(0, caster.spellAttack - caster.proficiency) : 0
    let receipt = {}
    targets = [...new Set(targets)]
    if (!targets.length) {
      const result = rollDice(dice)
      return saveRoll('Healing · ' + spell.name + ' (ไม่เลือกเป้า · DM ตัดสิน)', { ...result, modifier: result.modifier + bonus, total: Math.max(0, result.total + bonus), formula: dice + (bonus ? '+' + bonus : '') }, { sceneId, sourceId: caster.id })
    }
    for (const creature of targets) {
      const result = rollDice(dice)
      const amount = Math.max(0, result.total + bonus)
      const before = creature.hp
      heal(creature, amount)
      addLog(room, { kind: 'hp', sceneId, text: creature.name + ' ฟื้น ' + (creature.hp - before) + ' HP จาก ' + spell.name })
      receipt = saveRoll('Healing · ' + spell.name + ' · ' + creature.name, { ...result, modifier: result.modifier + bonus, total: amount, formula: dice + (bonus ? '+' + bonus : '') }, { sceneId, sourceId: caster.id, targetId: creature.id })
    }
    return { ...receipt, healed: targets.map(creature => creature.id) }
  }
  if (damage && targets.length && !marking && where) {
    // Damage without an attack or save (Magic Missile): one Pending Damage per dart, for the DM to apply.
    let receipt = {}
    for (const victim of targets) receipt = pendingDamage(where, victim, 'Damage · ' + spell.name + ' · ' + victim.name, rollDice(damage), { sourceId: caster.id, ...(damageKind ? { damageKind } : {}) })
    return receipt
  }
  if (damage && !marking && how.loose && !targets.length) return saveRoll('Damage · ' + spell.name + ' (ไม่เลือกเป้า)', rollDice(damage), { sourceId: caster.id, ...(damageKind ? { damageKind } : {}) })
  if (damage && targets.length && !marking) {
    // Damage without an attack or save (Magic Missile): rolled for the DM to apply.
    return saveRoll('Damage · ' + spell.name + ' · ' + targets[0].name, rollDice(damage), { sceneId, sourceId: caster.id, targetId: targets[0].id, applied: false, damageKind })
  }
  return {}
}

function drawnArea(value: unknown): Area {
  const input = record(value)
  const point = (value: unknown) => { const item = record(value); return { x: number(item.x, -1000, 1000, .5), y: number(item.y, -1000, 1000, .5) } }
  if (typeof input.kind !== 'string' || !Object.hasOwn(areaLabels, input.kind)) throw new Invalid('เลือกรูปทรงพื้นที่')
  const area: Area = { kind: input.kind as Area['kind'], from: point(input.from), to: point(input.to) }
  if (!validArea(area) || Math.hypot(area.from.x - area.to.x, area.from.y - area.to.y) > 200) throw new Invalid('ขนาดพื้นที่ไม่ถูกต้อง')
  return area
}
function within(room: Room, where: Scene, area: Area) {
  const outline = areaOutline(area)
  return where.tokens.flatMap(token => {
    const creature = get(room.actors, token.actorId)
    return areaContains(outline, center(token, creature)) ? [creature] : []
  })
}
/** The dead in the area a cast draws, whom `spellTargets` leaves out. */
export function deadInArea(room: Room, command: Record<string, unknown>): string[] {
  const where = command.area === undefined ? undefined : room.scenes.find(item => item.id === (command.sceneId ?? room.activeSceneId))
  return where ? within(room, where, drawnArea(command.area)).filter(creature => creature.life === 'dead').map(creature => creature.id) : []
}

/** A cast's targets: the creatures picked (repeats kept: one per beam), or everyone alive in the drawn area. */
export function spellTargets(ctx: CommandContext, spell: Spell, where: Scene | undefined, areaInput: unknown, ids: unknown[]): { area?: Area; targets: Actor[] } {
  const { room } = ctx
  if (areaInput !== undefined) {
    if (!where || !spell.area) throw new Invalid('เวทนี้ไม่ใช่เวทพื้นที่')
    const area = drawnArea(areaInput)
    return { area, targets: within(room, where, area).filter(creature => creature.life !== 'dead') }
  }
  if (ids.length > 12) throw new Invalid('เลือกเป้าหมายได้สูงสุด 12 ตัว')
  return { targets: ids.map(key => get(room.actors, key)) }
}
