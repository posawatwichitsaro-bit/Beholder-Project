import { hiddenCreatures, sceneForPlayer } from '../shared/layers.ts'
import { sizes, controlsActor } from '../shared/model.ts'
import type { Actor, Member, Roll, Room, Scene, Snapshot, TokenRole } from '../shared/model.ts'
import { hasCondition } from '../shared/effects.ts'
import type { Effect } from '../shared/model.ts'
import { blindedOn, playerView, tokenSeen, wallsForPlayer } from '../shared/vision.ts'
import { monsterPortrait } from '../shared/catalogArt.ts'
import { worldMapFor } from '../shared/worldMaps.ts'

/** What each seat gets to see of a room. Everything sent to a player goes through `snapshot`. */

export function withTokenRoles(scene: Scene, actors: Actor[]) {
  const owners = new Map(actors.filter(actor => actor.kind === 'pc').map(actor => [actor.id, actor.ownerId]))
  const main = new Set(scene.tokens.filter(token => token.role === 'character').map(token => owners.get(token.actorId)))
  return scene.tokens.map(token => {
    const owner = owners.get(token.actorId)
    if (!owner || token.role) return token
    const role: TokenRole = main.has(owner) ? 'companion' : 'character'
    main.add(owner)
    return { ...token, role }
  })
}

/** Log entries this seat may see: everything without a scene, plus the scene players can see (all scenes for the DM). */
export function visibleLog(room: Room, me: Member) {
  return (room.log ?? []).filter(entry => (me.role === 'dm' || !entry.sceneId || entry.sceneId === room.activeSceneId) &&
    (!entry.to || me.role === 'dm' || entry.to === me.id || entry.fromId === me.id))
}

export function visibleRolls(room: Room, me: Member) {
  const visible = new Set(room.scenes.filter(scene => scene.id === room.activeSceneId).flatMap(scene => scene.tokens.map(token => token.actorId)))
  return room.rolls.filter(roll => (!roll.privateTo || roll.privateTo === me.id) &&
    (me.role === 'dm' || !roll.targetId || visible.has(roll.targetId)))
}

/** Effects a player may see: everything except DM-only ones. */
const visibleEffects = (effects: Effect[] | undefined, dm: boolean) => dm ? effects : effects?.filter(effect => !effect.hidden)
/** 0.20: a monster's AC, and what changes it, stay with the DM. */
const withoutAc = (effects: Effect[] | undefined) => effects?.map(({ ac: _ac, ...effect }) => effect)

/** What `me` may see of the room. `allRolls` keeps every roll instead of the last 40 (the older pages of the roll history). */
export function snapshot(room: Room, me: Member, allRolls = false): Snapshot {
  const publicMember = ({ id, name, role }: Member): Member => ({ id, name, role })
  const dm = me.role === 'dm'
  // DM notes (0.13) never leave the server for players.
  const scenes = (dm ? room.scenes : room.scenes.filter(scene => scene.id === room.activeSceneId)).map(({ dmNotes, ...scene }) => ({
    ...scene, ...(dm && dmNotes ? { dmNotes } : {}), tokens: withTokenRoles(scene, room.actors), objects: dm ? scene.objects : scene.objects?.map(object => object.kind === 'container' ? {
      ...object, items: !object.open || object.lock?.locked ? [] : object.items,
      lock: object.lock && { ...object.lock, tried: object.lock.tried.filter(id => room.actors.some(actor => actor.id === id && actor.ownerId === me.id)) }
    } : object.kind === 'shop' && !object.open ? { ...object, items: [] } : object)
  }))
  // 0.21: players never get pieces on hidden layers (their own creatures excepted); vision and lights use what is left.
  const layerHidden = new Set<string>()
  if (!dm) for (const view of scenes) {
    const source = room.scenes.find(item => item.id === view.id)!
    for (const actorId of hiddenCreatures(source, room.actors, me.id)) layerHidden.add(actorId)
    Object.assign(view, sceneForPlayer(view, room.actors, me.id))
  }
  // Vision on: a player gets the tokens and objects their own tokens can see, their explored squares,
  // walls with secret doors shown as plain wall, and no darkness or other players' memories.
  if (!dm) for (const view of scenes) {
    const vision = view.vision
    if (!vision) continue
    if (!vision.enabled) { view.vision = { enabled: false, ambient: vision.ambient }; continue }
    const seen = playerView(view, room.actors, me.id)
    const owned = (actorId: string) => room.actors.some(actor => actor.id === actorId && controlsActor(actor, me.id))
    view.tokens = view.tokens.filter(token => {
      const actor = room.actors.find(item => item.id === token.actorId)
      return owned(token.actorId) || (actor && tokenSeen(token, sizes[actor.size], seen.visible))
    })
    view.objects = view.objects?.filter(object => tokenSeen(object, Math.max(object.width, object.height), seen.visible))
    view.view = { visible: [...seen.visible], dimmed: [...seen.dimmed], darkvision: [...seen.darkvision], explored: vision.explored?.[me.id] ?? [] }
    view.vision = { enabled: true, ambient: vision.ambient, walls: wallsForPlayer(vision.walls), lights: vision.lights }
  }
  // 0.32.2: a player whose creatures on a scene are all Blinded gets only the creatures they control on its board
  // (no other token or object, so nothing to read off the page); the turn order still lists everyone, as with Invisible.
  if (!dm) for (const view of scenes) {
    const source = room.scenes.find(item => item.id === view.id)!
    if (!blindedOn(source, room.actors, me.id)) continue
    view.tokens = view.tokens.filter(token => room.actors.some(actor => actor.id === token.actorId && controlsActor(actor, me.id)))
    if (view.objects) view.objects = []
  }
  // Opportunity Attack cards go only to whoever controls the creature that may strike.
  if (!dm) for (const view of scenes) if (view.combat?.prompts) {
    view.combat = { ...view.combat, prompts: view.combat.prompts.filter(prompt => room.actors.some(actor => actor.id === prompt.attackerId && controlsActor(actor, me.id))) }
  }
  // Creatures in a fight here stay listed (the turn order) even when unseen; the board still leaves them out.
  const visible = new Set(scenes.flatMap(scene => [...scene.tokens.map(token => token.actorId), ...(scene.combat?.order.map(entry => entry.actorId) ?? [])]))
  // 0.21: a creature hidden on a layer is not even in the players' turn order until the DM reveals it.
  for (const actorId of layerHidden) visible.delete(actorId)
  // Invisible creatures leave the map for other players: no token, so no position. They still show in the turn order.
  if (!dm) {
    const unseen = new Set(room.actors.filter(actor => !controlsActor(actor, me.id) && hasCondition(actor, 'Invisible')).map(actor => actor.id))
    if (unseen.size) for (const scene of scenes) scene.tokens = scene.tokens.filter(token => !unseen.has(token.actorId))
  }
  const active = scenes.find(scene => scene.id === room.activeSceneId)
  // On a vision scene, names of creatures this player cannot see become "บางสิ่ง" in rolls and the log.
  const onMap = new Set(active?.tokens.map(token => token.actorId) ?? [])
  // 0.21: creatures hidden on a layer are "บางสิ่ง" too (the fight's opening line lists everyone).
  const unseen = [...new Set([...(!dm && active?.view ? room.actors.filter(actor => actor.ownerId !== me.id && !onMap.has(actor.id) &&
    room.scenes.find(scene => scene.id === room.activeSceneId)?.tokens.some(token => token.actorId === actor.id)).map(actor => actor.name) : []),
    ...room.actors.filter(actor => layerHidden.has(actor.id)).map(actor => actor.name)])]
    .sort((a, b) => b.length - a.length) // longest first: "Goblin 10" before "Goblin 1"
  const mask = (text: string) => unseen.reduce((value, name) => name ? value.split(name).join('บางสิ่ง') : value, text)
  const controlled = new Set(room.actors.filter(actor => controlsActor(actor, me.id)).map(actor => actor.id))
  const rolls = visibleRolls(room, me).map(roll => {
    const view = unseen.length ? { ...roll, label: mask(roll.label), outcome: roll.outcome && mask(roll.outcome) } : roll
    if (!view.attack?.mastery || (view.sourceId && controlled.has(view.sourceId))) return view
    const { mastery: _mastery, ...attack } = view.attack
    return { ...view, attack }
  })
  return {
    id: room.id, name: room.name, revision: room.revision, landed: room.landed?.[me.id], me: publicMember(me), members: room.members.map(publicMember),
    activeSceneId: room.activeSceneId, scenes, invite: dm ? room.invite : undefined, dmInvite: dm ? room.dmInvite : undefined,
    actors: room.actors.filter(actor => dm || actor.ownerId === me.id || (controlsActor(actor, me.id) && visible.has(actor.id)))
      .map(({ dmNotes, ...actor }) => ({ ...actor, ...(dm && dmNotes ? { dmNotes } : {}), portrait: actor.portrait ?? monsterPortrait(actor.monsterReference?.id), effects: visibleEffects(actor.effects, dm) })),
    publicActors: room.actors.filter(actor => dm || visible.has(actor.id)).map(({ id, name, kind, size, portrait, monsterReference, hp, maxHp, tempHp, life, lootResult, conditions, effects, ac, ownerId, temp, placedBy }) => {
      // 0.20: everyone sees player characters' AC; a monster's (and, 0.27, any Temp creature's) only the DM and its controller.
      const showAc = dm || (kind === 'pc' && !temp) || controlsActor({ ownerId, temp, placedBy }, me.id)
      // 0.31 (QA): the same creatures' HP numbers stay secret too; the bar keeps its share (above 0 stays above 0).
      const hpNow = showAc ? { hp, maxHp, tempHp } : { hp: hp <= 0 ? 0 : Math.max(1, Math.round(hp / Math.max(1, maxHp) * 100)), maxHp: 100, tempHp: 0, hpHidden: true as const }
      return { id, name, kind, size, portrait: portrait ?? monsterPortrait(monsterReference?.id), ...hpNow, lootResult, conditions,
        effects: showAc ? visibleEffects(effects, dm) : withoutAc(visibleEffects(effects, dm)), lootable: kind === 'monster' && life === 'dead', ...(showAc ? { ac } : {}) }
    }),
    templates: dm ? room.templates : [],
    rolls: allRolls ? rolls : rolls.slice(-40),
    log: visibleLog(room, me).slice(-80).map(entry => unseen.length ? { ...entry, text: mask(entry.text) } : entry),
    settings: room.settings,
    music: room.music,
    // 0.19: Cutscenes are the DM's. A player gets only the one being presented.
    handouts: dm ? room.handouts : room.handouts?.filter(item => item.id === room.presenting?.handoutId),
    presenting: room.presenting && room.handouts?.some(item => item.id === room.presenting!.handoutId) ? room.presenting : undefined,
    encounters: dm ? room.encounters : undefined,
    worldMaps: room.worldMaps?.flatMap(map => worldMapFor(map, me) ?? []),
    presentingMap: room.presentingMap && room.worldMaps?.some(map => map.id === room.presentingMap!.mapId && worldMapFor(map, me)) ? room.presentingMap : undefined,
    combatQueue: dm && active ? rolls.filter((roll, index) =>
      (roll.sceneId === active.id || (!roll.sceneId && active.tokens.some(token => token.actorId === roll.targetId))) &&
      !roll.undone && (roll.applied === false || (roll.cast && !roll.cast.resolved) || (index >= rolls.length - 40 && openOffer(room, roll)))) : undefined
  }
}

/** A failed save's condition button (0.14 also on the DM's card): open until applied or dismissed. */
function openOffer(room: Room, roll: Roll) {
  const offer = roll.offer
  if (!offer || offer.dismissed) return false
  const target = room.actors.find(actor => actor.id === offer.targetId)
  return Boolean(target && !target.effects?.some(effect => effect.condition === offer.condition && effect.sourceId === offer.sourceId))
}
