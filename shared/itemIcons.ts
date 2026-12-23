import type { InventoryItem } from './model.ts'

/**
 * Which of Beholder's own item icons (src/features/items/item-icons.svg) an item shows, and its accent colour.
 * Worked out from the catalog id when the item is drawn, so items saved in older rooms get an icon without any data change.
 */
export type ItemLook = { icon: string; accent: string; magic: boolean }

/** Catalog ids (without `srd-5.2.1:equipment:`) whose icon has another name. Any other id is looked up as it is. */
const equipmentIcons: Record<string, string> = {
  acid: 'vial', airship: 'airship', 'alchemists-fire': 'flask', 'alchemists-supplies': 'alembic', ammunition: 'arrows', antitoxin: 'vial',
  'arcane-focus': 'orb', 'arcane-focus-crystal': 'crystal', 'arcane-focus-orb': 'orb', 'arcane-focus-rod': 'rod', 'arcane-focus-staff': 'staff',
  'arcane-focus-wand': 'wand', 'block-and-tackle': 'pulley', 'bottle-glass': 'potion', 'brewers-supplies': 'barrel', 'bullets-firearm': 'bullets',
  'bullets-sling': 'bullets', 'burglars-pack': 'pack', 'calligraphers-supplies': 'ink', 'carpenters-tools': 'hammer-chisel',
  'cartographers-tools': 'map', 'case-crossbow-bolt': 'quiver', 'case-map-or-scroll': 'scroll-case', chariot: 'cart', 'climbers-kit': 'hook',
  'clothes-fine': 'robe', 'clothes-travelers': 'clothes', 'cobblers-tools': 'boots', 'component-pouch': 'pouch', 'cooks-utensils': 'cook-tools',
  costume: 'mask', 'diplomats-pack': 'pack', 'disguise-kit': 'mask', 'druidic-focus': 'mistletoe', 'druidic-focus-sprig-of-mistletoe': 'mistletoe',
  'druidic-focus-wooden-staff': 'staff', 'druidic-focus-yew-wand': 'wand', 'dungeoneers-pack': 'pack', 'entertainers-pack': 'pack',
  'exotic-saddle': 'saddle', 'explorers-pack': 'pack', 'feed-per-day': 'feed', 'forgery-kit': 'pen', galley: 'ship', 'gaming-set': 'dice',
  'glassblowers-tools': 'flask', 'grappling-hook': 'hook', 'herbalism-kit': 'mortar', 'holy-symbol': 'emblem', 'holy-symbol-amulet': 'amulet',
  'holy-symbol-emblem': 'emblem', 'holy-symbol-reliquary': 'reliquary', 'holy-water': 'vial', 'horse-draft': 'mount', 'horse-riding': 'mount',
  'hunting-trap': 'trap', 'ink-pen': 'pen', 'jewelers-tools': 'gem', keelboat: 'ship', 'leatherworkers-tools': 'carving-tools', longship: 'ship',
  'magnifying-glass': 'lens', 'masons-tools': 'hammer-chisel', mastiff: 'dog', 'military-saddle': 'saddle', mule: 'mount',
  'musical-instrument': 'instrument', 'navigators-tools': 'compass', oil: 'flask', 'painters-supplies': 'brushes', parchment: 'scroll',
  perfume: 'potion', 'poison-basic': 'vial', 'poisoners-kit': 'mortar', pony: 'mount', 'potters-tools': 'vase', 'priests-pack': 'pack',
  'ram-portable': 'ram', 'riding-saddle': 'saddle', 'sailing-ship': 'ship', 'scholars-pack': 'pack', 'signal-whistle': 'whistle',
  'spikes-iron': 'spikes', 'tinkers-tools': 'kit', wagon: 'cart', warhorse: 'mount', warship: 'ship', 'weavers-tools': 'sewing-tools',
  'woodcarvers-tools': 'carving-tools'
}

/** Magic item ids, most telling word first: the first pattern that matches names the icon. */
const magicIcons: readonly (readonly [RegExp, string])[] = [
  [/^ammunition/, 'arrows'], [/^(spell-)?scroll/, 'scroll'], [/^(potion|elixir|philter)/, 'potion'], [/^(oil|universal-solvent)/, 'flask'],
  [/^ring-/, 'ring'], [/^rod-|immovable-rod/, 'rod'], [/^staff-/, 'staff'], [/^wand-/, 'wand'],
  [/quarterstaff/, 'quarterstaff'], [/greatclub/, 'greatclub'], [/trident/, 'trident'], [/javelin/, 'javelin'], [/dagger/, 'dagger'],
  [/scimitar/, 'scimitar'], [/axe/, 'battleaxe'], [/hammer|dwarven-thrower/, 'warhammer'], [/^mace/, 'mace'], [/bow$/, 'longbow'],
  [/^(dragon|giant)-slayer/, 'greatsword'], [/shield$|^shield|^brooch-of-shielding/, 'shield'],
  [/^dragon-scale/, 'scale-mail'], [/chain$/, 'chain-shirt'], [/studded-leather/, 'studded-leather-armor'], [/mithral/, 'chain-mail'],
  [/^armor-of-resistance/, 'breastplate'], [/armor|^dwarven-plate/, 'plate-armor'],
  [/sword|blade|avenger|defender|tongue|brand|stealer|weapon/, 'longsword'],
  [/crab/, 'crab'], [/^bag-of-beans/, 'pouch'], [/^(bag|dust)/, 'sack'], [/haversack/, 'backpack'], [/quiver/, 'quiver'],
  [/necklace/, 'necklace'], [/^bead/, 'pearl'], [/pearl/, 'pearl'], [/^(amulet|medallion|periapt|scarab|talisman)/, 'amulet'],
  [/^belt/, 'belt'], [/boots|slippers/, 'boots'], [/horseshoes/, 'horseshoe'], [/gauntlets/, 'gauntlets'], [/^gloves/, 'gloves'], [/bracers/, 'bracers'],
  [/^(cloak|cape|mantle)/, 'cloak'], [/^robe/, 'robe'], [/^hat/, 'hat'], [/^helm/, 'helm'], [/circlet|headband/, 'circlet'], [/goggles/, 'goggles'], [/^eyes/, 'eye'],
  [/bowl/, 'bowl'], [/brazier|censer/, 'brazier'], [/broom/, 'broom'], [/candle/, 'candle'], [/carpet/, 'carpet'], [/chime/, 'bell'],
  [/crystal-ball|orb/, 'orb'], [/cube|cubic/, 'cube'], [/decanter/, 'jug'], [/bottle/, 'vase'], [/flask|glue/, 'flask'], [/deck/, 'cards'],
  [/shackles/, 'manacles'], [/ioun/, 'crystal'], [/gem/, 'gem'], [/feather/, 'feather'], [/figurine/, 'figurine'], [/boat/, 'rowboat'], [/fortress/, 'tower'],
  [/^horn/, 'horn'], [/pipes/, 'pipes'], [/iron-bands/, 'bands'], [/lantern/, 'lantern-hooded'], [/manual|tome/, 'book'], [/pigments/, 'brushes'],
  [/mirror/, 'mirror'], [/hole|worlds/, 'portal'], [/^rope/, 'rope'], [/stone/, 'stone'], [/sphere/, 'sphere'], [/fan/, 'fan'], [/wings/, 'wings']
]

/** Accent colours by what an item does. Words are matched against its id, so "Staff of Frost" is icy and "Flame Tongue" glows. */
const accents: readonly (readonly [RegExp, string])[] = [
  [/fire|flame|efreet|warmth|brilliance|perfume/, '#f08a3c'], [/frost|winter/, '#7cc4ee'], [/lightning|thunder|shooting-stars/, '#ffd94f'],
  [/poison|venom|python|insect|acid|sewers/, '#8bc34a'], [/heal|health|vitality|life|regeneration|resurrection|love|wound/, '#e4566a'],
  [/terror|fear|wither|devouring|annihilation|ultimate-evil|demon|vorpal|nine-lives/, '#a06be0'],
  [/water|swim|fish|manta|antitoxin/, '#4fa8d8'], [/elven|woodlands|animal|climb|herbalism|striding/, '#6fb36a'],
  [/flying|feather|wind|air-|zephyr|levitation|winged|speed/, '#b9dcef'], [/holy|good|prayer|archmagi|sun-blade|stars|^oil$/, '#f3d777'],
  [/invisib|ether|displacement|gaseous/, '#b9b3d9'], [/^ink$|navigators/, '#34507c']
]
const plainAccent = '#c0503f'
const magicAccents = ['#8f7be8', '#4fb6a8', '#d86fae', '#5b8fe0', '#d99a3d']

/** Hand-made items have no category icon of their own beyond these. */
const categoryIcons: Record<string, string> = {
  weapon: 'longsword', armor: 'leather-armor', shield: 'shield', ammunition: 'arrows', tool: 'kit', focus: 'orb', pack: 'pack', vehicle: 'cart',
  mount: 'mount', mount_gear: 'saddle', potion: 'potion', ring: 'ring', rod: 'rod', scroll: 'scroll', staff: 'staff', wand: 'wand'
}

/** Icons an SRD equipment id can use under its own name. */
const ownName = new Set(('dagger shortsword longsword greatsword rapier scimitar sickle handaxe battleaxe greataxe club greatclub light-hammer warhammer maul mace '
  + 'morningstar flail war-pick spear javelin pike lance trident glaive halberd quarterstaff shortbow longbow light-crossbow hand-crossbow heavy-crossbow '
  + 'sling blowgun dart pistol musket whip net arrows bolts needles padded-armor leather-armor studded-leather-armor hide-armor chain-shirt chain-mail '
  + 'ring-mail scale-mail splint-armor breastplate half-plate-armor plate-armor shield vial flask jug waterskin rations torch candle lamp lantern-hooded '
  + 'lantern-bullseye tinderbox backpack sack pouch chest barrel basket bucket pot-iron quiver paper map book ink rope string chain manacles lock crowbar '
  + 'shovel pole ladder caltrops ball-bearings mirror spyglass tent bedroll blanket bell robe healers-kit smiths-tools thieves-tools carriage cart sled '
  + 'rowboat camel elephant').split(' '))

/** Every icon name this file can answer with; a test checks them against the drawn set. */
export const itemIconNames = new Set([...ownName, ...Object.values(equipmentIcons), ...magicIcons.map(([, icon]) => icon), ...Object.values(categoryIcons)])

const slug = (name: string) => name.toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
const equipmentIcon = (id: string) => ownName.has(id) ? id : Object.hasOwn(equipmentIcons, id) ? equipmentIcons[id] : undefined
const magicIcon = (id: string) => magicIcons.find(([words]) => words.test(id))?.[1]

function accentOf(id: string, magic: boolean) {
  const named = accents.find(([words]) => words.test(id))?.[1]
  if (named || !magic) return named ?? plainAccent
  // Nothing in the name says what it does: spread the colours so a row of potions or rings can be told apart.
  let sum = 0
  for (const letter of id) sum = (sum * 31 + letter.charCodeAt(0)) >>> 0
  return magicAccents[sum % magicAccents.length]
}

/** The icon for a bag, shop or catalog item. Unknown hand-made things get a pouch so every row lines up. */
export function itemLook(item: Pick<InventoryItem, 'name' | 'ref' | 'base' | 'category' | 'note' | 'tool' | 'bonus'>): ItemLook {
  const [, kind, id] = /^srd-5\.2\.1:(equipment|magic):(.+)$/.exec(item.ref ?? '') ?? []
  // "Longsword +1" is drawn as the plain weapon it is made from.
  const base = item.base?.split(':').at(-1)
  const magic = kind === 'magic' || Boolean(item.bonus)
  const key = id ?? slug(item.name)
  const icon = (base && equipmentIcon(base)) || (kind === 'magic' ? magicIcon(key) : equipmentIcon(key))
    || (item.note !== undefined ? 'scroll' : item.tool === 'thievesTools' ? 'thieves-tools' : undefined)
    || (item.category && Object.hasOwn(categoryIcons, item.category) ? categoryIcons[item.category] : 'pouch')
  return { icon, accent: accentOf(key, magic), magic }
}
