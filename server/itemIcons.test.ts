import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { itemIconNames, itemLook } from '../shared/itemIcons.ts'
import { isInventoryArt, itemIcon } from '../shared/catalogArt.ts'
import { catalogItems, inventoryFromCatalog, magicFromBase } from '../shared/itemCatalog.ts'

const catalog = catalogItems(JSON.parse(readFileSync(new URL('../public/data/srd-items.json', import.meta.url), 'utf8')))
const sprite = readFileSync(new URL('../src/features/items/item-icons.svg', import.meta.url), 'utf8')
const drawn = new Set([...sprite.matchAll(/<symbol id="([^"]+)"/g)].map(match => match[1]))
const entry = (id: string) => catalog.find(item => item.id === 'srd-5.2.1:' + id)!

test('every icon an item can ask for is drawn, and every drawn icon is used', () => {
  assert.deepEqual([...itemIconNames].filter(name => !drawn.has(name)), [])
  assert.deepEqual([...drawn].filter(name => !itemIconNames.has(name)), [])
})

test('every SRD item has an icon of its own kind, never the fallback', () => {
  const pouches = ['equipment:pouch', 'equipment:component-pouch', 'magic:bag-of-beans'].map(id => 'srd-5.2.1:' + id)
  const missing = catalog.filter(item => itemLook({ name: item.name, ref: item.id }).icon === 'pouch' && !pouches.includes(item.id))
  assert.deepEqual(missing.map(item => item.id), [])
})

test('every plain weapon and armor is drawn as itself', () => {
  const plain = catalog.filter(item => item.kind === 'equipment' && ['weapon', 'armor', 'shield'].includes(item.category))
  assert.ok(plain.length > 45)
  for (const item of plain) assert.equal(itemLook({ name: item.name, ref: item.id }).icon, item.id.split(':').at(-1))
})

test('items get their icon from the catalog id, the base item, or what is known of a hand-made one', () => {
  const plusOne = magicFromBase(inventoryFromCatalog(entry('magic:weapon-1-2-or-3')), entry('equipment:rapier'), 1)
  assert.deepEqual([itemLook(plusOne).icon, itemLook(plusOne).magic], ['rapier', true])
  assert.equal(itemLook(inventoryFromCatalog(entry('equipment:torch'))).magic, false)
  assert.equal(itemLook({ name: 'Longsword' }).icon, 'longsword')
  assert.equal(itemLook({ name: 'จดหมาย', note: '' }).icon, 'scroll')
  assert.equal(itemLook({ name: 'กุญแจผี', tool: 'thievesTools' }).icon, 'thieves-tools')
  assert.equal(itemLook({ name: 'ของแปลก' }).icon, 'pouch')
  // Object property names are not icons.
  assert.equal(itemLook({ name: 'constructor', category: 'toString' }).icon, 'pouch')
})

test('pictures saved from the old catalog are recognised, uploads are not', () => {
  assert.equal(isInventoryArt(itemIcon('srd-5.2.1:equipment:torch')!), true)
  assert.equal(isInventoryArt('data:image/webp;base64,AAAA'), false)
})

test('the icon file holds only shapes', () => {
  assert.doesNotMatch(sprite, /<script|<image|<foreignObject|\bon\w+=|href=|url\(/i)
})
