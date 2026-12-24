import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'
import type { Snapshot } from '../../shared/model.ts'
import { useRoomStore } from './roomStore.ts'
import { connectRoom } from './connection.ts'
import { useDrops } from './drops.ts'

/**
 * The room poll is a safety net under the WebSocket. On a slow link a full snapshot (~1 MB) can take
 * longer than the 5 s poll: the old setInterval then stacked request on request (Dec 6: one GET took
 * 73 s, 60 s of it queued behind earlier ones). A poll must wait for its own answer before the next.
 */
type Call = { url: string; signal?: AbortSignal; tag?: string; answer: (snapshot: Snapshot, tag?: string) => void; unchanged: () => void }
let calls: Call[] = []
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }
const room = (id: string, revision: number) => ({ id, revision } as Snapshot)

beforeEach(() => {
  calls = []
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  Object.assign(globalThis, {
    location: { protocol: 'http:', host: 'table.test' },
    // No WebSocket server: the socket never opens, which is when the poll matters most.
    WebSocket: class { onopen?: () => void; onmessage?: () => void; onclose?: () => void; close() {} },
    fetch: (url: string, options?: RequestInit) => new Promise((resolve, reject) => {
      const signal = options?.signal ?? undefined
      signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      calls.push({ url, signal, tag: (options?.headers as Record<string, string> | undefined)?.['If-None-Match'],
        answer: (snapshot, tag) => resolve({ ok: true, status: 200, headers: new Headers(tag ? { ETag: tag } : {}), json: async () => snapshot }),
        unchanged: () => resolve({ ok: false, status: 304, headers: new Headers() }) })
    })
  })
  useRoomStore.getState().enterRoom(room('a', 1))
})
afterEach(() => { mock.timers.reset() })

test('a room poll slower than the 5 s interval never overlaps the next one', async () => {
  const stop = connectRoom('a')
  mock.timers.tick(5000)
  assert.equal(calls.length, 1)
  // The answer takes 20 s: no second request starts meanwhile.
  for (let i = 0; i < 3; i++) { mock.timers.tick(5000); await flush() }
  assert.equal(calls.length, 1, 'polls overlapped while the first was still pending')
  calls[0].answer(room('a', 2))
  await flush()
  assert.equal(useRoomStore.getState().room?.revision, 2)
  // The next poll comes 5 s after the answer.
  mock.timers.tick(4999)
  assert.equal(calls.length, 1)
  mock.timers.tick(1)
  assert.equal(calls.length, 2)
  stop()
})

test('a poll that never answers is abandoned after 30 s and polling carries on', async () => {
  const stop = connectRoom('a')
  mock.timers.tick(5000)
  assert.equal(calls.length, 1)
  mock.timers.tick(30000)
  await flush()
  assert.equal(calls[0].signal?.aborted, true)
  mock.timers.tick(5000)
  assert.equal(calls.length, 2)
  calls[1].answer(room('a', 3))
  await flush()
  assert.equal(useRoomStore.getState().room?.revision, 3)
  stop()
})

test('leaving a room stops its poll, and its late answer never lands in the next room', async () => {
  const stop = connectRoom('a')
  mock.timers.tick(5000)
  stop()
  useRoomStore.getState().enterRoom(room('b', 7))
  const stopB = connectRoom('b')
  calls[0].answer(room('a', 9))
  await flush()
  assert.equal(useRoomStore.getState().room?.id, 'b')
  // Only room b is polled from now on.
  mock.timers.tick(5000)
  assert.deepEqual(calls.slice(1).map(call => call.url), ['/api/rooms/b'])
  stopB()
})

test('a poll that brings nothing new does not draw the table again; a changed room and an unconfirmed drop still do', async () => {
  const stop = connectRoom('a')
  const poll = async (answer: (call: Call) => void) => { mock.timers.tick(5000); answer(calls.at(-1)!); await flush() }
  let draws = 0
  const off = useRoomStore.subscribe((state, before) => { if (state.room !== before.room) draws++ })
  await poll(call => call.answer(room('a', 1), 'W/"one"'))
  assert.equal(draws, 0, 'the same room was taken again')
  await poll(call => call.unchanged())
  assert.equal(calls[1].tag, 'W/"one"')
  assert.equal(draws, 0)
  // Same revision, other content (a table restored from a backup): taken.
  await poll(call => call.answer({ ...room('a', 1), name: 'Restored' } as Snapshot, 'W/"two"'))
  assert.equal(draws, 1)
  await poll(call => call.answer(room('a', 2), 'W/"three"'))
  assert.equal(draws, 2)
  useDrops.setState({ drops: [{ key: 'k', sceneId: 's', to: new Map() }] })
  await poll(call => call.unchanged())
  assert.equal(draws, 3, 'a waiting drop was not nudged')
  useDrops.setState({ drops: [] })
  off()
  stop()
})

/** Sockets a test can open, feed and leave to die without a word. */
function sockets() {
  const all: { onopen?: () => void; onmessage?: (event: { data: string }) => void; onclose?: () => void; closed: boolean; say: (snapshot: Snapshot) => void }[] = []
  Object.assign(globalThis, { WebSocket: class {
    onopen?: () => void; onmessage?: (event: { data: string }) => void; onclose?: () => void; closed = false
    constructor() { all.push(this) }
    close() { this.closed = true }
    say(snapshot: Snapshot) { this.onmessage?.({ data: JSON.stringify(snapshot) }) }
  } })
  return all
}
const online = () => useRoomStore.getState().online

test('a line that dies without closing is noticed by the poll: offline is said and a new socket takes over', async () => {
  const all = sockets(), stop = connectRoom('a')
  all[0].onopen!(); all[0].say(room('a', 1))
  assert.equal(online(), true)
  mock.timers.tick(5000)
  mock.timers.tick(7999)
  assert.deepEqual([online(), all.length], [true, 1])
  mock.timers.tick(1)
  assert.deepEqual([online(), all.length, all[0].closed], [false, 2, true])
  all[1].onopen!(); all[1].say(room('a', 2))
  assert.equal(online(), true)
  // The dead one's close event comes minutes later: it is not this line's.
  all[0].onclose!()
  assert.equal(online(), true)
  // The poll itself was not given up, and one silence renews the socket once.
  assert.equal(calls[0].signal?.aborted, false)
  mock.timers.tick(10000)
  assert.equal(all.length, 2)
  stop()
})

test('an answer that has begun is a line that lives, however long the rest takes', async () => {
  const all = sockets(), stop = connectRoom('a')
  Object.assign(globalThis, { fetch: async () => ({ ok: true, status: 200, headers: new Headers(), json: () => new Promise(() => {}) }) })
  all[0].onopen!(); all[0].say(room('a', 1))
  mock.timers.tick(5000)
  await flush()
  mock.timers.tick(20000)
  assert.deepEqual([online(), all.length], [true, 1])
  stop()
})

test('a socket that does not bring what the poll brought is replaced; one that is only behind it is not', async () => {
  const all = sockets(), stop = connectRoom('a')
  all[0].onopen!(); all[0].say(room('a', 1))
  mock.timers.tick(5000)
  calls[0].answer(room('a', 2)); await flush()
  mock.timers.tick(4000)
  all[0].say(room('a', 2))
  mock.timers.tick(1000); await flush()
  calls[1].answer(room('a', 3)); await flush()
  assert.equal(all.length, 1)
  for (let i = 0; i < 3; i++) { mock.timers.tick(5000); await flush(); calls.at(-1)!.unchanged(); await flush() }
  assert.deepEqual([online(), all.length], [false, 2])
  stop()
})

test('a socket that never opens is given up for another, and none is opened after leaving', async () => {
  const all = sockets(), stop = connectRoom('a')
  for (let i = 0; i < 3; i++) { mock.timers.tick(5000); await flush(); calls.at(-1)!.unchanged(); await flush() }
  assert.equal(all.length, 2)
  stop()
  mock.timers.tick(60000)
  assert.equal(all.length, 2)
})
