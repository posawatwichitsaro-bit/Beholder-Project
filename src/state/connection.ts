import { useEffect } from 'react'
import type { Snapshot } from '../../shared/model.ts'
import { api, apiSince } from '../lib/api.ts'
import { useDrops } from './drops.ts'
import { roomPath, useRoomStore } from './roomStore.ts'

/** How often the safety-net poll asks for a full snapshot, counted from the last answer. */
export const pollMs = 5000
/** A poll with no answer by then is abandoned, so one stuck request never stops polling. */
export const pollTimeoutMs = 30000

/** Take a snapshot fetched for `roomId`, unless the viewer has moved to another room meanwhile. */
function acceptFor(roomId: string, next: Snapshot) {
  const store = useRoomStore.getState()
  if (store.room && store.room.id !== roomId) return
  store.accept(next)
}

/**
 * A poll's answer. Most polls bring the room this screen already has: taking it again would draw the whole table
 * again every 5 s for nothing. A drop still waiting for its answer does need the nudge (state/drops.ts).
 */
function acceptPolled(roomId: string, next: Snapshot | undefined) {
  const { room } = useRoomStore.getState()
  const known = room?.id === roomId && (!next || (next.revision === room.revision && JSON.stringify(next) === JSON.stringify(room)))
  if (!known) { if (next) acceptFor(roomId, next) }
  else if (useDrops.getState().drops.length) acceptFor(roomId, { ...room })
}

/** Fetch the latest snapshot of a room into the store. */
export async function refreshRoom(roomId: string) {
  acceptFor(roomId, await api<Snapshot>(roomPath(roomId)))
}

/**
 * Keep the store in sync with the server while a room is open:
 * a WebSocket for pushes (reconnecting after 1.2 s) plus a 5 s poll as a safety net.
 * Returns the cleanup that closes both.
 *
 * The poll is one request at a time: the next one starts 5 s after the last answer (or failure),
 * never on a fixed clock. A full snapshot is ~1 MB; on a slow link a fixed 5 s interval stacked
 * requests behind each other until each took a minute (Dec 6, 0.31).
 */
export function connectRoom(roomId: string) {
  const store = useRoomStore.getState()
  let socket: WebSocket | undefined
  let retry: ReturnType<typeof setTimeout>
  let closed = false
  const open = () => {
    socket = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + roomPath(roomId) + '/socket')
    socket.onopen = () => { if (!closed) store.setOnline(true) }
    socket.onmessage = event => store.accept(JSON.parse(event.data) as Snapshot)
    socket.onclose = () => {
      if (closed) return
      store.setOnline(false)
      retry = setTimeout(open, 1200)
    }
  }
  open()
  let poll: ReturnType<typeof setTimeout> | undefined
  let request: AbortController | undefined
  let tag: string | undefined
  const tick = async () => {
    const current = request = new AbortController()
    const limit = setTimeout(() => current.abort(), pollTimeoutMs)
    try {
      const answer = await apiSince<Snapshot>(roomPath(roomId), tag, { signal: current.signal })
      if (!closed) { tag = answer.tag; acceptPolled(roomId, answer.value) }
    } catch {
      // Offline, a server error or the time limit: the next poll tries again.
    } finally {
      clearTimeout(limit)
      if (request === current) request = undefined
      if (!closed) poll = setTimeout(tick, pollMs)
    }
  }
  poll = setTimeout(tick, pollMs)
  return () => { closed = true; clearTimeout(retry); clearTimeout(poll); request?.abort(); socket?.close() }
}

export function useRoomConnection(roomId: string) {
  useEffect(() => connectRoom(roomId), [roomId])
}
