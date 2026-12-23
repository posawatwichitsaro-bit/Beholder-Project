import { abilities, blankSheet, sizes } from '../../shared/model.ts'
import type { Ability, LootSkill, Sheet } from '../../shared/model.ts'
import { Invalid, parseDice, rollPool } from '../rules.ts'
import { isWeaponMastery } from '../../shared/weaponMastery.ts'
import { calculatedSheet, commonSkills } from '../../shared/characterStats.ts'
import type { ClassResource, HitDie as RestDie } from '../../shared/model.ts'
import type { CharacterCalculations, CheckBonus, HitDie, Skill } from '../../shared/characterStats.ts'
import { srdFeats, srdSubclasses } from '../../shared/progression.ts'
import { text, number, record, image, parseItem, damageKind } from '../commandKit.ts'
import { parseActorVision } from './vision.ts'
import { parseCoins } from './shop.ts'
import { parseSpellbook } from './spells.ts'
import { beyondLink } from '../../shared/beyondUpdate.ts'

/** Reading a character or monster sheet a client sent: every field is checked here before it reaches the room. */

/** Named formulas on a sheet (0.23): at most 20, each a formula the dice can roll. */
export function parseSavedRolls(value: unknown) {
  if (!Array.isArray(value) || value.length > 20) throw new Invalid('บันทึกสูตรได้สูงสุด 20 สูตร')
  return value.map(entry => {
    const item = record(entry)
    const formula = text(item.formula, 60).replace(/\s/g, '')
    rollPool(formula)
    return { name: text(item.name, 40), formula }
  })
}
export function lootSettings(dc: unknown, skill: unknown) {
  if (skill !== 'investigation' && skill !== 'perception') throw new Invalid('เลือกทักษะค้นหา')
  return { lootDc: number(dc, 1, 30), lootSkill: skill as LootSkill }
}
export function readAbility(value: unknown) {
  if (!abilities.includes(value as typeof abilities[number])) throw new Invalid('ค่าความสามารถไม่ถูกต้อง')
  return value as typeof abilities[number]
}
function parseCalculations(value: unknown): CharacterCalculations {
  const input = record(value)
  const output: CharacterCalculations = {}
  if (input.level !== undefined) output.level = number(input.level, 1, 20)
  if (input.hp !== undefined) {
    const hp = record(input.hp)
    if (!Array.isArray(hp.classes) || !hp.classes.length || hp.classes.length > 20) throw new Invalid('ระบุ Hit Dice และระดับคลาส')
    const classes = hp.classes.map(value => {
      const entry = record(value)
      if (![6, 8, 10, 12].includes(entry.die as number)) throw new Invalid('Hit Die ไม่ถูกต้อง')
      return { die: entry.die as HitDie, levels: number(entry.levels, 1, 20) }
    })
    if (classes.reduce((sum, entry) => sum + entry.levels, 0) > 20) throw new Invalid('เลเวลรวมต้องไม่เกิน 20')
    output.hp = { classes, bonus: number(hp.bonus, -200, 500) }
  }
  if (input.armor !== undefined) {
    const armor = record(input.armor)
    if (armor.dex !== 'full' && armor.dex !== 'medium' && armor.dex !== 'none') throw new Invalid('เลือกวิธีใช้ DEX กับ AC')
    output.armor = { base: number(armor.base, 1, 99), dex: armor.dex, shield: armor.shield === true,
      bonus: number(armor.bonus, -30, 99), extra: armor.extra === undefined ? undefined : readAbility(armor.extra),
      armorMagic: armor.armorMagic === undefined ? undefined : number(armor.armorMagic, 0, 3),
      shieldMagic: armor.shieldMagic === undefined ? undefined : number(armor.shieldMagic, 0, 3) }
  }
  if (input.initiativeBonus !== undefined) output.initiativeBonus = number(input.initiativeBonus, -99, 99)
  if (input.spellAbility !== undefined) output.spellAbility = readAbility(input.spellAbility)
  return output
}
export const restDice: RestDie[] = ['d6', 'd8', 'd10', 'd12']
/** Class resources: up to 12 named counters, each with how much a Short Rest gives back. */
function parseResources(value: unknown): ClassResource[] {
  if (!Array.isArray(value) || value.length > 12) throw new Invalid('ทรัพยากรของคลาสมีได้สูงสุด 12 รายการ')
  return value.map(item => {
    const entry = record(item)
    const max = number(entry.max, 1, 999)
    const short = entry.short === 'all' || entry.short === 'one' ? entry.short : 'none'
    return { name: text(entry.name, 40), max, used: number(entry.used ?? 0, 0, max), short }
  })
}
function parseChecks<K extends string>(value: unknown, keys: readonly K[]) {
  const source = record(value)
  const result: Partial<Record<K, CheckBonus>> = {}
  for (const key of keys) if (source[key] !== undefined) {
    const check = record(source[key])
    if (![0, .5, 1, 2].includes(check.training as number)) throw new Invalid('ระดับความชำนาญไม่ถูกต้อง')
    result[key] = { ability: readAbility(check.ability), training: check.training as number, adjustment: number(check.adjustment, -999, 999) }
  }
  return result
}
export function parseSheet(value: unknown, kind: Sheet['kind'], includeInventory = true): Sheet {
  const input = record(value)
  let sheet = blankSheet(kind)
  sheet.portrait = image(input.portrait)
  if (kind === 'monster' && input.monsterReference !== undefined) {
    const reference = record(input.monsterReference)
    const url = reference.url === undefined ? undefined : text(reference.url, 300)
    if (url && !url.startsWith('https://www.dndbeyond.com/')) throw new Invalid('ลิงก์อ้างอิงมอนสเตอร์ต้องเป็นหน้า D&D Beyond')
    sheet.monsterReference = { statBlock: text(reference.statBlock, 32000), page: reference.page === undefined ? undefined : number(reference.page, 258, 364),
      id: reference.id === undefined ? undefined : text(reference.id, 120), url }
  }
  const proficiencies = input.itemProficiency === undefined ? {} : record(input.itemProficiency)
  sheet.itemProficiency = {
    thievesTools: proficiencies.thievesTools === true, sleight: proficiencies.sleight === true,
    investigation: proficiencies.investigation === true, perception: proficiencies.perception === true
  }
  if (includeInventory && input.inventory !== undefined) {
    if (!Array.isArray(input.inventory) || input.inventory.length > 100) throw new Invalid('Inventory เก็บได้สูงสุด 100 รายการ')
    sheet.inventory = input.inventory.map(item => parseItem(item, kind === 'monster'))
  }
  if (kind === 'monster' && input.lootDc !== undefined) Object.assign(sheet, lootSettings(input.lootDc, input.lootSkill ?? 'investigation'))
  sheet.name = text(input.name)
  if (typeof input.size !== 'string' || !Object.hasOwn(sizes, input.size)) throw new Invalid('ขนาดไม่ถูกต้อง')
  sheet.size = input.size as Sheet['size']
  for (const field of ['classLevel', 'skills', 'saves', 'spells', 'slots', 'conditions'] as const) {
    sheet[field] = input[field] === '' ? '' : text(input[field], 2000)
  }
  for (const field of ['speed', 'ac', 'proficiency', 'spellDC', 'tempHp'] as const) sheet[field] = number(input[field], 0, 999)
  for (const field of ['attack', 'spellAttack', 'initiative'] as const) sheet[field] = number(input[field], -999, 999)
  sheet.maxHp = number(input.maxHp, 1, 9999)
  sheet.hp = number(input.hp, 0, kind === 'pc' && input.calculations !== undefined ? 9999 : sheet.maxHp)
  sheet.damage = text(input.damage)
  parseDice(sheet.damage)
  if (input.attacks !== undefined) {
    if (!Array.isArray(input.attacks) || input.attacks.length > 20) throw new Invalid('บันทึกอาวุธเพิ่มได้สูงสุด 20 รายการ')
    sheet.attacks = input.attacks.map(value => {
      const attack = record(value)
      const damage = text(attack.damage)
      parseDice(damage)
      return { name: text(attack.name), bonus: number(attack.bonus, -999, 999), damage,
        damageKind: attack.damageKind === undefined ? undefined : damageKind(attack.damageKind),
        ...(isWeaponMastery(attack.mastery) ? { mastery: attack.mastery } : {}),
        notes: attack.notes ? text(attack.notes, 500) : undefined,
        // 0.29: what the combat add-ons read (unset = from the notes).
        ...(attack.ability === 'STR' || attack.ability === 'DEX' ? { ability: attack.ability as Ability } : {}),
        ...Object.fromEntries((['light', 'finesse', 'ranged'] as const).flatMap(key => typeof attack[key] === 'boolean' ? [[key, attack[key]]] : [])) }
    })
  } else sheet.attacks = []
  const scores = record(input.abilities)
  for (const ability of abilities) sheet.abilities[ability] = number(scores[ability], 1, 30)
  // Trained saves and skills, hit dice and defenses: player characters and SRD monsters both carry them.
  if (input.characterDetails !== undefined) {
    const details = record(input.characterDetails)
    sheet.characterDetails = Object.fromEntries(['species', 'background', 'hitDice', 'defenses'].map(key =>
      [key, details[key] ? text(details[key], 500) : undefined]))
  }
  if (input.skillChecks !== undefined) sheet.skillChecks = parseChecks(input.skillChecks, Object.keys(commonSkills) as Skill[])
  if (input.savingThrows !== undefined) sheet.savingThrows = parseChecks(input.savingThrows, abilities)
  if (input.resources !== undefined) sheet.resources = parseResources(input.resources)
  if (input.pactSlots !== undefined && input.pactSlots !== '') sheet.pactSlots = text(input.pactSlots, 200)
  if (input.slotsOver !== undefined) {
    const over = Object.entries(record(input.slotsOver)).flatMap(([level, spent]) => /^[1-9]$/.test(level) ? [[level, number(spent, 1, 99)]] : [])
    if (over.length) sheet.slotsOver = Object.fromEntries(over)
  }
  if (input.cunningUsed === true) sheet.cunningUsed = true
  if (input.xp !== undefined) sheet.xp = number(input.xp, 0, 1000000)
  if (input.coins !== undefined) sheet.coins = parseCoins(input.coins)
  if (input.subclass !== undefined && input.subclass !== '') {
    if (!Object.values(srdSubclasses).some(entry => entry.name === input.subclass)) throw new Invalid('Subclass นี้ไม่มีใน SRD 5.2.1')
    sheet.subclass = input.subclass as string
  }
  if (input.vision !== undefined) sheet.vision = parseActorVision(input.vision)
  if (input.spellbook !== undefined) sheet.spellbook = parseSpellbook(input.spellbook)
  if (input.savedRolls !== undefined) sheet.savedRolls = parseSavedRolls(input.savedRolls)
  if (input.attacksPerAction !== undefined && input.attacksPerAction !== null && input.attacksPerAction !== '') sheet.attacksPerAction = number(input.attacksPerAction, 1, 10)
  if (input.feats !== undefined) {
    if (!Array.isArray(input.feats) || input.feats.length > 20) throw new Invalid('Feat ได้สูงสุด 20 รายการ')
    const known = new Set(srdFeats.map(feat => feat.name))
    sheet.feats = input.feats.map(feat => {
      if (typeof feat !== 'string' || !known.has(feat)) throw new Invalid('Feat นี้ไม่มีใน SRD 5.2.1')
      return feat
    })
  }
  if (input.hitDiceSpent !== undefined) {
    const spent = record(input.hitDiceSpent)
    sheet.hitDiceSpent = Object.fromEntries(restDice.flatMap(key => spent[key] === undefined ? [] : [[key, number(spent[key], 0, 20)]]))
  }
  if (kind === 'pc') {
    // Kept with a sheet saved to or taken from the library; a bad one is dropped, not a reason to refuse the sheet.
    const beyondUrl = beyondLink(input.beyondUrl)
    if (beyondUrl) sheet.beyondUrl = beyondUrl
    if (input.calculations !== undefined) sheet.calculations = parseCalculations(input.calculations)
    sheet = calculatedSheet(sheet)
  }
  if (sheet.hp === 0) sheet.life = kind === 'pc' ? 'dying' : 'dead'
  return sheet
}
