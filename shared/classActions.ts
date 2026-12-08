import type { Actor } from './model.ts'
import { abilityModifier } from './characterStats.ts'
import { levelIn } from './classFeatures.ts'
import { hasCondition } from './effects.ts'
import { isHuntersMark, markCondition } from './combatActions.ts'
import type { ActionDef, ActionStep } from './actions.ts'

/**
 * 0.32: the top five class features from Context/CLASS_FEATURES_PROPOSAL.md as actions, plus the situational
 * ones (stand up, move a mark, let go of a grapple, end Concentration). Numbers from SRD 5.2.1; warnings, not gates.
 */
export const focusName = 'Focus Points'
export const layOnHandsName = 'Lay On Hands'
export { recklessCondition, steadyAimCondition } from './advantage.ts'
import { recklessCondition, steadyAimCondition } from './advantage.ts'

/** Martial Arts die: d6, d8 at Monk 5, d10 at 11, d12 at 17. */
export const martialDie = (monkLevel: number) => monkLevel >= 17 ? 12 : monkLevel >= 11 ? 10 : monkLevel >= 5 ? 8 : 6
/** A Monk's Unarmed Strike: the better of STR and DEX, the Martial Arts die. */
export function monkStrike(actor: Pick<Actor, 'abilities' | 'proficiency' | 'classLevel'>) {
  const mod = Math.max(abilityModifier(actor.abilities.STR), abilityModifier(actor.abilities.DEX))
  return { bonus: mod + actor.proficiency, damage: '1d' + martialDie(levelIn(actor, 'Monk')) + (mod ? (mod > 0 ? '+' : '') + mod : '') }
}
/** Monk's Focus save DC: 8 + WIS + Proficiency Bonus. */
export const focusDc = (actor: Pick<Actor, 'abilities' | 'proficiency'>) => 8 + abilityModifier(actor.abilities.WIS) + actor.proficiency
/** Flurry of Blows: two strikes, three from Monk 10 (Heightened Focus). */
export const flurryStrikes = (monkLevel: number) => monkLevel >= 10 ? 3 : 2

const feature = (key: string, name: string, label: string, cost: ActionDef['cost'][number], target: ActionDef['target'], steps: ActionStep[], extra: Partial<ActionDef> = {}): ActionDef =>
  ({ id: 'feature:' + key, name, label, source: 'feature', cost: [cost], consumes: [], target, steps, ...extra })
const focus = (amount = 1) => [{ kind: 'resource' as const, name: focusName, amount }]
const hasResource = (actor: Actor, name: string) => Boolean(actor.resources?.some(resource => resource.name === name && resource.max > 0))

export function classActions(actor: Actor): ActionDef[] {
  const list: ActionDef[] = []
  const monk = levelIn(actor, 'Monk')
  if (monk >= 1) {
    const strike = monkStrike(actor)
    const hit: ActionStep = { kind: 'attack', bonus: strike.bonus, damage: strike.damage, damageKind: 'bludgeoning' }
    list.push(feature('martialArts', 'Martial Arts', 'Unarmed Strike เป็น Bonus Action · ' + strike.damage, 'bonus', 'enemy', [hit], { range: { reach: 5 } }))
    if (hasResource(actor, focusName)) {
      list.push(
        feature('flurry', 'Flurry of Blows', 'ใช้ 1 Focus · Unarmed Strike ' + flurryStrikes(monk) + ' ครั้ง (เป้าเดิมซ้ำได้)', 'bonus', 'enemy', [hit],
          { consumes: focus(), maxTargets: flurryStrikes(monk), repeatTargets: true, range: { reach: 5 } }),
        feature('patientDefense', 'Patient Defense', 'Disengage ฟรี · หรือใช้ 1 Focus ได้ทั้ง Disengage และ Dodge', 'bonus', 'self', [{ kind: 'note', text: 'Patient Defense' }],
          { options: [{ key: 'mode', choices: [{ id: 'free', label: 'Disengage' }, { id: 'focus', label: 'Disengage + Dodge (1 Focus)', focus: 1 }] }] }),
        feature('stepOfTheWind', 'Step of the Wind', 'Dash ฟรี · หรือใช้ 1 Focus ได้ทั้ง Disengage และ Dash · กระโดดไกลขึ้น 2 เท่า', 'bonus', 'self', [{ kind: 'note', text: 'Step of the Wind' }],
          { options: [{ key: 'mode', choices: [{ id: 'free', label: 'Dash' }, { id: 'focus', label: 'Disengage + Dash (1 Focus)', focus: 1 }] }] }))
      if (monk >= 5) list.push(feature('stunningStrike', 'Stunning Strike', 'หลังตีโดน · ใช้ 1 Focus · CON Save DC ' + focusDc(actor) + ' พลาดติด Stunned',
        'free', 'enemy', [{ kind: 'save', abilities: ['CON'], dc: focusDc(actor), condition: 'Stunned' }], { consumes: focus(), range: { reach: 5 } }))
    }
  }
  const rogue = levelIn(actor, 'Rogue')
  if (rogue >= 2) list.push(
    feature('cunningDash', 'Cunning Action: Dash', 'Dash เป็น Bonus Action', 'bonus', 'self', [{ kind: 'note', text: 'Dash' }]),
    feature('cunningDisengage', 'Cunning Action: Disengage', 'Disengage เป็น Bonus Action', 'bonus', 'self', [{ kind: 'note', text: 'Disengage' }]),
    feature('cunningHide', 'Cunning Action: Hide', 'Hide เป็น Bonus Action · Stealth DC 15', 'bonus', 'self', [{ kind: 'check', skills: ['Stealth'], dc: 15 }]))
  if (rogue >= 3) list.push(feature('steadyAim', 'Steady Aim', 'ยังไม่เดินในเทิร์นนี้ · โจมตีครั้งถัดไปได้ Advantage · ความเร็วเป็น 0 จนจบเทิร์น', 'bonus', 'self',
    [{ kind: 'effect', condition: steadyAimCondition, on: 'self' }]))
  if (levelIn(actor, 'Barbarian') >= 2) list.push(feature('reckless', 'Reckless Attack', 'ประกาศก่อนโจมตีครั้งแรกของเทิร์น · โจมตีด้วย STR ได้ Advantage · ศัตรูโจมตีเราได้ Advantage จนถึงเทิร์นถัดไป',
    'free', 'self', [{ kind: 'effect', condition: recklessCondition, on: 'self' }]))
  const pool = actor.resources?.find(resource => resource.name === layOnHandsName)
  if (pool && pool.max > 0) list.push(feature('layOnHands', layOnHandsName, 'ฟื้น HP จากพูล (เหลือ ' + Math.max(0, pool.max - pool.used) + ') · หรือใช้ 5 แต้มถอน Poisoned', 'bonus', 'ally',
    [{ kind: 'heal', formula: 'pool' }], {
      consumes: [{ kind: 'resource', name: layOnHandsName, amount: 1 }], range: { reach: 5 },
      options: [{ key: 'amount', min: 1, max: Math.max(1, pool.max - pool.used) }, { key: 'mode', choices: [{ id: 'heal', label: 'ฟื้น HP' }, { id: 'cure', label: 'ถอน Poisoned (5 แต้ม)' }] }]
    }))
  const fighter = levelIn(actor, 'Fighter')
  if (hasResource(actor, 'Action Surge')) list.push(feature('actionSurge', 'Action Surge', 'ได้ Action เพิ่ม 1 ครั้งในเทิร์นนี้ (ร่ายเวทด้วย Magic action ไม่ได้)', 'free', 'self',
    [{ kind: 'note', text: 'Action Surge' }], { consumes: [{ kind: 'resource', name: 'Action Surge', amount: 1 }] }))
  if (fighter >= 2 && hasResource(actor, 'Second Wind')) list.push(feature('tacticalMind', 'Tactical Mind', 'Ability Check ล่าสุดไม่ผ่าน · ทอย 1d10 บวกเพิ่ม · ใช้ Second Wind เฉพาะเมื่อผ่าน', 'free', 'self',
    [{ kind: 'note', text: 'Tactical Mind' }]))
  return list
}

/** Actions that only make sense right now: stand up, move Hunter's Mark, release or escape a grapple, end Concentration. */
export function situationalActions(actor: Actor, others: Pick<Actor, 'id' | 'effects'>[] = []): ActionDef[] {
  const list: ActionDef[] = []
  const situational = (key: string, name: string, label: string, cost: ActionDef['cost'][number], target: ActionDef['target'], extra: Partial<ActionDef> = {}): ActionDef =>
    ({ id: 'situational:' + key, name, label, source: 'situational', cost: [cost], consumes: [], target, steps: [{ kind: 'note', text: name }], ...extra })
  if (hasCondition(actor, 'Prone')) list.push(situational('standUp', 'Stand Up', 'ลุกจาก Prone · ใช้ระยะเดินครึ่งหนึ่งของความเร็ว', 'free', 'self'))
  const concentration = actor.effects?.find(effect => effect.condition === 'Concentration')
  if (concentration && isHuntersMark(concentration.sourceLabel ?? '')) list.push(situational('moveMark', 'Move Hunter’s Mark', 'ย้าย mark ไปเป้าใหม่ เมื่อเป้าเดิมเหลือ 0 HP', 'bonus', 'enemy'))
  if (others.some(creature => creature.effects?.some(effect => effect.condition === 'Grappled' && effect.sourceId === actor.id)))
    list.push(situational('releaseGrapple', 'Release Grapple', 'ปล่อยเป้าที่จับไว้ (ไม่ใช้ Action)', 'free', 'none'))
  if (hasCondition(actor, 'Grappled')) list.push(situational('escapeGrapple', 'Escape Grapple', 'Athletics หรือ Acrobatics เทียบ DC ของผู้จับ · ผ่านแล้วหลุด', 'action', 'self',
    { steps: [{ kind: 'check', skills: ['Athletics', 'Acrobatics'] }], options: [{ key: 'skill', choices: ['Athletics', 'Acrobatics'] }] }))
  if (concentration) list.push(situational('endConcentration', 'End Concentration', 'จบสมาธิ ' + (concentration.sourceLabel ?? ''), 'free', 'self'))
  return list
}

export { markCondition }