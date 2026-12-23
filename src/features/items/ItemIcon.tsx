import type { InventoryItem } from '../../../shared/model.ts'
import { isInventoryArt } from '../../../shared/catalogArt.ts'
import { itemLook } from '../../../shared/itemIcons.ts'
import sprite from './item-icons.svg?no-inline'

/** An item's picture: the one someone uploaded for it, else Beholder's own icon. Decorative, the name is always beside it. */
export function ItemIcon({ item }: { item: Parameters<typeof itemLook>[0] & Pick<InventoryItem, 'image'> }) {
  // Catalog items already in a bag carry the path of an older catalog picture: draw the icon instead.
  if (item.image && !isInventoryArt(item.image)) return <img className="catalog-item-icon" src={item.image} alt="" loading="lazy" />
  const look = itemLook(item)
  return <svg className="item-icon" data-icon={look.icon} data-magic={look.magic || undefined} style={{ color: look.accent }} aria-hidden="true" focusable="false">
    <use href={sprite + '#' + look.icon} />
  </svg>
}
