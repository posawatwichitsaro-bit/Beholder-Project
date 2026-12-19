import type { Actor, Member } from '../../../shared/model.ts'

const lowHpThreshold = 0.25

/** Read only the viewer's held snapshot. The most injured owned PC sets the edge. */
export function lowHpEdge(me: Pick<Member, 'role' | 'id'>, actors: Pick<Actor, 'ownerId' | 'temp' | 'kind' | 'hp' | 'maxHp'>[]) {
  if (me.role !== 'player') return
  let fraction = 1
  for (const actor of actors) {
    if (actor.ownerId === me.id && actor.kind === 'pc' && !actor.temp && actor.maxHp > 0) {
      fraction = Math.min(fraction, actor.hp / actor.maxHp)
    }
  }
  if (fraction > lowHpThreshold) return
  return fraction <= 0 ? { down: true, opacity: 0.9 }
    : { down: false, opacity: 0.32 + 0.36 * (1 - fraction / lowHpThreshold) }
}
