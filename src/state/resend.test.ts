import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import type { Snapshot } from '../../shared/model.ts'
import { useRoomStore } from './roomStore.ts'
import { sendCommand } from './useCommand.ts'
import type { Refusal } from './useCommand.ts'

/** Loop r2: a press that crossed someone else's change, or got no answer, is never shown as sent and never done twice. */
type Fight = { turn?: number; goblin?: { hp?: number; x?: number }; attacks?: { name: string; bonus: number; damage: string }[] }
const room = (revision: number, { turn = 0, goblin = {}, attacks = [{ name: 'Mace', bonus: 5, damage: '1d6+3' }] }: Fight = {}) => ({
  id: 'room-1', name: 'R', revision, me: { id: 'p', name: 'Mira', role: 'player' }, members: [], rolls: [], activeSceneId: 's',
  scenes: [{ id: 's', name: 'S', cell: 48, originX: 0, originY: 0, combat: { id: 'f', order: [{ actorId: 'hero', initiative: 9 }, { actorId: 'goblin', initiative: 3 }], turn, round: 1 },
    tokens: [{ id: 't1', actorId: 'hero', x: 0, y: 0 }, { id: 't2', actorId: 'goblin', x: goblin.x ?? 1, y: 0 }] }],
  actors: [{ id: 'hero', name: 'Hero', hp: 9, attacks }], publicActors: [{ id: 'hero', name: 'Hero', hp: 9 }, { id: 'goblin', name: 'Goblin', hp: goblin.hp ?? 7 }]
}) as unknown as Snapshot
const attack = { type: 'useAction', sceneId: 's', actorId: 'hero', actionId: 'weapon:0', targetIds: ['goblin'] }

type Sent = { revision: number; commandId: string; replaces?: string[]; actionId?: string }
let sent: Sent[] = []
/** The server: `latest` is its room; each command meets the next of `answers` (the last one again after that). */
function serve(latest: Snapshot, ...answers: ('ok' | 'crossed' | 'lost' | 'rules' | 'gateway')[]) {
  sent = []
  globalThis.fetch = (async (url: string, options?: RequestInit) => {
    if (!String(url).endsWith('/commands')) return new Response(JSON.stringify(latest))
    sent.push(JSON.parse(String(options!.body)))
    const answer = answers[Math.min(sent.length, answers.length) - 1]
    if (answer === 'lost') throw new TypeError('Failed to fetch')
    if (answer === 'gateway') return new Response('<html>', { status: 502 })
    if (answer === 'ok') return new Response(JSON.stringify({ rollIds: ['r1'] }))
    return new Response(JSON.stringify({ error: answer === 'crossed' ? 'ข้อมูลเปลี่ยนแล้ว กรุณาลองอีกครั้ง' : 'ไม่มีช่องเวท' }), { status: answer === 'crossed' ? 409 : 400 })
  }) as typeof fetch
}
async function press(command: Record<string, unknown>) {
  let refusal: Refusal | undefined, answered = 0
  const ok = await sendCommand(command, undefined, () => { answered++ }, value => { refusal = value })
  return { ok, refusal, answered: () => answered }
}
beforeEach(() => { useRoomStore.getState().enterRoom(room(5)) })

test('an action or roll that met a newer room goes out once more on it', async () => {
  for (const command of [attack, { type: 'roll', formula: '1d6' }, { type: 'sheetRoll', rollType: 'save', actorId: 'hero' }]) {
    useRoomStore.getState().enterRoom(room(5))
    serve(room(6), 'crossed', 'ok')
    const { ok, refusal, answered } = await press(command)
    assert.deepEqual([ok, refusal, answered()], [true, undefined, 1], command.type)
    assert.deepEqual(sent.map(item => item.revision), [5, 6])
    assert.notEqual(sent[0].commandId, sent[1].commandId)
  }
})

test('it goes out once more only, and a second crossing is told', async () => {
  serve(room(6), 'crossed')
  const { ok, refusal } = await press(attack)
  assert.deepEqual([ok, sent.length, refusal?.status, refusal?.again], [false, 2, 409, undefined])
})

test('an attack is not sent again into another turn, at a fallen or moved target, or with other attacks on the sheet', async () => {
  for (const [why, change] of Object.entries<Fight>({ turn: { turn: 1 }, fallen: { goblin: { hp: 0 } }, moved: { goblin: { x: 9 } }, attacks: { attacks: [{ name: 'Bow', bonus: 5, damage: '1d8' }] } })) {
    useRoomStore.getState().enterRoom(room(5))
    serve(room(6, change), 'crossed', 'ok')
    const { ok, refusal } = await press(attack)
    assert.deepEqual([ok, sent.length, refusal?.status], [false, 1, 409], why)
  }
  // A wounded target is the same target.
  useRoomStore.getState().enterRoom(room(5))
  serve(room(6, { goblin: { hp: 2 } }), 'crossed', 'ok')
  assert.equal((await press(attack)).ok, true)
})

test('turn buttons and moves are never sent again by themselves', async () => {
  for (const type of ['next', 'previousTurn', 'endTurn', 'move', 'adjustHp', 'applyDamage']) {
    serve(room(6), 'crossed', 'ok')
    const { ok, refusal } = await press({ type, sceneId: 's', actorId: 'hero' })
    assert.deepEqual([ok, sent.length, refusal?.again], [false, 1, undefined], type)
  }
})

test('with no answer the same request can be sent again: the server knows it by its id', async () => {
  for (const [answer, tries] of [['lost', 2], ['gateway', 1]] as const) {
    useRoomStore.getState().enterRoom(room(5))
    serve(room(9), answer)
    const { ok, refusal, answered } = await press(attack)
    assert.deepEqual([ok, sent.length, typeof refusal?.again], [false, tries, 'function'], answer)
    assert.doesNotMatch(refusal!.message, /fetch/i, 'in Thai')
    const first = sent[0]
    serve(room(9), 'ok')
    assert.equal(await refusal!.again!(), true)
    assert.deepEqual(sent, [first], 'the very same request, old revision and all')
    assert.equal(answered(), 1)
    assert.equal(useRoomStore.getState().error, '')
  }
})

test('sent again after it never arrived, it meets the newer room like any press', async () => {
  serve(room(5), 'lost')
  const same = await press(attack)
  serve(room(7), 'crossed', 'ok')
  assert.equal(await same.refusal!.again!(), true)
  assert.deepEqual(sent.map(item => item.revision), [5, 7])
  useRoomStore.getState().enterRoom(room(5))
  serve(room(5), 'lost')
  const late = await press(attack)
  serve(room(7, { turn: 1 }), 'crossed', 'ok')
  assert.equal(await late.refusal!.again!(), false, 'the turn has passed')
  assert.equal(sent.length, 1)
})

test('what the rules refuse is said once, with nothing to send again', async () => {
  serve(room(5), 'rules')
  const { ok, refusal } = await press(attack)
  assert.deepEqual([ok, sent.length, refusal], [false, 1, { message: 'ไม่มีช่องเวท', status: 400 }])
})

test('loop r3: the same action pressed again names the press that got no answer, until its fate is known', async () => {
  const main = { ...attack, actionId: 'weapon:main' }
  serve(room(5), 'lost')
  await press(attack)
  const first = sent[0].commandId
  // Another target is still a second try; the sheet's main attack is the same Attack. Lost too, both are named.
  serve(room(5), 'lost')
  await press({ ...main, targetIds: ['hero'] })
  assert.deepEqual(sent.map(item => item.replaces), [[first], [first]], 'the retry of one request is that request')
  const second = sent[0].commandId
  serve(room(5), 'ok')
  await press({ ...attack, actionId: 'basic:dodge' })
  assert.equal(sent[0].replaces, undefined, 'another action is another action')
  await press({ ...attack, actorId: 'goblin' })
  assert.equal(sent.at(-1)!.replaces, undefined, 'and so is another creature\'s')
  await press(attack)
  assert.deepEqual(sent.at(-1)!.replaces, [first, second])
  await press(attack)
  assert.equal(sent.at(-1)!.replaces, undefined, 'answered: from here on every press is a new attack')
})

test('loop r3: a press waiting behind the lost one names it too, and a new turn starts clean', async () => {
  serve(room(5), 'lost', 'lost', 'ok')
  const [, behind] = [press(attack), press(attack)]
  assert.equal((await behind).ok, true)
  assert.deepEqual(sent[2].replaces, [sent[0].commandId])
  serve(room(5), 'gateway')
  await press(attack)
  useRoomStore.getState().enterRoom(room(6, { turn: 1 }))
  serve(room(6, { turn: 1 }), 'ok')
  await press(attack)
  assert.equal(sent[0].replaces, undefined)
})

test('loop r3: asking whether it was done sends nothing; once its result was shown, the next press is a new one', async () => {
  serve(room(5), 'ok')
  await press(attack) // nothing left over from the tests before
  serve(room(5), 'gateway')
  const { refusal } = await press(attack)
  const id = sent[0].commandId
  let made: object[] = []
  const reply = globalThis.fetch
  globalThis.fetch = (async (url: string, options?: RequestInit) => {
    if (!String(url).includes('/drops')) return reply(url, options)
    assert.ok(String(url).endsWith('/drops?ids=' + id))
    return new Response(JSON.stringify(made))
  }) as typeof fetch
  assert.equal(await refusal!.made!(), undefined, 'not done, as far as the server knows')
  made = [{ id, revision: 6, result: { revision: 6, rollIds: ['r1'] } }]
  const done = await refusal!.made!()
  assert.deepEqual(done!.receipt.rollIds, ['r1'])
  assert.equal(sent.length, 1)
  // Known but not shown yet: a press still names it.
  serve(room(5), 'gateway')
  await press(attack)
  assert.deepEqual(sent[0].replaces, [id])
  done!.seen()
  serve(room(5), 'ok')
  await press(attack)
  assert.ok(!sent[0].replaces!.includes(id))
})
