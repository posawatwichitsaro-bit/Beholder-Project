import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Actor, Roll, Snapshot } from '../../shared/model.ts'
import { autoDamageFor, hpHolds, hpSafety, mergeConditions, rebaseCommand, rebaseVitals, settledHits, vitalsOf, withHolds, writtenOn } from './pacing.ts'
import { blankSheet } from '../../shared/model.ts'
import { levelUp } from '../features/sheets/levelUp.ts'
import { hold, release, useWaiting, whenReleased } from '../features/dice/dice3d/waiting.ts'

const galen = { id: 'galen', name: 'Galen', kind: 'pc', hp: 32, maxHp: 41, tempHp: 20, life: 'active', successes: 0, failures: 0, conditions: '',
  effects: [{ id: 'c', condition: 'Concentration', source: 'Bless' }] } as unknown as Actor
const hit = { ...galen, hp: 0, tempHp: 0, life: 'dying', effects: [] } as unknown as Actor
const roomWith = (actor: Actor) => ({ actors: [actor], publicActors: [{ ...actor }] }) as unknown as Snapshot
const was = { sheet: vitalsOf(galen), view: vitalsOf(galen) }
const seen = (room: Snapshot) => ({ sheet: room.actors[0], view: room.publicActors[0] })

test('0.32.1 r4: a held creature shows all its old vitals, on its sheet and to everyone, until its damage dice are done', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  hpHolds.clear()
  const done = hpHolds.holdForDice('galen', was)
  const room = roomWith(hit)
  for (const side of Object.values(seen(withHolds(room)))) {
    assert.equal(side.hp, 32, 'HP')
    assert.equal(side.tempHp, 20, 'Temp HP')
    assert.deepEqual(side.effects, galen.effects, 'Concentration (and its CON save)')
  }
  assert.equal(withHolds(room).actors[0].life, 'active', 'not falling yet: no 0 HP, no Death Saves')
  assert.equal(withHolds(room).actors[0].name, 'Galen', 'the rest of the creature is as it is')
  t.mock.timers.tick(5000)
  assert.equal(withHolds(room).actors[0].hp, 32, 'no fixed pace ends it')
  done()
  assert.equal(withHolds(room), room, 'the dice are done: the true room, the very same object')
  done()
  assert.equal(withHolds(room), room, 'a second call changes nothing')
})

test('0.32.1 r4: two hits on one creature keep the oldest vitals until both of their dice are done', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  hpHolds.clear()
  const first = hpHolds.holdForDice('galen', was)
  const second = hpHolds.holdForDice('galen', { sheet: vitalsOf({ ...galen, hp: 20 }) })
  first()
  assert.equal(withHolds(roomWith(hit)).actors[0].hp, 32, 'the second hit\'s dice still roll')
  second()
  assert.equal(withHolds(roomWith(hit)).actors[0].hp, 0)
})

test('0.32.1 r4: a paced hold (HP changed by hand) and a dice-bound one end with the later of the two', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  hpHolds.clear()
  hpHolds.hold('galen', was, Date.now() + 2300)
  hpHolds.holdForDice('galen', was)()
  assert.equal(withHolds(roomWith(hit)).actors[0].hp, 32, 'the paced moment has not come')
  t.mock.timers.tick(2300)
  assert.equal(withHolds(roomWith(hit)).actors[0].hp, 0)
})

test('0.32.1 r4: nothing sticks: a dice-bound hold ends by itself after the safety time, and a late release leaves later holds alone', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  hpHolds.clear()
  let told = 0
  const stop = hpHolds.subscribe(() => told++)
  const lost = hpHolds.holdForDice('galen', was)
  t.mock.timers.tick(hpSafety - 1)
  assert.equal(withHolds(roomWith(hit)).actors[0].hp, 32)
  const before = told
  t.mock.timers.tick(100)
  assert.equal(withHolds(roomWith(hit)).actors[0].hp, 0, 'the dice never finished here (hidden tab, blocked bundle): it shows anyway')
  assert.ok(told > before, 'and the table is told to draw it')
  const later = hpHolds.holdForDice('galen', { sheet: vitalsOf(hit) })
  lost()
  assert.equal(withHolds(roomWith({ ...hit, hp: -1 } as Actor)).actors[0].hp, 0, 'the old release belongs to the hold that ran out')
  later()
  stop()
})

test('0.32.1 r4: the auto damage roll behind a damage event; none for HP changed by hand or applied from the DM queue', () => {
  const damage: Roll = { id: 'd1', name: 'Ghoul', label: 'Damage · Galen', formula: '2d6+4', faces: [4, 5], total: 13, modifier: 4, sourceId: 'ghoul', targetId: 'galen', applied: true, at: 5000 }
  const event = { actorId: 'galen', at: 5002 }
  assert.equal(autoDamageFor([damage], event, new Set())?.id, 'd1')
  assert.equal(autoDamageFor([damage], event, new Set(['d1'])), undefined, 'it waited in the DM queue: applied from there')
  assert.equal(autoDamageFor([{ ...damage, applied: false }], event, new Set()), undefined, 'not applied')
  assert.equal(autoDamageFor([damage], { actorId: 'ghoul', at: 5002 }, new Set()), undefined, 'another creature')
  assert.equal(autoDamageFor([damage], { actorId: 'galen', at: 9000 }, new Set()), undefined, 'a later change by hand')
  assert.equal(autoDamageFor([damage, { ...damage, id: 'd2', at: 5001 }], event, new Set())?.id, 'd2', 'the newest one before the event')
})

/** A command as it goes out: made when the screen showed `shown` (held), sent when the server holds `real`. */
const goesOut = (command: Record<string, unknown>, real: Snapshot) => {
  const { command: bare, written } = writtenOn(command, real)
  return rebaseCommand(bare, written, real)
}
const sheetOf = (actor: Actor) => { const { id: _id, ownerId: _owner, templateId: _template, lootResult: _loot, ...sheet } = actor as Actor & { ownerId?: string }; return sheet }

test('0.32.1 r5: held vitals are for the eye only: every write made during a hold goes out on the server\'s latest vitals', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  hpHolds.clear()
  // Galen 32/41 with 20 Temp HP; the hit (still rolling on this screen) left him 0 HP, dying, without Concentration.
  const done = hpHolds.holdForDice('galen', was)
  const real = roomWith(hit)
  const shown = withHolds(real).actors[0]
  assert.equal(shown.hp, 32, 'the screen still shows the old HP')
  const truth = { hp: 0, tempHp: 0, life: 'dying', effects: [] }
  const paths: Record<string, Record<string, unknown>> = {
    // Inventory: wield a weapon, wear armor. Rest panel: class resources. Sheet editor: change the name.
    wield: { type: 'sheet', actorId: 'galen', base: shown, sheet: { ...sheetOf(shown), attacks: [{ name: 'Mace', bonus: 4, damage: '1d6+2' }] } },
    wear: { type: 'sheet', actorId: 'galen', base: shown, sheet: { ...sheetOf(shown), calculations: { armor: { base: 11 } } } },
    resources: { type: 'sheet', actorId: 'galen', base: shown, sheet: { ...sheetOf(shown), resources: [{ name: 'Second Wind', max: 1, used: 0, short: 'one' }] } },
    editor: { type: 'sheet', actorId: 'galen', base: shown, sheet: { ...sheetOf(shown), name: 'Galen Edited' } },
    // A path that passes no base: what the screen shows now stands for it.
    unnamed: { type: 'sheet', actorId: 'galen', sheet: { ...sheetOf(shown), speed: 25 } }
  }
  for (const [name, command] of Object.entries(paths)) {
    const out = goesOut(command, real)
    const sheet = out.sheet as Record<string, unknown>
    for (const [key, value] of Object.entries(truth)) assert.deepEqual(sheet[key], value, name + ': ' + key + ' as the server has it, not as the screen shows it')
    assert.equal('base' in out, false, name + ': the base is not sent')
  }
  assert.equal((goesOut(paths.editor, real).sheet as Record<string, unknown>).name, 'Galen Edited', 'the change itself goes out')
  // HP the user changes moves the real HP by that much.
  const typed = goesOut({ type: 'sheet', actorId: 'galen', base: shown, sheet: { ...sheetOf(shown), hp: 40 } }, roomWith({ ...galen, hp: 21 }))
  assert.equal((typed.sheet as Record<string, unknown>).hp, 29, 'the editor raised HP by 8 over what it saw: 21 + 8, the damage stays')
  // Conditions: a picker that still shows the old list adds to the real one.
  const conditions = goesOut({ type: 'conditions', actorId: 'galen', base: shown, conditions: [{ name: 'Prone' }] }, roomWith({ ...hit, conditions: 'Poisoned' }))
  assert.deepEqual(conditions.conditions, [{ name: 'Poisoned' }, { name: 'Prone' }])
  const other = { type: 'adjustHp', actorId: 'galen', amount: -3 }
  assert.deepEqual(goesOut(other, real), other, 'a change by amount is already made on the server\'s HP')
  done()
})

test('0.32.1 r5: level up during a hold adds its HP to the HP the server has (Paladin 5 at 32/34 hit for 9 → 6 at 29/40)', () => {
  hpHolds.clear()
  const paladin = { ...blankSheet(), id: 'p', name: 'Paladin', classLevel: 'Paladin 5', hp: 32, maxHp: 34,
    calculations: { hp: { classes: [{ name: 'Paladin', levels: 5, die: 10 }], bonus: 0 } } } as unknown as Actor
  const before = vitalsOf(paladin)
  const done = hpHolds.holdForDice('p', { sheet: before, view: before })
  const real = { actors: [{ ...paladin, hp: 23 }], publicActors: [{ ...paladin, hp: 23 }] } as unknown as Snapshot
  const shown = withHolds(real).actors[0]
  const { sheet: next } = levelUp(shown, 'Paladin', { mode: 'fixed' })
  assert.equal(next.hp - shown.hp, next.maxHp - shown.maxHp, 'a level adds as much HP as Max HP')
  const out = goesOut({ type: 'sheet', actorId: 'p', base: shown, sheet: sheetOf(next as Actor) }, real).sheet as Record<string, unknown>
  assert.equal(out.maxHp, next.maxHp)
  assert.equal(out.hp, 23 + next.maxHp - 34, 'the gain on the real HP: the 9 damage stays')
  done()
})

test('0.32.1 r5: an editor opened during a hit and saved after its dice keeps the damage', () => {
  hpHolds.clear()
  const done = hpHolds.holdForDice('galen', was)
  const opened = withHolds(roomWith({ ...galen, hp: 21 })).actors[0]
  assert.equal(opened.hp, 32, 'the editor opened on the held HP')
  done()
  const real = roomWith({ ...galen, hp: 21 })
  assert.equal(withHolds(real), real, 'the hold is over when it is saved')
  const out = goesOut({ type: 'sheet', actorId: 'galen', base: opened, sheet: { ...sheetOf(opened), name: 'Galen Edited' } }, real).sheet as Record<string, unknown>
  assert.equal(out.hp, 21, 'HP the user never touched follows the server')
  assert.equal(out.name, 'Galen Edited')
})

test('0.32.1 r5: two conditions in a row during a hold: the first shows at once and the second keeps it', () => {
  hpHolds.clear()
  const done = hpHolds.holdForDice('galen', was)
  let real = roomWith(hit)
  const picker = withHolds(real).actors[0]
  // Poisoned from the picker, accepted by the server.
  const first = writtenOn({ type: 'conditions', actorId: 'galen', base: picker, conditions: [{ name: 'Poisoned' }] }, real)
  assert.deepEqual(rebaseCommand(first.command, first.written, real).conditions, [{ name: 'Poisoned' }])
  real = roomWith({ ...hit, conditions: 'Poisoned' })
  hpHolds.accept(first.command, first.written!)
  const shown = withHolds(real).actors[0]
  assert.equal(shown.conditions, 'Poisoned', 'the picker shows the user\'s own accepted change at once')
  assert.equal(shown.hp, 32, 'while the hit itself is still held')
  assert.equal(withHolds(real).publicActors[0].conditions, 'Poisoned', 'on the board too')
  // Prone next, from a picker that now shows Poisoned.
  const second = goesOut({ type: 'conditions', actorId: 'galen', base: shown, conditions: [{ name: 'Poisoned' }, { name: 'Prone' }] }, real)
  assert.deepEqual(second.conditions, [{ name: 'Poisoned' }, { name: 'Prone' }])
  // Even a picker that missed the first (sent before it came back) adds Prone to the real list.
  const stale = goesOut({ type: 'conditions', actorId: 'galen', base: picker, conditions: [{ name: 'Prone' }] }, real)
  assert.deepEqual(stale.conditions, [{ name: 'Poisoned' }, { name: 'Prone' }])
  done()
})

test('0.32.1 r5: condition merges: remove, Exhaustion steps, rounds, and vitals the sender left alone', () => {
  const list = (...names: string[]) => names.map(name => ({ name }))
  assert.deepEqual(mergeConditions(list('Poisoned', 'Prone'), list('Prone'), list('Poisoned', 'Prone', 'Blinded')), list('Prone', 'Blinded'), 'removed what the user removed, kept what others added')
  assert.deepEqual(mergeConditions(list('Exhaustion 1'), list('Exhaustion 2'), list('Exhaustion 1', 'Prone')), list('Prone', 'Exhaustion 2'), 'one Exhaustion, stepped')
  assert.deepEqual(mergeConditions(list(), [{ name: 'Stunned', rounds: 2 }], list('Prone')), [{ name: 'Prone' }, { name: 'Stunned', rounds: 2 }])
  const base = vitalsOf(galen)
  assert.deepEqual(rebaseVitals({ hp: 32, tempHp: 20, maxHp: 41, conditions: 'Prone' }, base, { ...base, hp: 21, tempHp: 9, conditions: 'Poisoned' }),
    { hp: 21, tempHp: 9, maxHp: 41, conditions: 'Poisoned, Prone' })
  assert.equal(rebaseVitals({ hp: 41, maxHp: 41 }, { hp: 32 }, { hp: 38 }).hp, 41, 'never above Max HP')
  assert.equal(rebaseVitals({ hp: 1, maxHp: 41 }, { hp: 32 }, { hp: 10 }).hp, 0, 'nor below 0')
})

test('0.32.1 r3: whenReleased calls back once the roll stops waiting, or at once', () => {
  let calls = 0
  whenReleased('none', () => calls++)
  assert.equal(calls, 1)
  hold(['r1'])
  const cancel = whenReleased('r1', () => calls++)
  hold(['r2'])
  assert.equal(calls, 1)
  release(['r1'])
  assert.equal(calls, 2)
  release(['r2'])
  cancel()
  assert.equal(calls, 2)
  assert.equal(useWaiting.getState().ids.size, 0)
})

test('a subscribed throw keeps vitals hidden through a long queue until its own release', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  hpHolds.clear()
  hold(['late'])
  whenReleased('late', hpHolds.holdForDice('galen', was, false, true))
  t.mock.timers.tick(hpSafety * 2)
  assert.equal(withHolds(roomWith(hit)).actors[0].hp, 32)
  release(['late'])
  assert.equal(withHolds(roomWith(hit)).actors[0].hp, 0)
})

test('loop r3: a hit the DM takes from the queue is known by its roll; a rejected or undone one, and one still waiting, are not', () => {
  const roll = (id: string, extra: Partial<Roll>) => ({ id, name: 'Mira', label: 'Damage', formula: '1d8', faces: [4], modifier: 0, total: 4, sourceId: 'hero', targetId: 'ghoul', ...extra }) as Roll
  const queue = ['taken', 'rejected', 'undone', 'waiting', 'old'].map(id => roll(id, { applied: false }))
  const before = { rolls: queue.slice(0, 4), combatQueue: queue }
  const now = { rolls: [roll('taken', { applied: true }), roll('rejected', { applied: true, rejected: true }), roll('undone', { applied: false, undone: true }), roll('waiting', { applied: false }), roll('auto', { applied: true })],
    combatQueue: [roll('waiting', { applied: false })] }
  // "old" left the DM's list of recent rolls long ago and has now left the queue too.
  assert.deepEqual(settledHits(before, now).map(item => item.id), ['taken', 'old'])
  assert.deepEqual(settledHits(now, now), [])
})
