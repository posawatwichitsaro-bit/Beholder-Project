import type { Actor, DamageKind, Sheet } from './model.ts'
import { damageKinds } from './model.ts'
import type { Spell } from './spells.ts'
import { areaFor, scaledDice } from './spells.ts'
import { parseSlots } from './conditions.ts'
import { characterLevel } from './progression.ts'
import { areaLabels } from './area.ts'
import type { ActionCost, ActionDef, ActionStep, SlotChoice } from './actions.ts'

/**
 * 0.32: a sheet's spells as actions (Context/RELEASE_0.32_PLAN.md). Cantrips and prepared spells become
 * `spell:<catalog id>`; the slot is picked before casting (upcast), Pact Magic casts at its own level,
 * and spells with several darts, rays or beams take one target per beam (a target may repeat).
 */
export type SpellLookup = (id: string) => Spell | undefined

/** Spells that throw several separate beams: how many at the spell's own level and how many each slot above adds. */
const beamSpells: Record<string, { base: number; perSlot: number }> = {
  'Magic Missile': { base: 3, perSlot: 1 },
  'Scorching Ray': { base: 3, perSlot: 1 }
}
/** Eldritch Blast: one beam, two at level 5, three at 11, four at 17. */
const blastBeams = (level: number) => level >= 17 ? 4 : level >= 11 ? 3 : level >= 5 ? 2 : 1

/** The beams a spell throws at a slot level (undefined for a one-target spell). */
export function spellBeams(spell: Pick<Spell, 'name' | 'level'>, slotLevel: number, characterLevel: number) {
  if (spell.name === 'Eldritch Blast') return blastBeams(characterLevel)
  const beams = beamSpells[spell.name]
  return beams ? beams.base + beams.perSlot * Math.max(0, slotLevel - spell.level) : undefined
}

/**
 * Spells the SRD words for one creature (read through the catalog, not guessed): a click on it is the whole choice.
 * A spell attack without beams is one creature too. Anything not here still takes several targets and a confirm.
 */
const oneTarget = new Set(['Animal Friendship', 'Animal Messenger', 'Banishment', 'Befuddlement', 'Bestow Curse', 'Blight', 'Blindness/Deafness',
  'Charm Monster', 'Charm Person', 'Command', 'Contagion', 'Counterspell', 'Cure Wounds', 'Disintegrate', 'Dissonant Whispers', 'Dominate Beast',
  'Dominate Monster', 'Dominate Person', 'Finger of Death', 'Flesh to Stone', 'Geas', 'Harm', 'Healing Word', 'Hellish Rebuke', 'Hideous Laughter',
  'Hold Monster', 'Hold Person', 'Inflict Wounds', 'Irresistible Dance', 'Mind Spike', 'Phantasmal Killer', 'Polymorph', 'Power Word Stun',
  'Ray of Enfeeblement', 'Sacred Flame', 'Suggestion', 'Vicious Mockery'])

/** A spell without an attack, save or healing that the SRD words for several creatures (Bless, Aid): more than one pick, then a confirm. */
const severalTargets = (spell: Pick<Spell, 'description' | 'higherLevels'>) =>
  /(up to|any number of) (\w+ )?((other|willing|falling|unconscious) )*creatures/i.test(spell.description) || addsTargets(spell)

/** How many creatures a one-creature spell takes at a slot level (Hold Person: one more per slot above); undefined when it isn't one. */
export function spellTargetCount(spell: Pick<Spell, 'name' | 'level' | 'attack' | 'higherLevels'>, slotLevel: number) {
  if (!spell.attack && !oneTarget.has(spell.name)) return undefined
  return 1 + (addsTargets(spell) ? Math.max(0, slotLevel - spell.level) : 0)
}
const addsTargets = (spell: Pick<Spell, 'higherLevels'>) => /one additional (creature|Beast|Humanoid) for each/i.test(spell.higherLevels ?? '')

/** Every slot a spell of `level` can use, ordinary then Pact; Pact Magic only offers its own (highest) level. */
export function slotChoices(sheet: Pick<Sheet, 'slots' | 'pactSlots'>, level: number): SlotChoice[] {
  if (level === 0) return []
  const normal = (parseSlots(sheet.slots ?? '') ?? []).filter(slot => slot.level >= level && slot.max > 0)
    .map(slot => ({ level: slot.level, pact: false, left: slot.left, max: slot.max }))
  const pact = (parseSlots(sheet.pactSlots ?? '') ?? []).filter(slot => slot.level >= level && slot.max > 0)
    .map(slot => ({ level: slot.level, pact: true, left: slot.left, max: slot.max }))
  return [...normal, ...pact]
}
/** The slot used when none is picked: the lowest usable one with a slot left, else the spell's own level. */
export function defaultSlot(choices: SlotChoice[], level: number): SlotChoice {
  return choices.find(choice => choice.left > 0) ?? choices[0] ?? { level, pact: false, left: 0, max: 0 }
}

export function spellCost(castingTime: string): ActionCost {
  return /Bonus Action/i.test(castingTime) ? 'bonus' : /Reaction/i.test(castingTime) ? 'reaction' : 'action'
}

/** "120 feet" → normal 120; "Touch" → reach 5; "Self" and the rest → none. */
export function spellRange(range: string): ActionDef['range'] {
  if (/^Touch/i.test(range)) return { reach: 5 }
  const feet = /^(\d+)\s*(feet|ft)/i.exec(range)
  return feet ? { normal: Number(feet[1]), long: Number(feet[1]) } : undefined
}

const kindOf = (spell: Spell) => spell.damageType && Object.hasOwn(damageKinds, spell.damageType) ? spell.damageType as DamageKind : undefined

/** One spell as an action at a slot level (the steps' dice are scaled for it). */
export function spellAction(actor: Pick<Actor, 'classLevel' | 'spellAttack' | 'spellDC' | 'proficiency' | 'slots' | 'pactSlots'>, spell: Spell, slotLevel = spell.level): ActionDef {
  const level = characterLevel(actor)
  const damage = scaledDice(spell, spell.damage, slotLevel, level)
  const damageKind = kindOf(spell)
  const steps: ActionStep[] = []
  const healing = scaledDice(spell, spell.healing, slotLevel, level)
  const bonus = spell.healingAddsModifier ? Math.max(0, actor.spellAttack - actor.proficiency) : 0
  if (spell.attack) steps.push({ kind: 'attack', bonus: actor.spellAttack, damage: damage ?? '', ...(damageKind ? { damageKind } : {}), spell: true })
  else if (spell.save) steps.push({ kind: 'save', abilities: [spell.save], dc: actor.spellDC, ...(damage ? { damage } : {}), ...(damageKind ? { damageKind } : {}),
    ...(spell.half ? { half: true } : {}), ...(spell.condition ? { condition: spell.condition } : {}) })
  else if (healing) steps.push({ kind: 'heal', formula: healing + (bonus ? '+' + bonus : '') })
  else if (damage) steps.push({ kind: 'damage', formula: damage, ...(damageKind ? { damageKind } : {}) })
  else steps.push({ kind: 'note', text: spell.name })
  const choices = slotChoices(actor, spell.level)
  const beams = spellBeams(spell, slotLevel, level)
  const count = spellTargetCount(spell, slotLevel)
  const area = areaFor(spell)
  const target: ActionDef['target'] = area ? 'none' : spell.healing ? 'ally' : spell.attack || spell.save || spell.damage ? 'enemy'
    : /^Self/i.test(spell.range) ? 'self' : 'creature'
  return {
    id: 'spell:' + spell.id, name: spell.name,
    label: [spell.level === 0 ? 'Cantrip' : 'ระดับ ' + spell.level, spell.castingTime, spell.range, spell.concentration && 'Concentration', spell.ritual && 'Ritual']
      .filter(Boolean).join(' · '),
    source: 'spell', cost: [spellCost(spell.castingTime)],
    consumes: spell.level > 0 ? [{ kind: 'slot', level: slotLevel }] : [],
    ...(spellRange(spell.range) ? { range: spellRange(spell.range) } : {}),
    target, ...(beams ? { maxTargets: beams, repeatTargets: true } : spell.healing || spell.save || spell.attack || (target === 'creature' && severalTargets(spell)) ? { maxTargets: count ?? 12 } : {}),
    steps,
    ...(choices.length ? { options: [{ key: 'slot' as const, choices }] } : {}),
    spell: {
      id: spell.id, level: spell.level, castingTime: spell.castingTime, range: spell.range, duration: spell.duration,
      concentration: spell.concentration, ritual: spell.ritual, description: spell.description,
      ...(spell.higherLevels ? { higherLevels: spell.higherLevels } : {}),
      ...(!beams && !area && count && addsTargets(spell) ? { targetPerSlot: true } : {}),
      ...(area ? { area: { ...area, label: spell.name + ' · ' + spell.area!.size + ' ft ' + areaLabels[area.kind] } } : {}),
      ...(beams ? { beams: spell.name === 'Eldritch Blast' ? { base: beams, perSlot: 0 } : { base: beamSpells[spell.name].base, perSlot: beamSpells[spell.name].perSlot } } : {})
    }
  }
}

/** The spells a sheet can cast from the bar: cantrips, and level 1+ spells prepared or always prepared. */
export function spellActions(actor: Actor, lookup: SpellLookup | undefined): ActionDef[] {
  if (!lookup || !actor.spellbook?.length) return []
  return actor.spellbook.flatMap(entry => {
    const spell = lookup(entry.id)
    if (!spell || (spell.level > 0 && !entry.prepared && !entry.always)) return []
    return [spellAction(actor, spell, defaultSlot(slotChoices(actor, spell.level), spell.level).level)]
  }).sort((a, b) => a.spell!.level - b.spell!.level || a.name.localeCompare(b.name))
}

/** Beams for a spell action at a slot level (the bar's target counter). */
export function beamsAt(def: Pick<ActionDef, 'spell'>, slotLevel: number) {
  const beams = def.spell?.beams
  if (!beams) return undefined
  return beams.base + beams.perSlot * Math.max(0, slotLevel - def.spell!.level)
}
