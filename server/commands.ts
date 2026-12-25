import { isLayer, isLocked, sceneForPlayer } from '../shared/layers.ts'
import type { Layer, LayerSettings } from '../shared/layers.ts'
import { abilities, blankSheet, damageKinds, nextLivingTurn, noteLimit, objectOwner, sizes, controlsActor, deathSaveLabel } from '../shared/model.ts'
import type { Actor, DamageKind, Member, Roll, Room, Scene, SceneObject, Sheet, Token, TokenRole } from '../shared/model.ts'
import { areaContains, areaLabels, areaOutline, validArea } from '../shared/area.ts'
import type { Area } from '../shared/area.ts'
import { d20, deathSave, die, harm, heal, Invalid, parseDice, rollDice, rollPool } from './rules.ts'
import { center, isNear, structureCover } from './cover.ts'
import { createRoadsideEncounter } from './encounter.ts'
import { canUseMastery, isWeaponMastery, masteryInstructions, masteryOffer } from '../shared/weaponMastery.ts'
import { abilityModifier, bonusForCheck, commonSkills } from '../shared/characterStats.ts'
import { conditionBase, formatConditions, parseConditions, tickConditions } from '../shared/conditions.ts'
import { advanceEffects, concentrationDc, d20Penalty, effectName, hasCondition, incapacitating, acOf } from '../shared/effects.ts'
import { hitDiceLeft, hitDieHealing, restedSheet } from '../shared/rest.ts'
import type { Effect, HitDie as RestDie } from '../shared/model.ts'
import type { Skill } from '../shared/characterStats.ts'
import { attackOdds, chooseMode, chosenMode, rollOdds, steadyAimCondition } from '../shared/advantage.ts'
import type { Odds } from '../shared/advantage.ts'
import { criticalFrom, magicalCunning, monsterXp, overAfterEdit } from '../shared/progression.ts'
import { facingOf, lightsOf, playerView, seenBy, tokenCenter, tokenSeen, visionOf } from '../shared/vision.ts'
import type { Wall } from '../shared/vision.ts'
import { chargeUse } from '../shared/economy.ts'
import { weaponAbility } from '../shared/combatRiders.ts'
import { canOffHand, fiendOrUndead, offHandDamage, riderLabels, riderOptions, smiteDice, sneakDice, turnKeyOf, weaponTraits } from '../shared/combatRiders.ts'
import type { RiderKind } from '../shared/combatRiders.ts'
import { gridFeet, moveCost, speedNow } from '../shared/movement.ts'
import { afterCommand, beforeCommand, isUndoable, redoLast, undoLast } from './undo.ts'
import { freshUse, gapBetween, reachOf } from '../shared/economy.ts'
import type { TurnUse } from '../shared/economy.ts'
import { inspirationDie, isRaging, levelIn, plusModifier, rageDamage, resists } from '../shared/classFeatures.ts'
import { Forbidden, Conflict, id, text, number, record, get, requireDM, parseItem, modifier, damageKind, sceneOf, addLog, breakConcentration, unhandled } from './commandKit.ts'
import type { Command } from './commandKit.ts'
import { visionCommand, cellKey } from './commands/vision.ts'
import { shopCommand, parseShopItem, parseMarkup, parseCoins } from './commands/shop.ts'
import { spellCommand, resolveSave, spendSlot, parseSpellbook } from './commands/spells.ts'
import { encounterCommand, monsterName, startCombat } from './commands/encounters.ts'
import { worldCommand } from './commands/world.ts'
import { musicCommand } from './commands/music.ts'
import { beyondCommand } from './commands/beyond.ts'
import { actionCommand, weaponActionId } from './commands/actions.ts'
import { dodgeCondition, helpCondition } from '../shared/combatActions.ts'
import { objectCommand } from './commands/objects.ts'
import { lootSettings, parseSavedRolls, parseSheet, readAbility, restDice } from './commands/sheetInput.ts'
import { snapshot, withTokenRoles } from './snapshot.ts'

// Kept for older importers (app, account, tests).
export { Forbidden, Conflict, text, addLog, breakConcentration } from './commandKit.ts'
export type { Command } from './commandKit.ts'
export { parseCoins } from './commands/shop.ts'
export { parseSpellbook } from './commands/spells.ts'
export { parseObjectDefinition } from './commands/objects.ts'
export { parseSavedRolls, parseSheet } from './commands/sheetInput.ts'
export { snapshot, visibleLog, visibleRolls } from './snapshot.ts'

/** A moved token turns the way it went (0.14), so a carried Bullseye Lantern points ahead. East is left unset. */
function turnToward(token: Token, dx: number, dy: number) {
  const facing = facingOf(dx, dy)
  if (facing === undefined) return
  if (facing) token.facing = facing
  else delete token.facing
}

function readTokenRole(value: unknown): TokenRole {
  if (value !== 'character' && value !== 'companion') throw new Invalid('เลือก Character Token หรือ Companion Token')
  return value
}
function copyScene(room: Room, source: Scene, name: string) {
  const monsters: Actor[] = []
  const copy: Scene = {
    id: id(), name, cell: source.cell, originX: source.originX, originY: source.originY,
    map: source.map && { ...source.map },
    ...(source.vision ? { vision: { ...structuredClone(source.vision), explored: undefined } } : {}),
    tokens: source.tokens.map(token => {
      const actor = get(room.actors, token.actorId)
      let actorId = actor.id
      // Monsters and Temp creatures are copied with the scene; a Temp copy keeps its placedBy, so the same player runs it (0.27).
      if (actor.kind === 'monster' || actor.temp) {
        const duplicate = structuredClone(actor)
        duplicate.id = actorId = id()
        duplicate.inventory?.forEach(item => { item.id = id() })
        monsters.push(duplicate)
      }
      return { ...token, id: id(), actorId }
    }),
    objects: source.objects?.map(object => {
      const duplicate = structuredClone(object)
      duplicate.id = id()
      if (duplicate.kind === 'container') {
        duplicate.items.forEach(item => { item.id = id() })
        if (duplicate.lock) duplicate.lock = { dc: duplicate.lock.dc, locked: duplicate.lock.locked, tried: [] }
      }
      return duplicate
    })
  }
  room.actors.push(...monsters)
  room.scenes.splice(room.scenes.indexOf(source) + 1, 0, copy)
  return copy.id
}

function applyDamage(scene: Scene, actor: Actor, amount: number, kind: DamageKind, critical = false, room?: Room) {
  const before = actor.hp + actor.tempHp
  // Resistance (Rage: Bludgeoning, Piercing, Slashing) halves the damage, rounded down.
  harm(actor, resists(actor, kind) ? Math.floor(amount / 2) : amount, critical)
  const lost = before - actor.hp - actor.tempHp
  if (lost > 0 && room) {
    // Concentration: a CON save after taking damage, or lost outright at 0 HP.
    const focus = actor.effects?.find(effect => effect.condition === 'Concentration')
    if (focus && actor.hp === 0) breakConcentration(room, actor, 'HP เหลือ 0')
    else if (focus) focus.pending = { ability: 'CON', dc: Math.max(focus.pending?.reason === 'concentration' ? focus.pending.dc : 0, concentrationDc(lost)), reason: 'concentration' }
  }
  if (lost > 0) {
    const at = Date.now()
    scene.damageEvents = [...(scene.damageEvents ?? []).filter(event => at - event.at < 6000),
      { id: id(), actorId: actor.id, amount: lost, kind, at }].slice(-100)
  }
  return lost
}
/** "Goblin เสีย 7 HP (ไฟ) · ล้มลง" — the HP line for the Adventure Log. */
function damageText(actor: Actor, lost: number, kind: DamageKind) {
  return actor.name + ' เสีย ' + lost + ' HP' + (kind === 'untyped' ? '' : ' (' + damageKinds[kind][0] + ')') + (actor.hp === 0 ? ' · ล้มลง' : '')
}

/** "X ฟื้น 5 HP", or "X ฟื้นคืนชีพ (5 HP)" when the DM brought them back from death. */
function healText(creature: Sheet, amount: number, revived: boolean) {
  return creature.name + (revived ? ' ฟื้นคืนชีพ (' + creature.hp + ' HP)' : ' ฟื้น ' + amount + ' HP')
}

export type BoardPiece = { token: Token; actor: Actor } | { object: SceneObject }

export function copyBoardSelection(room: Room, member: Member, command: Command) {
  const { tokenIds, objectIds } = command
  if (!Array.isArray(tokenIds) || !Array.isArray(objectIds) || tokenIds.length + objectIds.length > 100 ||
    [...tokenIds, ...objectIds].some(key => typeof key !== 'string')) throw new Invalid('เลือกได้สูงสุด 100 ชิ้น')
  const view = snapshot(room, member)
  const scene = get(view.scenes, command.sceneId)
  const pieces: BoardPiece[] = []
  for (const key of new Set(tokenIds)) {
    const token = scene.tokens.find(token => token.id === key)
    const actor = token && room.actors.find(actor => actor.id === token.actorId)
    if (!token || !actor || (actor.kind === 'pc' && token.role !== 'companion')) continue
    if (!actor.temp && actor.ownerId !== member.id && !token.copyShared) continue
    const visible = view.actors.find(entry => entry.id === actor.id)
    const summary = view.publicActors.find(entry => entry.id === actor.id)
    if (visible) pieces.push({ token, actor: visible })
    else if (summary) pieces.push({ token, actor: { ...blankSheet(summary.kind), ...summary, life: summary.lootable ? 'dead' : summary.hp ? 'active' : 'dying', ownerId: '' } })
  }
  for (const key of new Set(objectIds)) {
    const object = scene.objects?.find(object => object.id === key)
    if (object && (object.temp || object.copyShared || objectOwner(object, room.members) === member.id)) pieces.push({ object })
  }
  return { pieces, skipped: new Set(tokenIds).size + new Set(objectIds).size - pieces.length }
}

function pasteBoardSelection(target: Scene, room: Room, member: Member, command: Command, pieces: BoardPiece[]) {
  if (!pieces.length) throw new Invalid('ยังไม่มี Token หรือ Object ที่คัดลอกไว้')
  if (member.role !== 'dm' && pieces.some(piece => 'object' in piece || piece.actor.kind === 'monster')) {
    throw new Forbidden('ให้ DM วาง Object หรือ Monster Token ในห้องนี้')
  }
  const anchorX = number(command.x, -1000, 1000, .5)
  const anchorY = number(command.y, -1000, 1000, .5)
  const positions = pieces.map(piece => 'object' in piece ? piece.object : piece.token)
  const left = Math.min(...positions.map(point => point.x))
  const top = Math.min(...positions.map(point => point.y))
  const actorIds = new Map(pieces.flatMap(piece => 'actor' in piece ? [[piece.actor.id, id()] as const] : []))
  const remap = (key?: string) => key ? actorIds.get(key) : undefined
  const placements = pieces.map((piece, index) => {
    const x = number(anchorX + positions[index].x - left, -1000, 1000, .5)
    const y = number(anchorY + positions[index].y - top, -1000, 1000, .5)
    if ('object' in piece) {
      const object = structuredClone(piece.object)
      Object.assign(object, { id: id(), x, y, temp: true, ownerId: undefined, copyShared: undefined })
      if (object.kind === 'container') {
        for (const item of object.items) item.id = id()
        if (object.lock) object.lock.tried = object.lock.tried.flatMap(key => remap(key) ?? [])
      }
      return { object }
    }
    const actor = structuredClone(piece.actor)
    delete actor.beyondUrl
    actor.id = actorIds.get(actor.id)!
    actor.ownerId = ''
    actor.temp = true
    actor.placedBy = member.id
    delete actor.templateId
    for (const item of actor.inventory ?? []) item.id = id()
    for (const effect of actor.effects ?? []) {
      effect.id = id()
      effect.sourceId = remap(effect.sourceId)
      if (!effect.sourceId) effect.concentration = undefined
      const endsAt = remap(effect.ends?.actorId)
      if (effect.ends) effect.ends = endsAt ? { ...effect.ends, actorId: endsAt } : undefined
    }
    const token: Token = { id: id(), actorId: actor.id, x, y, role: actor.kind === 'pc' ? 'companion' : undefined }
    return { actor, token }
  })
  for (const placement of placements) {
    if (placement.object) (target.objects ??= []).push(placement.object)
    else {
      room.actors.push(placement.actor)
      target.tokens.push(placement.token)
    }
  }
  return { pasted: placements.length }
}

export function applyCommand(room: Room, member: Member, command: Command, clipboard: BoardPiece[] = []) {
  const type = String(command.type)
  const before = isUndoable(type) ? beforeCommand(room) : undefined
  delete (room as { undo?: unknown }).undo // 0.11's DM-only list; 0.12 keeps steps per member
  const output = runCommand(room, member, command, clipboard) as { healed?: string[] }
  endLostDodges(room)
  // A healing spell's player may take back the HP it gave, not only their own creature's slot (Q5).
  // 0.31: a command that ran an action (useAction or one of its wrappers) answers with its actionId.
  const acted = typeof (output as { actionId?: unknown }).actionId === 'string'
  if (before) afterCommand(room, member, type, before, output.healed, typeof command.rollId === 'string' ? command.rollId : undefined, acted,
    type === 'effectSave' || (type === 'sheetRoll' && command.rollType === 'death') ? String(command.actorId) : undefined)
  delete output.healed
  rememberSeen(room)
  return output
}

export { gridFeet }

/** SRD 5.2.1 Dodge: you lose its benefits once you are Incapacitated, so the effect ends then (it does not come back). */
function endLostDodges(room: Room) {
  for (const creature of room.actors) {
    if (!creature.effects?.some(effect => effect.condition === dodgeCondition) || !incapacitating.some(name => hasCondition(creature, name))) continue
    creature.effects = creature.effects.filter(effect => effect.condition !== dodgeCondition)
    addLog(room, { kind: 'combat', sceneId: sceneOf(room, creature.id), text: creature.name + ' เสีย Dodge เพราะ Incapacitated' })
  }
}

/** Count a move against the Speed of the creature whose turn it is (moves by anyone else are not counted). */
function countMove(scene: Scene, actorId: string, feet: number) {
  const combat = scene.combat
  const current = combat?.order[combat.turn]?.actorId
  if (!combat || current !== actorId || feet <= 0) return
  const turnKey = combat.round + ':' + combat.turn
  const before = combat.moved?.actorId === actorId && combat.moved.turnKey === turnKey ? combat.moved.feet : 0
  combat.moved = { actorId, turnKey, feet: before + feet }
}

/** Players remember the squares they have seen on the active scene (vision on): the map stays visible there, dimmed. */
export function rememberSeen(room: Room) {
  const scene = room.scenes.find(item => item.id === room.activeSceneId)
  const vision = scene?.vision
  if (!scene || !vision?.enabled) return
  for (const member of room.members) {
    if (member.role === 'dm') continue
    const seen = playerView(sceneForPlayer(scene, room.actors, member.id), room.actors, member.id).visible
    if (!seen.size) continue
    const explored = new Set(vision.explored?.[member.id] ?? [])
    const before = explored.size
    for (const cell of seen) explored.add(cell)
    if (explored.size === before) continue
    vision.explored = { ...vision.explored, [member.id]: [...explored].slice(-40000) }
  }
}

/** What every command handler works with: the room, who sent it, the command, and shared steps (rolls, attacks, turns). */
function makeContext(room: Room, member: Member, command: Command, clipboard: BoardPiece[]) {
  const scene = () => get(room.scenes, command.sceneId)
  const active = () => {
    if (command.sceneId !== room.activeSceneId) throw new Conflict('ฉากเปลี่ยนแล้ว')
    return scene()
  }
  const actor = () => get(room.actors, command.actorId)
  const board = () => member.role === 'dm' ? scene() : active()
  /** 0.21: where a new piece goes: the DM's chosen layer, players always on the board. */
  const dmLayer = (): { layer?: Layer } => member.role === 'dm' && isLayer(command.layer) && command.layer !== 'board' ? { layer: command.layer } : {}
  /** 0.21: nothing on a locked layer moves, for anyone. */
  const unlocked = (where: Scene, piece: { layer?: Layer }) => { if (isLocked(where.layers, piece)) throw new Invalid('ชั้นนี้ล็อกอยู่ ปลดล็อกก่อนย้าย') }
  function owns(member: Member, actor: Actor) {
    if (member.role === 'dm' || actor.ownerId === member.id ||
      (controlsActor(actor, member.id) && room.scenes.some(scene => scene.id === room.activeSceneId && scene.tokens.some(token => token.actorId === actor.id)))) return
    throw new Forbidden('คุณไม่ได้ควบคุมตัวนี้')
  }
  const object = (objects: SceneObject[]) => get(objects, command.objectId)
  /** Move a token from where it stands now: feet counted, Opportunity Attacks offered, turned the way it went. */
  function walk(where: Scene, token: Token, to: { x: number; y: number }) {
    countMove(where, token.actorId, moveCost(where, room.actors.find(item => item.id === token.actorId), token, to))
    opportunities(where, token.actorId, { x: token.x, y: token.y }, to)
    turnToward(token, to.x - token.x, to.y - token.y)
    Object.assign(token, to)
  }
  const editableObject = () => {
    requireDM(member)
    return object(scene().objects ?? [])
  }
  /**
   * Note an Action (weapon attack or a spell) for a creature in this scene's fight. Off its turn the attack
   * is a Reaction (an Opportunity Attack, say). Only counts; never stops the roll.
   */
  function noteUse(target: Scene, creatureId: string, kind: 'weapon' | 'spell' | 'bonus') {
    // 0.31: counted in one place (shared/economy.ts chargeUse).
    chargeUse(target.combat, creatureId, kind === 'weapon' ? 'attack' : kind === 'bonus' ? 'bonus' : 'action', kind === 'spell')
  }
  /**
   * A creature moved by its own controller left an enemy's reach: if that enemy is in the fight,
   * standing, has its Reaction and can see the mover (vision scenes), its controller gets a card.
   */
  function opportunities(target: Scene, moverId: string, from: { x: number; y: number }, to: { x: number; y: number }) {
    const combat = target.combat
    const mover = room.actors.find(item => item.id === moverId)
    if (!combat || !mover || !combat.order.some(entry => entry.actorId === moverId)) return
    const controls = member.role === 'dm' ? mover.kind === 'monster' || mover.ownerId === member.id || mover.temp : controlsActor(mover, member.id)
    if (!controls || combat.uses?.[moverId]?.disengaged) return
    const side = (creature: Actor) => creature.kind === 'monster' ? 'foe' : 'party'
    const size = (creature: Actor) => sizes[creature.size]
    for (const token of target.tokens) {
      const enemy = room.actors.find(item => item.id === token.actorId)
      if (!enemy || enemy.id === moverId || side(enemy) === side(mover) || enemy.life !== 'active') continue
      if (!combat.order.some(entry => entry.actorId === enemy.id) || combat.uses?.[enemy.id]?.reaction) continue
      if (combat.prompts?.some(prompt => prompt.attackerId === enemy.id && prompt.targetId === moverId)) continue
      const reach = reachOf(enemy) / 5
      const was = gapBetween(from, size(mover), token, size(enemy)) < reach
      const now = gapBetween(to, size(mover), token, size(enemy)) < reach
      if (!was || now) continue
      if (target.vision?.enabled) {
        const lights = lightsOf(target, room.actors, id => { const item = room.actors.find(entry => entry.id === id); return item ? visionOf(item) : {} })
        const sees = seenBy(tokenCenter(token, enemy), visionOf(enemy), target.vision, lights)
        if (!tokenSeen(from, size(mover), sees.visible)) continue
      }
      combat.prompts = [...(combat.prompts ?? []), { id: id(), attackerId: enemy.id, targetId: moverId, at: Date.now() }].slice(-20)
    }
  }
  /** A player's token must stand within one square of the door's middle. */
  function doorReach(target: Scene, creature: Actor, wall: Wall) {
    if (creature.life !== 'active') throw new Invalid('ตัวละครนี้ยังโต้ตอบไม่ได้')
    const token = target.tokens.find(entry => entry.actorId === creature.id)
    if (!token) throw new Invalid('วาง Token ในฉากก่อน')
    const middle = { x: (wall.a.x + wall.b.x) / 2, y: (wall.a.y + wall.b.y) / 2 }
    const span = sizes[creature.size]
    const gapX = Math.max(0, token.x - middle.x, middle.x - (token.x + span))
    const gapY = Math.max(0, token.y - middle.y, middle.y - (token.y + span))
    if (Math.max(gapX, gapY) > 1) throw new Invalid('ให้ Token เข้าใกล้ประตูก่อน')
  }
  function nearby(target: Scene, creature: Actor, item: { x: number; y: number; width: number; height: number }) {
    owns(member, creature)
    if (creature.life !== 'active') throw new Invalid('ตัวละครนี้ยังโต้ตอบไม่ได้')
    const token = target.tokens.find(entry => entry.actorId === creature.id)
    if (!token || !isNear(token, creature, item)) throw new Invalid('ให้ Token เข้าใกล้เป้าหมายก่อน')
  }
  /** Left click lets the conditions decide; the right-click menu (or the old toggles) is the roller's own choice. */
  const decide = (odds: Odds) => {
    const { mode, note } = chooseMode(odds, chosenMode(command))
    return { advantage: mode === 'advantage', disadvantage: mode === 'disadvantage', note: note ? ' · ' + note : '' }
  }
  /**
   * "เพิ่ม Inspiration" from the roll menu: roll the Bardic Inspiration die the creature holds,
   * add it to this d20 roll, and the die is spent.
   */
  function inspired<T extends { total: number; modifier: number; formula: string }>(creature: Actor, result: T): T {
    if (command.inspiration !== true) return result
    const sides = inspirationDie(creature)
    if (!sides) throw new Invalid(creature.name + ' ไม่มี Bardic Inspiration')
    const face = die(sides)
    creature.effects = (creature.effects ?? []).filter(effect => effect.condition !== 'Inspired')
    addLog(room, { kind: 'combat', sceneId: sceneOf(room, creature.id), text: creature.name + ' ใช้ Bardic Inspiration d' + sides + ' ได้ +' + face })
    return { ...result, total: result.total + face, modifier: result.modifier + face, formula: result.formula + '+1d' + sides + '(' + face + ')' }
  }
  /**
   * One attack roll from `creature` at `victim` in `target`, with cover worked out, then the damage
   * (applied at once when the table's autoDamage rule is on). `before` runs once the attack is valid.
   */
  function attackRoll(target: Scene, creature: Actor, victim: Actor, how: {
    spell: boolean; weapon?: NonNullable<Actor['attacks']>[number]; weaponIndex?: number; formula: string; damageKind?: DamageKind; label: string; before?: () => void
    offHand?: boolean; bonus?: number
  }) {
    if (![creature.id, victim.id].every(key => target.tokens.some(token => token.actorId === key))) {
      throw new Invalid('ผู้โจมตีและเป้าหมายต้องอยู่ในฉากเดียวกัน')
    }
    const manualCover = number(command.cover ?? 0, 0, 5)
    if (![0, 2, 5].includes(manualCover)) throw new Invalid('ค่าที่กำบังไม่ถูกต้อง')
    const tokenOf = (key: string) => target.tokens.find(token => token.actorId === key) as Token
    const cover = Math.max(manualCover, structureCover(target.objects ?? [], center(tokenOf(creature.id), creature), center(tokenOf(victim.id), victim)))
    if (cover === 99) throw new Invalid('เป้าหมายอยู่หลังที่กำบังเต็ม')
    how.before?.()
    const adjacent = isNear(tokenOf(creature.id), creature, { ...tokenOf(victim.id), width: sizes[victim.size], height: sizes[victim.size] })
    const odds = decide(attackOdds(creature, victim, adjacent, { strength: !how.spell && weaponAbility(creature, how.weapon) === 'STR' }))
    // Archery: +2 with weapons that fire ammunition.
    const archery = !how.spell && creature.feats?.includes('Archery') && /Ammunition/.test(how.weapon?.notes ?? '') ? 2 : 0
    const hitRoll = inspired(creature, d20((how.bonus ?? (how.spell ? creature.spellAttack : how.weapon?.bonus ?? creature.attack)) + archery + d20Penalty(creature), odds.advantage, odds.disadvantage))
    spendHelp(creature)
    // 0.32: Steady Aim lasts for one attack roll.
    if (creature.effects?.some(effect => effect.condition === steadyAimCondition)) creature.effects = creature.effects.filter(effect => effect.condition !== steadyAimCondition)
    const critical = hitRoll.natural >= (how.spell ? 20 : criticalFrom(creature))
    // 0.20: AC effects (Shield, Shield of Faith…) count.
    const hit = critical || (hitRoll.natural !== 1 && hitRoll.total >= acOf(victim) + cover)
    const context = { sceneId: target.id, sourceId: creature.id, targetId: victim.id }
    // 0.29: a weapon attack in a fight remembers what an On-hit Rider needs (shared/combatRiders.ts).
    const traits = weaponTraits(how.weapon)
    const kind = how.weapon?.mastery
    const masteryMod = abilityModifier(creature.abilities[weaponAbility(creature, how.weapon)])
    const mastery = isWeaponMastery(kind) && canUseMastery(creature)
      ? { kind, modifier: masteryMod, dc: 8 + masteryMod + creature.proficiency, damageKind: how.damageKind }
      : undefined
    const attack = !how.spell && target.combat ? { attack: {
      ...(how.weaponIndex !== undefined ? { weaponIndex: how.weaponIndex } : {}), melee: !traits.ranged, sneakable: traits.finesse || traits.ranged,
      ...(mastery ? { mastery } : {}), turnKey: turnKeyOf(target.combat), ...(how.offHand ? { offHand: true } : {}) } } : {}
    saveRoll(how.label + ' · ' + creature.name + odds.note, hitRoll, { ...context, outcome: critical ? 'คริติคัล' : hit ? 'โดน' : 'พลาด', ...attack })
    if (!hit) return {}
    // Rage Damage on a Barbarian's weapon hits while Raging.
    const rage = !how.spell && isRaging(creature) && levelIn(creature, 'Barbarian') ? rageDamage(levelIn(creature, 'Barbarian')) : 0
    return pendingDamage(target, victim, 'Damage · ' + victim.name + (rage ? ' · Rage +' + rage : ''), rollDice(rage ? plusModifier(how.formula, rage) : how.formula, die, critical),
      { ...context, critical, damageKind: how.damageKind })
  }
  /**
   * Pending Damage (0.29 words): a damage roll tied to its target, waiting for the DM, or applied at once
   * when the table's autoDamage rule is on (the DM can still adjust HP afterwards).
   */
  function pendingDamage(target: Scene, victim: Actor, label: string, result: Pick<Roll, 'formula' | 'faces' | 'modifier' | 'total'>, extra: Partial<Roll>) {
    const receipt = saveRoll(label, result, { sceneId: target.id, targetId: victim.id, ...extra, applied: false })
    if (room.settings?.autoDamage) {
      const damageRoll = room.rolls[room.rolls.length - 1]
      const kind = damageRoll.damageKind ?? 'untyped'
      const lost = applyDamage(target, victim, Math.max(0, damageRoll.total), kind, damageRoll.critical, room)
      damageRoll.applied = true
      if (lost > 0) addLog(room, { kind: 'hp', text: damageText(victim, lost, kind), sceneId: target.id })
    }
    return receipt
  }
  /** 0.29: the target of a damage roll from a sheet in a fight: a creature in the active scene's fight, or none. */
  function fightTarget(creature: Actor): { where: Scene; victim: Actor } | undefined {
    if (typeof command.targetId !== 'string' || !command.targetId || command.targetId === creature.id) return undefined
    const where = room.scenes.find(scene => scene.id === room.activeSceneId)
    if (!where?.combat || !where.tokens.some(token => token.actorId === creature.id)) return undefined
    const victim = room.actors.find(item => item.id === command.targetId)
    if (!victim || !where.tokens.some(token => token.actorId === victim.id)) throw new Invalid('เป้าหมายต้องอยู่ในฉาก')
    return { where, victim }
  }
  /** 0.30: Help lasts for one attack roll or ability check. */
  function spendHelp(creature: Actor) {
    if (creature.effects?.some(effect => effect.condition === helpCondition)) creature.effects = creature.effects.filter(effect => effect.condition !== helpCondition)
  }
  /** Start `caster`'s Concentration on `label`; a different spell ends the old one first. */
  function concentrate(caster: Actor, label: string | undefined, hidden = false) {
    const current = caster.effects?.find(effect => effect.condition === 'Concentration')
    if (current && current.sourceLabel !== label) breakConcentration(room, caster, 'เริ่มตั้งสมาธิใหม่')
    if (!caster.effects?.some(effect => effect.condition === 'Concentration')) {
      caster.effects = [...(caster.effects ?? []), { id: id(), condition: 'Concentration', sourceId: caster.id, sourceLabel: label, hidden: hidden || undefined }]
    }
  }
  const saveRoll = (label: string, result: Pick<Roll, 'formula' | 'faces' | 'modifier' | 'total'>, extra: Partial<Roll> = {}) => {
    const privateTo = member.role === 'dm' && command.privateRoll === true ? member.id : undefined
    const roll = { id: id(), name: member.name, label, privateTo, at: Date.now(), ...result, ...extra }
    room.rolls.push(roll)
    return { rollId: roll.id }
  }
  /** Move to the next living combatant; a new round counts down timed conditions. */
  function advanceTurn(target: Scene, combat: NonNullable<Scene['combat']>) {
    const next = nextLivingTurn(combat, actorId => get(room.actors, actorId).life === 'dead')
    if (!next) throw new Invalid('ไม่มีผู้ร่วมต่อสู้ที่ยังมีเทิร์น')
    passTurn(target, combat.order[combat.turn]?.actorId, combat.order[next.turn]?.actorId)
    if (next.round > combat.round) {
      addLog(room, { kind: 'combat', sceneId: target.id, text: 'รอบที่ ' + next.round })
      for (const entry of combat.order) {
        const creature = room.actors.find(item => item.id === entry.actorId)
        if (!creature?.conditions) continue
        const { value, expired } = tickConditions(creature.conditions)
        creature.conditions = value
        if (expired.length) addLog(room, { kind: 'combat', sceneId: target.id, text: creature.name + ' พ้นจาก ' + expired.join(', ') })
      }
    }
    Object.assign(combat, next)
  }
  /** The turn passes from `ended` to `started`: timed effects count down, repeat saves come due. */
  function passTurn(target: Scene, ended?: string, started?: string) {
    // A creature's Action, Bonus Action and Reaction come back as its own turn starts.
    if (started && target.combat) target.combat.uses = { ...target.combat.uses, [started]: freshUse() }
    // Unanswered Opportunity Attacks lapse when the turn moves on.
    if (target.combat) delete target.combat.prompts
    // 0.20: ongoing damage comes due at the end of the creature's turn that ended, or the start of the one starting.
    for (const [moment, actorId] of [['end', ended], ['start', started]] as const) {
      const creature = actorId ? room.actors.find(item => item.id === actorId) : undefined
      if (!creature || creature.life === 'dead') continue
      for (const effect of creature.effects ?? []) {
        if (effect.damage?.at !== moment) continue
        const result = rollDice(effect.damage.formula)
        const lost = applyDamage(target, creature, Math.max(0, result.total), effect.damage.kind, false, room)
        saveRoll(effectName(effect) + ' · ' + creature.name, result, { sceneId: target.id, targetId: creature.id, outcome: 'เสีย ' + lost + ' HP' })
        if (!effect.hidden) addLog(room, { kind: 'hp', sceneId: target.id, text: damageText(creature, lost, effect.damage.kind) + ' จาก ' + effectName(effect) })
      }
    }
    for (const creature of room.actors) {
      if (!creature.effects?.length) continue
      const result = advanceEffects(creature.id, creature.effects, ended, started)
      creature.effects = result.effects
      const shown = (list: Effect[]) => list.filter(effect => !effect.hidden).map(effectName)
      if (shown(result.expired).length) addLog(room, { kind: 'combat', sceneId: target.id, text: creature.name + ' พ้นจาก ' + shown(result.expired).join(', ') })
      for (const effect of result.prompted) if (!effect.hidden) addLog(room, { kind: 'combat', sceneId: target.id,
        text: creature.name + ' ต้องทอย ' + effect.pending!.ability + ' save DC ' + effect.pending!.dc + ' เพื่อพ้นจาก ' + effectName(effect) })
      for (const effect of result.expired) if (effect.condition === 'Concentration') breakConcentration(room, creature, 'หมดเวลา')
    }
  }
  return { room, member, command, clipboard, scene, active, actor, board, dmLayer, unlocked, owns, object, editableObject, noteUse, countMove, opportunities, walk, doorReach, nearby, decide, inspired, attackRoll, pendingDamage, fightTarget, concentrate, saveRoll, advanceTurn, passTurn }
}
export type CommandContext = ReturnType<typeof makeContext>

const areas = [objectCommand, visionCommand, shopCommand, spellCommand, encounterCommand, worldCommand, musicCommand, actionCommand, beyondCommand]

function runCommand(room: Room, member: Member, command: Command, clipboard: BoardPiece[] = []) {
  // 0.31: useAction's options (roll mode, cover, Inspiration…) read like the old sheet roll fields.
  if (command.type === 'useAction' && command.options && typeof command.options === 'object' && !Array.isArray(command.options)) {
    const options = command.options as Record<string, unknown>
    command = { ...command, ...Object.fromEntries(['rollMode', 'cover', 'inspiration'].filter(key => options[key] !== undefined).map(key => [key, options[key]])) }
  }
  const ctx = makeContext(room, member, command, clipboard)
  const { scene, active, actor, board, dmLayer, unlocked, owns, object, noteUse, opportunities, walk, nearby, decide, inspired, attackRoll, pendingDamage, fightTarget, concentrate, saveRoll, advanceTurn } = ctx
  switch (command.type) {
    case 'pasteBoard':
      return pasteBoardSelection(board(), room, member, command, clipboard)
    case 'boardCopySharing': {
      const target = board()
      if (typeof command.shared !== 'boolean' || (command.tokenId === undefined) === (command.objectId === undefined)) {
        throw new Invalid('เลือกสิ่งที่จะตั้งสิทธิ์คัดลอก')
      }
      if (command.tokenId !== undefined) {
        const token = get(target.tokens, command.tokenId)
        const creature = get(room.actors, token.actorId)
        const normalized = get(withTokenRoles(target, room.actors), token.id)
        if (creature.temp || creature.ownerId !== member.id || normalized.role === 'character') throw new Forbidden('คุณตั้งสิทธิ์คัดลอก Token นี้ไม่ได้')
        token.copyShared = command.shared
      } else {
        const item = object(target.objects ?? [])
        if (objectOwner(item, room.members) !== member.id) throw new Forbidden('เจ้าของ Object เท่านั้นที่ตั้งสิทธิ์คัดลอกได้')
        item.copyShared = command.shared
      }
      return {}
    }
    case 'dmInvite':
      requireDM(member)
      room.dmInvite = id()
      return {}
    case 'demoEncounter':
      requireDM(member)
      createRoadsideEncounter(room, member.id)
      return {}
    case 'scene': {
      requireDM(member)
      const fields = {
        name: text(command.name), cell: number(command.cell, 12, 300),
        originX: number(command.originX, -4000, 4000), originY: number(command.originY, -4000, 4000)
      }
      if (command.sceneId) Object.assign(scene(), fields)
      else {
        const sceneId = id()
        room.scenes.push({ id: sceneId, ...fields, tokens: [] })
        room.activeSceneId ??= sceneId
        return { sceneId }
      }
      return {}
    }
    case 'copyScene': {
      requireDM(member)
      return { sceneId: copyScene(room, scene(), text(command.name)) }
    }
    case 'moveScene': {
      requireDM(member)
      const index = room.scenes.indexOf(scene())
      const offset = command.offset
      if (offset !== -1 && offset !== 1) throw new Invalid('ระบุทิศทางการย้ายฉาก')
      const destination = index + offset
      if (room.scenes[destination]) [room.scenes[index], room.scenes[destination]] = [room.scenes[destination], room.scenes[index]]
      return {}
    }
    case 'reorderScenes': {
      // Drag-and-drop order from the scene strip: the full list of scene ids, each exactly once.
      requireDM(member)
      const ids = command.sceneIds
      if (!Array.isArray(ids) || ids.length !== room.scenes.length || new Set(ids).size !== ids.length) throw new Invalid('ลำดับฉากไม่ครบ')
      room.scenes = ids.map(sceneId => get(room.scenes, sceneId))
      return {}
    }
    case 'deleteScene': {
      requireDM(member)
      const removed = scene()
      const index = room.scenes.indexOf(removed)
      room.scenes.splice(index, 1)
      const removedActors = new Set(removed.tokens.map(token => token.actorId))
      room.actors = room.actors.filter(actor => !actor.temp || !removedActors.has(actor.id) ||
        room.scenes.some(scene => scene.tokens.some(token => token.actorId === actor.id)))
      if (room.activeSceneId === removed.id) room.activeSceneId = (room.scenes[index] ?? room.scenes[index - 1])?.id
      return {}
    }
    case 'activate': {
      requireDM(member)
      const opened = scene()
      if (room.activeSceneId !== opened.id) addLog(room, { kind: 'scene', text: 'เปิดฉาก ' + opened.name, sceneId: opened.id })
      room.activeSceneId = opened.id
      return {}
    }
    case 'bringParty': {
      // Every player character that has a main token in another scene and none here comes along,
      // keeping the shape the party had (taken from the scene players saw last, if it has them).
      requireDM(member)
      const target = scene()
      const here = new Set(target.tokens.map(token => token.actorId))
      const others = room.scenes.filter(item => item.id !== target.id)
      const from = [others.find(item => item.id === room.activeSceneId), ...others].filter(Boolean) as Scene[]
      const moving: Token[] = []
      for (const source of from) for (const token of withTokenRoles(source, room.actors)) {
        const creature = room.actors.find(actor => actor.id === token.actorId)
        if (token.role === 'character' && creature?.kind === 'pc' && !here.has(creature.id) && !moving.some(item => item.actorId === creature.id)) moving.push(token)
      }
      if (!moving.length) throw new Invalid('ไม่มีตัวละครผู้เล่นที่ต้องพามา')
      const left = Math.min(...moving.map(token => token.x))
      const top = Math.min(...moving.map(token => token.y))
      const anchor = { x: command.x === undefined ? 1 : number(command.x, -1000, 1000), y: command.y === undefined ? 1 : number(command.y, -1000, 1000) }
      const taken = (x: number, y: number) => [...target.tokens].some(token => token.x === x && token.y === y)
      for (const token of moving) {
        let x = anchor.x + token.x - left
        const y = anchor.y + token.y - top
        while (taken(x, y)) x += 1
        target.tokens = [...target.tokens, { id: id(), actorId: token.actorId, x, y, role: 'character' }]
      }
      addLog(room, { kind: 'scene', sceneId: target.id, text: 'พา ' + moving.map(token => get(room.actors, token.actorId).name).join(', ') + ' มาที่ ' + target.name })
      return {}
    }
    case 'reuseMap': {
      requireDM(member)
      const source = get(room.scenes, command.sourceId)
      if (!source.map) throw new Invalid('ฉากต้นทางไม่มีแผนที่')
      scene().map = { ...source.map }
      return {}
    }
    case 'sheet': {
      const existing = command.actorId ? actor() : undefined
      if (existing) owns(member, existing)
      const kind = existing?.kind ?? (command.kind === 'monster' ? 'monster' : 'pc')
      if (kind === 'monster') requireDM(member)
      const sheet = parseSheet(command.sheet, kind, !existing)
      if (existing) {
        if (member.role !== 'dm' && room.scenes.some(scene => scene.combat?.order.some(entry => entry.actorId === existing.id))
          && (existing.hp !== sheet.hp || existing.tempHp !== sheet.tempHp)) throw new Forbidden('ให้ DM แก้ HP ระหว่างต่อสู้')
        if (existing.hp === 0 && sheet.hp === 0) Object.assign(sheet, {
          life: existing.life, successes: existing.successes, failures: existing.failures
        })
        if (member.role !== 'dm') sheet.vision = existing.vision
        // The D&D Beyond link has its own command and permission.
        delete sheet.beyondUrl
        // A slot level set by hand starts afresh; a level-up sends its own count.
        const over = JSON.stringify(Object.entries(sheet.slotsOver ?? {}).sort()) === JSON.stringify(Object.entries(existing.slotsOver ?? {}).sort())
          ? overAfterEdit(existing.slotsOver, existing.slots, sheet.slots) : sheet.slotsOver
        delete sheet.slotsOver
        delete existing.slotsOver
        if (over) sheet.slotsOver = over
        Object.assign(existing, sheet)
        if (!sheet.calculations) delete existing.calculations
      } else room.actors.push({ id: id(), ownerId: member.id, ...sheet })
      return {}
    }
    case 'inventoryAdd':
    case 'inventoryRemove': {
      const creature = actor()
      owns(member, creature)
      if (creature.lootResult) throw new Invalid('ค้นศพนี้แล้ว')
      const inventory = creature.inventory ?? []
      if (command.type === 'inventoryAdd') {
        if (inventory.length >= 100) throw new Invalid('Inventory เต็ม')
        creature.inventory = [...inventory, parseItem(command.item, creature.kind === 'monster')]
      } else {
        const item = get(inventory, command.itemId)
        creature.inventory = inventory.filter(entry => entry.id !== item.id)
      }
      return {}
    }
    case 'noteEdit': {
      // 0.19: rewrite a note in a bag (title and text). The DM, or whoever controls the creature carrying it.
      const creature = actor()
      owns(member, creature)
      const item = get(creature.inventory ?? [], command.itemId)
      if (item.note === undefined) throw new Invalid('ไอเทมนี้ไม่ใช่โน้ต')
      if (command.name !== undefined) item.name = text(command.name)
      if (command.note !== undefined) item.note = command.note === '' ? '' : text(command.note, noteLimit)
      return {}
    }
    case 'inventoryBonus': {
      // The DM sets or changes the +1/+2/+3 of an item already in a bag; re-equip it to refresh the sheet.
      requireDM(member)
      const creature = actor()
      const item = get(creature.inventory ?? [], command.itemId)
      if (!['weapon', 'armor', 'shield', 'ammunition'].includes(item.category ?? '')) throw new Invalid('ใส่โบนัสเวทได้กับอาวุธ เกราะ โล่ และกระสุน')
      const bonus = number(command.bonus, 0, 3)
      const plain = item.name.replace(/ \+[1-3]$/, '')
      if (bonus) Object.assign(item, { bonus, name: plain + ' +' + bonus, base: item.base ?? (item.ref?.includes(':equipment:') ? item.ref : undefined) })
      else { delete item.bonus; item.name = plain }
      return {}
    }
    case 'awardXp': {
      // The DM shares XP (after a fight, or by hand): each named character gets `amount`.
      requireDM(member)
      const ids = command.actorIds
      if (!Array.isArray(ids) || !ids.length || ids.length > 20) throw new Invalid('เลือกตัวละครที่จะได้ XP')
      const amount = number(command.amount, 0, 100000)
      const names: string[] = []
      for (const key of new Set(ids)) {
        const creature = get(room.actors, key)
        if (creature.kind !== 'pc') throw new Invalid('ให้ XP ได้เฉพาะตัวละครผู้เล่น')
        creature.xp = Math.min(1000000, (creature.xp ?? 0) + amount)
        names.push(creature.name)
      }
      if (command.fromFight === true) delete scene().xpAward
      if (amount) addLog(room, { kind: 'combat', text: names.join(', ') + ' ได้ ' + amount + ' XP' })
      return {}
    }
    case 'skipXp': {
      requireDM(member)
      delete scene().xpAward
      return {}
    }
    case 'magicalCunning': {
      const creature = actor()
      owns(member, creature)
      const result = magicalCunning(creature)
      if (!result) throw new Invalid('ใช้ Magical Cunning ไม่ได้ตอนนี้ (Warlock 2+, มีช่อง Pact ที่ใช้ไป และยังไม่ใช้ตั้งแต่ Long Rest ครั้งก่อน)')
      creature[result.field] = result.value
      creature.cunningUsed = true
      addLog(room, { kind: 'combat', text: creature.name + ' ใช้ Magical Cunning ได้ช่อง Pact คืน ' + result.regained + ' ช่อง' })
      return {}
    }
    case 'lootSettings': {
      requireDM(member)
      const creature = actor()
      if (creature.kind !== 'monster' || creature.lootResult) throw new Invalid('ตั้งค่าได้ก่อนค้นศพมอนสเตอร์')
      Object.assign(creature, lootSettings(command.dc, command.skill))
      return {}
    }
    case 'searchLoot': {
      const target = active()
      const monster = actor()
      if (monster.kind !== 'monster' || monster.life !== 'dead') throw new Invalid('ค้นได้เมื่อมอนสเตอร์ถูกสังหารแล้ว')
      if (monster.lootResult) throw new Conflict('ค้นศพนี้แล้ว')
      const corpse = target.tokens.find(token => token.actorId === monster.id)
      if (!corpse) throw new Invalid('ไม่พบศพในฉาก')
      const searcher = get(room.actors, command.searcherId)
      if (searcher.kind !== 'pc') throw new Invalid('เลือกตัวละครผู้เล่นที่จะค้น')
      nearby(target, searcher, { ...corpse, width: sizes[monster.size], height: sizes[monster.size] })
      const inventory = searcher.inventory ?? []
      const loot = monster.inventory ?? []
      if (!loot.length) throw new Invalid('มอนสเตอร์ตัวนี้ไม่มีของให้ค้น')
      if (inventory.length + loot.length > 100) throw new Invalid('Inventory ต้องมีที่ว่างพอสำหรับของทั้งหมด')
      const skill = monster.lootSkill ?? 'investigation'
      const dc = monster.lootDc ?? 12
      const imported = searcher.skillChecks?.[skill === 'perception' ? 'Perception' : 'Investigation']
      const bonus = imported ? bonusForCheck(searcher, imported) : modifier(searcher.abilities[skill === 'perception' ? 'WIS' : 'INT']) +
        (searcher.itemProficiency?.[skill] ? searcher.proficiency : 0)
      const result = d20(bonus, false, false)
      const passed = result.total >= dc
      const found = loot.filter(item => passed || item.lootTier !== 'bonus')
      searcher.inventory = [...inventory, ...found.map(({ lootTier: _tier, ...item }) => item)]
      monster.inventory = []
      monster.lootResult = { passed, total: result.total, searcher: searcher.name,
        found: found.map(item => ({ name: item.name, quantity: item.quantity ?? 1 })) }
      return saveRoll('ค้น ' + monster.name + ' · DC ' + dc, result, { sceneId: target.id, sourceId: searcher.id,
        outcome: (passed ? 'ผ่าน' : 'ได้เฉพาะของพื้นฐาน') + ' · ' + found.length + ' รายการ' })
    }
    case 'template': {
      requireDM(member)
      const sheet = parseSheet(command.sheet, 'monster')
      if (command.templateId) get(room.templates, command.templateId).sheet = sheet
      else room.templates.push({ id: id(), sheet })
      return {}
    }
    case 'place': {
      const target = board()
      if (command.templateId) requireDM(member)
      // A player's monster from the Manual is a temp token on this scene; since 0.27 only its placer (and the DM) runs it.
      const playerMonster = member.role !== 'dm' && command.kind === 'monster' && command.sheet !== undefined
      if (command.kind === 'monster' && !playerMonster) requireDM(member)
      if ([command.templateId, command.actorId, command.sheet].filter(value => value !== undefined).length !== 1) throw new Invalid('เลือกชีตสำหรับวาง Token')
      const template = command.templateId ? get(room.templates, command.templateId) : undefined
      const sheet = command.sheet === undefined ? undefined : parseSheet(command.sheet, command.kind === 'monster' ? 'monster' : 'pc')
      const creature = template ? { ...structuredClone(template.sheet), id: id(), ownerId: member.id, templateId: template.id,
        inventory: template.sheet.inventory?.map(item => ({ ...item, id: id() })) }
        : sheet ? { ...sheet, id: id(), ownerId: member.id } : actor()
      owns(member, creature)
      if (creature.temp) throw new Invalid('Temp Token ผูกกับฉากที่วางไว้')
      if (creature.kind === 'monster' && !playerMonster) requireDM(member)
      if (playerMonster) Object.assign(creature, { ownerId: '', temp: true as const, placedBy: member.id })
      if (target.tokens.some(token => token.actorId === creature.id)) throw new Invalid('มี Token ของตัวนี้ในฉากแล้ว')
      const tokens = withTokenRoles(target, room.actors)
      const hasMain = tokens.some(token => token.role === 'character' && room.actors.some(actor => actor.id === token.actorId && actor.ownerId === creature.ownerId))
      const role = creature.kind === 'pc' ? command.role === undefined ? hasMain ? 'companion' : 'character' : readTokenRole(command.role) : undefined
      if (role === 'character' && hasMain) throw new Conflict('ผู้เล่นนี้มี Character Token ในฉากแล้ว เลือก Companion Token หรือเปลี่ยนตัวหลักจากเมนู Token')
      const token = { id: id(), actorId: creature.id, role,
        x: number(command.x, -1000, 1000, .5), y: number(command.y, -1000, 1000, .5), ...dmLayer() }
      if (template) {
        const ordinal = room.actors.filter(item => item.templateId === template.id).length + 1
        creature.name = template.sheet.name + ' ' + ordinal
      } else if (sheet && creature.kind === 'monster') creature.name = monsterName(room, creature.name)
      if (template || sheet) room.actors.push(creature)
      target.tokens = [...tokens, token]
      if (playerMonster) addLog(room, { kind: 'scene', sceneId: target.id, name: member.name, text: member.name + ' วาง ' + creature.name })
      return {}
    }
    case 'tokenRole': {
      const target = board()
      const tokens = withTokenRoles(target, room.actors)
      const token = get(tokens, command.tokenId)
      const creature = get(room.actors, token.actorId)
      owns(member, creature)
      if (creature.kind !== 'pc' || creature.temp) throw new Invalid('เลือก Token ตัวละครที่มีเจ้าของ')
      const role = readTokenRole(command.role)
      const owned = new Set(room.actors.filter(actor => actor.ownerId === creature.ownerId).map(actor => actor.id))
      target.tokens = tokens.map(entry => {
        if (entry.id === token.id) return { ...entry, role }
        if (role === 'character' && entry.role === 'character' && owned.has(entry.actorId)) return { ...entry, role: 'companion' }
        return entry
      })
      return {}
    }
    case 'stepCharacter': {
      const target = active()
      const token = get(withTokenRoles(target, room.actors), command.tokenId)
      if (member.role !== 'player' || token.role !== 'character') throw new Forbidden('ใช้ปุ่มลูกศรกับ Character Token ของตัวเอง')
      owns(member, get(room.actors, token.actorId))
      const dx = number(command.dx, -1, 1)
      const dy = number(command.dy, -1, 1)
      if (Math.abs(dx) + Math.abs(dy) !== 1) throw new Invalid('ย้ายได้ทีละหนึ่งช่อง')
      const x = number(token.x + dx, -1000, 1000, .5)
      const y = number(token.y + dy, -1000, 1000, .5)
      countMove(target, token.actorId, moveCost(target, room.actors.find(item => item.id === token.actorId), token, { x, y }))
      opportunities(target, token.actorId, token, { x, y })
      Object.assign(get(target.tokens, token.id), { x, y })
      return {}
    }
    case 'layers': {
      // 0.21, DM: hide, lock and order a scene's layers while playing.
      requireDM(member)
      const target = scene()
      const list = (value: unknown) => {
        if (!Array.isArray(value) || value.some(item => !isLayer(item))) throw new Invalid('เลือกชั้นไม่ถูกต้อง')
        return [...new Set(value as Layer[])]
      }
      const next: LayerSettings = { ...target.layers }
      if (command.hidden !== undefined) next.hidden = list(command.hidden).filter(layer => layer !== 'dm')
      if (command.locked !== undefined) next.locked = list(command.locked)
      if (command.backgroundAbove !== undefined) next.backgroundAbove = command.backgroundAbove === true
      target.layers = next
      return {}
    }
    case 'setLayer': {
      // 0.21, DM: move tokens and objects to another layer (revealing an ambush is a move to the board).
      requireDM(member)
      const target = scene()
      if (!isLayer(command.layer)) throw new Invalid('เลือกชั้น')
      const layer = command.layer
      const tokenIds = Array.isArray(command.tokenIds) ? command.tokenIds : []
      const objectIds = Array.isArray(command.objectIds) ? command.objectIds : []
      if (!tokenIds.length && !objectIds.length) throw new Invalid('เลือก Token หรือ Object')
      const set = (piece: { layer?: Layer }) => { if (layer === 'board') delete piece.layer; else piece.layer = layer }
      for (const key of tokenIds) set(get(target.tokens, key))
      for (const key of objectIds) set(get(target.objects ?? [], key))
      if (layer === 'board' && tokenIds.length) {
        const names = tokenIds.map(key => room.actors.find(actor => actor.id === get(target.tokens, key).actorId)?.name).filter(Boolean)
        addLog(room, { kind: 'scene', sceneId: target.id, text: names.join(', ') + ' ปรากฏตัว' })
      }
      return {}
    }
    case 'move': {
      const target = member.role === 'dm' ? scene() : active()
      const token = get(target.tokens, command.tokenId)
      owns(member, get(room.actors, token.actorId))
      unlocked(target, token)
      const to = { x: number(command.x, -1000, 1000, .5), y: number(command.y, -1000, 1000, .5) }
      walk(target, token, to)
      return {}
    }
    case 'transform': {
      // 0.22: resize, rotate or mirror a token or object, just the look (a token's rules keep the sheet's Size).
      // Owners change their own tokens; objects follow the drag rule (the DM, or anyone for temp ones).
      const target = board()
      const token = command.tokenId !== undefined ? get(target.tokens, command.tokenId) : undefined
      const piece = token ?? get(target.objects ?? [], command.objectId)
      if (token) owns(member, get(room.actors, token.actorId))
      else if (!(piece as SceneObject).temp) requireDM(member)
      unlocked(target, piece)
      if (command.reset === true) {
        delete piece.rotation
        delete piece.flip
        if (token) delete token.size
        return {}
      }
      if (command.rotation !== undefined) {
        const rotation = ((Math.round(number(command.rotation, -3600, 3600)) % 360) + 360) % 360
        if (rotation) piece.rotation = rotation
        else delete piece.rotation
        // A token's Bullseye Lantern points where the token is turned.
        if (token) { if (rotation) token.facing = rotation; else delete token.facing }
      }
      if (command.flip !== undefined) { if (command.flip === true) piece.flip = true; else delete piece.flip }
      if (token && command.size !== undefined) {
        if (command.size === null) delete token.size
        else token.size = number(command.size, 2, 60, 1)
      }
      if (!token) {
        // Objects in whole feet (1 ft is 0.2 of a 5-ft square); resizing from the left or top edge moves that edge.
        const object = piece as SceneObject
        const feet = (value: unknown, min: number, max: number) => number(value, min, max) / 5
        const onFoot = (value: unknown) => {
          if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1000) throw new Invalid('ตำแหน่งไม่ถูกต้อง')
          return Math.round(value * 5) / 5
        }
        if (command.widthFeet !== undefined) object.width = feet(command.widthFeet, 2, 250)
        if (command.heightFeet !== undefined) object.height = feet(command.heightFeet, 2, 250)
        if (command.x !== undefined) object.x = onFoot(command.x)
        if (command.y !== undefined) object.y = onFoot(command.y)
      }
      return {}
    }
    case 'face': {
      // 0.14: turn a token (aims a Bullseye Lantern): its owner or the DM, one of 8 directions.
      const target = board()
      const token = get(target.tokens, command.tokenId)
      owns(member, get(room.actors, token.actorId))
      const facing = number(command.facing, 0, 315, 45)
      if (facing) token.facing = facing
      else delete token.facing
      return {}
    }
    case 'moveTokens': {
      const target = board()
      if (command.tokens !== undefined) {
        // Tokens let go on the board, each with the square it was dropped on (taken at any revision, see app.ts).
        if (!Array.isArray(command.tokens) || command.tokens.length < 1 || command.tokens.length > 100) throw new Invalid('เลือกได้สูงสุด 100 Token')
        const drops = new Map(command.tokens.map(record).map(drop => {
          const token = get(target.tokens, drop.id)
          owns(member, get(room.actors, token.actorId))
          unlocked(target, token)
          return [token, { x: number(drop.x, -1000, 1000, .5), y: number(drop.y, -1000, 1000, .5) }] as const
        }))
        for (const [token, to] of drops) walk(target, token, to)
        return {}
      }
      if (!Array.isArray(command.tokenIds) || command.tokenIds.length < 1 || command.tokenIds.length > 100) throw new Invalid('เลือกได้สูงสุด 100 Token')
      const dx = number(command.dx, -2000, 2000, .5)
      const dy = number(command.dy, -2000, 2000, .5)
      const moves = [...new Set(command.tokenIds)].map(key => {
        const token = get(target.tokens, key)
        owns(member, get(room.actors, token.actorId))
        unlocked(target, token)
        return { token, x: number(token.x + dx, -1000, 1000, .5), y: number(token.y + dy, -1000, 1000, .5) }
      })
      for (const { token, x, y } of moves) walk(target, token, { x, y })
      return {}
    }
    case 'removeToken': {
      requireDM(member)
      const target = scene()
      const token = get(target.tokens, command.tokenId)
      if (target.combat?.order.some(entry => entry.actorId === token.actorId)) {
        throw new Conflict('ให้นำ Token ออกหลังจบการต่อสู้')
      }
      target.tokens = withTokenRoles(target, room.actors).filter(item => item.id !== token.id)
      if (!room.scenes.some(scene => scene.tokens.some(entry => entry.actorId === token.actorId))) {
        room.actors = room.actors.filter(actor => actor.id !== token.actorId || !actor.temp)
      }
      return {}
    }
    case 'savedRolls': {
      // 0.23: the character's named formulas for the dice bar (owner or DM).
      const creature = actor()
      owns(member, creature)
      const list = parseSavedRolls(command.savedRolls)
      if (list.length) creature.savedRolls = list
      else delete creature.savedRolls
      return {}
    }
    case 'roll': {
      const formula = text(command.formula)
      const label = command.label ? text(command.label) : 'ทอยเต๋า'
      // A plain d20 with Advantage or Disadvantage rolls two and keeps one, like sheet rolls do.
      const d20Only = /^1?d20([+-]\d{1,3})?$/i.exec(formula.replace(/\s/g, ''))
      if (d20Only && (command.advantage === true || command.disadvantage === true)) {
        return saveRoll(label + (command.advantage === true ? ' · Advantage' : ' · Disadvantage'),
          d20(Number(d20Only[1] ?? 0), command.advantage === true, command.disadvantage === true))
      }
      // 0.29: a saved roll from a character's sheet, in a fight with a target picked: Pending Damage on that target.
      if (typeof command.actorId === 'string' && command.actorId) {
        const creature = actor()
        owns(member, creature)
        const fight = fightTarget(creature)
        if (fight) return pendingDamage(fight.where, fight.victim, label + ' → ' + fight.victim.name, rollPool(formula), { sourceId: creature.id })
      }
      return saveRoll(label, rollPool(formula))
    }
    case 'sheetRoll': {
      const creature = actor()
      owns(member, creature)
      const rollType = command.rollType
      const weapon = command.weaponIndex === undefined ? undefined : creature.attacks?.[number(command.weaponIndex, 0, 19)]
      if (command.weaponIndex !== undefined && !weapon) throw new Invalid('รายการโจมตีเปลี่ยนแล้ว')
      if (rollType === 'damage') {
        // 0.29: in a fight with a target picked, the roll is Pending Damage on that target.
        const fight = fightTarget(creature)
        // A critical hit called by hand (the DM ruled one, or the attack was rolled elsewhere): twice the dice, the same modifier.
        const critical = command.critical === true ? { critical: true } : {}
        const result = rollDice(weapon?.damage ?? creature.damage, die, command.critical === true)
        if (!fight) return saveRoll('Damage · ' + (weapon?.name ?? creature.name), result, critical)
        return pendingDamage(fight.where, fight.victim, 'Damage · ' + (weapon?.name ?? creature.name) + ' → ' + fight.victim.name, result,
          { sourceId: creature.id, damageKind: weapon?.damageKind, ...critical })
      }
      if (rollType === 'death') {
        const target = active()
        const encounter = target.combat
        if (!encounter || encounter.order[encounter.turn]?.actorId !== creature.id) throw new Invalid('ยังไม่ถึงเทิร์นของตัวละคร')
        const key = encounter.round + ':' + creature.id
        if (encounter.deathSaveAt === key) throw new Conflict('ทอย Death Save สำหรับเทิร์นนี้แล้ว')
        const face = die(20)
        deathSave(creature, face)
        encounter.deathSaveAt = key
        return saveRoll(deathSaveLabel(creature.name), { formula: '1d20', faces: [face], total: face, modifier: 0 }, { outcome: face === 20 ? 'Natural 20' : face >= 10 ? 'สำเร็จ' : 'ล้มเหลว' })
      }
      if (rollType === 'attack' || rollType === 'spellAttack') {
        const target = active()
        const victim = get(room.actors, command.targetId)
        const spell = rollType === 'spellAttack'
        // 0.29: an Off-hand Attack: a Light weapon (two on the sheet), a Bonus Action, no positive modifier in its damage.
        const offHand = !spell && command.offHand === true
        if (offHand && (!weapon || !weaponTraits(weapon).light || !canOffHand(creature))) throw new Invalid('โจมตีมือรองต้องใช้อาวุธ Light และมีอาวุธ Light สองชิ้น')
        // 0.31: a weapon attack is the Action Bar's action (one path, one count).
        if (!spell) return runCommand(room, member, { ...command, type: 'useAction', actionId: weaponActionId(command.weaponIndex === undefined ? undefined : Number(command.weaponIndex), offHand), targetIds: [victim.id] }, clipboard)
        return attackRoll(target, creature, victim, {
          spell, weapon, weaponIndex: command.weaponIndex === undefined ? undefined : Number(command.weaponIndex), offHand,
          label: (weapon?.name ?? rollType) + (offHand ? ' (มือรอง)' : ''),
          formula: spell ? text(command.formula) : offHand ? offHandDamage(creature, weapon!) : weapon?.damage ?? creature.damage,
          damageKind: spell ? undefined : (weapon ?? creature.attacks?.find(attack => attack.bonus === creature.attack && attack.damage === creature.damage))?.damageKind,
          // Spend the slot only once the attack is valid (target in scene, not behind full cover).
          before: () => {
            if (spell) spendSlot(creature, command.slotLevel, command.pact === true)
            noteUse(target, creature.id, offHand ? 'bonus' : spell ? 'spell' : 'weapon')
          }
        })
      }
      if (rollType === 'initiative') {
        const odds = decide(rollOdds(creature, 'initiative'))
        return saveRoll('Initiative · ' + creature.name + odds.note, inspired(creature, d20(creature.initiative + d20Penalty(creature), odds.advantage, odds.disadvantage)))
      }
      if (rollType !== 'check' && rollType !== 'save') throw new Invalid('ประเภทการทอยไม่ถูกต้อง')
      if (!abilities.includes(command.ability as typeof abilities[number])) throw new Invalid('เลือกค่าความสามารถ')
      const ability = command.ability as typeof abilities[number]
      const skill = typeof command.skill === 'string' && Object.hasOwn(commonSkills, command.skill) ? command.skill as Skill : undefined
      const trained = rollType === 'save' ? creature.savingThrows?.[ability] : skill ? creature.skillChecks?.[skill] : undefined
      const score = skill && rollType === 'check' ? commonSkills[skill] : ability
      const bonus = trained ? bonusForCheck(creature, trained) : modifier(creature.abilities[score]) + (command.proficient === true ? creature.proficiency : 0)
      const checkOdds = rollOdds(creature, rollType, ability)
      const odds = decide(checkOdds)
      if (rollType === 'check' && creature.effects?.some(effect => effect.condition === helpCondition)) creature.effects = creature.effects.filter(effect => effect.condition !== helpCondition)
      return saveRoll((rollType === 'check' && skill ? skill : ability) + ' ' + rollType + ' · ' + creature.name + odds.note,
        inspired(creature, d20(bonus + d20Penalty(creature), odds.advantage, odds.disadvantage)), {
          ...(checkOdds.autoFail ? { outcome: 'ล้มเหลวอัตโนมัติ (' + checkOdds.autoFail + ')' } : {}), ...(rollType === 'check' ? { check: { actorId: creature.id } } : {}) })
    }
    case 'weaponMastery': {
      const roll = get(room.rolls, command.rollId)
      const creature = get(room.actors, roll.sourceId)
      if (!controlsActor(creature, member.id)) throw new Forbidden('คุณไม่ได้ควบคุมตัวนี้')
      const target = active()
      const mastery = masteryOffer(roll, target.combat)
      if (!mastery || roll.sceneId !== target.id || ![creature.id, roll.targetId].every(id => target.tokens.some(token => token.actorId === id))) {
        throw new Invalid('ใช้ Weapon Mastery กับการโจมตีนี้ไม่ได้แล้ว')
      }
      const victim = get(room.actors, roll.targetId)
      mastery.used = true
      const label = mastery.kind + ' · ' + victim.name + (mastery.kind === 'Topple' ? ' · DC ' + mastery.dc : '')
      if (mastery.kind === 'Graze') {
        return pendingDamage(target, victim, label, rollDice(String(mastery.modifier)), {
          sourceId: creature.id, damageKind: mastery.damageKind
        })
      }
      if (mastery.kind === 'Topple') {
        return saveRoll(label, { total: mastery.dc, faces: [], formula: 'CON Save DC', modifier: 0 }, {
          sceneId: target.id, sourceId: creature.id, targetId: victim.id,
          cast: { ability: 'CON', dc: mastery.dc, targetId: victim.id, half: false, spell: mastery.kind, condition: 'Prone' }
        })
      }
      addLog(room, { kind: 'combat', sceneId: target.id, text: creature.name + ' · ' + label + ' · ' + masteryInstructions[mastery.kind] })
      return {}
    }
    case 'rider': {
      // 0.29: an On-hit Rider on a hit just rolled (Sneak Attack, Divine Smite): its own Pending Damage on the same target.
      const roll = get(room.rolls, command.rollId)
      const creature = get(room.actors, roll.sourceId)
      owns(member, creature)
      const target = active()
      const combat = target.combat
      const victim = get(room.actors, roll.targetId)
      if (!combat || roll.sceneId !== target.id) throw new Invalid('ผลเสริมใช้ได้ระหว่างการต่อสู้ในฉากนี้')
      const kind = command.kind as RiderKind
      if (!Object.hasOwn(riderLabels, kind)) throw new Invalid('ไม่มีผลเสริมนี้')
      if (!riderOptions(roll, creature, combat, combat.uses?.[creature.id]?.sneakTurn, victim).includes(kind)) throw new Invalid(riderLabels[kind] + ' ใช้กับการโจมตีนี้ไม่ได้แล้ว')
      const weapon = roll.attack!.weaponIndex === undefined ? undefined : creature.attacks?.[roll.attack!.weaponIndex]
      const use = { ...freshUse(), ...combat.uses?.[creature.id] }
      let dice: number
      if (kind === 'sneakAttack') {
        dice = sneakDice(creature)
        use.sneakTurn = roll.attack!.turnKey
      } else if (kind === 'huntersMark') {
        // 0.30: 1d6 Force on every hit against the marked creature; nothing spent.
        dice = 1
      } else {
        const level = number(command.slotLevel, 1, 9)
        spendSlot(creature, level, command.pact === true)
        dice = smiteDice(level, fiendOrUndead(victim))
        use.bonus++
      }
      combat.uses = { ...combat.uses, [creature.id]: use }
      roll.attack = { ...roll.attack!, riders: [...(roll.attack!.riders ?? []), kind] }
      const sides = kind === 'divineSmite' ? 8 : 6
      // A critical hit doubles the rider's dice too.
      return pendingDamage(target, victim, riderLabels[kind] + ' · ' + victim.name, rollDice(dice + 'd' + sides, die, roll.outcome === 'คริติคัล'), {
        sourceId: creature.id, critical: roll.outcome === 'คริติคัล',
        damageKind: kind === 'divineSmite' ? 'radiant' : kind === 'huntersMark' ? 'force' : weapon?.damageKind
      })
    }
    case 'combat': {
      requireDM(member)
      const target = active()
      if (target.combat) throw new Conflict('กำลังต่อสู้อยู่')
      if (!Array.isArray(command.participants) || !command.participants.length) throw new Invalid('เลือกผู้ร่วมต่อสู้')
      startCombat(room, target, command.participants, command.surprised)
      return {}
    }
    case 'endTurn': {
      // A player ends their own character's turn; the DM can end anyone's.
      const target = active()
      const combat = target.combat
      if (!combat) throw new Invalid('ยังไม่ได้เริ่มการต่อสู้')
      const currentActor = get(room.actors, combat.order[combat.turn].actorId)
      if (member.role !== 'dm' && (!controlsActor(currentActor, member.id) || command.actorId !== currentActor.id)) throw new Forbidden('ยังไม่ถึงเทิร์นของคุณ')
      advanceTurn(target, combat)
      return {}
    }
    case 'previousTurn': {
      requireDM(member)
      const combat = active().combat
      if (!combat) throw new Invalid('ยังไม่ได้เริ่มการต่อสู้')
      if (combat.turn > 0) combat.turn--
      else if (combat.round > 1) { combat.round--; combat.turn = combat.order.length - 1 }
      else throw new Invalid('นี่คือเทิร์นแรกของการต่อสู้แล้ว')
      return {}
    }
    case 'undo': {
      // Anyone takes back their own newest step (Ctrl+Z); a step someone else built on is dropped, not overwritten.
      const outcome = undoLast(room, member)
      if (outcome.result === 'empty') throw new Invalid('ไม่มีอะไรให้ย้อนแล้ว')
      if (outcome.result === 'blocked') return { notice: 'ย้อน' + outcome.label + 'ไม่ได้ เพราะมีคนแก้ต่อแล้ว · กด Ctrl+Z อีกครั้งเพื่อย้อนขั้นก่อนหน้า' }
      return { notice: 'ย้อน' + outcome.label + 'แล้ว' }
    }
    case 'dismissOffer': {
      // 0.14: the DM (or the caster's player) decides not to apply a failed save's condition.
      const roll = get(room.rolls, command.rollId)
      if (!roll.offer) throw new Invalid('ผลทอยนี้ไม่มี Condition ให้ใส่')
      if (member.role !== 'dm') {
        if (roll.offer.dmOnly) throw new Forbidden('DM เป็นคนตัดสินผลนี้')
        owns(member, get(room.actors, roll.offer.sourceId))
      }
      roll.offer.dismissed = true
      return {}
    }
    case 'applyOffer': {
      // A roll's condition button (a failed save's condition, Hide's Invisible). Hide's is the DM's call only (0.31 QA).
      const roll = get(room.rolls, command.rollId)
      const offer = roll.offer
      if (!offer || offer.dismissed || roll.undone) throw new Invalid('ผลทอยนี้ไม่มี Condition ให้ใส่')
      if (member.role !== 'dm') {
        if (offer.dmOnly) throw new Forbidden('DM เป็นคนตัดสินผลนี้')
        owns(member, get(room.actors, offer.sourceId))
      }
      const target = get(room.actors, offer.targetId)
      if (offer.concentration) concentrate(get(room.actors, offer.sourceId), offer.label)
      target.effects = [...(target.effects ?? []).filter(effect => !(effect.condition === offer.condition && effect.sourceId === offer.sourceId)),
        { id: id(), condition: offer.condition, sourceId: offer.sourceId, sourceLabel: offer.label, ...(offer.concentration ? { concentration: true } : {}) }]
      offer.dismissed = true
      addLog(room, { kind: 'combat', sceneId: sceneOf(room, target.id), text: target.name + ' ได้ ' + offer.condition + ' จาก ' + offer.label })
      return {}
    }
    case 'dmNotes': {
      // Secret notes on a scene or a sheet: the DM writes them, players never get them.
      requireDM(member)
      const notes = command.notes === '' ? undefined : text(command.notes, 5000)
      const holder: { dmNotes?: string } = command.actorId ? actor() : scene()
      if (notes) holder.dmNotes = notes
      else delete holder.dmNotes
      return {}
    }
    case 'redo': {
      // Ctrl+Y / Ctrl+Shift+Z: put back your own last undo, unless someone has changed it since.
      const outcome = redoLast(room, member)
      if (outcome.result === 'empty') throw new Invalid('ไม่มีอะไรให้ทำซ้ำ')
      if (outcome.result === 'blocked') return { notice: 'ทำซ้ำ' + outcome.label + 'ไม่ได้ เพราะมีคนแก้ต่อแล้ว' }
      return { notice: 'ทำซ้ำ' + outcome.label + 'แล้ว' }
    }
    case 'opportunity': {
      // The controller of the creature that may strike answers: attack (main attack, uses the Reaction) or pass.
      const target = active()
      const combat = target.combat
      const prompt = combat?.prompts?.find(item => item.id === command.promptId)
      if (!combat || !prompt) throw new Conflict('Opportunity Attack นี้หมดเวลาแล้ว')
      owns(member, get(room.actors, prompt.attackerId))
      combat.prompts = combat.prompts!.filter(item => item.id !== prompt.id)
      if (command.attack !== true) return {}
      if (!target.tokens.some(token => token.actorId === prompt.targetId)) throw new Invalid('เป้าหมายออกจากฉากแล้ว')
      // An Opportunity Attack is a melee attack: use the first melee weapon on the sheet, so its traits (Finesse) count.
      const melee = (get(room.actors, prompt.attackerId).attacks ?? []).findIndex(weapon => !weaponTraits(weapon).ranged)
      return runCommand(room, member, { type: 'sheetRoll', rollType: 'attack', sceneId: target.id, actorId: prompt.attackerId, targetId: prompt.targetId,
        ...(melee >= 0 ? { weaponIndex: melee } : {}) })
    }
    case 'terrain': {
      // DM paints Difficult Terrain (any scene, vision or not), or clears it.
      requireDM(member)
      const target = scene()
      if (!Array.isArray(command.cells) || command.cells.length > 5000) throw new Invalid('ระบายได้ครั้งละไม่เกิน 5000 ช่อง')
      const cells = new Set(target.terrain ?? [])
      for (const cell of command.cells.map(cellKey)) {
        if (command.mode === 'difficult') cells.add(cell)
        else if (command.mode === 'clear') cells.delete(cell)
        else throw new Invalid('เลือกชนิดพื้นที่')
      }
      if (cells.size > 40000) throw new Invalid('Difficult Terrain ในฉากมากเกินไป')
      target.terrain = [...cells]
      return {}
    }
    case 'standUp': {
      // Prone → standing costs half the creature's Speed this turn (counted, not enforced).
      const target = board()
      const creature = actor()
      owns(member, creature)
      if (!hasCondition(creature, 'Prone')) throw new Invalid('ตัวนี้ไม่ได้ล้มอยู่')
      creature.conditions = formatConditions(parseConditions(creature.conditions).filter(item => conditionBase(item.name).base !== 'Prone'))
      if (creature.effects) creature.effects = creature.effects.filter(effect => effect.condition !== 'Prone')
      countMove(target, creature.id, Math.floor(speedNow(creature, room.settings?.encumbrance !== false) / 2))
      return {}
    }
    case 'turnAction': {
      // Owner or DM marks Action / Bonus Action / Reaction / Disengage by hand, or uses Action Surge. Counting only.
      const target = board()
      const creature = actor()
      owns(member, creature)
      const combat = target.combat
      if (!combat?.order.some(entry => entry.actorId === creature.id)) throw new Invalid('ตัวนี้ไม่ได้อยู่ในการต่อสู้')
      const use: TurnUse = { ...freshUse(), ...combat.uses?.[creature.id] }
      const count = (value: unknown) => number(value, 0, 9)
      if (command.kind === 'action') use.manualActions = count(command.value)
      else if (command.kind === 'bonus') use.bonus = count(command.value)
      else if (command.kind === 'reaction') use.reaction = command.value === true
      else if (command.kind === 'disengage') use.disengaged = command.value === true
      else if (command.kind === 'surge') {
        const surge = creature.resources?.find(resource => resource.name === 'Action Surge')
        if (!surge || surge.used >= surge.max) throw new Invalid('ไม่มี Action Surge เหลือ')
        surge.used++
        use.extraActions++
      } else throw new Invalid('เลือกสิ่งที่จะใช้')
      combat.uses = { ...combat.uses, [creature.id]: use }
      return {}
    }
    case 'settings': {
      requireDM(member)
      const input = record(command.settings)
      // Only the rules named in this command change.
      const next = { ...room.settings }
      if (input.autoDamage !== undefined) next.autoDamage = input.autoDamage === true
      if (input.encumbrance !== undefined) next.encumbrance = input.encumbrance === true
      if (input.advancement !== undefined) {
        if (input.advancement !== 'milestone' && input.advancement !== 'xp') throw new Invalid('เลือกวิธีเลื่อนระดับ')
        next.advancement = input.advancement
      }
      room.settings = next
      return {}
    }
    case 'spendHitDie': {
      const creature = actor()
      owns(member, creature)
      if (room.scenes.some(scene => scene.combat?.order.some(entry => entry.actorId === creature.id))) throw new Invalid('พักระหว่างการต่อสู้ไม่ได้')
      if (creature.hp < 1 || creature.life !== 'active') throw new Invalid('ต้องมี HP อย่างน้อย 1 จึงพักได้')
      const size = command.die as RestDie
      const pool = hitDiceLeft(creature)[size]
      if (!restDice.includes(size) || !pool?.left) throw new Invalid('ไม่มี Hit Die ' + String(command.die) + ' เหลือ')
      const face = die(Number(size.slice(1)))
      const healed = hitDieHealing(face, creature.abilities.CON)
      const before = creature.hp
      heal(creature, healed)
      creature.hitDiceSpent = { ...creature.hitDiceSpent, [size]: (creature.hitDiceSpent?.[size] ?? 0) + 1 }
      addLog(room, { kind: 'hp', text: creature.name + ' ใช้ Hit Die ' + size + ' ฟื้น ' + (creature.hp - before) + ' HP' })
      return saveRoll('Hit Die · ' + creature.name, { formula: '1' + size + '+CON', faces: [face], modifier: healed - face, total: healed })
    }
    case 'rest': {
      const kind = command.kind === 'long' ? 'long' : 'short'
      const ids = Array.isArray(command.actorIds) ? command.actorIds : [command.actorId]
      if (!ids.length || ids.length > 12) throw new Invalid('เลือกตัวละครที่จะพัก')
      const resting = ids.map(key => get(room.actors, key))
      resting.forEach(creature => owns(member, creature))
      if (resting.some(creature => room.scenes.some(scene => scene.combat?.order.some(entry => entry.actorId === creature.id)))) throw new Invalid('พักระหว่างการต่อสู้ไม่ได้')
      const skipped = resting.filter(creature => kind === 'long' && (creature.hp < 1 || creature.life !== 'active'))
      for (const creature of resting) if (!skipped.includes(creature)) Object.assign(creature, restedSheet(creature, kind))
      const rested = resting.filter(creature => !skipped.includes(creature))
      if (rested.length) addLog(room, { kind: 'hp', text: rested.map(creature => creature.name).join(', ') + (kind === 'long' ? ' พักยาว (Long Rest)' : ' พักสั้น (Short Rest)') })
      return { skipped: skipped.map(creature => creature.name) }
    }
    case 'useResource': {
      const creature = actor()
      owns(member, creature)
      const resource = creature.resources?.[number(command.index, 0, 11)]
      if (!resource) throw new Invalid('ทรัพยากรนี้เปลี่ยนแล้ว')
      const used = number(command.used, 0, resource.max)
      if (command.log === true && used > resource.used) {
        addLog(room, { kind: 'combat', sceneId: sceneOf(room, creature.id), text: creature.name + ' ใช้ ' + resource.name + (used - resource.used > 1 ? ' ' + (used - resource.used) : '') + ' · เหลือ ' + (resource.max - used) + '/' + resource.max })
      }
      resource.used = used
      return {}
    }
    case 'conditions': {
      const creature = actor()
      owns(member, creature)
      if (!Array.isArray(command.conditions) || command.conditions.length > 20) throw new Invalid('เลือก Condition ได้สูงสุด 20 อย่าง')
      creature.conditions = formatConditions(command.conditions.map(value => {
        const entry = record(value)
        const name = text(entry.name, 40)
        if (name.includes(',') || name.includes(':')) throw new Invalid('ชื่อ Condition ไม่ถูกต้อง')
        return { name, rounds: entry.rounds === undefined ? undefined : number(entry.rounds, 1, 99) }
      }))
      if (creature.effects?.some(effect => effect.condition === 'Concentration') && incapacitating.some(name => creature.conditions.split(/,\s*/).some(part => part.split(':')[0] === name))) {
        breakConcentration(room, creature, 'ทำอะไรไม่ได้')
      }
      return {}
    }
    case 'addEffect': {
      // The DM, or a player applying it with a creature they control (casting Hold Person, say).
      const source = command.sourceId ? get(room.actors, command.sourceId) : undefined
      const targets = (Array.isArray(command.targetIds) ? command.targetIds : []).map(key => get(room.actors, key))
      if (!targets.length || targets.length > 12) throw new Invalid('เลือกเป้าหมาย 1–12 ตัว')
      if (member.role !== 'dm') {
        if (command.hidden === true) throw new Forbidden('Condition ลับใช้ได้เฉพาะ DM')
        if (source) owns(member, source)
        else targets.forEach(creature => owns(member, creature))
      }
      const condition = text(command.condition, 40)
      if (condition.includes(',') || condition.includes(':')) throw new Invalid('ชื่อ Condition ไม่ถูกต้อง')
      const ends = command.ends === undefined ? undefined : (() => {
        const value = record(command.ends)
        const actorId = get(room.actors, value.actorId).id
        return { at: value.at === 'start' ? 'start' as const : 'end' as const, actorId, turns: number(value.turns ?? 1, 1, 100) }
      })()
      const save = command.save === undefined ? undefined : (() => {
        const value = record(command.save)
        return { ability: readAbility(value.ability), dc: number(value.dc, 1, 40), at: value.at === 'start' ? 'start' as const : 'end' as const }
      })()
      const concentration = command.concentration === true && Boolean(source)
      const label = command.sourceLabel ? text(command.sourceLabel, 60) : undefined
      // 0.20: ongoing damage, and AC changes (owners change only their own creatures' AC).
      const damage = command.damage === undefined ? undefined : (() => {
        const value = record(command.damage)
        const formula = text(value.formula, 20)
        parseDice(formula)
        return { formula, kind: damageKind(value.kind), at: value.at === 'start' ? 'start' as const : 'end' as const }
      })()
      const ac = command.ac === undefined ? undefined : number(command.ac, -10, 10)
      if (ac === 0) throw new Invalid('ใส่ค่า AC ที่เปลี่ยน')
      if (ac !== undefined && member.role !== 'dm') targets.forEach(creature => owns(member, creature))
      // One Concentration at a time: a new spell ends the old one.
      if (concentration && source) concentrate(source, label, command.hidden === true)
      for (const creature of targets) {
        if ((creature.effects?.length ?? 0) >= 30) throw new Invalid(creature.name + ' มี Condition มากเกินไป')
        const effect: Effect = {
          id: id(), condition, level: condition === 'Exhaustion' ? number(command.level ?? 1, 1, 6) : undefined,
          sourceId: source?.id, sourceLabel: label, concentration: concentration || undefined, ends, save, hidden: command.hidden === true || undefined,
          ...(damage ? { damage } : {}), ...(ac ? { ac } : {})
        }
        creature.effects = [...(creature.effects ?? []), effect]
        if (incapacitating.includes(condition) && creature.effects.some(entry => entry.condition === 'Concentration')) breakConcentration(room, creature, 'ทำอะไรไม่ได้')
      }
      if (command.hidden !== true) addLog(room, { kind: 'combat', text: targets.map(creature => creature.name).join(', ') + ' ติด ' + condition + (label ? ' จาก ' + label : '') })
      return {}
    }
    case 'removeEffect': {
      const creature = actor()
      const effect = get(creature.effects ?? [], command.effectId)
      const source = effect.sourceId ? room.actors.find(item => item.id === effect.sourceId) : undefined
      if (member.role !== 'dm' && effect.hidden) throw new Forbidden('Condition ลับใช้ได้เฉพาะ DM')
      if (source?.ownerId !== member.id) owns(member, creature)
      if (effect.condition === 'Concentration') { breakConcentration(room, creature, 'เลิกตั้งสมาธิ'); return {} }
      creature.effects = (creature.effects ?? []).filter(entry => entry.id !== effect.id)
      if (!effect.hidden) addLog(room, { kind: 'combat', text: creature.name + ' พ้นจาก ' + effectName(effect) })
      return {}
    }
    case 'effectSave': {
      const creature = actor()
      const effect = get(creature.effects ?? [], command.effectId)
      if (member.role !== 'dm' && effect.hidden) throw new Forbidden('Condition ลับใช้ได้เฉพาะ DM')
      if (!effect.pending) throw new Conflict('ไม่มีการทอยเซฟที่รออยู่')
      if (command.skip === true) {
        requireDM(member)
        effect.pending = undefined
        return {}
      }
      owns(member, creature)
      const { ability, dc, reason } = effect.pending
      const trained = creature.savingThrows?.[ability]
      const bonus = (trained ? bonusForCheck(creature, trained) : modifier(creature.abilities[ability])) + d20Penalty(creature)
      const saveOdds = rollOdds(creature, 'save', ability)
      const decided = chooseMode(saveOdds, chosenMode(command))
      const result = inspired(creature, d20(bonus, decided.mode === 'advantage', decided.mode === 'disadvantage'))
      const passed = !saveOdds.autoFail && result.total >= dc
      effect.pending = undefined
      const label = reason === 'concentration' ? 'Concentration' : effectName(effect)
      const receipt = saveRoll(ability + ' save · ' + creature.name + ' · ' + label + (decided.note ? ' · ' + decided.note : ''), result, {
        outcome: (saveOdds.autoFail ? 'พลาดอัตโนมัติ (' + saveOdds.autoFail + ')' : passed ? 'ผ่าน' : 'พลาด') + ' DC ' + dc, ...(effect.hidden ? { privateTo: member.id } : {}) })
      if (reason === 'concentration' && !passed) breakConcentration(room, creature, 'พลาด CON save')
      if (reason === 'repeat' && passed) {
        creature.effects = (creature.effects ?? []).filter(entry => entry.id !== effect.id)
        if (!effect.hidden) addLog(room, { kind: 'combat', text: creature.name + ' พ้นจาก ' + effectName(effect) + ' (ผ่าน ' + ability + ' save)' })
      }
      return receipt
    }
    case 'next':
    case 'end':
    case 'tie': {
      requireDM(member)
      const target = active()
      const combat = target.combat
      if (!combat) throw new Invalid('ยังไม่ได้เริ่มการต่อสู้')
      if (command.type === 'end') {
        delete target.combat
        addLog(room, { kind: 'combat', sceneId: target.id, text: 'จบการต่อสู้' })
        // Rooms that level by XP: the defeated monsters' XP waits for the DM to share out among the characters who fought.
        if (room.settings?.advancement === 'xp') {
          const fought = combat.order.map(entry => room.actors.find(item => item.id === entry.actorId)).filter((item): item is Actor => Boolean(item))
          const total = fought.filter(item => item.kind === 'monster' && item.life === 'dead').reduce((sum, item) => sum + monsterXp(item), 0)
          const actorIds = fought.filter(item => item.kind === 'pc').map(item => item.id)
          if (total > 0 && actorIds.length) target.xpAward = { total, actorIds, at: Date.now() }
        }
      } else if (command.type === 'tie') {
        const index = combat.order.findIndex(entry => entry.actorId === command.actorId)
        if (index < 1 || combat.order[index].initiative !== combat.order[index - 1].initiative) throw new Invalid('สลับได้เฉพาะ Initiative ที่เสมอกัน')
        const order = combat.order
        const current = order[combat.turn].actorId
        ;[order[index - 1], order[index]] = [order[index], order[index - 1]]
        combat.turn = order.findIndex(entry => entry.actorId === current)
      } else advanceTurn(target, combat)
      return {}
    }
    case 'damage': {
      requireDM(member)
      const target = active()
      const creature = actor()
      if (!target.tokens.some(token => token.actorId === creature.id)) throw new Invalid('เป้าหมายต้องอยู่ในฉาก')
      const roll = get(room.rolls, command.rollId)
      if (roll.undone || roll.targetId !== creature.id || roll.applied === undefined || (roll.sceneId && roll.sceneId !== target.id)) throw new Invalid('ผลทอยนี้ใช้กับเป้าหมายไม่ได้')
      // 0.29: "ไม่เกิดผล": the DM rejects Pending Damage; no HP lost, and the log says so for everyone.
      if (command.reject === true) {
        if (roll.applied) throw new Conflict('ผลนี้ถูกจัดการไปแล้ว')
        roll.applied = true
        roll.rejected = true
        addLog(room, { kind: 'combat', sceneId: target.id, text: 'DM ไม่ให้เกิดผล: ' + roll.label + ' (' + roll.total + ')' })
        return {}
      }
      if (!roll.applied) {
        const kind = damageKind(command.damageKind)
        const lost = applyDamage(target, creature, number(command.amount, 0, 9999), kind, roll.critical, room)
        roll.applied = true
        if (lost > 0) addLog(room, { kind: 'hp', text: damageText(creature, lost, kind), sceneId: target.id })
      }
      return {}
    }
    case 'settleQueue': {
      // The DM settles what waits on the queue in one step (and one undo): the monsters' saves, or Pending Damage.
      // Each entry is one the DM saw, with their own edits; one already settled meanwhile is skipped, never taken twice.
      requireDM(member)
      const target = active()
      const entries = (value: unknown) => {
        if (value === undefined) return []
        if (!Array.isArray(value) || value.length > 100) throw new Invalid('รายการที่รอไม่ถูกต้อง')
        return value.map(record)
      }
      const here = (roll: Roll | undefined, actorId: string | undefined): roll is Roll => Boolean(roll && !roll.undone && (!roll.sceneId || roll.sceneId === target.id)
        && target.tokens.some(token => token.actorId === actorId))
      let settled = 0
      const first = room.rolls.length
      for (const entry of entries(command.saves)) {
        const roll = room.rolls.find(item => item.id === entry.rollId)
        const victim = room.actors.find(item => item.id === roll?.cast?.targetId)
        // A character's save stays with its player (or the DM's own button for it).
        if (!here(roll, victim?.id) || !roll.cast || roll.cast.resolved || victim?.kind !== 'monster') continue
        resolveSave(ctx, target, roll, entry.proficient === true)
        settled++
      }
      for (const entry of entries(command.damage)) {
        const amount = number(entry.amount, 0, 9999)
        const kind = damageKind(entry.damageKind)
        const roll = room.rolls.find(item => item.id === entry.rollId)
        const creature = room.actors.find(item => item.id === roll?.targetId)
        if (!here(roll, creature?.id) || !creature || roll.applied !== false) continue
        const lost = applyDamage(target, creature, amount, kind, roll.critical, room)
        roll.applied = true
        if (lost > 0) addLog(room, { kind: 'hp', text: damageText(creature, lost, kind), sceneId: target.id })
        settled++
      }
      if (!settled) throw new Conflict('ผลเหล่านี้ถูกจัดการไปแล้ว')
      if (settled > 1) {
        const batch = id()
        for (const roll of room.rolls.slice(first)) roll.batch = batch
      }
      return {}
    }
    case 'areaDamage': {
      requireDM(member)
      const target = active()
      if (!target.combat) throw new Invalid('เริ่ม Encounter ก่อนใช้ AoE')
      const input = record(command.area)
      const coordinates = (value: unknown) => {
        const point = record(value)
        return { x: number(point.x, -1000, 1000, .5), y: number(point.y, -1000, 1000, .5) }
      }
      if (typeof input.kind !== 'string' || !Object.hasOwn(areaLabels, input.kind)) throw new Invalid('เลือกรูปทรง AoE')
      const area: Area = { kind: input.kind as Area['kind'], from: coordinates(input.from), to: coordinates(input.to) }
      if (!validArea(area) || Math.hypot(area.from.x - area.to.x, area.from.y - area.to.y) > 200) throw new Invalid('ขนาดพื้นที่ AoE ไม่ถูกต้อง')
      const outline = areaOutline(area)
      const kind = damageKind(command.damageKind)
      const allowed = target.tokens.flatMap(token => {
        const creature = get(room.actors, token.actorId)
        return creature.life !== 'dead' && areaContains(outline, center(token, creature)) ? [creature] : []
      })
      if (!Array.isArray(command.targets) || !command.targets.length || command.targets.length > 100) throw new Invalid('เลือกเป้าหมายในพื้นที่ AoE')
      const effects = command.targets.map(value => {
        const entry = record(value)
        if (entry.effect !== 'full' && entry.effect !== 'half') throw new Invalid('เลือกผลของเป้าหมาย')
        return { actor: get(allowed, entry.actorId), multiplier: entry.effect === 'half' ? .5 : 1 }
      })
      if (new Set(effects.map(entry => entry.actor.id)).size !== effects.length) throw new Invalid('เลือกเป้าหมายซ้ำ')
      const result = rollDice(text(command.formula))
      const hits = effects.map(entry => ({ actor: entry.actor, lost: applyDamage(target, entry.actor, Math.max(0, Math.floor(result.total * entry.multiplier)), kind, false, room) }))
      const hurt = hits.filter(hit => hit.lost > 0)
      if (hurt.length) addLog(room, { kind: 'hp', sceneId: target.id, text: 'AoE ' + damageKinds[kind][0] + ' · ' +
        hurt.map(hit => hit.actor.name + ' −' + hit.lost + (hit.actor.hp === 0 ? ' ล้มลง' : '')).join(', ') })
      target.areaEffect = { area, kind, at: Date.now() }
      return saveRoll('AoE · ' + areaLabels[area.kind] + ' · ' + damageKinds[kind][0], result, {
        sceneId: target.id, sourceId: target.combat.order[target.combat.turn].actorId, outcome: effects.length + ' เป้าหมาย'
      })
    }
    case 'heal': {
      requireDM(member)
      const creature = actor()
      const amount = number(command.amount, 1, 9999)
      const revived = creature.life === 'dead'
      heal(creature, amount, true)
      const sceneId = sceneOf(room, creature.id)
      if (sceneId) addLog(room, { kind: 'hp', text: healText(creature, amount, revived), sceneId })
      return {}
    }
    case 'groupHp': {
      // 0.20, DM: the same ±HP to every picked creature (Resistance per creature), one undo step.
      requireDM(member)
      const where = scene()
      if (!Array.isArray(command.actorIds) || command.actorIds.length < 1 || command.actorIds.length > 50) throw new Invalid('เลือก 1–50 ตัว')
      const creatures = [...new Set(command.actorIds)].map(key => get(room.actors, key))
      if (creatures.some(creature => !where.tokens.some(token => token.actorId === creature.id))) throw new Invalid('ทุกตัวต้องอยู่ในฉากนี้')
      const amount = number(command.amount, 1, 9999)
      if (command.mode === 'damage') {
        const kind = damageKind(command.damageKind)
        const hits = creatures.map(creature => ({ creature, lost: applyDamage(where, creature, amount, kind, false, room) }))
        addLog(room, { kind: 'hp', sceneId: where.id, text: 'หัก ' + amount + (kind === 'untyped' ? '' : ' (' + damageKinds[kind][0] + ')') + ' · ' +
          hits.map(hit => hit.creature.name + ' −' + hit.lost + (hit.creature.hp === 0 ? ' ล้มลง' : '')).join(', ') })
      } else if (command.mode === 'heal') {
        for (const creature of creatures) heal(creature, amount)
        addLog(room, { kind: 'hp', sceneId: where.id, text: creatures.map(creature => creature.name).join(', ') + ' ฟื้น ' + amount + ' HP' })
      } else throw new Invalid('ประเภทการปรับ HP ไม่ถูกต้อง')
      return {}
    }
    case 'adjustHp': {
      const creature = actor()
      // 0.28: a player adjusts their own Character's and Companion's HP; monsters and reviving stay with the DM.
      if (member.role !== 'dm') {
        if (creature.kind !== 'pc' || !controlsActor(creature, member.id)) throw new Forbidden('ปรับ HP ได้เฉพาะ Character และ Companion ของคุณ')
        if (creature.life === 'dead') throw new Forbidden('ให้ DM เป็นผู้ชุบชีวิต')
      }
      const where = scene()
      if (!where.tokens.some(token => token.actorId === creature.id)) throw new Invalid('ไม่พบ Token ในฉาก')
      const amount = number(command.amount, 1, 9999)
      if (command.mode === 'damage') {
        const kind = damageKind(command.damageKind)
        const lost = applyDamage(where, creature, amount, kind, false, room)
        if (lost > 0) addLog(room, { kind: 'hp', text: damageText(creature, lost, kind), sceneId: where.id })
      } else if (command.mode === 'heal') {
        const revived = creature.life === 'dead'
        heal(creature, amount, true)
        addLog(room, { kind: 'hp', text: healText(creature, amount, revived), sceneId: where.id })
      } else if (command.mode === 'temp') {
        creature.tempHp = amount
        addLog(room, { kind: 'hp', text: creature.name + ' ได้ Temp HP ' + amount, sceneId: where.id })
      } else throw new Invalid('ประเภทการปรับ HP ไม่ถูกต้อง')
      return {}
    }
    case 'chat': {
      const message = text(command.text, 500)
      // A whisper goes to one member; the DM sees every whisper (marked as one).
      const to = command.to === undefined || command.to === '' ? undefined : get(room.members, command.to)
      if (to && to.id === member.id) throw new Invalid('กระซิบถึงตัวเองไม่ได้')
      // 0.32.2: the line keeps the command's id, so the sender's "sending…" copy gives way to it, never shown twice.
      addLog(room, { kind: 'chat', text: message, name: member.name, ...(to ? { to: to.id, fromId: member.id } : {}) },
        typeof command.commandId === 'string' ? command.commandId : undefined)
      return {}
    }
    case 'slots': {
      const creature = actor()
      owns(member, creature)
      const value = command.slots === '' ? '' : text(command.slots, 2000)
      if (command.pact === true) creature.pactSlots = value
      else {
        const over = overAfterEdit(creature.slotsOver, creature.slots, value)
        delete creature.slotsOver
        Object.assign(creature, { slots: value }, over && { slotsOver: over })
      }
      return {}
    }
    default: {
      // 0.18: vision, shops, spells, encounters and world maps live in server/commands/.
      for (const area of areas) {
        const output = area(ctx)
        if (output !== unhandled) return output
      }
      throw new Invalid('คำสั่งไม่ถูกต้อง')
    }
  }
}
