import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blankSheet, objectDefinition } from '../shared/model.ts'
import type { Actor, Member, Room, Scene, SceneObject } from '../shared/model.ts'
import { applyCommand, copyBoardSelection, snapshot } from './commands.ts'
import { structureCover } from './cover.ts'
import { areaContains, areaOutline } from '../shared/area.ts'

function table() {
  const dm: Member = { id: 'dm', name: 'DM', role: 'dm' }
  const player: Member = { id: 'p1', name: 'Player', role: 'player' }
  const actor: Actor = { ...blankSheet(), id: 'scout', ownerId: player.id, name: 'Scout' }
  const companion: Actor = { ...blankSheet(), id: 'mage', ownerId: player.id, name: 'Mage' }
  const enemy: Actor = { ...blankSheet('monster'), id: 'goblin', ownerId: dm.id, name: 'Guard' }
  const scene: Scene = { id: 'board', name: 'Board', cell: 48, originX: 0, originY: 0, tokens: [
    { id: 't1', actorId: actor.id, x: 0, y: 0 },
    { id: 't2', actorId: companion.id, x: 0, y: 1 },
    { id: 't3', actorId: enemy.id, x: 2, y: 0 }
  ] }
  const room: Room = {
    id: 'test', name: 'Test', invite: 'invite', revision: 0, activeSceneId: scene.id,
    members: [dm, player], scenes: [scene], actors: [actor, companion, enemy], templates: [], rolls: []
  }
  return { dm, player, actor, scene, room }
}

test('board clipboard respects ownership and visibility, and pastes independent ownerless pieces', () => {
  const { dm, player, scene, room } = table()
  const companion = room.actors[1]
  companion.hp = 4
  companion.inventory = [{ id: 'coin', name: 'Coin', description: '' }]
  companion.effects = [{ id: 'public', condition: 'Poisoned' }, { id: 'private', condition: 'Blinded', hidden: true }]
  applyCommand(room, dm, { type: 'importObject', sceneId: scene.id, x: 3, y: 4,
    kind: 'container', name: 'Chest', items: ['Gem'], locked: true, lockDc: 12 })
  const chest = scene.objects![0]
  const select = { sceneId: scene.id, tokenIds: ['t1', 't2', 't3'], objectIds: [chest.id] }
  assert.equal(copyBoardSelection(room, dm, select).skipped, 2)
  assert.equal(copyBoardSelection(room, player, select).skipped, 3)
  assert.throws(() => applyCommand(room, dm, { type: 'boardCopySharing', sceneId: scene.id, tokenId: 't2', shared: true }), /ตั้งสิทธิ์/)
  applyCommand(room, player, { type: 'boardCopySharing', sceneId: scene.id, tokenId: 't2', shared: true })
  applyCommand(room, dm, { type: 'boardCopySharing', sceneId: scene.id, objectId: chest.id, shared: true })
  const playerCopy = copyBoardSelection(room, player, select)
  assert.equal(playerCopy.skipped, 2)
  const playerChest = playerCopy.pieces[1]
  assert('object' in playerChest && playerChest.object.kind === 'container')
  assert.deepEqual(playerChest.object.items, [])
  assert.equal(playerChest.object.lock?.locked, true)
  const fullCopy = copyBoardSelection(room, dm, select)
  assert.equal(fullCopy.skipped, 1)
  const other = table()
  const paste = { type: 'pasteBoard', sceneId: other.scene.id, x: 10, y: 12 }
  assert.throws(() => applyCommand(other.room, other.player, paste, fullCopy.pieces), /ให้ DM/)
  assert.equal(other.scene.tokens.length, 3)
  applyCommand(other.room, other.dm, paste, fullCopy.pieces)
  const [tempCompanion, tempEnemy] = other.scene.tokens.slice(-2)
  assert.deepEqual([tempCompanion.x, tempCompanion.y, tempEnemy.x, tempEnemy.y], [10, 13, 12, 12])
  assert.equal(tempCompanion.role, 'companion')
  const cloned = other.room.actors.find(actor => actor.id === tempCompanion.actorId)!
  assert.equal(cloned.ownerId, '')
  assert.equal(cloned.temp, true)
  assert.equal(cloned.hp, 4)
  assert.notEqual(cloned.inventory![0].id, 'coin')
  const tempChest = other.scene.objects![0]
  assert(tempChest.kind === 'container' && chest.kind === 'container')
  assert.equal(tempChest.temp, true)
  assert.equal(tempChest.ownerId, undefined)
  assert.notEqual(tempChest.items[0].id, chest.items[0].id)
  assert.equal(copyBoardSelection(other.room, other.player, {
    sceneId: other.scene.id, tokenIds: [tempCompanion.id], objectIds: [tempChest.id]
  }).pieces.length, 2)
  // 0.27: the DM pasted it, so it is the DM's to run: the player gets no sheet and cannot move it.
  assert.equal(cloned.placedBy, other.dm.id)
  assert.ok(snapshot(other.room, other.dm).actors.find(actor => actor.id === cloned.id)?.effects?.length)
  assert.equal(snapshot(other.room, other.player).actors.find(actor => actor.id === cloned.id), undefined)
  assert.throws(() => applyCommand(other.room, other.player, { type: 'move', sceneId: other.scene.id, tokenId: tempCompanion.id, x: 9, y: 9 }), /ควบคุม/)
  applyCommand(other.room, other.dm, { type: 'move', sceneId: other.scene.id, tokenId: tempCompanion.id, x: 9, y: 9 })
  assert.equal(tempCompanion.x, 9)
  assert.throws(() => applyCommand(other.room, other.player, { type: 'removeToken', sceneId: other.scene.id, tokenId: tempCompanion.id }), /DM/)
})

test('scene copies preserve the layout with independent monsters and objects and deleting the live scene advances the table', () => {
  const { dm, player, scene, room } = table()
  scene.map = { id: 'map', mime: 'image/png' }
  scene.combat = { round: 2, turn: 0, order: [{ actorId: 'goblin', initiative: 12 }] }
  applyCommand(room, dm, { type: 'importObject', sceneId: scene.id, x: 3, y: 4, kind: 'container',
    name: 'Chest', locked: true, lockDc: 12, items: ['Gem'] })
  assert.throws(() => applyCommand(room, player, { type: 'copyScene', sceneId: scene.id, name: 'Copy' }), /DM/)
  const receipt = applyCommand(room, dm, { type: 'copyScene', sceneId: scene.id, name: 'Copy' })
  assert('sceneId' in receipt && receipt.sceneId)
  const sceneId = receipt.sceneId
  const copy = room.scenes[1]
  assert.equal(copy.id, sceneId)
  assert.equal(room.activeSceneId, scene.id)
  assert.deepEqual(copy.map, scene.map)
  assert.equal(copy.combat, undefined)
  assert.equal(copy.tokens[0].actorId, scene.tokens[0].actorId)
  assert.notEqual(copy.tokens[2].actorId, scene.tokens[2].actorId)
  const original = scene.objects![0]
  const duplicate = copy.objects![0]
  assert(original.kind === 'container' && duplicate.kind === 'container')
  assert.notEqual(duplicate.id, original.id)
  assert.notEqual(duplicate.items[0].id, original.items[0].id)
  duplicate.items.pop()
  assert.equal(original.items.length, 1)

  assert.throws(() => applyCommand(room, player, { type: 'moveScene', sceneId, offset: -1 }), /DM/)
  assert.throws(() => applyCommand(room, player, { type: 'deleteScene', sceneId }), /DM/)
  applyCommand(room, dm, { type: 'moveScene', sceneId, offset: -1 })
  assert.deepEqual(room.scenes.map(scene => scene.id), [sceneId, scene.id])
  assert.equal(snapshot(room, player).scenes[0].id, scene.id)
  applyCommand(room, dm, { type: 'deleteScene', sceneId: scene.id })
  assert.equal(snapshot(room, player).scenes[0].id, sceneId)
  applyCommand(room, dm, { type: 'deleteScene', sceneId })
  assert.equal(room.activeSceneId, undefined)
  assert.equal(room.actors.length, 4)
})

test('group movement keeps relative positions and authorization is all-or-nothing', () => {
  const { player, scene, room } = table()
  const move = { type: 'moveTokens', sceneId: scene.id, dx: 1, dy: 0 }
  assert.throws(() => applyCommand(room, player, { ...move, tokenIds: ['t1', 't3'] }), /ไม่ได้ควบคุม/)
  assert.deepEqual(scene.tokens.map(token => token.x), [0, 0, 2])
  applyCommand(room, player, { ...move, tokenIds: ['t1', 't2'] })
  assert.deepEqual(scene.tokens.map(token => [token.x, token.y]), [[1, 0], [1, 1], [2, 0]])
})

test('players place one main and multiple companions and arrow steps target only the main token', () => {
  const { dm, player, scene, room } = table()
  const { tokens } = snapshot(room, player).scenes[0]
  assert.deepEqual(tokens.map(token => token.role), ['character', 'companion', undefined])
  const place = { type: 'place', sceneId: scene.id, x: 4, y: 5, sheet: { ...blankSheet(), name: 'Hawk' } }
  assert.throws(() => applyCommand(room, player, { ...place, sheet: undefined, actorId: 'goblin' }), /ไม่ได้ควบคุม/)
  assert.throws(() => applyCommand(room, player, { ...place, role: 'character' }), /มี Character Token/)
  assert.equal(room.actors.length, 3)
  applyCommand(room, player, { ...place, role: 'companion' })
  applyCommand(room, player, { ...place, y: 6, role: 'companion' })
  assert.equal(scene.tokens.filter(token => token.role === 'companion').length, 3)
  assert.equal(new Set(scene.tokens.map(token => token.actorId)).size, 5)
  assert.equal(room.actors.at(-1)?.ownerId, player.id)

  scene.combat = { turn: 0, round: 1, order: [{ actorId: 'goblin', initiative: 20 }, { actorId: 'scout', initiative: 10 }] }
  const step = { type: 'stepCharacter', sceneId: scene.id, dx: 1, dy: 0 }
  assert.throws(() => applyCommand(room, player, { ...step, tokenId: 't2' }), /Character Token/)
  assert.throws(() => applyCommand(room, player, { ...step, tokenId: 't1', dy: 1 }), /หนึ่งช่อง/)
  applyCommand(room, player, { ...step, tokenId: 't1' })
  assert.equal(scene.tokens[0].x, 1)
  applyCommand(room, player, { type: 'tokenRole', sceneId: scene.id, tokenId: 't2', role: 'character' })
  assert.deepEqual(scene.tokens.slice(0, 2).map(token => token.role), ['companion', 'character'])
  assert.throws(() => applyCommand(room, player, { ...step, tokenId: 't1' }), /Character Token/)
  applyCommand(room, player, { ...step, tokenId: 't2' })
  assert.equal(scene.tokens[1].x, 1)

  applyCommand(room, dm, { type: 'scene', name: 'Next', cell: 48, originX: 0, originY: 0 })
  const next = room.scenes.at(-1)!
  assert.throws(() => applyCommand(room, player, { ...place, sceneId: next.id }), /ฉากเปลี่ยน/)
  applyCommand(room, dm, { type: 'activate', sceneId: next.id })
  applyCommand(room, player, { ...place, sceneId: next.id, role: 'character' })
  assert.equal(next.tokens[0].role, 'character')
})

test('containers conceal closed contents and transfer items without duplication', () => {
  const { dm, player, actor, scene, room } = table()
  const input = { type: 'importObject', sceneId: scene.id, x: 1, y: 0 }
  applyCommand(room, dm, { ...input, kind: 'container', name: 'Chest', items: ['Potion'] })
  const chest = scene.objects![0]
  assert.equal(chest.kind, 'container')
  if (chest.kind !== 'container') throw Error('Expected a container')
  const playerChest = snapshot(room, player).scenes[0].objects![0]
  assert.equal(playerChest.kind === 'container' && playerChest.items.length, 0)
  const interact = { sceneId: scene.id, objectId: chest.id, actorId: actor.id }
  const itemId = chest.items[0].id
  assert.throws(() => applyCommand(room, player, { ...interact, itemId, type: 'takeItem' }))
  applyCommand(room, player, { ...interact, type: 'openObject' })
  applyCommand(room, player, { ...interact, itemId, type: 'takeItem' })
  assert.deepEqual(actor.inventory?.map(item => item.name), ['Potion'])
  assert.equal(chest.items.length, 0)
  applyCommand(room, player, { ...interact, itemId, type: 'storeItem' })
  assert.equal(chest.items.length, 1)
  assert.equal(actor.inventory?.length, 0)
  applyCommand(room, dm, { ...input, kind: 'item', name: 'Key' })
  const key = scene.objects![1]
  applyCommand(room, player, { ...interact, objectId: key.id, type: 'takeItem' })
  assert.equal(actor.inventory?.[0].name, 'Key')
  assert.equal(scene.objects?.some(object => object.id === key.id), false)
})

test('structures block attacks across their footprint until destroyed', () => {
  const { player, dm, scene, room } = table()
  applyCommand(room, dm, {
    type: 'importObject', sceneId: scene.id, kind: 'structure', name: 'Wall',
    x: 1, y: 0, hp: 8, ac: 10, cover: 99
  })
  const wall = scene.objects![0] as Extract<SceneObject, { kind: 'structure' }>
  const attack = { type: 'sheetRoll', rollType: 'attack', sceneId: scene.id, actorId: 'scout', targetId: 'goblin' }
  assert.throws(() => applyCommand(room, player, attack), /ที่กำบังเต็ม/)
  assert.equal(structureCover([{ ...wall, cover: 5 }], { x: .5, y: .5 }, { x: 2.5, y: .5 }), 5)
  assert.equal(structureCover([wall], { x: .5, y: 2.5 }, { x: 2.5, y: 2.5 }), 0)
  applyCommand(room, dm, { type: 'damageObject', sceneId: scene.id, objectId: wall.id, amount: 8 })
  assert.equal(wall.hp, 0)
  applyCommand(room, player, attack)
  assert.ok(room.rolls.length)
})

test('demo creates three separate monsters, and private DM rolls stay with their author', () => {
  const { dm, player, room } = table()
  applyCommand(room, dm, { type: 'demoEncounter' })
  assert.equal(room.scenes[1].tokens.length, 3)
  assert.equal(new Set(room.scenes[1].tokens.map(token => token.actorId)).size, 3)
  applyCommand(room, dm, { type: 'roll', formula: '1d4', privateRoll: true })
  applyCommand(room, player, { type: 'roll', formula: '1d4', privateRoll: true })
  assert.equal(snapshot(room, player).rolls.length, 1)
  assert.equal(snapshot(room, dm).rolls.length, 2)
})

test('DM advances past dead combatants while dying characters still get a turn', () => {
  const { dm, scene, room } = table()
  room.actors[2].life = 'dead'
  room.actors[1].life = 'dying'
  scene.combat = { turn: 0, round: 1, order: [
    { actorId: 'scout', initiative: 15 },
    { actorId: 'goblin', initiative: 12 },
    { actorId: 'mage', initiative: 9 }
  ] }
  applyCommand(room, dm, { type: 'next', sceneId: scene.id })
  assert.equal(scene.combat.turn, 2)
  applyCommand(room, dm, { type: 'next', sceneId: scene.id })
  assert.deepEqual([scene.combat.turn, scene.combat.round], [0, 2])
})

test('pending damage persists outside the recent roll window and stays in its scene', () => {
  const { dm, player, scene, room } = table()
  const roll = { id: 'pending', sceneId: scene.id, sourceId: 'goblin', targetId: 'scout',
    name: dm.name, label: 'Damage', formula: '1d6', faces: [4], modifier: 0, total: 4, applied: false }
  room.rolls.push(roll)
  for (let i = 0; i < 41; i++) applyCommand(room, player, { type: 'roll', formula: '1d4' })
  assert.equal(snapshot(room, dm).rolls.some(entry => entry.id === roll.id), false)
  assert.deepEqual(snapshot(room, dm).combatQueue?.map(entry => entry.id), [roll.id])
  applyCommand(room, dm, { type: 'scene', name: 'Other', cell: 48, originX: 0, originY: 0 })
  const other = room.scenes[1]
  other.tokens.push({ ...scene.tokens[0], id: 'other' })
  const useDamage = { type: 'damage', actorId: 'scout', rollId: roll.id, amount: 4 }
  applyCommand(room, dm, { type: 'activate', sceneId: other.id })
  assert.deepEqual(snapshot(room, dm).combatQueue, [])
  assert.throws(() => applyCommand(room, dm, { ...useDamage, sceneId: other.id }))
  applyCommand(room, dm, { type: 'activate', sceneId: scene.id })
  applyCommand(room, dm, { ...useDamage, sceneId: scene.id })
  assert.equal(room.actors[0].hp, 6)
  assert.deepEqual(snapshot(room, dm).combatQueue, [])
})

test('AoE shape geometry matches the targets validated by the server', () => {
  const { dm, player, scene, room } = table()
  for (const kind of ['circle', 'rectangle', 'cone', 'line'] as const) {
    const outline = areaOutline({ kind, from: { x: 0, y: 0 }, to: { x: 4, y: 4 } })
    assert.equal(areaContains(outline, { x: 1, y: 1 }), true, kind)
    assert.equal(areaContains(outline, { x: -8, y: 0 }), false, kind)
  }
  scene.combat = { turn: 0, round: 1, order: [{ actorId: 'scout', initiative: 19 }] }
  const command = { type: 'areaDamage', sceneId: scene.id, area: { kind: 'rectangle', from: { x: 0, y: 0 }, to: { x: 1, y: 2 } },
    formula: '1d4+5', damageKind: 'fire' }
  assert.throws(() => applyCommand(room, player, { ...command, targets: [{ actorId: 'scout', effect: 'full' }] }))
  assert.throws(() => applyCommand(room, dm, { ...command, targets: [{ actorId: 'goblin', effect: 'full' }] }))
  assert.deepEqual(room.actors.map(actor => actor.hp), [10, 10, 10])
  applyCommand(room, dm, { ...command, targets: [{ actorId: 'scout', effect: 'full' }, { actorId: 'mage', effect: 'half' }] })
  const amount = room.rolls.at(-1)!.total
  assert.deepEqual(room.actors.map(actor => actor.hp), [10 - amount, 10 - Math.floor(amount / 2), 10])
  assert.deepEqual(scene.damageEvents?.map(entry => [entry.kind, entry.amount]), [['fire', amount], ['fire', Math.floor(amount / 2)]])
  assert.equal(snapshot(room, player).scenes[0].areaEffect?.kind, 'fire')
})

test('locked chests require the tool, honor DC, and allow DM override', () => {
  const { dm, player, actor, scene, room } = table()
  applyCommand(room, dm, { type: 'importObject', sceneId: scene.id, kind: 'container', name: 'Locked chest',
    x: 1, y: 0, items: ['Potion'], locked: true, lockDc: 30 })
  const chest = scene.objects![0]
  if (chest.kind !== 'container') throw Error('Expected a container')
  const command = { sceneId: scene.id, actorId: actor.id, objectId: chest.id }
  assert.throws(() => applyCommand(room, player, { ...command, type: 'openObject' }))
  assert.throws(() => applyCommand(room, player, { ...command, type: 'pickLock' }), /Thieves/)
  applyCommand(room, player, { type: 'inventoryAdd', actorId: actor.id, item: { name: 'Tools', tool: 'thievesTools' } })
  applyCommand(room, player, { ...command, type: 'pickLock' })
  assert.equal(chest.lock?.locked, true)
  assert.equal(chest.lock?.last?.passed, false)
  assert.throws(() => applyCommand(room, player, { ...command, type: 'pickLock' }), /ลองสะเดาะ/)
  assert.deepEqual(snapshot(room, player).scenes[0].objects?.map(item => item.kind === 'container' && item.items), [[]])
  applyCommand(room, dm, { sceneId: scene.id, objectId: chest.id, type: 'openObject' })
  assert.equal(chest.open, true)
  assert.equal(chest.lock?.locked, false)
  applyCommand(room, dm, { sceneId: scene.id, objectId: chest.id, type: 'setLock', dc: 1 })
  applyCommand(room, player, { ...command, type: 'pickLock' })
  assert.equal(chest.lock?.last?.passed, true)
  assert.equal(chest.open, true)
})

test('a monster search transfers either the base items or all loot to one character', () => {
  for (const dc of [1, 30]) {
    const { dm, player, actor, scene, room } = table()
    const monster = room.actors[2]
    for (const [name, lootTier, quantity] of [['Coins', 'basic', 5], ['Gem', 'bonus', 1]] as const) {
      applyCommand(room, dm, { type: 'inventoryAdd', actorId: monster.id, item: { name, lootTier, quantity } })
    }
    applyCommand(room, dm, { type: 'lootSettings', actorId: monster.id, dc, skill: 'investigation' })
    const search = { type: 'searchLoot', sceneId: scene.id, actorId: monster.id, searcherId: actor.id }
    assert.throws(() => applyCommand(room, player, search), /ถูกสังหาร/)
    applyCommand(room, dm, { type: 'adjustHp', sceneId: scene.id, actorId: monster.id, mode: 'damage', amount: 20 })
    assert.throws(() => applyCommand(room, player, search), /เข้าใกล้/)
    assert.equal(snapshot(room, player).actors.some(item => item.id === monster.id), false)
    applyCommand(room, player, { type: 'moveTokens', sceneId: scene.id, tokenIds: ['t1'], dx: 1, dy: 0 })
    applyCommand(room, player, search)
    assert.deepEqual(actor.inventory?.map(item => [item.name, item.quantity]), dc === 1 ? [['Coins', 5], ['Gem', 1]] : [['Coins', 5]])
    assert.equal(room.actors[1].inventory?.length ?? 0, 0)
    assert.equal(monster.lootResult?.passed, dc === 1)
    assert.deepEqual(monster.inventory, [])
    assert.throws(() => applyCommand(room, player, search), /ค้นศพนี้แล้ว/)
  }
})

test('0.07: anyone sets catalog items on the map as temp items, drops bag items into floor piles, and picks them up nearby', () => {
  const { dm, player, actor, scene, room } = table()
  const other: Member = { id: 'p2', name: 'Bram', role: 'player' }
  room.members.push(other)
  const bram: Actor = { ...blankSheet(), id: 'bram', ownerId: other.id, name: 'Bram' }
  room.actors.push(bram)
  scene.tokens.push({ id: 't4', actorId: bram.id, x: 1, y: 0 })

  // A player places a catalog rope: a temp item object with the scene art, keeping the full item.
  applyCommand(room, player, { type: 'placeItem', sceneId: scene.id, x: 1, y: 1,
    item: { name: 'Rope', description: '50 feet', ref: 'srd-5.2.1:equipment:rope', category: 'Adventuring Gear', weight: 5 } })
  const rope = scene.objects![0]
  assert.equal(rope.kind, 'item')
  assert.equal(rope.temp, true)
  assert.equal(rope.image, '/art/srd/objects/rope.webp')
  assert.match(room.log!.at(-1)!.text, /Player วาง Rope/)

  // Another player standing next to it picks it up; it becomes theirs with the catalog facts.
  applyCommand(room, other, { type: 'takeItem', sceneId: scene.id, objectId: rope.id, actorId: bram.id })
  assert.equal(scene.objects!.length, 0)
  assert.equal(bram.inventory![0].name, 'Rope')
  assert.equal(bram.inventory![0].weight, 5)

  // Dropping from a bag starts a pile under the token; a second drop in the same square joins it.
  actor.inventory = [{ id: 'gem', name: 'Gem', description: '' }, { id: 'coin', name: 'Coin', description: '' }]
  applyCommand(room, player, { type: 'dropItem', sceneId: scene.id, actorId: actor.id, itemId: 'gem' })
  applyCommand(room, player, { type: 'dropItem', sceneId: scene.id, actorId: actor.id, itemId: 'coin' })
  assert.equal(scene.objects!.length, 1)
  const pile = scene.objects![0]
  assert(pile.kind === 'container' && pile.pile && pile.open && pile.temp)
  assert.deepEqual(pile.items.map(item => item.name), ['Gem', 'Coin'])
  assert.equal(actor.inventory?.length, 0)
  assert.throws(() => applyCommand(room, other, { type: 'dropItem', sceneId: scene.id, actorId: actor.id, itemId: 'x' }), /ไม่ได้ควบคุม/)

  // Too far away: a player cannot reach it; the DM can, from anywhere.
  scene.tokens.find(token => token.actorId === bram.id)!.x = 6
  assert.throws(() => applyCommand(room, other, { type: 'takeItem', sceneId: scene.id, objectId: pile.id, actorId: bram.id, itemId: pile.items[0].id }), /เข้าใกล้/)
  applyCommand(room, dm, { type: 'takeItem', sceneId: scene.id, objectId: pile.id, actorId: bram.id, itemId: pile.items[0].id })
  applyCommand(room, player, { type: 'takeItem', sceneId: scene.id, objectId: pile.id, actorId: actor.id, itemId: pile.items[0].id })
  assert.equal(scene.objects!.length, 0, 'an empty pile goes away')
  assert.deepEqual(bram.inventory!.map(item => item.name), ['Rope', 'Gem'])
  assert.deepEqual(actor.inventory!.map(item => item.name), ['Coin'])
})

test('0.07 (0.27): a player places a Manual monster as a temp token that they run', () => {
  const { dm, player, scene, room } = table()
  applyCommand(room, player, { type: 'place', sceneId: scene.id, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Wolf', hp: 11, maxHp: 11 }, x: 4, y: 4 })
  const wolf = room.actors.find(actor => actor.name === 'Wolf')!
  assert.equal(wolf.temp, true)
  assert.equal(wolf.ownerId, '')
  assert.equal(wolf.placedBy, player.id)
  assert.match(room.log!.at(-1)!.text, /Player วาง Wolf/)
  const token = scene.tokens.find(entry => entry.actorId === wolf.id)!
  applyCommand(room, player, { type: 'move', sceneId: scene.id, tokenId: token.id, x: 5, y: 4 })
  assert.equal(token.x, 5)
  assert.throws(() => applyCommand(room, player, { type: 'place', sceneId: scene.id, templateId: 'none' }), /DM/)
  applyCommand(room, dm, { type: 'removeToken', sceneId: scene.id, tokenId: token.id })
  assert(!room.actors.some(actor => actor.id === wolf.id), 'removing a temp token removes its creature')
})

test('0.27: a Temp creature sheet and controls belong to whoever placed it (and the DM); others see only its public face', () => {
  const { dm, player, scene, room } = table()
  const other: Member = { id: 'p2', name: 'Other', role: 'player' }
  const ranger: Actor = { ...blankSheet(), id: 'ranger', ownerId: other.id, name: 'Ranger' }
  room.members.push(other)
  room.actors.push(ranger)
  scene.tokens.push({ id: 't4', actorId: ranger.id, x: 6, y: 6 })
  applyCommand(room, player, { type: 'place', sceneId: scene.id, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Wolf', hp: 11, maxHp: 11, ac: 13 }, x: 4, y: 4 })
  // A Temp creature from before 0.27 carries no placedBy: only the DM runs it.
  const old: Actor = { ...blankSheet('monster'), id: 'old', ownerId: '', temp: true, name: 'Old Bat' }
  room.actors.push(old)
  scene.tokens.push({ id: 't5', actorId: old.id, x: 8, y: 8 })
  // The rules hold on what was saved (jsonb reorders keys).
  const saved: Room = JSON.parse(JSON.stringify(room, (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).reverse()) : value))
  const wolf = saved.actors.find(actor => actor.name === 'Wolf')!
  const wolfToken = saved.scenes[0].tokens.find(token => token.actorId === wolf.id)!
  const sheetOf = (member: Member, actorId: string) => snapshot(saved, member).actors.some(actor => actor.id === actorId)
  const face = (member: Member, actorId: string) => snapshot(saved, member).publicActors.find(actor => actor.id === actorId)

  // Full sheets: the placer and the DM; the other player gets the public face only (no AC), like a DM monster.
  assert.deepEqual([sheetOf(player, wolf.id), sheetOf(other, wolf.id), sheetOf(dm, wolf.id)], [true, false, true])
  assert.equal(face(player, wolf.id)!.ac, 13)
  assert.equal(face(other, wolf.id)!.ac, undefined)
  assert.equal(face(other, wolf.id)!.name, 'Wolf')
  assert.ok(snapshot(saved, other).scenes[0].tokens.some(token => token.id === wolfToken.id), 'the other player still sees the token')
  // Characters and companions stay with their owners; DM monsters with the DM.
  assert.deepEqual([sheetOf(player, 'scout'), sheetOf(player, 'mage'), sheetOf(player, 'ranger'), sheetOf(player, 'goblin')], [true, true, false, false])
  assert.deepEqual([sheetOf(other, 'scout'), sheetOf(other, 'ranger')], [false, true])
  assert.deepEqual([sheetOf(player, old.id), sheetOf(other, old.id), sheetOf(dm, old.id)], [false, false, true])

  // Temp companions (kind pc) follow the same rule: their AC and AC effects only for the placer and the DM.
  const pet: Actor = { ...blankSheet(), id: 'pet', ownerId: '', temp: true, placedBy: player.id, name: 'Hawk', ac: 15,
    effects: [{ id: 'shield', condition: 'Shield', ac: 2 }] }
  const oldPet: Actor = { ...blankSheet(), id: 'oldpet', ownerId: '', temp: true, name: 'Old Hawk', ac: 14 }
  saved.actors.push(pet, oldPet)
  saved.scenes[0].tokens.push({ id: 't6', actorId: pet.id, x: 1, y: 6, role: 'companion' }, { id: 't7', actorId: oldPet.id, x: 2, y: 6, role: 'companion' })
  assert.deepEqual([face(player, 'pet')!.ac, face(other, 'pet')!.ac, face(dm, 'pet')!.ac], [15, undefined, 15])
  assert.equal((face(other, 'pet')!.effects ?? []).some(effect => 'ac' in effect), false, 'no AC modifiers for the other player')
  assert.deepEqual([face(player, 'oldpet')!.ac, face(other, 'oldpet')!.ac, face(dm, 'oldpet')!.ac], [undefined, undefined, 14])
  // A character the other player owns still shows its AC to everyone.
  assert.equal(face(player, 'ranger')!.ac, ranger.ac)

  // Moving: the placer and the DM; not the other player; nobody but the DM moves the old Temp creature.
  applyCommand(saved, player, { type: 'move', sceneId: scene.id, tokenId: wolfToken.id, x: 5, y: 4 })
  assert.throws(() => applyCommand(saved, other, { type: 'move', sceneId: scene.id, tokenId: wolfToken.id, x: 5, y: 5 }), /ควบคุม/)
  applyCommand(saved, dm, { type: 'move', sceneId: scene.id, tokenId: wolfToken.id, x: 5, y: 5 })
  assert.throws(() => applyCommand(saved, player, { type: 'move', sceneId: scene.id, tokenId: 't5', x: 9, y: 8 }), /ควบคุม/)

  // Combat: on the Wolf's turn only its placer (or the DM) ends it; the other player still targets it.
  applyCommand(saved, dm, { type: 'combat', sceneId: scene.id, participants: [wolf.id, 'ranger'] })
  const combat = saved.scenes[0].combat!
  while (combat.order[combat.turn].actorId !== wolf.id) applyCommand(saved, dm, { type: 'next', sceneId: scene.id })
  assert.throws(() => applyCommand(saved, other, { type: 'endTurn', sceneId: scene.id, actorId: wolf.id }), /เทิร์น/)
  applyCommand(saved, player, { type: 'endTurn', sceneId: scene.id, actorId: wolf.id })
  const rolls = saved.rolls.length
  applyCommand(saved, other, { type: 'sheetRoll', rollType: 'attack', sceneId: scene.id, actorId: 'ranger', targetId: wolf.id })
  assert.ok(saved.rolls.length > rolls, 'another player can still attack the Temp creature')
  assert.throws(() => applyCommand(saved, other, { type: 'sheetRoll', rollType: 'attack', sceneId: scene.id, actorId: wolf.id, targetId: 'ranger' }), /ควบคุม/)
})

test('0.28: a player adjusts HP of their own Character and Companion only; monsters, others and reviving stay with the DM', () => {
  const { dm, player, scene, room } = table()
  const other: Member = { id: 'p2', name: 'Other', role: 'player' }
  const ranger: Actor = { ...blankSheet(), id: 'ranger', ownerId: other.id, name: 'Ranger', hp: 10, maxHp: 10 }
  room.members.push(other)
  room.actors.push(ranger)
  scene.tokens.push({ id: 't4', actorId: ranger.id, x: 6, y: 6 })
  const hp = (id: string) => room.actors.find(actor => actor.id === id)!.hp
  const scout = room.actors.find(actor => actor.id === 'scout')!
  Object.assign(scout, { hp: 10, maxHp: 10 })
  Object.assign(room.actors.find(actor => actor.id === 'mage')!, { hp: 8, maxHp: 8 })
  applyCommand(room, player, { type: 'adjustHp', sceneId: scene.id, actorId: 'scout', amount: 3, mode: 'damage' })
  applyCommand(room, player, { type: 'adjustHp', sceneId: scene.id, actorId: 'mage', amount: 2, mode: 'damage' })
  applyCommand(room, player, { type: 'adjustHp', sceneId: scene.id, actorId: 'scout', amount: 1, mode: 'heal' })
  applyCommand(room, player, { type: 'adjustHp', sceneId: scene.id, actorId: 'scout', amount: 4, mode: 'temp' })
  assert.deepEqual([hp('scout'), hp('mage'), scout.tempHp], [8, 6, 4])
  assert.throws(() => applyCommand(room, player, { type: 'adjustHp', sceneId: scene.id, actorId: 'goblin', amount: 3, mode: 'damage' }), /ของคุณ/)
  assert.throws(() => applyCommand(room, player, { type: 'adjustHp', sceneId: scene.id, actorId: 'ranger', amount: 3, mode: 'damage' }), /ของคุณ/)
  // A Temp monster they placed is a monster: its HP stays with the DM (attacks still change it).
  applyCommand(room, player, { type: 'place', sceneId: scene.id, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Wolf', hp: 11, maxHp: 11 }, x: 4, y: 4 })
  const wolf = room.actors.find(actor => actor.name === 'Wolf')!
  assert.throws(() => applyCommand(room, player, { type: 'adjustHp', sceneId: scene.id, actorId: wolf.id, amount: 3, mode: 'damage' }), /ของคุณ/)
  // Reviving is the DM's.
  scout.life = 'dead'
  scout.hp = 0
  assert.throws(() => applyCommand(room, player, { type: 'adjustHp', sceneId: scene.id, actorId: 'scout', amount: 5, mode: 'heal' }), /DM/)
  applyCommand(room, dm, { type: 'adjustHp', sceneId: scene.id, actorId: 'scout', amount: 5, mode: 'heal' })
  assert.equal(scout.life, 'active')
})

test('an object keeps its hidden name through the library, a scene copy and undo; objects from before show theirs', () => {
  const { room, dm, player, scene } = table()
  const place = (definition: object) => {
    applyCommand(room, dm, { type: 'importObject', sceneId: scene.id, x: 1, y: 1, definition })
    return scene.objects!.at(-1)!
  }
  const wagon = place({ kind: 'prop', name: 'Wagon', description: '', width: 2, height: 1 })
  assert.ok(!('nameHidden' in wagon))
  const crate = place({ kind: 'prop', name: 'Crate', description: '', width: 1, height: 1, nameHidden: true })
  assert.equal(crate.nameHidden, true)
  assert.equal(objectDefinition(crate).nameHidden, true)

  const both = { type: 'objectNames', sceneId: scene.id, objectIds: [wagon.id, crate.id] }
  assert.throws(() => applyCommand(room, player, { ...both, hidden: true }), /DM/)
  applyCommand(room, dm, { ...both, hidden: true })
  assert.deepEqual(scene.objects!.map(object => object.nameHidden), [true, true])
  applyCommand(room, dm, { type: 'undo', sceneId: scene.id })
  assert.deepEqual(scene.objects!.map(object => object.nameHidden), [undefined, true])
  applyCommand(room, dm, { ...both, hidden: false })
  assert.deepEqual(scene.objects!.map(object => object.nameHidden), [undefined, undefined])
})
