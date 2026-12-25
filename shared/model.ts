import type { WeaponMastery } from './weaponMastery.ts'
import type { CustomAction } from './actions.ts'
import type { Layer, LayerSettings } from './layers.ts'
import type { Handout, Presenting } from './handouts.ts'
import type { Encounter } from './encounters.ts'
import type { PresentingMap, WorldMap } from './worldMaps.ts'
import type { Coins, ShopItem } from './shop.ts'
import type { Area } from './area.ts'
import type { ActorVision, SceneVision } from './vision.ts'
import type { TurnUse } from './economy.ts'
import type { CharacterCalculations, CheckBonus, Skill } from './characterStats.ts'

export const abilities = ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'] as const
export const damageKinds = {
  untyped: ['ทั่วไป', '#f8f0df'], bludgeoning: ['กระแทก', '#dfc298'], piercing: ['แทง', '#e9c7c0'],
  slashing: ['ฟัน', '#ff9c9c'], fire: ['ไฟ', '#ff884e'], cold: ['เย็น', '#91ddff'],
  lightning: ['สายฟ้า', '#ffdb69'], acid: ['กรด', '#bfe76f'], poison: ['พิษ', '#91e58f'],
  thunder: ['เสียง', '#c5b4ff'], radiant: ['แสง', '#ffe69f'], necrotic: ['เนโครติก', '#d5b5ed'],
  force: ['พลังเวท', '#86f0e6'], psychic: ['จิต', '#f5a0da']
} as const
export type DamageKind = keyof typeof damageKinds
export type DamageEvent = { id: string; actorId: string; amount: number; kind: DamageKind; at: number }
export const sizes = { Tiny: 0.5, Small: 1, Medium: 1, Large: 2, Huge: 3, Gargantuan: 4 }
export type Ability = typeof abilities[number]
export type Size = keyof typeof sizes
export type Member = { id: string; name: string; role: 'dm' | 'player' }
export type Account = { email: string; name: string }
/** One row of the lobby's "my tables" list (GET /api/account/rooms). */
export type TableSummary = {
  id: string; name: string; role: Member['role']
  /** Scene players currently see, if any. */
  sceneName?: string
  /** Thumbnail of the active scene's map; served only to seated members. */
  mapUrl?: string
  members: { name: string; role: Member['role']; online: boolean }[]
  /** ISO time of the last change at the table. */
  updatedAt: string
}
export type Sheet = {
  name: string; kind: 'pc' | 'monster'; size: Size; speed: number
  classLevel: string; abilities: Record<Ability, number>; proficiency: number
  skills: string; saves: string; hp: number; maxHp: number; tempHp: number; ac: number
  initiative: number; attack: number; damage: string; spellAttack: number; spellDC: number
  attacks?: { name: string; bonus: number; damage: string; damageKind?: DamageKind; notes?: string
    /** 0.29: the ability in its damage (STR, or DEX for Finesse / ranged), and the properties the add-ons read. Unset = read from notes. */
    ability?: Ability; light?: boolean; finesse?: boolean; ranged?: boolean; mastery?: WeaponMastery }[]
  spells: string; slots: string; conditions: string
  portrait?: string
  /** Where a monster sheet came from: the stat block text, its SRD page, and the catalog id / D&D Beyond page when imported from the SRD catalog. */
  monsterReference?: { statBlock: string; page?: number; id?: string; url?: string }
  inventory?: InventoryItem[]
  itemProficiency?: ItemProficiency
  lootDc?: number
  lootSkill?: LootSkill
  calculations?: CharacterCalculations
  skillChecks?: Partial<Record<Skill, CheckBonus>>
  savingThrows?: Partial<Record<Ability, CheckBonus>>
  characterDetails?: { species?: string; background?: string; hitDice?: string; defenses?: string }
  successes: number; failures: number; life: 'active' | 'dying' | 'stable' | 'dead'
  /** Class resources (Rage, Focus Points…) and Hit Dice spent since the last Long Rest. */
  resources?: ClassResource[]
  /** 0.31: the creature's own actions (shared/actions.ts). */
  customActions?: CustomAction[]
  hitDiceSpent?: Partial<Record<HitDie, number>>
  /** Conditions with a source, an end and saves (see shared/effects.ts); plain ones stay in `conditions`. */
  effects?: Effect[]
  /**
   * Slots spent beyond a maximum that was lowered since, by spell level (4 spent, then a maximum of 2: 2 here), so raising
   * it again does not hand them back. Gone after a rest, or when that level is set by hand.
   */
  slotsOver?: Record<string, number>
  /** Warlock Pact Magic kept apart from `slots` ("L3 2/2"): back on every Short Rest. Older single-class Warlocks keep it in `slots`. */
  pactSlots?: string
  /** Magical Cunning used since the last Long Rest. */
  cunningUsed?: boolean
  /** Experience points (rooms that level by XP). */
  xp?: number
  /** SRD subclass and feats picked when levelling; a few have effects worked out for you (shared/progression.ts). */
  subclass?: string
  feats?: string[]
  /** Weapon attacks per Attack action, when the DM sets it (else Multiattack or Extra Attack decide). */
  attacksPerAction?: number
  /** Vision range, Darkvision and a carried light (the DM sets these; players can light or put out their own light). */
  vision?: ActorVision
  /** SRD spells on this sheet (0.13): cantrips, and leveled spells marked prepared or always prepared. `spells` stays as free notes. */
  spellbook?: KnownSpell[]
  /** The DM's secret notes on this sheet (0.13): stripped from every player's snapshot. */
  dmNotes?: string
  /** 0.23: named dice formulas kept with the character ("Sneak Attack" 3d6), rolled from the dice bar. */
  savedRolls?: { name: string; formula: string }[]
  /** Coin purse (0.15, shared/shop.ts): its owner and the DM may change it by hand. */
  coins?: Coins
  /** The player's own D&D Beyond character page (shared/beyondUpdate.ts beyondLink): a link to open, never fetched. */
  beyondUrl?: string
}
/** One spell on a sheet, by catalog id (public/data/srd-spells.json). */
export type KnownSpell = { id: string; prepared?: boolean; always?: boolean }
/**
 * One condition from one source. Poisoned from two sources is two effects shown as one mark;
 * ending one leaves the other. `concentration` ties it to the source's Concentration.
 */
export type Effect = {
  id: string
  condition: string
  /** Exhaustion level. */
  level?: number
  sourceId?: string
  sourceLabel?: string
  concentration?: boolean
  /** Ends at the start or end of `actorId`'s turn, after `turns` such turns (1 = the next one). */
  ends?: { at: 'start' | 'end'; actorId: string; turns: number }
  /** Repeat save at the start or end of the affected creature's own turn; success ends it. */
  save?: { ability: Ability; dc: number; at: 'start' | 'end' }
  /** A save waiting to be rolled: a repeat save, or a Concentration check after damage. */
  pending?: { ability: Ability; dc: number; reason: 'repeat' | 'concentration' }
  /** Only the DM sees it. */
  hidden?: boolean
  /** 0.20: damage rolled and taken at the start or end of the creature's own turn (Bleeding, Burning…). */
  damage?: { formula: string; kind: DamageKind; at: 'start' | 'end' }
  /** 0.20: a change to AC while it lasts (Shield +5, Shield of Faith +2, a penalty as a negative number). */
  ac?: number
}
export type HitDie = 'd6' | 'd8' | 'd10' | 'd12'
/** What a Short Rest gives back: all uses, one use, or nothing (Long Rest only). */
export type ShortRestRecovery = 'all' | 'one' | 'none'
export type ClassResource = { name: string; max: number; used: number; short: ShortRestRecovery }
export type Actor = Sheet & { id: string; ownerId: string; temp?: true; templateId?: string; lootResult?: LootResult
  /** 0.27: who put a Temp creature on the map; only they (and the DM) run it and see its sheet. */
  placedBy?: string }
export type Template = { id: string; sheet: Sheet }
export type Library = { name: string; sheets: Template[]; objects: SavedObject[] }
export type MapAsset = { id: string; mime: string }
export const tokenRoleLabels = { character: 'Character Token', companion: 'Companion Token' } as const
export type TokenRole = keyof typeof tokenRoleLabels
/** `facing` (0.14): which way the token looks, in degrees (0 east, 90 south), one of 8 directions; aims a Bullseye Lantern's cone. */
export type Token = { id: string; actorId: string; x: number; y: number; role?: TokenRole; copyShared?: boolean; facing?: number
  /** 0.21: background, board (default) or the DM's hidden layer. */
  layer?: Layer
  /** 0.22, the look only (rules keep the sheet's Size): drawn size in feet, rotation in degrees, mirrored. */
  size?: number; rotation?: number; flip?: boolean }
export type ItemProficiency = { thievesTools: boolean; sleight: boolean; investigation: boolean; perception: boolean }
export type LootSkill = 'investigation' | 'perception'
export type LootResult = { passed: boolean; total: number; searcher: string; found: { name: string; quantity: number }[] }
export type InventoryItem = {
  id: string; name: string; description: string; image?: string
  quantity?: number; tool?: 'thievesTools'; lootTier?: 'basic' | 'bonus'
  /** Set when the item came from the SRD item catalog: the template id and a few facts shown with it. */
  ref?: string; category?: string; rarity?: string; attunement?: boolean; weight?: number
  /** A +1/+2/+3 weapon, armor, shield or ammunition: the magic bonus, and the plain catalog item it is made from. */
  bonus?: number; base?: string
  /** A light source in a bag (Torch, Lamp, Lantern, Candle) that is burning: the carrier sheds its light. */
  lit?: boolean
  /** 0.19: a note (letter, diary page, clue). Its text, read in the เอกสาร panel; the item's name is its title. */
  note?: string
}
/** Longest note text (0.19). */
export const noteLimit = 6000
export type ObjectKind = 'container' | 'prop' | 'structure' | 'item' | 'shop'
export const objectLabels: Record<ObjectKind, string> = {
  container: 'กล่อง', prop: 'ของประกอบฉาก', structure: 'สิ่งก่อสร้าง', item: 'ไอเทม', shop: 'ร้านค้า'
}
export type SceneObject = {
  id: string; name: string; description: string; image?: string
  /** 0.22: picture rotation in degrees and mirroring (its footprint is width × height). */
  rotation?: number; flip?: boolean
  /** The name bar is not drawn on the board (the name stays in lists and dialogs). */
  nameHidden?: true
  /** 0.21: background, board (default) or the DM's hidden layer. */
  layer?: Layer
  ownerId?: string; temp?: true; copyShared?: boolean
  /** The full inventory item an `item` object stands for, so picking it up keeps its catalog facts. */
  item?: InventoryItem
  /** A pile of dropped things on the floor: removed once it is empty. */
  pile?: true
  x: number; y: number; width: number; height: number
} & (
  { kind: 'container'; open: boolean; items: InventoryItem[]; lock?: { dc: number; locked: boolean; tried: string[]; last?: { total: number; passed: boolean } } }
  | { kind: 'structure'; hp: number; maxHp: number; ac: number; cover: 0 | 2 | 5 | 99 }
  /** A shop (0.15): wares with prices; `markup` is a percent on every price. Players buy only while it is open. */
  | { kind: 'shop'; open: boolean; items: ShopItem[]; markup?: number }
  | { kind: 'item' | 'prop' }
)
export type ObjectDefinition = Pick<SceneObject, 'name' | 'description' | 'image' | 'width' | 'height' | 'nameHidden'> & (
  { kind: 'container'; items: Omit<InventoryItem, 'id'>[]; lockDc?: number }
  | { kind: 'structure'; hp: number; ac: number; cover: 0 | 2 | 5 | 99 }
  | { kind: 'shop'; items: Omit<ShopItem, 'id'>[]; markup?: number }
  | { kind: 'item' | 'prop' }
)
/** How a map picture is cut into squares, in its own pixels. */
export type MapGrid = Pick<Scene, 'cell' | 'originX' | 'originY'>
/** A new scene's grid, before anyone lined it up. */
export const defaultGrid: MapGrid = { cell: 48, originX: 0, originY: 0 }
export type SavedObject = { id: string; definition: ObjectDefinition }

export function objectOwner(object: SceneObject, members: Member[]) {
  return object.temp ? undefined : object.ownerId ?? members.find(member => member.role === 'dm')?.id
}

export function objectDefinition(object: SceneObject): ObjectDefinition {
  const { kind, name, description, image, width, height, nameHidden } = object
  const fields = { name, description, image, width, height, ...(nameHidden ? { nameHidden } : {}) }
  if (kind === 'container') return {
    ...fields, kind, items: object.items.map(({ id: _id, ...item }) => item), lockDc: object.lock?.locked ? object.lock.dc : undefined
  }
  if (kind === 'structure') return { ...fields, kind, hp: object.maxHp, ac: object.ac, cover: object.cover }
  if (kind === 'shop') return { ...fields, kind, items: object.items.map(({ id: _id, ...item }) => item), markup: object.markup }
  return { ...fields, kind }
}

export type Combat = {
  /** 0.29: tells one encounter from the next in the same scene (old hits never offer riders in a new fight). */
  id?: string
  order: { actorId: string; initiative: number }[]; turn: number; round: number
  deathSaveAt?: string
  /** Feet the creature whose turn it is has moved this turn (diagonals count 5 ft, 2024 rules). */
  moved?: { actorId: string; turnKey: string; feet: number }
  /** Action, Bonus Action and Reaction use per creature (shared/economy.ts); a creature's entry resets when its turn starts. */
  uses?: Record<string, TurnUse>
  /** Opportunity Attacks waiting for an answer this turn: the creature that may strike and the one that left its reach. */
  prompts?: { id: string; attackerId: string; targetId: string; at: number }[]
}
export function nextLivingTurn(combat: Combat, isDead: (actorId: string) => boolean) {
  for (let offset = 1; offset <= combat.order.length; offset++) {
    const step = combat.turn + offset
    const turn = step % combat.order.length
    if (!isDead(combat.order[turn].actorId)) return { turn, round: combat.round + Math.floor(step / combat.order.length) }
  }
}
/** XP waiting for the DM after a fight: the total from defeated monsters and who fought. */
export type XpAward = { total: number; actorIds: string[]; at: number }
/** One undo step: the units a command changed, with their old value and the fingerprint the command left (server/undo.ts). */
export type UndoStep = { at: number; label: string; units: { key: string; before: unknown; after: number }[]; rollIds?: string[]
  /** 0.27: when the step moved a fight's turn on, the creature whose turn it ended (kept for undo and redo alike). */
  ended?: string
  /** 0.31: rolls this step made, so a rider or Weapon Mastery taken on one joins the same step (one undo per action). */
  madeRolls?: string[]
  /** 0.31: an action's step: it goes back whole, on every creature it touched, whoever runs them now. */
  whole?: true }
export type Scene = {
  /** XP from the last fight, until the DM shares it out or skips it. */
  xpAward?: XpAward
  id: string; name: string; cell: number; originX: number; originY: number
  /** The DM's secret notes on this scene (0.13): stripped from every player's snapshot. */
  dmNotes?: string
  /** 0.21: which layers players see, which are locked, and whether the background sits above the tokens. */
  layers?: LayerSettings
  map?: MapAsset; tokens: Token[]; combat?: Combat; objects?: SceneObject[]
  /** Who fought in this scene's last encounter, pre-selected for the next one. */
  lastParticipants?: string[]
  damageEvents?: DamageEvent[]; areaEffect?: { area: Area; kind: DamageKind; at: number }
  /** Walls, doors, light, darkness and what each player has explored (see shared/vision.ts). */
  vision?: SceneVision
  /** Difficult Terrain squares ("x,y"): moving into one costs 5 ft more. */
  terrain?: string[]
  /** Sent to a player only: what their tokens see on this scene right now, as "x,y" cells. */
  view?: { visible: string[]; dimmed: string[]; darkvision: string[]; explored: string[] }
}
/** The label of a Death Save, by which a screen knows whose fate waits for these dice (state/pacing.ts). */
export const deathSaveLabel = (name: string) => 'Death save · ' + name
export type Roll = {
  id: string; name: string; label: string; formula: string; faces: number[]
  total: number; modifier: number; outcome?: string; targetId?: string; applied?: boolean
  cast?: { ability: Ability; dc: number; targetId: string; damage?: string; half: boolean; resolved?: boolean
    /** The condition a failed save gives (0.13): the save result offers a button to apply it. */
    condition?: string; spell?: string; concentration?: boolean; damageKind?: DamageKind
    /** 0.30: the target saves with whichever of these is better for it (Grapple, Shove: STR or DEX). */
    bestOf?: Ability[] }
  /** On a failed spell save: the condition its caster's side may apply with one click. */
  offer?: { condition: string; targetId: string; sourceId: string; label: string; concentration?: boolean; dismissed?: boolean
    /** 0.31: only the DM applies or dismisses it (Hide's Invisible). */
    dmOnly?: boolean }
  critical?: boolean; privateTo?: string; sceneId?: string; sourceId?: string; damageKind?: DamageKind
  /** 0.29: a weapon attack roll in a fight: what an On-hit Rider needs (shared/combatRiders.ts), and the riders taken on it. */
  attack?: { mastery?: { kind: WeaponMastery; modifier: number; dc: number; damageKind?: DamageKind; used?: boolean }; weaponIndex?: number; melee: boolean; sneakable: boolean; turnKey: string; riders?: ('sneakAttack' | 'divineSmite' | 'huntersMark')[]; offHand?: boolean }
  /** 0.29: Pending Damage the DM rejected ("ไม่เกิดผล"): no HP lost, kept in the log. */
  rejected?: boolean
  /** When the roll happened (ms). Older rolls have none. */
  at?: number
  /** The DM took this roll back (0.12 undo): it stays in the log, struck through. */
  undone?: boolean
  /** Rolls made together for several creatures (an area's saves, the DM's "all"): their dice are thrown once on screen. */
  batch?: string
  /** 0.32: an ability check by this creature (against `dc` when known), for Tactical Mind; `tactical` once it was used. */
  check?: { actorId: string; dc?: number; tactical?: boolean }
}
/**
 * One line of the Adventure Log besides rolls: chat, scene changes, combat
 * milestones, HP changes and arrivals. Entries tied to a scene (`sceneId`)
 * are shown to players only while that scene is the one they can see.
 */
export type LogEntry = {
  id: string; at: number; kind: 'chat' | 'scene' | 'combat' | 'hp' | 'join'
  text: string; name?: string; sceneId?: string
  /** A whisper (0.12): only the sender, this member and the DM see it. */
  to?: string; fromId?: string
}
export type Room = {
  id: string; name: string; invite: string; dmInvite?: string; revision: number; members: (Member & { profileId?: string })[]
  activeSceneId?: string; scenes: Scene[]; actors: Actor[]; templates: Template[]; rolls: Roll[]
  log?: LogEntry[]
  /** Each member's undo steps, newest last (server/undo.ts); never sent in snapshots. */
  undoSteps?: Record<string, UndoStep[]>
  /** What each member undid and may redo (0.13); never sent in snapshots. */
  redoSteps?: Record<string, UndoStep[]>
  /** The last board drops taken from each member, as command ids, newest last; a snapshot carries only the viewer's own. */
  landed?: Record<string, string[]>
  /** Table rules the DM can switch. autoDamage: a hit applies its damage without waiting for the DM. */
  /**
   * Table rules the DM can switch. autoDamage: a hit applies its damage without waiting for the DM.
   * encumbrance (on unless false): carrying capacity limits Speed. advancement: level by milestone (default) or by XP.
   */
  settings?: { autoDamage?: boolean; encumbrance?: boolean; advancement?: 'milestone' | 'xp' }
  /** Handouts (0.14, shared/handouts.ts); players are sent only their own. */
  handouts?: Handout[]
  presenting?: Presenting
  /** Prepared encounters (0.15, shared/encounters.ts): DM only, never sent to players. */
  encounters?: Encounter[]
  /** World maps (0.16, shared/worldMaps.ts); players get only shared ones and their visible pins. */
  worldMaps?: WorldMap[]
  /** Background music (0.20): the DM's songs, and what plays for everyone (`startedAt` in ms; the clients work out the position). */
  music?: RoomMusic
  /** A world map the DM has open full screen for everyone. */
  presentingMap?: PresentingMap
}
/** How many of a member's drops a snapshot names. A screen that missed more asks for the rest (GET …/drops). */
export const landedKept = 25
export type Snapshot = Omit<Room, 'invite' | 'dmInvite' | 'actors' | 'members' | 'landed'> & {
  /** Command ids of the viewer's own last drops (`landedKept`) that this snapshot already has, newest last. */
  landed?: string[]
  me: Member; members: Member[]; invite?: string; dmInvite?: string; actors: Actor[]
  publicActors: (Pick<Actor, 'id' | 'name' | 'kind' | 'size' | 'portrait' | 'hp' | 'maxHp' | 'tempHp' | 'lootResult' | 'conditions' | 'effects'> & { lootable?: boolean; ac?: number
    /** 0.31: a creature whose HP the viewer may not read (a monster for a player): hp is a percentage of maxHp 100. */
    hpHidden?: true })[]
  combatQueue?: Roll[]
}
export function blankSheet(kind: Sheet['kind'] = 'pc'): Sheet {
  return {
    name: '', kind, size: 'Medium', speed: 30, classLevel: '', proficiency: 2,
    abilities: { STR: 10, DEX: 10, CON: 10, INT: 10, WIS: 10, CHA: 10 },
    skills: '', saves: '', maxHp: 10, hp: 10, tempHp: 0, ac: 10,
    initiative: 0, attack: 0, damage: '1d6', spellAttack: 0, spellDC: 10,
    spells: '', slots: '', conditions: '', successes: 0, failures: 0, life: 'active'
  }
}

/** A room's songs and what is playing (0.20). */
export type MusicTrack = { id: string; name: string; mime: string }
export type RoomMusic = {
  tracks: MusicTrack[]
  playing?: { trackId: string; startedAt: number; loop: boolean }
}

/**
 * 0.27: whether a member (not the DM, who controls everything) runs this creature and gets its full sheet:
 * their own characters and companions, and Temp creatures they placed. Temp creatures from before 0.27
 * (no `placedBy`) are the DM's alone.
 */
export function controlsActor(actor: Pick<Actor, 'ownerId' | 'temp' | 'placedBy'>, memberId: string) {
  return Boolean(memberId) && (actor.ownerId === memberId || (actor.temp === true && actor.placedBy === memberId))
}
