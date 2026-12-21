import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import type { Snapshot } from '../../shared/model.ts'
import { dropTokens, moveCommand, useDrops, withDrops } from './drops.ts'
import { useRoomStore } from './roomStore.ts'
import { queueLimit, sendCommand } from './useCommand.ts'

type Spots = Record<string, [number, number]>
const room = (revision: number, spots: Spots) => ({
  id: 'room-1', revision, me: { id: 'm1', name: 'Mira', role: 'player' }, actors: [],
  scenes: [{ id: 's1', tokens: Object.entries(spots).map(([id, [x, y]]) => ({ id, actorId: 'a-' + id, x, y })) }]
}) as unknown as Snapshot
/** Where the board shows a token now. */
const shown = (id = 't1') => {
  const now = useRoomStore.getState().room!
  const token = withDrops(now.scenes[0], useDrops.getState().drops, now.revision).tokens.find(item => item.id === id)!
  return [token.x, token.y]
}
const from = (id: string, a: [number, number], b: [number, number]) => ({ id, from: { x: a[0], y: a[1] }, to: { x: b[0], y: b[1] } })

/** A server whose answers wait until the test lets them go. */
type Held = { url: string; body?: Record<string, unknown>; answer: (body: unknown, status?: number) => Promise<void> }
let held: Held[] = []
const realFetch = globalThis.fetch
const tick = () => new Promise(resolve => setTimeout(resolve, 0))
beforeEach(() => {
  held = []
  useDrops.setState({ drops: [] })
  useRoomStore.getState().enterRoom(room(5, { t1: [1, 1], t2: [2, 1] }))
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => new Promise(resolve => held.push({
    url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined,
    answer: async (body, status = 200) => {
      resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }))
      for (let turn = 0; turn < 3; turn++) await tick()
    }
  }))) as typeof fetch
})
afterEach(() => { globalThis.fetch = realFetch })

test('a drop shows at once and stays through stale updates until a snapshot has it', async () => {
  const done = dropTokens('s1', [from('t1', [1, 1], [4, 3])])
  assert.deepEqual(shown(), [4, 3], 'before the command even left')
  await tick()
  assert.deepEqual([held[0].body?.type, held[0].body?.dx, held[0].body?.dy, held[0].body?.revision], ['moveTokens', 3, 2, 5])
  useRoomStore.getState().accept(room(5, { t1: [1, 1], t2: [2, 1] }))
  assert.deepEqual(shown(), [4, 3], 'a poll from before the drop')
  await held[0].answer({ revision: 6 })
  assert.deepEqual(shown(), [4, 3], 'accepted, its snapshot still on the way')
  await held[1].answer({ error: 'offline' }, 503)
  assert.equal(await done, true)
  assert.deepEqual(shown(), [4, 3], 'the refresh failed: the old snapshot still does not put it back')
  useRoomStore.getState().accept(room(6, { t1: [4, 3], t2: [2, 1] }))
  assert.deepEqual(shown(), [4, 3])
  useRoomStore.getState().accept(room(7, { t1: [9, 9], t2: [2, 1] }))
  assert.deepEqual(shown(), [9, 9], 'confirmed: later moves by others show')
})

test('a refused drop goes back the moment the server says no', async () => {
  const done = dropTokens('s1', [from('t1', [1, 1], [4, 3])])
  await tick()
  await held[0].answer({ error: 'ชั้นนี้ล็อกอยู่' }, 400)
  assert.equal(held.length, 2, 'the refresh is still waiting')
  assert.deepEqual(shown(), [1, 1])
  assert.equal(useRoomStore.getState().error, 'ชั้นนี้ล็อกอยู่')
  await held[1].answer(room(5, { t1: [1, 1], t2: [2, 1] }))
  assert.equal(await done, false)
})

test('quick drops of one token end at the last one, also when an earlier one is refused', async () => {
  const first = dropTokens('s1', [from('t1', [1, 1], [4, 1])])
  const second = dropTokens('s1', [from('t1', [4, 1], [4, 6])])
  assert.deepEqual(shown(), [4, 6])
  await tick()
  assert.equal(held.length, 1, 'the second waits its turn')
  await held[0].answer({ error: 'ไม่ได้' }, 409)
  assert.deepEqual(shown(), [4, 6], 'the later drop still holds')
  await held[1].answer(room(6, { t1: [1, 1], t2: [2, 1] }))
  assert.equal(await first, false)
  assert.deepEqual([held[2].body?.dx, held[2].body?.dy, held[2].body?.revision], [3, 5, 6], 'from where the server has it to the last drop')
  await held[2].answer({ revision: 7 })
  await held[3].answer(room(7, { t1: [4, 6], t2: [2, 1] }))
  assert.equal(await second, true)
  assert.deepEqual(shown(), [4, 6])
})

test('a drop the queue has no room for goes back too', async () => {
  const waiting = Array.from({ length: queueLimit + 1 }, () => sendCommand({ type: 'chat' }))
  assert.equal(await dropTokens('s1', [from('t1', [1, 1], [4, 3])]), false)
  assert.deepEqual(shown(), [1, 1])
  await tick()
  for (let index = 0; index < held.length; index++) await held[index].answer(held[index].body ? {} : room(6, { t1: [1, 1], t2: [2, 1] }))
  await Promise.all(waiting)
})

test('a drop is sent as the step from the server\'s square; a group that lost its shape moves by the drag', () => {
  const pair = [from('t1', [1, 1], [3, 1]), from('t2', [2, 1], [4, 1])]
  const step = (spots: Spots, tokens = pair) => { const made = moveCommand(room(5, spots), 's1', tokens); return made && [made.dx, made.dy] }
  assert.deepEqual(step({ t1: [1, 1], t2: [2, 1] }), [2, 0])
  assert.deepEqual(step({ t1: [1, 4], t2: [2, 4] }), [2, -3], 'both were moved together meanwhile')
  assert.deepEqual(step({ t1: [1, 1], t2: [8, 8] }), [2, 0], 'one was moved away')
  assert.equal(step({ t1: [3, 1], t2: [2, 1] }, [pair[0]]), undefined, 'already there')
})
