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
 * An area is the same cast wherever it is drawn again, and as its creatures ticked by hand (loop r6); see also `sameCast`.
 */
export function pressKeys(command: Record<string, unknown>, room: Snapshot): string[] {
  const cast = castOn(command, room)
  const actions = [command.type === 'useAction' ? sameAction(String(command.actionId)) : command.type === 'sheetRoll' ? sheetAttack(command) : command.type === 'castSave' ? handCast(command) : undefined,
    // An area is drawn anew by hand on a second try, so where it lies does not tell two casts apart.
    ...(cast?.area ? [cast.spell + 'area'] : []), ...(cast && (cast.on.length || !cast.area) ? [cast.spell + JSON.stringify(cast.on)] : [])]
  return actions.flatMap(action => action ? [pressedOn(command, room) + action] : [])
}
/** Who acts, and on which turn of their fight. */
function pressedOn({ sceneId, actorId }: Record<string, unknown>, room: Snapshot) {
  const fight = room.scenes.find(item => item.id === (sceneId ?? room.activeSceneId))?.combat
  return JSON.stringify([room.id, sceneId, fight?.id, fight?.round, fight?.turn, actorId])
}
/** A cast of a catalog spell, pressed on the sheet or the Action Bar. */
function castFrom(command: Record<string, unknown>): Record<string, unknown> | undefined {
  if (command.type === 'cast') return command
  const action = String(command.actionId)
  return command.type === 'useAction' && action.startsWith('spell:') ? { ...command.options as object, ...command, spellId: action.slice('spell:'.length) } : undefined
}
/**
 * A cast by its caster, turn, spell and slot (`spell`), and the creatures it is on: ticked, or in the area as this screen
 * showed it. Beside them, as the screen was then: everyone in the scene (`here`), and those dead or perhaps dead (`down`).
 */
export type CastOn = { spell: string; area: boolean; on: string[]; here: string[]; down: string[] }
export function castOn(command: Record<string, unknown>, room: Snapshot): CastOn | undefined {
  const cast = castFrom(command)
  if (!cast) return undefined
  const { spellId, slotLevel, pact, ritual, sceneId, targetIds, area } = cast
  const here = room.scenes.find(item => item.id === (sceneId ?? room.activeSceneId))?.tokens.map(token => token.actorId) ?? []
  return { spell: pressedOn(command, room) + 'cast:' + JSON.stringify([spellId, slotLevel ?? 0, pact === true, ritual === true]), area: Boolean(area),
    on: [...new Set(area ? caughtIn(area as Area, sceneId, room) : targetIds as string[] ?? [])].sort(), here, down: here.filter(id => knownDead(id, room) || maybeDead(id, room)) }
}
/**
 * Whether a cast may be an earlier one with no answer, tried again (loop r7). An area is the same cast wherever it is drawn
 * again, and as its creatures ticked by hand. A creature may be missing on one side if it was or is dead, or has left the
 * scene: the area passed over it, or it can no longer be picked. Someone else's character at 0 HP counts as dead here: this
 * screen is not told whether it is, so neither may the answer. A wanted cast is one more press.
 */
export function sameCast(was: CastOn, now: CastOn): boolean {
  if (was.spell !== now.spell) return false
  if (was.area && now.area) return true
  const added = now.on.filter(id => !was.on.includes(id)), missing = was.on.filter(id => !now.on.includes(id))
  if (added.length === now.on.length) return false
  const lostSince = (id: string) => !now.here.includes(id) || (now.down.includes(id) && !was.down.includes(id))
  // Ticked both times: whoever was added or taken off was meant to be, unless it could not be ticked again.
  if (!was.area && !now.area) return !added.length && missing.every(lostSince)
  return (now.area || !added.length) && [...added, ...missing].every(id => was.down.includes(id) || lostSince(id))
}
const knownDead = (id: string, room: Snapshot) =>
  Boolean(room.publicActors.find(item => item.id === id)?.lootable || room.actors.find(item => item.id === id)?.life === 'dead')
const maybeDead = (id: string, room: Snapshot) => room.publicActors.find(item => item.id === id)?.hp === 0 && !room.actors.some(item => item.id === id)
/** The sheet's own form for a spell that is not in the catalog: the same when nothing on it was changed. */
const handCast = ({ label, ability, half, formula, targetId, slotLevel, pact }: Record<string, unknown>) =>
  'castSave:' + JSON.stringify([String(label).trim(), ability, half === true, formula, targetId, slotLevel ?? 0, pact === true])
/** The name `castOf` knows such a spell by. */
export const handSpell = (label: string) => 'castSave:' + label.trim()
/** The creatures in an area, as `spellTargets` on the server picks them, among those this screen shows. */
function caughtIn(area: Area, sceneId: unknown, room: Snapshot) {
  const outline = areaOutline(area)
  return (room.scenes.find(item => item.id === (sceneId ?? room.activeSceneId))?.tokens ?? []).flatMap(({ actorId, x, y }) => {
    const creature = room.publicActors.find(item => item.id === actorId)
    const half = creature ? sizes[creature.size] / 2 : 0
    return creature && !knownDead(actorId, room) && areaContains(outline, { x: x + half, y: y + half }) ? [actorId] : []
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
  const cast = command.type === 'castSave' ? { ...command, spellId: handSpell(String(command.label)) } : castFrom(command)
  const { slotLevel, pact, ritual, spellId } = (cast ?? {}) as Record<string, unknown>
  if (!slotLevel || ritual) return undefined
  return { cast: castOf(command.actorId, spellId, room), slot: { level: Number(slotLevel), pact: pact === true } }
}
/** What a press outside the Action Bar does there, by the bar's name for it; nothing for what the bar does not have. */
export const barName = (command: Record<string, unknown>) =>
  command.type === 'cast' ? 'spell:' + command.spellId : command.type === 'sheetRoll' ? sheetAttack(command) : undefined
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
