import type { Actor, Effect, Sheet } from './model.ts'
import { sizes } from './model.ts'
import { abilityModifier } from './characterStats.ts'

/**
 * 0.30 combat actions (SRD 5.2.1): Hunter's Mark, the Unarmed Strike options Grapple and Shove, Dodge and Help.
 * Like the 0.29 riders they count and offer; the DM keeps the final say (size limits only warn).
 */

/** The effect Hunter's Mark leaves on its target; `sourceId` is the caster. */
export const markCondition = 'Marked'
export const isHuntersMark = (spellName: string) => /^Hunter['’]s Mark$/i.test(spellName.trim())
/** The creature `casterId` has marked right now, if any. */
export const markedBy = (casterId: string | undefined, creature: { effects?: Effect[] } | undefined) =>
  Boolean(casterId && creature?.effects?.some(effect => effect.condition === markCondition && effect.sourceId === casterId))

/** Dodge until the start of your next turn; Help until the helped creature's next attack roll or ability check. */
export const dodgeCondition = 'Dodging'
export const helpCondition = 'Helped'

export type UnarmedOption = 'grapple' | 'shove'
export type ShoveResult = 'prone' | 'push'
export const unarmedLabels: Record<UnarmedOption, string> = { grapple: 'Grapple', shove: 'Shove' }

/** Unarmed Strike save DC: 8 + Strength modifier + Proficiency Bonus. */
export const unarmedDc = (sheet: Pick<Sheet, 'abilities' | 'proficiency'>) => 8 + abilityModifier(sheet.abilities.STR) + sheet.proficiency

/** Grapple and Shove work on a target no more than one size larger: a warning text when it is bigger, else undefined. */
export function sizeWarning(attacker: Pick<Actor, 'size'>, target: Pick<Actor, 'size' | 'name'>) {
  const order = Object.keys(sizes)
  const gap = order.indexOf(target.size) - order.indexOf(attacker.size)
  return gap > 1 ? target.name + ' ใหญ่กว่าเกินหนึ่งขนาด (กติกาไม่ให้ทำ · DM ตัดสิน)' : undefined
}
