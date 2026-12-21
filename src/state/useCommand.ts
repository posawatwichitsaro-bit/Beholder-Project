import type { Snapshot } from '../../shared/model.ts'
import { api, ApiError, commandId, json } from '../lib/api.ts'
import { refreshRoom } from './connection.ts'
import { roomPath, useRoomStore } from './roomStore.ts'
import { placingCommands, useBoardLayer } from './boardLayer.ts'
import { hpHolds, rebaseCommand, writtenOn } from './pacing.ts'
import type { Written } from './pacing.ts'

export type Command = Record<string, unknown>
export type Send = (command: Command) => Promise<boolean>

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
 * A command given as a function is made from the room it goes out on (undefined: nothing left to send).
 * `refused` runs the moment the server says no, before the refresh that follows.
 */
export function sendCommand(command: Command | ((room: Snapshot) => Command | undefined), created?: (sceneId: string) => void, answered?: (receipt: Record<string, unknown>) => void, refused?: () => void): Promise<boolean> {
  if (queued > queueLimit) {
    useRoomStore.getState().setError('ส่งคำสั่งถี่เกินไป รอสักครู่แล้วลองอีกครั้ง')
    return Promise.resolve(false)
  }
  // 0.32.1 r5: what a write of vitals was made on, as the sender saw it; it goes out made on the latest server state.
  const { command: bare, written } = typeof command === 'function' ? { command, written: undefined } : writtenOn(command, useRoomStore.getState().room)
  queued++
  useRoomStore.setState(state => ({ pending: state.pending + 1 }))
  const run = tail.then(() => deliver(bare, written, created, answered, refused)).finally(() => {
    queued--
    useRoomStore.setState(state => ({ pending: Math.max(0, state.pending - 1) }))
  })
  tail = run.catch(() => {})
  return run
}

async function deliver(made: Command | ((room: Snapshot) => Command | undefined), written: Written | undefined, created?: (sceneId: string) => void, answered?: (receipt: Record<string, unknown>) => void, refused?: () => void): Promise<boolean> {
  const store = useRoomStore.getState()
  const room = store.room
  if (!room) return false
  const command = typeof made === 'function' ? made(room) : made
  if (!command) return true
  store.setError('')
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
      const payload = json({ ...rebaseCommand(command, written, latest), ...layered, privateRoll: silent,
        commandId: own && !attempt ? own : commandId(), ...(free ? {} : { revision: latest.revision }) })
      try { receipt = await post(roomPath(room.id) + '/commands', payload) }
      catch (error) {
        // 0.32.2: a sheet or condition list that met a newer room (someone else saved meanwhile) is made again on it
        // and sent once more: only the user's own changes go on top, so nobody's field is put back.
        if (!written || attempt > 0 || !(error instanceof ApiError) || error.status !== 409) throw error
        await refreshRoom(room.id)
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
    useRoomStore.getState().setError((error as Error).message)
    refused?.()
    await refreshRoom(room.id).catch(() => {})
    return false
  }
}

/** Commands the server takes at any revision (they only add): sent without one, so a resend is the same payload. */
const revisionFree = new Set(['chat'])

/** POST a command; when the browser gets no HTTP response at all, the same payload goes once more. */
async function post(url: string, payload: RequestInit): Promise<{ sceneId?: string; notice?: string }> {
  try { return await api(url, payload) }
  catch (error) {
    if (!(error instanceof TypeError)) throw error
    return api(url, payload)
  }
}

/** `send` plus a `pending` flag so buttons can show that a command is on its way. */
export function useCommand() {
  const pending = useRoomStore(state => state.pending > 0)
  return { send: sendCommand, pending }
}
