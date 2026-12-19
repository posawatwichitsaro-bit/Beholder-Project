import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import type { Actor, Snapshot } from '../../shared/model.ts'
import { blankSheet } from '../../shared/model.ts'
import { useRoomStore } from './roomStore.ts'
import { sendCommand } from './useCommand.ts'
import { hpHolds, keepSight, rebaseCommand, rebaseFields, seeing, withHolds, writtenOn } from './pacing.ts'
import { retryChat, sendChat, useChatOutbox, waitingLines } from './chatOutbox.ts'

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

const hero = { ...blankSheet(), id: 'hero', ownerId: 'm1', name: 'Hawk', speed: 30, ac: 14, hp: 20, maxHp: 20, skills: 'Stealth +5' } as Actor
const room = (revision: number, actor: Actor = hero, overrides: Partial<Snapshot> = {}) => ({
  id: 'room-1', revision, me: { id: 'm1', name: 'Mira', role: 'player' }, members: [], actors: [actor], publicActors: [{ ...actor }],
  scenes: [], rolls: [], log: [], ...overrides
}) as unknown as Snapshot
const sheetOf = (actor: Actor) => { const { id: _id, ownerId: _owner, ...sheet } = actor as Actor & { ownerId?: string }; return sheet }

beforeEach(() => {
  calls = []
  hpHolds.clear()
  useChatOutbox.setState({ lines: [] })
  useRoomStore.getState().enterRoom(room(5))
})
afterEach(() => { globalThis.fetch = realFetch })

// 1. Chat on a slow or failed reply.

test('0.32.2: a chat line waits as sending, then gives way to the log line that carries its id', async () => {
  let release!: () => void
  respond(call => call.url.endsWith('/commands')
    ? new Promise(resolve => { release = () => resolve(ok({})) })
    : ok(room(6, hero, { log: [{ id: String(calls[0].body?.commandId), at: 1, kind: 'chat', text: 'hello', name: 'Mira' }] })))
  const sent = sendChat(sendCommand, 'room-1', 'hello')
  await new Promise(resolve => setTimeout(resolve, 0))
  const [line] = useChatOutbox.getState().lines
  assert.equal(line.text, 'hello')
  assert.equal(line.failed, false, 'shown as sending while the reply is slow')
  const body = calls[0].body!
  assert.equal(body.commandId, line.id, 'the line keeps its own command id')
  assert.equal('revision' in body, false, 'a chat line is not tied to a revision')
  // The log line pushed before the reply hides the waiting copy: never shown twice.
  assert.equal(waitingLines([line], 'room-1', [{ id: line.id, at: 1, kind: 'chat', text: 'hello' }]).length, 0)
  release()
  assert.equal(await sent, true)
  assert.deepEqual(useChatOutbox.getState().lines, [], 'done once the server took it')
})

test('0.32.2: a chat line that cannot be sent stays as failed, and its retry is the very same command', async () => {
  let down = true
  respond(call => call.url.endsWith('/commands') ? (down ? fail(502, 'เชื่อมต่อไม่สำเร็จ') : ok({})) : ok(room(6)))
  assert.equal(await sendChat(sendCommand, 'room-1', 'ช่วยด้วย', 'dm'), false)
  const [line] = useChatOutbox.getState().lines
  assert.equal(line.failed, true, 'kept, with a retry, not dropped')
  assert.equal(line.to, 'dm')
  down = false
  assert.equal(await retryChat(sendCommand, line.id), true)
  const sends = calls.filter(call => call.url.endsWith('/commands')).map(call => JSON.stringify(call.body))
  assert.equal(sends.length, 2)
  assert.equal(sends[0], sends[1], 'the same payload: the server answers a repeat from its receipt')
  assert.deepEqual(useChatOutbox.getState().lines, [])
})

test('0.32.2: no answer at all is retried once with the same payload', async () => {
  let first = true
  respond(call => {
    if (call.url.endsWith('/commands') && first) { first = false; throw new TypeError('network') }
    return call.url.endsWith('/commands') ? ok({}) : ok(room(6))
  })
  assert.equal(await sendChat(sendCommand, 'room-1', 'again'), true)
  const sends = calls.filter(call => call.url.endsWith('/commands')).map(call => JSON.stringify(call.body))
  assert.equal(sends.length, 2)
  assert.equal(sends[0], sends[1])
})

// 2. Two people on one sheet.

test('0.32.2: a sheet save changes only what was edited: another person\'s Speed is never put back', () => {
  // Mira opened the sheet at Speed 30; meanwhile the DM saved Speed 25. Mira only fixes her skills.
  const opened = hero
  const server = { ...hero, speed: 25, ac: 16 }
  const mine = { ...sheetOf(opened), skills: 'Stealth +7' }
  const { command, written } = writtenOn({ type: 'sheet', actorId: 'hero', base: opened, sheet: mine }, room(6, server))
  const out = rebaseCommand(command, written, room(6, server)).sheet as Record<string, unknown>
  assert.equal(out.speed, 25, 'Speed follows the server')
  assert.equal(out.ac, 16, 'AC too')
  assert.equal(out.skills, 'Stealth +7', 'her own edit goes out')
  assert.equal('id' in out || 'ownerId' in out, false, 'creature fields are not sent as sheet fields')
  // Both edited the same field: the later save wins, as before.
  const both = rebaseCommand({ ...command, sheet: { ...mine, speed: 35 } }, written, room(6, server)).sheet as Record<string, unknown>
  assert.equal(both.speed, 35)
})

test('0.32.2: nested sheet objects merge field by field; lists are one field', () => {
  const base = { name: 'Hawk', calculations: { level: 3, armor: { base: 11, dex: true } }, attacks: [{ name: 'Bow' }] }
  const latest = { name: 'Hawk', calculations: { level: 4, armor: { base: 11, dex: true } }, attacks: [{ name: 'Bow' }, { name: 'Dagger' }], portrait: 'p1' }
  const sent = { name: 'Hawk', calculations: { level: 3, armor: { base: 13, dex: true } }, attacks: [{ name: 'Bow' }] }
  const out = rebaseFields(sent, base, latest)
  assert.deepEqual(out.calculations, { level: 4, armor: { base: 13, dex: true } }, 'his level-up and her armor both stay')
  assert.deepEqual(out.attacks, latest.attacks, 'a list she left alone follows the server')
  assert.equal(out.portrait, 'p1', 'a field added meanwhile is kept')
  // She removed a field: it stays removed unless someone else changed it meanwhile.
  assert.equal('portrait' in rebaseFields({ name: 'Hawk' }, { name: 'Hawk', portrait: 'p1' }, { name: 'Hawk', portrait: 'p1' }), false)
  assert.equal('portrait' in rebaseFields({ name: 'Hawk' }, { name: 'Hawk', portrait: 'p1' }, { name: 'Hawk', portrait: 'p2' }), false, 'both changed it: the later save wins')
})

test('0.32.2: a sheet that meets a newer room is made again on it and sent once more', async () => {
  let attempt = 0
  let latest = room(6, { ...hero, speed: 25 })
  respond(call => {
    if (!call.url.endsWith('/commands')) return ok(latest)
    attempt++
    return attempt === 1 ? fail(409, 'ข้อมูลเปลี่ยนแล้ว กรุณาลองอีกครั้ง') : ok({})
  })
  // The store still holds revision 5 (Speed 30) when the save goes out: the DM's save is not here yet.
  const ok1 = await sendCommand({ type: 'sheet', actorId: 'hero', base: hero, sheet: { ...sheetOf(hero), skills: 'Stealth +7' } })
  assert.equal(ok1, true)
  const sends = calls.filter(call => call.url.endsWith('/commands')).map(call => call.body!)
  assert.equal(sends.length, 2)
  assert.equal(sends[0].revision, 5)
  assert.equal(sends[1].revision, 6, 'sent again on the room it met')
  assert.notEqual(sends[0].commandId, sends[1].commandId)
  const sheet = sends[1].sheet as Record<string, unknown>
  assert.equal(sheet.speed, 25, 'the DM\'s Speed stays')
  assert.equal(sheet.skills, 'Stealth +7')
  latest = room(7)
})

test('0.32.2: other commands that meet a newer room are not sent again', async () => {
  respond(call => call.url.endsWith('/commands') ? fail(409, 'ข้อมูลเปลี่ยนแล้ว กรุณาลองอีกครั้ง') : ok(room(6)))
  assert.equal(await sendCommand({ type: 'move', tokenId: 't', x: 1, y: 1 }), false)
  assert.equal(calls.filter(call => call.url.endsWith('/commands')).length, 1)
})

// 3. Blinded: the board waits for the dice too.

test('0.32.2: a Blinded board shows only once the Blinded itself shows on this screen', () => {
  const goblin = { ...blankSheet('monster'), id: 'goblin', ownerId: 'dm', name: 'Goblin' } as Actor
  const scene = (tokens: { id: string; actorId: string; x: number; y: number }[]) => ({ id: 's', name: 'S', cell: 48, originX: 0, originY: 0, tokens })
  const sighted = room(6, hero, { scenes: [scene([{ id: 't1', actorId: 'hero', x: 0, y: 0 }, { id: 't2', actorId: 'goblin', x: 2, y: 0 }])] as never })
  sighted.publicActors.push(goblin)
  const sight = seeing(sighted, {})
  // The save is still rolling here: Blinded is held, the server already sends the empty board.
  const blinded = { ...hero, conditions: 'Blinded' } as Actor
  const blind = room(7, blinded, { scenes: [scene([{ id: 't1', actorId: 'hero', x: 1, y: 0 }])] as never })
  const done = hpHolds.holdForDice('hero', { sheet: { conditions: '' }, view: { conditions: '' } })
  const held = withHolds(blind)
  const shown = keepSight(blind, held, seeing(blind, sight))
  assert.deepEqual(shown.scenes[0].tokens.map(token => [token.actorId, token.x]), [['hero', 1], ['goblin', 2]], 'the old board, her token where it is now')
  done()
  hpHolds.clear()
  const after = withHolds(blind)
  assert.equal(keepSight(blind, after, sight), after, 'once Blinded shows, the board is what the server sent')
  const dm = { ...blind, me: { id: 'dm', name: 'DM', role: 'dm' } } as Snapshot
  assert.equal(keepSight(dm, dm, sight), dm)
})
