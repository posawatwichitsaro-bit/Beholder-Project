import type { Ability, Actor, Effect, Scene } from '../../shared/model.ts'
import { damageKinds } from '../../shared/model.ts'
import { d20, die, heal, Invalid, parseDice, rollDice } from '../rules.ts'
import { chargeUse } from '../../shared/economy.ts'
import { dodgeCondition, helpCondition, isHuntersMark, markCondition, markedBy, sizeWarning, unarmedDc, unarmedLabels } from '../../shared/combatActions.ts'
import { actionWarnings, customActionLimit, findAction } from '../../shared/actions.ts'
import type { ActionCost, ActionDef, CustomAction } from '../../shared/actions.ts'
import { bardicDie, featureResource, levelIn, rageDamage } from '../../shared/classFeatures.ts'
import type { FeatureKey } from '../../shared/classFeatures.ts'
import { bonusForCheck, commonSkills } from '../../shared/characterStats.ts'
import type { Skill } from '../../shared/characterStats.ts'
import { rollOdds } from '../../shared/advantage.ts'
import { d20Penalty } from '../../shared/effects.ts'
import { id, get, text, number, record, modifier, addLog, sceneOf, breakConcentration, unhandled } from '../commandKit.ts'
import { spendSlot } from './spells.ts'
import type { CommandContext } from '../commands.ts'

const costs: ActionCost[] = ['action', 'attack', 'bonus', 'reaction', 'free']
const abilityList: Ability[] = ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA']

/**
 * 0.31 actions (Context/RELEASE_0.31_PLAN.md): `useAction` runs any action from shared/actions.ts — the server
 * finds it on the sheet by id, takes what it consumes, counts it once (shared/economy.ts chargeUse), rolls, and
 * hands results to Pending Damage, save cards and offers. One command, so one undo step.
 * The 0.30 commands (`unarmed`, `dodge`, `help`, `classFeature`) and sheet weapon attacks are thin wrappers.
 */
export function actionCommand(ctx: CommandContext): unknown {
  const { room, member, command, actor, owns, saveRoll, attackRoll, pendingDamage, decide, inspired } = ctx
  /** The scene a creature acts in: the active one when it is there, else wherever its token is. */
  const sceneFor = (creature: Actor) => room.scenes.find(scene => scene.id === room.activeSceneId && scene.tokens.some(token => token.actorId === creature.id))
    ?? room.scenes.find(scene => scene.tokens.some(token => token.actorId === creature.id))
  /** The fight a creature is in (any scene), for counting. */
  const fightOf = (creature: Actor) => (sceneFor(creature)?.combat?.order.some(entry => entry.actorId === creature.id) ? sceneFor(creature)
    : room.scenes.find(scene => scene.combat?.order.some(entry => entry.actorId === creature.id)))?.combat
  const putOn = (creature: Actor, effect: Omit<Effect, 'id'>) => {
    creature.effects = [...(creature.effects ?? []).filter(item => !(item.condition === effect.condition && item.sourceId === effect.sourceId)), { id: id(), ...effect }]
  }
  const log = (creature: Actor, line: string) => addLog(room, { kind: 'combat', sceneId: sceneOf(room, creature.id), text: line })
  const placed = (scene: Scene | undefined, key: string) => Boolean(scene?.tokens.some(token => token.actorId === key))

  /** An ability check by `creature`: its trained bonus or the ability modifier, conditions, Help and Inspiration count. */
  function check(creature: Actor, skill: Skill | undefined, ability: Ability, label: string, dc?: number, extra: Record<string, unknown> = {}) {
    const trained = skill ? creature.skillChecks?.[skill] : undefined
    const bonus = trained ? bonusForCheck(creature, trained) : modifier(creature.abilities[skill ? commonSkills[skill] : ability])
    const odds = rollOdds(creature, 'check', ability)
    const mode = decide(odds)
    if (creature.effects?.some(effect => effect.condition === helpCondition)) creature.effects = creature.effects.filter(effect => effect.condition !== helpCondition)
    const result = inspired(creature, d20(bonus + d20Penalty(creature), mode.advantage, mode.disadvantage))
    const outcome = dc === undefined ? {} : { outcome: result.total >= dc ? 'ผ่าน' : 'ไม่ผ่าน' }
    return { passed: dc !== undefined && result.total >= dc, receipt: saveRoll(label + ' · ' + creature.name + mode.note, result, { sourceId: creature.id, ...outcome, ...extra }) }
  }

  /** Spend what the action consumes (resources and slots can't go below zero; the DM resets them on the sheet). */
  function consume(creature: Actor, def: ActionDef) {
    for (const item of def.consumes) {
      if (item.kind === 'slot') { spendSlot(creature, item.level, item.pact === true); continue }
      const resource = creature.resources?.find(entry => entry.name === item.name)
      if (!resource || resource.max - resource.used < item.amount) throw new Invalid('ไม่มี ' + item.name + ' เหลือ')
      resource.used += item.amount
    }
  }

  /** Run one action. Returns the last receipt plus what the Action Bar's result card reads. */
  function perform(creature: Actor, def: ActionDef, targets: Actor[], options: Record<string, unknown>) {
    const where = sceneFor(creature)
    const warnings = actionWarnings(def, { actor: creature, scene: room.scenes.find(scene => scene.id === room.activeSceneId), encumbrance: room.settings?.encumbrance !== false, actors: room.actors }, targets.map(item => item.id))
    const from = room.rolls.length
    if (def.id === 'basic:magic') return { actionId: def.id, rollIds: [], warnings, open: 'spells' }
    consume(creature, def)
    const cost = def.cost[0] ?? 'free'
    let charged = false
    /** Count the action once (an attack counts when the swing is valid, inside attackRoll's `before`). */
    const charge = (change?: Parameters<typeof chargeUse>[4]) => {
      if (charged) return
      charged = true
      chargeUse(fightOf(creature), creature.id, cost, def.steps.some(step => step.kind === 'attack' && step.spell), change)
    }
    let receipt: Record<string, unknown> = {}
    const [kind, key] = def.id.split(':')
    if (kind === 'weapon' || kind === 'offhand') {
      const step = def.steps[0] as Extract<ActionDef['steps'][number], { kind: 'attack' }>
      const weapon = step.weaponIndex === undefined ? undefined : creature.attacks?.[step.weaponIndex]
      const label = (weapon?.name ?? 'attack') + (step.offHand ? ' (มือรอง)' : '')
      if (!targets.length) receipt = untargetedAttack(creature, step.bonus, step.damage, label, charge)
      for (const victim of targets) {
        if (!where) throw new Invalid('วาง Token ของ ' + creature.name + ' ในฉากก่อน')
        receipt = attackRoll(where, creature, victim, {
          spell: false, weapon, weaponIndex: step.weaponIndex, offHand: step.offHand, label, formula: step.damage, damageKind: step.damageKind, before: () => charge()
        }) as Record<string, unknown>
      }
    } else if (key === 'grapple' || key === 'shove') {
      const victim = targets[0]
      charge()
      if (!victim) log(creature, creature.name + ' ใช้ ' + unarmedLabels[key] + ' (ไม่เลือกเป้า · DM ตัดสิน)')
      else {
        if (victim.id === creature.id) throw new Invalid('เลือกเป้าหมายอื่น')
        if (!where || !placed(where, victim.id)) throw new Invalid('ผู้ทำและเป้าหมายต้องอยู่ในฉากเดียวกัน')
        const push = key === 'shove' && options.shove === 'push'
        const dc = unarmedDc(creature)
        const label = unarmedLabels[key] + (key === 'shove' ? push ? ' · ผลัก 5 ft' : ' · Prone' : '') + ' · ' + victim.name + ' · DC ' + dc
        const warning = sizeWarning(creature, victim)
        addLog(room, { kind: 'combat', sceneId: where.id, text: creature.name + ' ใช้ ' + label + (warning ? ' · ' + warning : '') })
        // The target makes a Strength or Dexterity save (its better one); a failure offers the condition to apply.
        receipt = saveRoll(label, { total: dc, faces: [], formula: 'STR/DEX Save DC', modifier: 0 }, {
          sceneId: where.id, sourceId: creature.id, targetId: victim.id,
          cast: { ability: 'STR', bestOf: ['STR', 'DEX'], dc, targetId: victim.id, half: false, spell: unarmedLabels[key],
            ...(key === 'grapple' ? { condition: 'Grappled' } : push ? {} : { condition: 'Prone' }) }
        })
      }
    } else if (key === 'dodge') {
      charge()
      putOn(creature, { condition: dodgeCondition, sourceId: creature.id, sourceLabel: 'Dodge', ends: { at: 'start', actorId: creature.id, turns: 1 } })
      log(creature, creature.name + ' ใช้ Dodge จนถึงต้นเทิร์นถัดไป')
    } else if (key === 'help') {
      const friend = targets[0]
      if (friend?.id === creature.id) throw new Invalid('Help ให้คนอื่นเท่านั้น')
      charge()
      if (friend) {
        putOn(friend, { condition: helpCondition, sourceId: creature.id, sourceLabel: 'Help · ' + creature.name, ends: { at: 'start', actorId: creature.id, turns: 1 } })
        log(creature, creature.name + ' ใช้ Help ให้ ' + friend.name + ' (Advantage ครั้งถัดไป)')
      } else log(creature, creature.name + ' ใช้ Help (ไม่เลือกเป้า · DM ตัดสิน)')
    } else if (key === 'dash') {
      charge(use => { use.dashes = (use.dashes ?? 0) + 1 })
      log(creature, creature.name + ' ใช้ Dash · ระยะเดินเพิ่ม ' + creature.speed + ' ft')
    } else if (key === 'disengage') {
      charge(use => { use.disengaged = true })
      log(creature, creature.name + ' ใช้ Disengage')
    } else if (key === 'hide') {
      charge()
      // Stealth DC 15: a success offers Invisible for the DM to confirm on the card.
      const result = check(creature, 'Stealth', 'DEX', 'Hide · Stealth', 15)
      const roll = room.rolls[room.rolls.length - 1]
      // On the DM's queue (scene and target set): only the DM confirms it.
      roll.sceneId = sceneOf(room, creature.id) ?? roll.sceneId
      roll.targetId = creature.id
      if (result.passed) roll.offer = { condition: 'Invisible', targetId: creature.id, sourceId: creature.id, label: 'Hide', dmOnly: true }
      receipt = result.receipt
    } else if (kind === 'basic') {
      // Search, Study, Influence, Utilize: an ability check with the skill picked (Utilize may skip the roll).
      const choices = def.options?.find(option => option.key === 'skill')?.choices as Skill[] | undefined
      const skill = typeof options.skill === 'string' && choices?.includes(options.skill as Skill) ? options.skill as Skill : key === 'utilize' ? undefined : choices?.[0]
      charge()
      if (skill) receipt = check(creature, skill, commonSkills[skill], def.name + ' · ' + skill).receipt
      else log(creature, creature.name + ' ใช้ ' + def.name)
    } else if (kind === 'feature') {
      charge()
      receipt = feature(creature, key as FeatureKey, targets[0])
    } else if (kind === 'custom') {
      charge()
      receipt = custom(creature, def, targets, where)
    } else throw new Invalid('ไม่มี action นี้')
    return { ...receipt, actionId: def.id, rollIds: room.rolls.slice(from).map(roll => roll.id), warnings }
  }

  /** No target picked: the attack and its damage are rolled for the DM to decide (principle 5). */
  function untargetedAttack(creature: Actor, bonus: number, damage: string, label: string, charge: () => void) {
    charge()
    const mode = decide({ advantage: [], disadvantage: [] })
    const hit = inspired(creature, d20(bonus + d20Penalty(creature), mode.advantage, mode.disadvantage))
    saveRoll(label + ' · ' + creature.name + ' (ไม่เลือกเป้า)' + mode.note, hit, { sourceId: creature.id, outcome: hit.natural === 20 ? 'คริติคัล' : hit.natural === 1 ? 'พลาด' : undefined })
    if (!damage) return {}
    return saveRoll('Damage · ' + label, rollDice(damage, die, hit.natural === 20), { sourceId: creature.id })
  }

  /** Rage, Second Wind and Bardic Inspiration (0.13), now actions. */
  function feature(creature: Actor, key: FeatureKey, friend: Actor | undefined) {
    const sceneId = sceneOf(room, creature.id)
    if (key === 'rage') {
      // Raging can't keep Concentration; it lasts 10 rounds here (the DM ends it early if the rage stops).
      if (creature.effects?.some(effect => effect.condition === 'Concentration')) breakConcentration(room, creature, 'เข้าสู่ Rage')
      creature.effects = [...(creature.effects ?? []).filter(effect => effect.condition !== 'Raging'),
        { id: id(), condition: 'Raging', sourceId: creature.id, sourceLabel: 'Rage +' + rageDamage(levelIn(creature, 'Barbarian')), ends: { at: 'end', actorId: creature.id, turns: 10 } }]
      addLog(room, { kind: 'combat', sceneId, text: creature.name + ' เข้าสู่ Rage · ต้านทาน Bludgeoning, Piercing, Slashing · ความเสียหาย +' + rageDamage(levelIn(creature, 'Barbarian')) })
      return {}
    }
    if (key === 'secondWind') {
      const level = levelIn(creature, 'Fighter')
      const face = die(10)
      const before = creature.hp
      heal(creature, face + level)
      addLog(room, { kind: 'hp', sceneId, text: creature.name + ' ใช้ Second Wind ฟื้น ' + (creature.hp - before) + ' HP' })
      return saveRoll('Second Wind · ' + creature.name, { formula: '1d10+' + level, faces: [face], modifier: level, total: face + level })
    }
    const sides = bardicDie(levelIn(creature, 'Bard'))
    if (!friend) { addLog(room, { kind: 'combat', sceneId, text: creature.name + ' ใช้ Bardic Inspiration d' + sides + ' (ไม่เลือกเป้า · DM ตัดสิน)' }); return {} }
    friend.effects = [...(friend.effects ?? []).filter(effect => effect.condition !== 'Inspired'),
      { id: id(), condition: 'Inspired', sourceId: creature.id, sourceLabel: 'Bardic Inspiration d' + sides }]
    addLog(room, { kind: 'combat', sceneId, text: creature.name + ' ให้ Bardic Inspiration d' + sides + ' แก่ ' + friend.name })
    return {}
  }

  /** A custom action's steps: an attack, a save, or plain damage at each target, then healing and a note. */
  function custom(creature: Actor, def: ActionDef, targets: Actor[], where: Scene | undefined) {
    let receipt: Record<string, unknown> = {}
    for (const step of def.steps) {
      if (step.kind === 'attack') {
        if (!targets.length) receipt = untargetedAttack(creature, step.bonus, step.damage, def.name, () => {})
        for (const victim of targets) {
          if (!where || !placed(where, victim.id)) throw new Invalid(victim.name + ' ไม่อยู่ในฉากนี้')
          receipt = attackRoll(where, creature, victim, { spell: Boolean(step.spell), bonus: step.bonus, formula: step.damage || '0', damageKind: step.damageKind, label: def.name }) as Record<string, unknown>
        }
      } else if (step.kind === 'save') {
        const ability = step.abilities[0]
        if (!targets.length) receipt = saveRoll(def.name + ' · ' + ability + ' Save DC ' + step.dc, { total: step.dc, faces: [], formula: ability + ' Save DC', modifier: 0 }, { sourceId: creature.id })
        for (const victim of targets) {
          receipt = saveRoll(def.name + ' · ' + victim.name, { total: step.dc, faces: [], formula: ability + ' Save DC', modifier: 0 }, {
            sceneId: where?.id, sourceId: creature.id, targetId: victim.id,
            cast: { ability, dc: step.dc, targetId: victim.id, half: step.half === true, spell: def.name, ...(step.damage ? { damage: step.damage } : {}),
              ...(step.condition ? { condition: step.condition } : {}), ...(step.damageKind ? { damageKind: step.damageKind } : {}) }
          })
        }
      } else if (step.kind === 'damage') {
        if (!targets.length || !where) receipt = saveRoll('Damage · ' + def.name, rollDice(step.formula), { sourceId: creature.id })
        for (const victim of where ? targets : []) receipt = pendingDamage(where!, victim, def.name + ' · ' + victim.name, rollDice(step.formula), { sourceId: creature.id, damageKind: step.damageKind }) as Record<string, unknown>
      } else if (step.kind === 'heal') {
        for (const friend of targets.length ? targets : [creature]) {
          const result = rollDice(step.formula)
          const before = friend.hp
          heal(friend, Math.max(0, result.total))
          addLog(room, { kind: 'hp', sceneId: sceneOf(room, friend.id), text: friend.name + ' ฟื้น ' + (friend.hp - before) + ' HP จาก ' + def.name })
          receipt = saveRoll('Healing · ' + def.name + ' · ' + friend.name, result, { sourceId: creature.id, targetId: friend.id })
        }
      } else if (step.kind === 'note') log(creature, creature.name + ' ใช้ ' + def.name + (step.text !== def.name ? ' · ' + step.text : ''))
    }
    return receipt
  }

  /** Read a custom action from a command; throws on anything malformed. */
  function parseCustom(value: unknown): CustomAction {
    const input = record(value)
    const cost = costs.includes(input.cost as ActionCost) ? input.cost as ActionCost : 'action'
    const formula = (raw: unknown) => { const result = text(raw, 40); parseDice(result); return result }
    const kindOf = (raw: unknown) => typeof raw === 'string' && Object.hasOwn(damageKinds, raw) ? raw as keyof typeof damageKinds : undefined
    const ability = (raw: unknown) => { if (!abilityList.includes(raw as Ability)) throw new Invalid('เลือกค่าความสามารถ'); return raw as Ability }
    const action: CustomAction = { id: typeof input.id === 'string' && /^[\w-]{1,40}$/.test(input.id) ? input.id : id(), name: text(input.name, 60), cost }
    if (!action.name) throw new Invalid('ตั้งชื่อ action')
    if (input.text) action.text = text(input.text, 400)
    if (input.consumes !== undefined) {
      const consumes = record(input.consumes)
      action.consumes = {
        ...(consumes.resource ? { resource: text(consumes.resource, 40), amount: number(consumes.amount ?? 1, 1, 20) } : {}),
        ...(consumes.slotLevel ? { slotLevel: number(consumes.slotLevel, 1, 9), ...(consumes.pact === true ? { pact: true } : {}) } : {})
      }
    }
    if (input.attack !== undefined) {
      const attack = record(input.attack)
      action.attack = { bonus: attack.bonus === 'spell' ? 'spell' : number(attack.bonus, -10, 30), ...(attack.damage ? { damage: formula(attack.damage) } : {}),
        ...(kindOf(attack.damageKind) ? { damageKind: kindOf(attack.damageKind) } : {}) }
    } else if (input.save !== undefined) {
      const save = record(input.save)
      action.save = { ability: ability(save.ability), dc: save.dc === 'spell' ? 'spell' : number(save.dc, 1, 40), ...(save.damage ? { damage: formula(save.damage) } : {}),
        ...(kindOf(save.damageKind) ? { damageKind: kindOf(save.damageKind) } : {}), ...(save.half === true ? { half: true } : {}),
        ...(save.condition ? { condition: text(save.condition, 40) } : {}) }
    } else if (input.damage !== undefined) {
      const damage = record(input.damage)
      action.damage = { formula: formula(damage.formula), ...(kindOf(damage.damageKind) ? { damageKind: kindOf(damage.damageKind) } : {}) }
    }
    if (input.heal) action.heal = formula(input.heal)
    if (['none', 'self', 'creature', 'ally', 'enemy'].includes(input.target as string)) action.target = input.target as CustomAction['target']
    return action
  }

  /** The legacy commands, now the same path as the Action Bar. */
  const run = (creature: Actor, actionId: string, targetIds: string[], options: Record<string, unknown> = {}) => {
    owns(member, creature)
    const def = findAction(creature, actionId)
    if (!def) throw new Invalid('ไม่มี action นี้ในชีต')
    return perform(creature, def, targetIds.map(key => get(room.actors, key)), options)
  }

  switch (command.type) {
    case 'useAction': {
      const creature = actor()
      const ids = Array.isArray(command.targetIds) ? [...new Set(command.targetIds.filter((key): key is string => typeof key === 'string'))].slice(0, 12) : []
      const options = command.options === undefined ? {} : record(command.options)
      return run(creature, text(command.actionId, 80), ids, options)
    }
    case 'customAction': {
      const creature = actor()
      owns(member, creature)
      const list = creature.customActions ?? []
      if (command.deleteId !== undefined) {
        if (!list.some(item => item.id === command.deleteId)) throw new Invalid('ไม่พบ action นี้')
        creature.customActions = list.filter(item => item.id !== command.deleteId)
        return {}
      }
      const action = parseCustom(command.action)
      const index = list.findIndex(item => item.id === action.id)
      if (index < 0 && list.length >= customActionLimit) throw new Invalid('Custom action ได้สูงสุด ' + customActionLimit + ' รายการ')
      creature.customActions = index < 0 ? [...list, action] : list.map((item, at) => at === index ? action : item)
      return { actionId: 'custom:' + action.id }
    }
    case 'unarmed': {
      const creature = actor()
      if (command.option !== 'grapple' && command.option !== 'shove') throw new Invalid('เลือก Grapple หรือ Shove')
      const victim = get(room.actors, command.targetId)
      if (victim.id === creature.id) throw new Invalid('เลือกเป้าหมายอื่น')
      return run(creature, 'basic:' + command.option, [victim.id], { shove: command.shove })
    }
    case 'dodge': return run(actor(), 'basic:dodge', [])
    case 'help': {
      const friend = get(room.actors, command.targetId)
      return run(actor(), 'basic:help', [friend.id])
    }
    case 'classFeature': {
      const creature = actor()
      const feature = command.feature as FeatureKey
      if (!Object.hasOwn(featureResource, feature)) throw new Invalid('เลือกความสามารถของคลาส')
      if (!creature.resources?.some(entry => entry.name === featureResource[feature])) throw new Invalid('ไม่มี ' + featureResource[feature] + ' เหลือ')
      const friend = feature === 'bardicInspiration' ? get(room.actors, command.targetId) : undefined
      if (friend && friend.id === creature.id) throw new Invalid('Bardic Inspiration ให้คนอื่นเท่านั้น')
      return run(creature, 'feature:' + feature, friend ? [friend.id] : [])
    }
    case 'moveMark': {
      // Hunter's Mark moves to a new creature (the old one dropped to 0 HP) with a Bonus Action, while Concentration holds.
      const creature = actor()
      owns(member, creature)
      const victim = get(room.actors, command.targetId)
      if (victim.id === creature.id) throw new Invalid('เลือกเป้าหมายอื่น')
      if (!creature.effects?.some(effect => effect.condition === 'Concentration' && isHuntersMark(effect.sourceLabel ?? ''))) throw new Invalid(creature.name + ' ไม่ได้ตั้งสมาธิกับ Hunter’s Mark')
      if (markedBy(creature.id, victim)) throw new Invalid(victim.name + ' ถูก mark อยู่แล้ว')
      // The plan (0.30): the mark moves only once its creature has dropped to 0 HP (or left the table).
      const living = room.actors.find(marked => markedBy(creature.id, marked) && marked.hp > 0 && marked.life !== 'dead')
      if (living) throw new Invalid('ย้าย Hunter’s Mark ได้เมื่อ ' + living.name + ' ลดเหลือ 0 HP')
      for (const marked of room.actors) if (markedBy(creature.id, marked)) marked.effects = marked.effects!.filter(effect => !(effect.condition === markCondition && effect.sourceId === creature.id))
      chargeUse(fightOf(creature), creature.id, 'bonus')
      putOn(victim, { condition: markCondition, sourceId: creature.id, sourceLabel: 'Hunter’s Mark', concentration: true })
      log(creature, creature.name + ' ย้าย Hunter’s Mark ไปที่ ' + victim.name)
      return {}
    }
    default: return unhandled
  }
}

/** The weapon or off-hand action id for a sheet attack command (`sheetRoll` attack is a wrapper over useAction). */
export const weaponActionId = (weaponIndex: number | undefined, offHand: boolean) =>
  weaponIndex === undefined ? 'weapon:main' : (offHand ? 'offhand:' : 'weapon:') + weaponIndex
