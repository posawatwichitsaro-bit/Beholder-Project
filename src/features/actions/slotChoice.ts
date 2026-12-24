import type { ActionDef, UseActionOptions } from '../../../shared/actions.ts'
import type { Slot } from '../../state/resend.ts'

/** Does pressing this action open the option panel first? */
export const asksOptions = (def: ActionDef, fighting: boolean, unsure?: Slot) => Boolean(def.spell?.ritual && !fighting) || Boolean(def.options?.length && !onlySlot(def, unsure))

/**
 * The options of a spell with nothing to choose: its slot is the only choice and one kind of slot is left — its own
 * level, or Pact Magic. A higher slot is never spent without asking, and neither is one that isn't there.
 * A spell with no target or area to pick next keeps its panel: one press on the bar must not spend the slot by itself.
 * `unsure`: the slot of an earlier cast that got no answer. Another one is never spent without asking either (loop r6).
 */
export function onlySlot(def: ActionDef, unsure?: Slot): UseActionOptions | undefined {
  const [option, ...others] = def.options ?? []
  if (!def.spell || option?.key !== 'slot' || others.length) return undefined
  if (!def.spell.area && (def.target === 'self' || def.target === 'none')) return undefined
  const left = option.choices.filter(choice => choice.left > 0)
  if (left.length !== 1 || !(left[0].pact || left[0].level === def.spell.level)) return undefined
  if (unsure && (unsure.level !== left[0].level || unsure.pact !== left[0].pact)) return undefined
  return { slotLevel: left[0].level, ...(left[0].pact ? { pact: true } : {}) }
}
