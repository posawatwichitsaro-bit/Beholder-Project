import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import type { Page, Locator } from 'playwright-core'
import { blankSheet } from '../shared/model.ts'
import type { Snapshot } from '../shared/model.ts'
import { appVersion } from '../shared/version.ts'

const base = process.env.BEHOLDER_TEST_URL
const evidence = process.env.BEHOLDER_HUD_EVIDENCE

for (const [width, height] of [[1280, 800], [1920, 1080], [390, 844]]) {
  test('combat HUD, targeting, save queue and End Turn at ' + width, { timeout: 90000, skip: !base }, async t => {
    const phone = width === 390
    const browser = await chromium.launch(process.env.BEHOLDER_BROWSER
      ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
    t.after(() => browser.close())
    const seat = async () => {
      const page = await browser.newPage({ viewport: { width, height }, hasTouch: phone, reducedMotion: 'reduce' })
      page.setDefaultTimeout(9000)
      await page.addInitScript(version => localStorage.setItem('beholder.prefs', JSON.stringify({
        tourSeen: { dm: true, player: true }, seenNews: version, dicePin: true, sound: false,
      })), appVersion)
      return page
    }
    const press = (control: Locator) => phone ? control.tap() : control.click()
    const shot = async (page: Page, name: string) => {
      if (evidence) await page.screenshot({ path: evidence + '/' + name + '-' + width + '.png' })
    }
    const dm = await seat()
    const player = await seat()
    const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'The Ashen Crown', member: 'DM' } })).json()
    const path = base + '/api/rooms/' + room.id
    const state = async (): Promise<Snapshot> => (await dm.request.get(path)).json()
    const command = async (page: Page, data: Record<string, unknown>) => {
      const reply = await page.request.post(path + '/commands', { data: { ...data, commandId: randomUUID(), revision: (await state()).revision } })
      assert.equal(reply.status(), 200, await reply.text())
    }
    await command(dm, { type: 'scene', name: 'วิหารร้าง', cell: 48, originX: 0, originY: 0 })
    const sceneId = (await state()).scenes[0].id
    assert.ok((await player.request.post(base + '/api/join', { data: { invite: room.invite, name: 'Mira', role: 'player' } })).ok())
    const x = phone ? 3 : 11
    await command(player, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Galen', hp: 32, maxHp: 40, ac: 17 } })
    const hero = (await state()).actors[0]
    await command(player, { type: 'place', sceneId, actorId: hero.id, role: 'character', x, y: 5 })
    await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Ghoul', hp: 23, maxHp: 30, ac: 19 }, x: x + 1, y: 5 })
    const foe = (await state()).actors.find(actor => actor.name === 'Ghoul')!
    await command(dm, { type: 'combat', sceneId, participants: [hero.id, foe.id] })
    if ((await state()).scenes[0].combat!.order[0].actorId !== hero.id) await command(dm, { type: 'next', sceneId })
    for (const page of [dm, player]) {
      await page.goto(base + '/room/' + room.id)
      await page.locator('.initiative-vitals').waitFor()
      await page.evaluate(() => document.fonts.ready)
      const stats = page.locator('.initiative-vitals')
      const portrait = page.locator('.initiative-entry[aria-current=step] .initiative-portrait')
      const coin = (await portrait.boundingBox())!
      assert.ok((await stats.boundingBox())!.x > coin.x + coin.width, 'stats beside the active coin')
      assert.match(await page.locator('.initiative-vitals').innerText(), /32\/40.*AC 17/)
      const menu = page.getByRole('button', { name: 'เมนูโต๊ะ', exact: true })
      if (await menu.getAttribute('aria-expanded') === 'false') await press(menu)
      await press(page.locator('.hud-rail').getByRole('button', { name: 'ตั้งค่าการแสดงผล', exact: true }))
      await page.locator('.hud-dock').waitFor()
      if (!phone && page === player) {
        const tools = (await page.locator('.board-tools').boundingBox())!
        assert.ok((await page.locator('.turn-banner').boundingBox())!.x >= tools.x + tools.width)
      }
      await shot(page, page === dm ? 'dm-settings' : 'player-settings')
      await page.keyboard.press('Escape')
      await page.locator('.hud-dock').waitFor({ state: 'hidden' })
      if (phone && await menu.getAttribute('aria-expanded') === 'true') await press(menu)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    }
    const rail = dm.getByRole('button', { name: 'เมนูโต๊ะ', exact: true })
    if (await rail.getAttribute('aria-expanded') === 'false') await press(rail)
    await press(dm.locator('.hud-rail').getByRole('button', { name: 'การต่อสู้', exact: true }))
    await dm.locator('.combat-panel').waitFor()
    const d20 = (await dm.locator('.dice-d20').boundingBox())!
    assert.ok(d20.x >= 0 && d20.x + d20.width <= width)
    await press(dm.locator('.board-tools').getByRole('button', { name: 'วัดระยะ', exact: true }))
    await press(dm.locator('.board-tools').getByRole('button', { name: 'เลือก Token', exact: true }))
    await press(dm.getByRole('button', { name: 'ปิดแผงต่อสู้', exact: true }))
    const end = player.locator('.turn-banner-end')
    assert.ok((await player.locator('.initiative-bar').boundingBox())!.height <=
      await player.locator('.turn-banner').evaluate(el => (el as HTMLElement).offsetTop))
    const toggle = player.locator('.action-bar-toggle')
    if (await toggle.getAttribute('aria-expanded') === 'false') await press(toggle)
    await press(player.locator('.action-bar').getByRole('button', { name: 'Grapple', exact: true }))
    await player.locator('.aim-hud').waitFor()
    const board = player.locator('canvas.board-canvas')
    const [cx, cy] = (await board.getAttribute('data-camera'))!.split(',').map(Number)
    const zoom = Number(await board.getAttribute('data-zoom'))
    const position = { x: cx + (x + 1.5) * 48 * zoom, y: cy + 5.5 * 48 * zoom }
    if (phone) await board.tap({ position })
    else await board.click({ position })
    await player.locator('.aim-picked li').waitFor()
    assert.doesNotMatch(await player.locator('.aim-hud').innerText(), /AC 19|23\/30|%/)
    await shot(player, 'target')
    await press(player.locator('.aim-actions .primary'))
    const card = player.locator('.action-result')
    await card.waitFor()
    await shot(player, 'result')
    const cardBox = (await card.boundingBox())!
    const endBox = (await end.boundingBox())!
    assert.ok(cardBox.y >= endBox.y + endBox.height, 'result leaves End Turn accessible')
    await press(card.getByRole('button', { name: 'ปิดการ์ดผล' }))
    await dm.locator('.damage-queue').waitFor()
    await shot(dm, 'queue')
    await press(dm.locator('.queue-item').getByRole('button', { name: /ทอย Save/ }))
    await dm.locator('.queue-item').getByRole('button', { name: /ทอย Save/ }).waitFor({ state: 'hidden' })
    if (await toggle.getAttribute('aria-expanded') === 'true') await press(toggle)
    await press(player.locator('.dice-expand'))
    await press(player.getByRole('tab', { name: 'ประวัติ', exact: true }))
    await player.locator('.dice-history li').first().waitFor()
    const menu = (await player.locator('.dice-menu').boundingBox())!
    for (const result of await player.locator('.roll-feed li:visible').all()) {
      const box = await result.boundingBox()
      if (box && box.y < menu.y + menu.height && box.y + box.height > menu.y) {
        assert.ok(box.x >= menu.x + menu.width + 8, 'floating rolls clear the open history by at least 8px')
      }
    }
    await shot(player, 'history')
    await press(player.locator('.dice-expand'))
    if (!phone) {
      await player.keyboard.press('Tab')
      await end.focus()
      assert.ok(await end.evaluate(el => el.matches(':focus-visible') && parseFloat(getComputedStyle(el).outlineWidth) >= 2))
      await player.keyboard.press('Enter')
    } else await press(end)
    await end.waitFor({ state: 'hidden' })
    const current = player.locator('.initiative-entry[aria-current=step]')
    assert.match(await current.innerText(), /Ghoul/)
    assert.doesNotMatch(await current.innerText(), /AC 19|23\/30/)
    assert.doesNotMatch(await current.getAttribute('title') ?? '', /23\/30/)
  })
}
