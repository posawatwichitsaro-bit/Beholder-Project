import { create } from 'zustand'
import type { Scene, Snapshot } from '../../shared/model.ts'
import { currentRoom } from './roomStore.ts'
import { sendCommand } from './useCommand.ts'
import type { Command } from './useCommand.ts'

export type Square = { x: number; y: number }
/** Tokens let go on the board: where each was picked up and where it was dropped. */
export type DroppedToken = { id: string; from: Square; to: Square }
/** `revision`: the room the server made of it. Until a snapshot that new arrives, the drop is what the board shows. */
type Drop = { key: number; sceneId: string; to: Map<string, Square>; revision?: number }

/**
 * Drops the server has not confirmed on this screen yet, oldest first. A dropped token stays where it was let go: the
 * board draws the scene through `withDrops`, so no older snapshot, push or poll puts it back meanwhile. A drop ends when
 * a snapshot that has it arrives, or at once when the server refuses it.
 */
export const useDrops = create<{ drops: readonly Drop[] }>(() => ({ drops: [] }))
let lastKey = 0
const forget = (key: number) => useDrops.setState(state => ({ drops: state.drops.filter(drop => drop.key !== key) }))
const waiting = (drop: Drop, revision: number) => drop.revision === undefined || drop.revision > revision

/** The scene as this screen shows it: tokens with an unconfirmed drop stand on their (last) dropped square. */
export function withDrops<T extends Pick<Scene, 'id' | 'tokens'>>(scene: T, drops: readonly Drop[], revision: number): T {
  const to = new Map<string, Square>()
  for (const drop of drops) if (drop.sceneId === scene.id && waiting(drop, revision)) for (const [id, at] of drop.to) to.set(id, at)
  if (!to.size) return scene
  return { ...scene, tokens: scene.tokens.map(token => to.has(token.id) ? { ...token, ...to.get(token.id)! } : token) }
}

/** Move tokens to where they were dropped, shown there at once. */
export async function dropTokens(sceneId: string, tokens: DroppedToken[]): Promise<boolean> {
  if (!tokens.length) return true
  const key = ++lastKey
  const drop: Drop = { key, sceneId, to: new Map(tokens.map(token => [token.id, token.to])) }
  const { revision } = currentRoom()
  useDrops.setState(state => ({ drops: [...state.drops.filter(item => waiting(item, revision)), drop] }))
  let confirmed = false
  const sent = await sendCommand(room => moveCommand(room, sceneId, tokens), undefined, receipt => {
    if (typeof receipt.revision !== 'number') return
    confirmed = true
    useDrops.setState(state => ({ drops: state.drops.map(item => item.key === key ? { ...item, revision: receipt.revision as number } : item) }))
  }, () => forget(key))
  if (!confirmed) forget(key)
  return sent
}

/**
 * The drop as a step from where the server has the tokens when it goes out, so it ends on the dropped square even when
 * an earlier drop was refused or someone else moved the token meanwhile. Undefined: it already stands there. A group that
 * no longer keeps its shape on the server moves by the distance it was dragged.
 */
export function moveCommand(room: Pick<Snapshot, 'scenes'>, sceneId: string, tokens: DroppedToken[]): Command | undefined {
  const served = new Map(room.scenes.find(scene => scene.id === sceneId)?.tokens.map(token => [token.id, token]))
  const steps = tokens.map(({ id, from, to }) => { const at = served.get(id) ?? from; return { x: to.x - at.x, y: to.y - at.y } })
  const together = steps.every(step => step.x === steps[0].x && step.y === steps[0].y)
  const step = together ? steps[0] : { x: tokens[0].to.x - tokens[0].from.x, y: tokens[0].to.y - tokens[0].from.y }
  if (!step.x && !step.y) return undefined
  return { type: 'moveTokens', sceneId, tokenIds: tokens.map(token => token.id), dx: step.x, dy: step.y }
}
