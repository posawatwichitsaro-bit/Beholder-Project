import type { Actor, Combat } from '../../../shared/model.ts'

/**
 * Whether every foe in this fight is at 0 HP, so the DM can be offered its end. A creature a player placed
 * (a summon, `placedBy`) fights for the party. A fight without foes never counts as won.
 * Only the turn order counts: a foe on the board but outside it, hidden reinforcements too, does not hold the offer back.
 */
export function foesDown(combat: Pick<Combat, 'order'>, actors: Pick<Actor, 'id' | 'kind' | 'hp' | 'placedBy'>[], dmId: string) {
  const fighting = new Set(combat.order.map(entry => entry.actorId))
  const foes = actors.filter(actor => fighting.has(actor.id) && actor.kind === 'monster' && (!actor.placedBy || actor.placedBy === dmId))
  return foes.length > 0 && foes.every(actor => actor.hp === 0)
}
