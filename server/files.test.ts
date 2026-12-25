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
import type { LibraryMap, StorageReport } from '../shared/storage.ts'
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
  const replaced = mine.files.find(file => file.id === map.id)!
  assert.deepEqual([replaced.inUse, replaced.undoable], [true, true], 'Ctrl+Z can still bring the replaced map back')
  // Opening another scene to the players ends everyone's undo: then it is unused until deleted.
  await command({ type: 'scene', name: 'Hall', cell: 50, originX: 0, originY: 0 })
  await command({ type: 'activate', sceneId: (await state()).scenes[1].id })
  mine = await report()
  const full = mine.files.find(file => file.inUse)!
  assert.deepEqual(mine.files.filter(file => !file.inUse).map(file => file.id), [map.id], 'the replaced map stays listed as unused until deleted')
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
  const post = (url: string, body: object, cookie = '') => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body) })
  const cookie = (await post('/api/account/session', { mode: 'register', email: 'undo@example.test', password: 'correct horse 1', name: 'Dee' })).headers.get('set-cookie')!.split(';')[0]
  const room = await (await post('/api/rooms', { member: 'Dee', name: 'Undo' }, cookie)).json() as Snapshot
  const player = (await post('/api/join', { invite: room.invite, name: 'Mira' })).headers.get('set-cookie')!.split(';')[0]
  const path = base + '/api/rooms/' + room.id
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

  // QA, 25 Dec 2026: cleaning up the replaced map here let Ctrl+Z "restore" a deleted file (players got 404).
  const clean = async (ids: string[]) => fetch(base + '/api/files/delete', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ ids }) })
  const unused = async () => (await (await fetch(base + '/api/files', { headers: { Cookie: cookie } })).json() as StorageReport).files.filter(file => !file.inUse).map(file => file.id)
  assert.deepEqual(await unused(), [], 'the cleanup button finds nothing')
  const refused = await clean([first])
  assert.equal(refused.status, 409, 'nor can it be picked by hand')
  assert.match((await refused.json()).error, /Ctrl\+Z/)
  assert.match((await command({ type: 'undo' })).notice!, /แผนที่/)
  assert.equal(await mapOf(tavern), first, 'the old map is back')
  assert.equal((await fetch(path + '/maps/' + first, { headers: { Cookie: player } })).status, 200, 'for the players too')
  assert.deepEqual(await unused(), [], 'and Ctrl+Y can bring the other one back')
  assert.equal((await clean([second])).status, 409)
  assert.equal((await state()).scenes.length, 2, 'the new scene is still there')
  assert.equal((await fetch(path + '/maps/' + first, { headers: { Cookie: cookie } })).status, 200, 'and its file can be opened')
  await command({ type: 'redo' })
  assert.equal(await mapOf(tavern), second)

  assert.equal((await fetch(path + '/maps/' + second, { headers: { Cookie: player } })).status, 200)

  // The first map of a scene, then its grid: one step each.
  await upload(cave)
  await command({ type: 'scene', sceneId: cave, name: 'Cave', ...grid, cell: 70 })
  await command({ type: 'undo' })
  assert.ok(await mapOf(cave), 'the grid goes back first')
  await command({ type: 'undo' })
  assert.equal(await mapOf(cave), undefined)
  assert.equal((await state()).scenes.length, 2)

  // Another scene opened: undo is over, and what is left behind can go. All or none.
  await command({ type: 'activate', sceneId: cave })
  assert.equal((await unused()).length, 2)
  assert.equal((await clean([first, randomUUID()])).status, 400)
  assert.equal((await unused()).length, 2)
  assert.equal((await clean(await unused())).status, 200)
  assert.equal((await fetch(path + '/maps/' + second, { headers: { Cookie: cookie } })).status, 200, 'the map in use stays')

  // A library map stored by a newer version, seen after rolling back to this one: never offered as unused.
  await database.query("INSERT INTO stored_files (id, owner_key, kind, mime, bytes, name) SELECT 'lib', owner_key, 'mapLibrary', mime, bytes, 'Tavern' FROM stored_files LIMIT 1")
  assert.deepEqual(await unused(), [])
})

test('the map library: kept with its grid, a scene at any table, and files from before the column stay as they were', { timeout: 60000 }, async t => {
  const db = new PGlite()
  const database = {
    query: db.query.bind(db),
    transaction: <T>(work: (query: typeof db.query) => Promise<T>) => db.transaction(transaction => work(transaction.query.bind(transaction)))
  }
  // A database from before migration 009, with a stored file in it.
  await migrate(database)
  await db.query('ALTER TABLE stored_files DROP COLUMN grid')
  await db.query("INSERT INTO stored_files (id, owner_key, kind, mime, bytes, name) VALUES ('old', 'p-old', 'token', 'image/webp', 9, 'Ogre')")
  await migrate(database)
  assert.deepEqual((await db.query('SELECT name, bytes::int, grid FROM stored_files')).rows, [{ name: 'Ogre', bytes: 9, grid: null }])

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
  const send = (url: string, cookie: string, body: object = {}, method = 'POST') =>
    fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body) })
  const cookieOf = (response: Response) => response.headers.get('set-cookie')!.split(';')[0]
  const account = async (name: string) => cookieOf(await send('/api/account/session', '', { mode: 'register', email: name + '@example.test', password: 'correct horse 1', name }))
  const dee = await account('dee')
  const table = async (name: string) => {
    const opened = await send('/api/rooms', dee, { member: 'Dee', name })
    const cookie = [dee, opened.headers.get('set-cookie')?.split(';')[0]].filter(Boolean).join('; ')
    const { id, invite } = await opened.json() as Snapshot
    const path = '/api/rooms/' + id
    const state = async () => (await fetch(base + path, { headers: { Cookie: cookie } })).json() as Promise<Snapshot>
    const command = async (body: object) => {
      const response = await send(path + '/commands', cookie, { revision: (await state()).revision, commandId: randomUUID(), ...body })
      assert.equal(response.status, 200, await response.clone().text())
    }
    return { path, invite, cookie, state, command }
  }
  const maps = async (cookie = dee) => (await fetch(base + '/api/files/maps', { headers: { Cookie: cookie } })).json() as Promise<LibraryMap[]>
  const picture = await sharp({ create: { width: 700, height: 420, channels: 3, background: '#556', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).png().toBuffer()
  const added = await fetch(base + '/api/files/maps', { method: 'POST', headers: { Cookie: dee, 'Content-Type': 'image/png', 'X-File-Name': encodeURIComponent('ถ้ำ.png') }, body: picture })
  assert.equal(added.status, 201, await added.clone().text())
  const [cave] = await maps()
  assert.deepEqual([cave.name, cave.grid], ['ถ้ำ', undefined])

  // Table one lines it up; table two gets the scene with that grid.
  const one = await table('One'), two = await table('Two')
  const make = async (at: typeof one, id: string) => {
    const response = await send(at.path + '/library-maps/' + id + '/scene', at.cookie)
    assert.equal(response.status, 201, await response.clone().text())
    const { sceneId } = await response.json() as { sceneId: string }
    return (await at.state()).scenes.find(scene => scene.id === sceneId)!
  }
  assert.equal((await make(one, cave.id)).cell, 48)
  const grid = { cell: 140, originX: 36, originY: -8 }
  assert.equal((await send('/api/files/maps/' + cave.id + '/grid', dee, grid, 'PUT')).status, 204)
  assert.equal((await send('/api/files/maps/' + cave.id + '/grid', dee, { ...grid, cell: 5 }, 'PUT')).status, 400)
  const scene = await make(two, cave.id)
  assert.deepEqual([scene.name, scene.cell, scene.originX, scene.originY], ['ถ้ำ', 140, 36, -8])
  const open = () => fetch(base + two.path + '/maps/' + scene.map!.id, { headers: { Cookie: two.cookie } })
  assert.equal((await open()).status, 200)
  await make(two, cave.id)
  await two.command({ type: 'undo' })
  assert.equal((await two.state()).scenes.length, 1, 'one Ctrl+Z takes the whole scene back')

  // From a scene: the same picture updates the one in the library, another is added; an untouched grid is not kept.
  await two.command({ type: 'scene', sceneId: scene.id, name: 'Cave 2', ...grid, cell: 70 })
  assert.equal((await send(two.path + '/scenes/' + scene.id + '/library', two.cookie)).status, 201)
  assert.deepEqual((await maps()).map(map => [map.name, map.grid?.cell]), [['ถ้ำ', 70]])
  await one.command({ type: 'scene', name: 'Attic', cell: 48, originX: 0, originY: 0 })
  const attic = (await one.state()).scenes.at(-1)!
  assert.equal((await send(one.path + '/scenes/' + attic.id + '/library', one.cookie)).status, 400, 'no map yet')
  const other = await sharp({ create: { width: 90, height: 60, channels: 3, background: '#a00' } }).png().toBuffer()
  await fetch(base + one.path + '/scenes/' + attic.id + '/map', { method: 'PUT', headers: { Cookie: one.cookie, 'Content-Type': 'image/png' }, body: other })
  assert.equal((await send(one.path + '/scenes/' + attic.id + '/library', one.cookie)).status, 201)
  assert.deepEqual((await maps()).map(map => [map.name, map.grid?.cell]), [['Attic', undefined], ['ถ้ำ', 70]])

  // Smaller on the storage page: the grid shrinks along. Deleted there or here: scenes keep their own copy.
  const report = await (await fetch(base + '/api/files', { headers: { Cookie: dee } })).json() as StorageReport
  assert.ok(report.files.filter(file => file.kind === 'mapLibrary').every(file => file.inUse), 'never offered as unused')
  assert.ok((await (await send('/api/files/compress', dee, { ids: [cave.id], scale: 50 })).json() as { freed: number }).freed > 0)
  const smaller = (await maps()).find(map => map.name === 'ถ้ำ')!
  assert.deepEqual(smaller.grid, { cell: 35, originX: 18, originY: -4 })
  await send('/api/files/compress', dee, { ids: [smaller.id], scale: 50 })
  const smallest = (await maps()).find(map => map.name === 'ถ้ำ')!
  assert.equal(smallest.grid, undefined, '17.5 px squares: line it up again')
  await send('/api/files/delete', dee, { ids: [smallest.id] })
  assert.equal((await send(two.path + '/library-maps/' + smallest.id + '/scene', two.cookie)).status, 400)
  assert.equal((await open()).status, 200)

  // With the original gone, the copy is all there is: replaced by mistake, it waits for Ctrl+Z (QA, 25 Dec 2026).
  await fetch(base + two.path + '/scenes/' + scene.id + '/map', { method: 'PUT', headers: { Cookie: two.cookie, 'Content-Type': 'image/png' }, body: other })
  assert.equal((await send('/api/files/delete', dee, { ids: [scene.map!.id] })).status, 409)
  await two.command({ type: 'undo' })
  assert.equal((await two.state()).scenes[0].map!.id, scene.map!.id)
  assert.equal((await open()).status, 200)

  // Only the account itself, and only as DM of the table.
  const [left] = await maps()
  const mira = await account('mira')
  assert.deepEqual(await maps(mira), [])
  assert.equal((await fetch(base + '/api/files/maps/' + left.id, { headers: { Cookie: mira } })).status, 400)
  assert.equal((await send('/api/files/maps/' + left.id + '/grid', mira, grid, 'PUT')).status, 400)
  assert.ok((await send('/api/join', mira, { invite: two.invite, name: 'Mira' })).ok)
  assert.equal((await send(two.path + '/library-maps/' + left.id + '/scene', mira)).status, 403)
  assert.equal((await send(two.path + '/scenes/' + scene.id + '/library', mira)).status, 403)
})
