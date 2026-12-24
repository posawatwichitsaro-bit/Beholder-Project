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
type Call = { url: string; signal?: AbortSignal; tag?: string; answer: (snapshot: Snapshot, tag?: string) => void; unchanged: () => void; begin: (length: number) => (snapshot: Snapshot) => void }
let calls: Call[] = []
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }
const room = (id: string, revision: number) => ({ id, revision } as Snapshot)

beforeEach(() => {
  calls = []
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] })
  Object.assign(globalThis, {
    location: { protocol: 'http:', host: 'table.test' },
    // No WebSocket server: the socket never opens, which is when the poll matters most.
    WebSocket: class { onopen?: () => void; onmessage?: () => void; onclose?: () => void; close() {} },
    fetch: (url: string, options?: RequestInit) => new Promise((resolve, reject) => {
      const signal = options?.signal ?? undefined
      signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      calls.push({ url, signal, tag: (options?.headers as Record<string, string> | undefined)?.['If-None-Match'],
        answer: (snapshot, tag) => resolve({ ok: true, status: 200, headers: new Headers(tag ? { ETag: tag } : {}), json: async () => snapshot }),
        unchanged: () => resolve({ ok: false, status: 304, headers: new Headers() }),
        // The answer's first bytes; the room is there when the function given back is called.
        begin: length => { let whole!: (snapshot: Snapshot) => void; const body = new Promise<Snapshot>(done => { whole = done })
          resolve({ ok: true, status: 200, headers: new Headers({ ETag: 'W/"x"', 'Content-Length': String(length) }), json: () => body }); return whole } })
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
  // The next poll comes after the answer: 5 s, or on a line as slow as this one 15 (loop r9).
  mock.timers.tick(14999)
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
  assert.deepEqual([online(), all.length], [false, 2])
  all[1].onopen!()
  assert.equal(online(), true)
  // It may only have been slow: it is let go once the other has brought the room.
  assert.equal(all[0].closed, false)
  all[1].say(room('a', 2))
  assert.deepEqual([online(), all[0].closed], [true, true])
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
  // The polls still bring the table, so it is not offline.
  assert.deepEqual([online(), all.length], [true, 2])
  all[1].onopen!(); all[1].say(room('a', 3))
  assert.equal(all[0].closed, true)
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

/** Goes on until the next poll has been asked. */
async function nextPoll() {
  const before = calls.length
  for (let i = 0; i < 20 && calls.length === before; i++) { mock.timers.tick(1000); await flush() }
  assert.equal(calls.length, before + 1)
}
/** A poll that is answered at once, `times` in a row, where nobody moves: "not changed", or the whole room if that was asked for. */
async function quickPolls(times: number) {
  for (let i = 0; i < times; i++) { await nextPoll(); const call = calls.at(-1)!; if (call.tag) call.unchanged(); else call.answer(useRoomStore.getState().room!, 'W/"x"'); await flush() }
}

test('loop r9: a slow line that lives is doubted once: what it brings late counts, and it is given longer from then on', async () => {
  const all = sockets(), stop = connectRoom('a')
  all[0].onopen!(); all[0].say(room('a', 1))
  mock.timers.tick(5000)
  mock.timers.tick(8000)
  assert.deepEqual([online(), all.length], [false, 2])
  // The poll is answered after 12 s: the line was slow, not dead.
  mock.timers.tick(4000)
  calls[0].answer(room('a', 2)); await flush()
  assert.deepEqual([online(), all[0].closed, all[1].closed], [true, false, true])
  all[0].say(room('a', 2))
  // The same silence again, and longer: no new socket, never offline.
  for (let revision = 3; revision < 6; revision++) {
    await nextPoll()
    mock.timers.tick(16000)
    assert.deepEqual([online(), all.length], [true, 2])
    calls.at(-1)!.answer(room('a', revision)); await flush()
    mock.timers.tick(4000)
    all[0].say(room('a', revision))
  }
  // Dead after all: noticed, only later.
  await nextPoll()
  mock.timers.tick(24000)
  assert.deepEqual([online(), all.length], [false, 3])
  stop()
})

test('loop r9: on a slow line a push may take three times as long as a poll does; a quick line does not wait so long', async () => {
  const all = sockets(), stop = connectRoom('a')
  all[0].onopen!(); all[0].say(room('a', 1))
  mock.timers.tick(5000); mock.timers.tick(7000)
  calls[0].answer(room('a', 2)); await flush()
  // The first comes 7 s after it, the second 5 s after that: it was quick.
  await quickPolls(2)
  mock.timers.tick(8000)
  assert.equal(all.length, 1, '20 s behind a poll that took 7')
  mock.timers.tick(1000)
  assert.deepEqual([online(), all.length], [true, 2])
  stop()
})

test('loop r9: what the socket brings while a poll waits is a line that lives', async () => {
  const all = sockets(), stop = connectRoom('a')
  all[0].onopen!(); all[0].say(room('a', 1))
  mock.timers.tick(5000)
  for (let revision = 2; revision < 5; revision++) { mock.timers.tick(6000); all[0].say(room('a', revision)) }
  assert.deepEqual([online(), all.length], [true, 1])
  mock.timers.tick(8000)
  assert.deepEqual([online(), all.length], [false, 2])
  stop()
})

test('loop r9: on another network only the new socket counts, though the old one still has something to say', async () => {
  const hear: Record<string, () => void> = {}, target = { addEventListener: (name: string, run: () => void) => { hear[name] = run }, removeEventListener: () => {} }
  Object.assign(globalThis, { window: { ...target, document: target } })
  try {
    const all = sockets(), stop = connectRoom('a')
    all[0].onopen!(); all[0].say(room('a', 1))
    mock.timers.tick(5000)
    hear.online()
    assert.deepEqual([online(), all.length], [false, 2])
    calls[0].answer(room('a', 2)); await flush()
    assert.equal(online(), false)
    // On its way before the change: taken, but it does not end the search.
    all[0].say(room('a', 3))
    assert.deepEqual([useRoomStore.getState().room?.revision, all[1].closed], [3, false])
    all[1].onopen!(); all[1].say(room('a', 4))
    assert.deepEqual([online(), all[0].closed, all[1].closed], [true, true, false])
    stop()
  } finally { delete (globalThis as { window?: unknown }).window }
})

test('loop r9: a second socket that cannot open is dropped if the first one speaks, and tried again if it does not', async () => {
  const all = sockets(), stop = connectRoom('a')
  all[0].onopen!(); all[0].say(room('a', 1))
  mock.timers.tick(5000)
  mock.timers.tick(8000)
  assert.equal(all.length, 2)
  mock.timers.tick(3000)
  all[0].say(room('a', 2))
  assert.deepEqual([online(), all[0].closed, all[1].closed], [true, false, true])
  mock.timers.tick(4000)
  assert.deepEqual([online(), all.length], [true, 2])
  // Its late close event, and the first one's own, are told apart.
  all[1].onclose!()
  assert.equal(online(), true)
  all[0].onclose!()
  assert.equal(online(), false)
  mock.timers.tick(1200)
  assert.equal(all.length, 3)
  mock.timers.tick(15000)
  assert.deepEqual([online(), all.length, all[2].closed], [false, 4, true])
  stop()
})

test('loop r9: a silence while another socket is being opened says offline, and opens no third', async () => {
  const all = sockets(), stop = connectRoom('a')
  all[0].onopen!(); all[0].say(room('a', 1))
  mock.timers.tick(5000)
  calls[0].answer(room('a', 2)); await flush()
  await quickPolls(2)
  await nextPoll()
  // 15 s behind, and the poll of just now is not answered either.
  assert.deepEqual([online(), all.length], [true, 2])
  mock.timers.tick(8000)
  assert.deepEqual([online(), all.length, all[1].closed], [false, 2, false])
  mock.timers.tick(7000)
  assert.deepEqual([online(), all.length, all[1].closed], [false, 3, true])
  all[2].onopen!(); all[2].say(room('a', 3))
  assert.deepEqual([online(), all[0].closed], [true, true])
  stop()
})

test('loop r11: a line that was slow and is quick again is found dead as soon as any other, also where nobody moves', async () => {
  const all = sockets(), stop = connectRoom('a')
  all[0].onopen!(); all[0].say(room('a', 1))
  await nextPoll()
  mock.timers.tick(7000)
  all[0].say(room('a', 2))
  mock.timers.tick(5000)
  calls[0].answer(room('a', 2), 'W/"x"'); await flush()
  // Quick again, and nobody moves. Remembered as slow, the line is asked for the whole room; known to be quick, for changes only.
  await quickPolls(3)
  assert.deepEqual(calls.slice(1).map(call => call.tag), [undefined, undefined, 'W/"x"'])
  await nextPoll()
  mock.timers.tick(7999)
  assert.deepEqual([online(), all.length], [true, 1])
  mock.timers.tick(1)
  assert.deepEqual([online(), all.length], [false, 2])
  stop()
})

test('loop r11: a slow line where nobody moves for minutes is still known to be slow when someone does', async () => {
  const all = sockets(), stop = connectRoom('a'), now = room('a', 2), size = JSON.stringify(now).length
  all[0].onopen!(); all[0].say(room('a', 1))
  await nextPoll()
  mock.timers.tick(7000)
  all[0].say(now)
  mock.timers.tick(5000)
  calls[0].answer(now, 'W/"x"'); await flush()
  // The poll's room is a quarter of a push and takes 3 s: the push would take 12.
  for (let i = 0; i < 12; i++) { await nextPoll(); const whole = calls.at(-1)!.begin(size / 4); await flush(); mock.timers.tick(3000); whole(now); await flush() }
  // A move and a press: the push holds up everything else for 20 s. No second socket, which would only join the queue.
  await nextPoll()
  mock.timers.tick(20000)
  assert.deepEqual([online(), all.length], [true, 1])
  all[0].say(room('a', 3)); calls.at(-1)!.answer(room('a', 3)); await flush()
  assert.deepEqual([online(), all.length], [true, 1])
  // It is dead after all: noticed too, only later.
  await nextPoll()
  mock.timers.tick(24000)
  assert.deepEqual([online(), all.length], [false, 2])
  stop()
})
