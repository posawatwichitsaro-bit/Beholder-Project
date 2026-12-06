import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'
import type { Snapshot } from '../../shared/model.ts'
import { useRoomStore } from './roomStore.ts'
import { connectRoom } from './connection.ts'

/**
 * The room poll is a safety net under the WebSocket. On a slow link a full snapshot (~1 MB) can take
 * longer than the 5 s poll: the old setInterval then stacked request on request (Dec 6: one GET took
 * 73 s, 60 s of it queued behind earlier ones). A poll must wait for its own answer before the next.
 */
type Call = { url: string; signal?: AbortSignal; answer: (snapshot: Snapshot) => void }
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
      calls.push({ url, signal, answer: snapshot => resolve({ ok: true, status: 200, json: async () => snapshot }) })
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
