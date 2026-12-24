import { useEffect } from 'react'
import type { Snapshot } from '../../shared/model.ts'
import { api, apiSince } from '../lib/api.ts'
import { useDrops } from './drops.ts'
import { roomPath, useRoomStore } from './roomStore.ts'

/** How often the safety-net poll asks for a full snapshot, counted from the last answer. */
export const pollMs = 5000
/** A poll with no answer by then is abandoned, so one stuck request never stops polling. */
export const pollTimeoutMs = 30000
/** No word for this long from a line that owes one: it may be dead without having been closed (a phone going from Wi-Fi to 4G). */
export const silentMs = 8000
/** The same for the socket's push of a change this screen already has; a slow line may still be bringing it. */
export const pushMs = 15000
/** A socket still not open by then is given up for a new one. */
const openTimeoutMs = 15000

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
 * A line can die without anyone closing it: the socket then looks open for minutes (loop r8). It is replaced when a poll
 * does not begin to answer for `silentMs`, when the socket has not said for `pushMs` that the room moved on, when the browser
 * says the network changed, and when the page is shown again after a sleep. Until the new one opens the table is offline.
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
  let opening: ReturnType<typeof setTimeout>
  let owing: ReturnType<typeof setTimeout> | undefined
  /** The newest revision this socket has brought, and when anything last came from the server. */
  let told = -1, heard = Date.now()
  const open = () => {
    clearTimeout(retry)
    clearTimeout(opening)
    const mine = socket = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + roomPath(roomId) + '/socket')
    told = -1
    opening = setTimeout(renew, openTimeoutMs)
    mine.onopen = () => { if (closed || socket !== mine) return; clearTimeout(opening); heard = Date.now(); store.setOnline(true) }
    mine.onmessage = event => {
      if (closed || socket !== mine) return
      const next = JSON.parse(event.data) as Snapshot
      heard = Date.now()
      told = next.revision
      // It brings news, so it lives; still behind, the next poll asks this again.
      clearTimeout(owing)
      owing = undefined
      store.accept(next)
    }
    mine.onclose = () => {
      if (closed || socket !== mine) return
      clearTimeout(opening)
      store.setOnline(false)
      retry = setTimeout(open, 1200)
    }
  }
  /** Give up on this socket and open another. Its own close event, which may take minutes, no longer counts. */
  function renew() {
    if (closed) return
    const old = socket
    store.setOnline(false)
    open()
    old?.close()
  }
  open()
  /** The server pushes every revision: one this screen has from elsewhere must follow on the socket soon. */
  const expectPush = () => {
    const { room } = useRoomStore.getState()
    if (owing || room?.id !== roomId || room.revision <= told) return
    const { revision } = room, asked = socket
    owing = setTimeout(() => { owing = undefined; if (socket === asked && told < revision && useRoomStore.getState().online) renew() }, pushMs)
  }
  const shown = () => { if (document.visibilityState === 'visible' && Date.now() - heard > pollMs + silentMs) renew() }
  const page = typeof window === 'undefined' ? undefined : window
  page?.addEventListener('offline', renew)
  page?.addEventListener('online', renew)
  page?.document.addEventListener('visibilitychange', shown)
  let poll: ReturnType<typeof setTimeout> | undefined
  let request: AbortController | undefined
  let tag: string | undefined
  const tick = async () => {
    const current = request = new AbortController()
    const limit = setTimeout(() => current.abort(), pollTimeoutMs)
    // The request itself is left to go on: on a slow line it may still answer.
    const asked = socket
    const silent = setTimeout(() => { if (socket === asked) renew() }, silentMs)
    try {
      const answer = await apiSince<Snapshot>(roomPath(roomId), tag, { signal: current.signal }, () => clearTimeout(silent))
      if (!closed) { heard = Date.now(); tag = answer.tag; acceptPolled(roomId, answer.value); expectPush() }
    } catch {
      // Offline, a server error or the time limit: the next poll tries again.
    } finally {
      clearTimeout(limit)
      clearTimeout(silent)
      if (request === current) request = undefined
      if (!closed) poll = setTimeout(tick, pollMs)
    }
  }
  poll = setTimeout(tick, pollMs)
  return () => {
    closed = true
    for (const timer of [retry, opening, owing, poll]) clearTimeout(timer)
    page?.removeEventListener('offline', renew)
    page?.removeEventListener('online', renew)
    page?.document.removeEventListener('visibilitychange', shown)
    request?.abort()
    socket?.close()
  }
}

export function useRoomConnection(roomId: string) {
  useEffect(() => connectRoom(roomId), [roomId])
}
