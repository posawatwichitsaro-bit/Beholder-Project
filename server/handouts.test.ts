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
import { blankSheet } from '../shared/model.ts'
import type { Snapshot } from '../shared/model.ts'
import { canvaAtPage, canvaEmbed, currentPage, handoutPages, isCanvaShortLink, pagesKnown } from '../shared/handouts.ts'

test('Canva links: view links become embeds; edit links and other sites are refused', () => {
  assert.deepEqual(canvaEmbed('https://www.canva.com/design/DAF1abc/Xy-9z/view?utm_content=DAF1abc&utm_source=link'),
    { url: 'https://www.canva.com/design/DAF1abc/Xy-9z/view?embed' })
  assert.deepEqual(canvaEmbed('https://canva.com/design/DAF1abc/watch'), { url: 'https://www.canva.com/design/DAF1abc/view?embed' })
  // 0.18: an edit link with its share token embeds as a view (with a warning to the DM); without a token it cannot.
  const editLink = canvaEmbed('https://www.canva.com/design/DAHbzKomDy0/J24ejZrFEp2GUUGDXbWPdw/edit?utm_content=DAHbzKomDy0&utm_source=sharebutton')
  assert.equal((editLink as { url: string }).url, 'https://www.canva.com/design/DAHbzKomDy0/J24ejZrFEp2GUUGDXbWPdw/view?embed')
  assert.match((editLink as { warning: string }).warning, /แก้ไข/)
  assert.match((canvaEmbed('https://www.canva.com/design/DAF1abc/edit') as { error: string }).error, /รหัสแชร์/)
  assert.ok('error' in canvaEmbed('https://evil.example/design/DAF1abc/view'))
  assert.ok('error' in canvaEmbed('http://www.canva.com/design/DAF1abc/view'))
  assert.ok('error' in canvaEmbed('https://www.canva.com.evil.example/design/DAF1abc/view'))
  assert.ok('error' in canvaEmbed('not a link'))
  // 0.18: canva.link short links are recognised (and only those), for the server to follow.
  assert.ok(isCanvaShortLink('https://canva.link/abc123'))
  assert.ok(!isCanvaShortLink('http://canva.link/abc123'))
  assert.ok(!isCanvaShortLink('https://canva.link.evil.example/abc'))
  assert.ok(!isCanvaShortLink('https://canva.link/a/b'))
})

test('0.24: Canva pages: the embed opens on a page, and a Canva design counts its pages', () => {
  const embed = 'https://www.canva.com/design/DAF1abc/Xy/view?embed'
  assert.equal(canvaAtPage(embed, 0), embed + '#1')
  assert.equal(canvaAtPage(embed + '#4', 2), embed + '#3')
  const slide = { id: 's', name: 'a.png' } as never
  assert.equal(handoutPages({ slides: [slide, slide] }), 2)
  assert.equal(handoutPages({ canva: embed }), 200)
  assert.equal(handoutPages({ canva: embed, canvaPages: 12, slides: [slide] }), 12)
  assert.equal(pagesKnown({ canva: embed }), false)
  assert.equal(pagesKnown({ canva: embed, canvaPages: 3 }), true)
  assert.equal(currentPage({ canva: embed, canvaPages: 3 }, { page: 9 }), 2)
  assert.equal(currentPage({ slides: [slide] }, { page: 9 }), 0)
})

test('handouts reach only their recipients, pictures included, and the DM can present one', { timeout: 30000 }, async t => {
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
  const address = server.address()
  assert(address && typeof address === 'object')
  const base = 'http://127.0.0.1:' + address.port
  t.after(async () => {
    await new Promise<void>(done => server.close(() => done()))
    await db.close()
    await rm(assets, { recursive: true, force: true })
  })
  const post = (body: object, cookie?: string) => ({
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body)
  })
  const opened = await fetch(base + '/api/rooms', post({ member: 'DM', name: 'Handouts' }))
  const dm = opened.headers.get('set-cookie')!.split(';')[0]
  const initial: Snapshot = await opened.json()
  const path = base + '/api/rooms/' + initial.id
  const seat = async (name: string) => {
    const response = await fetch(base + '/api/join', post({ invite: initial.invite, name }))
    return { cookie: response.headers.get('set-cookie')!.split(';')[0], id: ((await response.json()) as Snapshot).me.id }
  }
  const mira = await seat('Mira')
  const oren = await seat('Oren')
  const state = async (cookie: string): Promise<Snapshot> => (await fetch(path, { headers: { Cookie: cookie } })).json()
  async function command(body: object, cookie = dm, status = 200) {
    const response = await fetch(path + '/commands', post({ revision: (await state(cookie)).revision, commandId: randomUUID(), ...body }, cookie))
    const result = await response.json()
    assert.equal(response.status, status, JSON.stringify(result))
    return result
  }

  await command({ type: 'handout', title: 'Letter', text: 'Meet me at dawn' }, mira.cookie, 403)
  // 0.18: only the DM may ask the server to follow a short link, and only a canva.link one (never another host).
  const expand = (url: string, cookie: string) => fetch(path + '/canva-link', post({ url }, cookie))
  assert.equal((await expand('https://canva.link/abc123', mira.cookie)).status, 403)
  assert.equal((await expand('https://example.com/abc123', dm)).status, 400)
  assert.equal((await expand('http://127.0.0.1:1/x', dm)).status, 400)
  await command({ type: 'handout', title: 'Deck', canva: 'https://www.canva.com/design/DAF1/edit' }, dm, 400)
  const secret = await command({ type: 'handout', title: 'Secret map', text: 'The vault is under the chapel' })
  const all = await command({ type: 'handout', title: 'Town notice', canva: 'https://www.canva.com/design/DAF1abc/Xy/view' })
  // 0.19: Cutscenes are the DM's. Players get none of them until one is presented.
  assert.equal((await state(dm)).handouts!.length, 2)
  assert.equal((await state(mira.cookie)).handouts?.length ?? 0, 0)

  // The picture: only the DM uploads it; players can open it only while it is presented.
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aP9sAAAAASUVORK5CYII=', 'base64')
  const upload = (cookie: string) => fetch(path + '/handouts/' + secret.handoutId + '/image', { method: 'PUT', headers: { Cookie: cookie, 'Content-Type': 'image/png' }, body: image })
  assert.equal((await upload(mira.cookie)).status, 403)
  assert.equal((await upload(dm)).status, 204)
  const picture = (cookie: string) => fetch(path + '/handouts/' + secret.handoutId + '/image', { headers: { Cookie: cookie } })
  assert.equal((await picture(dm)).status, 200)
  assert.equal((await picture(mira.cookie)).status, 403, 'not presented yet')

  // Slides: the DM adds three pages; presenting sends the one Cutscene to every player, on page 1.
  const addSlide = (cookie: string) => fetch(path + '/handouts/' + secret.handoutId + '/slides', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'image/png' }, body: image })
  assert.equal((await addSlide(mira.cookie)).status, 403)
  const slideIds: string[] = []
  for (let page = 0; page < 3; page++) slideIds.push((await (await addSlide(dm)).json()).slideId)
  assert.deepEqual((await state(dm)).handouts!.find(item => item.id === secret.handoutId)!.slides!.map(slide => slide.id), slideIds)
  await command({ type: 'present', handoutId: secret.handoutId })
  for (const seat of [mira, oren]) {
    const view = await state(seat.cookie)
    assert.deepEqual(view.handouts!.map(item => item.title), ['Secret map'], 'only the presented Cutscene')
    assert.equal(view.presenting?.handoutId, secret.handoutId)
  }
  assert.equal((await picture(oren.cookie)).status, 200)
  const slide = (index: number, cookie: string) => fetch(path + '/handouts/' + secret.handoutId + '/slides/' + slideIds[index], { headers: { Cookie: cookie } })
  assert.equal((await slide(0, mira.cookie)).status, 200)
  assert.equal((await slide(1, mira.cookie)).status, 403, 'no peeking at the next page')
  assert.equal((await slide(2, dm)).status, 200, 'the DM sees every page')
  // The DM turns the page: players follow; the presentation keeps its start time (a closed one stays closed).
  const started = (await state(mira.cookie)).presenting!.at
  await command({ type: 'present', handoutId: secret.handoutId, page: 1 })
  assert.deepEqual([(await state(mira.cookie)).presenting!.page, (await state(mira.cookie)).presenting!.at], [1, started])
  assert.equal((await slide(1, mira.cookie)).status, 200)
  assert.equal((await slide(0, mira.cookie)).status, 403)
  await command({ type: 'present', handoutId: secret.handoutId, page: 3 }, dm, 400)
  await command({ type: 'present', handoutId: secret.handoutId, page: 1 }, mira.cookie, 403)
  // Reorder and drop a slide.
  await command({ type: 'handout', handoutId: secret.handoutId, moveSlide: slideIds[2], by: -1 })
  await command({ type: 'handout', handoutId: secret.handoutId, removeSlide: slideIds[0] })
  assert.deepEqual((await state(dm)).handouts!.find(item => item.id === secret.handoutId)!.slides!.map(item => item.id), [slideIds[2], slideIds[1]])
  await command({ type: 'present', handoutId: null })
  assert.equal((await state(mira.cookie)).presenting, undefined)
  assert.equal((await state(mira.cookie)).handouts?.length ?? 0, 0)
  assert.equal((await picture(mira.cookie)).status, 403)

  // Removing one stops presenting it; the DM's undo brings it back.
  await command({ type: 'present', handoutId: all.handoutId })
  assert.equal((await state(oren.cookie)).handouts![0].canva, 'https://www.canva.com/design/DAF1abc/Xy/view?embed')
  // 0.24: a Canva design turns pages too (players follow by the embed's #page); a page count stops the DM at the end.
  await command({ type: 'present', handoutId: all.handoutId, page: 7 })
  assert.equal((await state(oren.cookie)).presenting!.page, 7, 'no page count: any page up to the limit')
  await command({ type: 'handout', handoutId: all.handoutId, canvaPages: 5 })
  assert.equal((await state(oren.cookie)).handouts![0].canvaPages, 5)
  await command({ type: 'present', handoutId: all.handoutId, page: 5 }, dm, 400)
  await command({ type: 'present', handoutId: all.handoutId, page: 4 })
  await command({ type: 'present', handoutId: all.handoutId, page: 3 }, oren.cookie, 403)
  await command({ type: 'handout', handoutId: all.handoutId, canvaPages: 0.5 }, dm, 400)
  await command({ type: 'handout', handoutId: all.handoutId, canvaPages: null })
  assert.equal((await state(dm)).handouts!.find(item => item.id === all.handoutId)!.canvaPages, undefined)
  await command({ type: 'handout', handoutId: all.handoutId, remove: true })
  assert.equal((await state(oren.cookie)).presenting, undefined)
  assert.deepEqual((await state(dm)).handouts!.map(item => item.title), ['Secret map'])
  await command({ type: 'undo' })
  assert.deepEqual((await state(dm)).handouts!.map(item => item.title).sort(), ['Secret map', 'Town notice'])

  // 0.19 notes: a player writes one in their own bag and edits it; another player cannot touch it.
  await command({ type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Mira Hero' } }, mira.cookie)
  const hero = (await state(mira.cookie)).actors.find(actor => actor.name === 'Mira Hero')!
  await command({ type: 'inventoryAdd', actorId: hero.id, item: { name: 'Diary', description: '', note: '' } }, mira.cookie)
  const diary = (await state(mira.cookie)).actors.find(actor => actor.id === hero.id)!.inventory!.find(item => item.name === 'Diary')!
  assert.equal(diary.note, '')
  await command({ type: 'noteEdit', actorId: hero.id, itemId: diary.id, name: 'Diary, day 1', note: 'The mayor lied about the well.' }, mira.cookie)
  await command({ type: 'noteEdit', actorId: hero.id, itemId: diary.id, note: 'Mine now' }, oren.cookie, 403)
  const written = (await state(dm)).actors.find(actor => actor.id === hero.id)!.inventory!.find(item => item.id === diary.id)!
  assert.deepEqual([written.name, written.note], ['Diary, day 1', 'The mayor lied about the well.'])
  await command({ type: 'inventoryAdd', actorId: hero.id, item: { name: 'Long', description: '', note: 'x'.repeat(6001) } }, dm, 400)
  // The DM hands Mira a letter; it is an item like any other.
  await command({ type: 'inventoryAdd', actorId: hero.id, item: { name: 'Letter from the Count', description: '', note: 'Come alone.' } })
  assert.ok((await state(mira.cookie)).actors.find(actor => actor.id === hero.id)!.inventory!.some(item => item.note === 'Come alone.'))
})
