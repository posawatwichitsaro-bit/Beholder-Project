import { api, ApiError, commandId, json } from '../lib/api.ts'
import { refreshRoom } from './connection.ts'
import { roomPath, useRoomStore } from './roomStore.ts'
import { placingCommands, useBoardLayer } from './boardLayer.ts'
import { hpHolds, rebaseCommand, writtenOn } from './pacing.ts'
import type { Snapshot } from '../../shared/model.ts'
import type { Written } from './pacing.ts'
import { mayResend, resendable } from './resend.ts'

export type Command = Record<string, unknown>
export type Send = (command: Command) => Promise<boolean>
/**
 * Why a command did not go through. With `again` nobody knows whether it was done (no answer came): it sends the very
 * same request, which the server answers from its receipt if it was. Without it, nothing was done.
 */
export type Refusal = { message: string; status: number; again?: () => Promise<boolean> }
type Answered = (receipt: Record<string, unknown>) => void
type Refused = (refusal: Refusal) => void

/** The status of a request that got no HTTP answer at all. */
const noAnswer = 0
const privateRollTypes = new Set(['roll', 'sheetRoll', 'attackObject'])
/** How many commands may wait behind the one in flight before new ones are refused. */
export const queueLimit = 20
let tail: Promise<unknown> = Promise.resolve()
let queued = 0

/**
 * Send one command to the server, then refresh the snapshot.
 *
 * Commands run one at a time, in the order they were sent: a command sent
 * while another is in flight waits its turn instead of being dropped, and
 * reads the revision only when it actually goes out. While anything is queued
 * the store's `pending` count is above zero so the HUD can say "กำลังส่ง…".
 * Each command carries a fresh `commandId`. When the browser gets no HTTP
 * response at all, the same payload is retried once and the server answers
 * from its receipt instead of applying it twice.
 *
 * An action or a roll that met a newer room goes out once more by itself (state/resend.ts).
 *
 * `refused` runs the moment the server says no (or cannot be reached), before the refresh that follows.
 */
export function sendCommand(command: Command, created?: (sceneId: string) => void, answered?: Answered, refused?: Refused): Promise<boolean> {
  if (queued > queueLimit) {
    const message = 'ส่งคำสั่งถี่เกินไป รอสักครู่แล้วลองอีกครั้ง'
    useRoomStore.getState().setError(message)
    refused?.({ message, status: 429 })
    return Promise.resolve(false)
  }
  // 0.32.1 r5: what a write of vitals was made on, as the sender saw it; it goes out made on the latest server state.
  const { command: bare, written } = writtenOn(command, useRoomStore.getState().room)
  return enqueue(() => deliver(bare, written, created, answered, refused))
}

function enqueue(work: () => Promise<boolean>): Promise<boolean> {
  queued++
  useRoomStore.setState(state => ({ pending: state.pending + 1 }))
  const run = tail.then(work).finally(() => {
    queued--
    useRoomStore.setState(state => ({ pending: Math.max(0, state.pending - 1) }))
  })
  tail = run.catch(() => {})
  return run
}

/** `unanswered`: the request an earlier try got no answer to, and the room it was pressed on. */
async function deliver(command: Command, written: Written | undefined, created?: (sceneId: string) => void, answered?: Answered, refused?: Refused, unanswered?: { payload: RequestInit; room: Snapshot }): Promise<boolean> {
  const store = useRoomStore.getState()
  const room = unanswered?.room ?? store.room
  if (!room || store.room?.id !== room.id) return false
  store.setError('')
  let payload: RequestInit | undefined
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
    let receipt: { sceneId?: string; notice?: string } | undefined
    for (let attempt = 0; !receipt; attempt++) {
      const latest = attempt ? useRoomStore.getState().room : room
      if (!latest || latest.id !== room.id) return false
      // 0.32.1 r5: held vitals are for the eye only; a sheet or condition list goes out made on the server's latest.
      payload = !attempt && unanswered ? unanswered.payload : json({ ...rebaseCommand(command, written, latest), ...layered, privateRoll: silent,
        commandId: own && !attempt ? own : commandId(), ...(free ? {} : { revision: latest.revision }) })
      try { receipt = await post(roomPath(room.id) + '/commands', payload) }
      catch (error) {
        // 0.32.2: a sheet or condition list that met a newer room (someone else saved meanwhile) is made again on it
        // and sent once more: only the user's own changes go on top, so nobody's field is put back.
        if (attempt > 0 || !(error instanceof ApiError) || error.status !== 409) throw error
        if (written) { await refreshRoom(room.id); continue }
        if (!resendable.has(String(command.type))) throw error
        await refreshRoom(room.id).catch(() => {})
        const now = useRoomStore.getState().room
        if (now?.id !== room.id || now.revision === room.revision || !mayResend(command, room, now)) throw error
      }
    }
    // Accepted: the sender's own change shows at once, even on a creature whose hit is still held.
    if (written) hpHolds.accept(command, written)
    await refreshRoom(room.id).catch(() => {})
    if (receipt.sceneId) created?.(receipt.sceneId)
    answered?.(receipt as Record<string, unknown>)
    // Some commands answer with a short message for this seat only (undo says what it took back).
    if (receipt.notice) useRoomStore.getState().setNotice(receipt.notice)
    return true
  } catch (error) {
    const { message } = error as Error
    const status = error instanceof ApiError ? error.status : 0
    useRoomStore.getState().setError(message)
    // No answer, or one from in between (a proxy's 502): it may have been done.
    const lost = payload && (status === noAnswer || status >= 500) ? { payload, room } : undefined
    refused?.({ message, status, ...(lost ? { again: () => enqueue(() => deliver(command, written, created, answered, refused, lost)) } : {}) })
    await refreshRoom(room.id).catch(() => {})
    return false
  }
}

/**
 * Commands the server takes at any revision: chat only adds, a dropped piece names its square, and a PDF update names
 * the values it was read against. Sent without one, so
 * someone else's change never refuses them and a resend is the same payload.
 */
const revisionFree = new Set(['chat', 'beyondUpdate', 'moveTokens', 'moveObject'])

/** POST a command; when the browser gets no HTTP response at all, the same payload goes once more. */
async function post(url: string, payload: RequestInit): Promise<{ sceneId?: string; notice?: string }> {
  try { return await api(url, payload) }
  catch (error) {
    if (!(error instanceof TypeError)) throw error
    try { return await api(url, payload) }
    catch (second) {
      if (!(second instanceof TypeError)) throw second
      throw new ApiError(noAnswer, 'ติดต่อเซิร์ฟเวอร์ไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง')
    }
  }
}

/** `send` plus a `pending` flag so buttons can show that a command is on its way. */
export function useCommand() {
  const pending = useRoomStore(state => state.pending > 0)
  return { send: sendCommand, pending }
}
