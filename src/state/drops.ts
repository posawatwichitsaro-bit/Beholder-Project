import { create } from 'zustand'
import { landedKept } from '../../shared/model.ts'
import type { Scene } from '../../shared/model.ts'
import { api, commandId } from '../lib/api.ts'
import { currentRoom, roomPath, useRoomStore } from './roomStore.ts'
import { sendCommand } from './useCommand.ts'
import type { Command } from './useCommand.ts'

export type Square = { x: number; y: number }
/** A token or object let go on the board: where it was picked up and where it was dropped. */
export type Dropped = { id: string; from: Square; to: Square }
/**
 * `key`: its command id. `after`: this member's newest drop the screen knew of when it was let go.
 * `revision`: the room the server made of it, once the server has told us. `walk`: for an arrow step, those it belongs to.
 */
type Drop = { key: string; after?: string; sceneId: string; to: Map<string, Square>; revision?: number; walk?: Walk }

/**
 * Drops the server has not confirmed on this screen yet, oldest first. A dropped piece stays where it was let go: the
 * board draws the scene through `withDrops`, so no older snapshot, push or poll puts it back meanwhile. A drop ends when
 * a snapshot that has it arrives (it names the drop's command id in `landed`, so a slow reply holds nothing up; see
 * `skipped` for the rest), or at once when the server refuses it. From then on the board shows whatever the snapshots say.
 */
export const useDrops = create<{ drops: readonly Drop[] }>(() => ({ drops: [] }))
const forget = (key: string) => useDrops.setState(state => ({ drops: state.drops.filter(drop => drop.key !== key) }))
useRoomStore.subscribe(({ room }, { room: before }) => {
  if (!room || room === before || !useDrops.getState().drops.length) return
  const landed = room.landed ?? []
  if (useDrops.getState().drops.some(drop => landed.includes(drop.key))) useDrops.setState(state => ({ drops: state.drops.filter(drop => !landed.includes(drop.key)) }))
  void askSkipped()
})

/**
 * `landed` names only the member's last drops, and every tab of theirs adds to it. While it still reaches back to
 * `after`, a drop it does not name is not in the room yet. Once it no longer does, the drop may have come and gone.
 */
const skipped = (drop: Drop, landed: readonly string[]) => drop.revision === undefined && !landed.includes(drop.key) &&
  (drop.after ? !landed.includes(drop.after) : landed.length >= landedKept)
let asking = false
/** Ask the server which of the drops our snapshots skipped past it has made. Unanswered, the next snapshot or poll asks again. */
async function askSkipped() {
  if (asking) return
  asking = true
  try {
    for (;;) {
      const { room } = useRoomStore.getState()
      const ids = room ? useDrops.getState().drops.filter(drop => skipped(drop, room.landed ?? [])).map(drop => drop.key) : []
      if (!room || !ids.length) return
      const made = new Map((await api<{ id: string; revision: number }[]>(roomPath(room.id) + '/drops?ids=' + ids.join(','))).map(item => [item.id, item.revision]))
      if (made.size) useDrops.setState(state => ({ drops: state.drops.map(drop => made.has(drop.key) ? { ...drop, revision: made.get(drop.key) } : drop) }))
      // A snapshot that came while we asked may already have more of them.
      if (useRoomStore.getState().room === room) return
    }
  } catch { /* offline */ } finally { asking = false }
}
const waiting = (drop: Drop, revision: number) => drop.revision === undefined || drop.revision > revision

/** The scene as this screen shows it: pieces with an unconfirmed drop stand on their (last) dropped square. */
export function withDrops<T extends Pick<Scene, 'id' | 'tokens' | 'objects'>>(scene: T, drops: readonly Drop[], revision: number): T {
  const to = new Map<string, Square>()
  for (const drop of drops) if (drop.sceneId === scene.id && waiting(drop, revision)) for (const [id, at] of drop.to) to.set(id, at)
  if (!to.size) return scene
  const placed = <P extends { id: string }>(piece: P): P => to.has(piece.id) ? { ...piece, ...to.get(piece.id)! } : piece
  return { ...scene, tokens: scene.tokens.map(placed), ...(scene.objects ? { objects: scene.objects.map(placed) } : {}) }
}

/** Move tokens to where they were dropped, shown there at once. */
export const dropTokens = (sceneId: string, tokens: Dropped[]) =>
  drop(sceneId, tokens, { type: 'moveTokens', sceneId, tokens: tokens.map(({ id, to }) => ({ id, ...to })) })

/** The same for an object. */
export const dropObject = (sceneId: string, object: Dropped) =>
  drop(sceneId, [object], { type: 'moveObject', sceneId, objectId: object.id, ...object.to })

/**
 * A drop's command names the squares themselves, so the server can take it on any later room and it still ends there.
 * A step's is relative (`walk`): refused, it takes the unanswered steps after it along.
 */
async function drop(sceneId: string, pieces: Dropped[], command: Command, walk?: Walk): Promise<boolean> {
  const key = commandId()
  const { revision, landed } = currentRoom()
  useDrops.setState(state => ({ drops: [...state.drops.filter(item => waiting(item, revision)),
    { key, after: landed?.at(-1), sceneId, to: new Map(pieces.map(piece => [piece.id, piece.to])), walk }] }))
  const failed = () => {
    if (!walk) { forget(key); return }
    walk.stopped = true
    useDrops.setState(state => ({ drops: state.drops.filter(item => item.walk !== walk || item.revision !== undefined) }))
  }
  let confirmed = false
  const sent = await sendCommand({ ...command, commandId: key }, undefined, receipt => {
    if (typeof receipt.revision !== 'number') return
    confirmed = true
    useDrops.setState(state => ({ drops: state.drops.map(item => item.key === key ? { ...item, revision: receipt.revision as number } : item) }))
  }, failed, walk && (() => !walk.stopped && useRoomStore.getState().room?.activeSceneId === sceneId))
  if (!confirmed) failed()
  return sent
}

/** Arrow steps shown but not answered yet; a key pressed (or repeating) beyond that is ignored, never saved for later. */
export const stepLimit = 5
/** Steps that stand on each other: once one is refused, those after it are not sent. */
type Walk = { waiting: number; stopped: boolean }
let walk: Walk = { waiting: 0, stopped: false }

/**
 * One square with an arrow key, shown at once like a drop. Every square is still its own `stepCharacter`, in order with
 * whatever else is pressed, so the server counts the walk square by square. False when it was ignored or did not happen.
 */
export async function stepToken(sceneId: string, tokenId: string, by: Square): Promise<boolean> {
  const { room } = useRoomStore.getState()
  const served = room?.activeSceneId === sceneId && room.scenes.find(scene => scene.id === sceneId)
  if (!room || !served) return false
  if (walk.stopped) walk = { waiting: 0, stopped: false }
  const mine = walk
  if (mine.waiting >= stepLimit) return false
  const from = withDrops(served, useDrops.getState().drops, room.revision).tokens.find(token => token.id === tokenId)
  if (!from) return false
  mine.waiting++
  try {
    return await drop(sceneId, [{ id: tokenId, from, to: { x: from.x + by.x, y: from.y + by.y } }],
      { type: 'stepCharacter', sceneId, tokenId, dx: by.x, dy: by.y }, mine)
  } finally { mine.waiting-- }
}
