import { useLayoutEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import type { DamageEvent, Roll, Snapshot } from '../../shared/model.ts'
import { conditionBase, formatConditions, parseConditions } from '../../shared/conditions.ts'
import type { ActiveCondition } from '../../shared/conditions.ts'
import { landsWithHp, whenReleased } from '../features/dice/dice3d/waiting.ts'
import { usePrefs } from './prefs.ts'
import type { AttackPace } from './prefs.ts'
import { controlsActor, deathSaveLabel } from '../../shared/model.ts'
import { blindedOn } from '../../shared/vision.ts'

/**
 * Attack pacing (0.22). The server settles an attack at once; every screen plays it in steps:
 *   d20 lands  →  "โดน!" / "พลาด" / "คริติคอล!" on the target  →  damage dice  →  the number pops and HP drains.
 * Times count from when this device received the hit (the server's clock may differ).
 *
 * 0.32.1 (owner's rule): with auto damage, nothing derived from the new HP shows to a viewer before that viewer's own
 * damage dice are done. Rather than each panel holding its own number, the table holds a creature's whole "vitals"
 * (below) once, per viewer, and every panel reads the held room (`useHeldRoom`, used by Table): board, Initiative, token
 * card, sheet, combat panel and target picker, Death Saves, pending saves, loot. A hit the DM applies from the queue
 * waits for the same dice and nothing else (loop r3): where they rest already, it shows at once. HP changed by hand
 * keeps the paced moment; with reduced motion there is nothing to wait for and dice results show at once.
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
/** Safety timeout for a hold without a roll subscription. Subscribed holds wait for release. */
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
  /** A bound roll releases on landing or unmount. Unbound holds have a safety timeout. */
  holdForDice(actorId: string, before: Viewed, quiet = false, bound = false) {
    const held = holds.get(actorId)
    const safety = bound ? Infinity : Date.now() + hpSafety
    const next = active(held) ? { ...held, waits: held.waits + 1, safety: Math.max(held.safety, safety) } : { ...before, until: 0, waits: 1, safety, gen: ++gens }
    holds.set(actorId, next)
    version++
    if (!bound) later(hpSafety)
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
  /** The user's own accepted write shows at once on a held creature: their change, made on the held vitals. */
  accept(command: Record<string, unknown>, written: Written) {
    const held = holds.get(written.actorId)
    if (!active(held)) return
    holds.set(written.actorId, { ...held, sheet: changedOn(command, written.base, held.sheet), view: changedOn(command, written.base, held.view) })
    notify()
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

/** Hits seen waiting in the DM queue in `before` that `now` has settled: their damage dice were thrown earlier. */
export function settledHits(before: Pick<Snapshot, 'rolls' | 'combatQueue'>, now: Pick<Snapshot, 'rolls' | 'combatQueue'>): Roll[] {
  const waiting = new Map([...before.rolls, ...before.combatQueue ?? []].filter(roll => roll.applied === false && roll.targetId).map(roll => [roll.id, roll]))
  for (const roll of [...now.rolls, ...now.combatQueue ?? []]) if (roll.applied === false || roll.rejected || roll.undone) waiting.delete(roll.id)
  return [...waiting.values()]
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
    cache?: { room: Snapshot; version: number; at: number; held: Snapshot }; sight?: Sight; blind?: { held: Snapshot; sight: Sight; out: Snapshot }; dice: { rollId: string; done: () => void }[]; landed: string[] }>({ queued: new Set(), dice: [], landed: [] })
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
    // A Death Save changes its creature in the same command too: a pass, a failure, 1 HP or death waits for the d20.
    const deathSaves = freshRolls.filter(roll => roll.label.startsWith(deathSaveLabel('')))
    // Hits the DM just took from the queue: they wait for their own dice too, which mostly rest already.
    const settled = freshEvents.length && mind.raw ? settledHits(mind.raw, room).filter(roll => freshEvents.some(event => event.actorId === roll.targetId)) : []
    if (hits.length || freshEvents.length || deathSaves.length) {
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
        for (const id of new Set([roll.targetId!, ...changed])) mind.dice.push({ rollId: roll.id, done: hpHolds.holdForDice(id, viewedOf(before, id), true, true) })
        for (const event of mine) mind.dice.push({ rollId: roll.id, done: () => landNow(event.id) })
      }
      if (!reduced) for (const roll of deathSaves) for (const id of changed) {
        if (room.publicActors.some(actor => actor.id === id && deathSaveLabel(actor.name) === roll.label)) mind.dice.push({ rollId: roll.id, done: hpHolds.holdForDice(id, viewedOf(before, id), true, true) })
      }
      const others = freshEvents.filter(event => !hits.some(roll => autoDamageFor([roll], event, mind.queued)))
      // Taken from the queue: once the dice of every hit settled together are done here, which is mostly now.
      const taken = others.filter(event => settled.some(roll => roll.targetId === event.actorId))
      if (reduced) mind.landed.push(...taken.map(event => event.id))
      else for (const roll of settled) for (const id of new Set([roll.targetId!, ...changed])) mind.dice.push({ rollId: roll.id, done: hpHolds.holdForDice(id, viewedOf(before, id), true, true) })
      if (!reduced) for (const event of taken) {
        const own = settled.filter(roll => roll.targetId === event.actorId)
        let left = own.length
        for (const roll of own) mind.dice.push({ rollId: roll.id, done: () => { if (!--left) landNow(event.id) } })
      }
      // HP changed by hand: the paced moment, as before.
      const byHand = others.filter(event => !taken.includes(event))
      const { damage: wait } = currentPace()
      if (byHand.length && wait && !hits.length && !settled.length) for (const id of new Set([...byHand.map(event => event.actorId), ...changed])) hpHolds.hold(id, viewedOf(before, id), Date.now() + wait, true)
      for (const event of byHand) setTimeout(() => landNow(event.id), wait)
    }
  }
  if (mind.raw !== room) mind.sight = seeing(room, mind.sight ?? {})
  mind.raw = room
  const now = Date.now()
  const cached = mind.cache && mind.cache.room === room && mind.cache.version === hpHolds.version && !anyEnded(mind.cache.at, now)
  const held = cached ? mind.cache!.held : withHolds(room, now)
  mind.cache = { room, version: hpHolds.version, at: now, held }
  mind.shown = held
  // 0.32.2: Blinded empties a player's board only when the condition itself shows on this screen (after their dice).
  if (!mind.blind || mind.blind.held !== held || mind.blind.sight !== mind.sight) mind.blind = { held, sight: mind.sight!, out: keepSight(room, held, mind.sight!) }
  // After DiceReveal (a child) has put this snapshot's rolls on hold: end each dice-bound hold when its roll is out.
  useLayoutEffect(() => {
    for (const { rollId, done } of mind.dice.splice(0)) {
      // A busy table can queue more than 15 seconds of dice. Unmount releases the queue.
      whenReleased(rollId, done)
    }
    for (const id of mind.landed.splice(0)) landNow(id)
  })
  return mind.blind.out
}

/** What each scene's board showed this viewer the last time they could see (0.32.2), by scene id. */
export type Sight = Record<string, Pick<Snapshot['scenes'][number], 'tokens' | 'objects'>>

/** `sight` with what `room` shows on each scene this viewer is not blind on. */
export function seeing(room: Snapshot, sight: Sight): Sight {
  if (room.me.role === 'dm') return sight
  const next = { ...sight }
  for (const scene of room.scenes) if (!blindedOn(scene, room.actors, room.me.id)) next[scene.id] = { tokens: scene.tokens, objects: scene.objects }
  return next
}

/**
 * 0.32.2: the server leaves a Blinded player only their own creatures on the board. While the Blinded itself is still
 * held on this screen (the save or hit that caused it is still rolling), the board keeps what it last showed them, with
 * their own creatures where they are now, so the empty board never tells the result before the dice do.
 */
export function keepSight(room: Snapshot, held: Snapshot, sight: Sight): Snapshot {
  if (room.me.role === 'dm') return held
  const me = room.me.id
  let changed = false
  const scenes = held.scenes.map(scene => {
    const before = sight[scene.id]
    if (!before || !blindedOn(scene, room.actors, me) || blindedOn(scene, held.actors, me)) return scene
    changed = true
    const now = new Map(scene.tokens.map(token => [token.id, token]))
    const mine = (actorId: string) => held.actors.some(actor => actor.id === actorId && controlsActor(actor, me))
    const tokens = before.tokens.filter(token => now.has(token.id) || !mine(token.actorId)).map(token => now.get(token.id) ?? token)
    const kept = new Set(tokens.map(token => token.id))
    return { ...scene, tokens: [...tokens, ...scene.tokens.filter(token => !kept.has(token.id))], objects: before.objects }
  })
  return changed ? { ...held, scenes } : held
}

/** Whether a paced or safety deadline passed between two moments (the held room must be worked out again). */
function anyEnded(from: number, to: number) {
  for (const held of holds.values()) for (const end of [held.until, held.safety]) if (end > from && end <= to) return true
  return false
}

/**
 * 0.32.1 r5: held vitals are for the eye only. A write is made on what its sender saw (`base`: the creature as the
 * sheet, editor or picker had it), so before it goes out it is made again on the server's latest vitals: whatever the
 * user left as they saw it follows the server, and their own change goes on top.
 *   - HP and Temp HP move by the user's change: a level's HP gain keeps the damage that landed meanwhile.
 *   - Conditions merge by name: one the user added or removed, on the latest list.
 *   - Anything else the user changed goes out as they set it.
 * The same merge onto the held vitals shows the user's own accepted change at once, even while a hit is held.
 */
export function rebaseVitals(sent: Record<string, unknown>, base: Vitals, onto: Vitals): Record<string, unknown> {
  const out = { ...sent }
  for (const key of vitalKeys) {
    if (!(key in sent)) continue
    const [mine, seen, latest] = [sent[key], base[key], onto[key]]
    if (same(mine, seen)) out[key] = latest
    else if ((key === 'hp' || key === 'tempHp') && typeof mine === 'number' && typeof seen === 'number' && typeof latest === 'number') {
      const max = key === 'hp' && typeof sent.maxHp === 'number' ? sent.maxHp : Infinity
      out[key] = Math.max(0, Math.min(max, latest + mine - seen))
    } else if (key === 'conditions' && typeof mine === 'string' && typeof seen === 'string' && typeof latest === 'string') {
      out[key] = formatConditions(mergeConditions(parseConditions(seen), parseConditions(mine), parseConditions(latest)))
    } else out[key] = mine
  }
  return out
}

const conditionKey = (item: ActiveCondition) => conditionBase(item.name).base
const sameCondition = (a: ActiveCondition, b: ActiveCondition) => a.name === b.name && (a.rounds ?? 0) === (b.rounds ?? 0)
/** The user's change to a condition list (from `base`, what they saw, to `sent`) made on another list (`onto`). */
export function mergeConditions(base: ActiveCondition[], sent: ActiveCondition[], onto: ActiveCondition[]): ActiveCondition[] {
  const kept = new Set(sent.map(conditionKey))
  const removed = new Set(base.map(conditionKey).filter(key => !kept.has(key)))
  const changed = sent.filter(item => !base.some(old => sameCondition(old, item)))
  const touched = new Set(changed.map(conditionKey))
  return [...onto.filter(item => !removed.has(conditionKey(item)) && !touched.has(conditionKey(item))), ...changed]
}

/** The commands that send a creature's vitals as values: a whole sheet, or its condition list. */
const writesVitals = (command: Record<string, unknown>) => typeof command.actorId === 'string'
  && ((command.type === 'sheet' && Boolean(command.sheet) && typeof command.sheet === 'object') || (command.type === 'conditions' && Array.isArray(command.conditions)))

/**
 * What a vitals write was made on: the creature, and its vitals as the sender saw them. A whole sheet also keeps
 * every other field as the sender saw it (`sheet`), so only the fields they changed go out as theirs (0.32.2).
 */
export type Written = { actorId: string; base: Vitals; sheet?: Record<string, unknown> }

/**
 * When a command is made: what it writes and on what. `command.base` is the creature the sender built it from (an editor
 * passes the creature as it opened); without it, what this screen shows now. `base` itself is never sent.
 */
export function writtenOn(command: Record<string, unknown>, room: Pick<Snapshot, 'actors'> | undefined): { command: Record<string, unknown>; written?: Written } {
  const { base, ...bare } = command
  if (!writesVitals(bare)) return { command: bare }
  const actorId = bare.actorId as string
  const actor = room?.actors.find(item => item.id === actorId)
  const opened = base && typeof base === 'object' ? base as Record<string, unknown> : actor as Record<string, unknown> | undefined
  const seen = base && typeof base === 'object' ? vitalsOf(base) : actor && { ...vitalsOf(actor), ...hpHolds.get(actorId)?.sheet }
  if (!seen) return { command: bare }
  return { command: bare, written: { actorId, base: seen, ...(bare.type === 'sheet' && opened ? { sheet: { ...opened } } : {}) } }
}

const plain = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/**
 * 0.32.2: a whole sheet made again on the server's latest sheet, field by field. A field the sender left as they saw it
 * (`base`) takes the latest value, so a save never puts back another person's field (Speed, AC, notes…) from a stale
 * copy; a field they changed goes out as they set it. Plain objects (`calculations`, ability scores…) merge the same
 * way one level down at a time; lists are one field. Vitals are left to `rebaseVitals`.
 */
export function rebaseFields(sent: Record<string, unknown>, base: Record<string, unknown>, latest: Record<string, unknown>, skip: readonly string[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of new Set([...Object.keys(sent), ...Object.keys(base), ...Object.keys(latest)])) {
    const [mine, seen, now] = [sent[key], base[key], latest[key]]
    let value: unknown
    if (skip.includes(key) || !(key in sent) && !(key in latest)) value = mine
    else if (same(mine, seen)) value = now
    else if (same(seen, now)) value = mine
    else if (plain(mine) && plain(seen) && plain(now)) value = rebaseFields(mine, seen, now)
    else value = mine
    if (value !== undefined) out[key] = value
    else if (key in sent) out[key] = undefined
  }
  return out
}

/** The command as it goes out: its vitals made again on the server's latest (`room`, the real snapshot). */
export function rebaseCommand(command: Record<string, unknown>, written: Written | undefined, room: Pick<Snapshot, 'actors'> | undefined) {
  const actor = written && room?.actors.find(item => item.id === written.actorId)
  if (!written || !actor) return command
  const made = onto(command, written.base, vitalsOf(actor)) ?? command
  if (made.type !== 'sheet' || !written.sheet || !plain(made.sheet)) return made
  // Only the sheet's own fields: what a viewer's snapshot adds to a creature (id, owner, placement) is not sent.
  const fields = Object.fromEntries(Object.entries(actor).filter(([key]) => !actorOnly.has(key)))
  return { ...made, sheet: rebaseFields(made.sheet, written.sheet, fields, vitalKeys) }
}
/** Creature fields that are not part of a sheet (never sent back in one). */
const actorOnly = new Set(['id', 'ownerId', 'placedBy', 'templateId', 'temp'])

function onto(command: Record<string, unknown>, base: Vitals, latest: Vitals): Record<string, unknown> | undefined {
  if (command.type === 'sheet') return { ...command, sheet: rebaseVitals(command.sheet as Record<string, unknown>, base, latest) }
  if (command.type === 'conditions') return { ...command, conditions: mergeConditions(parseConditions(String(base.conditions ?? '')),
    command.conditions as ActiveCondition[], parseConditions(String(latest.conditions ?? ''))) }
  return undefined
}

/** The vitals a write changes, as they come out on `side` (only what that side carries). */
function changedOn(command: Record<string, unknown>, base: Vitals, side: Vitals | undefined): Vitals | undefined {
  if (!side) return side
  const made = onto(command, base, side)
  if (!made) return side
  const values: Record<string, unknown> = made.type === 'sheet' ? made.sheet as Record<string, unknown>
    : { conditions: formatConditions(made.conditions as ActiveCondition[]) }
  const next = { ...side }
  for (const key of vitalKeys) if (key in values && side[key] !== undefined) next[key] = values[key]
  return next
}
