import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { createApp } from './app.ts'
import { migrate } from './store.ts'
import { applyCommand } from './commands.ts'
import { blankSheet } from '../shared/model.ts'
import type { Actor, Member, Room, Snapshot } from '../shared/model.ts'

async function server(t: { after: (done: () => Promise<void>) => void }) {
  const db = new PGlite()
  const database = {
    query: db.query.bind(db),
    transaction: <T>(work: (query: typeof db.query) => Promise<T>) => db.transaction(transaction => work(transaction.query.bind(transaction)))
  }
  await migrate(database)
  const assets = await mkdtemp(join(tmpdir(), 'beholder-'))
  const app = await createApp(database, assets)
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  const address = app.address()
  assert(address && typeof address === 'object')
  t.after(async () => {
    await new Promise<void>(done => app.close(() => done()))
    await db.close()
    await rm(assets, { recursive: true, force: true })
  })
  return 'http://127.0.0.1:' + address.port
}
const post = (body: object, cookie?: string) => ({
  method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body)
})

test('a drop lands on the latest room whatever changed meanwhile, once, and real refusals still stand', { timeout: 30000 }, async t => {
  const base = await server(t)
  const opened = await fetch(base + '/api/rooms', post({ member: 'DM', name: 'Drops' }))
  const dm = opened.headers.get('set-cookie')!.split(';')[0]
  const room: Snapshot = await opened.json()
  const path = base + '/api/rooms/' + room.id
  const joined = await fetch(base + '/api/join', post({ invite: room.invite, name: 'Mira', role: 'player' }))
  const mira = joined.headers.get('set-cookie')!.split(';')[0]
  const state = async () => (await fetch(path, { headers: { Cookie: dm } })).json() as Promise<Snapshot>
  const send = (body: object, cookie: string) => fetch(path + '/commands', post({ commandId: randomUUID(), ...body }, cookie))
  const run = async (body: object, cookie = dm) => { const reply = await send({ ...body, revision: (await state()).revision }, cookie); assert.equal(reply.status, 200, await reply.text()) }
  await run({ type: 'scene', name: 'Field', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  await run({ type: 'activate', sceneId })
  await run({ type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Hero' } }, mira)
  await run({ type: 'place', sceneId, actorId: (await state()).actors[0].id, role: 'character', x: 1, y: 1 }, mira)
  await run({ type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Ghoul' }, x: 5, y: 5 })
  await run({ type: 'importObject', sceneId, x: 3, y: 3, kind: 'container', name: 'Chest', items: [] })
  const scene = (await state()).scenes[0]
  const [hero, ghoul] = scene.tokens
  const chest = scene.objects![0]
  const spot = async (id: string) => { const now = (await state()).scenes[0]; const piece = [...now.tokens, ...now.objects!].find(item => item.id === id)!; return [piece.x, piece.y] }
  const drop = (id: string, x: number, y: number, more: object = {}) => ({ type: 'moveTokens', sceneId, tokens: [{ id, x, y }], ...more })
  const stale = (await state()).revision

  // A chat line, a roll and another token's move land first.
  await run({ type: 'chat', text: 'hi' })
  await run({ type: 'roll', formula: '1d20' })
  await run({ type: 'move', sceneId, tokenId: ghoul.id, x: 6, y: 5 })
  const first = { ...drop(hero.id, 4, 2), commandId: randomUUID(), revision: stale }
  assert.equal((await send(first, mira)).status, 200)
  assert.equal((await send({ type: 'moveObject', sceneId, objectId: chest.id, x: 7, y: 7, revision: stale }, dm)).status, 200)
  assert.deepEqual([await spot(hero.id), await spot(ghoul.id), await spot(chest.id)], [[4, 2], [6, 5], [7, 7]])

  // The mover's own snapshots name the drop, so their screen need not wait for the reply. Nobody else's do.
  const see = async (cookie: string) => (await fetch(path, { headers: { Cookie: cookie } })).json() as Promise<Snapshot>
  assert.deepEqual((await see(mira)).landed, [first.commandId])
  const dmLanded = (await see(dm)).landed!
  assert.equal(dmLanded.length, 1)
  assert.ok(!dmLanded.includes(first.commandId))
  // A Blinded player learns nothing from the DM's drop of a creature they cannot see.
  await run({ type: 'conditions', actorId: hero.actorId, conditions: [{ name: 'Blinded' }] })
  const before = await see(mira)
  assert.ok(!before.scenes[0].tokens.some(token => token.id === ghoul.id))
  assert.equal((await send(drop(ghoul.id, 6, 5), dm)).status, 200)
  assert.deepEqual({ ...(await see(mira)), revision: 0 }, { ...before, revision: 0 })
  await run({ type: 'conditions', actorId: hero.actorId, conditions: [] })

  // The same token moved by the DM meanwhile: the drop that arrives last wins, on its own square.
  await run({ type: 'move', sceneId, tokenId: hero.id, x: 9, y: 9 })
  assert.equal((await send(first, mira)).status, 200, 'a resend is answered from its receipt')
  assert.deepEqual(await spot(hero.id), [9, 9], 'and does not move it again')
  assert.equal((await send(drop(hero.id, 5, 2), mira)).status, 200)
  assert.deepEqual(await spot(hero.id), [5, 2])

  // Only the last few are kept, and a refused drop is never named.
  const refused = { ...drop(ghoul.id, 0, 0), commandId: randomUUID() }
  await send(refused, mira)
  for (let count = 0; count < 30; count++) await send(drop(hero.id, 5, 2), mira)
  const landed = (await see(mira)).landed!
  assert.deepEqual([landed.length, landed.includes(refused.commandId)], [25, false])
  // The first drop is long out of that list: the member can still ask, about their own drops only.
  const ask = (ids: string[], cookie?: string) => fetch(path + '/drops?ids=' + ids.join(','), { headers: cookie ? { Cookie: cookie } : {} })
  assert.ok(!landed.includes(first.commandId))
  const made = await (await ask([first.commandId, refused.commandId, dmLanded[0], randomUUID()], mira)).json() as { id: string; revision: number }[]
  assert.deepEqual(made.map(item => item.id), [first.commandId], 'not a refused one, the DM\'s or one never sent')
  assert.ok(made[0].revision > stale && made[0].revision < (await state()).revision)
  assert.equal((await ask([first.commandId])).status, 403)
  assert.equal((await ask(["x' OR 1=1"], mira)).status, 400)

  // Checked on the latest room: owner, locked layer, scene change, removed.
  assert.equal((await send(drop(ghoul.id, 0, 0), mira)).status, 403)
  assert.equal((await send({ type: 'moveObject', sceneId, objectId: chest.id, x: 0, y: 0 }, mira)).status, 403)
  await run({ type: 'layers', sceneId, locked: ['board'] })
  assert.equal((await send(drop(hero.id, 0, 0), mira)).status, 400)
  assert.equal((await send({ type: 'moveObject', sceneId, objectId: chest.id, x: 0, y: 0 }, dm)).status, 400)
  await run({ type: 'layers', sceneId, locked: [] })
  await run({ type: 'scene', name: 'Cave', cell: 48, originX: 0, originY: 0 })
  await run({ type: 'activate', sceneId: (await state()).scenes.find(item => item.name === 'Cave')!.id })
  assert.equal((await send(drop(hero.id, 0, 0), mira)).status, 409, 'the table is on another scene')
  await run({ type: 'activate', sceneId })
  assert.deepEqual([await spot(hero.id), await spot(chest.id)], [[5, 2], [7, 7]], 'nothing refused moved anything')
  await run({ type: 'removeToken', sceneId, tokenId: hero.id })
  await run({ type: 'removeObject', sceneId, objectId: chest.id })
  assert.equal((await send(drop(hero.id, 0, 0), mira)).status, 400)
  assert.equal((await send({ type: 'moveObject', sceneId, objectId: chest.id, x: 0, y: 0 }, dm)).status, 400)
  // A step by distance means nothing on a later room: it still needs the latest revision.
  assert.equal((await send({ type: 'moveTokens', sceneId, tokenIds: [ghoul.id], dx: 1, dy: 0, revision: stale }, dm)).status, 409)
})

test('a drop counts feet from where the token stands now, and a group is all or nothing', () => {
  const dm: Member = { id: 'dm', name: 'DM', role: 'dm' }
  const mira: Member = { id: 'm', name: 'Mira', role: 'player' }
  const hero: Actor = { ...blankSheet(), id: 'hero', ownerId: mira.id, name: 'Hero' }
  const goblin: Actor = { ...blankSheet('monster'), id: 'goblin', ownerId: dm.id, name: 'Goblin' }
  const room: Room = {
    id: 'r', name: 'R', invite: 'i', revision: 0, activeSceneId: 's', members: [dm, mira], templates: [], rolls: [], actors: [hero, goblin],
    scenes: [{ id: 's', name: 'S', cell: 48, originX: 0, originY: 0, tokens: [{ id: 't1', actorId: 'hero', x: 0, y: 0 }, { id: 't2', actorId: 'goblin', x: 20, y: 0 }],
      objects: [{ id: 'o1', kind: 'prop', name: 'Table', description: '', width: 1, height: 1, x: 1.2, y: 3 } as never],
      combat: { round: 1, turn: 0, order: [{ actorId: 'hero', initiative: 9 }, { actorId: 'goblin', initiative: 1 }] } as never }]
  }
  const [t1, t2] = room.scenes[0].tokens
  applyCommand(room, dm, { type: 'move', sceneId: 's', tokenId: 't1', x: 4, y: 0 })
  applyCommand(room, mira, { type: 'moveTokens', sceneId: 's', tokens: [{ id: 't1', x: 6, y: 0 }] })
  assert.equal(room.scenes[0].combat!.moved!.feet, 30, '20 by the DM, then 10 from there')
  assert.throws(() => applyCommand(room, mira, { type: 'moveTokens', sceneId: 's', tokens: [{ id: 't1', x: 1, y: 1 }, { id: 't2', x: 2, y: 1 }] }), /ไม่ได้ควบคุม/)
  for (const tokens of [[], 'x', [{ id: 't1', x: 1.3, y: 0 }], [{ id: 't1' }], [null]]) assert.throws(() => applyCommand(room, mira, { type: 'moveTokens', sceneId: 's', tokens }))
  assert.deepEqual([t1.x, t1.y, t2.x, t2.y], [6, 0, 20, 0])
  // An object resized by the foot stands between half squares and can still be dragged.
  applyCommand(room, dm, { type: 'moveObject', sceneId: 's', objectId: 'o1', x: 1.2 + 1, y: 3 })
  assert.equal(room.scenes[0].objects![0].x, 2.2)
})

test('loop r3: an action pressed again names the press that got no answer: done once if it was, never late if it was not', { timeout: 30000 }, async t => {
  const base = await server(t)
  const opened = await fetch(base + '/api/rooms', post({ member: 'DM', name: 'Lost' }))
  const dm = opened.headers.get('set-cookie')!.split(';')[0]
  const room: Snapshot = await opened.json()
  const path = base + '/api/rooms/' + room.id
  const mira = (await fetch(base + '/api/join', post({ invite: room.invite, name: 'Mira', role: 'player' }))).headers.get('set-cookie')!.split(';')[0]
  const state = async () => (await fetch(path, { headers: { Cookie: dm } })).json() as Promise<Snapshot>
  const send = (body: object, cookie = mira) => fetch(path + '/commands', post(body, cookie))
  const run = async (body: object, cookie = dm) => { const reply = await send({ commandId: randomUUID(), ...body, revision: (await state()).revision }, cookie); assert.equal(reply.status, 200, await reply.text()) }
  await run({ type: 'scene', name: 'Field', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  await run({ type: 'activate', sceneId })
  await run({ type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Hero', attack: 5, damage: '1d6' } }, mira)
  const hero = (await state()).actors[0].id
  await run({ type: 'place', sceneId, actorId: hero, role: 'character', x: 1, y: 1 }, mira)
  await run({ type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Ghoul', hp: 99, maxHp: 99 }, x: 2, y: 1 })
  const ghoul = (await state()).actors.find(actor => actor.name === 'Ghoul')!.id
  const attack = async (extra: object = {}) => ({ type: 'useAction', sceneId, actorId: hero, actionId: 'weapon:main', targetIds: [ghoul], commandId: randomUUID(), revision: (await state()).revision, ...extra })
  const attacks = async () => (await state()).rolls.filter(roll => roll.outcome).length

  // Done, but the answer was lost. Pressed again, at any revision: that attack's receipt, and no other attack.
  const first = await attack()
  const made = await (await send(first)).json() as { rollIds: string[] }
  assert.equal(await attacks(), 1)
  for (const revision of [first.revision, (await state()).revision]) {
    const again = await send(await attack({ replaces: [randomUUID(), first.commandId], revision }))
    assert.deepEqual(await again.json(), { ...made, already: true, first: first.commandId })
  }
  assert.equal(await attacks(), 1)
  // The page can ask for that receipt; nobody else can, nor press on it.
  const ask = async (cookie: string) => (await (await fetch(path + '/drops?ids=' + first.commandId, { headers: { Cookie: cookie } })).json()) as { result: object }[]
  assert.deepEqual((await ask(mira)).map(item => item.result), [made])
  assert.deepEqual(await ask(dm), [])
  assert.equal((await (await send(await attack({ replaces: [first.commandId] }), dm)).json() as { already?: boolean }).already, undefined)
  assert.equal(await attacks(), 2)
  // The extra attack that was wanted names nothing.
  assert.equal((await send(await attack())).status, 200)
  assert.equal(await attacks(), 3)

  // It had not arrived: the new press goes through, and the old one coming in late does nothing.
  const late = await attack()
  assert.equal((await send(await attack({ replaces: [late.commandId] }))).status, 200)
  assert.equal((await send(late)).status, 409)
  assert.equal(await attacks(), 4)
  // Both at once, in whichever order they get there: one attack.
  for (let i = 0; i < 6; i++) {
    const before = await attacks(), old = await attack(), next = await attack({ replaces: [old.commandId] })
    await Promise.all(i % 2 ? [send(old), send(next)] : [send(next), send(old)])
    assert.equal(await attacks(), before + 1)
  }
  // Loop r4: the same from the sheet, and between the sheet and the bar.
  const fromSheet = async (extra: object = {}) => ({ type: 'sheetRoll', rollType: 'attack', sceneId, actorId: hero, targetId: ghoul, commandId: randomUUID(), revision: (await state()).revision, ...extra })
  for (const [press, repeat] of [[fromSheet, fromSheet], [attack, fromSheet], [fromSheet, attack]]) {
    const before = await attacks(), lost = await press()
    const done = await (await send(lost)).json() as { rollIds: string[] }
    assert.deepEqual(await (await send(await repeat({ replaces: [lost.commandId] }))).json(), { ...done, already: true, first: lost.commandId })
    assert.equal(await attacks(), before + 1)
    assert.equal((await send(await repeat())).status, 200)
    assert.equal(await attacks(), before + 2, 'the extra attack that was wanted')
    const never = await press()
    assert.equal((await send(await repeat({ replaces: [never.commandId] }))).status, 200)
    assert.equal((await send(never)).status, 409)
    assert.equal(await attacks(), before + 3)
  }
  for (const replaces of ['x', [1], ['x'], Array.from({ length: 21 }, () => randomUUID())]) assert.equal((await send(await attack({ replaces }))).status, 400)
})

test('loop r5: a spell cast from the sheet again after a lost answer spends one slot; another cast is another cast', { timeout: 30000 }, async t => {
  const base = await server(t)
  const opened = await fetch(base + '/api/rooms', post({ member: 'DM', name: 'Lost cast' }))
  const dm = opened.headers.get('set-cookie')!.split(';')[0]
  const room: Snapshot = await opened.json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => (await fetch(path, { headers: { Cookie: dm } })).json() as Promise<Snapshot>
  const send = (body: object) => fetch(path + '/commands', post(body, dm))
  const run = async (body: object) => { const reply = await send({ commandId: randomUUID(), ...body, revision: (await state()).revision }); assert.equal(reply.status, 200, await reply.text()) }
  const spellId = 'srd-5.2.1:spell:cure-wounds'
  await run({ type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Lyra', hp: 1, maxHp: 99, slots: 'L1 9/9, L2 3/3', spellbook: [{ id: spellId, prepared: true }] } })
  const lyra = (await state()).actors[0].id
  const cast = async (extra: object = {}) => ({ type: 'cast', actorId: lyra, spellId, slotLevel: 1, targetIds: [lyra], commandId: randomUUID(), revision: (await state()).revision, ...extra })
  const spent = async () => { const now = await state(); return [now.actors[0].slots, now.rolls.length] }

  // Done, but the answer was lost: named by the next press, it answers with its receipt and nothing more is spent.
  const first = await cast()
  const made = await (await send(first)).json()
  assert.deepEqual(await spent(), ['L1 8/9, L2 3/3', 1])
  assert.deepEqual(await (await send(await cast({ replaces: [first.commandId] }))).json(), { ...made, already: true, first: first.commandId })
  assert.deepEqual(await spent(), ['L1 8/9, L2 3/3', 1])
  // Never arrived: the new press is the one cast, and the old one coming in late does nothing.
  const late = await cast()
  assert.equal((await send(await cast({ replaces: [late.commandId] }))).status, 200)
  assert.equal((await send(late)).status, 409)
  assert.deepEqual(await spent(), ['L1 7/9, L2 3/3', 2])
  // Both at once, in whichever order they get there: one cast.
  for (let i = 0; i < 4; i++) {
    const old = await cast(), next = await cast({ replaces: [old.commandId] })
    await Promise.all(i % 2 ? [send(old), send(next)] : [send(next), send(old)])
    assert.deepEqual(await spent(), ['L1 ' + (6 - i) + '/9, L2 3/3', 3 + i])
  }
  // A cast that was wanted names nothing.
  assert.equal((await send(await cast())).status, 200)
  assert.equal((await send(await cast({ slotLevel: 2 }))).status, 200)
  assert.deepEqual(await spent(), ['L1 2/9, L2 2/3', 8])
  assert.equal((await send(await cast({ replaces: 'x' }))).status, 400)
})

/** A table where Mira's wizard stands by A1, A2 and Bram, someone else's character. */
async function blastTable(t: Parameters<typeof server>[0]) {
  const base = await server(t)
  const opened = await fetch(base + '/api/rooms', post({ member: 'DM', name: 'Blast' }))
  const dm = opened.headers.get('set-cookie')!.split(';')[0]
  const room: Snapshot = await opened.json()
  const path = base + '/api/rooms/' + room.id
  const join = async (name: string) => (await fetch(base + '/api/join', post({ invite: room.invite, name, role: 'player' }))).headers.get('set-cookie')!.split(';')[0]
  const mira = await join('Mira'), bo = await join('Bo')
  const state = async (cookie = dm) => (await fetch(path, { headers: { Cookie: cookie } })).json() as Promise<Snapshot>
  const send = (body: object, cookie = mira) => fetch(path + '/commands', post(body, cookie))
  const run = async (body: object, cookie = dm) => { const reply = await send({ commandId: randomUUID(), ...body, revision: (await state()).revision }, cookie); assert.equal(reply.status, 200, await reply.text()) }
  await run({ type: 'scene', name: 'Field', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  await run({ type: 'activate', sceneId })
  const spellId = 'srd-5.2.1:spell:fireball'
  await run({ type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Lyra', slots: 'L1 9/9, L3 9/9', spellbook: [{ id: spellId, prepared: true }] } }, mira)
  await run({ type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Bram', hp: 9, maxHp: 9 } }, bo)
  const id = async (name: string) => (await state()).actors.find(actor => actor.name === name)!.id
  const lyra = await id('Lyra'), bram = await id('Bram')
  await run({ type: 'place', sceneId, actorId: lyra, role: 'character', x: 20, y: 20 }, mira)
  await run({ type: 'place', sceneId, actorId: bram, role: 'character', x: 5, y: 6 }, bo)
  for (const [name, x] of [['A1', 4], ['A2', 6]] as const) await run({ type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name, hp: 99, maxHp: 99 }, x, y: 5 })
  const a1 = await id('A1'), a2 = await id('A2')
  const press = async (extra: object) => ({ type: 'cast', sceneId, actorId: lyra, spellId, slotLevel: 3, commandId: randomUUID(), revision: (await state()).revision, ...extra })
  const drawn = { area: { kind: 'circle', from: { x: 5.5, y: 5.5 }, to: { x: 9.5, y: 5.5 } } }
  return { dm, bo, state, send, run, sceneId, lyra, bram, a1, a2, press, drawn, spellId,
    /** Slots left, and how many creatures were asked for a save. */
    spent: async () => { const now = await state(); return [now.actors.find(actor => actor.id === lyra)!.slots, now.rolls.filter(roll => roll.cast).length] } }
}

test('loop r7: no retry tells a player whether someone else is dying or dead, on the scene shown or on one that is not', { timeout: 30000 }, async t => {
  const { dm, bo, state, send, run, sceneId, lyra, bram, a1, a2, press, drawn, spent } = await blastTable(t)
  // Another scene, with Bram's token too, that only the DM has open.
  await run({ type: 'scene', name: 'Vault', cell: 48, originX: 0, originY: 0 })
  const hidden = (await state()).scenes.find(scene => scene.name === 'Vault')!.id
  await run({ type: 'place', sceneId: hidden, actorId: bram, role: 'character', x: 5, y: 6 })
  assert.ok(!JSON.stringify(await state(bo)).includes('Vault'))
  const own = await press(drawn), never = randomUUID()
  assert.equal((await send(own)).status, 200)
  const theirs = { type: 'chat', text: 'hello', commandId: randomUUID() }
  assert.equal((await send(theirs, bo)).status, 200)

  await run({ type: 'adjustHp', sceneId, actorId: bram, mode: 'damage', amount: 9 })
  const life = async () => (await state()).actors.find(actor => actor.id === bram)!.life
  /** What a hand-written retry is answered, none of which may be spent on. The revision is an old one, as a retry's may be. */
  const probes = async () => {
    const before = await spent(), said: unknown[] = []
    for (const scene of [sceneId, hidden]) for (const aim of [drawn, { targetIds: [a1, a2] }, { targetIds: [bram] }])
      for (const replaces of [[{ id: own.commandId, dead: [bram] }], [{ id: own.commandId, dead: [] }], [own.commandId], [never], [theirs.commandId]]) {
        const reply = await send(await press({ ...aim, sceneId: scene, replaces, revision: 1 }))
        said.push([reply.status, await reply.json()])
      }
    assert.deepEqual(await spent(), before)
    return said
  }
  const dying = await probes()
  assert.equal(await life(), 'dying')
  await run({ type: 'adjustHp', sceneId, actorId: bram, mode: 'damage', amount: 200 })
  assert.equal(await life(), 'dead')
  assert.deepEqual(await probes(), dying)
  // Only the member's own press answers, by its id; the rest is refused.
  assert.deepEqual(dying.map(item => (item as [number, { already?: boolean }])).map(([status, body]) => body.already ? 'own' : status),
    Array.from({ length: 6 }, () => [400, 400, 'own', 409, 409]).flat())
  assert.ok(!/"(life|dead)"/.test(JSON.stringify(dying)))
  // Nor do the answers of real casts: an area over the body, its receipt asked for again, and the page's question.
  const over = await press(drawn)
  for (let i = 0; i < 2; i++) assert.ok(!/"(life|dead)"/.test(await (await send(over)).text()))
  assert.equal((await state()).actors.find(actor => actor.id === lyra)!.slots, 'L1 9/9, L3 7/9')
  assert.equal((await (await send(await press({ ...drawn, replaces: [over.commandId] }), dm)).json() as { already?: boolean }).already, undefined, 'not even the DM presses on another\'s')
})

test('loop r7: a retry after one lost answer spends nothing and hits nobody again, though the DM has removed or revived someone since', { timeout: 30000 }, async t => {
  const { send, run, state, sceneId, bram, a1, a2, press, drawn, spent } = await blastTable(t)
  await run({ type: 'adjustHp', sceneId, actorId: bram, mode: 'damage', amount: 200 })
  let left = 9, saves = 0
  for (const [first, again] of [[drawn, { targetIds: [a1, a2] }], [{ targetIds: [a1, a2] }, drawn]]) for (const change of [
    async () => run({ type: 'heal', actorId: bram, amount: 5 }),
    async () => run({ type: 'removeToken', sceneId, tokenId: (await state()).scenes[0].tokens.find(token => token.actorId === bram)!.id })
  ]) {
    const lost = await press(first)
    const made = await (await send(lost)).json()
    const now = ['L1 9/9, L3 ' + --left + '/9', saves += 2]
    assert.deepEqual(await spent(), now)
    await change()
    assert.deepEqual(await (await send(await press({ ...again, replaces: [lost.commandId] }))).json(), { ...made, already: true, first: lost.commandId })
    assert.deepEqual(await spent(), now)
    // As it was, for the next one.
    if (!(await state()).scenes[0].tokens.some(token => token.actorId === bram)) await run({ type: 'place', sceneId, actorId: bram, role: 'character', x: 5, y: 6 })
    if ((await state()).actors.find(actor => actor.id === bram)!.life !== 'dead') await run({ type: 'adjustHp', sceneId, actorId: bram, mode: 'damage', amount: 200 })
  }
})

test('loop r7: a spell filled in by hand, pressed again after a lost answer, asks for one save and spends one slot', { timeout: 30000 }, async t => {
  const { send, press, a1, a2, spent } = await blastTable(t)
  const form = (extra: object = {}) => press({ type: 'castSave', spellId: undefined, targetId: a1, ability: 'DEX', label: 'Acid Rain', half: true, formula: '3d6', slotLevel: 1, ...extra })
  const lost = await form()
  const made = await (await send(lost)).json()
  assert.deepEqual(await spent(), ['L1 8/9, L3 9/9', 1])
  assert.deepEqual(await (await send(await form({ replaces: [lost.commandId] }))).json(), { ...made, already: true, first: lost.commandId })
  assert.deepEqual(await spent(), ['L1 8/9, L3 9/9', 1])
  for (const extra of [{}, { targetId: a2 }, { slotLevel: 3 }]) assert.equal((await send(await form(extra))).status, 200)
  assert.deepEqual(await spent(), ['L1 6/9, L3 8/9', 4])
  const never = await form()
  assert.equal((await send(await form({ replaces: [never.commandId] }))).status, 200)
  assert.equal((await send(never)).status, 409)
  assert.deepEqual(await spent(), ['L1 5/9, L3 8/9', 5])
})
