import { create } from 'zustand'
import type { LogEntry, Roll } from '../../../../shared/model.ts'

/**
 * Rolls whose dice (3D or the flat die) are still travelling or queued on this screen. Everything that tells a
 * result keeps quiet about exactly these: the small label by the board (RollFeed), the dice history, the Adventure Log,
 * the Action Bar's result card, the DM's latest results, and the rider offers after a hit. The DM's queue keeps
 * such a result's place as "กำลังทอย…" with no numbers. Damage already taken off waits for its own dice and for
 * the HP drop on the board, whichever is later (DiceReveal).
 * A roll nobody holds shows at once: reduced motion and historical rolls need no special case.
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

/**
 * New rolls as the throws to play: rolls made together (`batch`) of one sort — the asks, the saves, the damage — are
 * thrown in one go, each with its own dice, and come out when they all rest. Five goblins must not queue up five times.
 */
export function throwsOf(rolls: Roll[]) {
  const throws: { roll: Roll; mates: Roll[] }[] = []
  const shared = new Map<string, { roll: Roll; mates: Roll[] }>()
  for (const roll of rolls) {
    const key = roll.batch && roll.batch + (roll.cast ? ':ask' : roll.applied === undefined ? ':save' : ':damage')
    const lead = key ? shared.get(key) : undefined
    if (lead) { lead.mates.push(roll); continue }
    const entry = { roll, mates: [] as Roll[] }
    throws.push(entry)
    if (key) shared.set(key, entry)
  }
  return throws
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
/** The flat die (no 3D, or 3D failed) has landed and its total starts to pop (dice.css: dice-tumble .75s). */
export const flatLanding = 750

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
