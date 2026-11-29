import { Invalid } from '../rules.ts'
import { coinKinds, collectCoins, formatCopper, maxCoins, pay, shopLimits, shopPrice } from '../../shared/shop.ts'
import type { Coins, ShopItem } from '../../shared/shop.ts'
import { id, text, number, record, get, requireDM, parseItem, addLog, unhandled } from '../commandKit.ts'
import type { CommandContext } from '../commands.ts'

/** A shop ware (0.15): an item and its price in copper; no price means the table agrees one. */
export function parseShopItem(value: unknown): ShopItem {
  const input = record(value)
  const { lootTier: _tier, ...item } = parseItem(input, false)
  return { ...item, ...(input.price === undefined || input.price === null ? {} : { price: number(input.price, 0, maxCoins * 1000) }) }
}
export const parseMarkup = (value: unknown) => value === undefined || value === null || value === 100 ? undefined : number(value, shopLimits.markup[0], shopLimits.markup[1])
export function parseCoins(value: unknown): Coins {
  const input = record(value)
  return Object.fromEntries(coinKinds.flatMap(kind => {
    const count = input[kind] === undefined || input[kind] === '' ? 0 : number(input[kind], 0, maxCoins)
    return count ? [[kind, count]] : []
  }))
}

/** Shops and purses (0.15). Returns `unhandled` for any other command. */
export function shopCommand(ctx: CommandContext): unknown {
  const { room, member, command, scene, actor, board, owns, object } = ctx
  switch (command.type) {
    case 'shop': {
      // 0.15: the DM opens or closes a shop, changes its markup, adds wares, or sets or clears a price.
      requireDM(member)
      const target = scene()
      const current = object(target.objects ?? [])
      if (current.kind !== 'shop') throw new Invalid('เป้าหมายต้องเป็นร้านค้า')
      if (typeof command.open === 'boolean') current.open = command.open
      if (command.markup !== undefined) {
        const markup = parseMarkup(command.markup)
        if (markup) current.markup = markup
        else delete current.markup
      }
      if (command.add !== undefined) {
        if (current.items.length >= shopLimits.items) throw new Invalid('ร้านมีสินค้าได้สูงสุด ' + shopLimits.items + ' รายการ')
        current.items.push(parseShopItem(command.add))
      }
      if (command.removeItem !== undefined) {
        const item = get(current.items, command.removeItem)
        current.items = current.items.filter(entry => entry.id !== item.id)
      }
      if (command.itemId !== undefined) {
        const item = get(current.items, command.itemId)
        if (command.price === null) delete item.price
        else item.price = number(command.price, 0, maxCoins * 1000)
      }
      return {}
    }
    case 'buy': {
      // 0.15: buy at the listed price, paid from the purse with change. Selling and bargaining are up to the table.
      const target = board()
      const shop = object(target.objects ?? [])
      if (shop.kind !== 'shop') throw new Invalid('เป้าหมายต้องเป็นร้านค้า')
      if (!shop.open && member.role !== 'dm') throw new Invalid('ร้านปิดอยู่')
      const creature = actor()
      owns(member, creature)
      const ware = get(shop.items, command.itemId)
      const quantity = number(command.quantity ?? 1, 1, 999)
      const each = shopPrice(ware, shop.markup)
      if (each === undefined) throw new Invalid('ของชิ้นนี้ยังไม่มีราคา ตกลงกับ DM ก่อน')
      const collected = collectCoins(creature.inventory, creature.coins)
      if (collected.inventory.length >= 100) throw new Invalid('Inventory เต็ม')
      const left = pay(collected.coins, each * quantity)
      if (!left) throw new Invalid('เงินไม่พอ · ต้องใช้ ' + formatCopper(each * quantity))
      const { price: _price, ...item } = ware
      creature.inventory = [...collected.inventory, { ...structuredClone(item), id: id(), quantity: Math.min(999, (item.quantity ?? 1) * quantity) }]
      creature.coins = left
      addLog(room, { kind: 'scene', sceneId: target.id, name: member.name, text: creature.name + ' ซื้อ ' + item.name +
        (quantity > 1 ? ' ×' + quantity : '') + ' จาก ' + shop.name + ' · ' + formatCopper(each * quantity) })
      return {}
    }
    case 'coins': {
      // 0.15: the purse's owner or the DM sets the coins by hand (sold something, found a hoard, paid a bribe...).
      const creature = actor()
      owns(member, creature)
      const collected = collectCoins(creature.inventory, creature.coins)
      creature.inventory = collected.inventory
      creature.coins = command.coins === undefined ? collected.coins : parseCoins(command.coins)
      return {}
    }
  }
  return unhandled
}
