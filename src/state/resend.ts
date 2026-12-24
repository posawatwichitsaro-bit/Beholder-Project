import type { Snapshot } from '../../shared/model.ts'

/**
 * A press the server turned away because someone else's change crossed it on the wire (409: nothing was done).
 * An action or a roll goes out once more by itself when what it was pressed on still stands; the server checks every
 * rule again. Turn buttons never do: pressed twice they would skip someone.
 */
export const resendable = new Set(['roll', 'sheetRoll', 'useAction'])
export function mayResend(command: Record<string, unknown>, before: Snapshot, now: Snapshot): boolean {
  if (!resendable.has(String(command.type))) return false
  if (command.type === 'roll') return true
  if (command.type === 'sheetRoll' && ['check', 'save', 'initiative'].includes(String(command.rollType))) return true
  return JSON.stringify(footing(command, before)) === JSON.stringify(footing(command, now))
}

/**
 * What makes a press of an action "the same one again": who acts, with what, on which turn. Not the target, which a
 * second try may pick anew. The sheet's main attack and its weapons are one Attack, whether pressed on the sheet, on the
 * Action Bar or with a key.
 */
export function pressKey(command: Record<string, unknown>, room: Snapshot): string | undefined {
  const action = command.type === 'useAction' ? sameAction(String(command.actionId)) : command.type === 'sheetRoll' ? sheetAttack(command) : undefined
  if (!action) return undefined
  const fight = room.scenes.find(item => item.id === (command.sceneId ?? room.activeSceneId))?.combat
  return JSON.stringify([room.id, command.sceneId, fight?.id, fight?.round, fight?.turn, command.actorId, action])
}
/** The attack or damage a sheet roll makes, by the Action Bar's names (loop r4); nothing for a check, a save or another roll. */
function sheetAttack({ rollType, weaponIndex, offHand }: Record<string, unknown>) {
  if (rollType === 'attack') return offHand ? 'offhand:' + weaponIndex : 'weapon'
  if (rollType === 'damage') return 'damage:' + (weaponIndex ?? 'main')
  return rollType === 'spellAttack' ? rollType : undefined
}
export const sameAction = (actionId: string) => actionId.startsWith('weapon:') ? 'weapon' : actionId

/** What the player decided on: whose turn it is, the attacks on the sheet, and where everyone involved stands (or lies). */
function footing(command: Record<string, unknown>, room: Snapshot) {
  const scene = room.scenes.find(item => item.id === (command.sceneId ?? room.activeSceneId))
  const fight = scene?.combat
  const involved = [command.actorId, command.targetId, ...(Array.isArray(command.targetIds) ? command.targetIds : [])].filter(Boolean)
  return {
    scene: room.activeSceneId,
    turn: fight ? [fight.id, fight.round, fight.turn] : [],
    // Attacks go by their place in the list.
    attacks: room.actors.find(actor => actor.id === command.actorId)?.attacks?.map(attack => [attack.name, attack.bonus, attack.damage]),
    involved: involved.map(id => {
      const token = scene?.tokens.find(item => item.actorId === id)
      return [id, token?.x, token?.y, room.publicActors.find(actor => actor.id === id)?.hp === 0]
    })
  }
}
