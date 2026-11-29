import { abilities } from '../../../shared/model.ts'
import type { Ability, InventoryItem, KnownSpell, Sheet } from '../../../shared/model.ts'
import { calculatedSheet } from '../../../shared/characterStats.ts'
import type { armorPresets } from '../../../shared/characterStats.ts'
import { inventoryFromCatalog } from '../../../shared/itemCatalog.ts'
import type { CatalogItem } from '../../../shared/itemCatalog.ts'
import { srdSubclasses } from '../../../shared/progression.ts'
import { classResources } from '../../../shared/rest.ts'
import { spellLimits } from '../../../shared/spells.ts'
import type { Spell } from '../../../shared/spells.ts'
import { parseSlots } from '../../../shared/conditions.ts'
import { buildCharacter, suggestedAbilities } from './wizard.ts'
import type { ClassName } from './wizard.ts'
import { levelUp } from './levelUp.ts'
import type { BackgroundName, SpeciesName } from './origins.ts'

/**
 * Ready-made characters (0.21): one per SRD 5.2.1 class, made up for Beholder (names and people are ours;
 * rules, species, backgrounds, gear and spells are SRD). Pick one at level 1–5: it is built with the
 * character wizard and levelled with average HP, the SRD subclass at 3 and +2 to the main ability at 4.
 * The result is an ordinary sheet the player can change in every way.
 */
export type Pregen = {
  id: string; name: string; className: ClassName; species: SpeciesName; background: BackgroundName
  /** Background increase: +2 and +1 (must be among the background's three abilities). */
  plus2: Ability; plus1: Ability
  armor: keyof typeof armorPresets; shield: boolean; weapons: string[]
  /** Unarmored Defense adds this ability to an unarmored AC (Barbarian CON, Monk WIS). */
  unarmored?: Ability
  /** SRD equipment ids carried. */
  gear: string[]
  /** Cantrips and level 1+ spells in the order they are picked (SRD names). */
  cantrips?: string[]; spells?: string[]
  /** One line about who they are. */
  blurb: string
}

const item = (slug: string) => 'srd-5.2.1:equipment:' + slug
export const pregens: Pregen[] = [
  { id: 'kael', name: 'Kael Stonebrow', className: 'Barbarian', species: 'Goliath', background: 'Soldier', plus2: 'STR', plus1: 'CON',
    armor: 'Unarmored', shield: false, unarmored: 'CON', weapons: ['Greataxe', 'Handaxe'],
    gear: [item('greataxe'), item('handaxe'), item('explorers-pack')], blurb: 'นักรบร่างยักษ์จากเทือกเขา พูดน้อย ปกป้องเพื่อนก่อนตัวเองเสมอ' },
  { id: 'pip', name: 'Pip Willowtune', className: 'Bard', species: 'Halfling', background: 'Acolyte', plus2: 'CHA', plus1: 'WIS',
    armor: 'Leather', shield: false, weapons: ['Rapier', 'Dagger'], gear: [item('leather-armor'), item('rapier'), item('dagger'), item('entertainers-pack')],
    cantrips: ['Vicious Mockery', 'Minor Illusion', 'Light', 'Mage Hand'],
    spells: ['Healing Word', 'Dissonant Whispers', 'Charm Person', 'Faerie Fire', 'Thunderwave', 'Sleep', 'Hold Person', 'Shatter', 'Invisibility', 'Silence', 'Hypnotic Pattern', 'Dispel Magic', 'Detect Magic'],
    blurb: 'นักร้องพเนจรตัวเล็ก ชอบแต่งเพลงล้อเลียนศัตรูกลางสนามรบ' },
  { id: 'brenna', name: 'Brenna Ironvow', className: 'Cleric', species: 'Dwarf', background: 'Acolyte', plus2: 'WIS', plus1: 'CHA',
    armor: 'Chain Shirt', shield: true, weapons: ['Mace'], gear: [item('chain-shirt'), item('shield'), item('mace'), item('holy-symbol'), item('priests-pack')],
    cantrips: ['Sacred Flame', 'Guidance', 'Spare the Dying', 'Light', 'Thaumaturgy'],
    spells: ['Cure Wounds', 'Bless', 'Guiding Bolt', 'Shield of Faith', 'Healing Word', 'Spiritual Weapon', 'Aid', 'Lesser Restoration', 'Hold Person', 'Spirit Guardians', 'Revivify', 'Mass Healing Word', 'Dispel Magic', 'Prayer of Healing'],
    blurb: 'นักบวชคนแคระผู้สาบานว่าจะพาทุกคนกลับบ้านครบ' },
  { id: 'sylwen', name: 'Sylwen Mossheart', className: 'Druid', species: 'Elf', background: 'Sage', plus2: 'WIS', plus1: 'CON',
    armor: 'Leather', shield: true, weapons: ['Quarterstaff'], gear: [item('leather-armor'), item('shield'), item('quarterstaff'), item('druidic-focus'), item('explorers-pack')],
    cantrips: ['Produce Flame', 'Guidance', 'Shillelagh', 'Druidcraft'],
    spells: ['Cure Wounds', 'Entangle', 'Faerie Fire', 'Thunderwave', 'Healing Word', 'Moonbeam', 'Spike Growth', 'Pass without Trace', 'Lesser Restoration', 'Barkskin', 'Call Lightning', 'Conjure Animals', 'Dispel Magic', 'Plant Growth'],
    blurb: 'ผู้พิทักษ์ป่าเอลฟ์ คุยกับต้นไม้ได้ดีกว่าคุยกับคน' },
  { id: 'garrick', name: 'Garrick Vane', className: 'Fighter', species: 'Human', background: 'Soldier', plus2: 'STR', plus1: 'CON',
    armor: 'Chain Mail', shield: true, weapons: ['Longsword', 'Light Crossbow'],
    gear: [item('chain-mail'), item('shield'), item('longsword'), item('light-crossbow'), item('bolts'), item('dungeoneers-pack')],
    blurb: 'อดีตทหารรับจ้าง ทำตามสัญญาเสมอ แต่ขอค่าจ้างล่วงหน้าครึ่งหนึ่ง' },
  { id: 'meilan', name: 'Mei Lan', className: 'Monk', species: 'Human', background: 'Criminal', plus2: 'DEX', plus1: 'CON',
    armor: 'Unarmored', shield: false, unarmored: 'WIS', weapons: ['Spear', 'Dagger'], gear: [item('spear'), item('dagger'), item('explorers-pack')],
    blurb: 'นักบวชหมัดเปล่าที่เคยเป็นขโมยในตลาดมืด ตอนนี้ขโมยแค่เวลาเพื่อฝึกสมาธิ' },
  { id: 'rhazar', name: 'Rhazar Dawnscale', className: 'Paladin', species: 'Dragonborn', background: 'Soldier', plus2: 'STR', plus1: 'CON',
    armor: 'Chain Mail', shield: true, weapons: ['Longsword', 'Javelin'],
    gear: [item('chain-mail'), item('shield'), item('longsword'), item('javelin'), item('holy-symbol'), item('priests-pack')],
    spells: ['Bless', 'Cure Wounds', 'Shield of Faith', 'Command', 'Heroism', 'Aid', 'Lesser Restoration', 'Zone of Truth', 'Find Steed'],
    blurb: 'อัศวินมังกรผู้ยึดคำสาบานจนบางครั้งก็ดื้อเกินไป' },
  { id: 'taeryn', name: 'Taeryn Swiftbough', className: 'Ranger', species: 'Elf', background: 'Soldier', plus2: 'DEX', plus1: 'CON',
    armor: 'Studded Leather', shield: false, weapons: ['Longbow', 'Shortsword'],
    gear: [item('studded-leather-armor'), item('longbow'), item('arrows'), item('quiver'), item('shortsword'), item('explorers-pack')],
    spells: ["Hunter's Mark", 'Cure Wounds', 'Ensnaring Strike', 'Goodberry', 'Fog Cloud', 'Pass without Trace', 'Spike Growth', 'Lesser Restoration', 'Silence'],
    blurb: 'พรานเอลฟ์ผู้ตามรอยได้แม้ในพายุ ไม่ชอบเมืองใหญ่' },
  { id: 'nim', name: 'Nim Quickfingers', className: 'Rogue', species: 'Halfling', background: 'Criminal', plus2: 'DEX', plus1: 'INT',
    armor: 'Leather', shield: false, weapons: ['Shortsword', 'Shortbow', 'Dagger'],
    gear: [item('leather-armor'), item('shortsword'), item('shortbow'), item('arrows'), item('dagger'), item('thieves-tools'), item('burglars-pack')],
    blurb: 'นักย่องเบาตัวจิ๋ว เปิดกุญแจได้ทุกบาน ยกเว้นใจของตัวเอง' },
  { id: 'vesper', name: 'Vesper Ashcroft', className: 'Sorcerer', species: 'Tiefling', background: 'Acolyte', plus2: 'CHA', plus1: 'WIS',
    armor: 'Unarmored', shield: false, weapons: ['Dagger', 'Light Crossbow'], gear: [item('dagger'), item('light-crossbow'), item('bolts'), item('arcane-focus'), item('dungeoneers-pack')],
    cantrips: ['Fire Bolt', 'Light', 'Mage Hand', 'Prestidigitation', 'Minor Illusion', 'Shocking Grasp'],
    spells: ['Magic Missile', 'Shield', 'Burning Hands', 'Sleep', 'Scorching Ray', 'Misty Step', 'Hold Person', 'Mirror Image', 'Fireball', 'Haste', 'Counterspell', 'Lightning Bolt', 'Fly'],
    blurb: 'ทายาทสายเลือดมังกรที่ยังคุมไฟในตัวเองได้ไม่ค่อยดีนัก' },
  { id: 'corvin', name: 'Corvin Blackwell', className: 'Warlock', species: 'Human', background: 'Acolyte', plus2: 'CHA', plus1: 'INT',
    armor: 'Leather', shield: false, weapons: ['Dagger', 'Light Crossbow'], gear: [item('leather-armor'), item('dagger'), item('light-crossbow'), item('bolts'), item('arcane-focus'), item('scholars-pack')],
    cantrips: ['Eldritch Blast', 'Minor Illusion', 'Prestidigitation', 'Mage Hand'],
    spells: ['Hex', 'Hellish Rebuke', 'Charm Person', 'Misty Step', 'Hold Person', 'Invisibility', 'Darkness', 'Counterspell', 'Fly', 'Hypnotic Pattern'],
    blurb: 'นักวิชาการที่เซ็นสัญญากับปีศาจโดยไม่อ่านเงื่อนไขท้ายสัญญา' },
  { id: 'fizzwick', name: 'Fizzwick Brassgear', className: 'Wizard', species: 'Gnome', background: 'Sage', plus2: 'INT', plus1: 'CON',
    armor: 'Unarmored', shield: false, weapons: ['Quarterstaff', 'Dagger'], gear: [item('quarterstaff'), item('dagger'), item('arcane-focus'), item('scholars-pack')],
    cantrips: ['Fire Bolt', 'Mage Hand', 'Light', 'Prestidigitation', 'Ray of Frost', 'Shocking Grasp'],
    spells: ['Magic Missile', 'Shield', 'Mage Armor', 'Detect Magic', 'Sleep', 'Burning Hands', 'Misty Step', 'Scorching Ray', 'Web', 'Invisibility', 'Fireball', 'Counterspell', 'Haste', 'Fly', 'Lightning Bolt'],
    blurb: 'นักเวทโนมผู้ทำทุกการทดลองระเบิดอย่างน้อยหนึ่งครั้ง' }
]

export const spellId = (name: string) => 'srd-5.2.1:spell:' + name.toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

/** The highest spell level this sheet has slots for (ordinary or Pact Magic). */
function maxSlotLevel(sheet: Sheet) {
  return Math.max(0, ...[...(parseSlots(sheet.slots) ?? []), ...(parseSlots(sheet.pactSlots ?? '') ?? [])].map(slot => slot.level))
}

/**
 * A pregen as a finished sheet at `level` (1–5). `items` and `spells` are the SRD catalogs (the browser loads
 * them; tests read the JSON files).
 */
export function buildPregen(pregen: Pregen, level: number, items: CatalogItem[], spells: Spell[]): Sheet {
  const target = Math.max(1, Math.min(5, Math.round(level)))
  let sheet = buildCharacter({
    name: pregen.name, species: pregen.species, background: pregen.background,
    backgroundBonus: { mode: 'two-one', plus2: pregen.plus2, plus1: pregen.plus1 },
    className: pregen.className, level: 1, abilities: suggestedAbilities(pregen.className),
    armor: pregen.armor, shield: pregen.shield, weapons: pregen.weapons
  })
  for (let next = 2; next <= target; next++) {
    const main = suggestedAbilities(pregen.className)
    const primary = abilities.reduce((best, key) => main[key] > main[best] ? key : best, abilities[0])
    sheet = levelUp(sheet, pregen.className, { mode: 'fixed' }, {
      ...(next === 3 && srdSubclasses[pregen.className] ? { subclass: srdSubclasses[pregen.className]!.name } : {}),
      ...(next === 4 ? { feat: 'Ability Score Improvement', increase: { [primary]: 2 } } : {})
    }).sheet
  }
  // Unarmored Defense: the calculator adds the ability as an AC bonus.
  if (pregen.unarmored && sheet.calculations?.armor) {
    const bonus = Math.floor((sheet.abilities[pregen.unarmored] - 10) / 2)
    sheet = calculatedSheet({ ...sheet, calculations: { ...sheet.calculations, armor: { ...sheet.calculations.armor, bonus } } })
  }
  const byId = new Map(spells.map(spell => [spell.id, spell]))
  const limits = spellLimits(sheet.classLevel)
  const highest = maxSlotLevel(sheet)
  const cantrips = (pregen.cantrips ?? []).map(spellId).filter(id => byId.get(id)?.level === 0).slice(0, limits?.cantrips ?? 0)
  // Up to two spells of the highest slot level first (a level 5 wizard has Fireball), then the rest in order.
  const usable = (pregen.spells ?? []).map(spellId).filter(id => { const spell = byId.get(id); return spell && spell.level >= 1 && spell.level <= highest })
  const top = usable.filter(id => byId.get(id)!.level === highest).slice(0, 2)
  const prepared = [...top, ...usable.filter(id => !top.includes(id))].slice(0, limits?.prepared ?? 0)
  const spellbook: KnownSpell[] = [...cantrips.map(id => ({ id })), ...prepared.map(id => ({ id, prepared: true }))]
  const catalog = new Map(items.map(entry => [entry.id, entry]))
  const inventory: InventoryItem[] = pregen.gear.flatMap((gearId, index) => {
    const entry = catalog.get(gearId)
    return entry ? [{ ...inventoryFromCatalog(entry), id: pregen.id + '-gear-' + index }] : []
  })
  const resources = classResources({ classLevel: sheet.classLevel, abilities: sheet.abilities, subclass: sheet.subclass })
  return { ...sheet, hp: sheet.maxHp, inventory, resources, ...(spellbook.length ? { spellbook } : {}) }
}
