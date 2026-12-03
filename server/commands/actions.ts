import type { Actor, Effect } from '../../shared/model.ts'
import { Invalid } from '../rules.ts'
import { freshUse } from '../../shared/economy.ts'
import type { TurnUse } from '../../shared/economy.ts'
import { dodgeCondition, helpCondition, isHuntersMark, markCondition, markedBy, sizeWarning, unarmedDc, unarmedLabels } from '../../shared/combatActions.ts'
import { id, get, addLog, sceneOf, unhandled } from '../commandKit.ts'
import type { CommandContext } from '../commands.ts'

/**
 * 0.30 combat actions (shared/combatActions.ts): Grapple and Shove (an Unarmed Strike in place of one attack),
 * Dodge and Help (an Action each), and moving Hunter's Mark (a Bonus Action). Counted, never blocked.
 */
export function actionCommand(ctx: CommandContext): unknown {
  const { room, member, command, active, actor, owns, noteUse, saveRoll } = ctx
  /** Count an Action or a Bonus Action for a creature in a fight (any scene it fights in). */
  const spend = (creature: Actor, kind: 'action' | 'bonus') => {
    const fight = room.scenes.find(scene => scene.combat?.order.some(entry => entry.actorId === creature.id))
    if (!fight?.combat) return
    const use: TurnUse = { ...freshUse(), ...fight.combat.uses?.[creature.id] }
    if (kind === 'bonus') use.bonus++
    else use.manualActions++
    fight.combat.uses = { ...fight.combat.uses, [creature.id]: use }
  }
  /** Replace any `condition` effect `sourceId` put on `creature` with a fresh one. */
  const putOn = (creature: Actor, effect: Omit<Effect, 'id'>) => {
    creature.effects = [...(creature.effects ?? []).filter(item => !(item.condition === effect.condition && item.sourceId === effect.sourceId)), { id: id(), ...effect }]
  }
  switch (command.type) {
    case 'unarmed': {
      const target = active()
      const creature = actor()
      owns(member, creature)
      const victim = get(room.actors, command.targetId)
      if (victim.id === creature.id) throw new Invalid('เลือกเป้าหมายอื่น')
      if (![creature.id, victim.id].every(key => target.tokens.some(token => token.actorId === key))) throw new Invalid('ผู้ทำและเป้าหมายต้องอยู่ในฉากเดียวกัน')
      const option = command.option
      if (option !== 'grapple' && option !== 'shove') throw new Invalid('เลือก Grapple หรือ Shove')
      const push = option === 'shove' && command.shove === 'push'
      noteUse(target, creature.id, 'weapon')
      const dc = unarmedDc(creature)
      const label = unarmedLabels[option] + (option === 'shove' ? push ? ' · ผลัก 5 ft' : ' · Prone' : '') + ' · ' + victim.name + ' · DC ' + dc
      const warning = sizeWarning(creature, victim)
      addLog(room, { kind: 'combat', sceneId: target.id, text: creature.name + ' ใช้ ' + label + (warning ? ' · ' + warning : '') })
      // The target makes a Strength or Dexterity save (its better one); a failure offers the condition to apply.
      return saveRoll(label, { total: dc, faces: [], formula: 'STR/DEX Save DC', modifier: 0 }, {
        sceneId: target.id, sourceId: creature.id, targetId: victim.id,
        cast: { ability: 'STR', bestOf: ['STR', 'DEX'], dc, targetId: victim.id, half: false, spell: unarmedLabels[option],
          ...(option === 'grapple' ? { condition: 'Grappled' } : push ? {} : { condition: 'Prone' }) }
      })
    }
    case 'dodge': {
      const creature = actor()
      owns(member, creature)
      spend(creature, 'action')
      putOn(creature, { condition: dodgeCondition, sourceId: creature.id, sourceLabel: 'Dodge', ends: { at: 'start', actorId: creature.id, turns: 1 } })
      addLog(room, { kind: 'combat', sceneId: sceneOf(room, creature.id), text: creature.name + ' ใช้ Dodge จนถึงต้นเทิร์นถัดไป' })
      return {}
    }
    case 'help': {
      const creature = actor()
      owns(member, creature)
      const friend = get(room.actors, command.targetId)
      if (friend.id === creature.id) throw new Invalid('Help ให้คนอื่นเท่านั้น')
      spend(creature, 'action')
      putOn(friend, { condition: helpCondition, sourceId: creature.id, sourceLabel: 'Help · ' + creature.name, ends: { at: 'start', actorId: creature.id, turns: 1 } })
      addLog(room, { kind: 'combat', sceneId: sceneOf(room, creature.id), text: creature.name + ' ใช้ Help ให้ ' + friend.name + ' (Advantage ครั้งถัดไป)' })
      return {}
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
      spend(creature, 'bonus')
      putOn(victim, { condition: markCondition, sourceId: creature.id, sourceLabel: 'Hunter’s Mark', concentration: true })
      addLog(room, { kind: 'combat', sceneId: sceneOf(room, creature.id), text: creature.name + ' ย้าย Hunter’s Mark ไปที่ ' + victim.name })
      return {}
    }
    default: return unhandled
  }
}
