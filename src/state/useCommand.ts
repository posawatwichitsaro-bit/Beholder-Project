import { api, ApiError, commandId, json } from '../lib/api.ts'
import { refreshRoom, silentMs } from './connection.ts'
import { roomPath, useRoomStore } from './roomStore.ts'
import { placingCommands, useBoardLayer } from './boardLayer.ts'
import { hpHolds, rebaseCommand, writtenOn } from './pacing.ts'
import type { Snapshot } from '../../shared/model.ts'
import type { Written } from './pacing.ts'
import { barName, castOf, castOn, mayResend, pressKeys, resendable, sameCast, slotOf, slotsLeft } from './resend.ts'
import type { CastOn, Slot } from './resend.ts'

export type Command = Record<string, unknown>
export type Send = (command: Command) => Promise<boolean>
/**
 * Why a command did not go through. With `again` nobody knows whether it was done (no answer came): it sends the very
 * same request, which the server answers from its receipt if it was. Without it, nothing was done.
 */
export type Refusal = { message: string; status: number; again?: () => Promise<boolean>
  /** Beside `again`: the request's command id, as `PressNews` names it. */
  id?: string
  /**
   * Beside `again`: asks whether it was done, without sending anything. Its receipt if so, or that of an earlier press
   * it named (`already`: then this one never will be). 'never' once it is sure that none was or will be. `seen` when the player has been shown it, from then on the same
   * action pressed again is a new one.
   */
  made?: () => Promise<{ receipt: Record<string, unknown>; seen: () => void } | 'never' | undefined> }
type Answered = (receipt: Record<string, unknown>) => void
type Refused = (refusal: Refusal) => void

/** The status of a request that got no HTTP answer at all. */
const noAnswer = 0
const privateRollTypes = new Set(['roll', 'sheetRoll', 'attackObject'])
/**
 * Actions that got no answer, by what was pressed (`pressKeys`): their command ids. The same action pressed again names
 * them, so the server answers with the one it did instead of doing it twice (receipt `already`). An id is forgotten once
 * its fate is known.
 */
const unanswered = new Map<string, string[]>()
/** What the casts that got no answer were on, by command id. */
const lostCasts = new Map<string, CastOn>()
/** The lost casts this one may be again, or that may be this one again: `lostCasts` is in the order they were lost. `id` when this one is lost too. */
function lostAlike(cast: CastOn, id?: string) {
  const all = [...lostCasts], at = all.findIndex(([other]) => other === id)
  return all.flatMap(([other, lost], index) => other !== id && (at < 0 || index < at ? sameCast(lost, cast) : sameCast(cast, lost)) ? [other] : [])
}
const doubtsOf = (keys: string[], cast?: CastOn, id?: string) => [...keys.flatMap(key => unanswered.get(key) ?? []), ...(cast ? lostAlike(cast, id) : [])]
const forget = (ids: string[]) => {
  for (const id of ids) { lostSlots.delete(id); lostCasts.delete(id) }
  for (const [key, all] of [...unanswered]) {
    const left = all.filter(id => !ids.includes(id))
    if (left.length) unanswered.set(key, left)
    else unanswered.delete(key)
  }
}
/** The press that was done in place of a lost one, by the lost one's id: sent again after all, it names that press. */
const insteadOf = new Map<string, string>()
/** What the Action Bar's card cannot see for itself (loop r7): an action of its own pressed elsewhere, or presses that never will be done. */
export type PressNews = { actorId: unknown; action: string } | { never: string[] }
export const pressNews = new Set<(news: PressNews) => void>()
const tell = (news: PressNews) => { for (const hear of pressNews) hear(news) }
/** `id` is known to be done. The others were the same press, as were lost casts it was again or that were it again, so they never will be. */
function settled(id: string, others: string[]) {
  const cast = lostCasts.get(id)
  const never = [...new Set([...others, ...(cast ? lostAlike(cast, id) : [])])].filter(other => other !== id)
  for (const other of never) insteadOf.set(other, id)
  forget([id, ...never])
  if (never.length) tell({ never })
}
type Press = { keys: string[]; cast?: CastOn; doubts: string[]; spends?: ReturnType<typeof slotOf> }
type Spent = NonNullable<Press['spends']> & { left: number }
/** The slots of casts that got no answer, by command id, and of those still on their way; `left` as they went out. */
const lostSlots = new Map<string, Spent>()
const slotsOut = new Set<Spent>()
/**
 * The slot of the latest cast of this spell whose fate is not known, where one like it is gone since. A panel opened now
 * starts on it, not on the next level up: that would be a second cast (loop r6). With none gone the cast has not landed,
 * and the panel starts as ever: a high slot picked once must not be offered for the casts after it.
 */
export function unsureSlot(actorId: string, spellId: string): Slot | undefined {
  const { room } = useRoomStore.getState()
  if (!room) return undefined
  const cast = castOf(actorId, spellId, room)
  return [...lostSlots.values(), ...slotsOut].filter(item => item.cast === cast && slotsLeft(actorId, item.slot, room) < item.left).at(-1)?.slot
}
let settling = false
/**
 * After a command that went through, the server's word on the lost casts is final: their revision has passed. Those it
 * did are told; either way their slots are not remembered past this. `unanswered` keeps the rest, which costs nothing.
 */
async function settleSlots(roomId: string) {
  const ids = [...lostSlots.keys()].slice(-20)
  if (settling || !ids.length) return
  settling = true
  try {
    const made = (await receiptsOf(roomId, ids)).map(item => item.id)
    if (useRoomStore.getState().room?.id !== roomId) return
    // Told or pressed again meanwhile: that one has told it.
    const news = made.filter(id => lostSlots.has(id))
    for (const id of news) settled(id, [...unanswered.values()].filter(all => all.includes(id)).flat())
    for (const id of ids) lostSlots.delete(id)
    if (news.length) useRoomStore.getState().setNotice(doneNotice(news.length))
  } catch { /* Not known yet: the next command asks again. */ } finally { settling = false }
}
/** Pressed on the sheet, with a key or by a drop: no result card tells what became of these. */
const cardless = new Set(['sheetRoll', 'cast', 'castSave'])
const receiptsOf = (roomId: string, ids: string[]) => api<{ id: string; result: Record<string, unknown> }[]>(roomPath(roomId) + '/drops?ids=' + ids.join(','))
const doneNotice = (times: number) => 'ที่กดไปและยังไม่ได้รับคำตอบ ทำไปแล้ว ' + times + ' ครั้ง · ดูผลในบันทึก'
/** The receipt of the one of these presses the server did, if any. The first id is the press being asked about. */
async function doneOf(roomId: string, ids: string[]) {
  const found = await receiptsOf(roomId, ids)
  const own = found.find(item => item.id === ids[0])
  return own ? { id: own.id, receipt: own.result } : found[0] && { id: found[0].id, receipt: { ...found[0].result, already: true } }
}

/** How often the page asks about a press that got no answer. */
export const checkMs = 4000
/** …and for how long, for a press with no card: about two minutes. Pressed again later, the server still knows it. */
const checkTries = 30
const asking = new Set<string>()
/**
 * An attack, damage or cast from the sheet, with a key or by a drop has no result card to wait on (loop r4), so the page asks for it: once it is known to be done the
 * player is told, its dice come with the snapshot, and the next press is a new one. Nothing is sent again here.
 */
async function askAbout(key: string, roomId: string, message: string) {
  if (asking.has(key)) return
  asking.add(key)
  for (let tries = 0; tries < checkTries; tries++) {
    const ids = unanswered.get(key)?.slice(-20)
    if (!ids || useRoomStore.getState().room?.id !== roomId) break
    const done = await doneOf(roomId, ids).then(async found => { if (found) await refreshRoom(roomId); return found }).catch(() => undefined)
    if (done && useRoomStore.getState().room?.id === roomId) {
      // Answered meanwhile by the next press: that one has told it.
      if (!ids.some(id => unanswered.get(key)?.includes(id))) continue
      settled(done.id, ids)
      const store = useRoomStore.getState()
      if (store.error === message) store.setError('')
      store.setNotice(doneNotice(1))
      continue
    }
    await new Promise(resolve => setTimeout(resolve, checkMs))
  }
  asking.delete(key)
}

/** How many commands may wait behind the one in flight before new ones are refused. */
export const queueLimit = 20
let tail: Promise<unknown> = Promise.resolve()
let queued = 0

/** Said of a press the server answered with an earlier one. `notSentTimes` tells one showing of it from the next. */
const notSent = 'ครั้งก่อนทำไปแล้ว ครั้งนี้ยังไม่ได้ส่ง · ถ้าตั้งใจทำเพิ่ม กดอีกครั้ง'
let notSentTimes = 0
/** What a player presses to act or roll: after one of these, "this time" in the notice above would mean the wrong press. */
const acts = new Set([...resendable, 'cast', 'castSave', 'spellSave', 'attackObject', 'classFeature', 'turnAction', 'rider'])

/**
 * Send one command to the server, then refresh the snapshot.
 *
 * Commands run one at a time, in the order they were sent: a command sent
 * while another is in flight waits its turn instead of being dropped, and
 * reads the revision only when it actually goes out. While anything is queued
 * the store's `pending` count is above zero so the HUD can say "กำลังส่ง…".
 * Each command carries a fresh `commandId`. When the browser gets no HTTP
 * response at all, or none for 8 s, the same payload is sent once more and the
 * server answers from its receipt instead of applying it twice.
 *
 * An action or a roll that met a newer room goes out once more by itself (state/resend.ts).
 *
 * An action pressed while an earlier press of it has no answer is not done twice: see `unanswered`.
 *
 * `refused` runs the moment the server says no (or cannot be reached), before the refresh that follows.
 * `wanted` is asked when its turn comes: with false it is never sent, and the answer is false without a message.
 */
export function sendCommand(command: Command, created?: (sceneId: string) => void, answered?: Answered, refused?: Refused, wanted?: () => boolean): Promise<boolean> {
  if (queued > queueLimit) {
    const message = 'ส่งคำสั่งถี่เกินไป รอสักครู่แล้วลองอีกครั้ง'
    useRoomStore.getState().setError(message)
    refused?.({ message, status: 429 })
    return Promise.resolve(false)
  }
  // 0.32.1 r5: what a write of vitals was made on, as the sender saw it; it goes out made on the latest server state.
  const { room } = useRoomStore.getState()
  const { command: bare, written } = writtenOn(command, room)
  // What had no answer when this was pressed: it counts even if the answer is found before this goes out.
  const keys = room ? pressKeys(bare, room) : []
  const spends = room ? slotOf(bare, room) : undefined
  const cast = room ? castOn(bare, room) : undefined
  const press = keys.length ? { keys, cast, doubts: doubtsOf(keys, cast), spends } : undefined
  // Pressed on the sheet instead: what the Action Bar's card still offers of the same action is out of date.
  const action = barName(bare)
  if (action) tell({ actorId: bare.actorId, action })
  const out = room && spends && { ...spends, left: slotsLeft(bare.actorId, spends.slot, room) }
  if (out) slotsOut.add(out)
  return enqueue(bare, () => (wanted && !wanted() ? Promise.resolve(false) : deliver(bare, written, press, created, answered, refused)).finally(() => { if (out) slotsOut.delete(out) }))
}

function enqueue(command: Command, work: () => Promise<boolean>): Promise<boolean> {
  // Pressed with "not sent" on screen: once this goes out, what the player reads must be about this press (loop r6).
  const read = acts.has(String(command.type)) && useRoomStore.getState().notice === notSent ? notSentTimes : undefined
  queued++
  useRoomStore.setState(state => ({ pending: state.pending + 1 }))
  const run = tail.then(() => {
    const store = useRoomStore.getState()
    if (read === notSentTimes && store.notice === notSent) store.setNotice('')
    return work()
  }).finally(() => {
    queued--
    useRoomStore.setState(state => ({ pending: Math.max(0, state.pending - 1) }))
  })
  tail = run.catch(() => {})
  return run
}

/** `lost`: the request an earlier try got no answer to, its command id, and the room it was pressed on. */
async function deliver(command: Command, written: Written | undefined, press: Press | undefined, created?: (sceneId: string) => void, answered?: Answered, refused?: Refused, lost?: { payload: RequestInit; key: string; room: Snapshot }): Promise<boolean> {
  const store = useRoomStore.getState()
  const room = lost?.room ?? store.room
  if (!room || store.room?.id !== room.id) return false
  store.setError('')
  let payload: RequestInit | undefined
  let sentId = '', sentOn = room.revision
  // Those pressed before this one, never this one itself (sent again, it is the same request).
  const instead = lost && insteadOf.get(lost.key)
  const earlier = press ? [...new Set([...press.doubts, ...doubtsOf(press.keys, press.cast, lost?.key), ...(instead ? [instead] : [])])].filter(id => id !== lost?.key).slice(-20) : []
  try {
    const silent = room.me.role === 'dm' && store.privateRoll && privateRollTypes.has(String(command.type))
    // 0.21: the DM's new pieces go to "Layers ที่เลือกอยู่".
    const layer = useBoardLayer.getState().layer
    const layered = room.me.role === 'dm' && layer !== 'board' && command.layer === undefined && placingCommands.has(String(command.type)) ? { layer } : {}
    // 0.32.2: a command may bring its own commandId (a chat line kept for "ลองอีกครั้ง"): sent again, the server answers
    // from its receipt instead of adding it twice. A chat line carries no revision (the server takes it whenever it lands),
    // so the same line always goes out as the same payload.
    const own = typeof command.commandId === 'string' ? command.commandId : undefined
    const free = revisionFree.has(String(command.type))
    let receipt: Receipt | undefined
    for (let attempt = 0; !receipt; attempt++) {
      const latest = attempt ? useRoomStore.getState().room : room
      if (!latest || latest.id !== room.id) return false
      // 0.32.1 r5: held vitals are for the eye only; a sheet or condition list goes out made on the server's latest.
      if (attempt) sentOn = latest.revision
      sentId = !attempt && lost ? lost.key : own && !attempt ? own : commandId()
      payload = !attempt && lost ? lost.payload : json({ ...rebaseCommand(command, written, latest), ...layered, privateRoll: silent,
        commandId: sentId, ...(earlier.length ? { replaces: earlier } : {}), ...(free ? {} : { revision: latest.revision }) })
      try { receipt = await post(roomPath(room.id) + '/commands', payload) }
      catch (error) {
        // 0.32.2: a sheet or condition list that met a newer room (someone else saved meanwhile) is made again on it
        // and sent once more: only the user's own changes go on top, so nobody's field is put back.
        if (attempt > 0 || !(error instanceof ApiError) || error.status !== 409) throw error
        if (written) { await refreshed(room.id); continue }
        if (!resendable.has(String(command.type))) throw error
        await refreshed(room.id)
        const now = useRoomStore.getState().room
        if (now?.id !== room.id || now.revision === room.revision || !mayResend(command, room, now)) throw error
      }
    }
    // Whichever of them was done, the others never will be.
    if (press) settled(receipt.first ?? sentId, [...earlier, sentId, ...(lost ? [lost.key] : [])])
    // Accepted: the sender's own change shows at once, even on a creature whose hit is still held.
    if (written) hpHolds.accept(command, written)
    await refreshed(room.id, receipt.revision)
    if (receipt.sceneId) created?.(receipt.sceneId)
    answered?.(receipt as Record<string, unknown>)
    // Some commands answer with a short message for this seat only (undo says what it took back).
    if (receipt.notice) useRoomStore.getState().setNotice(receipt.notice)
    // An action's card tells this itself; a sheet, a key or a drop has none.
    if (receipt.already && cardless.has(String(command.type))) { notSentTimes++; useRoomStore.getState().setNotice(notSent) }
    if (!receipt.already && !receipt.notice) void settleSlots(room.id)
    return true
  } catch (error) {
    const { message } = error as Error
    const status = error instanceof ApiError ? error.status : 0
    useRoomStore.getState().setError(message)
    // No answer, or one from in between (a proxy's 502): it may have been done.
    const unsure = payload && (status === noAnswer || status >= 500) ? { payload, key: sentId, room } : undefined
    if (press && unsure) for (const key of press.keys) unanswered.set(key, [...new Set([...(unanswered.get(key) ?? []), sentId])])
    else if (press) forget([sentId])
    if (press?.cast && unsure) lostCasts.set(sentId, press.cast)
    if (press?.spends && unsure) lostSlots.set(sentId, { ...press.spends, left: slotsLeft(command.actorId, press.spends.slot, room) })
    refused?.({ message, status, ...(unsure ? {
      id: unsure.key,
      again: () => enqueue(command, () => deliver(command, written, press, created, answered, refused, unsure)),
      made: async () => {
        // Both answers may have been lost: the server then did the first press, and has no receipt for this one.
        const ids = [unsure.key, ...earlier]
        // The room moved past this press before we asked: with no receipt by now, it never will be done.
        const passed = (useRoomStore.getState().room?.revision ?? 0) > sentOn
        const done = await doneOf(room.id, ids)
        if (!done) return passed ? 'never' : undefined
        await refreshRoom(room.id)
        return { receipt: done.receipt, seen: () => { if (press) settled(done.id, ids) } }
      }
    } : {}) })
    if (press && unsure && cardless.has(String(command.type))) void askAbout(press.keys[0], room.id, message)
    await refreshed(room.id)
    return false
  }
}

/**
 * Commands the server takes at any revision: chat only adds, a dropped piece names its square, and a PDF update names
 * the values it was read against. Sent without one, so
 * someone else's change never refuses them and a resend is the same payload.
 */
const revisionFree = new Set(['chat', 'beyondUpdate', 'moveTokens', 'moveObject'])

/** `already`: this is the receipt of an earlier press the command named, `first`; the command itself was not done. */
type Receipt = { revision?: number; sceneId?: string; notice?: string; already?: boolean; first?: string }
/** After `silentMs` without an answer, how often the same request is tried on another connection… */
const resendMs = 2000
/** …until the command is given up: it may have been done, and the ones behind it have waited long enough. */
export const giveUpMs = 20000
/**
 * POST a command. When the browser gets no HTTP response at all, the same payload goes once more. So it does when none
 * comes for `silentMs` (loop r8: a line that died without closing). The browser may hand that one another dead connection
 * it kept, so it is dropped for a new one every `resendMs`. The first request is left to go on, as a slow line may still
 * answer it. The first answer to come counts: the server does the payload once, whichever of them it reads.
 */
function post(url: string, payload: RequestInit): Promise<Receipt> {
  return new Promise<Receipt>((resolve, reject) => {
    const all: AbortController[] = []
    let refused = 0
    const end = (settle: () => void) => { clearTimeout(slow); clearTimeout(limit); settle(); for (const item of all) item.abort() }
    const lost = () => end(() => reject(new ApiError(noAnswer, 'ติดต่อเซิร์ฟเวอร์ไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง')))
    const go = () => {
      const mine = new AbortController(), at = Date.now()
      all.push(mine)
      api<Receipt>(url, { ...payload, signal: mine.signal }).then(receipt => end(() => resolve(receipt)), error => {
        if (mine.signal.aborted) return
        if (!(error instanceof TypeError)) { end(() => reject(error)); return }
        // Turned away at once, twice: there is no line. One that was silent first says nothing of a new connection.
        if (Date.now() - at < silentMs && ++refused > 1) lost()
        else go()
      })
    }
    const again = () => { if (all.length > 1) all.at(-1)!.abort(); go(); slow = setTimeout(again, resendMs) }
    let slow = setTimeout(again, silentMs)
    const limit = setTimeout(lost, giveUpMs)
    go()
  })
}

/**
 * The snapshot after a command; the next command does not wait longer than `silentMs` for it. The poll brings it otherwise.
 * With `made`, the revision the command made, the socket's push of it will do: the browser may have handed the request
 * a connection that died, and the card would go on saying "กำลังส่ง…" of an action long done (loop r9).
 */
const refreshed = (roomId: string, made = Infinity) => new Promise<void>(resolve => {
  const end = () => { clearTimeout(timer); off(); resolve() }
  const look = () => { const { room } = useRoomStore.getState(); if (room?.id !== roomId || room.revision >= made) end() }
  const timer = setTimeout(end, silentMs), off = useRoomStore.subscribe(look)
  refreshRoom(roomId).catch(() => {}).then(end)
  look()
})

/** `send` plus a `pending` flag so buttons can show that a command is on its way. */
export function useCommand() {
  const pending = useRoomStore(state => state.pending > 0)
  return { send: sendCommand, pending }
}
