import { create } from 'zustand'
import type { LogEntry, Roll } from '../../../../shared/model.ts'

/**
 * Rolls whose dice (3D or the flat die) are still travelling or queued on this screen. Everything that tells a
 * result keeps quiet about exactly these: the small label by the board (RollFeed), the dice history, the Adventure Log,
 * the Action Bar's result card, the DM's latest results, and the rider offers after a hit. The DM's queue keeps
 * such a result's place as "กำลังทอย…" with no numbers. Damage already taken off waits for its own dice and for
 * the HP drop on the board, whichever is later (DiceReveal).
 * A roll nobody holds shows at once: reduced motion, a failed load and a skipped reveal need no special case.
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

/**
 * The damage roll, still rolling on this screen, that took off the HP of a damage event (0.32.1 r3): auto damage is
 * written in the same command as its roll, a moment later. None for HP changed by hand, from the queue after the dice,
 * or with no dice moving here (reduced motion): those keep the paced moment.
 */
export function rollingDamageFor(rolls: Roll[], event: { actorId: string; at: number }, waiting: ReadonlySet<string>) {
  for (let index = rolls.length - 1; index >= 0; index--) {
    const roll = rolls[index]
    if (landsWithHp(roll) && roll.targetId === event.actorId && waiting.has(roll.id) && roll.at !== undefined && roll.at <= event.at && event.at - roll.at < 2000) return roll
  }
  return undefined
}

/** Calls `done` once the roll no longer waits on this screen (at once if it does not). Returns a cancel. */
export function whenReleased(id: string, done: () => void) {
  if (!useWaiting.getState().ids.has(id)) { done(); return () => {} }
  const stop = useWaiting.subscribe(state => {
    if (state.ids.has(id)) return
    stop()
    done()
  })
  return stop
}

/** Milliseconds a settled result stays readable before it fades. Shorter while more rolls wait. */
export const readingTime = (celebrate: boolean, queued: boolean) => (celebrate ? 2100 : 1300) - (queued ? 600 : 0)
export const fadeTime = 450
/** If the dice have not started, or not finished, by now, the result stops waiting for them. */
export const loadLimit = 2500
/** The flat die (no 3D, or 3D failed) has landed and its total starts to pop (dice.css: dice-tumble .75s). */
export const flatLanding = 750
export const rollLimit = 3600

/**
 * The time of the oldest roll still waiting, if any. Log lines from then on that tell what a roll did
 * (HP lost, combat lines) wait with it: the server writes them in the same command as the roll, a moment later.
 */
export function waitingSince(rolls: Roll[], waiting: ReadonlySet<string>) {
  let since: number | undefined
  for (const roll of rolls) if (waiting.has(roll.id) && roll.at !== undefined && (since === undefined || roll.at < since)) since = roll.at
  return since
}
export const logWaits = (entry: Pick<LogEntry, 'kind' | 'at'>, since: number | undefined) =>
  since !== undefined && (entry.kind === 'hp' || entry.kind === 'combat') && entry.at >= since
