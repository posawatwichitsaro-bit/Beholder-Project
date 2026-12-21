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
