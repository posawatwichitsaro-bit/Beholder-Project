import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { landedKept } from '../../shared/model.ts'
import type { Snapshot } from '../../shared/model.ts'
import { dropObject, dropTokens, stepLimit, stepToken, useDrops, withDrops } from './drops.ts'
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
  assert.deepEqual([held[0].body?.type, held[0].body?.tokens], ['moveTokens', [{ id: 't1', x: 4, y: 3 }]])
  assert.ok(!('revision' in held[0].body!), 'taken at any revision: someone else\'s change does not refuse it')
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

test('a snapshot that names the drop ends it before the reply, and the token follows later moves, also back home', async () => {
  for (const [later, revision] of [[[7, 5], 10], [[1, 1], 20]] as [[number, number], number][]) {
    held = []
    const { accept } = useRoomStore.getState()
    accept(room(revision, { t1: [1, 1], t2: [2, 1] }))
    const done = dropTokens('s1', [from('t1', [1, 1], [4, 3])])
    await tick()
    const key = held[0].body!.commandId as string
    accept({ ...room(revision + 1, { t1: [1, 1], t2: [9, 1] }), landed: ['another'] })
    assert.deepEqual(shown(), [4, 3], 'newer than the pick-up, but still from before the drop')
    accept({ ...room(revision + 2, { t1: [4, 3], t2: [9, 1] }), landed: ['another', key] })
    assert.deepEqual(shown(), [4, 3])
    accept({ ...room(revision + 3, { t1: later, t2: [9, 1] }), landed: ['another', key] })
    assert.deepEqual(shown(), later, 'the reply is still on its way')
    accept(room(revision + 1, { t1: [1, 1], t2: [9, 1] }))
    assert.deepEqual(shown(), later, 'an old push changes nothing')
    await held[0].answer({ revision: revision + 2 })
    assert.deepEqual(shown(), later)
    await held[1].answer({ ...room(revision + 3, { t1: later, t2: [9, 1] }), landed: [key] })
    assert.equal(await done, true)
  }
})

test('snapshots that skipped past a drop: the server is asked, and only an answer that has it ends it', async () => {
  const many = Array.from({ length: landedKept }, (_, index) => 'other-tab-' + index)
  const { accept } = useRoomStore.getState()
  accept({ ...room(6, { t1: [1, 1], t2: [2, 1] }), landed: ['old', 'known'] })
  void dropTokens('s1', [from('t1', [1, 1], [4, 3])])
  await tick()
  const key = held[0].body!.commandId as string
  // Still reaching back to what this screen knew: the drop is simply not in yet, nothing to ask.
  accept({ ...room(20, { t1: [1, 1], t2: [2, 1] }), landed: ['known', ...many.slice(1)] })
  assert.equal(held.length, 1)
  assert.deepEqual(shown(), [4, 3])
  // The list turned over. Not made yet: it stays, and the next snapshot asks again.
  accept({ ...room(40, { t1: [1, 1], t2: [2, 1] }), landed: many })
  assert.match(held[1].url, new RegExp('/drops\\?ids=' + key + '$'))
  await held[1].answer([])
  assert.deepEqual(shown(), [4, 3], 'a snapshot from before the drop does not put it back')
  accept({ ...room(41, { t1: [1, 1], t2: [2, 1] }), landed: many })
  await held[2].answer({ error: 'offline' }, 503)
  assert.deepEqual(shown(), [4, 3])
  // Made in revision 43, but the snapshot here is 42: held until one that has it.
  accept({ ...room(42, { t1: [1, 1], t2: [2, 1] }), landed: many })
  await held[3].answer([{ id: key, revision: 43 }])
  assert.deepEqual(shown(), [4, 3])
  accept({ ...room(80, { t1: [7, 5], t2: [2, 1] }), landed: many })
  assert.deepEqual(shown(), [7, 5])
  assert.equal(held.length, 4, 'and nothing more is asked')
  // Commands go one at a time: let this one finish for the tests after it.
  await held[0].answer({ revision: 43 })
  await held[4].answer({ ...room(80, { t1: [7, 5], t2: [2, 1] }), landed: many })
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
  assert.deepEqual(held[2].body?.tokens, [{ id: 't1', x: 4, y: 6 }], 'the last drop, wherever the server has it')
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

test('an object stays where it was dropped, and goes back when refused', async () => {
  const chest = (revision: number, x: number) => {
    const next = room(revision, { t1: [1, 1] })
    next.scenes[0].objects = [{ id: 'o1', x, y: 2 }] as never
    return next
  }
  const x = () => { const now = useRoomStore.getState().room!; return withDrops(now.scenes[0], useDrops.getState().drops, now.revision).objects![0].x }
  useRoomStore.getState().accept(chest(6, 2))
  const first = dropObject('s1', from('o1', [2, 2], [5, 2]))
  assert.equal(x(), 5)
  await tick()
  assert.deepEqual([held[0].body?.type, held[0].body?.objectId, held[0].body?.x, held[0].body?.y], ['moveObject', 'o1', 5, 2])
  useRoomStore.getState().accept(chest(7, 2))
  assert.equal(x(), 5, 'someone else changed the room meanwhile')
  await held[0].answer({ revision: 8 })
  await held[1].answer(chest(8, 5))
  assert.equal(await first, true)
  const second = dropObject('s1', from('o1', [5, 2], [9, 2]))
  await tick()
  await held[2].answer({ error: 'ชั้นนี้ล็อกอยู่' }, 400)
  assert.equal(x(), 5)
  await held[3].answer(chest(8, 5))
  assert.equal(await second, false)
})

const onScene = (revision: number, x: number) => ({ ...room(revision, { t1: [x, 1] }), activeSceneId: 's1' }) as Snapshot
const right = () => stepToken('s1', 't1', { x: 1, y: 0 })

test('arrow steps show at once, go out one square each, and nothing pressed past the limit is walked later', async () => {
  useRoomStore.getState().accept(onScene(6, 1))
  const steps = Array.from({ length: stepLimit + 10 }, right)
  const end = 1 + stepLimit
  assert.deepEqual(shown(), [end, 1], 'before anything was answered')
  await tick()
  for (let index = 0; index < stepLimit; index++) {
    const { body, answer } = held[index * 2]
    assert.deepEqual([body?.type, body?.dx, body?.dy], ['stepCharacter', 1, 0])
    assert.equal(held.length, index * 2 + 1, 'one at a time')
    await answer({ revision: 7 + index })
    await held[index * 2 + 1].answer(onScene(7 + index, 2 + index))
    assert.deepEqual(shown(), [end, 1], 'an update from the middle of the walk does not pull it back')
  }
  assert.equal((await Promise.all(steps)).filter(Boolean).length, stepLimit)
  assert.equal(held.length, stepLimit * 2)
  useRoomStore.getState().accept(onScene(20, 9))
  assert.deepEqual(shown(), [9, 1], 'answered: later moves by others show')
})

test('a refused arrow step takes those after it back, unsent, and the next press starts from there', async () => {
  useRoomStore.getState().accept(onScene(6, 1))
  const steps = [right(), right(), right()]
  await tick()
  await held[0].answer({ revision: 7 })
  await held[1].answer(onScene(7, 2))
  assert.deepEqual(shown(), [4, 1])
  await held[2].answer({ error: 'ไม่ได้' }, 400)
  assert.deepEqual(shown(), [2, 1], 'back on the last square the server gave it')
  const next = right()
  assert.deepEqual(shown(), [3, 1])
  await held[3].answer(onScene(7, 2))
  assert.deepEqual(await Promise.all(steps), [true, false, false])
  assert.equal(held.length, 5, 'the third step never went out')
  assert.equal(held[4].body?.type, 'stepCharacter')
  await held[4].answer({ revision: 8 })
  await held[5].answer(onScene(8, 3))
  assert.equal(await next, true)
  assert.deepEqual(shown(), [3, 1])
})
