// The DM's offer to end a won fight. Run against your own server, never Live:
//   BEHOLDER_TEST_URL=http://127.0.0.1:<port> node --test tests/foes-down.browser.ts
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import type { Page } from 'playwright-core'
import { blankSheet } from '../shared/model.ts'
import type { Snapshot } from '../shared/model.ts'
import { appVersion } from '../shared/version.ts'

const base = process.env.BEHOLDER_TEST_URL
type Box = { x: number; y: number; width: number; height: number }
const apart = (a: Box, b: Box) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y

for (const [width, height, touch] of [[844, 390, true], [1366, 768, false]] as const) {
  test('the offer to end a won fight takes no other button\'s place at ' + width + 'x' + height, { timeout: 90000, skip: !base }, async t => {
    const browser = await chromium.launch(process.env.BEHOLDER_BROWSER
      ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
    t.after(() => browser.close())
    const seat = async () => {
      const page = await (await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, reducedMotion: 'reduce' })).newPage()
      page.setDefaultTimeout(9000)
      await page.addInitScript(version => localStorage.setItem('beholder.prefs', JSON.stringify({
        tourSeen: { dm: true, player: true }, seenNews: version, sound: false,
      })), appVersion)
      return page
    }
    const dm = await seat(), player = await seat()
    const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Won fight', member: 'DM' } })).json()
    const path = base + '/api/rooms/' + room.id
    const state = async (): Promise<Snapshot> => (await dm.request.get(path)).json()
    const fight = async () => (await state()).scenes[0].combat
    const command = async (page: Page, data: Record<string, unknown>) => {
      const reply = await page.request.post(path + '/commands', { data: { ...data, commandId: randomUUID(), revision: (await state()).revision } })
      assert.equal(reply.status(), 200, await reply.text())
    }
    await command(dm, { type: 'scene', name: 'Hall', cell: 48, originX: 0, originY: 0 })
    const sceneId = (await state()).scenes[0].id
    assert.ok((await player.request.post(base + '/api/join', { data: { invite: room.invite, name: 'Mira', role: 'player' } })).ok())
    await command(player, { type: 'place', sceneId, kind: 'pc', sheet: { ...blankSheet(), name: 'Galen' }, x: 5, y: 6 })
    for (const [index, name] of ['Orc', 'Rat', 'Lurker'].entries()) {
      await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name }, x: 7 + index, y: 6 })
    }
    const id = async (name: string) => (await state()).actors.find(actor => actor.name === name)!.id
    const [hero, orc, rat] = [await id('Galen'), await id('Orc'), await id('Rat')]
    const hp = (actorId: string, mode: 'damage' | 'heal') => command(dm, { type: 'adjustHp', sceneId, actorId, mode, amount: mode === 'heal' ? 1 : 99 })
    // The Lurker stands on the board outside the turn order: it does not hold the offer back.
    await command(dm, { type: 'combat', sceneId, participants: [hero, orc, rat] })
    await command(dm, { type: 'next', sceneId })
    for (const page of [dm, player]) { await page.goto(base + '/room/' + room.id); await page.locator('.initiative-entry').first().waitFor() }
    await dm.evaluate(() => document.fonts.ready)
    const offer = dm.locator('.initiative-won')
    const press = (at: Box) => touch ? dm.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2) : dm.mouse.click(at.x + at.width / 2, at.y + at.height / 2)
    const sent: string[] = []
    dm.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/commands')) sent.push(request.postDataJSON().type) })
    const until = async (what: string, check: () => unknown) => {
      for (let tries = 0; !await check(); tries++) { assert.ok(tries < 60, 'waited for ' + what); await dm.waitForTimeout(100) }
    }

    await hp(orc, 'damage')
    await dm.locator('.initiative-entry.turn-down').waitFor()
    assert.equal(await offer.count(), 0, 'one foe still stands')
    // Every button on the DM's screen, before the last foe falls.
    const buttons = () => dm.evaluate(() => [...document.querySelectorAll('.table button:not(.initiative-won):not(.initiative-entry)')].flatMap(button => {
      const { x, y, width, height } = button.getBoundingClientRect()
      return width && height && button.checkVisibility({ visibilityProperty: true }) ? [{ name: button.getAttribute('aria-label') ?? button.textContent ?? '', x, y, width, height }] : []
    }))
    const back = dm.getByRole('button', { name: 'ย้อนเทิร์น', exact: true })
    for (const wait of [0, 250]) {
      const before = await buttons(), place = (await back.boundingBox())!
      await hp(rat, 'damage')
      await offer.waitFor()
      if (wait) {
        // Before the press: back turn itself changes the creature in play, and with it the width of the bar.
        for (const name of ['ย้อนเทิร์น', 'ไปเทิร์นถัดไป']) {
          const old = before.find(button => button.name === name)!, now = (await dm.getByRole('button', { name, exact: true }).boundingBox())!
          assert.ok(Math.abs(now.x - old.x) <= 1 && Math.abs(now.y - old.y) <= 1, name + ' does not move')
        }
        const box = (await offer.boundingBox())!
        assert.deepEqual(before.filter(button => !apart(button, box)).map(button => button.name), [], 'the offer covers no button that was there')
        await dm.waitForTimeout(wait)
      }
      await press(place)
      await until('the press', () => sent.length)
      assert.deepEqual(sent.splice(0), ['previousTurn'], wait + ' ms after the offer, back turn is still where it was')
      assert.ok(await fight(), 'the fight goes on')
      await command(dm, { type: 'next', sceneId })
      await hp(rat, 'heal')
      await offer.waitFor({ state: 'detached' })
    }

    await hp(rat, 'damage')
    await offer.waitFor()
    assert.equal(await player.locator('.initiative-won').count(), 0, 'the offer is the DM\'s')
    // An unfolded Action Bar on the sideways phone does not lie over it.
    if (touch) await dm.getByRole('button', { name: 'เปิด Action Bar', exact: true }).tap()
    assert.ok(await offer.evaluate(button => {
      const { x, y, width, height } = button.getBoundingClientRect()
      return button.contains(document.elementFromPoint(x + width / 2, y + height / 2))
    }), 'the offer can be pressed')
    // Pressed twice on a slow line: one end.
    await dm.route('**/commands', async route => { await new Promise(resolve => setTimeout(resolve, 400)); await route.continue() })
    const place = (await offer.boundingBox())!
    await press(place); await dm.waitForTimeout(140); await press(place)
    await offer.waitFor({ state: 'detached' })
    assert.equal(await fight(), undefined)
    assert.deepEqual(sent.splice(0), ['end'])
    await dm.unroute('**/commands')
    await dm.keyboard.press('Control+z')
    await offer.waitFor()
    assert.ok(await fight(), 'undo brings the fight back')
    // Pressed once, the everyday way. (The Action Bar comes back folded with the fight.)
    sent.length = 0
    await (touch ? offer.tap() : offer.click())
    await offer.waitFor({ state: 'detached' })
    assert.equal(await fight(), undefined)
    assert.deepEqual(sent, ['end'])
  })
}
