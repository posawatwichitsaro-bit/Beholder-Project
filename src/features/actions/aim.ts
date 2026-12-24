import { actionWarnings } from '../../../shared/actions.ts'
import type { ActionState, UseActionOptions } from '../../../shared/actions.ts'
import { beamsAt } from '../../../shared/spellActions.ts'
import type { Actor } from '../../../shared/model.ts'
import type { BarAction } from './types.ts'

/** The board's targeting mode while an action waits for its targets (Board reads it). */
export type Aim = {
  actorId: string; def: BarAction; options: UseActionOptions; picked: string[]
  /** 0.31 QA: its options (Shove, the skill, 0.32 the slot…) were already chosen; from the token menu they are asked first. */
  asked?: boolean
}

export const needsTarget = (def: Pick<BarAction, 'target'>) => def.target === 'enemy' || def.target === 'ally' || def.target === 'creature'

/** How many targets one use takes. */
export const maxTargets = (def: Pick<BarAction, 'target' | 'maxTargets'>) => def.target === 'none' || def.target === 'self' ? 0 : def.maxTargets ?? 1

/**
 * 0.32: the action as it goes out once its options are set. Darts and beams: as many targets as the picked
 * slot throws (beamsAt); the warnings and the HUD then count against that.
 */
export function withOptions(def: BarAction, options: UseActionOptions): BarAction {
  const beams = def.spell?.beams ? beamsAt(def, options.ritual ? def.spell.level : options.slotLevel ?? def.spell.level) : undefined
  const count = beams ?? (def.spell?.targetPerSlot && options.slotLevel ? 1 + Math.max(0, options.slotLevel - def.spell.level) : undefined)
  return count && count !== def.maxTargets ? { ...def, maxTargets: count } : def
}

type PickState = Omit<ActionState, 'actors'> & { actors?: Pick<Actor, 'id' | 'size' | 'name' | 'kind'>[] }

/** What picking these targets adds to think about: a warning the button did not show yet (out of range), or the wrong side. */
export function pickWarnings(aim: Aim, state: PickState): string[] {
  const known = new Set(actionWarnings(aim.def, state).map(item => item.text))
  const added = actionWarnings(aim.def, state, aim.picked).map(item => item.text).filter(text => !known.has(text))
  const wrong = [...new Set(aim.picked)].flatMap(id => {
    const target = id === aim.actorId ? undefined : state.actors?.find(item => item.id === id)
    if (!target) return []
    const foe = (target.kind === 'monster') !== (state.actor.kind === 'monster')
    return aim.def.target === 'enemy' && !foe ? ['⚠ ' + target.name + ' เป็นฝ่ายเดียวกัน'] : aim.def.target === 'ally' && foe ? ['⚠ ' + target.name + ' เป็นฝ่ายตรงข้าม'] : []
  })
  return [...new Set([...added, ...wrong])]
}

/** One target is the whole choice: the click sends it, unless there is something to think about (then it waits for a confirm). */
export const sendsOnPick = (aim: Aim, state: PickState) => maxTargets(aim.def) === 1 && aim.picked.length === 1 && !pickWarnings(aim, state).length

/** What a click on a token does in targeting mode (Board calls it). */
export function aimPick(aim: Aim, actorId: string): Aim {
  if (actorId === aim.actorId && aim.def.target !== 'ally' && aim.def.target !== 'creature') return aim
  const max = maxTargets(aim.def)
  // A single-target action swaps its target (or clears it on a second click).
  if (max <= 1) return { ...aim, picked: aim.picked.includes(actorId) ? [] : [actorId] }
  // 0.32 darts, rays, beams and Flurry: every click is one more, the same creature too; once all are placed the oldest moves.
  if (aim.def.repeatTargets) return { ...aim, picked: [...aim.picked, actorId].slice(-max) }
  // Several creatures (Bless): a click toggles one in or out.
  if (aim.picked.includes(actorId)) return { ...aim, picked: aim.picked.filter(item => item !== actorId) }
  return { ...aim, picked: [...aim.picked, actorId].slice(-max) }
}
