import { abilities, damageKinds } from '../../shared/model.ts'
import type { Ability, Actor, DamageKind, KnownSpell, Token } from '../../shared/model.ts'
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
import type { TurnUse } from '../../shared/economy.ts'
import { freshUse } from '../../shared/economy.ts'
import { serverSpell } from '../spellCatalog.ts'
import { scaledDice } from '../../shared/spells.ts'
import { bardicDie, featureResource, levelIn, rageDamage } from '../../shared/classFeatures.ts'
import { Conflict, id, text, number, record, get, modifier, damageKind, sceneOf, addLog, breakConcentration, unhandled } from '../commandKit.ts'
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
      const placed = (creature: Actor) => Boolean(where?.tokens.some(token => token.actorId === creature.id))
      // Targets: picked ones, or everyone in the drawn area (dead ones are left out).
      let area: Area | undefined
      let targets: Actor[]
      if (command.area !== undefined) {
        if (!where || !spell.area) throw new Invalid('เวทนี้ไม่ใช่เวทพื้นที่')
        const input = record(command.area)
        const point = (value: unknown) => { const item = record(value); return { x: number(item.x, -1000, 1000, .5), y: number(item.y, -1000, 1000, .5) } }
        if (typeof input.kind !== 'string' || !Object.hasOwn(areaLabels, input.kind)) throw new Invalid('เลือกรูปทรงพื้นที่')
        area = { kind: input.kind as Area['kind'], from: point(input.from), to: point(input.to) }
        if (!validArea(area) || Math.hypot(area.from.x - area.to.x, area.from.y - area.to.y) > 200) throw new Invalid('ขนาดพื้นที่ไม่ถูกต้อง')
        const outline = areaOutline(area)
        targets = where.tokens.flatMap(token => {
          const creature = get(room.actors, token.actorId)
          return creature.life !== 'dead' && areaContains(outline, center(token, creature)) ? [creature] : []
        })
      } else {
        const ids = Array.isArray(command.targetIds) ? command.targetIds : []
        if (ids.length > 12) throw new Invalid('เลือกเป้าหมายได้สูงสุด 12 ตัว')
        targets = [...new Set(ids)].map(key => get(room.actors, key))
      }
      if (spell.healing && !targets.length && !area) targets = [caster]
      const marking = isHuntersMark(spell.name)
      if (marking && targets.length > 1) throw new Invalid('Hunter’s Mark ใส่ได้ทีละตัว')
      if (marking && targets.some(creature => creature.id === caster.id)) throw new Invalid('เลือกเป้าหมายอื่น')
      const needsTarget = Boolean(spell.attack || spell.save)
      if (needsTarget && !area && !targets.length) throw new Invalid('เลือกเป้าหมายของ ' + spell.name)
      if ((needsTarget || spell.damage) && targets.length) {
        if (!where || !placed(caster)) throw new Invalid('วาง Token ของผู้ร่ายในฉากก่อน')
        for (const creature of targets) if (!placed(creature)) throw new Invalid(creature.name + ' ไม่อยู่ในฉากนี้')
      }
      // Check the slot before anything happens, then spend it.
      if (slotLevel > 0 && !ritual) spendSlot(caster, slotLevel, pact)
      const label = spell.name + (ritual ? ' (Ritual)' : slotLevel > spell.level ? ' (ช่องระดับ ' + slotLevel + ')' : '')
      const fight = where?.combat?.order.some(entry => entry.actorId === caster.id) ? where : room.scenes.find(item => item.combat?.order.some(entry => entry.actorId === caster.id))
      if (fight?.combat && !ritual) {
        if (/Bonus Action/i.test(spell.castingTime)) {
          const use: TurnUse = { ...freshUse(), ...fight.combat.uses?.[caster.id] }
          use.bonus++
          fight.combat.uses = { ...fight.combat.uses, [caster.id]: use }
        } else if (/Reaction/i.test(spell.castingTime)) {
          fight.combat.uses = { ...fight.combat.uses, [caster.id]: { ...freshUse(), ...fight.combat.uses?.[caster.id], reaction: true } }
        } else if (/Action/i.test(spell.castingTime)) noteUse(fight, caster.id, 'spell')
      }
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
      if (spell.attack && where) {
        let receipt = {}
        for (const victim of targets) receipt = attackRoll(where, caster, victim, { spell: true, formula: damage ?? '0', damageKind, label: spell.name })
        return receipt
      }
      if (spell.save && where) {
        let receipt = {}
        for (const victim of targets) {
          receipt = saveRoll('Spell · ' + label, { total: caster.spellDC, faces: [], formula: spell.save + ' Save DC', modifier: 0 }, {
            sceneId: where.id, sourceId: caster.id, targetId: victim.id,
            cast: { ability: spell.save, dc: caster.spellDC, targetId: victim.id, damage, half: spell.half === true, spell: spell.name,
              ...(spell.condition ? { condition: spell.condition } : {}), ...(spell.concentration ? { concentration: true } : {}), ...(damageKind ? { damageKind } : {}) }
          })
        }
        if (!targets.length) addLog(room, { kind: 'combat', sceneId, text: 'ไม่มีใครอยู่ในพื้นที่ของ ' + spell.name })
        return receipt
      }
      if (spell.healing) {
        // Healing lands at once (Q5); the caster's player may undo it.
        const dice = scaledDice(spell, spell.healing, slotLevel, level) as string
        const bonus = spell.healingAddsModifier ? Math.max(0, caster.spellAttack - caster.proficiency) : 0
        let receipt = {}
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
      if (damage && targets.length && !marking) {
        // Damage without an attack or save (Magic Missile): rolled for the DM to apply.
        return saveRoll('Damage · ' + spell.name + ' · ' + targets[0].name, rollDice(damage), { sceneId, sourceId: caster.id, targetId: targets[0].id, applied: false, damageKind })
      }
      return {}
    }
    case 'spellSave': {
      const target = active()
      const roll = get(room.rolls, command.rollId)
      if (!roll.cast || roll.cast.resolved || (roll.sceneId && roll.sceneId !== target.id)) throw new Conflict('คำขอ Save นี้ใช้ไม่ได้ในฉากนี้')
      const victim = get(room.actors, roll.cast.targetId)
      owns(member, victim)
      if (!target.tokens.some(token => token.actorId === victim.id)) throw new Invalid('เป้าหมายต้องอยู่ในฉาก')
      const proficient = command.proficient === true ? victim.proficiency : 0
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
        return saveRoll('Spell Damage · ' + victim.name, {
          ...damage, total: passed ? Math.floor(damage.total / 2) : damage.total
        }, { ...context, applied: false, damageKind: roll.cast.damageKind })
      }
      return saveReceipt
    }
    case 'classFeature': {
      // Rage, Second Wind and Bardic Inspiration (0.13): spend the use and the Bonus Action, then do what the class table says.
      const creature = actor()
      owns(member, creature)
      const feature = command.feature as keyof typeof featureResource
      if (!Object.hasOwn(featureResource, feature)) throw new Invalid('เลือกความสามารถของคลาส')
      const resource = creature.resources?.find(entry => entry.name === featureResource[feature])
      if (!resource || resource.used >= resource.max) throw new Invalid('ไม่มี ' + featureResource[feature] + ' เหลือ')
      const friend = feature === 'bardicInspiration' ? get(room.actors, command.targetId) : undefined
      if (friend && friend.id === creature.id) throw new Invalid('Bardic Inspiration ให้คนอื่นเท่านั้น')
      resource.used++
      const fight = room.scenes.find(item => item.combat?.order.some(entry => entry.actorId === creature.id))
      if (fight?.combat) {
        const use: TurnUse = { ...freshUse(), ...fight.combat.uses?.[creature.id] }
        use.bonus++
        fight.combat.uses = { ...fight.combat.uses, [creature.id]: use }
      }
      const sceneId = sceneOf(room, creature.id)
      if (feature === 'rage') {
        // Raging can't keep Concentration; it lasts 10 rounds here (the DM ends it early if the rage stops).
        if (creature.effects?.some(effect => effect.condition === 'Concentration')) breakConcentration(room, creature, 'เข้าสู่ Rage')
        creature.effects = [...(creature.effects ?? []).filter(effect => effect.condition !== 'Raging'),
          { id: id(), condition: 'Raging', sourceId: creature.id, sourceLabel: 'Rage +' + rageDamage(levelIn(creature, 'Barbarian')), ends: { at: 'end', actorId: creature.id, turns: 10 } }]
        addLog(room, { kind: 'combat', sceneId, text: creature.name + ' เข้าสู่ Rage · ต้านทาน Bludgeoning, Piercing, Slashing · ความเสียหาย +' + rageDamage(levelIn(creature, 'Barbarian')) })
        return {}
      }
      if (feature === 'secondWind') {
        const level = levelIn(creature, 'Fighter')
        const face = die(10)
        const before = creature.hp
        heal(creature, face + level)
        addLog(room, { kind: 'hp', sceneId, text: creature.name + ' ใช้ Second Wind ฟื้น ' + (creature.hp - before) + ' HP' })
        return saveRoll('Second Wind · ' + creature.name, { formula: '1d10+' + level, faces: [face], modifier: level, total: face + level })
      }
      const sides = bardicDie(levelIn(creature, 'Bard'))
      const target = friend as Actor
      target.effects = [...(target.effects ?? []).filter(effect => effect.condition !== 'Inspired'),
        { id: id(), condition: 'Inspired', sourceId: creature.id, sourceLabel: 'Bardic Inspiration d' + sides }]
      addLog(room, { kind: 'combat', sceneId, text: creature.name + ' ให้ Bardic Inspiration d' + sides + ' แก่ ' + target.name })
      return {}
    }
  }
  return unhandled
}
