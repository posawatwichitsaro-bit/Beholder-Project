import type { Ability, Actor, Effect, Roll, Scene, Sheet } from './model.ts'
import { markedBy } from './combatActions.ts'
import { abilityModifier } from './characterStats.ts'
import { levelIn } from './classFeatures.ts'
import { parseSlots } from './conditions.ts'

/**
 * 0.29 combat add-ons (SRD 5.2.1): On-hit Riders (Sneak Attack, Divine Smite) and the Off-hand Attack.
 * Words as in Context/GLOSSARY.md. The table decides the fine print: these only check what a sheet can say.
 */
export type Weapon = NonNullable<Sheet['attacks']>[number]
export type RiderKind = 'sneakAttack' | 'divineSmite' | 'huntersMark'
export const riderLabels: Record<RiderKind, string> = { sneakAttack: 'Sneak Attack', divineSmite: 'Divine Smite', huntersMark: 'Hunter’s Mark' }

const has = (weapon: Weapon | undefined, word: string) => new RegExp('\\b' + word + '\\b', 'i').test(weapon?.notes ?? '')
/** What a sheet attack is: explicit fields first, then the properties a catalog weapon wrote into its notes. */
export function weaponTraits(weapon: Weapon | undefined) {
  const ranged = weapon?.ranged ?? (has(weapon, 'Ammunition') || has(weapon, 'ranged'))
  return {
    light: weapon?.light ?? has(weapon, 'Light'),
    finesse: weapon?.finesse ?? has(weapon, 'Finesse'),
    ranged,
    ability: weapon?.ability ?? (/^(STR|DEX)\b/.exec(weapon?.notes ?? '')?.[1] as Ability | undefined)
  }
}

/** Light weapons on the sheet; an Off-hand Attack needs two. */
export const lightWeapons = (sheet: Pick<Sheet, 'attacks'>) => (sheet.attacks ?? []).map((weapon, index) => ({ weapon, index })).filter(entry => weaponTraits(entry.weapon).light)
export const canOffHand = (sheet: Pick<Sheet, 'attacks'>) => lightWeapons(sheet).length >= 2
export const twoWeaponFighting = (sheet: Pick<Sheet, 'feats'>) => Boolean(sheet.feats?.some(feat => /two[- ]weapon fighting/i.test(feat)))

/**
 * Off-hand damage: the weapon's formula without its positive ability modifier (a negative one stays),
 * unless the creature has Two-Weapon Fighting. The modifier comes from the weapon's ability (STR, or DEX when it
 * says so), and is taken off the formula's flat part.
 */
/**
 * The ability a weapon swings with: the sheet's pick, else Finesse takes the better of STR and DEX,
 * a ranged weapon DEX, anything else STR.
 */
export function weaponAbility(sheet: Pick<Sheet, 'abilities'>, weapon: Weapon | undefined): Ability {
  const traits = weaponTraits(weapon)
  if (traits.ability) return traits.ability
  if (traits.finesse) return sheet.abilities.DEX > sheet.abilities.STR ? 'DEX' : 'STR'
  return traits.ranged ? 'DEX' : 'STR'
}

export function offHandDamage(sheet: Pick<Sheet, 'abilities' | 'feats'>, weapon: Weapon) {
  if (twoWeaponFighting(sheet)) return weapon.damage
  const mod = abilityModifier(sheet.abilities[weaponAbility(sheet, weapon)])
  if (mod <= 0) return weapon.damage
  const match = /^(.*?)([+-]\d+)?$/.exec(weapon.damage.replace(/\s/g, ''))!
  const flat = Number(match[2] ?? 0) - mod
  return match[1] + (flat ? (flat > 0 ? '+' : '') + flat : '')
}

/** Sneak Attack dice: half the Rogue level, rounded up (0 = not a Rogue). */
export const sneakDice = (sheet: Pick<Sheet, 'classLevel'>) => Math.ceil(levelIn(sheet, 'Rogue') / 2)
/** Divine Smite: 2d8 at level 1, one more per slot level above, one more against a Fiend or Undead. */
export const smiteDice = (slotLevel: number, fiendOrUndead: boolean) => 1 + slotLevel + (fiendOrUndead ? 1 : 0)
/** A monster's creature type from the first line of its stat block ("Large Undead, Neutral Evil"). */
export const fiendOrUndead = (creature: Pick<Actor, 'monsterReference'> | undefined) =>
  /\b(Fiend|Undead)\b/.test((creature?.monsterReference?.statBlock ?? '').slice(0, 200))

/** The fight's turn right now, as movement keys it ("round:turn"). */
export const turnKeyOf = (combat: NonNullable<Scene['combat']>) => (combat.id ? combat.id + '@' : '') + combat.round + ':' + combat.turn
/** Spell slots that are left, lowest first (normal and Pact). */
export function slotsLeft(sheet: Pick<Sheet, 'slots' | 'pactSlots'>) {
  const normal = (parseSlots(sheet.slots ?? '') ?? []).filter(slot => slot.left > 0).map(slot => ({ level: slot.level, pact: false }))
  const pact = (parseSlots(sheet.pactSlots ?? '') ?? []).filter(slot => slot.left > 0).map(slot => ({ level: slot.level, pact: true }))
  return [...normal, ...pact]
}

/**
 * The riders a hit still offers: the attack roll must be a hit by this creature, in the fight's current turn,
 * with nothing of that kind taken on it yet.
 * - Sneak Attack: a Rogue, a Finesse or Ranged weapon, once per turn (any creature's turn).
 * - Divine Smite: Paladin 2+, a melee weapon, a spell slot left.
 * - Hunter's Mark (0.30): the target carries the attacker's mark; every hit.
 */
export function riderOptions(roll: Roll, attacker: Pick<Sheet, 'classLevel' | 'slots' | 'pactSlots'> | undefined, combat: Scene['combat'], sneakTurn?: string,
  victim?: { effects?: Effect[] }) {
  const attack = roll.attack
  if (!attack || !attacker || !combat || roll.undone || !/^(โดน|คริติคัล)$/.test(roll.outcome ?? '')) return []
  if (attack.turnKey !== turnKeyOf(combat)) return []
  const options: RiderKind[] = []
  if (attack.sneakable && sneakDice(attacker) > 0 && sneakTurn !== attack.turnKey && !attack.riders?.includes('sneakAttack')) options.push('sneakAttack')
  if (attack.melee && levelIn(attacker, 'Paladin') >= 2 && slotsLeft(attacker).length && !attack.riders?.includes('divineSmite')) options.push('divineSmite')
  if (markedBy(roll.sourceId, victim) && !attack.riders?.includes('huntersMark')) options.push('huntersMark')
  return options
}
