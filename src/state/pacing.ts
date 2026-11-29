import { create } from 'zustand'
import { usePrefs } from './prefs.ts'
import type { AttackPace } from './prefs.ts'

/**
 * Attack pacing (0.22). The server settles an attack at once; every screen plays it in steps:
 *   d20 lands  →  "โดน!" / "พลาด" / "คริติคอล!" on the target  →  damage dice  →  the number pops and HP drains.
 * HP shown on the board, the turn bar and the token card waits for its moment; sheets keep the true value.
 * Times count from when this device received the hit (the server's clock may differ).
 */
export const paceTimes: Record<AttackPace, { strike: number; damage: number }> = {
  normal: { strike: 1100, damage: 2300 },
  slow: { strike: 1650, damage: 3450 },
  fast: { strike: 0, damage: 0 }
}
export const currentPace = () => paceTimes[usePrefs.getState().attackPace]

type Hold = { hp: number; until: number }
/** HP to show instead of the real value until `until` (ms, this device's clock). */
export const useHpHold = create<{ holds: Record<string, Hold>; hold: (actorId: string, hp: number, until: number) => void; tick: number }>(set => ({
  holds: {},
  tick: 0,
  hold: (actorId, hp, until) => {
    set(state => ({ holds: { ...state.holds, [actorId]: state.holds[actorId] && state.holds[actorId].until > Date.now() ? { ...state.holds[actorId], until } : { hp, until } } }))
    // Release: one re-render when the hold ends.
    setTimeout(() => set(state => ({ tick: state.tick + 1 })), Math.max(0, until - Date.now()) + 20)
  }
}))

/** The HP to show for a creature right now. */
export function shownHp(actorId: string, hp: number, holds = useHpHold.getState().holds) {
  const held = holds[actorId]
  return held && held.until > Date.now() ? held.hp : hp
}
