import type { Ability, Actor, ClassResource, Combat, DamageKind, Scene, Sheet } from './model.ts'
import { sizes } from './model.ts'
import type { Skill } from './characterStats.ts'
import { commonSkills } from './characterStats.ts'
import type { WeaponMastery } from './weaponMastery.ts'
import { isWeaponMastery } from './weaponMastery.ts'
import { canOffHand, offHandDamage, slotsLeft, weaponTraits } from './combatRiders.ts'
import { featureResource } from './classFeatures.ts'
import type { FeatureKey } from './classFeatures.ts'
import { actionCount, attacksPerAction, freshUse, gapBetween, reachOf } from './economy.ts'
import type { TurnUse } from './economy.ts'
import { hasCondition, incapacitating } from './effects.ts'
import { parseSlots } from './conditions.ts'
import { feetMoved, speedNow } from './movement.ts'
import type { RollMode } from './advantage.ts'
import type { AreaKind } from './area.ts'
import { spellActions } from './spellActions.ts'
import type { SpellLookup } from './spellActions.ts'
import { classActions, situationalActions, steadyAimCondition } from './classActions.ts'
import { monsterActions } from './monsterActions.ts'

/**
 * 0.31 Action model (Context/RELEASE_0.31_PLAN.md section 2): every button a creature can press, built from its
 * sheet the same way on the client (Action Bar) and the server (useAction checks the id, never the client's copy).
 * Rules are SRD 5.2.1; costs warn, never block.
 */
export type ActionSource = 'basic' | 'weapon' | 'spell' | 'feature' | 'item' | 'monster' | 'situational' | 'custom'
export type ActionCost = 'action' | 'attack' | 'bonus' | 'reaction' | 'free'
export type Consume = { kind: 'resource'; name: string; amount: number } | { kind: 'slot'; level: number; pact?: boolean }
export type ActionTarget = 'none' | 'self' | 'creature' | 'ally' | 'enemy'
export type ActionStep =
  | { kind: 'attack'; bonus: number; damage: string; damageKind?: DamageKind; weaponIndex?: number; offHand?: boolean; spell?: boolean }
  | { kind: 'save'; abilities: Ability[]; dc: number; condition?: string; damage?: string; damageKind?: DamageKind; half?: boolean }
  | { kind: 'check'; skills?: Skill[]; ability?: Ability; dc?: number }
  | { kind: 'damage'; formula: string; damageKind?: DamageKind }
  | { kind: 'heal'; formula: string }
  | { kind: 'effect'; condition: string; on: 'self' | 'target' }
  | { kind: 'note'; text: string }
  | { kind: 'open'; panel: 'spells' }
/** 0.32: one spell slot the caster could spend (the picker lists every one; `left` 0 still shows, with a warning). */
export type SlotChoice = { level: number; pact: boolean; left: number; max: number }
export type ActionOption =
  | { key: 'shove'; choices: ('prone' | 'push')[] }
  | { key: 'skill'; choices: Skill[] }
  /** 0.32 spells: the slot to cast with (upcast). Default = the lowest with a slot left. Sent as options.slotLevel + options.pact. */
  | { key: 'slot'; choices: SlotChoice[] }
  /** 0.32 Lay On Hands: how many HP from the pool. Sent as options.amount. */
  | { key: 'amount'; min: number; max: number }
  /** 0.32 Patient Defense / Step of the Wind (free or with Focus), Lay On Hands (heal or cure). Sent as options.mode. */
  | { key: 'mode'; choices: { id: string; label: string; focus?: number }[] }
/** 0.32: what the bar needs to show and cast a spell. */
export type SpellInfo = {
  id: string; level: number; castingTime: string; range: string; duration: string
  concentration: boolean; ritual: boolean; description: string; higherLevels?: string
  /** Area spells: the template the board draws (shared/area.ts); the cast sends `area` instead of targets. */
  area?: { kind: AreaKind; squares: number; label: string }
  /** Darts, rays or beams: base count at the spell's own level, plus perSlot for each slot above (see beamsAt). */
  beams?: { base: number; perSlot: number }
  /** A one-creature spell that takes one more creature per slot above its own (Hold Person). */
  targetPerSlot?: boolean
}
export type ActionDef = {
  id: string; name: string; label?: string; source: ActionSource
  cost: ActionCost[]; consumes: Consume[]
  range?: { reach?: number; normal?: number; long?: number }
  target: ActionTarget; maxTargets?: number
  steps: ActionStep[]
  mastery?: WeaponMastery
  options?: ActionOption[]
  /** 0.32: targetIds may repeat — one entry per beam or strike (Magic Missile, Eldritch Blast, Flurry of Blows). */
  repeatTargets?: boolean
  spell?: SpellInfo
  /** 0.32 monsters: the stat block's full text, and its use limit ("Recharge 5–6", "3/Day"), shown not tracked. */
  text?: string; recharge?: string
}
export type ActionWarning = { code: 'cost' | 'resource' | 'slot' | 'range' | 'condition' | 'target' | 'turn'; text: string }
export type ActionState = { actor: Actor; scene?: Scene; encumbrance?: boolean; actors?: Pick<Actor, 'id' | 'size'>[] }
export type UseActionOptions = {
  rollMode?: RollMode; shove?: 'prone' | 'push'; skill?: Skill; cover?: 0 | 2 | 5; inspiration?: boolean
  /** 0.32 spells: the slot picked (omit for the default); ritual casts take no slot (not in a fight). */
  slotLevel?: number; pact?: boolean; ritual?: boolean
  /** 0.32: Lay On Hands HP; a 'mode' option's id. */
  amount?: number; mode?: string
}
/** 0.32: what else the list needs: the spell catalog (spells), and the room's creatures (situational: who I grapple). */
export type ActionContext = { spells?: SpellLookup; actors?: Pick<Actor, 'id' | 'effects'>[] }
/**
 * QA 0.32: the creatures whose effects a viewer may read — its own sheets plus the public view of the rest
 * (a player has no sheet for the DM's monsters, but their visible effects are in publicActors).
 */
export function knownCreatures(view: { actors: Pick<Actor, 'id' | 'effects'>[]; publicActors?: Pick<Actor, 'id' | 'effects'>[] }): Pick<Actor, 'id' | 'effects'>[] {
  const ids = new Set(view.actors.map(creature => creature.id))
  return [...view.actors, ...(view.publicActors ?? []).filter(creature => !ids.has(creature.id))]
}

/** A creature's own action on its sheet (homebrew, or what the table has no button for yet). */
export type CustomAction = {
  id: string; name: string; text?: string
  cost: ActionCost
  consumes?: { resource?: string; amount?: number; slotLevel?: number; pact?: boolean }
  attack?: { bonus: number | 'spell'; damage?: string; damageKind?: DamageKind }
  save?: { ability: Ability; dc: number | 'spell'; damage?: string; damageKind?: DamageKind; half?: boolean; condition?: string }
  damage?: { formula: string; damageKind?: DamageKind }
  heal?: string
  target?: ActionTarget
}
export const customActionLimit = 40

type Weapon = NonNullable<Sheet['attacks']>[number]
const allSkills = Object.keys(commonSkills) as Skill[]

/** SRD 5.2.1 ranges by name, for a ranged weapon whose notes give none (the character wizard writes none). */
const srdRanges: Record<string, [number, number]> = {
  shortbow: [80, 320], longbow: [150, 600], 'light crossbow': [80, 320], 'heavy crossbow': [100, 400], 'hand crossbow': [30, 120],
  sling: [30, 120], dart: [20, 60], blowgun: [25, 100], musket: [40, 120], pistol: [30, 90]
}

/** Weapon range in feet: Reach / 5 ft for melee, "Range 80/320" (or the stat block's) for ranged. */
export function weaponRange(weapon: Weapon | undefined, sheet: Pick<Sheet, 'attacks' | 'monsterReference'>): ActionDef['range'] {
  const range = /Range\s*\(?\s*(\d+)\s*\/\s*(\d+)/i.exec(weapon?.notes ?? '') ?? /range\s+(\d+)\s*\/\s*(\d+)\s*ft/i.exec(weapon?.notes ?? '')
  const known = range ? undefined : srdRanges[weapon?.name.trim().toLowerCase() ?? '']
  if (known) return { normal: known[0], long: known[1] }
  if (weaponTraits(weapon).ranged) return range ? { normal: Number(range[1]), long: Number(range[2]) } : {}
  const reach = /\bReach\b/.test(weapon?.notes ?? '') ? 10 : weapon ? 5 : reachOf(sheet)
  return { reach, ...(range ? { normal: Number(range[1]), long: Number(range[2]) } : {}) }
}

function weaponAction(actor: Actor, weapon: Weapon, index: number): ActionDef {
  return {
    id: 'weapon:' + index, name: weapon.name, source: 'weapon', cost: ['attack'], consumes: [], target: 'enemy',
    range: weaponRange(weapon, actor),
    steps: [{ kind: 'attack', bonus: weapon.bonus, damage: weapon.damage, damageKind: weapon.damageKind, weaponIndex: index }],
    ...(isWeaponMastery(weapon.mastery) ? { mastery: weapon.mastery } : {})
  }
}

const basic = (id: string, name: string, label: string, cost: ActionCost, target: ActionTarget, steps: ActionStep[], extra: Partial<ActionDef> = {}): ActionDef =>
  ({ id: 'basic:' + id, name, label, source: 'basic', cost: [cost], consumes: [], target, steps, ...extra })

/** The SRD 5.2.1 basic actions (Ready waits for 0.33). */
export function basicActions(actor: Pick<Actor, 'abilities' | 'proficiency'>): ActionDef[] {
  const dc = 8 + Math.floor((actor.abilities.STR - 10) / 2) + actor.proficiency
  const unarmed = (condition?: string): ActionStep[] => [{ kind: 'save', abilities: ['STR', 'DEX'], dc, ...(condition ? { condition } : {}) }]
  return [
    basic('dash', 'Dash', 'ได้ระยะเดินเพิ่มเท่าความเร็ว', 'action', 'self', [{ kind: 'note', text: 'Dash' }]),
    basic('disengage', 'Disengage', 'เดินออกจากระยะเอื้อมโดยไม่โดน Opportunity Attack', 'action', 'self', [{ kind: 'note', text: 'Disengage' }]),
    basic('dodge', 'Dodge', 'ถูกโจมตีด้วย Disadvantage · DEX Save ได้ Advantage จนถึงต้นเทิร์นถัดไป', 'action', 'self', [{ kind: 'effect', condition: 'Dodging', on: 'self' }]),
    basic('help', 'Help', 'เพื่อนได้ Advantage ในการโจมตีหรือ check ครั้งถัดไป', 'action', 'ally', [{ kind: 'effect', condition: 'Helped', on: 'target' }], { range: { reach: 5 } }),
    basic('hide', 'Hide', 'Stealth DC 15 · ผ่านแล้ว DM ยืนยัน Invisible', 'action', 'self', [{ kind: 'check', skills: ['Stealth'], dc: 15 }]),
    basic('search', 'Search', 'WIS check (Insight, Medicine, Perception, Survival)', 'action', 'none', [{ kind: 'check', skills: ['Insight', 'Medicine', 'Perception', 'Survival'] }],
      { options: [{ key: 'skill', choices: ['Insight', 'Medicine', 'Perception', 'Survival'] }] }),
    basic('study', 'Study', 'INT check (Arcana, History, Investigation, Nature, Religion)', 'action', 'none', [{ kind: 'check', skills: ['Arcana', 'History', 'Investigation', 'Nature', 'Religion'] }],
      { options: [{ key: 'skill', choices: ['Arcana', 'History', 'Investigation', 'Nature', 'Religion'] }] }),
    basic('influence', 'Influence', 'CHA หรือ WIS check (Deception, Intimidation, Performance, Persuasion, Animal Handling)', 'action', 'creature',
      [{ kind: 'check', skills: ['Deception', 'Intimidation', 'Performance', 'Persuasion', 'Animal Handling'] }],
      { options: [{ key: 'skill', choices: ['Deception', 'Intimidation', 'Performance', 'Persuasion', 'Animal Handling'] }] }),
    basic('utilize', 'Utilize', 'ใช้สิ่งของ · เลือก skill ถ้าต้องทอย', 'action', 'none', [{ kind: 'check', skills: allSkills }], { options: [{ key: 'skill', choices: allSkills }] }),
    basic('magic', 'Magic', 'เปิดแท็บเวท (การร่ายนับ Action เอง)', 'free', 'none', [{ kind: 'open', panel: 'spells' }]),
    basic('grapple', 'Grapple', 'Unarmed Strike แทนการโจมตี 1 ครั้ง · เป้าหมาย Save STR/DEX DC ' + dc, 'attack', 'enemy', unarmed('Grappled'), { range: { reach: 5 } }),
    basic('shove', 'Shove', 'Unarmed Strike แทนการโจมตี 1 ครั้ง · ล้ม Prone หรือผลัก 5 ft · DC ' + dc, 'attack', 'enemy', unarmed('Prone'),
      { range: { reach: 5 }, options: [{ key: 'shove', choices: ['prone', 'push'] }] })
  ]
}

const featureLabels: Record<FeatureKey, string> = {
  rage: 'Rage · ต้านทานความเสียหายกายภาพ + ความเสียหายเพิ่ม', secondWind: 'ฟื้น 1d10 + เลเวล Fighter', bardicInspiration: 'ให้ลูกเต๋า Bardic Inspiration แก่เพื่อน'
}
function featureActions(actor: Actor): ActionDef[] {
  return (Object.keys(featureResource) as FeatureKey[]).flatMap(key => actor.resources?.some(resource => resource.name === featureResource[key]) ? [{
    id: 'feature:' + key, name: featureResource[key], label: featureLabels[key], source: 'feature' as const, cost: ['bonus' as const],
    consumes: [{ kind: 'resource' as const, name: featureResource[key], amount: 1 }],
    target: key === 'bardicInspiration' ? 'ally' as const : 'self' as const,
    steps: [{ kind: 'note' as const, text: featureResource[key] }],
    ...(key === 'bardicInspiration' ? { range: { normal: 60 } } : {})
  }] : [])
}

/** A sheet's custom action as an ActionDef. */
export function customDef(actor: Pick<Sheet, 'spellAttack' | 'spellDC'>, custom: CustomAction): ActionDef {
  const steps: ActionStep[] = []
  if (custom.attack) steps.push({ kind: 'attack', bonus: custom.attack.bonus === 'spell' ? actor.spellAttack : custom.attack.bonus, damage: custom.attack.damage ?? '', damageKind: custom.attack.damageKind, spell: custom.attack.bonus === 'spell' })
  else if (custom.save) steps.push({ kind: 'save', abilities: [custom.save.ability], dc: custom.save.dc === 'spell' ? actor.spellDC : custom.save.dc,
    ...(custom.save.damage ? { damage: custom.save.damage } : {}), ...(custom.save.damageKind ? { damageKind: custom.save.damageKind } : {}),
    ...(custom.save.half ? { half: true } : {}), ...(custom.save.condition ? { condition: custom.save.condition } : {}) })
  else if (custom.damage) steps.push({ kind: 'damage', formula: custom.damage.formula, damageKind: custom.damage.damageKind })
  if (custom.heal) steps.push({ kind: 'heal', formula: custom.heal })
  if (custom.text || !steps.length) steps.push({ kind: 'note', text: custom.text ?? custom.name })
  const consumes: Consume[] = []
  if (custom.consumes?.resource) consumes.push({ kind: 'resource', name: custom.consumes.resource, amount: Math.max(1, custom.consumes.amount ?? 1) })
  if (custom.consumes?.slotLevel) consumes.push({ kind: 'slot', level: custom.consumes.slotLevel, ...(custom.consumes.pact ? { pact: true } : {}) })
  return {
    id: 'custom:' + custom.id, name: custom.name, ...(custom.text ? { label: custom.text } : {}), source: 'custom', cost: [custom.cost], consumes,
    target: custom.target ?? (custom.attack || custom.save || custom.damage ? 'enemy' : custom.heal ? 'ally' : 'none'), steps
  }
}

/** Every action this creature has right now, in Action Bar order (basic, weapons, spells, features, monster, situational, custom). */
export function actionsFor(actor: Actor, context: ActionContext = {}): ActionDef[] {
  const weapons = actor.attacks ?? []
  // The main attack is usually one of the weapons below: its damage type and range are that weapon's.
  const mainWeapon = weapons.find(attack => attack.bonus === actor.attack && attack.damage === actor.damage)
  const main: ActionDef = {
    id: 'weapon:main', name: 'Attack', label: 'การโจมตีหลักของชีต', source: 'weapon', cost: ['attack'], consumes: [], target: 'enemy',
    range: weaponRange(mainWeapon, actor), steps: [{ kind: 'attack', bonus: actor.attack, damage: actor.damage, damageKind: mainWeapon?.damageKind }]
  }
  const offHand: ActionDef[] = canOffHand(actor) ? weapons.flatMap((weapon, index) => weaponTraits(weapon).light ? [{
    id: 'offhand:' + index, name: weapon.name + ' (มือรอง)', label: 'Bonus Action · ไม่บวก modifier ในความเสียหาย เว้นแต่มี Two-Weapon Fighting',
    source: 'weapon' as const, cost: ['bonus' as const], consumes: [], target: 'enemy' as const, range: weaponRange(weapon, actor),
    steps: [{ kind: 'attack' as const, bonus: weapon.bonus, damage: offHandDamage(actor, weapon), damageKind: weapon.damageKind, weaponIndex: index, offHand: true }],
    ...(isWeaponMastery(weapon.mastery) ? { mastery: weapon.mastery } : {})
  }] : []) : []
  return [
    ...basicActions(actor),
    main, ...weapons.map((weapon, index) => weaponAction(actor, weapon, index)), ...offHand,
    ...spellActions(actor, context.spells),
    ...featureActions(actor), ...classActions(actor),
    ...(actor.kind === 'monster' ? monsterActions(actor) : []),
    ...situationalActions(actor, context.actors),
    ...(actor.customActions ?? []).map(custom => customDef(actor, custom))
  ]
}
export const findAction = (actor: Actor, actionId: string, context: ActionContext = {}) => actionsFor(actor, context).find(action => action.id === actionId)

/** The Turn use this creature has in the scene's fight (fresh when none). */
export function useOf(combat: Combat | undefined, actorId: string): TurnUse { return { ...freshUse(), ...combat?.uses?.[actorId] } }
const inFight = (combat: Combat | undefined, actorId: string) => Boolean(combat?.order.some(entry => entry.actorId === actorId))

/** Movement this turn: Speed, plus Speed again for each Dash. */
export function speedAllowance(actor: Actor, combat: Combat | undefined, encumbrance = true) {
  const speed = speedNow(actor, encumbrance)
  return speed * (1 + (useOf(combat, actor.id).dashes ?? 0))
}

/** Why pressing this now is against the rules (shown as a warning; the button still works). */
export function actionWarnings(def: ActionDef, state: ActionState, targetIds: string[] = []): ActionWarning[] {
  const { actor, scene } = state
  const combat = scene?.combat
  const warnings: ActionWarning[] = []
  const fighting = inFight(combat, actor.id)
  const use = useOf(combat, actor.id)
  const myTurn = fighting && combat!.order[combat!.turn]?.actorId === actor.id
  for (const cost of def.cost) {
    if (cost === 'free') continue
    if (incapacitating.some(name => hasCondition(actor, name))) { warnings.push({ code: 'condition', text: '⚠ Incapacitated ใช้ Action, Bonus Action และ Reaction ไม่ได้' }); break }
    if (!fighting) continue
    if (cost === 'reaction' || (!myTurn && cost === 'attack')) {
      if (use.reaction) warnings.push({ code: 'cost', text: '⚠ Reaction ใช้แล้ว' })
      if (!myTurn && cost === 'attack') warnings.push({ code: 'turn', text: '⚠ ยังไม่ถึงเทิร์น (นับเป็น Reaction)' })
      continue
    }
    if (!myTurn) { warnings.push({ code: 'turn', text: '⚠ ยังไม่ถึงเทิร์น' }); continue }
    const { used, allowed } = actionCount(use, attacksPerAction(actor))
    if (cost === 'bonus' && use.bonus >= 1) warnings.push({ code: 'cost', text: '⚠ Bonus Action ใช้แล้ว' })
    if (cost === 'action' && used >= allowed) warnings.push({ code: 'cost', text: '⚠ Action ใช้หมดแล้ว' })
    if (cost === 'attack' && use.weaponAttacks % Math.max(1, attacksPerAction(actor)) === 0 && used >= allowed) warnings.push({ code: 'cost', text: '⚠ Action ใช้หมดแล้ว' })
  }
  for (const consume of def.consumes) {
    if (consume.kind === 'resource') {
      const resource = actor.resources?.find(entry => entry.name === consume.name)
      if (!resource || resource.max - resource.used < consume.amount) warnings.push({ code: 'resource', text: '⚠ ' + consume.name + ' หมดแล้ว' })
    } else if (def.spell) {
      if (!slotsLeft(actor).some(slot => slot.level >= def.spell!.level)) warnings.push({ code: 'slot', text: '⚠ ไม่มีช่องเวทระดับ ' + def.spell.level + '+ เหลือ' })
    } else if (!slotsLeft(actor).some(slot => slot.level === consume.level && Boolean(slot.pact) === Boolean(consume.pact))) {
      warnings.push({ code: 'slot', text: '⚠ ไม่มีช่องเวทระดับ ' + consume.level + ' เหลือ' })
    }
  }
  if (scene && def.range && (def.range.reach !== undefined || def.range.long !== undefined)) {
    const mine = scene.tokens.find(token => token.actorId === actor.id)
    for (const targetId of targetIds) {
      const theirs = scene.tokens.find(token => token.actorId === targetId)
      if (!mine || !theirs) continue
      const size = state.actors?.find(item => item.id === targetId)?.size
      const feet = gapBetween(mine, sizes[actor.size] ?? 1, theirs, size ? sizes[size] : 1) * 5
      const limit = def.range.reach ?? def.range.long ?? 0
      if (feet > Math.max(limit - 5, 0) && !(def.range.reach !== undefined && def.range.long !== undefined && feet <= def.range.long - 5)) {
        warnings.push({ code: 'range', text: '⚠ อยู่นอกระยะ ' + (def.range.reach ?? def.range.long) + ' ft' })
      }
    }
  }
  // 0.32 class rules: Action Surge's extra Action can't be the Magic action; Steady Aim needs no movement; Reckless comes first.
  if (fighting && myTurn && def.spell && def.cost.includes('action') && use.extraActions > 0 && actionCount(use, attacksPerAction(actor)).used >= 1) {
    warnings.push({ code: 'cost', text: '⚠ Action จาก Action Surge ใช้ร่ายเวทไม่ได้' })
  }
  if (def.id === 'feature:actionSurge' && fighting && use.extraActions > 0) warnings.push({ code: 'turn', text: '⚠ ใช้ Action Surge แล้วในเทิร์นนี้' })
  if (def.id === 'feature:steadyAim' && scene && feetMoved(scene, actor.id) > 0) warnings.push({ code: 'condition', text: '⚠ เดินแล้วในเทิร์นนี้' })
  if (def.id === 'feature:steadyAim' && actor.effects?.some(effect => effect.condition === steadyAimCondition)) warnings.push({ code: 'condition', text: '⚠ ใช้ Steady Aim อยู่แล้ว' })
  if (def.id === 'feature:reckless' && fighting && use.weaponAttacks > 0) warnings.push({ code: 'turn', text: '⚠ ต้องประกาศก่อนโจมตีครั้งแรกของเทิร์น' })
  if ((def.target === 'enemy' || def.target === 'ally' || def.target === 'creature') && targetIds.length > (def.maxTargets ?? 1)) {
    warnings.push({ code: 'target', text: '⚠ เลือกเป้าได้ ' + (def.maxTargets ?? 1) + ' ตัว' })
  }
  return warnings
}

/** Chance (0–100) a d20 + bonus meets AC: a natural 1 always misses, a natural 20 always hits. DM only on the client. */
export function hitPercent(bonus: number, ac: number, mode: RollMode = 'normal') {
  const faces = Math.min(19, Math.max(1, 21 - (ac - bonus)))
  const single = faces / 20
  const chance = mode === 'advantage' ? 1 - (1 - single) ** 2 : mode === 'disadvantage' ? single ** 2 : single
  return Math.round(chance * 100)
}

export type ActionBarModel = {
  header: {
    inCombat: boolean; myTurn: boolean
    action: { used: number; allowed: number }; bonus: { used: number }; reaction: { used: boolean }
    movement?: { left: number; speed: number }
    slots: { level: number; left: number; max: number; pact: boolean }[]
    resources: ClassResource[]
    concentration?: { label: string; effectId: string }
    disengaged: boolean
  }
  groups: { source: ActionSource; label: string; actions: (ActionDef & { warnings: ActionWarning[] })[] }[]
}
export const groupLabels: Record<ActionSource, string> = {
  basic: 'ทั่วไป', weapon: 'อาวุธ', spell: 'เวท', feature: 'คลาส', item: 'ไอเทม', monster: 'มอนสเตอร์', situational: 'ชั่วคราว', custom: 'กำหนดเอง'
}
const groupOrder: ActionSource[] = ['weapon', 'basic', 'spell', 'feature', 'monster', 'item', 'situational', 'custom']

/** Everything the Action Bar shows for one creature. */
export function actionBar(actor: Actor, view: { scene?: Scene; encumbrance?: boolean } & ActionContext): ActionBarModel {
  const combat = view.scene?.combat
  const fighting = inFight(combat, actor.id)
  const use = useOf(combat, actor.id)
  const myTurn = fighting && combat!.order[combat!.turn]?.actorId === actor.id
  const slot = (text: string | undefined, pact: boolean) => (parseSlots(text ?? '') ?? []).map(entry => ({ level: entry.level, left: entry.left, max: entry.max, pact }))
  const concentration = actor.effects?.find(effect => effect.condition === 'Concentration')
  const speed = speedAllowance(actor, combat, view.encumbrance !== false)
  const header: ActionBarModel['header'] = {
    inCombat: fighting, myTurn,
    action: actionCount(use, attacksPerAction(actor)), bonus: { used: use.bonus }, reaction: { used: use.reaction },
    ...(fighting && view.scene ? { movement: { left: Math.max(0, speed - feetMoved(view.scene, actor.id)), speed } } : {}),
    slots: [...slot(actor.slots, false), ...slot(actor.pactSlots, true)],
    resources: actor.resources ?? [],
    ...(concentration ? { concentration: { label: concentration.sourceLabel ?? 'Concentration', effectId: concentration.id } } : {}),
    disengaged: use.disengaged
  }
  const state = { actor, scene: view.scene, encumbrance: view.encumbrance }
  const actions = actionsFor(actor, { spells: view.spells, actors: view.actors }).map(def => ({ ...def, warnings: actionWarnings(def, state) }))
  const groups = groupOrder.flatMap(source => {
    const list = actions.filter(def => def.source === source)
    return list.length ? [{ source, label: groupLabels[source], actions: list }] : []
  })
  return { header, groups }
}

/** The actions that fit a right-clicked token: a foe, a friend, or the creature itself. */
export function actionsAgainst(model: ActionBarModel, targetKind: 'enemy' | 'ally' | 'self') {
  const fits = (target: ActionTarget) => targetKind === 'self' ? target === 'self' || target === 'none'
    : target === targetKind || target === 'creature'
  return model.groups.flatMap(group => group.actions.filter(def => fits(def.target)))
}
