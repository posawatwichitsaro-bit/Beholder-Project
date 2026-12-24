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
/** On a line known to be slow both wait longer (`patience`), but never longer than this. */
const silentMostMs = 24000, pushMostMs = 60000
/** …and polls less often, but at least this often: they bring what the socket brings, and hold up it and the commands. */
const pollMostMs = 15000
/** How many times smaller a poll's room is than a push of the same, where the answer does not say its own size. */
const packedTimes = 8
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

/** How many times longer a push of this room takes than a poll's answer of `length` bytes: only the answer is compressed. */
const pushTimes = (room: Snapshot, length: number) => length ? new TextEncoder().encode(JSON.stringify(room)).length / length : packedTimes

/** Fetch the latest snapshot of a room into the store. */
export async function refreshRoom(roomId: string) {
  acceptFor(roomId, await api<Snapshot>(roomPath(roomId)))
}

/**
 * Keep the store in sync with the server while a room is open:
 * a WebSocket for pushes (reconnecting after 1.2 s) plus a 5 s poll as a safety net.
 * Returns the cleanup that closes both.
 *
 * A line can die without anyone closing it: the socket then looks open for minutes (loop r8). It is doubted when nothing at
 * all comes for `silentMs` while a poll waits for its answer, when no socket has said for `pushMs` that the room moved on,
 * when the browser says the network changed, and when the page is shown again after a sleep. Another one is then opened.
 *
 * A slow line looks the same at first (loop r9). So the doubted socket is still listened to: whichever of the two brings the
 * room first is kept. And how long the line has taken for an answer sets how long it may be silent from then on.
 * "Not changed" comes quickly on any line, so while the line is remembered as slow the polls ask for the whole room (loop r11):
 * a slow line shows that it still is, however long nobody moves, and one that is quick again is soon known to be.
 * The table is offline from the doubt until anything is heard; a socket that is only behind the polls does not make it so.
 *
 * The poll is one request at a time: the next one starts 5 s after the last answer (or failure; on a slow line later),
 * never on a fixed clock. A full snapshot is ~1 MB; on a slow link a fixed 5 s interval stacked
 * requests behind each other until each took a minute (Dec 6, 0.31).
 */
export function connectRoom(roomId: string) {
  const store = useRoomStore.getState()
  /** The sockets listened to, with the newest revision each has brought: one, or two while the first is doubted. */
  const sockets = new Map<WebSocket, number>()
  /** `line` is the one that has brought the room; `newest` is another only while `line` is doubted. */
  let newest: WebSocket | undefined, line: WebSocket | undefined
  /** Why: nothing is heard, only the socket is behind, or the network is another one. */
  let doubt: 'silent' | 'behind' | 'moved' = 'silent', doubted = 0
  let retry: ReturnType<typeof setTimeout>
  let closed = false
  /** Runs while `newest` has not opened. */
  let opening: ReturnType<typeof setTimeout> | undefined
  let owing: ReturnType<typeof setTimeout> | undefined
  let silent: ReturnType<typeof setTimeout> | undefined
  /** When anything last came from the server, and when the latest poll was asked. */
  let heard = Date.now(), asked = 0
  /** How long this line lately took to bring a whole room, or to break a silence. */
  let pace = 0
  const patience = (least: number, times: number, most: number) => Math.min(most, Math.max(least, pace * times))
  const quiet = () => patience(silentMs, 2, silentMostMs)
  /** While a poll waits for its answer, a silence this long from everything is a doubt. */
  const listen = () => {
    clearTimeout(silent)
    silent = setTimeout(() => { silent = undefined; renew('silent') }, quiet())
  }
  /** Something came. From a line that was there before, it also tells how slow that line is. */
  const word = (before: boolean) => {
    const silence = Date.now() - Math.max(heard, asked)
    if (before && silence > silentMs) pace = Math.max(pace, silence)
    heard = Date.now()
    if (silent) listen()
  }
  const opened = () => { clearTimeout(opening); opening = undefined }
  /** Listen to this one alone. The others' close events, which may take minutes, no longer count. */
  const keep = (socket: WebSocket) => {
    clearTimeout(retry)
    opened()
    for (const other of [...sockets.keys()]) if (other !== socket) { sockets.delete(other); other.close() }
    newest = line = socket
  }
  const open = () => {
    clearTimeout(retry)
    opened()
    const mine = newest = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + roomPath(roomId) + '/socket')
    const since = Date.now()
    sockets.set(mine, -1)
    opening = setTimeout(() => { opening = undefined; renew(heard > since ? 'behind' : 'silent') }, openTimeoutMs)
    mine.onopen = () => { if (closed || !sockets.has(mine)) return; if (mine === newest) opened(); word(false); store.setOnline(true) }
    mine.onmessage = event => {
      if (closed || !sockets.has(mine)) return
      const next = JSON.parse(event.data) as Snapshot
      word(mine === line)
      // On another network, what the old one still brings may have been on its way before.
      if (mine === newest || doubt !== 'moved') { keep(mine); store.setOnline(true) }
      sockets.set(mine, next.revision)
      // It brings news, so it lives; still behind, the next poll asks this again.
      clearTimeout(owing)
      owing = undefined
      store.accept(next)
    }
    mine.onclose = () => {
      if (closed || !sockets.delete(mine) || mine !== newest) return
      opened()
      store.setOnline(false)
      retry = setTimeout(open, 1200)
    }
  }
  /** Doubt `line` and open another socket beside it. One that never brought anything is given up. */
  function renew(why: typeof doubt) {
    if (closed) return
    doubt = why
    doubted = Date.now()
    if (why !== 'behind') store.setOnline(false)
    // One is on its way already.
    if (why === 'silent' && opening) return
    for (const socket of [...sockets.keys()]) if (socket !== line) { sockets.delete(socket); socket.close() }
    open()
  }
  /** Another network, or one slept through: how slow the last one was says nothing of it. */
  const changed = () => { pace = 0; renew('moved') }
  open()
  /** The server pushes every revision: one this screen has from elsewhere must follow on a socket soon. */
  const expectPush = () => {
    const { room } = useRoomStore.getState()
    const waited = newest!, told = () => sockets.get(waited) ?? -1
    if (owing || room?.id !== roomId || room.revision <= told()) return
    const { revision } = room
    owing = setTimeout(() => { owing = undefined; if (newest === waited && told() < revision && useRoomStore.getState().online) renew('behind') }, patience(pushMs, 3, pushMostMs))
  }
  const shown = () => { if (document.visibilityState === 'visible' && Date.now() - heard > patience(pollMs, 1, pollMostMs) + quiet()) changed() }
  const page = typeof window === 'undefined' ? undefined : window
  page?.addEventListener('offline', changed)
  page?.addEventListener('online', changed)
  page?.document.addEventListener('visibilitychange', shown)
  let poll: ReturnType<typeof setTimeout> | undefined
  let request: AbortController | undefined
  let tag: string | undefined
  const tick = async () => {
    const current = request = new AbortController()
    const limit = setTimeout(() => current.abort(), pollTimeoutMs)
    const began = asked = Date.now()
    let answering = false, begun = 0, length = 0
    /** How long the line was held up by this one, or by a push of what it brought. "Not changed" holds up nothing. */
    let took = 0
    const weigh = quiet() > silentMs
    // Doubted or not, the request itself is left to go on: on a slow line it may still answer.
    listen()
    const reached = (response: Response) => {
      if (closed) return
      answering = true
      begun = Date.now()
      length = Number(response.headers?.get('Content-Length'))
      clearTimeout(silent)
      silent = undefined
      word(true)
      // Gone, or of a network that is left: only the new socket tells.
      if (!line || !sockets.has(line) || (doubt === 'moved' && line !== newest)) return
      // Asked before the doubt and answered after all: the line was only slow.
      if (doubt === 'silent' && doubted > began) keep(line)
      store.setOnline(true)
    }
    try {
      const answer = await apiSince<Snapshot>(roomPath(roomId), weigh ? undefined : tag, { signal: current.signal }, reached)
      if (!closed) {
        heard = Date.now()
        if (answer.value) took = Math.max(heard - began, weigh ? (heard - begun) * pushTimes(answer.value, length) : 0)
        // One quick answer does not make a slow line quick, but a few do.
        pace = Math.max(heard - began, took, pace * .5)
        tag = answer.tag
        acceptPolled(roomId, answer.value)
        expectPush()
      }
    } catch {
      // Offline, a server error or the time limit: the next poll tries again.
      if (answering && current.signal.aborted) pace = Math.max(pace, Date.now() - began)
      took = pace
    } finally {
      clearTimeout(limit)
      clearTimeout(silent)
      silent = undefined
      if (request === current) request = undefined
      if (!closed) poll = setTimeout(tick, Math.min(pollMostMs, Math.max(pollMs, took)))
    }
  }
  poll = setTimeout(tick, pollMs)
  return () => {
    closed = true
    for (const timer of [retry, opening, owing, silent, poll]) clearTimeout(timer)
    page?.removeEventListener('offline', changed)
    page?.removeEventListener('online', changed)
    page?.document.removeEventListener('visibilitychange', shown)
    request?.abort()
    for (const socket of sockets.keys()) socket.close()
  }
}

export function useRoomConnection(roomId: string) {
  useEffect(() => connectRoom(roomId), [roomId])
}
