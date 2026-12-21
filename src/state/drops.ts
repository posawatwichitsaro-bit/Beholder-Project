import { create } from 'zustand'
import type { Scene } from '../../shared/model.ts'
import { commandId } from '../lib/api.ts'
import { currentRoom, useRoomStore } from './roomStore.ts'
import { sendCommand } from './useCommand.ts'
import type { Command } from './useCommand.ts'

export type Square = { x: number; y: number }
/** A token or object let go on the board: where it was picked up and where it was dropped. */
export type Dropped = { id: string; from: Square; to: Square }
/** `key`: its command id. `revision`: the room the server made of it, once the reply says so. */
type Drop = { key: string; sceneId: string; to: Map<string, Square>; revision?: number }

/**
 * Drops the server has not confirmed on this screen yet, oldest first. A dropped piece stays where it was let go: the
 * board draws the scene through `withDrops`, so no older snapshot, push or poll puts it back meanwhile. A drop ends when
 * a snapshot that has it arrives (it names the drop's command id in `landed`, so a slow reply holds nothing up), or at
 * once when the server refuses it. From then on the board shows whatever the snapshots say.
 */
export const useDrops = create<{ drops: readonly Drop[] }>(() => ({ drops: [] }))
const forget = (key: string) => useDrops.setState(state => ({ drops: state.drops.filter(drop => drop.key !== key) }))
useRoomStore.subscribe(({ room }) => {
  const { drops } = useDrops.getState()
  if (room?.landed && drops.some(drop => room.landed!.includes(drop.key))) useDrops.setState({ drops: drops.filter(drop => !room.landed!.includes(drop.key)) })
})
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

/** The command names the squares themselves, so the server can take it on any later room and it still ends there. */
async function drop(sceneId: string, pieces: Dropped[], command: Command): Promise<boolean> {
  const key = commandId()
  const { revision } = currentRoom()
  useDrops.setState(state => ({ drops: [...state.drops.filter(item => waiting(item, revision)),
    { key, sceneId, to: new Map(pieces.map(piece => [piece.id, piece.to])) }] }))
  let confirmed = false
  const sent = await sendCommand({ ...command, commandId: key }, undefined, receipt => {
    if (typeof receipt.revision !== 'number') return
    confirmed = true
    useDrops.setState(state => ({ drops: state.drops.map(item => item.key === key ? { ...item, revision: receipt.revision as number } : item) }))
  }, () => forget(key))
  if (!confirmed) forget(key)
  return sent
}
