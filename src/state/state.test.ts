import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import type { Snapshot } from '../../shared/model.ts'
import { useRoomStore } from './roomStore.ts'
import { sendCommand } from './useCommand.ts'
import { hpPercent, hpTone } from '../ui/hp.ts'

const room = (revision: number, overrides: Partial<Snapshot> = {}) =>
  ({ id: 'room-1', revision, me: { id: 'm1', name: 'Mira', role: 'player' }, ...overrides }) as unknown as Snapshot

type Call = { url: string; body?: Record<string, unknown> }
let calls: Call[] = []
const realFetch = globalThis.fetch

function respond(handler: (call: Call) => Response | Promise<Response>) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined }
    calls.push(call)
    return handler(call)
  }) as typeof fetch
}
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
const fail = (status: number, error: string) => new Response(JSON.stringify({ error }), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  calls = []
  useRoomStore.getState().enterRoom(room(5))
})
afterEach(() => { globalThis.fetch = realFetch })

test('the store ignores snapshots older than the one it holds', () => {
  const store = useRoomStore.getState()
  store.accept(room(4))
  assert.equal(useRoomStore.getState().room?.revision, 5)
  store.accept(room(7))
  assert.equal(useRoomStore.getState().room?.revision, 7)
  store.accept(room(1, { id: 'room-2' }))
  assert.equal(useRoomStore.getState().room?.id, 'room-2', 'a different room always replaces the held one')
})

test('a command carries the current revision, refreshes the room and clears pending', async () => {
  respond(call => call.url.endsWith('/commands') ? ok({ sceneId: 'scene-9' }) : ok(room(6)))
  let created = ''
  assert.equal(await sendCommand({ type: 'roll', formula: '1d20' }, id => { created = id }), true)
  const command = calls.find(call => call.url.endsWith('/commands'))!
  assert.equal(command.body?.revision, 5)
  assert.match(String(command.body?.commandId), /^[0-9a-f-]{36}$/)
  assert.equal(command.body?.privateRoll, false)
  assert.equal(useRoomStore.getState().room?.revision, 6)
  assert.equal(useRoomStore.getState().pending, 0)
  assert.equal(created, 'scene-9')
})

test('commands queue in order instead of being dropped, each with the revision it goes out with', async () => {
  let release!: () => void
  let revision = 5
  respond(call => call.url.endsWith('/commands')
    ? (call.body?.type === 'first' ? new Promise(resolve => { release = () => resolve(ok({})) }) : ok({}))
    : ok(room(++revision)))
  const first = sendCommand({ type: 'first' })
  const second = sendCommand({ type: 'second' })
  assert.equal(useRoomStore.getState().pending, 2)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(calls.filter(call => call.url.endsWith('/commands')).length, 1, 'the second waits for the first')
  release()
  assert.equal(await first, true)
  assert.equal(await second, true)
  const sent = calls.filter(call => call.url.endsWith('/commands'))
  assert.deepEqual(sent.map(call => call.body?.type), ['first', 'second'])
  assert.equal(sent[1].body?.revision, 6, 'the second reads the revision after the first refreshed it')
  assert.equal(useRoomStore.getState().pending, 0)
})

test('a failed command does not block the ones behind it', async () => {
  respond(call => call.url.endsWith('/commands')
    ? (call.body?.type === 'bad' ? fail(409, 'ห้องเปลี่ยนแล้ว') : ok({}))
    : ok(room(6)))
  const bad = sendCommand({ type: 'bad' })
  const good = sendCommand({ type: 'good' })
  assert.equal(await bad, false)
  assert.equal(await good, true)
})

test('a lost response is retried once with the same command id', async () => {
  let attempts = 0
  respond(call => {
    if (!call.url.endsWith('/commands')) return ok(room(6))
    attempts++
    if (attempts === 1) throw new TypeError('network down')
    return ok({})
  })
  assert.equal(await sendCommand({ type: 'roll' }), true)
  const sent = calls.filter(call => call.url.endsWith('/commands'))
  assert.equal(sent.length, 2)
  assert.equal(sent[0].body?.commandId, sent[1].body?.commandId)
})

test('a rejected command reports the server message and is not retried', async () => {
  respond(call => call.url.endsWith('/commands')
    ? new Response(JSON.stringify({ error: 'ให้ Token เข้าใกล้เป้าหมายก่อน' }), { status: 400 })
    : ok(room(5)))
  assert.equal(await sendCommand({ type: 'roll' }), false)
  assert.equal(useRoomStore.getState().error, 'ให้ Token เข้าใกล้เป้าหมายก่อน')
  assert.equal(calls.filter(call => call.url.endsWith('/commands')).length, 1)
})

test('DM private rolls apply only to roll-type commands', async () => {
  useRoomStore.getState().enterRoom(room(5, { me: { id: 'd', name: 'DM', role: 'dm' } } as Partial<Snapshot>))
  useRoomStore.getState().setPrivateRoll(true)
  respond(call => call.url.endsWith('/commands') ? ok({}) : ok(room(6)))
  await sendCommand({ type: 'sheetRoll' })
  await sendCommand({ type: 'adjustHp' })
  const [roll, adjust] = calls.filter(call => call.url.endsWith('/commands'))
  assert.equal(roll.body?.privateRoll, true)
  assert.equal(adjust.body?.privateRoll, false)
})

test('HP bars change band at half and a quarter, and keep friend and foe apart above half', () => {
  assert.equal(hpTone(24, 24, 'ally'), 'ally')
  assert.equal(hpTone(10, 10, 'foe'), 'foe')
  assert.equal(hpTone(12, 24, 'ally'), 'warn')
  assert.equal(hpTone(6, 24, 'foe'), 'critical')
  assert.equal(hpTone(0, 24, 'ally'), 'down')
  assert.equal(hpPercent(30, 24), 100)
  assert.equal(hpPercent(-3, 24), 0)
  assert.equal(hpPercent(7, 10), 70)
})

/** Loop r8: requests on a line that died without closing. `silent` ones never answer unless told to. */
const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve() }
test('a command with no answer in 8 s goes out again as the very same request, and the first answer counts', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let late!: (response: Response) => void
  const posts = () => calls.filter(call => call.url.endsWith('/commands'))
  respond(call => !call.url.endsWith('/commands') ? ok(room(6)) : posts().length === 1 ? new Promise(resolve => { late = resolve }) : ok({ rollIds: ['second'] }))
  let receipt: Record<string, unknown> | undefined
  const sending = sendCommand({ type: 'roll', formula: '1d20' }, undefined, value => { receipt = value })
  await settle()
  t.mock.timers.tick(7999); await settle()
  assert.equal(posts().length, 1)
  t.mock.timers.tick(1)
  assert.equal(await sending, true)
  assert.deepEqual(posts()[1].body, posts()[0].body)
  assert.deepEqual(receipt, { rollIds: ['second'] })
  late(ok({ rollIds: ['first'] })); await settle()
  assert.deepEqual([posts().length, receipt], [2, { rollIds: ['second'] }])
})

test('a resend that meets another dead connection is dropped for a new one; a line that is simply gone is still said at once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const posts = () => calls.filter(call => call.url.endsWith('/commands'))
  respond(call => !call.url.endsWith('/commands') ? ok(room(6)) : posts().length < 4 ? new Promise(() => {}) : ok({}))
  const sending = sendCommand({ type: 'roll', formula: '1d20' })
  await settle()
  for (const ms of [8000, 2000, 2000]) { t.mock.timers.tick(ms); await settle() }
  assert.equal(await sending, true)
  assert.deepEqual([posts().length, new Set(posts().map(call => call.body?.commandId)).size], [4, 1])
  calls = []
  respond(call => { if (call.url.endsWith('/commands')) throw new TypeError('Failed to fetch'); return ok(room(6)) })
  assert.equal(await sendCommand({ type: 'roll', formula: '1d20' }), false)
  assert.equal(posts().length, 2)
})

test('a slow line that answers after 12 s is still heard; one that never does gives up at 20 s and lets the next command go', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const waiting: ((response: Response) => void)[] = []
  respond(call => call.url.endsWith('/commands') && call.body?.type !== 'next' ? new Promise(resolve => { waiting.push(resolve) }) : ok(room(6)))
  const slow = sendCommand({ type: 'chat', text: 'a' })
  await settle()
  t.mock.timers.tick(12000); await settle()
  waiting[0](ok({}))
  assert.equal(await slow, true)
  let again = false
  const dead = sendCommand({ type: 'chat', text: 'b' }, undefined, undefined, refusal => { again = Boolean(refusal.again) })
  const next = sendCommand({ type: 'next' })
  await settle()
  t.mock.timers.tick(20000)
  assert.equal(await dead, false)
  assert.equal(again, true, 'it may have been done: the same request can be sent again')
  assert.equal(await next, true)
  assert.equal(useRoomStore.getState().pending, 0)
})

test('a snapshot that never comes after a command does not hold the next one', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  respond(call => call.url.endsWith('/commands') ? ok({}) : new Promise(() => {}))
  const first = sendCommand({ type: 'roll', formula: '1d4' })
  await settle()
  t.mock.timers.tick(8000)
  assert.equal(await first, true)
})
