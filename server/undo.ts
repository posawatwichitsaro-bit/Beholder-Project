import type { Actor, Member, Roll, Room, Scene, Token, UndoStep } from '../shared/model.ts'
import { controlsActor } from '../shared/model.ts'
import { tiedTo } from '../shared/effects.ts'

/**
 * Undo for everyone (0.12): each member takes back only what their own
 * commands changed, newest first, 20 steps each.
 *
 * A room is split into small units (an actor, a token, an object, a wall, a
 * light, a scene's settings, a fight, the room settings…). Before a command
 * runs, each unit is fingerprinted; afterwards the units that changed are kept
 * as a step with their old value and the fingerprint they were left at.
 * Undo puts the old values back, unless someone else changed one of those
 * units since: then the step is dropped and the member is told (never
 * overwriting another person's work).
 *
 * Dice: a player's own rolls stand (no re-rolling by undo), so for a step that
 * rolled dice a player gets back only changes to their own creatures (a spent
 * slot, an Action), not the damage the roll did, even when it hit their own
 * creature (a failed save with auto damage), and not a spell on another of
 * their creatures that ended with it. A save against an effect (Concentration,
 * a repeat save) and a Death Save stand the same way: undo never asks for them again. The DM may undo their own
 * rolls: the roll stays in the log marked undone, and the HP it took comes back.
 *
 * Redo (0.13, Ctrl+Y / Ctrl+Shift+Z) puts back what this member last undid,
 * under the same rule; doing anything else clears it.
 */
type UndoUnit = UndoStep['units'][number]
export const undoDepth = 20
/** Rolls whose state undo follows (plus any Pending Damage, however old). */
const recentRolls = 100

/** Commands that are never undone: undo itself, chat, and moving between scenes is a reset. */
const skip = new Set(['undo', 'redo', 'chat'])
export const undoLabels: Record<string, string> = {
  move: 'การเดิน', moveTokens: 'การเดิน', stepCharacter: 'การเดิน', standUp: 'การลุกขึ้น',
  damage: 'การหัก HP', areaDamage: 'ความเสียหายแบบพื้นที่', heal: 'การรักษา', adjustHp: 'การปรับ HP',
  sheetRoll: 'การทอยจากชีต', roll: 'การทอย', castSave: 'การร่ายเวท', cast: 'การร่ายเวท', classFeature: 'การใช้ความสามารถของคลาส', dmNotes: 'การแก้โน้ตของ DM', music: 'การเปลี่ยนเพลง', groupHp: 'การปรับ HP หลายตัว', layers: 'การตั้งค่าชั้น', setLayer: 'การย้ายชั้น', transform: 'การปรับขนาดหรือหมุน', savedRolls: 'การแก้สูตรลูกเต๋า', spellbook: 'การแก้รายการเวท', spellSave: 'การทอยเซฟ', settleQueue: 'การจัดการผลที่รอทั้งชุด', effectSave: 'การทอยเซฟ',
  conditions: 'การเปลี่ยน Condition', addEffect: 'การเพิ่ม effect', removeEffect: 'การลบ effect',
  slots: 'การใช้ช่องเวท', useResource: 'การใช้ทรัพยากร', spendHitDie: 'การใช้ Hit Die', beyondUpdate: 'การอัปเดตจาก PDF', beyondLink: 'การแก้ลิงก์ D&D Beyond', rest: 'การพัก', magicalCunning: 'Magical Cunning',
  turnAction: 'การใช้ Action', sheet: 'การแก้ชีต', inventoryAdd: 'การเพิ่มไอเทม', inventoryRemove: 'การนำไอเทมออก', inventoryBonus: 'การตั้งโบนัสเวท',
  takeItem: 'การหยิบของ', storeItem: 'การเก็บของ', dropItem: 'การทิ้งของ', placeItem: 'การวางไอเทม', containerAdd: 'การใส่ของในกล่อง', containerRemove: 'การนำของออกจากกล่อง',
  place: 'การวาง Token', removeToken: 'การนำ Token ออก', importObject: 'การวาง Object', moveObject: 'การย้าย Object', removeObject: 'การลบ Object',
  walls: 'การแก้ผนัง', doorSettings: 'การตั้งประตู', door: 'การเปิดปิดประตู', lights: 'การแก้แหล่งแสง', darkness: 'การระบายความมืด', terrain: 'การระบาย Difficult Terrain',
  visionSettings: 'การตั้งค่าการมองเห็น', actorVision: 'การตั้งค่าการมองเห็น', lightItem: 'การจุดแสง', settings: 'การตั้งค่าห้อง', scene: 'การแก้ฉาก',
  combat: 'การเริ่มต่อสู้', end: 'การจบการต่อสู้', next: 'การไปเทิร์นถัดไป', endTurn: 'การจบเทิร์น', previousTurn: 'การย้อนเทิร์น', tie: 'การสลับลำดับ',
  template: 'การแก้ต้นแบบ', pasteBoard: 'การวาง', opportunity: 'Opportunity Attack', applyOffer: 'การใส่ Condition', useAction: 'การใช้ Action', customAction: 'การแก้ Custom Action', rider: 'ผลเสริม', weaponMastery: 'Weapon Mastery',
  unarmed: 'Grapple หรือ Shove', dodge: 'Dodge', help: 'Help', moveMark: 'การย้าย Hunter’s Mark',
  encounter: 'การแก้ Encounter', placeEncounter: 'การวาง Encounter', shop: 'การแก้ร้านค้า', buy: 'การซื้อของ', coins: 'การแก้ถุงเงิน',
  map: 'การเปลี่ยนแผนที่', reuseMap: 'การเปลี่ยนแผนที่', objectNames: 'การซ่อนหรือแสดงชื่อ Object',
  worldMap: 'การแก้แผนที่โลก', pin: 'การแก้หมุด', partyMarker: 'การย้ายตำแหน่งปาร์ตี้'
}
export const isUndoable = (type: string) => !skip.has(type)

/**
 * JSON with object keys sorted. The room is stored as PostgreSQL jsonb, which reorders keys on every save,
 * so plain JSON.stringify would see a change where there is none.
 */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().flatMap(key => {
      const item = (value as Record<string, unknown>)[key]
      return item === undefined ? [] : [[key, canonical(item)]]
    }))
  }
  return value
}
const textOf = (value: unknown) => value === undefined ? '∅' : JSON.stringify(canonical(value))
/** 32-bit FNV-1a of a value's JSON: enough to tell "still as I left it" from "someone changed it". */
function fingerprint(value: unknown) {
  return hashText(textOf(value))
}
function hashText(text: string) {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** Everything undo can put back, as units keyed by what they are. Visual and derived data is left out. */
function units(room: Room) {
  const map = new Map<string, unknown>()
  map.set('settings', room.settings)
  map.set('active', room.activeSceneId)
  map.set('sceneOrder', room.scenes.map(scene => scene.id))
  for (const actor of room.actors) map.set('actor:' + actor.id, actor)
  for (const template of room.templates) map.set('template:' + template.id, template)
  for (const handout of room.handouts ?? []) map.set('handout:' + handout.id, handout)
  for (const encounter of room.encounters ?? []) map.set('encounter:' + encounter.id, encounter)
  for (const world of room.worldMaps ?? []) map.set('world:' + world.id, world)
  // 0.30: what can still happen to a roll (Pending Damage applied or rejected, a rider taken on a hit, struck through),
  // for the recent rolls and every one still waiting, so a rider or an Apply is undone together with its roll.
  room.rolls.forEach((roll, index) => {
    if (index < room.rolls.length - recentRolls && roll.applied !== false) return
    // 0.31: a save card the DM has rolled, or an offer applied or dismissed, also counts as "someone built on it".
    map.set('roll:' + roll.id, { applied: roll.applied, rejected: roll.rejected, undone: roll.undone, riders: roll.attack?.riders,
      resolved: roll.cast?.resolved, dismissed: roll.offer?.dismissed, tactical: roll.check?.tactical })
  })
  for (const scene of room.scenes) {
    const { tokens, objects, vision, combat, damageEvents: _damage, areaEffect: _area, view: _view, ...meta } = scene
    map.set('scene:' + scene.id, meta)
    // The fight in pieces, so one person's move doesn't collide with someone else's Reaction or card:
    // turn order, feet moved this turn, and each creature's Action use. Opportunity cards are passing, never undone.
    if (combat) {
      const { moved, uses, prompts: _prompts, ...order } = combat
      map.set('scene:' + scene.id + ':combat', order)
      map.set('scene:' + scene.id + ':moved', moved)
      for (const [actorId, use] of Object.entries(uses ?? {})) map.set('scene:' + scene.id + ':use:' + actorId, use)
    } else map.set('scene:' + scene.id + ':combat', undefined)
    for (const token of tokens) map.set('scene:' + scene.id + ':token:' + token.id, token)
    for (const object of objects ?? []) map.set('scene:' + scene.id + ':object:' + object.id, object)
    if (vision) {
      const { walls, lights, explored: _explored, ...rest } = vision
      map.set('scene:' + scene.id + ':vision', rest)
      for (const wall of walls ?? []) map.set('scene:' + scene.id + ':wall:' + wall.id, wall)
      for (const light of lights ?? []) map.set('scene:' + scene.id + ':light:' + light.id, light)
    }
  }
  return map
}

export type Before = { prints: Map<string, number>; texts: Map<string, string>; rolls: number; active?: string; rounds: Map<string, number> }

/** Fingerprints of every unit before a command runs, keeping the JSON so only changed units are ever parsed back. */
export function beforeCommand(room: Room): Before {
  const texts = new Map<string, string>()
  const prints = new Map<string, number>()
  for (const [key, value] of units(room)) {
    const text = textOf(value)
    texts.set(key, text)
    prints.set(key, hashText(text))
  }
  const rounds = new Map(room.scenes.flatMap(scene => scene.combat ? [[scene.id, scene.combat.round] as const] : []))
  return { prints, texts, rolls: room.rolls.length, active: room.activeSceneId, rounds }
}

/**
 * A creature hurt by a player's own roll (a failed save with auto damage), or that rolled its own save against an effect or its Death Save:
 * the damage, the save's answer and what follows from them stay.
 * Only what the player spent on the way goes back: slots, class resources, a Bardic Inspiration die.
 */
function onlySpent(before: Actor, now: Actor): Actor {
  const value = structuredClone(now)
  for (const field of ['slots', 'pactSlots', 'resources'] as const) {
    if (before[field] === undefined) delete value[field]
    else Object.assign(value, { [field]: before[field] })
  }
  const die = before.effects?.filter(effect => effect.condition === 'Inspired' && !now.effects?.some(item => item.id === effect.id)) ?? []
  if (die.length) value.effects = [...(value.effects ?? []), ...die]
  return value
}

/**
 * Another creature of the player's, which the same roll touched only because `casters` lost Concentration (a failed CON
 * save, or a failed save that dropped one to 0 HP): the spells that ended with it stay ended, like the damage. Everything else on it goes back.
 */
function withoutLostSpells(before: Actor, now: Actor, casters: string[]): Actor {
  const gone = before.effects?.filter(effect => casters.some(id => tiedTo(id, effect)) && !now.effects?.some(item => item.id === effect.id)) ?? []
  return gone.length ? { ...before, effects: before.effects!.filter(effect => !gone.includes(effect)) } : before
}

/**
 * After a command: keep what it changed as this member's newest undo step.
 * Moving the table to another scene or starting a new round of a fight clears everyone's steps.
 * `saverId`: the creature whose save against an effect, or Death Save, this command rolled.
 */
export function afterCommand(room: Room, member: Member, type: string, before: Before, alsoOwn: string[] = [], rollId?: string, acted = false, saverId?: string) {
  const roundUp = room.scenes.some(scene => scene.combat && (before.rounds.get(scene.id) ?? scene.combat.round) < scene.combat.round)
  if (room.activeSceneId !== before.active || roundUp) {
    delete room.undoSteps
    delete room.redoSteps
    return
  }
  // Something new was done: what this member undid can no longer be redone.
  if (room.redoSteps?.[member.id]) {
    const { [member.id]: _gone, ...rest } = room.redoSteps
    room.redoSteps = rest
  }
  const now = units(room)
  const keys = new Set([...before.prints.keys(), ...now.keys()])
  let changed: UndoUnit[] = []
  for (const key of keys) {
    const after = fingerprint(now.get(key))
    if (after === (before.prints.get(key) ?? fingerprint(undefined))) continue
    const text = before.texts.get(key)
    changed.push({ key, before: text === undefined || text === '∅' ? undefined : JSON.parse(text), after })
  }
  const rollIds = room.rolls.slice(before.rolls).map(roll => roll.id)
  // A player's dice stand: from a step that rolled, keep only changes to their own creatures.
  if (member.role !== 'dm' && rollIds.length) {
    const own = new Set([...room.actors.filter(actor => controlsActor(actor, member.id)).map(actor => actor.id), ...alsoOwn].map(id => 'actor:' + id))
    // …and that creature's Action use in a fight (scene:<id>:use:<actor>).
    // 0.30: an On-hit Rider is one piece: its roll, the mark on the hit and the use or slot it spent go back together.
    // 0.31 (QA): an action is one piece for its player too: undoing it strikes the rolls it made (Pending Damage,
    // save cards, offers) off the DM's queue, and redo puts them back. A plain roll still stands.
    // QA round 2: …and so is everything it did to other creatures (healing a DM ally, Help, a condition), whoever runs them.
    const whole = acted || type === 'rider' || type === 'weaponMastery'
    if (!whole) changed = changed.filter(unit => own.has(unit.key) || own.has('actor:' + (/:use:(.+)$/.exec(unit.key)?.[1] ?? '')))
    const hurt = whole ? new Set<string>() : new Set(room.rolls.slice(before.rolls).filter(roll => roll.applied && roll.targetId).map(roll => 'actor:' + roll.targetId))
    // Loop r4: its own save stands like damage does; undone, the same save would wait to be rolled again.
    if (saverId) hurt.add('actor:' + saverId)
    // Whoever the roll made lose Concentration, whoever runs them.
    const focused = (actor: Actor | undefined) => Boolean(actor?.effects?.some(effect => effect.condition === 'Concentration'))
    const casters = [...hurt].filter(key => focused(JSON.parse(before.texts.get(key) ?? '{}')) && !focused(now.get(key) as Actor | undefined)).map(key => key.slice('actor:'.length))
    changed = changed.flatMap(unit => {
      const current = now.get(unit.key) as Actor | undefined
      if (!unit.key.startsWith('actor:') || !hurt.size || !unit.before || !current) return [unit]
      const back = hurt.has(unit.key) ? onlySpent(unit.before as Actor, current) : withoutLostSpells(unit.before as Actor, current, casters)
      return fingerprint(back) === unit.after ? [] : [{ ...unit, before: back }]
    })
  }
  if (!changed.length && !(member.role === 'dm' && rollIds.length)) return
  // 0.27: a turn change remembers whose turn it ended; replaying it (either way) is about that creature only.
  const turnUnit = changed.find(unit => /^scene:[^:]+:combat$/.test(unit.key))
  const ended = turnUnit && (turnUnit.before as Order | undefined)?.order?.[(turnUnit.before as Order).turn]?.actorId
  const step: UndoStep = { at: Date.now(), label: undoLabels[type] ?? 'การกระทำ', units: changed, ...(member.role === 'dm' && rollIds.length ? { rollIds } : {}),
    ...(ended ? { ended } : {}), ...(rollIds.length ? { madeRolls: rollIds } : {}), ...(acted ? { whole: true as const } : {}) }
  // 0.31: a rider or Weapon Mastery taken on this member's newest action's attack is part of that action (one undo).
  const last = room.undoSteps?.[member.id]?.at(-1)
  if ((type === 'rider' || type === 'weaponMastery') && rollId && last?.madeRolls?.includes(rollId)) {
    const merged = new Map(last.units.map(unit => [unit.key, unit]))
    for (const unit of changed) merged.set(unit.key, { ...unit, before: merged.has(unit.key) ? merged.get(unit.key)!.before : unit.before })
    const ids = [...new Set([...(last.rollIds ?? []), ...(step.rollIds ?? [])])]
    const joined: UndoStep = { ...last, units: [...merged.values()], ...(ids.length ? { rollIds: ids } : {}), madeRolls: [...last.madeRolls, ...rollIds] }
    room.undoSteps = { ...room.undoSteps, [member.id]: [...room.undoSteps![member.id].slice(0, -1), joined] }
    return
  }
  room.undoSteps = { ...room.undoSteps, [member.id]: [...(room.undoSteps?.[member.id] ?? []), step].slice(-undoDepth) }
}

/**
 * No Temp creature (or its token) in the step has slipped out of the member's control since it was saved.
 * Other creatures keep the old rules: a step only ever recorded what its command was allowed to change
 * (taking loot from a monster stays undoable).
 */
function stillControls(room: Room, member: Member, step: UndoStep, ended: string | undefined) {
  // 0.31: an action is taken back whole, like the DM card it fed (it only replays while nobody changed what it touched).
  if (step.whole) return true
  const actorOf = (id: string) => room.actors.find(actor => actor.id === id)
  const sceneOf = (id: string) => room.scenes.find(scene => scene.id === id)
  const controls = (actorId: string | undefined, fallback?: Actor) => {
    const actor = (actorId && actorOf(actorId)) || fallback
    return !actor?.temp || controlsActor(actor, member.id)
  }
  // A turn change is about the creature whose turn it ended. Starting the next creature's turn
  // (its fresh Action uses, the cleared feet) comes with it and hands nobody control of that creature.
  const turnUnit = step.units.find(unit => /^scene:[^:]+:combat$/.test(unit.key))
  if (turnUnit) {
    // Everything else in such a step (the next creature's fresh uses, effects that end or tick at the
    // turn boundary) is what ending that turn did, so it follows the same answer.
    return controls(ended)
  }
  for (const unit of step.units) {
    const scene = /^scene:([^:]+):(token|use|moved)(?::(.+))?$/.exec(unit.key)
    if (unit.key.startsWith('actor:')) { if (!controls(unit.key.slice('actor:'.length), unit.before as Actor | undefined)) return false }
    else if (scene?.[2] === 'token') {
      const current = sceneOf(scene[1])?.tokens.find(item => item.id === scene[3])
      if (!controls(current?.actorId) || !controls((unit.before as Token | undefined)?.actorId)) return false
    }
    // Outside a turn change: a creature's own Action use (a Reaction, an Action) and the feet it moved.
    // (A step only replays while the room is as it left it, so "now" is the step's own result.)
    else if (scene?.[2] === 'use') { if (!controls(scene[3])) return false }
    else if (scene?.[2] === 'moved') { if (!controls(sceneOf(scene[1])?.combat?.moved?.actorId)) return false }
  }
  return true
}
type Order = Pick<NonNullable<Scene['combat']>, 'order' | 'turn'>

/** Put one unit back to `value` (undefined = it did not exist). */
function restore(room: Room, key: string, value: unknown) {
  const parts = key.split(':')
  const replace = <T extends { id: string }>(list: T[], id: string) => {
    const index = list.findIndex(item => item.id === id)
    if (value === undefined) { if (index >= 0) list.splice(index, 1) }
    else if (index >= 0) {
      // In place, so anything holding this object sees the old values again.
      const item = list[index] as Record<string, unknown>
      for (const field of Object.keys(item)) delete item[field]
      Object.assign(item, structuredClone(value))
    }
    else list.push(structuredClone(value) as T)
  }
  if (key === 'settings') room.settings = value === undefined ? undefined : structuredClone(value) as Room['settings']
  else if (key === 'active') room.activeSceneId = value as string | undefined
  else if (key === 'sceneOrder') {
    const order = value as string[]
    room.scenes.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
  } else if (parts[0] === 'actor') replace(room.actors, parts[1])
  else if (parts[0] === 'template') replace(room.templates, parts[1])
  else if (parts[0] === 'handout') replace(room.handouts ??= [], parts[1])
  else if (parts[0] === 'encounter') replace(room.encounters ??= [], parts[1])
  else if (parts[0] === 'world') replace(room.worldMaps ??= [], parts[1])
  else if (parts[0] === 'roll') {
    const roll = room.rolls.find(item => item.id === parts[1])
    if (!roll) return
    // A roll is never taken out of the log: one that did not exist yet is struck through.
    const state = (value ?? { undone: true }) as { applied?: boolean; rejected?: boolean; undone?: boolean; riders?: NonNullable<Roll['attack']>['riders']; resolved?: boolean; dismissed?: boolean; tactical?: boolean }
    const set = <K extends 'applied' | 'rejected' | 'undone'>(field: K) => { if (state[field] === undefined) delete roll[field]; else roll[field] = state[field] }
    set('applied'); set('rejected'); set('undone')
    if (roll.attack) {
      if (state.riders === undefined) delete roll.attack.riders
      else roll.attack.riders = [...state.riders]
    }
    if (roll.cast) { if (state.resolved) roll.cast.resolved = true; else delete roll.cast.resolved }
    if (roll.offer) { if (state.dismissed) roll.offer.dismissed = true; else delete roll.offer.dismissed }
    // 0.32: Tactical Mind used on this check.
    if (roll.check) { if (state.tactical) roll.check.tactical = true; else delete roll.check.tactical }
  }
  else if (parts[0] === 'scene') {
    const sceneId = parts[1]
    let scene = room.scenes.find(item => item.id === sceneId)
    if (parts.length === 2) {
      if (value === undefined) { room.scenes = room.scenes.filter(item => item.id !== sceneId); return }
      if (!scene) { scene = { ...(structuredClone(value) as Scene), tokens: [] }; room.scenes.push(scene); return }
      const { tokens, objects, vision, combat, damageEvents, areaEffect } = scene
      Object.keys(scene).forEach(field => delete (scene as Record<string, unknown>)[field])
      Object.assign(scene, structuredClone(value), { tokens, objects, vision, combat, damageEvents, areaEffect })
      return
    }
    if (!scene) return
    const kind = parts[2]
    const id = parts[3]
    if (kind === 'combat') {
      if (value === undefined) delete scene.combat
      else {
        const { moved, uses, prompts } = scene.combat ?? {}
        scene.combat = { ...(structuredClone(value) as NonNullable<Scene['combat']>), moved, uses, prompts }
      }
    } else if (kind === 'moved') { if (scene.combat) { if (value === undefined) delete scene.combat.moved; else scene.combat.moved = structuredClone(value) as NonNullable<Scene['combat']>['moved'] } }
    else if (kind === 'use') {
      if (!scene.combat) return
      const uses = { ...scene.combat.uses }
      if (value === undefined) delete uses[id]
      else uses[id] = structuredClone(value) as NonNullable<NonNullable<Scene['combat']>['uses']>[string]
      scene.combat.uses = uses
    }
    else if (kind === 'token') replace(scene.tokens, id)
    else if (kind === 'object') replace(scene.objects ??= [], id)
    else if (kind === 'vision') {
      const { walls, lights, explored } = scene.vision ?? {}
      if (value === undefined) { if (!walls?.length && !lights?.length) delete scene.vision }
      else scene.vision = { ...(structuredClone(value) as NonNullable<Scene['vision']>), walls, lights, explored }
    } else if (kind === 'wall') replace((scene.vision ??= { enabled: false, ambient: 'day' }).walls ??= [], id)
    else if (kind === 'light') replace((scene.vision ??= { enabled: false, ambient: 'day' }).lights ??= [], id)
  }
}

/**
 * Apply a step's old values if nobody changed its units since, and return the step that reverses it
 * (each unit's value now and the fingerprint it is left at). Rolls are marked undone, or back.
 */
function swap(room: Room, step: UndoStep, undone: boolean): UndoStep | undefined {
  const now = units(room)
  if (step.units.some(unit => fingerprint(now.get(unit.key)) !== unit.after)) return undefined
  const current = new Map(step.units.map(unit => [unit.key, now.get(unit.key) === undefined ? undefined : JSON.parse(textOf(now.get(unit.key)))]))
  for (const unit of step.units) restore(room, unit.key, unit.before)
  const after = units(room)
  for (const id of step.rollIds ?? []) {
    const roll = room.rolls.find(item => item.id === id)
    if (roll) roll.undone = undone || undefined
  }
  return { ...step, at: Date.now(), units: step.units.map(unit => ({ key: unit.key, before: current.get(unit.key), after: fingerprint(after.get(unit.key)) })) }
}

type Outcome = { result: 'done' | 'blocked' | 'empty'; label?: string }
/** Move this member's newest step from one list to the other, applying it on the way. */
/**
 * For a step that changed whose turn it is: the creature whose turn the original action ended.
 * Steps saved before 0.27 carry no `ended`, but where they sit says which state their saved values hold:
 * an undo step keeps the state before the action (its turn holder ended the turn), a redo step the state
 * after it, while the room is back at the state before (a step only replays when nothing changed since),
 * so the room's turn holder now is the one.
 */
function endedBy(room: Room, step: UndoStep, from: 'undoSteps' | 'redoSteps') {
  if (step.ended) return step.ended
  const turnUnit = step.units.find(unit => /^scene:[^:]+:combat$/.test(unit.key))
  if (!turnUnit) return undefined
  if (from === 'undoSteps') {
    const before = turnUnit.before as Order | undefined
    return before?.order?.[before.turn]?.actorId
  }
  const combat = room.scenes.find(scene => 'scene:' + scene.id + ':combat' === turnUnit.key)?.combat
  return combat?.order[combat.turn]?.actorId
}

function move(room: Room, member: Member, from: 'undoSteps' | 'redoSteps', undone: boolean): Outcome {
  const to = from === 'undoSteps' ? 'redoSteps' : 'undoSteps'
  const steps = room[from]?.[member.id] ?? []
  const step = steps.at(-1)
  if (!step) return { result: 'empty' }
  room[from] = { ...room[from], [member.id]: steps.slice(0, -1) }
  // 0.27: a saved step only goes back while its member still controls every creature it touches
  // (a step from before 0.27 may hold a shared Temp creature that is now the DM's).
  const ended = endedBy(room, step, from)
  if (member.role !== 'dm' && !stillControls(room, member, step, ended)) return { result: 'blocked', label: step.label }
  const swapped = swap(room, step, undone)
  if (!swapped) return { result: 'blocked', label: step.label }
  // The reverse step keeps whose turn it was, so the next replay (either way) needs no guessing.
  const reverse: UndoStep = ended ? { ...swapped, ended } : swapped
  room[to] = { ...room[to], [member.id]: [...(room[to]?.[member.id] ?? []), reverse].slice(-undoDepth) }
  return { result: 'done', label: step.label }
}

/**
 * Take back this member's newest step. Returns what happened: undone, or
 * dropped because someone else changed it since (then the next Ctrl+Z goes
 * one step further back), or nothing left.
 */
export const undoLast = (room: Room, member: Member) => move(room, member, 'undoSteps', true)
/** Put back what this member last undid (same rules as undo). */
export const redoLast = (room: Room, member: Member) => move(room, member, 'redoSteps', false)
