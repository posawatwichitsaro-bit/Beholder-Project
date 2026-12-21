import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { bonusForCheck } from '../shared/characterStats.ts'
import { applyBeyondChanges, beyondLink, beyondValue, chooseBeyond, planBeyondUpdate, readClasses } from '../shared/beyondUpdate.ts'
import type { BeyondChoice, BeyondKey } from '../shared/beyondUpdate.ts'
import { extractBeyondFields, parseBeyondFields, readBeyondFields } from '../shared/dndBeyond.ts'
import { blankSheet } from '../shared/model.ts'
import type { Actor, Member, Room, Sheet, Snapshot } from '../shared/model.ts'
import { syntheticPdf } from '../tests/syntheticPdf.ts'
import { createApp } from './app.ts'
import { Invalid } from './rules.ts'
import { migrate } from './store.ts'
import { levelUp } from '../src/features/sheets/levelUp.ts'
import { applyCommand, parseSheet, snapshot } from './commands.ts'

/** A made-up character, in the field names a D&D Beyond export uses. */
const page = (extra: Record<string, string> = {}): Record<string, string> => ({
  CharacterName: 'Hero', 'CLASS  LEVEL': 'Cleric 6', RACE: 'Dwarf', BACKGROUND: 'Acolyte',
  STR: '14', DEX: '10', CON: '14', INT: '10', WIS: '18', CHA: '10', AC: '18', MaxHP: '45', CurrentHP: '1', TempHP: '9',
  ProfBonus: '+3', Speed: '25 ft. (Walking)', 'ST Wisdom': '+7', WisProf: '•', 'ST Strength': '+2', StrProf: '',
  Perception: '+7', PerceptionProf: 'P', Stealth: '+0', StealthProf: '', spellHeader1: '=== 1st LEVEL ===', spellSlotHeader1: '4 Slots OOOO',
  spellHeader2: '=== 2nd LEVEL ===', spellSlotHeader2: '3 Slots OOO', ...extra
})
const without = (...keys: string[]) => Object.fromEntries(Object.entries(page()).filter(([key]) => !keys.includes(key)))
const sheet = (extra: Partial<Sheet> = {}): Sheet => ({
  ...blankSheet(), name: 'Hero', classLevel: 'Cleric 5', abilities: { STR: 14, DEX: 10, CON: 14, INT: 10, WIS: 16, CHA: 10 }, proficiency: 3,
  maxHp: 38, hp: 20, tempHp: 5, ac: 18, speed: 30, slots: 'L1 1/4, L2 2/2', conditions: 'Prone', characterDetails: { species: 'Dwarf', background: 'Acolyte', hitDice: '5d8' },
  savingThrows: { WIS: { ability: 'WIS', training: 1, adjustment: 0 } }, skillChecks: { Perception: { ability: 'WIS', training: 1, adjustment: 0 } },
  resources: [{ name: 'Channel Divinity', max: 2, used: 1, short: 'one' }], hitDiceSpent: { d8: 2 }, xp: 7000,
  inventory: [{ id: 'rope', name: 'Rope', description: '' }], attacks: [{ name: 'Mace', bonus: 5, damage: '1d6+2' }], spells: 'my notes', ...extra
})
/** Boxes set by hand on the sheet as it is now, warnings read. */
const chosen = (value: Sheet, boxes: Partial<Record<BeyondKey, boolean>>): Partial<Record<BeyondKey, BeyondChoice>> => Object.fromEntries(Object.entries(boxes)
  .map(([key, checked]) => [key, { checked: checked === true, on: beyondValue(value, key as BeyondKey), warned: true }]))
const rowsOf = (value: Sheet, fields = page(), choices: Partial<Record<BeyondKey, boolean>> = {}) => {
  const plan = planBeyondUpdate(value, readBeyondFields([fields]), chosen(value, choices))
  return { plan, row: (key: BeyondKey) => plan.rows.find(row => row.key === key), after: applyBeyondChanges(value, plan.changes) }
}

const reversed = (value: unknown): unknown => Array.isArray(value) ? value.map(reversed)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reversed(item)])) : value
function table(extra: Partial<Actor> = {}, fighting = false) {
  const dm: Member = { id: 'dm', name: 'DM', role: 'dm' }
  const mira: Member = { id: 'm', name: 'Mira', role: 'player' }
  const bram: Member = { id: 'b', name: 'Bram', role: 'player' }
  let room: Room = {
    id: 'r', name: 'R', invite: 'i', revision: 0, activeSceneId: 's', members: [dm, mira, bram], templates: [], rolls: [],
    actors: [{ ...sheet(), id: 'hero', ownerId: 'm', ...extra }],
    scenes: [{ id: 's', name: 'Hall', cell: 48, originX: 0, originY: 0, tokens: [{ id: 't1', actorId: 'hero', x: 0, y: 0, role: 'character' }] }]
  }
  const run = (who: Member, body: Record<string, unknown>) => {
    const output = applyCommand(room, who, { sceneId: 's', actorId: 'hero', ...body })
    // As PostgreSQL gives it back: another key order, no undefined.
    room = reversed(JSON.parse(JSON.stringify(room))) as Room
    return output
  }
  if (fighting) run(dm, { type: 'combat', participants: ['hero'] })
  return { dm, mira, bram, run, hero: () => room.actors[0], room: () => room }
}
const update = (actor: Actor, fields = page(), choices: Partial<Record<BeyondKey, boolean>> = {}) => {
  const plan = planBeyondUpdate(actor, readBeyondFields([fields]), chosen(actor, choices))
  return { type: 'beyondUpdate', changes: plan.changes, ...(plan.lowers ? { lowers: true } : {}) }
}

test('a D&D Beyond link is kept only as https dndbeyond.com/characters/<id>, without query or hash', () => {
  const kept = 'https://www.dndbeyond.com/characters/12345'
  for (const url of [kept, ' https://dndbeyond.com/characters/12345/?a=1#top ']) assert.equal(beyondLink(url), kept)
  for (const url of ['http://www.dndbeyond.com/characters/1', 'https://dndbeyond.com.evil.test/characters/1', 'https://evil.test/www.dndbeyond.com/characters/1',
    'https://user@www.dndbeyond.com/characters/1', 'https://www.dndbeyond.com:8443/characters/1', 'https://character-service.dndbeyond.com/characters/1',
    'https://www.dndbeyond.com/characters/1/builder', 'https://www.dndbeyond.com/characters/', 'https://www.dndbeyond.com/monsters/1',
    'javascript:alert(1)//www.dndbeyond.com/characters/1', '', undefined, 5]) assert.equal(beyondLink(url), undefined, String(url))
})

test('the owner and the DM set or clear the link; others cannot, a sheet save leaves it alone, and the library keeps it', () => {
  const { dm, mira, bram, run, hero, room } = table()
  const url = 'https://www.dndbeyond.com/characters/7'
  run(mira, { type: 'beyondLink', url: url + '?x=1' })
  assert.equal(hero().beyondUrl, url)
  assert.throws(() => run(bram, { type: 'beyondLink', url }), /เจ้าของชีต/)
  assert.throws(() => run(mira, { type: 'beyondLink', url: 'https://evil.test/characters/7' }), /ลิงก์หน้าตัวละคร/)
  run(mira, { type: 'sheet', sheet: { ...hero(), speed: 35, beyondUrl: 'https://www.dndbeyond.com/characters/8' } })
  assert.deepEqual([hero().beyondUrl, hero().speed], [url, 35])
  assert.equal(parseSheet(hero(), 'pc').beyondUrl, url)
  assert.ok(!JSON.stringify(snapshot(room(), bram)).includes('dndbeyond.com/characters'), 'another player is not sent the link')
  run(dm, { type: 'beyondLink', url: '' })
  assert.equal(hero().beyondUrl, undefined)
})

test('a PDF gives only what it says: missing, unreadable and guessed values are left for the player to check', () => {
  const gone = without('MaxHP', 'ProfBonus', 'Speed', 'STR')
  const { plan } = rowsOf(sheet(), { ...gone, AC: 'twelve' })
  for (const label of ['HP สูงสุด', 'Proficiency', 'ความเร็ว (ฟุต)', 'STR', 'AC']) assert.ok(plan.manual.includes(label), label)
  assert.ok(!plan.rows.some(row => ['maxHp', 'proficiency', 'speed', 'ac', 'ability:STR'].includes(row.key)))
  // A flying speed is not the walking one, a class line without a level is not a class, and a modifier is not a score.
  const odd = readBeyondFields([page({ Speed: '60 ft. (Flying)', 'CLASS  LEVEL': 'Cleric', DEX: '3', DEXmod: '-1' })])
  assert.deepEqual([odd.values.speed, odd.values.classLevel, odd.values['ability:DEX']], [undefined, undefined, undefined])
  assert.throws(() => readBeyondFields([{ Notes: 'a letter' }]), /ไม่พบข้อมูล/)
})

test('a synthetic PDF is read through its form fields, and an empty mark means untrained', async () => {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({ data: new Uint8Array(syntheticPdf([page(), { Notes: 'บันทึก' }])), verbosity: 0 })
  try {
    const pages = await extractBeyondFields(await task.promise)
    assert.equal(pages[1].Notes, 'บันทึก')
    assert.deepEqual(readBeyondFields(pages), readBeyondFields([page()]))
    assert.deepEqual(readBeyondFields(pages).values['skill:Stealth'], { bonus: 0, training: 0 })
  } finally { await task.destroy() }
})

test('zero is a value: +0 skills, AC 0 and 0 HP left are read or kept as they are', () => {
  const { plan, row, after } = rowsOf(sheet({ hp: 0, ac: 12, skillChecks: { Stealth: { ability: 'DEX', training: 1, adjustment: 0 } } }), page({ AC: '0' }))
  assert.deepEqual(row('skill:Stealth')?.to, { bonus: 0, training: 0, ability: 'DEX' })
  assert.deepEqual([row('ac')?.to, after.ac, after.hp, plan.lowers], [0, 0, 0, false])
  assert.equal(bonusForCheck(after, after.skillChecks!.Stealth!), 0)
})

test('an update changes only build values; everything the table keeps stays', () => {
  const { mira, run, hero } = table()
  const before = structuredClone(hero())
  run(mira, update(hero()))
  const now = hero()
  assert.deepEqual([now.classLevel, now.abilities.WIS, now.maxHp, now.speed], ['Cleric 6', 18, 45, 25])
  assert.equal(now.slots, 'L1 1/4, L2 3/3', 'nothing was spent at level 2, so the new slot comes ready')
  assert.equal(bonusForCheck(now, now.savingThrows!.WIS!), 7)
  assert.equal(now.savingThrows!.WIS!.adjustment, 0, 'the higher score is not counted twice')
  const built = new Set(['classLevel', 'abilities', 'maxHp', 'speed', 'slots', 'savingThrows', 'skillChecks'])
  for (const key of Object.keys(before) as (keyof Actor)[]) if (!built.has(key)) assert.deepEqual(now[key], before[key], key)
  assert.deepEqual(Object.keys(now).filter(key => !(key in before)), [])
})

test('multiclass lines are compared by class and level, and an unsafe slot count is never used', () => {
  assert.deepEqual(readClasses('Fighter 3 / Wizard 2'), [{ name: 'Fighter', level: 3 }, { name: 'Wizard', level: 2 }])
  assert.equal(readClasses('Fighter 15 / Wizard 6'), undefined)
  const multi = page({ 'CLASS  LEVEL': 'Fighter 3 / Wizard 2' })
  assert.equal(rowsOf(sheet({ classLevel: 'Wizard 2/Fighter 3' }), multi).row('classLevel'), undefined)
  assert.equal(rowsOf(sheet({ classLevel: 'Fighter 3' }), multi).after.classLevel, 'Fighter 3 / Wizard 2')
  // Pact Magic cannot be told apart in the PDF, free text cannot be counted, and an unread class may be a Warlock.
  const unsafe: [Sheet, Record<string, string>][] = [[sheet(), page({ 'CLASS  LEVEL': 'Cleric 5 / Warlock 1' })], [sheet({ pactSlots: 'L1 1/1' }), page()],
    [sheet({ slots: 'four small, two big' }), page()], [sheet(), without('CLASS  LEVEL')]]
  for (const [value, fields] of unsafe) {
    const { plan, after } = rowsOf(value, fields)
    assert.ok(!plan.rows.some(row => row.key.startsWith('slot:')))
    assert.ok(plan.manual.includes('ช่องเวทระดับ 1'))
    assert.equal(after.slots, value.slots)
  }
  const twice = rowsOf(sheet(), page({ spellHeader3: '2nd level', spellSlotHeader3: '2 Slots' }))
  assert.equal(twice.row('slot:2'), undefined, 'two counts for one level disagree')
  assert.ok(twice.plan.manual.includes('ช่องเวทระดับ 2'))
})

test('a sheet made from a PDF has slot maxima the tracker cannot count: an update makes them countable', () => {
  const created = parseBeyondFields([page()]).sheet
  assert.equal(created.slots, 'Lv1: 4 · Lv2: 3')
  assert.equal(rowsOf(created).after.slots, 'L1 4/4, L2 3/3')
})

test('a lower Max HP or slot maximum starts unticked with a warning, and clamps when it is chosen', () => {
  const low = page({ MaxHP: '15', spellSlotHeader1: '2 Slots' })
  const value = sheet({ slots: 'L1 0/4, L2 2/2' })
  const off = rowsOf(value, low)
  assert.deepEqual([off.row('maxHp')?.checked, off.row('slot:1')?.checked, off.plan.lowers], [false, false, false])
  assert.match(off.row('maxHp')!.warning!, /HP ปัจจุบัน 20/)
  assert.match(off.row('slot:1')!.warning!, /ใช้ไปแล้ว 4/)
  assert.deepEqual([off.after.maxHp, off.after.hp], [38, 20])
  const on = rowsOf(value, low, { maxHp: true, 'slot:1': true })
  assert.deepEqual([on.after.maxHp, on.after.hp, on.after.slots, on.plan.lowers], [15, 15, 'L1 0/2, L2 3/3', true])
  const fine = rowsOf(value, page({ MaxHP: '30' }))
  assert.deepEqual([fine.row('maxHp')?.checked, fine.after.hp], [true, 20], 'lower than before, but not below what is left')
})

test('automatic calculations: the class line feeds them, and what they decide is shown instead of overwritten', () => {
  const calculations: Sheet['calculations'] = { hp: { classes: [{ die: 8, levels: 5 }], bonus: 0 }, armor: { base: 14, dex: 'medium', shield: false, bonus: 0 }, spellAbility: 'WIS', initiativeBonus: 0 }
  const auto = parseSheet(sheet({ calculations }), 'pc')
  assert.deepEqual([auto.maxHp, auto.ac, auto.spellDC], [38, 14, 14])
  const { plan, row, after } = rowsOf(auto, page({ MaxHP: '47' }))
  assert.deepEqual(after.calculations!.hp, { classes: [{ die: 8, levels: 6 }], bonus: 2 }, 'level 6 gives 45; the PDF says 47')
  assert.equal(after.maxHp, 47)
  assert.match(row('maxHp')!.note!, /คำนวณ/)
  assert.deepEqual([row('ac')?.checked, after.ac], [false, 14], 'the PDF total has armor in it: only taken when asked for')
  assert.deepEqual(plan.recalculated.slice(0, 2), [{ label: 'Spell attack', from: 6, to: 7 }, { label: 'Spell DC', from: 14, to: 15 }])
  assert.equal(rowsOf(auto, page(), { ac: true }).after.ac, 18)
  assert.equal(parseSheet(after, 'pc').maxHp, 47, 'saving the sheet again works out the same numbers')
  // Max HP left unticked stays, whatever the class line says, and so it does on the next save.
  const held = rowsOf(auto, page({ MaxHP: '47' }), { maxHp: false })
  assert.deepEqual([held.row('maxHp')?.result, held.after.classLevel, held.after.maxHp, parseSheet(held.after, 'pc').maxHp], [undefined, 'Cleric 6', 38, 38])
  assert.match(held.row('maxHp')!.note!, /คงที่ 38/)
  // Proficiency follows the level: shown, never set by itself.
  const higher = rowsOf(auto, page({ 'CLASS  LEVEL': 'Cleric 9', ProfBonus: '+4' }), { proficiency: true })
  assert.deepEqual([higher.row('proficiency')?.locked, higher.row('proficiency')?.checked, higher.row('proficiency')?.result, higher.after.proficiency], [true, false, 4, 4])
  // The PDF agrees with the sheet now, but the new level would move Max HP off it: a row is there to hold it.
  assert.equal(rowsOf(auto, page({ MaxHP: '38' })).after.maxHp, 38)
  // Levels taken away do not cut HP left through the calculator.
  const less = rowsOf({ ...auto, hp: 38 }, page({ 'CLASS  LEVEL': 'Cleric 3', MaxHP: '24' }))
  assert.deepEqual([less.row('classLevel')?.checked, less.row('maxHp')?.checked, less.after.hp], [true, false, 38])
  // Multiclass: the first class keeps its full first Hit Die.
  const fighter = parseSheet(sheet({ classLevel: 'Fighter 3', calculations: { hp: { classes: [{ die: 10, levels: 3 }], bonus: 0 } } }), 'pc')
  assert.deepEqual(rowsOf(fighter, page({ 'CLASS  LEVEL': 'Wizard 2 / Fighter 3' })).after.calculations!.hp!.classes, [{ die: 10, levels: 3 }, { die: 6, levels: 2 }])
})

test('a kept save moves with a chosen ability score, and the preview says what it becomes', () => {
  const { row, after } = rowsOf(sheet(), page(), { 'save:WIS': false })
  assert.deepEqual(row('save:WIS')?.result, { bonus: 7, training: 1 })
  assert.equal(bonusForCheck(after, after.savingThrows!.WIS!), 7)
})

test('only whoever controls the sheet may update it, with fields and values the update knows', () => {
  const { dm, mira, bram, run, hero } = table()
  const body = update(hero())
  assert.throws(() => run(bram, body), /ไม่ได้ควบคุม/)
  for (const change of [{ key: 'hp', from: 20, to: 1 }, { key: 'tempHp', from: 5, to: 0 }, { key: '__proto__', from: 0, to: 0 }, { key: 'ability:WIS', from: 16, to: 99 },
    { key: 'maxHp', from: 38, to: 0 }, { key: 'save:WIS', from: null, to: { bonus: 1, training: 7 } }, { key: 'slot:1', from: 4, to: 0 }]) {
    assert.throws(() => run(mira, { type: 'beyondUpdate', changes: [change] }), (error: Error) => error instanceof Invalid, change.key)
  }
  assert.throws(() => run(mira, { type: 'beyondUpdate', changes: [{ key: 'save:WIS', from: null, to: { bonus: 1, training: 1 } }] }), /ถูกแก้ระหว่าง/)
  assert.equal(hero().classLevel, 'Cleric 5')
  run(dm, body)
  assert.equal(hero().classLevel, 'Cleric 6')
})

test('damage, slots and items used while the preview was open stay; a field someone changed asks again', () => {
  const { dm, mira, run, hero } = table()
  const body = update(hero())
  run(dm, { type: 'adjustHp', amount: 7, mode: 'damage' })
  run(mira, { type: 'slots', slots: 'L1 0/4, L2 1/2' })
  run(mira, { type: 'inventoryRemove', itemId: 'rope' })
  assert.deepEqual([hero().hp, hero().tempHp], [18, 0])
  run(mira, body)
  assert.deepEqual([hero().hp, hero().tempHp, hero().slots, hero().inventory, hero().maxHp], [18, 0, 'L1 0/4, L2 2/3', [], 45])
  const next = update(hero(), page({ Speed: '40 ft. (Walking)' }))
  run(dm, { type: 'sheet', sheet: { ...hero(), speed: 10 } })
  assert.throws(() => run(mira, next), /ความเร็ว.*ถูกแก้ระหว่าง/)
  assert.equal(hero().speed, 10)
})

test('HP healed above a chosen lower maximum while the preview was open is not cut without a warning', () => {
  const { dm, mira, run, hero } = table()
  const body = update(hero(), page({ MaxHP: '30' }))
  run(dm, { type: 'sheet', sheet: { ...hero(), hp: 38 } })
  assert.throws(() => run(mira, body), /ตรวจคำเตือน/)
  assert.deepEqual([hero().hp, hero().maxHp], [38, 38])
  run(mira, update(hero(), page({ MaxHP: '30' }), { maxHp: true }))
  assert.deepEqual([hero().hp, hero().maxHp], [30, 30])
})

test('in a fight a player may update, but a cut to HP left is still for the DM to make', () => {
  const { dm, mira, run, hero, room } = table({}, true)
  assert.ok(room().scenes[0].combat)
  run(mira, update(hero()))
  assert.equal(hero().maxHp, 45)
  const cut = update(hero(), page({ MaxHP: '12' }), { maxHp: true })
  assert.throws(() => run(mira, cut), /ให้ DM แก้ HP/)
  run(dm, cut)
  assert.deepEqual([hero().hp, hero().maxHp], [12, 12])
})

test('sending an update twice changes nothing more, and one undo restores the whole sheet', () => {
  for (const extra of [{}, { calculations: { hp: { classes: [{ die: 8 as const, levels: 5 }], bonus: 0 } } }]) {
    const { mira, run, hero, room } = table(extra)
    const before = structuredClone(hero())
    const body = update(hero(), page({ MaxHP: '47' }))
    run(mira, body)
    const once = structuredClone(hero())
    assert.equal(once.maxHp, 47)
    run(mira, body)
    assert.deepEqual(hero(), once)
    assert.equal(room().undoSteps?.m.length, 1)
    assert.match((run(mira, { type: 'undo' }) as { notice: string }).notice, /PDF/)
    assert.deepEqual(hero(), before)
    run(mira, { type: 'redo' })
    assert.deepEqual(hero(), once)
  }
})

test('spent slots stay spent when a maximum is lowered and raised again, until a rest or a hand edit', () => {
  const cap = (max: number) => page({ spellSlotHeader1: max + ' Slots' })
  const lowered = () => {
    const seats = table({ slots: 'L1 0/4, L2 2/2' })
    seats.run(seats.mira, update(seats.hero(), cap(2), { 'slot:1': true }))
    assert.equal(seats.hero().slots, 'L1 0/2, L2 3/3')
    return seats
  }
  const { mira, run, hero } = lowered()
  const body = update(hero(), cap(3), { 'slot:1': true })
  run(mira, body)
  run(mira, body)
  assert.equal(hero().slots, 'L1 0/3, L2 3/3', 'sent twice, counted once')
  // Spending another level, and an unrelated sheet save, do not forget it.
  run(mira, { type: 'slots', slots: 'L1 0/3, L2 2/3' })
  run(mira, { type: 'sheet', sheet: { ...hero(), speed: 35 } })
  run(mira, update(hero(), cap(4)))
  assert.equal(hero().slots, 'L1 0/4, L2 2/3')
  assert.equal(hero().slotsOver, undefined)
  assert.equal(rowsOf(sheet({ slots: 'L1 0/3, L2 2/2' })).after.slots, 'L1 1/4, L2 3/3', 'a level-up gives its new slot')

  const rested = lowered()
  rested.run(rested.mira, { type: 'rest', kind: 'long', actorIds: ['hero'] })
  const refilled = lowered()
  refilled.run(refilled.mira, { type: 'slots', slots: 'L1 2/2, L2 3/3' })
  const typed = lowered()
  typed.run(typed.mira, { type: 'sheet', sheet: { ...typed.hero(), slots: 'L1 2/2, L2 3/3' } })
  for (const seats of [rested, refilled, typed]) {
    seats.run(seats.mira, update(seats.hero(), cap(4)))
    assert.equal(seats.hero().slots, 'L1 4/4, L2 3/3')
  }
  // The table's own level-up counts them too.
  const again = lowered()
  const base = parseSheet({ ...again.hero(), calculations: { hp: { classes: [{ die: 8, levels: 6 }], bonus: 0 } } }, 'pc')
  again.run(again.mira, { type: 'sheet', sheet: levelUp(base, 'Cleric', { mode: 'fixed' }).sheet })
  assert.match(again.hero().slots, /^L1 0\/4/)
})

test('an unticked Max HP holds HP on a calculated sheet, whatever else is ticked', () => {
  const calculations: Sheet['calculations'] = { hp: { classes: [{ die: 8, levels: 5 }], bonus: 0 } }
  const { mira, run, hero } = table({ calculations, hp: 38 })
  const fields = page({ CON: '8', MaxHP: '30', 'CLASS  LEVEL': 'Cleric 4' })
  const { plan, row } = rowsOf(hero(), fields)
  assert.deepEqual([row('ability:CON')?.checked, row('ability:CON')?.warning, row('maxHp')?.checked, plan.hp, plan.lowers], [true, undefined, false, undefined, false])
  run(mira, update(hero(), fields))
  assert.deepEqual([hero().hp, hero().maxHp, hero().abilities.CON, hero().classLevel], [38, 38, 8, 'Cleric 4'])
  assert.equal(parseSheet(hero(), 'pc').maxHp, 38)
  // Without a Max HP in the PDF it is held as well.
  const { MaxHP: _gone, ...missing } = fields
  assert.equal(rowsOf(hero(), missing).after.maxHp, 38)
})

test('a large negative HP or AC bonus is worked out from the sum before its floor, ticked or not', () => {
  const calculations: Sheet['calculations'] = { hp: { classes: [{ die: 8, levels: 5 }], bonus: -30 } }
  const { mira, run, hero } = table({ calculations, hp: 8, maxHp: 8 })
  const fields = page({ CON: '8', MaxHP: '6', 'CLASS  LEVEL': 'Cleric 5' })
  // Unticked: 23 from the levels at CON 8, so -15 keeps 8.
  const held = rowsOf(hero(), fields)
  assert.deepEqual([held.row('maxHp')?.checked, held.plan.hp, held.after.hp, held.after.maxHp, held.after.calculations?.hp?.bonus], [false, undefined, 8, 8, -15])
  assert.match(held.row('maxHp')!.note!, /คงที่ 8 /)
  run(mira, update(hero(), fields))
  assert.deepEqual([hero().hp, hero().maxHp, hero().abilities.CON, parseSheet(hero(), 'pc').maxHp], [8, 8, 8, 8])
  // Ticked: the PDF's value exactly, up or down, and the preview says the same.
  for (const [max, bonus, hp] of [[12, -11, 8], [6, -17, 6]] as const) {
    const start = parseSheet(sheet({ calculations, hp: 8, maxHp: 8 }), 'pc')
    const { row, plan, after } = rowsOf(start, page({ CON: '8', MaxHP: String(max), 'CLASS  LEVEL': 'Cleric 5' }), { maxHp: true })
    assert.deepEqual([row('maxHp')?.to, row('maxHp')?.result, after.maxHp, after.hp, after.calculations?.hp?.bonus], [max, undefined, max, hp, bonus])
    assert.deepEqual(plan.hp, hp < 8 ? { from: 8, to: hp } : undefined)
    assert.equal(parseSheet(after, 'pc').maxHp, max)
  }
  const cursed = parseSheet(sheet({ calculations: { armor: { base: 10, dex: 'full', shield: false, bonus: -30 } } }), 'pc')
  assert.equal(cursed.ac, 0)
  assert.equal(rowsOf(cursed, page({ AC: '12' }), { ac: true }).after.ac, 12)
})

test('numbers that follow a ticked field by the sheet’s own rules are named in the preview', () => {
  const auto = parseSheet(sheet({ calculations: { armor: { base: 11, dex: 'full', shield: false, bonus: 0 } } }), 'pc')
  const { plan, row } = rowsOf(auto, page({ DEX: '14', AC: '18' }))
  assert.deepEqual([row('ac')?.checked, row('ac')?.result], [false, 13])
  const { AC: _gone, ...missing } = page({ DEX: '14' })
  const quiet = rowsOf(auto, missing).plan.recalculated.map(entry => entry.label)
  for (const label of ['AC', 'DEX save', 'Acrobatics']) assert.ok(quiet.includes(label), label)
  assert.ok(!plan.recalculated.some(entry => entry.label === 'AC'), 'a field with its own row says it there')
})

test('a field someone changes while the preview is open is unticked and says so; the others keep their ticks', () => {
  const opened = sheet()
  const read = readBeyondFields([page()])
  const first = planBeyondUpdate(opened, read, {}, opened)
  const speed = first.rows.find(row => row.key === 'speed')!
  const now = { ...opened, speed: 35, hp: 11 }
  for (const choices of [{}, { speed: chooseBeyond(speed, true) }]) {
    const plan = planBeyondUpdate(now, read, choices, opened)
    const row = plan.rows.find(item => item.key === 'speed')!
    assert.deepEqual([row.checked, row.from, row.to, row.edited], [false, 35, 25, 30])
    assert.deepEqual(plan.rows.filter(item => item.key !== 'speed'), first.rows.filter(item => item.key !== 'speed'))
    // Ticked again on the new value, it goes through.
    const again = planBeyondUpdate(now, read, { speed: chooseBeyond(row, true) }, opened)
    assert.deepEqual(again.changes.find(change => change.key === 'speed'), { key: 'speed', from: 35, to: 25 })
    assert.equal(again.rows.find(item => item.key === 'speed')!.edited, undefined)
  }
  // A tick made before its warning appeared does not cut HP healed since.
  const low = readBeyondFields([page({ MaxHP: '30' })])
  const maxHp = planBeyondUpdate(opened, low, {}, opened).rows.find(row => row.key === 'maxHp')!
  const healed = planBeyondUpdate({ ...opened, hp: 38 }, low, { maxHp: chooseBeyond(maxHp, true) }, opened)
  assert.deepEqual([healed.rows.find(row => row.key === 'maxHp')!.checked, healed.lowers], [false, false])
})

test('over HTTP: an update read against an older room lands on the latest one, and a resend answers from its receipt', { timeout: 30000 }, async t => {
  const db = new PGlite()
  const database = {
    query: db.query.bind(db),
    transaction: <T>(work: (query: typeof db.query) => Promise<T>) => db.transaction(transaction => work(transaction.query.bind(transaction)))
  }
  await migrate(database)
  const assets = await mkdtemp(join(tmpdir(), 'beholder-'))
  const app = await createApp(database, assets)
  t.after(async () => {
    await new Promise<void>(done => app.close(() => done()))
    await db.close()
    await rm(assets, { recursive: true, force: true })
  })
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  const address = app.address()
  assert(address && typeof address === 'object')
  const base = 'http://127.0.0.1:' + address.port
  const post = (body: object, cookie = '') => ({ method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body) })
  const opened = await fetch(base + '/api/rooms', post({ member: 'DM', name: 'Update' }))
  const cookie = opened.headers.get('set-cookie')!.split(';')[0]
  const path = base + '/api/rooms/' + (await opened.json() as Snapshot).id
  const state = async () => (await fetch(path, { headers: { Cookie: cookie } })).json() as Promise<Snapshot>
  const send = async (body: object) => fetch(path + '/commands', post({ commandId: randomUUID(), ...body }, cookie))
  const run = async (body: object) => { const reply = await send({ ...body, revision: (await state()).revision }); assert.equal(reply.status, 200, await reply.text()) }
  await run({ type: 'sheet', kind: 'pc', sheet: sheet() })
  const [actor] = (await state()).actors
  const body = { ...update(actor), actorId: actor.id, commandId: randomUUID() }
  await run({ type: 'sheet', actorId: actor.id, sheet: { ...sheet(), hp: 11 } })
  assert.deepEqual([(await send(body)).status, (await send(body)).status], [200, 200])
  const after = await state()
  assert.deepEqual([after.actors[0].hp, after.actors[0].maxHp, after.actors[0].classLevel], [11, 45, 'Cleric 6'])
  const stale = await send({ ...update({ ...actor, speed: 60 }, page({ Speed: '40 ft.' })), actorId: actor.id })
  assert.equal(stale.status, 409)
  assert.equal((await state()).revision, after.revision)
})
