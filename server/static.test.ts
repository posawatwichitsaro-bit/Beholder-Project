import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import type { IncomingHttpHeaders } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { promisify } from 'node:util'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { PGlite } from '@electric-sql/pglite'
import { createApp } from './app.ts'
import { migrate } from './store.ts'

const script = 'console.log("beholder");'.repeat(400)
const page = '<!doctype html><title>Beholder</title>' + '<p>table</p>'.repeat(50)
const catalogue = JSON.stringify(Array.from({ length: 200 }, (_, id) => ({ id, name: 'Goblin' })))
const picture = Buffer.from('ffd8ff00', 'hex')
const plainOnly = 'export const late = 1;'.repeat(20)

let base = ''
let close = async () => {}
before(async () => {
  const db = new PGlite()
  const database = {
    query: db.query.bind(db),
    transaction: <T>(work: (query: typeof db.query) => Promise<T>) => db.transaction(transaction => work(transaction.query.bind(transaction)))
  }
  await migrate(database)
  const folder = await mkdtemp(join(tmpdir(), 'beholder-static-'))
  const dist = join(folder, 'dist')
  for (const name of ['assets', 'data', 'art']) await mkdir(join(dist, name), { recursive: true })
  await writeFile(join(dist, 'index.html'), page)
  await writeFile(join(dist, 'assets/index-AbCd1234.js'), script)
  await writeFile(join(dist, 'data/srd.json'), catalogue)
  await writeFile(join(dist, 'art/map.jpg'), picture)
  await promisify(execFile)(process.execPath, ['scripts/compress-dist.ts', dist])
  await writeFile(join(dist, 'assets/late-AbCd1234.js'), plainOnly)
  await writeFile(join(folder, 'secret.json.br'), 'outside')
  const server = await createApp(database, join(folder, 'maps'), dist)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address === 'object')
  base = 'http://127.0.0.1:' + address.port
  close = async () => {
    await new Promise<void>(done => { server.close(() => done()); server.closeAllConnections() })
    await db.close()
    await rm(folder, { recursive: true, force: true })
  }
})
after(() => close())

/** The answer as it crosses the wire: fetch would decompress it and hide the mistake being looked for. */
async function raw(path: string, headers: Record<string, string> = {}, method = 'GET', body?: string) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }>((done, fail) => {
    const call = request(base + path, { method, headers }, response => {
      const parts: Buffer[] = []
      response.on('data', part => parts.push(part))
      response.on('end', () => done({ status: response.statusCode!, headers: response.headers, body: Buffer.concat(parts) }))
    })
    call.on('error', fail)
    call.end(body)
  })
}
const browser = { 'Accept-Encoding': 'gzip, deflate, br, zstd' }

test('a script is sent in the encoding the browser accepts, compressed once', async () => {
  const path = '/assets/index-AbCd1234.js'
  const br = await raw(path, browser)
  assert.equal(br.status, 200)
  assert.equal(br.headers['content-encoding'], 'br')
  assert.match(br.headers['content-type']!, /^text\/javascript/)
  assert.equal(Number(br.headers['content-length']), br.body.length)
  assert.equal(brotliDecompressSync(br.body).toString(), script)

  const gzip = await raw(path, { 'Accept-Encoding': 'gzip, deflate' })
  assert.equal(gzip.headers['content-encoding'], 'gzip')
  assert.equal(gunzipSync(gzip.body).toString(), script)
  assert.equal((await raw(path, { 'Accept-Encoding': 'gzip, br;q=0' })).headers['content-encoding'], 'gzip')

  const refusals: Record<string, string>[] = [{}, { 'Accept-Encoding': 'identity' }, { 'Accept-Encoding': 'br;q=0, gzip;q=0' }]
  for (const headers of refusals) {
    const plain = await raw(path, headers)
    assert.equal(plain.headers['content-encoding'], undefined)
    assert.equal(plain.body.toString(), script)
    assert.notEqual(plain.headers.etag, br.headers.etag)
    assert.match(plain.headers.vary!, /Accept-Encoding/)
  }
  assert.match(br.headers.vary!, /Accept-Encoding/)
  assert.notEqual(gzip.headers.etag, br.headers.etag)

  const head = await raw(path, browser, 'HEAD')
  assert.equal(head.headers['content-encoding'], 'br')
  assert.equal(head.body.length, 0)
})

test('a file without a compressed copy is sent plain, and pictures are left alone', async () => {
  const late = await raw('/assets/late-AbCd1234.js', browser)
  assert.equal(late.headers['content-encoding'], undefined)
  assert.equal(late.body.toString(), plainOnly)
  assert.match(late.headers.vary!, /Accept-Encoding/)
  const image = await raw('/art/map.jpg', browser)
  assert.equal(image.headers['content-encoding'], undefined)
  assert.equal(image.headers.vary, undefined)
  assert.deepEqual(image.body, picture)
})

test('only hashed files are cached for good; the page and the catalogues are checked every time', async () => {
  assert.equal((await raw('/assets/index-AbCd1234.js', browser)).headers['cache-control'], 'public, max-age=31536000, immutable')
  for (const path of ['/', '/index.html', '/room/abc', '/data/srd.json', '/art/map.jpg']) {
    const first = await raw(path, browser)
    assert.equal(first.status, 200, path)
    assert.equal(first.headers['cache-control'], 'no-cache', path)
    const again = await raw(path, { ...browser, 'If-None-Match': first.headers.etag! })
    assert.equal(again.status, 304, path)
    assert.equal(again.headers['cache-control'], 'no-cache', path)
    assert.equal(again.body.length, 0)
  }
  const room = await raw('/room/abc?invite=1', browser)
  assert.match(room.headers['content-type']!, /^text\/html/)
  assert.equal(brotliDecompressSync(room.body).toString(), page)
  assert.equal(brotliDecompressSync((await raw('/data/srd.json', browser)).body).toString(), catalogue)
})

test('a script from an older release is a 404 that is not kept', async () => {
  for (const path of ['/assets/index-OldOld12.js', '/assets/index-OldOld12.css', '/assets/']) {
    const gone = await raw(path, browser)
    assert.equal(gone.status, 404, path)
    assert.equal(gone.headers['cache-control'], 'no-store')
    assert.doesNotMatch(gone.body.toString(), /doctype/)
  }
  assert.equal((await raw('/api/nothing', browser)).status, 404)
  for (const path of ['/../secret.json', '/%2e%2e/secret.json', '/assets/..%2f..%2f..%2fsecret.json']) {
    assert.doesNotMatch((await raw(path, browser)).body.toString('latin1'), /outside/, path)
  }
})

test('a room is compressed on request and never publicly cacheable', async () => {
  const json = { ...browser, 'Content-Type': 'application/json' }
  const opened = await raw('/api/rooms', json, 'POST', JSON.stringify({ member: 'DM', name: 'Table' }))
  assert.equal(opened.status, 201)
  const cookie = opened.headers['set-cookie']![0].split(';')[0]
  const room = JSON.parse(opened.body.toString())
  const path = '/api/rooms/' + room.id
  const small = await raw(path, { ...browser, Cookie: cookie })
  assert.equal(small.headers['content-encoding'], undefined)
  assert.equal(JSON.parse(small.body.toString()).id, room.id)

  let revision = JSON.parse(small.body.toString()).revision
  for (let index = 0; index < 20; index++) {
    const made = await raw(path + '/commands', { ...json, Cookie: cookie }, 'POST', JSON.stringify({
      type: 'chat', text: 'ข้อความ ' + index + ' ' + 'x'.repeat(250), revision, commandId: crypto.randomUUID()
    }))
    assert.equal(made.status, 200, made.body.toString())
    revision = JSON.parse(made.body.toString()).revision
  }
  const plain = await raw(path, { Cookie: cookie })
  const br = await raw(path, { ...browser, Cookie: cookie })
  const gzip = await raw(path, { 'Accept-Encoding': 'gzip', Cookie: cookie })
  assert.equal(plain.headers['content-encoding'], undefined)
  assert.equal(br.headers['content-encoding'], 'br')
  assert.equal(gzip.headers['content-encoding'], 'gzip')
  assert.equal(brotliDecompressSync(br.body).toString(), plain.body.toString())
  assert.equal(gunzipSync(gzip.body).toString(), plain.body.toString())
  // The answer is named, so a poll that already has it gets it back empty; anyone without a seat still gets nothing.
  const tag = br.headers.etag!
  const again = await raw(path, { ...browser, Cookie: cookie, 'If-None-Match': tag })
  assert.deepEqual([again.status, again.body.length, again.headers['cache-control']], [304, 0, 'private, no-store'])
  assert.equal((await raw(path, { ...browser, 'If-None-Match': tag })).status, 403)
  await raw(path + '/commands', { ...json, Cookie: cookie }, 'POST', JSON.stringify({ type: 'chat', text: 'more', revision, commandId: crypto.randomUUID() }))
  assert.equal((await raw(path, { ...browser, Cookie: cookie, 'If-None-Match': tag })).status, 200)
  const joined = await raw('/api/join', json, 'POST', JSON.stringify({ invite: room.invite, name: 'Lyra' }))
  assert.equal(joined.status, 200)
  assert.equal(joined.headers['content-encoding'], 'br')
  assert.equal(JSON.parse(brotliDecompressSync(joined.body).toString()).id, room.id)
  const refused = await raw(path, browser)
  assert.equal(refused.status, 403)
  const account = await raw('/api/account', browser)
  assert.equal(account.status, 200)
  for (const answer of [opened, small, plain, br, gzip, joined, refused, account]) {
    assert.equal(answer.headers['cache-control'], 'private, no-store')
  }
  for (const answer of [plain, br, gzip]) assert.match(answer.headers.vary!, /Accept-Encoding/)
})
