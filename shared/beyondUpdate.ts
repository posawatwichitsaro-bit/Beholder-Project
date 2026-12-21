import { abilities } from './model.ts'
import type { Ability, Sheet } from './model.ts'
import { abilityModifier, bonusForCheck, calculatedSheet, commonSkills, fixedMaxHp, hitDiceByClass } from './characterStats.ts'
import type { CheckBonus, HitDie, Skill } from './characterStats.ts'
import { parseSlots } from './conditions.ts'
import type { SlotLevel } from './conditions.ts'
import { pactField, setSlotMaxima } from './progression.ts'

/**
 * Update a sheet that is already in play from the owner's own D&D Beyond PDF export.
 *
 * The PDF is read in the browser into plain values (`BeyondRead`, shared/dndBeyond.ts). `planBeyondUpdate` compares
 * them with the sheet; the chosen fields go to the server as `{ key, from, to }` and `applyBeyondChanges` makes the same
 * sheet on both sides. Only build values change: HP left, spent slots and everything else the table keeps is not a key
 * here, so it cannot be sent.
 */

/** A saved D&D Beyond character page, without query or hash. Undefined when it is anything else. Never fetched: it is only opened. */
export function beyondLink(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 500) return undefined
  let url: URL
  try { url = new URL(value.trim()) } catch { return undefined }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return undefined
  if (url.hostname !== 'dndbeyond.com' && url.hostname !== 'www.dndbeyond.com') return undefined
  const id = /^\/characters\/(\d{1,20})\/?$/.exec(url.pathname)?.[1]
  return id && 'https://www.dndbeyond.com/characters/' + id
}

/** A save or skill: the printed bonus, and how trained it is. `ability` only for skills (a PDF may print another one). */
export type CheckValue = { bonus: number; training: number; ability?: Ability }
export type BeyondValue = string | number | CheckValue
export type BeyondKey = 'classLevel' | 'species' | 'background' | 'maxHp' | 'ac' | 'speed' | 'proficiency'
  | `ability:${Ability}` | `save:${Ability}` | `skill:${Skill}` | `slot:${number}`
export type BeyondChange = { key: BeyondKey; from: BeyondValue; to: BeyondValue }
/** What a PDF really says. A value that is missing, unreadable or would have to be guessed is not in `values`. */
export type BeyondRead = {
  name?: string
  values: Partial<Record<BeyondKey, string | number | { bonus: number; training?: number; ability?: Ability }>>
  /** Slot levels in the PDF that could not be read for certain. */
  unsureSlots: number[]
}

const skillNames = Object.keys(commonSkills) as Skill[]
export const beyondKeys: BeyondKey[] = [
  'classLevel', 'species', 'background', 'maxHp', 'ac', 'speed', 'proficiency',
  ...abilities.map(key => `ability:${key}` as const), ...abilities.map(key => `save:${key}` as const),
  ...skillNames.map(key => `skill:${key}` as const), ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(level => `slot:${level}` as const)
]
const plainLabels: Partial<Record<BeyondKey, string>> = {
  classLevel: 'คลาสและเลเวล', species: 'Species', background: 'Background', maxHp: 'HP สูงสุด', ac: 'AC', speed: 'ความเร็ว (ฟุต)', proficiency: 'Proficiency'
}
const part = (key: BeyondKey) => key.slice(key.indexOf(':') + 1)
export const beyondLabel = (key: BeyondKey) => plainLabels[key] ??
  (key.startsWith('save:') ? part(key) + ' save' : key.startsWith('slot:') ? 'ช่องเวทระดับ ' + part(key) : part(key))

/** "Fighter 3 / Wizard 2" → its classes; undefined when any part has no plain level or the total is not 1–20. */
export function readClasses(text: string): { name: string; level: number }[] | undefined {
  const classes = text.split(/[/,]/).map(entry => /^\s*([A-Za-z][A-Za-z '’()-]*?)\s+(\d{1,2})\s*$/.exec(entry))
  if (!classes.length || classes.some(match => !match)) return undefined
  const list = classes.map(match => ({ name: match![1], level: Number(match![2]) }))
  const total = list.reduce((sum, entry) => sum + entry.level, 0)
  return list.every(entry => entry.level >= 1) && total <= 20 ? list : undefined
}
const classKey = (text: string) => readClasses(text)?.map(entry => entry.name.toLowerCase() + ' ' + entry.level).sort().join('/') ?? text.trim().toLowerCase()

/**
 * A sheet's slot line as levels. A character created from a PDF has maxima only ("Lv1: 4 · Lv2: 3"), which the slot
 * tracker cannot count: nothing was spent from it, so it reads as full. Undefined = the player's own text, left alone.
 */
function slotLevels(text: string): { levels: SlotLevel[]; countable: boolean } | undefined {
  const levels = parseSlots(text)
  if (levels) return { levels, countable: true }
  const imported = text.split('·').map(entry => /^\s*Lv([1-9]): (\d{1,2})\s*$/.exec(entry))
  if (imported.some(match => !match || Number(match[2]) < 1)) return undefined
  return { levels: imported.map(match => ({ level: Number(match![1]), left: Number(match![2]), max: Number(match![2]) })), countable: false }
}

function checkOf(sheet: Sheet, key: BeyondKey): { stored?: CheckBonus; ability: Ability } {
  if (key.startsWith('save:')) return { stored: sheet.savingThrows?.[part(key) as Ability], ability: part(key) as Ability }
  const skill = part(key) as Skill
  const stored = sheet.skillChecks?.[skill]
  return { stored, ability: stored?.ability ?? commonSkills[skill] }
}

/** A field as the sheet has it now. */
export function beyondValue(sheet: Sheet, key: BeyondKey): BeyondValue {
  if (key === 'species' || key === 'background') return sheet.characterDetails?.[key] ?? ''
  if (key.startsWith('ability:')) return sheet.abilities[part(key) as Ability]
  if (key.startsWith('slot:')) return slotLevels(sheet.slots)?.levels.find(slot => slot.level === Number(part(key)))?.max ?? 0
  if (key.startsWith('save:') || key.startsWith('skill:')) {
    const { stored, ability } = checkOf(sheet, key)
    return { bonus: stored ? bonusForCheck(sheet, stored) : abilityModifier(sheet.abilities[ability]), training: stored?.training ?? 0, ...(key.startsWith('skill:') ? { ability } : {}) }
  }
  return sheet[key as 'classLevel' | 'maxHp' | 'ac' | 'speed' | 'proficiency']
}

export function sameBeyondValue(key: BeyondKey, a: BeyondValue, b: BeyondValue) {
  if (typeof a === 'object' && typeof b === 'object') return a.bonus === b.bonus && a.training === b.training
  if (key === 'classLevel') return classKey(String(a)) === classKey(String(b))
  return typeof a === 'string' && typeof b === 'string' ? a.trim().toLowerCase() === b.trim().toLowerCase() : a === b
}

/** The calculator's class levels for a new class line, keeping its first class (it gives the full first Hit Die) and its bonus. */
function calculatedFor(sheet: Sheet, classLevel: string): Sheet['calculations'] {
  const config = sheet.calculations
  const classes = readClasses(classLevel)
  if (!config || !classes) return config
  if (!config.hp) return config.level === undefined ? config : { ...config, level: classes.reduce((sum, entry) => sum + entry.level, 0) }
  const totals = new Map<HitDie, number>()
  for (const entry of classes) {
    const name = Object.keys(hitDiceByClass).find(key => key.toLowerCase() === entry.name.toLowerCase())
    if (!name) return config
    const die = hitDiceByClass[name as keyof typeof hitDiceByClass]
    totals.set(die, (totals.get(die) ?? 0) + entry.level)
  }
  const order = new Set([...config.hp.classes.map(entry => entry.die).filter(die => totals.has(die)), ...totals.keys()])
  return { ...config, hp: { ...config.hp, classes: [...order].map(die => ({ die, levels: totals.get(die)! })) } }
}

/** Which of a sheet's own calculations sets this field, if any. */
export function calculatedBy(sheet: Sheet, key: BeyondKey): 'hp' | 'armor' | 'level' | undefined {
  const config = sheet.calculations
  if (key === 'maxHp' && config?.hp) return 'hp'
  if (key === 'ac' && config?.armor) return 'armor'
  if (key === 'proficiency' && (config?.hp || config?.level)) return 'level'
  return undefined
}

/**
 * The sheet with these fields set, and nothing else touched. Where the sheet calculates a value, the update goes into
 * the calculation (class levels, or its bonus) instead of a number the next save would overwrite. Saves and skills keep
 * their printed bonus on the final ability scores. Max HP is only ever what was ticked: a calculated one is held where it
 * was through the calculation's bonus, whatever class line or CON is set, so HP left drops only when a lower Max HP is chosen.
 */
export function applyBeyondChanges(sheet: Sheet, changes: Pick<BeyondChange, 'key' | 'to'>[]): Sheet {
  const to = new Map(changes.map(change => [change.key, change.to]))
  let next: Sheet = { ...sheet, abilities: { ...sheet.abilities } }
  for (const ability of abilities) if (to.has(`ability:${ability}`)) next.abilities[ability] = to.get(`ability:${ability}`) as number
  for (const key of ['species', 'background'] as const) if (to.has(key)) next.characterDetails = { ...next.characterDetails, [key]: to.get(key) as string }
  if (to.has('classLevel')) {
    next.classLevel = to.get('classLevel') as string
    if (next.calculations) next.calculations = calculatedFor(next, next.classLevel)
  }
  if (to.has('speed')) next.speed = to.get('speed') as number
  for (const key of ['maxHp', 'ac', 'proficiency'] as const) if (to.has(key) && !calculatedBy(sheet, key)) next[key] = to.get(key) as number
  if (next.calculations) {
    // Bonuses come from the sums before the calculator's own floor (1 HP, AC 0): a clamped result hides how far below it is.
    const { hp, armor } = next.calculations
    const maxHp = (to.get('maxHp') as number | undefined) ?? sheet.maxHp
    if (hp && calculatedSheet(next).maxHp !== maxHp) {
      const levels = fixedMaxHp({ ...hp, bonus: 0 }, abilityModifier(next.abilities.CON))
      next.calculations = { ...next.calculations, hp: { ...hp, bonus: Math.max(-200, Math.min(500, maxHp - levels)) } }
    }
    if (armor && to.has('ac')) {
      const worn = calculatedSheet({ ...next, calculations: { ...next.calculations, armor: { ...armor, bonus: 99 } } }).ac - 99
      next.calculations = { ...next.calculations, armor: { ...armor, bonus: Math.max(-30, Math.min(99, (to.get('ac') as number) - worn)) } }
    }
    next = calculatedSheet(next)
  }
  next.hp = next.maxHp < sheet.hp && next.maxHp !== sheet.maxHp ? next.maxHp : sheet.hp

  const slots = [...to].filter(([key]) => key.startsWith('slot:'))
  const before = slotLevels(sheet.slots)
  if (slots.length && before) {
    Object.assign(next, setSlotMaxima(before.levels, sheet.slotsOver, slots.map(([key, max]) => ({ level: Number(part(key)), max: max as number }))))
  }

  const checks = [...to].flatMap(([key, value]) => typeof value === 'object' ? [[key, value] as const] : [])
  for (const [key, value] of checks) {
    const { stored, ability: usual } = checkOf(sheet, key)
    const ability = value.ability ?? usual
    const adjustment = value.bonus - abilityModifier(next.abilities[ability]) - Math.floor(value.training * next.proficiency)
    const check: CheckBonus | undefined = stored || value.training || adjustment ? { ability, training: value.training, adjustment } : undefined
    if (key.startsWith('save:')) next.savingThrows = { ...next.savingThrows, [part(key)]: check }
    else {
      const skill = part(key) as Skill
      next.skillChecks = { ...next.skillChecks, [skill]: check }
      // Searching and lock picking read their own proficiency boxes: they follow a skill whose training changed.
      const box = ({ 'Sleight of Hand': 'sleight', Investigation: 'investigation', Perception: 'perception' } as const)[skill as 'Perception']
      if (box && value.training !== (stored?.training ?? 0)) {
        next.itemProficiency = { ...(next.itemProficiency ?? { thievesTools: false, sleight: false, investigation: false, perception: false }), [box]: value.training > 0 }
      }
    }
  }
  if (checks.length) {
    next.skills = relisted(next.skills, name => (skillNames as string[]).includes(name) ? beyondValue(next, `skill:${name as Skill}`) as CheckValue : undefined)
    next.saves = relisted(next.saves, name => (abilities as readonly string[]).includes(name) ? beyondValue(next, `save:${name as Ability}`) as CheckValue : undefined)
  }
  return next
}

const signed = (value: number) => (value < 0 ? '' : '+') + value
/** The importer's "Stealth +5 · Perception +2" line follows the new bonuses; a line written by hand is left as it is. */
function relisted(text: string, value: (name: string) => CheckValue | undefined) {
  const parts = text.split(' · ').map(entry => /^(.+) [+-]\d+$/.exec(entry)?.[1])
  if (parts.some(name => !name || !value(name))) return text
  return parts.map(name => name + ' ' + signed(value(name!)!.bonus)).join(' · ')
}

export type BeyondRow = {
  key: BeyondKey; label: string; from: BeyondValue; to: BeyondValue
  checked: boolean
  /** Why it starts unticked, or what ticking it costs. */
  warning?: string
  /** The sheet calculates this one: what that means for the update. */
  note?: string
  /** What the sheet will really show, when a calculation makes it something other than the ticked (or kept) value. */
  result?: BeyondValue
  /** Someone changed this field since the preview opened (or since it was ticked): its value then. */
  edited?: BeyondValue
  /** Follows the level and cannot be set by itself. */
  locked?: boolean
}
export type BeyondPlan = {
  rows: BeyondRow[]
  /** Fields the PDF did not give for certain: kept as they are. */
  manual: string[]
  /** Other numbers the sheet recalculates with this update. */
  recalculated: { label: string; from: BeyondValue; to: BeyondValue }[]
  /** HP left drops to the new maximum. */
  hp?: { from: number; to: number }
  changes: BeyondChange[]
  /** The preview warned that HP left, or slots left to spend, are cut: the server refuses a cut nobody saw. */
  lowers: boolean
}

/** Whether these changes cut HP left, or put a slot maximum below what was already spent. */
export function lowersPlay(sheet: Sheet, changes: Pick<BeyondChange, 'key' | 'to'>[]) {
  return applyBeyondChanges(sheet, changes).hp < sheet.hp || changes.some(({ key, to }) => key.startsWith('slot:') && spentAt(sheet, key) > (to as number))
}
function spentAt(sheet: Sheet, key: BeyondKey) {
  const slot = slotLevels(sheet.slots)?.levels.find(entry => entry.level === Number(part(key)))
  return (slot ? slot.max - slot.left : 0) + (sheet.slotsOver?.[part(key)] ?? 0)
}

/** A box set by hand, with what its row said then: it only counts while that still holds. */
export type BeyondChoice = { checked: boolean; on: BeyondValue; warned: boolean }
export const chooseBeyond = (row: BeyondRow, checked: boolean): BeyondChoice => ({ checked, on: row.from, warned: row.warning !== undefined })

/**
 * Old → new for every field the PDF gives, on the sheet as it is now. `opened` is the sheet as the preview opened on it:
 * a field someone changed since then, or since its box was set, is unticked for the user to decide again.
 */
export function planBeyondUpdate(sheet: Sheet, read: BeyondRead, choices: Partial<Record<BeyondKey, BeyondChoice>> = {}, opened: Sheet = sheet): BeyondPlan {
  const manual: string[] = []
  const targets = new Map<BeyondKey, BeyondValue>()
  const slots = slotLevels(sheet.slots)
  const pact = Boolean(pactField(sheet)) || /warlock/i.test(sheet.classLevel + ' ' + (read.values.classLevel ?? 'warlock'))
  for (const key of beyondKeys) {
    const value = read.values[key]
    if (key.startsWith('slot:')) {
      const level = Number(part(key))
      if (value !== undefined && slots && !pact) targets.set(key, value as number)
      else if (value !== undefined || read.unsureSlots.includes(level) || slots?.levels.some(slot => slot.level === level)) manual.push(beyondLabel(key))
    } else if (value === undefined) manual.push(beyondLabel(key))
    else if (typeof value === 'object') {
      const now = beyondValue(sheet, key) as CheckValue
      targets.set(key, { ...value, training: value.training ?? now.training, ...(key.startsWith('skill:') ? { ability: value.ability ?? now.ability } : {}) })
    } else targets.set(key, value)
  }
  const differs = (key: BeyondKey, on: Sheet) => !sameBeyondValue(key, beyondValue(on, key), targets.get(key)!)
  const pick = (keys: Iterable<BeyondKey>) => [...keys].map(key => ({ key, from: beyondValue(sheet, key), to: targets.get(key)! }))
  const settable = (key: BeyondKey) => calculatedBy(sheet, key) !== 'level'

  // Changed fields, plus the ones that match now but that the rest of the update would move off the PDF's value.
  const shown = new Set([...targets.keys()].filter(key => differs(key, sheet) || (key.startsWith('slot:') && !slots!.countable)))
  const moved = applyBeyondChanges(sheet, pick([...shown].filter(settable)))
  for (const key of targets.keys()) if (!shown.has(key) && differs(key, moved)) shown.add(key)
  const keys = beyondKeys.filter(key => shown.has(key))

  const warnings = new Map<BeyondKey, string>()
  for (const key of keys) {
    const to = targets.get(key)!
    if (key.startsWith('slot:') && spentAt(sheet, key) > (to as number)) warnings.set(key, 'ใช้ไปแล้ว ' + spentAt(sheet, key) + ' ช่อง มากกว่าค่าใหม่ ถ้าเลือก จะเหลือ 0 ช่อง')
    else if (key === 'maxHp' && (to as number) < sheet.hp) warnings.set(key, 'HP ปัจจุบัน ' + sheet.hp + ' สูงกว่า HP สูงสุดใหม่ ถ้าเลือก HP ปัจจุบันจะเหลือ ' + to)
  }
  // AC the sheet works out from armor: the PDF's total already has armor and shield in it, so it is only taken when asked for.
  const starts = (key: BeyondKey) => settable(key) && !warnings.has(key) && calculatedBy(sheet, key) !== 'armor'
  const edited = new Map(keys.flatMap(key => {
    const seen = choices[key]?.on ?? beyondValue(opened, key)
    return sameBeyondValue(key, seen, beyondValue(sheet, key)) ? [] : [[key, seen] as const]
  }))
  const ticked = (key: BeyondKey) => {
    const choice = choices[key]
    if (edited.has(key) || (choice?.checked && !choice.warned && warnings.has(key))) return false
    return choice?.checked ?? starts(key)
  }
  const chosen = keys.filter(key => settable(key) && ticked(key))
  const changes = pick(chosen)
  const result = applyBeyondChanges(sheet, changes)

  const rows = keys.map((key): BeyondRow => {
    const checked = chosen.includes(key)
    const [from, to, after] = [beyondValue(sheet, key), targets.get(key)!, beyondValue(result, key)]
    const by = calculatedBy(sheet, key)
    return { key, label: beyondLabel(key), from, to, checked,
      ...(warnings.has(key) ? { warning: warnings.get(key) } : {}),
      ...(edited.has(key) && settable(key) ? { edited: edited.get(key) } : {}),
      ...(by === 'hp' ? { note: 'ชีตคำนวณค่านี้จากคลาสและ CON · ' + (checked ? 'จะปรับตัวปรับ Max HP ให้ได้ ' + to + ' เท่า PDF' : 'ไม่เลือกไว้ จึงคงที่ ' + after + ' แม้คลาสหรือ CON เปลี่ยน') }
        : by === 'armor' ? { note: 'ชีตคำนวณค่านี้จากเกราะ · AC ใน PDF รวมเกราะและโล่ที่ใส่แล้ว ถ้าเลือก จะปรับโบนัส AC อื่นให้ได้เท่า PDF' }
          : by === 'level' ? { note: 'ชีตคำนวณค่านี้จากเลเวล จึงตั้งแยกไม่ได้', locked: true } : {}),
      ...(sameBeyondValue(key, after, checked ? to : from) ? {} : { result: after }) }
  })
  const recalculated = ([['initiative', 'Initiative'], ['spellAttack', 'Spell attack'], ['spellDC', 'Spell DC']] as const)
    .flatMap(([key, label]): BeyondPlan['recalculated'] => result[key] !== sheet[key] ? [{ label, from: sheet[key], to: result[key] }] : [])
  // Fields without a row that follow a ticked one: AC from armor and DEX, Proficiency from the level, saves and skills.
  for (const key of beyondKeys) {
    const [from, to] = [beyondValue(sheet, key), beyondValue(result, key)]
    if (!shown.has(key) && !sameBeyondValue(key, from, to)) recalculated.push({ label: beyondLabel(key), from, to })
  }
  return { rows, manual, recalculated, changes, ...(result.hp < sheet.hp ? { hp: { from: sheet.hp, to: result.hp } } : {}), lowers: lowersPlay(sheet, changes) }
}

/** How a value reads in the preview. */
export function showBeyondValue(value: BeyondValue) {
  if (typeof value === 'object') return signed(value.bonus) + (value.training === 2 ? ' · Expertise' : value.training === .5 ? ' · ครึ่ง' : value.training ? ' · ชำนาญ' : '')
  return value === '' ? '—' : String(value)
}
