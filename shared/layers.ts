/**
 * Board layers (0.21): three fixed layers per scene.
 *   background  the map and set dressing; locked from the start
 *   board       tokens and objects in play (every piece's default)
 *   dm          what players never see: traps, an ambush, notes on the map
 * The DM hides or locks a layer per scene and may lift the background above the tokens
 * (roofs, tree tops). Players never receive pieces on a hidden layer, except their own creatures.
 */
export const layers = ['background', 'board', 'dm'] as const
export type Layer = typeof layers[number]
export const layerNames: Record<Layer, string> = { background: 'พื้นหลัง', board: 'กระดาน', dm: 'DM' }
export type LayerSettings = {
  /** Layers players do not see (the DM layer is always hidden from them). */
  hidden?: Layer[]
  /** Layers no one can pick or drag; undefined means the background only. */
  locked?: Layer[]
  /** The background drawn above the tokens (roofs, canopies). */
  backgroundAbove?: boolean
}

export const isLayer = (value: unknown): value is Layer => typeof value === 'string' && (layers as readonly string[]).includes(value)
export const layerOf = (piece: { layer?: Layer }) => piece.layer ?? 'board'
export const lockedLayers = (settings?: LayerSettings): Layer[] => settings?.locked ?? ['background']
export const isLocked = (settings: LayerSettings | undefined, piece: { layer?: Layer }) => lockedLayers(settings).includes(layerOf(piece))
/** Hidden from players: the DM layer always, and any layer the DM hid. */
export const hiddenLayer = (settings: LayerSettings | undefined, layer: Layer) => layer === 'dm' || Boolean(settings?.hidden?.includes(layer))

type Piece = { layer?: Layer }
type SceneLike = { tokens: (Piece & { actorId: string })[]; objects?: (Piece & { ownerId?: string })[]; layers?: LayerSettings }

/**
 * A scene as a player may know it: tokens and objects on hidden layers are left out, except creatures the
 * player owns (they still see their own token). Used for snapshots, vision, lights and the fogged map,
 * so a hidden torch does not light anything for players either.
 */
export function sceneForPlayer<S extends SceneLike>(scene: S, actors: { id: string; ownerId: string }[], memberId: string): S {
  const settings = scene.layers
  const mine = new Set(actors.filter(actor => actor.ownerId === memberId).map(actor => actor.id))
  return {
    ...scene,
    tokens: scene.tokens.filter(token => !hiddenLayer(settings, layerOf(token)) || mine.has(token.actorId)),
    ...(scene.objects ? { objects: scene.objects.filter(object => !hiddenLayer(settings, layerOf(object))) } : {})
  }
}
/** Creatures players cannot see in a scene because of layers (for the turn order and names). */
export function hiddenCreatures(scene: SceneLike, actors: { id: string; ownerId: string }[], memberId: string) {
  const shown = new Set(sceneForPlayer(scene, actors, memberId).tokens.map(token => token.actorId))
  return new Set(scene.tokens.filter(token => !shown.has(token.actorId)).map(token => token.actorId))
}
