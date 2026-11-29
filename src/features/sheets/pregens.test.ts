import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { catalogItems } from '../../../shared/itemCatalog.ts'
import { catalogSpells, spellLimits } from '../../../shared/spells.ts'
import { characterLevel } from '../../../shared/progression.ts'
import { buildPregen, pregens, spellId } from './pregens.ts'

const items = catalogItems(JSON.parse(readFileSync(new URL('../../../public/data/srd-items.json', import.meta.url), 'utf8')))
const spells = catalogSpells(JSON.parse(readFileSync(new URL('../../../public/data/srd-spells.json', import.meta.url), 'utf8')))

test('one ready-made character per SRD class; their gear and spells are all in the SRD, and on the class list', () => {
  assert.deepEqual(pregens.map(pregen => pregen.className).sort(),
    ['Barbarian', 'Bard', 'Cleric', 'Druid', 'Fighter', 'Monk', 'Paladin', 'Ranger', 'Rogue', 'Sorcerer', 'Warlock', 'Wizard'])
  const ids = new Set(items.map(item => item.id))
  for (const pregen of pregens) {
    for (const gear of pregen.gear) assert.ok(ids.has(gear), pregen.name + ': ' + gear)
    for (const name of [...pregen.cantrips ?? [], ...pregen.spells ?? []]) {
      const spell = spells.find(entry => entry.id === spellId(name))
      assert.ok(spell, pregen.name + ': ' + name + ' is in the SRD')
      assert.ok(spell.classes.includes(pregen.className), pregen.name + ': ' + name + ' is a ' + pregen.className + ' spell')
    }
  }
})

test('every pregen builds at levels 1 to 5: HP grows, subclass at 3, +2 main ability at 4, spells fit the class table', () => {
  for (const pregen of pregens) {
    let maxHp = 0
    for (let level = 1; level <= 5; level++) {
      const sheet = buildPregen(pregen, level, items, spells)
      assert.equal(characterLevel(sheet), level, pregen.name + ' level')
      assert.ok(sheet.maxHp > maxHp && sheet.hp === sheet.maxHp, pregen.name + ' HP at ' + level)
      maxHp = sheet.maxHp
      if (level >= 3) assert.ok(sheet.subclass, pregen.name + ' subclass at 3')
      assert.ok(sheet.inventory!.length >= 2, pregen.name + ' has gear')
      const limits = spellLimits(sheet.classLevel)
      if (limits) {
        const prepared = sheet.spellbook!.filter(entry => entry.prepared).length
        const cantrips = sheet.spellbook!.filter(entry => !entry.prepared).length
        assert.ok(prepared <= limits.prepared && cantrips <= limits.cantrips, pregen.name + ' within the table at ' + level)
        assert.ok(prepared >= Math.min(limits.prepared, 2), pregen.name + ' has spells prepared at ' + level)
      }
    }
  }
  const wizard = buildPregen(pregens.find(pregen => pregen.className === 'Wizard')!, 5, items, spells)
  assert.ok(wizard.spellbook!.some(entry => entry.id === spellId('Fireball')), 'a level 5 wizard has 3rd-level spells')
  assert.equal(buildPregen(pregens.find(pregen => pregen.className === 'Wizard')!, 4, items, spells).abilities.INT, 15 + 2 + 2)
  const monk = buildPregen(pregens.find(pregen => pregen.className === 'Monk')!, 1, items, spells)
  assert.equal(monk.ac, 10 + Math.floor((monk.abilities.DEX - 10) / 2) + Math.floor((monk.abilities.WIS - 10) / 2), 'Unarmored Defense')
})
