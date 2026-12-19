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
import { applyCommand, snapshot } from './commands.ts'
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

test('0.32.2: a chat line sent while the table moved on still lands, once, however often it is sent again', { timeout: 30000 }, async t => {
  const base = await server(t)
  const opened = await fetch(base + '/api/rooms', post({ member: 'DM', name: 'Chat' }))
  const dm = opened.headers.get('set-cookie')!.split(';')[0]
  const room: Snapshot = await opened.json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => (await fetch(path, { headers: { Cookie: dm } })).json() as Promise<Snapshot>
  const stale = (await state()).revision
  // Someone else's command lands first: the room is a revision ahead of what the sender saw.
  const other = await fetch(path + '/commands', post({ type: 'chat', text: 'first', commandId: randomUUID(), revision: stale }, dm))
  assert.equal(other.status, 200)
  const line = { type: 'chat', text: 'ยังอยู่ไหม', commandId: randomUUID(), privateRoll: false }
  const sent = await fetch(path + '/commands', post({ ...line, revision: stale }, dm))
  assert.equal(sent.status, 200, 'a chat line is never refused as stale')
  // The reply was slow and the sender tried again: the same command is answered from its receipt.
  const again = await fetch(path + '/commands', post({ ...line, revision: stale }, dm))
  assert.equal(again.status, 200)
  const log = (await state()).log ?? []
  assert.deepEqual(log.filter(entry => entry.text === 'ยังอยู่ไหม').map(entry => entry.id), [line.commandId], 'one line, carrying the command id')
  // Other commands still check the revision.
  const move = await fetch(path + '/commands', post({ type: 'scene', name: 'Stale', commandId: randomUUID(), revision: stale }, dm))
  assert.equal(move.status, 409)
})

function blindTable() {
  const dm: Member = { id: 'dm', name: 'DM', role: 'dm' }
  const mira: Member = { id: 'm', name: 'Mira', role: 'player' }
  const bram: Member = { id: 'b', name: 'Bram', role: 'player' }
  const hero: Actor = { ...blankSheet(), id: 'hero', ownerId: mira.id, name: 'Hawk' }
  const wolf: Actor = { ...blankSheet(), id: 'wolf', ownerId: mira.id, name: 'Wolf' }
  const ally: Actor = { ...blankSheet(), id: 'ally', ownerId: bram.id, name: 'Bram' }
  const goblin: Actor = { ...blankSheet('monster'), id: 'goblin', ownerId: dm.id, name: 'Goblin' }
  const room: Room = {
    id: 'r', name: 'R', invite: 'i', revision: 0, activeSceneId: 's', members: [dm, mira, bram], templates: [], rolls: [],
    actors: [hero, ally, goblin],
    scenes: [{ id: 's', name: 'S', cell: 48, originX: 0, originY: 0, tokens: [
      { id: 't1', actorId: 'hero', x: 0, y: 0 }, { id: 't2', actorId: 'ally', x: 1, y: 0 }, { id: 't3', actorId: 'goblin', x: 2, y: 0 }
    ], objects: [{ id: 'o1', kind: 'container', name: 'Chest', x: 3, y: 0, width: 1, height: 1, items: [] } as never] }]
  }
  return { dm, mira, bram, hero, wolf, room }
}
const tokensFor = (room: Room, member: Member) => snapshot(room, member).scenes[0].tokens.map(token => token.actorId)

test('0.32.2: a Blinded player\'s board keeps only their own creatures; the DM and other players see it all', () => {
  const { dm, mira, bram, hero, room } = blindTable()
  assert.deepEqual(tokensFor(room, mira), ['hero', 'ally', 'goblin'])
  applyCommand(room, dm, { type: 'conditions', actorId: hero.id, conditions: [{ name: 'Blinded' }] })
  const blind = snapshot(room, mira)
  assert.deepEqual(blind.scenes[0].tokens.map(token => token.actorId), ['hero'], 'the server sends no other token')
  assert.deepEqual(blind.scenes[0].objects, [], 'nor the objects on the board')
  assert.ok(!blind.publicActors.some(actor => actor.id === 'goblin'), 'an unseen creature out of a fight is not sent at all')
  assert.deepEqual(tokensFor(room, dm), ['hero', 'ally', 'goblin'], 'the DM sees the whole board')
  assert.deepEqual(tokensFor(room, bram), ['hero', 'ally', 'goblin'], 'other players are not affected')
  assert.equal(room.scenes[0].tokens.length, 3, 'the stored room is untouched')
  // In a fight the turn order still lists everyone (as with Invisible); the board does not.
  room.scenes[0].combat = { round: 1, turn: 0, order: ['hero', 'ally', 'goblin'].map(actorId => ({ actorId, initiative: 10 })) } as never
  const fighting = snapshot(room, mira)
  assert.deepEqual(fighting.scenes[0].tokens.map(token => token.actorId), ['hero'])
  assert.ok(fighting.publicActors.some(actor => actor.id === 'goblin'))
  applyCommand(room, dm, { type: 'conditions', actorId: hero.id, conditions: [] })
  assert.deepEqual(tokensFor(room, mira), ['hero', 'ally', 'goblin'], 'back when it ends')
})

test('0.32.2: Blinded with several creatures: an owned one that still sees keeps the board; a Temp one is not an eye', () => {
  const { dm, mira, hero, wolf, room } = blindTable()
  room.actors.push(wolf)
  room.scenes[0].tokens.push({ id: 't4', actorId: 'wolf', x: 0, y: 1 })
  applyCommand(room, dm, { type: 'conditions', actorId: hero.id, conditions: [{ name: 'Blinded', rounds: 2 }] })
  assert.deepEqual(tokensFor(room, mira), ['hero', 'ally', 'goblin', 'wolf'], 'the wolf still sees')
  applyCommand(room, dm, { type: 'conditions', actorId: wolf.id, conditions: [{ name: 'Blinded' }] })
  assert.deepEqual(tokensFor(room, mira), ['hero', 'wolf'], 'both Blinded: only what she controls')
  // A Temp creature she placed is hers to run (it stays on her board) but does not see for her.
  room.actors.push({ ...blankSheet('monster'), id: 'temp', ownerId: dm.id, temp: true, placedBy: mira.id, name: 'Summon' })
  room.scenes[0].tokens.push({ id: 't5', actorId: 'temp', x: 2, y: 2 })
  assert.deepEqual(tokensFor(room, mira), ['hero', 'wolf', 'temp'])
  // The Blinded effect form (a spell's effect, not the condition list) counts too.
  applyCommand(room, dm, { type: 'conditions', actorId: wolf.id, conditions: [] })
  applyCommand(room, dm, { type: 'conditions', actorId: hero.id, conditions: [] })
  room.actors.find(actor => actor.id === 'hero')!.effects = [{ id: 'e', condition: 'Blinded' }] as never
  room.actors.find(actor => actor.id === 'wolf')!.effects = [{ id: 'f', condition: 'Blinded' }] as never
  assert.deepEqual(tokensFor(room, mira), ['hero', 'wolf', 'temp'])
})

test('0.32.2: a player with no creature of their own on the scene is never blind there', () => {
  const { dm, bram, room } = blindTable()
  room.actors = room.actors.filter(actor => actor.id !== 'ally')
  room.scenes[0].tokens = room.scenes[0].tokens.filter(token => token.actorId !== 'ally')
  applyCommand(room, dm, { type: 'conditions', actorId: 'hero', conditions: [{ name: 'Blinded' }] })
  assert.deepEqual(tokensFor(room, bram), ['hero', 'goblin'])
})
