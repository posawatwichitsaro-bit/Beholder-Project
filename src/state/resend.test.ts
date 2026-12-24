import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import type { Snapshot } from '../../shared/model.ts'
import { useRoomStore } from './roomStore.ts'
import { pressNews, sendCommand, unsureSlot } from './useCommand.ts'
import { handSpell } from './resend.ts'
import type { PressNews, Refusal } from './useCommand.ts'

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
/** What asking about a press found: its receipt, if it is known by now. */
async function madeOf(refusal?: Refusal) {
  const done = await refusal!.made!()
  assert.notEqual(done, 'never')
  return done === 'never' ? undefined : done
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
  assert.equal(await madeOf(refusal), undefined, 'not done, as far as the server knows')
  made = [{ id, revision: 6, result: { revision: 6, rollIds: ['r1'] } }]
  const done = await madeOf(refusal)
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

/** The server's `/drops`: which presses it did, by the place they were sent in. */
function answerDrops(done: () => Record<string, unknown>[]) {
  const asked: string[][] = [], reply = globalThis.fetch
  globalThis.fetch = (async (url: string, options?: RequestInit) => {
    if (!String(url).includes('/drops')) return reply(url, options)
    const ids = new URL(String(url), 'http://x').searchParams.get('ids')!.split(',')
    asked.push(ids)
    return new Response(JSON.stringify(done().filter(item => ids.includes(String(item.id)))))
  }) as typeof fetch
  return asked
}

test('loop r4: two answers lost in a row: asking about the second press finds the first, and says it was that one', async () => {
  serve(room(5), 'ok')
  await press(attack) // nothing left over from the tests before
  serve(room(5), 'gateway')
  await press(attack)
  const first = sent[0].commandId
  serve(room(5), 'gateway')
  const { refusal } = await press(attack)
  const second = sent[0].commandId
  assert.deepEqual(sent[0].replaces, [first])
  let made: Record<string, unknown>[] = []
  const asked = answerDrops(() => made)
  assert.equal(await madeOf(refusal), undefined, 'neither, as far as the server knows')
  assert.deepEqual(asked, [[second, first]])
  made = [{ id: first, revision: 6, result: { revision: 6, rollIds: ['r1'] } }]
  const done = await madeOf(refusal)
  assert.deepEqual(done!.receipt, { revision: 6, rollIds: ['r1'], already: true })
  done!.seen()
  // The first never arrived and the second was done: that is this press's own result.
  made = [{ id: second, revision: 6, result: { revision: 6, rollIds: ['r2'] } }]
  assert.deepEqual((await madeOf(refusal))!.receipt, { revision: 6, rollIds: ['r2'] })
  serve(room(5), 'ok')
  await press(attack)
  assert.deepEqual([sent.length, sent[0].replaces], [1, undefined], 'shown: the next press is a new attack')
})

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)) }
const sheet = { type: 'sheetRoll', rollType: 'attack', sceneId: 's', actorId: 'hero', targetId: 'goblin', weaponIndex: 0 }

test('loop r4: an attack from the sheet is the same Attack as the bar\'s; other sheet rolls name nothing', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  serve(room(5), 'gateway')
  await press(sheet)
  const first = sent[0].commandId
  answerDrops(() => [])
  for (const [command, named] of [
    [{ ...sheet, rollType: 'damage' }, false], [{ ...sheet, rollType: 'spellAttack' }, false], [{ ...sheet, offHand: true }, false],
    [{ ...sheet, rollType: 'check' }, false], [{ ...sheet, actorId: 'goblin' }, false], [{ ...sheet, weaponIndex: undefined }, true]
  ] as const) {
    sent = []
    serve(room(5), 'ok')
    await press(command)
    assert.deepEqual(sent[0].replaces, named ? [first] : undefined, JSON.stringify(command))
  }
  // Lost on the sheet, pressed on the bar; then a turn later nothing is named.
  serve(room(5), 'gateway')
  await press(sheet)
  const id = sent[0].commandId
  serve(room(5), 'ok')
  await press(attack)
  assert.deepEqual(sent[0].replaces, [id])
  for (const rollType of ['damage', 'spellAttack', 'check']) {
    serve(room(5), 'gateway')
    await press({ ...sheet, rollType })
    const lost = sent[0].commandId
    serve(room(5), 'ok')
    await press({ ...sheet, rollType })
    assert.deepEqual(sent[0].replaces, rollType === 'check' ? undefined : [lost], rollType)
  }
  t.mock.timers.runAll()
  await settle()
})

test('loop r4: the page asks about a lost sheet attack by itself, tells it once, and the next press is a new attack', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const store = useRoomStore.getState
  let made: Record<string, unknown>[] = []
  serve(room(5), 'gateway')
  const asked = answerDrops(() => made)
  await press(sheet)
  await press(sheet)
  const [first, second] = sent.map(item => item.commandId)
  await settle()
  assert.ok(store().error)
  assert.equal(store().notice, '', 'nothing known, nothing claimed')
  const before = asked.length
  t.mock.timers.tick(4000)
  await settle()
  assert.equal(asked.length, before + 1, 'one question at a time, however many were lost')
  made = [{ id: first, revision: 5, result: { rollIds: ['r1'] } }]
  t.mock.timers.tick(4000)
  await settle()
  assert.deepEqual(asked.at(-1), [first, second])
  assert.equal(sent.length, 2, 'asking sends no attack')
  assert.equal(store().error, '')
  assert.match(store().notice, /ทำไปแล้ว 1 ครั้ง/)
  t.mock.timers.tick(60000)
  await settle()
  assert.equal(asked.length, before + 2, 'known: no more questions')
  serve(room(5), 'ok')
  await press(sheet)
  assert.equal(sent[0].replaces, undefined)
})

test('loop r4: a sheet attack answered with the earlier one says this press was not sent; asking stops with it, or with the room', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  serve(room(5), 'gateway')
  const asked = answerDrops(() => [])
  await press(sheet)
  globalThis.fetch = (async (url: string) => new Response(JSON.stringify(String(url).endsWith('/commands') ? { rollIds: ['r1'], already: true } : room(5)))) as typeof fetch
  await press(sheet)
  assert.match(useRoomStore.getState().notice, /ครั้งนี้ยังไม่ได้ส่ง/)
  const before = asked.length
  t.mock.timers.tick(60000)
  await settle()
  assert.equal(asked.length, before)
  serve(room(5), 'gateway')
  const later = answerDrops(() => [])
  await press(sheet)
  await settle()
  useRoomStore.getState().enterRoom({ ...room(1), id: 'room-2' } as Snapshot)
  const left = later.length
  t.mock.timers.tick(60000)
  await settle()
  assert.equal(later.length, left)
})

const cast = { type: 'cast', sceneId: 's', actorId: 'hero', spellId: 'srd:bless', slotLevel: 1, targetIds: ['hero', 'goblin'] }
const area = { kind: 'circle', from: { x: 1, y: 1 }, to: { x: 2, y: 1 } }

test('loop r5: a cast from the sheet names the lost one only when it is the same cast', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const named = async (lost: Record<string, unknown>, next: Record<string, unknown>) => {
    useRoomStore.getState().enterRoom(room(5))
    serve(room(5), 'gateway')
    await press(lost)
    const { commandId } = sent[0]
    serve(room(5), 'ok')
    await press(next)
    const found = Boolean(sent[0].replaces?.includes(commandId))
    // Forgotten before the next pair: the same press again, answered.
    await press(lost)
    await press(lost)
    assert.equal(sent.at(-1)!.replaces, undefined)
    return found
  }
  const bar = { type: 'useAction', sceneId: 's', actorId: 'hero', actionId: 'spell:srd:bless', targetIds: ['goblin', 'hero'], options: { slotLevel: 1 } }
  const placed = { ...cast, targetIds: undefined, area }
  for (const [why, lost, next, same] of [
    ['pressed again', cast, cast, true],
    ['its targets ticked in another order', cast, { ...cast, targetIds: ['goblin', 'hero'] }, true],
    ['an area is drawn anew by hand', placed, { ...placed, area: { ...area, to: { x: 2, y: 2 } } }, true],
    ['from the sheet, then the Action Bar', cast, bar, true],
    ['from the Action Bar, then the sheet', bar, cast, true],
    ['another target', cast, { ...cast, targetIds: ['hero'] }, false],
    ['another level', cast, { ...cast, slotLevel: 2 }, false],
    ['a Pact slot', cast, { ...cast, pact: true }, false],
    ['a ritual', cast, { ...cast, slotLevel: undefined, ritual: true }, false],
    ['another spell', cast, { ...cast, spellId: 'srd:bane' }, false],
    ['another caster', cast, { ...cast, actorId: 'goblin' }, false],
    ['an area, not targets', cast, placed, false],
    ['the Action Bar, another target', cast, { ...bar, targetIds: ['hero'] }, false],
    ['the Action Bar, another level', cast, { ...bar, options: { slotLevel: 2 } }, false]
  ] as const) assert.equal(await named(lost, next), same, why)
  // A new turn starts clean.
  serve(room(5), 'gateway')
  await press(cast)
  useRoomStore.getState().enterRoom(room(6, { turn: 1 }))
  serve(room(6, { turn: 1 }), 'ok')
  await press(cast)
  assert.equal(sent[0].replaces, undefined)
  t.mock.timers.runAll()
  await settle()
})

test('loop r5: the page finds out about each lost cast by itself; told, the next press is a new cast', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const store = useRoomStore.getState
  serve(room(5), 'ok')
  await press(cast) // nothing left over from the test before
  serve(room(5), 'gateway')
  let made: Record<string, unknown>[] = []
  answerDrops(() => made)
  const other = { ...cast, targetIds: ['hero'] }
  await press(cast)
  await press(other)
  const [first, second] = sent.map(item => item.commandId)
  assert.equal(sent[1].replaces, undefined)
  await settle()
  assert.equal(store().notice, '', 'nothing known, nothing claimed')
  // One of the two was done: only that one is settled.
  made = [{ id: second, revision: 5, result: { rollIds: ['r2'] } }]
  t.mock.timers.tick(4000)
  await settle()
  assert.match(store().notice, /ทำไปแล้ว 1 ครั้ง/)
  assert.equal(sent.length, 2, 'asking casts nothing')
  serve(room(5), 'ok')
  await press(other)
  assert.equal(sent[0].replaces, undefined)
  globalThis.fetch = (async (url: string, options?: RequestInit) => {
    if (!String(url).endsWith('/commands')) return new Response(JSON.stringify(room(5)))
    sent.push(JSON.parse(String(options!.body)))
    return new Response(JSON.stringify({ rollIds: ['r1'], already: true }))
  }) as typeof fetch
  await press(cast)
  assert.deepEqual(sent.at(-1)!.replaces, [first])
  assert.match(store().notice, /ครั้งนี้ยังไม่ได้ส่ง/)
  t.mock.timers.runAll()
  await settle()
})

/** The server did an earlier press: every command from now on is answered with that one, until `serve` again. */
function answerAlready() {
  globalThis.fetch = (async (url: string, options?: RequestInit) => {
    if (!String(url).endsWith('/commands')) return new Response(JSON.stringify(room(5)))
    sent.push(JSON.parse(String(options!.body)))
    return new Response(JSON.stringify({ rollIds: ['r1'], already: true }))
  }) as typeof fetch
}
const said = () => useRoomStore.getState().notice

test('loop r6: "not sent" goes once the next action goes out, not with a move or a press made before it was shown', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const lost of [{ ...sheet, rollType: 'damage' }, cast]) {
    const again = async () => {
      serve(room(5), 'gateway')
      answerDrops(() => [])
      await press(lost)
      answerAlready()
      await press(lost)
      assert.match(said(), /ครั้งนี้ยังไม่ได้ส่ง/)
      sent = []
    }
    for (const next of [lost, attack, { type: 'roll', formula: '1d6' }]) {
      await again()
      serve(room(5), 'ok')
      assert.equal((await press(next)).ok, true)
      assert.equal(said(), '', lost.type + ', then ' + next.type)
    }
    // Still true, and the player still needs it.
    await again()
    serve(room(5), 'ok')
    await press({ type: 'moveTokens', moves: [] })
    assert.match(said(), /ครั้งนี้ยังไม่ได้ส่ง/)
    // A warning in between: the old notice does not come back after it.
    serve(room(5), 'rules')
    await press({ ...lost, actorId: 'goblin' })
    assert.equal(useRoomStore.getState().error, 'ไม่มีช่องเวท')
    serve(room(5), 'ok')
    await press(lost)
    assert.deepEqual([said(), useRoomStore.getState().error], ['', ''])
    // Another action was already waiting when the notice came: it must not wipe what was never read.
    serve(room(5), 'gateway')
    answerDrops(() => [])
    await press(lost)
    answerAlready()
    const first = press(lost)
    const reply = globalThis.fetch
    globalThis.fetch = (async (url: string, options?: RequestInit) => String(options?.body).includes('1d6') ? new Response('{}') : reply(url, options)) as typeof fetch
    await Promise.all([first, press({ type: 'roll', formula: '1d6' })])
    assert.match(said(), /ครั้งนี้ยังไม่ได้ส่ง/)
    useRoomStore.getState().setNotice('')
  }
  t.mock.timers.runAll()
  await settle()
})

test('loop r6: an area and its creatures ticked by hand are the same cast; other creatures or another level are not', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  // Hero at 0,0 and goblin at 1,0, both Medium; a body lies between them.
  const table = (revision: number) => {
    const now = room(revision) as unknown as { scenes: { tokens: object[] }[]; publicActors: Record<string, unknown>[] }
    now.scenes[0].tokens.push({ id: 't3', actorId: 'body', x: 1, y: 1 }, { id: 't4', actorId: 'far', x: 9, y: 9 })
    now.publicActors = [...now.publicActors, { id: 'body', name: 'Body', hp: 0, lootable: true }, { id: 'far', name: 'Far', hp: 5 }].map(item => ({ size: 'Medium', ...item }))
    return now as unknown as Snapshot
  }
  const drawn = (x: number, y: number, radius = 1.2) => ({ ...cast, targetIds: undefined, area: { kind: 'circle', from: { x, y }, to: { x: x + radius, y } } })
  const both = drawn(1, 1), onBar = { type: 'useAction', sceneId: 's', actorId: 'hero', actionId: 'spell:srd:bless', area: both.area, options: { slotLevel: 1 } }
  const named = async (lost: Record<string, unknown>, next: Record<string, unknown>) => {
    useRoomStore.getState().enterRoom(table(5))
    serve(table(5), 'gateway')
    await press(lost)
    const { commandId } = sent[0]
    serve(table(5), 'ok')
    await press(next)
    const found = Boolean(sent[0].replaces?.includes(commandId))
    await press(lost)
    return found
  }
  for (const [why, lost, next, same] of [
    ['the same two ticked', both, cast, true],
    ['ticked, then drawn around the same two', cast, both, true],
    ['drawn from the Action Bar, then ticked on the sheet', onBar, cast, true],
    ['ticked on the sheet, then drawn from the Action Bar', cast, onBar, true],
    ['drawn elsewhere', both, drawn(9.5, 9.5), true],
    ['one of them left out', both, { ...cast, targetIds: ['goblin'] }, false],
    ['another one added', both, { ...cast, targetIds: ['hero', 'goblin', 'far'] }, false],
    ['ticked, then drawn around someone else', cast, drawn(9.5, 9.5), false],
    ['another level', both, { ...cast, slotLevel: 2 }, false],
    ['nobody in it, then ticked', drawn(5, 5), cast, false]
  ] as const) assert.equal(await named(lost, next), same, why)
  t.mock.timers.runAll()
  await settle()
})

/** The room with these slots on the hero's sheet: L1, L3 and one Pact slot of level 3. */
const holding = (revision: number, one: number, three = 9, pact = 1, fight?: Fight) => {
  const now = room(revision, fight)
  Object.assign(now.actors[0], { slots: 'L1 ' + one + '/9, L3 ' + three + '/9', pactSlots: 'L3 ' + pact + '/1' })
  return now
}
const slot = () => unsureSlot('hero', 'srd:bless'), alone = { ...cast, targetIds: ['far'] }

test('loop r6: the slot of a cast that landed with its answer lost is kept until its fate is known, for that spell, caster and turn', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const bar = { type: 'useAction', sceneId: 's', actorId: 'hero', actionId: 'spell:srd:bless', targetIds: ['goblin'], options: { slotLevel: 3, pact: true } }
  const high = { ...alone, slotLevel: 3 }
  for (const [why, lost, spent, kept] of [
    ['the last of its level', alone, holding(6, 0), { level: 1, pact: false }],
    ['a higher one, with level 1 still there', high, holding(6, 1, 8), { level: 3, pact: false }],
    ['the last Pact slot, from the Action Bar', bar, holding(6, 1, 9, 0), { level: 3, pact: true }]
  ] as const) {
    useRoomStore.getState().enterRoom(holding(5, 1))
    serve(spent, 'ok')
    const going = press(lost)
    useRoomStore.getState().accept(spent)
    assert.deepEqual(slot(), kept, why + ', on its way')
    await going
    assert.equal(slot(), undefined, why + ', answered')
    useRoomStore.getState().enterRoom(holding(5, 1))
    serve(spent, 'gateway')
    answerDrops(() => [])
    await press(lost)
    assert.deepEqual(slot(), kept, why)
    // Lost once more: still the slot of the first.
    await press(lost)
    assert.deepEqual(slot(), kept, why + ', twice')
    assert.equal(unsureSlot('hero', 'srd:bane'), undefined)
    assert.equal(unsureSlot('goblin', 'srd:bless'), undefined)
    useRoomStore.getState().enterRoom(holding(7, 0, 8, 0, { turn: 1 }))
    assert.equal(slot(), undefined, 'another turn')
    useRoomStore.getState().enterRoom(spent)
    serve(spent, 'ok')
    await press(lost)
    assert.equal(slot(), undefined, why + ', pressed again and answered')
  }
  // The page finds out by itself.
  useRoomStore.getState().enterRoom(holding(5, 1))
  serve(holding(6, 0), 'gateway')
  answerDrops(() => [{ id: sent[0].commandId, revision: 6, result: {} }])
  await press(alone)
  t.mock.timers.tick(4000)
  await settle()
  assert.equal(slot(), undefined, 'told')
  t.mock.timers.runAll()
  await settle()
})

test('loop r6: a high slot whose cast never landed is not offered for the casts after it', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const high = { ...alone, slotLevel: 3 }, elsewhere = { ...cast, targetIds: ['goblin'] }, bane = { ...elsewhere, spellId: 'srd:bane', slotLevel: 3 }
  for (const [why, next, after] of [
    ['an ordinary cast on someone else', elsewhere, holding(6, 8)],
    ['the same level picked for someone else', { ...elsewhere, slotLevel: 3 }, holding(6, 9, 8)],
    ['another spell of that level', bane, holding(6, 9, 8)]
  ] as const) {
    useRoomStore.getState().enterRoom(holding(5, 9))
    serve(holding(5, 9), 'gateway')
    answerDrops(() => [])
    await press(high)
    const { commandId } = sent[0]
    assert.equal(slot(), undefined, 'every slot is still there')
    serve(after, 'ok')
    const asked = answerDrops(() => [])
    assert.equal((await press(next)).ok, true)
    await settle()
    assert.deepEqual(asked, [[commandId]], 'asked once')
    assert.equal(slot(), undefined, why)
    useRoomStore.getState().accept(holding(7, 5, 5))
    assert.equal(slot(), undefined, why + ', and slots spent since')
    // Still guarded: the very same cast again names it.
    serve(holding(7, 5, 5), 'ok')
    await press(high)
    assert.deepEqual(sent[0].replaces, [commandId])
  }
  t.mock.timers.runAll()
  await settle()
})

test('loop r6: a lost cast that landed is told right after the next command that goes through, and its slot let go', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const other = { ...cast, targetIds: ['goblin'], slotLevel: 3 }
  useRoomStore.getState().enterRoom(holding(5, 1))
  serve(holding(6, 0), 'gateway')
  answerDrops(() => [])
  await press(alone)
  const { commandId } = sent[0]
  assert.deepEqual(slot(), { level: 1, pact: false })
  // The line is not back for questions yet: nothing is let go.
  serve(holding(7, 0, 8), 'ok')
  const reply = globalThis.fetch
  globalThis.fetch = (async (url: string, options?: RequestInit) => { if (String(url).includes('/drops')) throw new TypeError('Failed to fetch'); return reply(url, options) }) as typeof fetch
  await press(other)
  await settle()
  assert.deepEqual([slot(), said()], [{ level: 1, pact: false }, ''])
  serve(holding(8, 0, 7), 'ok')
  answerDrops(() => [{ id: commandId, revision: 6, result: {} }])
  await press(other)
  await settle()
  assert.equal(slot(), undefined)
  assert.match(said(), /ทำไปแล้ว 1 ครั้ง/)
  serve(holding(8, 0, 7), 'ok')
  await press(alone)
  assert.equal(sent[0].replaces, undefined, 'told: a new cast')
  useRoomStore.getState().setNotice('')
  t.mock.timers.runAll()
  await settle()
})

/** What the Action Bar's card is told while `work` runs. */
async function heard(work: () => Promise<unknown>) {
  const news: PressNews[] = [], hear = (item: PressNews) => { news.push(item) }
  pressNews.add(hear)
  await work()
  pressNews.delete(hear)
  return news
}
const byHand = { type: 'castSave', sceneId: 's', actorId: 'hero', targetId: 'goblin', ability: 'DEX', label: 'Acid Rain', half: true, formula: '3d6', slotLevel: 1 }

test('loop r7: a spell filled in by hand names the lost one only when nothing on the form was changed', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const [why, next, same] of [
    ['pressed again', byHand, true],
    ['a space after its name', { ...byHand, label: 'Acid Rain ' }, true],
    ['another target', { ...byHand, targetId: 'hero' }, false],
    ['another level', { ...byHand, slotLevel: 3 }, false],
    ['a Pact slot', { ...byHand, pact: true }, false],
    ['no slot', { ...byHand, slotLevel: undefined }, false],
    ['another name', { ...byHand, label: 'Acid Fog' }, false],
    ['another save', { ...byHand, ability: 'CON' }, false],
    ['other damage', { ...byHand, formula: '4d6' }, false],
    ['no half damage', { ...byHand, half: false }, false],
    ['another caster', { ...byHand, actorId: 'goblin' }, false]
  ] as const) {
    useRoomStore.getState().enterRoom(room(5))
    serve(room(5), 'gateway')
    answerDrops(() => [])
    await press(byHand)
    const { commandId } = sent[0]
    serve(room(5), 'ok')
    await press(next)
    assert.deepEqual(sent[0].replaces, same ? [commandId] : undefined, why)
    await press(byHand)
    await press(byHand)
    assert.equal(sent.at(-1)!.replaces, undefined, 'answered: the next one is a new cast')
  }
  // It has no card: the page tells what became of it, and that a repeat was not sent.
  serve(room(5), 'gateway')
  answerDrops(() => [])
  await press(byHand)
  answerAlready()
  await press(byHand)
  assert.match(said(), /ครั้งนี้ยังไม่ได้ส่ง/)
  serve(room(5), 'gateway')
  answerDrops(() => [{ id: sent[0].commandId, revision: 5, result: {} }])
  await press(byHand)
  t.mock.timers.tick(4000)
  await settle()
  assert.match(said(), /ทำไปแล้ว 1 ครั้ง/)
  // The last slot of its level: the form stays on it until then, for that spell.
  useRoomStore.getState().enterRoom(holding(5, 1))
  serve(holding(6, 0), 'gateway')
  answerDrops(() => [])
  await press(byHand)
  assert.deepEqual(unsureSlot('hero', handSpell('Acid Rain')), { level: 1, pact: false })
  assert.equal(unsureSlot('hero', handSpell('Acid Fog')), undefined)
  serve(holding(6, 0), 'ok')
  await press(byHand)
  assert.equal(unsureSlot('hero', handSpell('Acid Rain')), undefined)
  useRoomStore.getState().setNotice('')
  t.mock.timers.runAll()
  await settle()
})

/** Hero, goblin and Bram, someone else's character, within one area; `far` is outside. Players see Bram's HP, never whether Bram is dead. */
type Bram = { hp?: number; gone?: boolean; goblin?: 'gone' | 'body' }
const withBram = (revision: number, { hp = 0, gone, goblin }: Bram = {}) => {
  const now = room(revision) as unknown as { scenes: { tokens: { actorId: string }[] }[]; publicActors: Record<string, unknown>[] }
  now.scenes[0].tokens = [...now.scenes[0].tokens, ...[{ id: 't3', actorId: 'bram', x: 1, y: 1 }, { id: 't4', actorId: 'far', x: 9, y: 9 }]]
    .filter(token => !(gone && token.actorId === 'bram') && !(goblin === 'gone' && token.actorId === 'goblin'))
  now.publicActors = [...now.publicActors, { id: 'bram', name: 'Bram', kind: 'pc', hp }, { id: 'far', name: 'Far', hp: 5 }]
    .map(item => ({ size: 'Medium', ...item, ...(item.id === 'goblin' && goblin === 'body' ? { hp: 0, lootable: true } : {}) }))
  return now as unknown as Snapshot
}
const around = { kind: 'circle', from: { x: 1, y: 1 }, to: { x: 2.2, y: 1 } }
const drawnCast = { ...cast, targetIds: undefined, area: around }
const drawnOnBar = { type: 'useAction', sceneId: 's', actorId: 'hero', actionId: 'spell:srd:bless', area: around, options: { slotLevel: 1 } }
const only = (...targetIds: string[]) => ({ ...cast, targetIds })

test('loop r7: an area and fewer of its creatures ticked by hand are one cast when the others may be dead or are gone, whatever changed since', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const [why, before, lost, after, next, same] of [
    ['drawn, then the others ticked', {}, drawnCast, {}, cast, true],
    ['ticked, then drawn', {}, cast, {}, drawnCast, true],
    ['drawn from the Action Bar, then ticked', {}, drawnOnBar, {}, cast, true],
    ['ticked, then drawn from the Action Bar', {}, cast, {}, drawnOnBar, true],
    ['the body was taken away', {}, drawnCast, { gone: true }, cast, true],
    ['revived, then ticked without Bram', {}, drawnCast, { hp: 5 }, cast, true],
    ['ticked, revived, then drawn over Bram too', {}, cast, { hp: 5 }, drawnCast, true],
    ['Bram fell since', { hp: 5 }, drawnCast, {}, cast, true],
    ['Bram left the scene since', { hp: 5 }, drawnCast, { gone: true }, cast, true],
    ['the cast killed the goblin', {}, drawnCast, { goblin: 'body' }, only('hero'), true],
    ['ticked, it killed the goblin, then drawn', {}, cast, { goblin: 'body' }, drawnCast, true],
    ['ticked, the goblin was taken away, then ticked without it', {}, cast, { goblin: 'gone' }, only('hero'), true],
    ['Bram stands and was left out', { hp: 5 }, drawnCast, { hp: 5 }, cast, false],
    ['ticked, then drawn over Bram, who stood all along', { hp: 5 }, cast, { hp: 5 }, drawnCast, false],
    ['the goblin left out too', {}, drawnCast, {}, only('hero'), false],
    ['ticked, then ticked without the goblin', {}, cast, {}, only('hero'), false],
    ['ticked, then Bram ticked too', {}, cast, {}, only('hero', 'goblin', 'bram'), false],
    ['ticked with Bram, then without', {}, only('hero', 'goblin', 'bram'), {}, cast, false],
    ['someone from outside it', {}, drawnCast, {}, only('hero', 'far'), false],
    ['only someone from outside it', {}, drawnCast, {}, only('far'), false],
    ['nobody ticked', {}, drawnCast, {}, only(), false],
    ['another level', {}, drawnCast, {}, { ...cast, slotLevel: 2 }, false],
    ['another spell', {}, drawnCast, {}, { ...cast, spellId: 'srd:bane' }, false]
  ] as [string, Bram, Record<string, unknown>, Bram, Record<string, unknown>, boolean][]) {
    useRoomStore.getState().enterRoom(withBram(5, before))
    serve(withBram(5, before), 'gateway')
    answerDrops(() => [])
    await press(lost)
    const { commandId } = sent[0]
    useRoomStore.getState().enterRoom(withBram(6, after))
    serve(withBram(6, after), 'ok')
    await press(next)
    assert.deepEqual(sent[0].replaces, same ? [commandId] : undefined, why)
    // Known to be done, or a cast of its own: the wanted one after it always goes out as a new cast.
    if (same) { await press(next); assert.equal(sent[1].replaces, undefined, why) }
    // Nothing left over for the next pair.
    useRoomStore.getState().enterRoom(withBram(6, before))
    serve(withBram(6, before), 'ok')
    await press(lost)
  }
  t.mock.timers.runAll()
  await settle()
})

test('loop r7: the Action Bar\'s card hears of the same action used on the sheet, and of a lost press that never will be done', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  // A spell of its own: the page may still be asking about one from the tests before.
  const aid = { ...cast, spellId: 'srd:aid' }, bar = { type: 'useAction', sceneId: 's', actorId: 'hero', actionId: 'spell:srd:aid', targetIds: ['goblin', 'hero'], options: { slotLevel: 1 } }
  serve(room(5), 'ok')
  for (const [command, action] of [
    [aid, 'spell:srd:aid'], [{ ...aid, slotLevel: 2, targetIds: ['hero'] }, 'spell:srd:aid'], [sheet, 'weapon'], [{ ...sheet, rollType: 'damage' }, 'damage:0'],
    [bar, undefined], [byHand, undefined], [{ ...sheet, rollType: 'check' }, undefined], [{ type: 'roll', formula: '1d6' }, undefined]
  ] as const) assert.deepEqual(await heard(() => press(command)), action ? [{ actorId: 'hero', action }] : [], command.type)

  // Lost on the bar, then cast on the sheet: that is the one cast. Sent again from the card before it has heard, the lost one names it.
  const lose = async (command: Record<string, unknown>, on = room(5)) => {
    useRoomStore.getState().enterRoom(on)
    serve(on, 'gateway')
    answerDrops(() => [])
    const { refusal } = await press(command)
    assert.equal(refusal!.id, sent.at(-1)!.commandId)
    return refusal!
  }
  const elsewhere = { actorId: 'hero', action: 'spell:srd:aid' }
  let lost = await lose(bar)
  serve(room(6), 'ok', 'crossed', 'ok')
  assert.deepEqual(await heard(() => press(aid)), [elsewhere, { never: [lost.id] }])
  await lost.again!()
  assert.deepEqual([sent[1].commandId, sent[2].replaces], [lost.id, [sent[0].commandId]])
  // On another target it is another cast: the lost one is still not known.
  lost = await lose(bar)
  serve(room(6), 'ok')
  assert.deepEqual(await heard(() => press({ ...aid, targetIds: ['hero'] })), [elsewhere])
  // The sheet's answer is lost too, and the page finds out that it was the one done, not the two on the bar.
  const before = lost.id
  lost = await lose(bar)
  serve(room(5), 'gateway')
  await press(aid)
  const onSheet = sent[0].commandId
  await settle()
  answerDrops(() => [{ id: onSheet, revision: 6, result: {} }])
  assert.deepEqual(await heard(async () => { t.mock.timers.tick(4000); await settle() }), [{ never: [before, lost.id] }])
  serve(room(6), 'crossed', 'ok')
  await lost.again!()
  assert.equal(sent[1].replaces!.at(-1), onSheet)
  // An area on the bar that never arrived, and all but Bram ticked: that was the one cast, so the card goes. Its button pressed
  // before that, or after the DM has revived Bram or taken the body away, answers with the sheet's cast and makes none.
  for (const after of [{}, { hp: 5 }, { gone: true }]) {
    lost = await lose(drawnOnBar, withBram(5))
    serve(withBram(6, after), 'ok', 'crossed', 'ok')
    assert.deepEqual(await heard(() => press(cast)), [{ actorId: 'hero', action: 'spell:srd:bless' }, { never: [lost.id] }])
    await lost.again!()
    assert.equal(sent.length, 3)
    assert.ok(sent[2].replaces!.includes(sent[0].commandId))
  }
  // The sheet's answer was lost as well, and Bram taken away before it was pressed.
  lost = await lose(drawnOnBar, withBram(5, { hp: 5 }))
  useRoomStore.getState().enterRoom(withBram(6, { gone: true }))
  serve(withBram(6, { gone: true }), 'gateway')
  await press(cast)
  const after = sent[0].commandId
  serve(withBram(7, { gone: true }), 'crossed', 'ok')
  await lost.again!()
  assert.ok(sent[1].replaces!.includes(after))
  useRoomStore.getState().setNotice('')
  t.mock.timers.runAll()
  await settle()
})

test('loop r7: a lost press is known never to be done once the room has moved past it and the server has no receipt', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const dodge = { type: 'useAction', sceneId: 's', actorId: 'hero', actionId: 'basic:dodge' }
  serve(room(5), 'gateway')
  let made: Record<string, unknown>[] = []
  answerDrops(() => made)
  const { refusal } = await press(dodge)
  const { commandId } = sent[0]
  assert.equal(await refusal!.made!(), undefined, 'it may still be on its way')
  useRoomStore.getState().accept(room(6))
  assert.equal(await refusal!.made!(), 'never')
  made = [{ id: commandId, revision: 6, result: { rollIds: ['r1'] } }]
  assert.deepEqual((await madeOf(refusal))!.receipt, { rollIds: ['r1'] }, 'done: the room moved because of it')
  serve(room(6), 'ok')
  await press(dodge)
  t.mock.timers.runAll()
  await settle()
})

test('loop r9: an action whose answer came is told as soon as the socket brings it, though the refresh hangs on a dead connection', async () => {
  for (const early of [false, true]) {
    useRoomStore.getState().enterRoom(room(5))
    let answered = 0
    globalThis.fetch = (async (url: string) => {
      if (!String(url).endsWith('/commands')) return new Promise<Response>(() => {})
      if (early) useRoomStore.getState().accept(room(6))
      return new Response(JSON.stringify({ revision: 6, rollIds: ['r1'] }))
    }) as typeof fetch
    const began = Date.now(), sending = sendCommand(attack, undefined, () => { answered++ })
    await new Promise(resolve => setTimeout(resolve, 50))
    if (!early) {
      // An older room is not it.
      useRoomStore.getState().accept({ ...room(5) })
      await new Promise(resolve => setTimeout(resolve, 20))
      assert.equal(answered, 0)
      useRoomStore.getState().accept(room(6))
    }
    assert.equal(await sending, true)
    assert.deepEqual([answered, Date.now() - began < 2000, useRoomStore.getState().pending], [1, true, 0])
  }
})
