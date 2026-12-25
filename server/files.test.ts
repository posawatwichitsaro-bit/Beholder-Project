import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { PGlite } from '@electric-sql/pglite'
import { createApp } from './app.ts'
import { migrate } from './store.ts'
import { storageLimits } from '../shared/storage.ts'
import type { StorageReport } from '../shared/storage.ts'
import type { Room, Snapshot } from '../shared/model.ts'

test('0.20 storage: WebP at the chosen size, a quota per person, the disk floor, re-compressing, Token library and songs', { timeout: 60000 }, async t => {
  const db = new PGlite()
  const database = {
    query: db.query.bind(db),
    transaction: <T>(work: (query: typeof db.query) => Promise<T>) => db.transaction(transaction => work(transaction.query.bind(transaction)))
  }
  await migrate(database)
  const assets = await mkdtemp(join(tmpdir(), 'beholder-'))
  // A room from before 0.20 whose map file has no row yet: adopted by its DM on start.
  const legacyRoom = randomUUID()
  const legacyMap = randomUUID()
  await writeFile(join(assets, legacyMap), Buffer.alloc(1234))
  const legacy: Room = { id: legacyRoom, name: 'Old table', invite: 'x', revision: 1, members: [{ id: 'm1', name: 'Old DM', role: 'dm', profileId: 'p-old' }],
    scenes: [{ id: 's1', name: 'Cellar', cell: 50, originX: 0, originY: 0, tokens: [], map: { id: legacyMap, mime: 'image/png' } }], actors: [], templates: [], rolls: [] }
  await database.query('INSERT INTO rooms (id, invite, state) VALUES ($1, $2, $3)', [legacyRoom, randomUUID(), JSON.stringify(legacy)])
  const server = await createApp(database, assets)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address === 'object')
  const base = 'http://127.0.0.1:' + address.port
  const saved = { ...storageLimits }
  t.after(async () => {
    Object.assign(storageLimits, saved)
    await new Promise<void>(done => server.close(() => done()))
    await db.close()
    await rm(assets, { recursive: true, force: true })
  })
  assert.deepEqual((await database.query<{ owner_key: string; bytes: string }>('SELECT owner_key, bytes::text FROM stored_files')).rows, [{ owner_key: 'p-old', bytes: '1234' }])

  const json = (body: object, cookie?: string) => ({ method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) })
  const registered = await fetch(base + '/api/account/session', json({ mode: 'register', email: 'dm@example.test', password: 'correct horse 1', name: 'Dee' }))
  assert.equal(registered.status, 201, await registered.clone().text())
  const account = registered.headers.get('set-cookie')!.split(';')[0]
  const opened = await fetch(base + '/api/rooms', json({ member: 'Dee', name: 'Storage' }, account))
  const seat = opened.headers.get('set-cookie')?.split(';')[0]
  const dm = [account, seat].filter(Boolean).join('; ')
  const room: Snapshot = await opened.json()
  const path = base + '/api/rooms/' + room.id
  const state = async (cookie = dm): Promise<Snapshot> => (await fetch(path, { headers: { Cookie: cookie } })).json()
  async function command(body: object, cookie = dm) {
    const response = await fetch(path + '/commands', json({ revision: (await state(cookie)).revision, commandId: randomUUID(), ...body }, cookie))
    assert.equal(response.status, 200, await response.clone().text())
  }
  const report = async (): Promise<StorageReport> => (await fetch(base + '/api/files', { headers: { Cookie: account } })).json()

  // A map at 50 %: half the size, stored as WebP and counted for the uploader.
  await command({ type: 'scene', name: 'Keep', cell: 50, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  const picture = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#556' } }).png().toBuffer()
  const upload = await fetch(path + '/scenes/' + sceneId + '/map?scale=50', { method: 'PUT', headers: { Cookie: dm, 'Content-Type': 'image/png' }, body: picture })
  assert.equal(upload.status, 204, await upload.clone().text())
  const map = (await state()).scenes[0].map!
  assert.equal(map.mime, 'image/webp')
  const stored = await sharp(await readFile(join(assets, map.id))).metadata()
  assert.deepEqual([stored.format, stored.width, stored.height], ['webp', 400, 300])
  let mine = await report()
  assert.equal(mine.quota, storageLimits.account)
  assert.deepEqual(mine.files.map(file => [file.kind, file.roomName, file.inUse]), [['map', 'Storage', true]])
  assert.equal(mine.used, mine.files[0].bytes)
  assert.equal((await fetch(path + '/scenes/' + sceneId + '/map?scale=33', { method: 'PUT', headers: { Cookie: dm, 'Content-Type': 'image/png' }, body: picture })).status, 400)

  // Re-compressing makes a smaller file under a new id, swapped into the scene.
  const big = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#888', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).png().toBuffer()
  await fetch(path + '/scenes/' + sceneId + '/map', { method: 'PUT', headers: { Cookie: dm, 'Content-Type': 'image/png' }, body: big })
  mine = await report()
  const full = mine.files.find(file => file.inUse)!
  assert.equal(mine.files.filter(file => !file.inUse).length, 1, 'the replaced map stays listed as unused until deleted')
  const compressed = await fetch(base + '/api/files/compress', json({ ids: [full.id], scale: 25 }, account))
  assert.ok((await compressed.json()).freed > 0)
  const swapped = (await state()).scenes[0].map!.id
  assert.notEqual(swapped, full.id)
  assert.equal((await sharp(await readFile(join(assets, swapped))).metadata()).width, 400)
  assert.ok(!(await readdir(assets)).includes(full.id))
  // Deleting the unused old map frees it.
  const unused = (await report()).files.find(file => !file.inUse)!
  await fetch(base + '/api/files/delete', json({ ids: [unused.id] }, account))
  assert.equal((await report()).files.length, 1)

  // The Token library keeps pictures at most 512 px.
  const portrait = await sharp({ create: { width: 1024, height: 800, channels: 4, background: '#a33' } }).png().toBuffer()
  const token = await fetch(base + '/api/files/tokens', { method: 'POST', headers: { Cookie: account, 'Content-Type': 'image/png', 'X-File-Name': encodeURIComponent('Ogre.png') }, body: portrait })
  assert.equal(token.status, 201, await token.clone().text())
  const tokens = await (await fetch(base + '/api/files/tokens', { headers: { Cookie: account } })).json() as { id: string; name: string }[]
  assert.equal(tokens[0].name, 'Ogre')
  const file = await fetch(base + '/api/files/tokens/' + tokens[0].id, { headers: { Cookie: account } })
  assert.equal((await sharp(Buffer.from(await file.arrayBuffer())).metadata()).width, 512)

  // Songs: the DM uploads, plays for everyone; a player can fetch the playing song.
  const song = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(4000)])
  const added = await fetch(path + '/music', { method: 'POST', headers: { Cookie: dm, 'Content-Type': 'audio/mpeg', 'X-File-Name': encodeURIComponent('Tavern.mp3') }, body: song })
  assert.equal(added.status, 201, await added.clone().text())
  const { trackId } = await added.json() as { trackId: string }
  assert.equal((await fetch(path + '/music', { method: 'POST', headers: { Cookie: dm, 'Content-Type': 'audio/mpeg' }, body: Buffer.from('not a song at all') })).status, 400)
  await command({ type: 'music', action: 'play', trackId })
  const join_ = await fetch(base + '/api/join', json({ invite: room.invite, name: 'Mira' }))
  const mira = join_.headers.get('set-cookie')!.split(';')[0]
  const heard = await state(mira)
  assert.equal(heard.music?.playing?.trackId, trackId)
  assert.equal(heard.music?.tracks[0].name, 'Tavern')
  assert.equal((await fetch(path + '/music/' + trackId, { headers: { Cookie: mira } })).status, 200)
  const forbidden = await fetch(path + '/commands', json({ revision: heard.revision, commandId: randomUUID(), type: 'music', action: 'stop' }, mira))
  assert.equal(forbidden.status, 403)
  assert.deepEqual((await report()).files.map(item => item.kind).sort(), ['map', 'music', 'token'])

  // Quota full, then the disk floor: uploads stop with a message, existing files stay.
  storageLimits.account = (await report()).used + 10
  const refused = await fetch(base + '/api/files/tokens', { method: 'POST', headers: { Cookie: account, 'Content-Type': 'image/png' }, body: portrait })
  assert.equal(refused.status, 400)
  assert.match((await refused.json()).error, /พื้นที่ของคุณเต็ม/)
  storageLimits.account = saved.account
  storageLimits.diskFloor = Number.MAX_SAFE_INTEGER
  const full2 = await fetch(path + '/scenes/' + sceneId + '/map', { method: 'PUT', headers: { Cookie: dm, 'Content-Type': 'image/png' }, body: picture })
  assert.equal(full2.status, 400)
  assert.match((await full2.json()).error, /ดิสก์/)
  storageLimits.diskFloor = saved.diskFloor
  // Someone else's storage is not reachable.
  assert.equal((await fetch(base + '/api/files', { headers: { Cookie: mira } })).status, 403)
})

test('Ctrl+Z after a map upload puts the map before it back, and leaves a scene just made alone', { timeout: 60000 }, async t => {
  const db = new PGlite()
  const database = {
    query: db.query.bind(db),
    transaction: <T>(work: (query: typeof db.query) => Promise<T>) => db.transaction(transaction => work(transaction.query.bind(transaction)))
  }
  await migrate(database)
  const assets = await mkdtemp(join(tmpdir(), 'beholder-'))
  const server = await createApp(database, assets)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port
  t.after(async () => {
    await new Promise<void>(done => server.close(() => done()))
    await db.close()
    await rm(assets, { recursive: true, force: true })
  })
  const opened = await fetch(base + '/api/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ member: 'Dee', name: 'Undo' }) })
  const cookie = opened.headers.get('set-cookie')!.split(';')[0]
  const path = base + '/api/rooms/' + (await opened.json() as Snapshot).id
  const state = async (): Promise<Snapshot> => (await fetch(path, { headers: { Cookie: cookie } })).json()
  const command = async (body: object) => {
    const response = await fetch(path + '/commands', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ revision: (await state()).revision, commandId: randomUUID(), ...body }) })
    assert.equal(response.status, 200, await response.clone().text())
    return response.json() as Promise<{ sceneId?: string; notice?: string }>
  }
  const picture = await sharp({ create: { width: 80, height: 60, channels: 3, background: '#556' } }).png().toBuffer()
  const upload = async (sceneId: string) => {
    const response = await fetch(path + '/scenes/' + sceneId + '/map', { method: 'PUT', headers: { Cookie: cookie, 'Content-Type': 'image/png' }, body: picture })
    assert.equal(response.status, 204, await response.clone().text())
    return (await state()).scenes.find(scene => scene.id === sceneId)!.map!.id
  }
  const mapOf = async (sceneId: string) => (await state()).scenes.find(scene => scene.id === sceneId)?.map?.id
  const grid = { cell: 50, originX: 0, originY: 0 }

  const tavern = (await command({ type: 'scene', name: 'Tavern', ...grid })).sceneId!
  assert.ok(tavern, 'the answer names the new scene, so the DM can be taken to it')
  assert.equal((await command({ type: 'scene', sceneId: tavern, name: 'Tavern', ...grid })).sceneId, undefined, 'saving a grid moves nobody')
  const first = await upload(tavern)
  const cave = (await command({ type: 'scene', name: 'Cave', ...grid })).sceneId!
  const second = await upload(tavern)
  assert.notEqual(second, first)

  assert.match((await command({ type: 'undo' })).notice!, /แผนที่/)
  assert.equal(await mapOf(tavern), first, 'the old map is back')
  assert.equal((await state()).scenes.length, 2, 'the new scene is still there')
  assert.equal((await fetch(path + '/maps/' + first, { headers: { Cookie: cookie } })).status, 200, 'and its file can be opened')
  await command({ type: 'redo' })
  assert.equal(await mapOf(tavern), second)

  // The first map of a scene, then its grid: one step each.
  await upload(cave)
  await command({ type: 'scene', sceneId: cave, name: 'Cave', ...grid, cell: 70 })
  await command({ type: 'undo' })
  assert.ok(await mapOf(cave), 'the grid goes back first')
  await command({ type: 'undo' })
  assert.equal(await mapOf(cave), undefined)
  assert.equal((await state()).scenes.length, 2)
})
