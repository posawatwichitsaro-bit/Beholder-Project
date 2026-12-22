import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { WebSocket } from 'ws'
import { createApp } from './app.ts'
import { migrate } from './store.ts'

test('pages refuse framing, a long socket message ends the socket, and a broken file name is a 400', { timeout: 30000 }, async t => {
  const db = new PGlite()
  const database = {
    query: db.query.bind(db),
    transaction: <T>(work: (query: typeof db.query) => Promise<T>) => db.transaction(transaction => work(transaction.query.bind(transaction)))
  }
  const assets = await mkdtemp(join(tmpdir(), 'beholder-security-'))
  await migrate(database)
  await writeFile(join(assets, 'index.html'), '<!doctype html>')
  const server = await createApp(database, assets, assets)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise<void>(done => server.close(() => done()))
    await db.close()
    await rm(assets, { recursive: true, force: true })
  })
  const address = server.address()
  assert(address && typeof address === 'object')
  const base = 'http://127.0.0.1:' + address.port

  for (const path of ['/', '/api/health']) {
    const { headers } = await fetch(base + path)
    assert.equal(headers.get('x-frame-options'), 'SAMEORIGIN', path)
    assert.equal(headers.get('content-security-policy'), "frame-ancestors 'self'", path)
    assert.equal(headers.get('x-content-type-options'), 'nosniff', path)
  }

  const opened = await fetch(base + '/api/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Safe', member: 'DM' }) })
  assert.equal(opened.status, 201)
  const Cookie = opened.headers.get('set-cookie')!.split(';')[0]
  const room = '/api/rooms/' + (await opened.json()).id

  const socket = new WebSocket(base.replace('http', 'ws') + room + '/socket', { headers: { Cookie } })
  await once(socket, 'message')
  const closed = once(socket, 'close')
  socket.send('x'.repeat(2000))
  assert.equal((await closed)[0], 1009)

  const song = await fetch(base + room + '/music', { method: 'POST', body: Buffer.from('ID3 a song'),
    headers: { Cookie, 'Content-Type': 'audio/mpeg', 'X-File-Name': '%E0%A4%A' } })
  assert.equal(song.status, 400)
  assert.equal((await fetch(base + room + '/rolls?before=' + randomUUID(), { headers: { Cookie } })).status, 200)
})
