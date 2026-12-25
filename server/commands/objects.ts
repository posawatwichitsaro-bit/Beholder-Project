import type { InventoryItem, ObjectDefinition, SceneObject } from '../../shared/model.ts'
import { d20, die, Invalid, rollDice } from '../rules.ts'
import { isNear } from '../cover.ts'
import { itemLights } from '../../shared/vision.ts'
import { boardArt, itemIcon, sceneArtByImage } from '../../shared/catalogArt.ts'
import { shopLimits } from '../../shared/shop.ts'
import { Conflict, id, text, number, record, get, requireDM, image, description, parseItem, modifier, addLog, unhandled } from '../commandKit.ts'
import type { Command } from '../commandKit.ts'
import { parseShopItem, parseMarkup } from './shop.ts'
import type { CommandContext } from '../commands.ts'

/** An object side in squares: whole feet since 0.22 (0.2 of a square), 2 ft to 250 ft. */
function squares(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < .4 || value > 50) throw new Invalid('ขนาด Object ไม่ถูกต้อง')
  return Math.round(value * 5) / 5
}
export function parseObjectDefinition(value: unknown): ObjectDefinition {
  const input = record(value)
  const kind = input.kind
  const fields = {
    name: text(input.name), description: description(input.description), image: image(input.image),
    width: squares(input.width ?? 1), height: squares(input.height ?? 1),
    ...(input.nameHidden === true ? { nameHidden: true as const } : {})
  }
  if (kind === 'container') {
    const items = input.items ?? []
    if (!Array.isArray(items) || items.length > 50) throw new Invalid('ใส่ของในกล่องได้สูงสุด 50 รายการ')
    return { ...fields, kind, lockDc: input.lockDc === undefined ? undefined : number(input.lockDc, 1, 30),
      items: items.map(entry => {
        const { id: _id, ...item } = parseItem(typeof entry === 'string' ? { name: entry } : entry, false)
        return item
      }) }
  }
  if (kind === 'structure') {
    const cover = input.cover
    if (cover !== 0 && cover !== 2 && cover !== 5 && cover !== 99) throw new Invalid('เลือกประเภทที่กำบัง')
    return { ...fields, kind, hp: number(input.hp, 1, 9999), ac: number(input.ac, 1, 99), cover }
  }
  if (kind === 'shop') {
    const items = input.items ?? []
    if (!Array.isArray(items) || items.length > shopLimits.items) throw new Invalid('ร้านมีสินค้าได้สูงสุด ' + shopLimits.items + ' รายการ')
    return { ...fields, kind, markup: parseMarkup(input.markup), items: items.map(entry => {
      const { id: _id, ...item } = parseShopItem(typeof entry === 'string' ? { name: entry } : entry)
      return item
    }) }
  }
  if (kind === 'prop' || kind === 'item') return { ...fields, kind }
  throw new Invalid('ประเภท Object ไม่ถูกต้อง')
}

export function placeObject(definition: ObjectDefinition, position: Command): SceneObject {
  const { kind, name, description, image, width, height, nameHidden } = definition
  const fields = { id: id(), name, description, image, width, height, ...(nameHidden ? { nameHidden } : {}),
    x: number(position.x, -1000, 1000, .5), y: number(position.y, -1000, 1000, .5) }
  if (kind === 'container') return { ...fields, kind, open: false, items: definition.items.map(item => ({ ...item, id: id() })),
    lock: definition.lockDc === undefined ? undefined : { dc: definition.lockDc, locked: true, tried: [] } }
  if (kind === 'structure') return { ...fields, kind, hp: definition.hp, maxHp: definition.hp, ac: definition.ac, cover: definition.cover }
  if (kind === 'shop') return { ...fields, kind, open: true, items: definition.items.map(item => ({ ...item, id: id() })),
    ...(definition.markup ? { markup: definition.markup } : {}) }
  return { ...fields, kind }
}

/** Things on the map: boxes, items, piles, locks and structures. Returns `unhandled` for any other command. */
export function objectCommand(ctx: CommandContext): unknown {
  const { member, command, scene, actor, active, board, dmLayer, unlocked, owns, object, editableObject, nearby, saveRoll, room } = ctx
  switch (command.type) {
    case 'importObject': {
      requireDM(member)
      const target = scene()
      const definition = parseObjectDefinition(command.definition ?? { ...command, lockDc: command.locked === true ? command.lockDc ?? 15 : undefined })
      const imported = placeObject(definition, command)
      imported.ownerId = member.id
      Object.assign(imported, dmLayer())
      ;(target.objects ??= []).push(imported)
      return {}
    }
    case 'objectNames': {
      // DM: show or hide the name bar of one or several objects. Only the look: the name stays in lists and dialogs.
      requireDM(member)
      const target = scene()
      if (!Array.isArray(command.objectIds) || !command.objectIds.length || command.objectIds.length > 300) throw new Invalid('เลือก Object')
      for (const piece of command.objectIds.map(key => get(target.objects ?? [], key))) {
        if (command.hidden === true) piece.nameHidden = true
        else delete piece.nameHidden
      }
      return {}
    }
    case 'placeItem': {
      // Anyone may set a catalog item on the map. It is temp: anyone nearby can pick it up.
      const target = board()
      if ((target.objects ?? []).length >= 300) throw new Invalid('ฉากนี้มี Object มากเกินไป')
      const { id: _id, ...item } = parseItem(command.item, false)
      const placed: SceneObject = { id: id(), kind: 'item', name: item.name, description: item.description, image: boardArt(item),
        item: { ...item, id: id() }, temp: true, width: 1, height: 1,
        x: number(command.x, -1000, 1000, .5), y: number(command.y, -1000, 1000, .5), ...dmLayer() }
      ;(target.objects ??= []).push(placed)
      addLog(room, { kind: 'scene', sceneId: target.id, name: member.name, text: member.name + ' วาง ' + item.name })
      return {}
    }
    case 'dropItem': {
      // Out of a bag onto the floor under the token: joins a pile already in that square, or starts one.
      const target = board()
      const creature = actor()
      owns(member, creature)
      const token = target.tokens.find(entry => entry.actorId === creature.id)
      if (!token) throw new Invalid('วาง Token ของตัวนี้ในฉากก่อน')
      const inventory = creature.inventory ?? []
      const item = get(inventory, command.itemId)
      const x = Math.floor(token.x), y = Math.floor(token.y)
      let pile = target.objects?.find(entry => entry.pile && entry.kind === 'container' && Math.floor(entry.x) === x && Math.floor(entry.y) === y)
      if (pile?.kind === 'container' && pile.items.length >= 50) throw new Invalid('กองของตรงนี้เต็มแล้ว')
      if (!pile) {
        if ((target.objects ?? []).length >= 300) throw new Invalid('ฉากนี้มี Object มากเกินไป')
        pile = { id: id(), kind: 'container', name: 'ของบนพื้น', description: '', image: boardArt(item), open: true, items: [],
          pile: true, temp: true, x, y, width: 1, height: 1 }
        ;(target.objects ??= []).push(pile)
      }
      if (pile.kind === 'container') pile.items.push(item)
      creature.inventory = inventory.filter(entry => entry.id !== item.id)
      addLog(room, { kind: 'scene', sceneId: target.id, name: member.name, text: creature.name + ' ทิ้ง ' + item.name + ' ลงพื้น' })
      return {}
    }
    case 'containerAdd': {
      // Straight into a box on the map (from the SRD catalog or typed): the DM, or anyone for a temp box.
      const target = board()
      const box = object(target.objects ?? [])
      if (!box.temp) requireDM(member)
      if (box.kind !== 'container') throw new Invalid('เป้าหมายต้องเป็นกล่อง')
      if (box.items.length >= 50) throw new Invalid('ใส่ของในกล่องได้สูงสุด 50 รายการ')
      box.items.push(parseItem(command.item, false))
      return {}
    }
    case 'containerRemove': {
      // DM (from the storeroom): take an item out of a box on any scene.
      requireDM(member)
      const box = object(scene().objects ?? [])
      if (box.kind !== 'container') throw new Invalid('เป้าหมายต้องเป็นกล่อง')
      const item = get(box.items, command.itemId)
      box.items = box.items.filter(entry => entry.id !== item.id)
      return {}
    }
    case 'lightItem': {
      // Light or put out a Torch / Lamp / Lantern / Candle in your own bag (players may, no DM needed).
      const creature = actor()
      owns(member, creature)
      const item = get(creature.inventory ?? [], command.itemId)
      if (!item.ref || !itemLights[item.ref]) throw new Invalid('ไอเทมนี้จุดเป็นแสงไม่ได้')
      if (command.lit === true) item.lit = true
      else delete item.lit
      return {}
    }
    case 'moveObject': {
      const target = object(board().objects ?? [])
      if (!target.temp) requireDM(member)
      unlocked(board(), target)
      // A box resized by the foot from its left or top edge stands at a fifth of a square (`transform`); it still drags.
      const spot = (value: unknown) => typeof value === 'number' ? number(Math.round(value * 10), -10000, 10000) / 10 : number(value, -1000, 1000)
      Object.assign(target, { x: spot(command.x), y: spot(command.y) })
      return {}
    }
    case 'removeObject': {
      const removed = editableObject()
      const target = scene()
      target.objects = target.objects!.filter(item => item.id !== removed.id)
      return {}
    }
    case 'damageObject': {
      const target = editableObject()
      if (target.kind !== 'structure') throw new Invalid('เป้าหมายต้องเป็นสิ่งก่อสร้าง')
      target.hp = Math.max(0, target.hp - number(command.amount, 1, 9999))
      return {}
    }
    case 'setLock': {
      const current = editableObject()
      if (current.kind !== 'container') throw new Invalid('ล็อกได้เฉพาะกล่อง')
      current.lock = { dc: number(command.dc, 1, 30), locked: true, tried: [] }
      current.open = false
      return {}
    }
    case 'pickLock': {
      const target = board()
      const current = object(target.objects ?? [])
      if (current.kind !== 'container' || !current.lock?.locked) throw new Invalid('กล่องนี้ไม่ได้ล็อก')
      const creature = actor()
      nearby(target, creature, current)
      if (current.lock.tried.includes(creature.id)) throw new Conflict('ตัวละครนี้ลองสะเดาะล็อกไปแล้ว')
      if (!creature.inventory?.some(item => item.tool === 'thievesTools')) throw new Invalid('ต้องมี Thieves’ Tools ใน Inventory')
      const hasTool = creature.itemProficiency?.thievesTools === true
      const hasSkill = creature.itemProficiency?.sleight === true
      const result = d20(modifier(creature.abilities.DEX) + (hasTool || hasSkill ? creature.proficiency : 0), hasTool && hasSkill, false)
      const passed = result.total >= current.lock.dc
      current.lock.tried.push(creature.id)
      current.lock.last = { total: result.total, passed }
      if (passed) { current.lock.locked = false; current.open = true }
      return saveRoll('สะเดาะ ' + current.name + ' · DC ' + current.lock.dc, result, { sceneId: target.id, sourceId: creature.id,
        outcome: passed ? 'ปลดล็อกแล้ว' : 'สะเดาะไม่สำเร็จ' })
    }
    case 'openObject':
    case 'takeItem':
    case 'storeItem': {
      const target = board()
      const current = object(target.objects ?? [])
      const creature = command.actorId ? actor() : undefined
      if (creature) {
        if (member.role !== 'dm') nearby(target, creature, current)
      } else if (member.role !== 'dm' || command.type !== 'openObject') throw new Invalid('เลือกตัวละครก่อน')
      if (command.type === 'openObject') {
        if (current.kind !== 'container') throw new Invalid('เป้าหมายต้องเป็นกล่อง')
        if (current.lock?.locked) {
          requireDM(member)
          current.lock.locked = false
          current.open = true
          return {}
        }
        current.open = !current.open
        return {}
      }
      if (current.kind === 'container' && current.lock?.locked) throw new Invalid('กล่องยังล็อกอยู่')
      const inventory = creature!.inventory ??= []
      if (command.type === 'storeItem') {
        if (current.kind !== 'container' || !current.open || current.items.length >= 50) throw new Invalid('กล่องต้องเปิดอยู่และมีที่ว่าง')
        const item = get(inventory, command.itemId)
        current.items.push(item)
        creature!.inventory = inventory.filter(entry => entry.id !== item.id)
      } else {
        if (inventory.length >= 100) throw new Invalid('Inventory เต็ม')
        let item: InventoryItem
        if (current.kind === 'item') {
          const art = current.image ? sceneArtByImage(current.image) : undefined
          const ref = art?.name === current.name ? art.ref ?? undefined : undefined
          item = current.item ? { ...current.item, id: id() }
            : { id: current.id, name: current.name, description: current.description, image: itemIcon(ref) ?? current.image, ref }
          target.objects = target.objects!.filter(entry => entry.id !== current.id)
        } else if (current.kind === 'container' && current.open) {
          item = get(current.items, command.itemId)
          current.items = current.items.filter(entry => entry.id !== item.id)
          if (current.pile && !current.items.length) target.objects = target.objects!.filter(entry => entry.id !== current.id)
        } else throw new Invalid('เปิดกล่องก่อนหยิบของ')
        inventory.push(item)
      }
      return {}
    }
    case 'attackObject': {
      const target = active()
      const creature = actor()
      owns(member, creature)
      const source = target.tokens.find(token => token.actorId === creature.id)
      const item = object(target.objects ?? [])
      if (!source || item.kind !== 'structure' || item.hp <= 0) throw new Invalid('เลือกผู้โจมตีและสิ่งก่อสร้างในฉาก')
      if (!isNear(source, creature, item)) throw new Invalid('ขยับเข้าใกล้ก่อนโจมตีสิ่งก่อสร้าง')
      const roll = d20(creature.attack, command.advantage === true, command.disadvantage === true)
      const hit = roll.natural === 20 || (roll.natural !== 1 && roll.total >= item.ac)
      saveRoll('โจมตี ' + item.name, roll, { outcome: hit ? 'โดน' : 'พลาด' })
      if (hit) {
        const damage = rollDice(creature.damage, die, roll.natural === 20)
        item.hp = Math.max(0, item.hp - Math.max(0, damage.total))
        saveRoll('Damage · ' + item.name, damage, { outcome: item.hp === 0 ? 'ถูกทำลาย' : undefined })
      }
      return {}
    }
  }
  return unhandled
}
