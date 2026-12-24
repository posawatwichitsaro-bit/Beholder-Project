import { areaContains, areaOutline } from '../../shared/area.ts'
import type { Area } from '../../shared/area.ts'
import { parseSlots } from '../../shared/conditions.ts'
import { sizes } from '../../shared/model.ts'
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
 *
 * A cast from the sheet (loop r5) stays open with its slot and targets after a lost answer, so it is the same one only
 * with those unchanged. A spell on the Action Bar has both keys: its own, and that of the same cast from the sheet.
 * An area is the same cast wherever it is drawn again, and as its creatures ticked by hand (loop r6).
 */
export function pressKeys(command: Record<string, unknown>, room: Snapshot): string[] {
  const actions = command.type === 'useAction' ? barAction(command, room) : command.type === 'sheetRoll' ? [sheetAttack(command)] : command.type === 'cast' ? sheetCast(command, room) : []
  const fight = room.scenes.find(item => item.id === (command.sceneId ?? room.activeSceneId))?.combat
  return actions.flatMap(action => action ? [JSON.stringify([room.id, command.sceneId, fight?.id, fight?.round, fight?.turn, command.actorId, action])] : [])
}
function barAction({ actionId, options, sceneId, targetIds, area }: Record<string, unknown>, room: Snapshot) {
  const action = sameAction(String(actionId))
  return action.startsWith('spell:') ? [action, ...sheetCast({ ...options as object, spellId: action.slice('spell:'.length), sceneId, targetIds, area }, room)] : [action]
}
/**
 * Which spell, slot and targets. An area is drawn anew by hand on a second try, so where it lies does not tell two casts
 * apart; it also goes by the creatures in it, which may be ticked instead.
 */
function sheetCast({ spellId, slotLevel, pact, ritual, sceneId, targetIds, area }: Record<string, unknown>, room: Snapshot) {
  const cast = (targets: unknown) => 'cast:' + JSON.stringify([spellId, slotLevel ?? 0, pact === true, ritual === true, targets])
  const creatures = (ids: string[]) => cast([...new Set(ids)].sort())
  if (!area) return [creatures(targetIds as string[] ?? [])]
  const caught = caughtIn(area as Area, sceneId, room)
  return [cast('area'), ...(caught.length ? [creatures(caught)] : [])]
}
/** The creatures in an area, as `spellTargets` on the server picks them, among those this screen shows. */
function caughtIn(area: Area, sceneId: unknown, room: Snapshot) {
  const outline = areaOutline(area)
  return (room.scenes.find(item => item.id === (sceneId ?? room.activeSceneId))?.tokens ?? []).flatMap(({ actorId, x, y }) => {
    const creature = room.publicActors.find(item => item.id === actorId)
    const dead = creature?.lootable || room.actors.find(item => item.id === actorId)?.life === 'dead'
    const half = creature ? sizes[creature.size] / 2 : 0
    return creature && !dead && areaContains(outline, { x: x + half, y: y + half }) ? [actorId] : []
  })
}

export type Slot = { level: number; pact: boolean }
/** Which casts of a spell belong together: by whom, and on which turn of their fight. */
export function castOf(actorId: unknown, spellId: unknown, room: Snapshot) {
  const fight = room.scenes.find(item => item.combat?.order.some(entry => entry.actorId === actorId))?.combat
  return JSON.stringify([room.id, fight?.id, fight?.round, fight?.turn, actorId, spellId])
}
/** How many of a creature's slots of this kind are left, as this screen knows it. */
export function slotsLeft(actorId: unknown, { level, pact }: Slot, room: Snapshot) {
  const actor = room.actors.find(item => item.id === actorId)
  return parseSlots((pact ? actor?.pactSlots : actor?.slots) ?? '')?.find(item => item.level === level)?.left ?? 0
}
/** The slot a press spends on a spell, from the sheet or the Action Bar; nothing for a cantrip, a ritual or anything else. */
export function slotOf(command: Record<string, unknown>, room: Snapshot): { cast: string; slot: Slot } | undefined {
  const action = String(command.actionId)
  const bar = command.type === 'useAction' && action.startsWith('spell:')
  if (!bar && command.type !== 'cast') return undefined
  const { slotLevel, pact, ritual } = (bar ? command.options ?? {} : command) as Record<string, unknown>
  if (!slotLevel || ritual) return undefined
  return { cast: castOf(command.actorId, bar ? action.slice('spell:'.length) : command.spellId, room), slot: { level: Number(slotLevel), pact: pact === true } }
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
