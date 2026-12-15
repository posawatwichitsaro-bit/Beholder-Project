import { create } from 'zustand'
import { usePrefs } from './prefs.ts'
import type { AttackPace } from './prefs.ts'

/**
 * Attack pacing (0.22). The server settles an attack at once; every screen plays it in steps:
 *   d20 lands  →  "โดน!" / "พลาด" / "คริติคอล!" on the target  →  damage dice  →  the number pops and HP drains.
 * HP shown on the board, the turn bar, the token card and the sheets waits for its moment (sheet forms keep the true value).
 * Damage already taken off by the server (auto damage) has its moment when this screen's damage dice are done
 * (0.32.1 r3, owner's decision): the board holds it with `holdForDice` until DiceReveal releases that roll.
 * Times count from when this device received the hit (the server's clock may differ).
 */
export const paceTimes: Record<AttackPace, { strike: number; damage: number }> = {
  normal: { strike: 1100, damage: 2300 },
  slow: { strike: 1650, damage: 3450 },
  fast: { strike: 0, damage: 0 }
}
export const currentPace = () => paceTimes[usePrefs.getState().attackPace]

/**
 * HP to show instead of the real value. `until` (ms, this device's clock) ends a paced hold; `waits` counts holds that
 * end when this screen's damage dice are done (0.32.1 r3), each with its own safety deadline in `safety`.
 * Several holds on one creature keep the oldest HP until the last of them ends.
 */
type Hold = { hp: number; until: number; waits: number; safety: number; gen: number }
const active = (held: Hold | undefined, now = Date.now()): held is Hold => Boolean(held && (held.until > now || (held.waits > 0 && held.safety > now)))
/** How long a dice-bound hold may last at most, whatever happens to the dice (hidden tab, blocked bundle, a long queue). */
export const hpSafety = 15000
export const useHpHold = create<{
  holds: Record<string, Hold>; tick: number
  hold: (actorId: string, hp: number, until: number) => void
  /** Hold until the returned function is called (or `hpSafety` passes). */
  holdForDice: (actorId: string, hp: number) => () => void
}>((set, get) => {
  let gens = 0
  const rerender = (delay: number) => setTimeout(() => set(state => ({ tick: state.tick + 1 })), Math.max(0, delay) + 20)
  return {
    holds: {},
    tick: 0,
    hold: (actorId, hp, until) => {
      set(state => {
        const held = state.holds[actorId]
        return { holds: { ...state.holds, [actorId]: active(held) ? { ...held, until: Math.max(held.until, until) } : { hp, until, waits: 0, safety: 0, gen: ++gens } } }
      })
      // Release: one re-render when the hold ends.
      rerender(until - Date.now())
    },
    holdForDice: (actorId, hp) => {
      const safety = Date.now() + hpSafety
      let gen = 0
      set(state => {
        const held = state.holds[actorId]
        const next = active(held) ? { ...held, waits: held.waits + 1, safety: Math.max(held.safety, safety) } : { hp, until: 0, waits: 1, safety, gen: ++gens }
        gen = next.gen
        return { holds: { ...state.holds, [actorId]: next } }
      })
      rerender(hpSafety)
      let done = false
      return () => {
        if (done) return
        done = true
        const held = get().holds[actorId]
        // A hold that ran out and was started anew belongs to other dice.
        if (held?.gen === gen) set(state => ({ holds: { ...state.holds, [actorId]: { ...held, waits: Math.max(0, held.waits - 1) } }, tick: state.tick + 1 }))
      }
    }
  }
})

/** The HP to show for a creature right now. */
export function shownHp(actorId: string, hp: number, holds = useHpHold.getState().holds) {
  const held = holds[actorId]
  return active(held) ? held.hp : hp
}

/** shownHp for a component: it re-renders when a hold starts or ends. */
export function useShownHp() {
  const holds = useHpHold(state => state.holds)
  useHpHold(state => state.tick)
  return (actorId: string, hp: number) => shownHp(actorId, hp, holds)
}
