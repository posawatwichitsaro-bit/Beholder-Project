import { create } from 'zustand'
import type { Roll } from '../../../../shared/model.ts'

/**
 * Rolls whose 3D dice are still travelling or queued. The small label by the
 * board (RollFeed), the dice history and the Adventure Log keep quiet about
 * exactly these, so a roll nobody holds shows at once: no animation, a failed one and a skipped one need no special case.
 */
export const useWaiting = create<{ ids: ReadonlySet<string> }>(() => ({ ids: new Set() }))

export function hold(ids: string[]) {
  if (ids.length) useWaiting.setState(state => ({ ids: new Set([...state.ids, ...ids]) }))
}

export function release(ids: string[]) {
  if (ids.some(id => useWaiting.getState().ids.has(id))) {
    useWaiting.setState(state => ({ ids: new Set([...state.ids].filter(id => !ids.includes(id))) }))
  }
}

/** Only the newest three reveals wait their turn. Older ones lose the animation, never the result. */
export function enqueue<T>(queue: T[], fresh: T[]) {
  const all = [...queue, ...fresh]
  return { queue: all.slice(-3), skipped: all.slice(0, -3) }
}

/** Which labels may appear now. `pending` keeps the rest, in the order they arrived. */
export function readyLabels(pending: Map<string, Roll>, rolls: Roll[], waiting: ReadonlySet<string>) {
  const ready: Roll[] = []
  for (const [id, roll] of pending) {
    if (waiting.has(id)) continue
    pending.delete(id)
    ready.push(rolls.find(item => item.id === id) ?? roll)
  }
  return ready
}

/** An attack, and the damage that follows it, keeps the pace of the strike on the board. */
export const inAttack = (roll: Pick<Roll, 'sourceId' | 'targetId'>) => Boolean(roll.sourceId && roll.targetId)

/** Damage the server has already taken off: its result belongs to the moment HP drops on the board, not to its dice. */
export const landsWithHp = (roll: Pick<Roll, 'sourceId' | 'targetId' | 'applied'>) => inAttack(roll) && roll.applied === true

/** Milliseconds a settled result stays readable before it fades. Shorter while more rolls wait. */
export const readingTime = (celebrate: boolean, queued: boolean) => (celebrate ? 2100 : 1300) - (queued ? 600 : 0)
export const fadeTime = 450
/** If the dice have not started, or not finished, by now, the result stops waiting for them. */
export const loadLimit = 2500
export const rollLimit = 3600
