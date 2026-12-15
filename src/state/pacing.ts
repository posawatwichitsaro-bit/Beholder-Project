import { useLayoutEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import type { Actor, DamageEvent, Roll, Snapshot } from '../../shared/model.ts'
import { landsWithHp, whenReleased } from '../features/dice/dice3d/waiting.ts'
import { usePrefs } from './prefs.ts'
import type { AttackPace } from './prefs.ts'

/**
 * Attack pacing (0.22). The server settles an attack at once; every screen plays it in steps:
 *   d20 lands  →  "โดน!" / "พลาด" / "คริติคอล!" on the target  →  damage dice  →  the number pops and HP drains.
 * Times count from when this device received the hit (the server's clock may differ).
 *
 * 0.32.1 (owner's rule): with auto damage, nothing derived from the new HP shows to a viewer before that viewer's own
 * damage dice are done. Rather than each panel holding its own number, the table holds a creature's whole "vitals"
 * (below) once, per viewer, and every panel reads the held room (`useHeldRoom`, used by Table): board, Initiative, token
 * card, sheet, combat panel and target picker, Death Saves, pending saves, loot. HP changed by hand or applied from the
 * DM queue keeps the paced moment; with reduced motion there is nothing to wait for and it all shows at once.
 */
export const paceTimes: Record<AttackPace, { strike: number; damage: number }> = {
  normal: { strike: 1100, damage: 2300 },
  slow: { strike: 1650, damage: 3450 },
  fast: { strike: 0, damage: 0 }
}
export const currentPace = () => paceTimes[usePrefs.getState().attackPace]

/** Everything on a creature that damage can change: HP, Temp HP, falling (life, Death Saves), conditions and effects
 * (Concentration and its pending CON save, and the spells it ends on others), and a fallen monster's loot. */
export const vitalKeys = ['hp', 'tempHp', 'life', 'successes', 'failures', 'conditions', 'effects', 'lootable', 'lootResult'] as const
export type Vitals = Partial<Record<typeof vitalKeys[number], unknown>>
type Viewed = { sheet?: Vitals; view?: Vitals }
export const vitalsOf = (item: object): Vitals => Object.fromEntries(vitalKeys.map(key => [key, (item as Record<string, unknown>)[key]]))
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * What a viewer sees instead of the real vitals. `until` (ms, this device's clock) ends a paced hold; `waits` counts
 * holds that end when this screen's damage dice are done, each with a safety deadline in `safety`.
 * Several holds on one creature keep the oldest vitals until the last of them ends.
 */
type Hold = Viewed & { until: number; waits: number; safety: number; gen: number }
/** How long a dice-bound hold may last at most, whatever happens to the dice (hidden tab, blocked bundle, a long queue). */
export const hpSafety = 15000

const holds = new Map<string, Hold>()
const listeners = new Set<() => void>()
let gens = 0
/** Bumped on every change, so a held room is worked out again only when something changed. */
let version = 0
const notify = () => { version++; for (const listener of listeners) listener() }
const later = (delay: number) => setTimeout(notify, Math.max(0, delay) + 20)
const active = (held: Hold | undefined, now = Date.now()): held is Hold => Boolean(held && (held.until > now || (held.waits > 0 && held.safety > now)))

export const hpHolds = {
  /** The vitals this viewer sees for a creature now, if they are held. */
  get(actorId: string, now = Date.now()) { const held = holds.get(actorId); return active(held, now) ? held : undefined },
  /** Hold until `until`. `quiet` (during a render) leaves telling the listeners to the caller. */
  hold(actorId: string, before: Viewed, until: number, quiet = false) {
    const held = holds.get(actorId)
    holds.set(actorId, active(held) ? { ...held, until: Math.max(held.until, until) } : { ...before, until, waits: 0, safety: 0, gen: ++gens })
    version++
    later(until - Date.now())
    if (!quiet) notify()
  },
  /** Hold until the returned function is called (or `hpSafety` passes). */
  holdForDice(actorId: string, before: Viewed, quiet = false) {
    const held = holds.get(actorId)
    const safety = Date.now() + hpSafety
    const next = active(held) ? { ...held, waits: held.waits + 1, safety: Math.max(held.safety, safety) } : { ...before, until: 0, waits: 1, safety, gen: ++gens }
    holds.set(actorId, next)
    version++
    later(hpSafety)
    if (!quiet) notify()
    let done = false
    return () => {
      if (done) return
      done = true
      const now = holds.get(actorId)
      // A hold that ran out and was started anew belongs to other dice.
      if (now?.gen !== next.gen) return
      holds.set(actorId, { ...now, waits: Math.max(0, now.waits - 1) })
      notify()
    }
  },
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
  get version() { return version },
  clear() { holds.clear(); notify() }
}

/** The room as this viewer should see it now: held creatures keep their old vitals (same object when nothing is held). */
export function withHolds(room: Snapshot, now = Date.now()): Snapshot {
  const ids = [...holds.keys()].filter(id => hpHolds.get(id, now))
  if (!ids.length) return room
  const swap = <T extends { id: string }>(list: T[], side: 'sheet' | 'view') => list.map(item => {
    const held = ids.includes(item.id) ? holds.get(item.id)?.[side] : undefined
    return held ? { ...item, ...held } as T : item
  })
  return { ...room, actors: swap(room.actors, 'sheet'), publicActors: swap(room.publicActors, 'view') }
}

/** When each damage event's number pops on this screen (for "−N" over the token and ☠), by event id. */
export const useDamageLanded = create<{ landed: Record<string, number> }>(() => ({ landed: {} }))
const landNow = (id: string) => useDamageLanded.setState(state => ({ landed: { ...state.landed, [id]: Date.now() } }))

/**
 * The auto damage roll behind a damage event (0.32.1 r3): written in the same command as its roll, a moment later.
 * None for HP changed by hand or a hit the DM applied from the queue (`queued`: seen waiting there).
 */
export function autoDamageFor(rolls: Roll[], event: Pick<DamageEvent, 'actorId' | 'at'>, queued: ReadonlySet<string>) {
  for (let index = rolls.length - 1; index >= 0; index--) {
    const roll = rolls[index]
    if (landsWithHp(roll) && !queued.has(roll.id) && roll.targetId === event.actorId && roll.at !== undefined && roll.at <= event.at && event.at - roll.at < 2000) return roll
  }
  return undefined
}

const motion = () => !usePrefs.getState().reduceMotion && !(typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches)
const viewedOf = (room: Snapshot, id: string): Viewed => {
  const sheet = room.actors.find(actor => actor.id === id)
  const view = room.publicActors.find(actor => actor.id === id)
  return { sheet: sheet && vitalsOf(sheet), view: view && vitalsOf(view) }
}

/**
 * The held room for the table (call once, in Table). New damage events are read during render, so the new vitals
 * never reach the screen for a frame. Creatures whose vitals changed in the same snapshot (a spell that ended with the
 * caster's Concentration) are held with the hit. Dice-bound holds end when DiceReveal releases the damage roll.
 */
export function useHeldRoom(room: Snapshot): Snapshot {
  const [, rerender] = useState(0)
  const memory = useRef<{ events?: Set<string>; rolls?: Set<string>; queued: Set<string>; raw?: Snapshot; shown?: Snapshot
    cache?: { room: Snapshot; version: number; at: number; held: Snapshot }; dice: { rollId: string; done: () => void }[]; landed: string[] }>({ queued: new Set(), dice: [], landed: [] })
  useLayoutEffect(() => hpHolds.subscribe(() => rerender(value => value + 1)), [])
  const mind = memory.current
  for (const roll of room.combatQueue ?? []) if (roll.applied === false) mind.queued.add(roll.id)
  for (const roll of room.rolls) if (roll.applied === false) mind.queued.add(roll.id)
  const events = room.scenes.flatMap(scene => scene.damageEvents ?? [])
  if (!mind.events || !mind.rolls) {
    mind.events = new Set(events.map(event => event.id))
    mind.rolls = new Set(room.rolls.map(roll => roll.id))
  } else if (mind.raw !== room) {
    const freshEvents = events.filter(event => !mind.events!.has(event.id))
    const freshRolls = room.rolls.filter(roll => !mind.rolls!.has(roll.id))
    for (const event of freshEvents) mind.events.add(event.id)
    for (const roll of freshRolls) mind.rolls.add(roll.id)
    // Auto damage: new hits the server already took off (not ones waiting in the DM queue).
    const hits = freshRolls.filter(roll => landsWithHp(roll) && !mind.queued.has(roll.id))
    if (hits.length || freshEvents.length) {
      const before = mind.shown ?? room
      const previous = mind.raw ?? room
      // Whoever's vitals changed in this snapshot goes with it: the target (HP, Temp HP, Death Saves even when no HP
      // was left to lose) and others (a spell that ended with the caster's Concentration).
      const changed = [...new Set([...room.actors, ...room.publicActors].filter(actor => {
        const old = previous.actors.find(item => item.id === actor.id) ?? previous.publicActors.find(item => item.id === actor.id)
        return old && !same(vitalsOf(old), vitalsOf(actor))
      }).map(actor => actor.id))]
      const reduced = !motion()
      for (const roll of hits) {
        const mine = freshEvents.filter(event => autoDamageFor([roll], event, mind.queued))
        if (reduced) { mind.landed.push(...mine.map(event => event.id)); continue }
        for (const id of new Set([roll.targetId!, ...changed])) mind.dice.push({ rollId: roll.id, done: hpHolds.holdForDice(id, viewedOf(before, id), true) })
        for (const event of mine) mind.dice.push({ rollId: roll.id, done: () => landNow(event.id) })
      }
      // HP changed by hand, or applied from the queue: the paced moment, as before.
      const byHand = freshEvents.filter(event => !hits.some(roll => autoDamageFor([roll], event, mind.queued)))
      const { damage: wait } = currentPace()
      if (byHand.length && wait && !hits.length) for (const id of new Set([...byHand.map(event => event.actorId), ...changed])) hpHolds.hold(id, viewedOf(before, id), Date.now() + wait, true)
      for (const event of byHand) setTimeout(() => landNow(event.id), wait)
    }
  }
  mind.raw = room
  const now = Date.now()
  const cached = mind.cache && mind.cache.room === room && mind.cache.version === hpHolds.version && !anyEnded(mind.cache.at, now)
  const held = cached ? mind.cache!.held : withHolds(room, now)
  mind.cache = { room, version: hpHolds.version, at: now, held }
  mind.shown = held
  // After DiceReveal (a child) has put this snapshot's rolls on hold: end each dice-bound hold when its roll is out.
  useLayoutEffect(() => {
    for (const { rollId, done } of mind.dice.splice(0)) {
      let stop = () => {}
      let ended = false
      let safety: ReturnType<typeof setTimeout> | undefined
      const end = () => { if (ended) return; ended = true; stop(); clearTimeout(safety); done() }
      safety = setTimeout(end, hpSafety)
      stop = whenReleased(rollId, end)
    }
    for (const id of mind.landed.splice(0)) landNow(id)
  })
  return held
}

/** Whether a paced or safety deadline passed between two moments (the held room must be worked out again). */
function anyEnded(from: number, to: number) {
  for (const held of holds.values()) for (const end of [held.until, held.safety]) if (end > from && end <= to) return true
  return false
}

/**
 * A sheet sent while its creature is held must not write the held vitals back over the real ones (0.32.1 r4): any vital
 * the sender left as it was shown goes out with its true value. Values the user really changed go out as typed.
 */
export function unheldCommand<T extends Record<string, unknown>>(command: T, room: Pick<Snapshot, 'actors'> | undefined): T {
  if (command.type !== 'sheet' || typeof command.actorId !== 'string' || !command.sheet || typeof command.sheet !== 'object') return command
  const held = hpHolds.get(command.actorId)?.sheet
  const actor = room?.actors.find(item => item.id === command.actorId) as Actor | undefined
  if (!held || !actor) return command
  const sheet = { ...(command.sheet as Record<string, unknown>) }
  for (const key of vitalKeys) if (key in held && same(sheet[key], held[key])) sheet[key] = (actor as Record<string, unknown>)[key]
  return { ...command, sheet }
}
