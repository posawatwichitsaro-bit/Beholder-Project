import { appVersion } from '../shared/version.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright-core'
import type { Browser, Page } from 'playwright-core'
import { blankSheet } from '../shared/model.ts'
import { quotaFullText } from '../shared/storage.ts'
import { syntheticPdf } from './syntheticPdf.ts'
/** The board's canvas (the 3D dice add their own canvas while a roll shows). */
const boardCanvas = 'canvas.board-canvas'
import type { Snapshot } from '../shared/model.ts'

const base = process.env.BEHOLDER_TEST_URL ?? 'http://127.0.0.1:3000'
const exact = (name: string) => ({ name, exact: true })
/** Room id from a table URL: `/room/:id` (current) or `/?room=id` (links issued before the router). */
const roomIdOf = (url: string) => /\/room\/([^/?#]+)/.exec(new URL(url).pathname)?.[1] ?? new URL(url).searchParams.get('room')

/**
 * Poll an async check in the page until it is truthy. Playwright's waitForFunction
 * does not await an async predicate (the Promise itself counts as true), so waits
 * on room state fetched in the page go through here instead.
 */
async function waitInPage<A>(page: Page, check: (arg: A) => Promise<unknown>, arg: A, timeout = 10000) {
  const end = Date.now() + timeout
  for (;;) {
    if (await page.evaluate(check as never, arg as never)) return
    if (Date.now() > end) throw new Error('timed out waiting for: ' + check.toString().replace(/\s+/g, ' ').slice(0, 200))
    await page.waitForTimeout(100)
  }
}

/** 0.23: the latest roll as the dice bar announces it (on screen it only flashes by in the reveal). */
async function lastRoll(page: Page, text: string) {
  await page.waitForFunction(value => document.querySelector('.dice-bar [role=status]')?.textContent?.includes(value), text)
}

/**
 * A browser seat that has already seen the first-run tour, so the tour card
 * never sits over what a test clicks. The tour itself has its own test.
 * The dice bar starts pinned open (it tucks away by default); the 0.23 test unpins it.
 */
async function seat(browser: Browser, options?: Parameters<Browser['newPage']>[0]) {
  const page = await browser.newPage(options)
  await page.addInitScript(version => {
    try {
      const stored = JSON.parse(localStorage.getItem('beholder.prefs') ?? '{}') ?? {}
      localStorage.setItem('beholder.prefs', JSON.stringify({ ...stored, tourSeen: { dm: true, player: true }, seenNews: version, dicePin: stored.dicePin ?? true }))
    } catch { /* storage blocked: the tour shows, and Esc closes it */ }
  }, appVersion)
  return page
}

test('Ctrl+C copies a mixed selection and Ctrl+V places it in another room tab', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER
    ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 1100, height: 750 } })
  await context.addInitScript(() => localStorage.setItem('beholder.prefs', JSON.stringify({ tourSeen: { dm: true, player: true } })))
  const source = await context.newPage()
  const destination = await context.newPage()
  async function setup(name: string) {
    const created = await source.request.post(base + '/api/rooms', { data: { name, member: 'DM' } })
    assert.equal(created.status(), 201)
    const initial: Snapshot = await created.json()
    const path = base + '/api/rooms/' + initial.id
    const read = async (): Promise<Snapshot> => (await source.request.get(path)).json()
    const command = async (data: object) => {
      const response = await source.request.post(path + '/commands', {
        data: { ...data, revision: (await read()).revision, commandId: randomUUID() }
      })
      assert.equal(response.status(), 200, await response.text())
    }
    await command({ type: 'scene', name, cell: 48, originX: 0, originY: 0 })
    return { id: initial.id, sceneId: (await read()).scenes[0].id, command, read }
  }
  const from = await setup('Clipboard source')
  const to = await setup('Clipboard destination')
  await from.command({ type: 'place', sceneId: from.sceneId, x: 1, y: 1, sheet: { ...blankSheet(), name: 'Skip me' } })
  await from.command({ type: 'place', sceneId: from.sceneId, x: 2, y: 1, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Goblin' } })
  await from.command({ type: 'importObject', sceneId: from.sceneId, x: 3, y: 2, kind: 'container', name: 'Chest', items: ['Gem'] })
  await source.goto(base + '/room/' + from.id)
  await source.locator(boardCanvas).waitFor()
  const board = (await source.locator(boardCanvas).boundingBox())!
  await source.mouse.move(board.x + 74, board.y + 74)
  await source.keyboard.down('Shift')
  await source.mouse.down()
  await source.mouse.move(board.x + 217, board.y + 162, { steps: 5 })
  await source.mouse.up()
  await source.keyboard.up('Shift')
  await source.getByText('เลือก 3 ชิ้น', { exact: true }).waitFor()
  const copied = source.waitForResponse(response => response.url().endsWith('/clipboard'))
  await source.keyboard.press('Control+c')
  assert.deepEqual(await (await copied).json(), { copied: 2, skipped: 1 })
  await destination.goto(base + '/room/' + to.id)
  const next = destination.locator(boardCanvas)
  await next.waitFor()
  await next.hover({ position: { x: 245, y: 195 } })
  const pasted = destination.waitForResponse(response => response.url().endsWith('/commands') && response.request().postDataJSON()?.type === 'pasteBoard')
  await destination.keyboard.press('Control+v')
  const result = await pasted
  assert.equal(result.status(), 200, await result.text())
  await destination.getByRole('status').filter({ hasText: 'วางสำเนา Temp แล้ว' }).waitFor()
  const state = await to.read()
  const [monster] = state.scenes[0].tokens
  const [chest] = state.scenes[0].objects!
  assert.equal(state.scenes[0].tokens.length, 1)
  assert.deepEqual([monster.x, monster.y, chest.x - monster.x, chest.y - monster.y], [4, 3, 1, 1])
  assert.equal(state.actors[0].temp, true)
  assert.equal(chest.temp, true)
  assert.equal((await from.read()).scenes[0].tokens.length, 2)
})

test('sign up with a character name, rename in the room and return with a fresh session', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER
    ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser)
  const guest = await seat(browser)
  const returning = await seat(browser)
  const email = 'test-' + randomUUID() + '@example.com'
  const password = 'test-account-pass'

  await dm.goto(base)
  await dm.getByRole('button', exact('สร้างบัญชี')).click()
  await dm.getByLabel('อีเมล').fill(email.toUpperCase())
  await dm.getByLabel('รหัสผ่าน', { exact: true }).fill(password)
  await dm.getByLabel('ชื่อตัวละครที่ใช้บนโต๊ะ').fill('Mira')
  await dm.getByRole('button', exact('สมัครบัญชี')).click()
  await dm.getByText('ชื่อที่ใช้บนโต๊ะ · Mira', { exact: true }).waitFor()
  await dm.getByLabel('ชื่อห้อง').fill('Account verification')
  await dm.getByRole('button', exact('สร้างห้อง DM')).click()
  await openPanel(dm, 'ฉากและแผนที่')

  const bookmark = dm.url()
  const roomPath = base + '/api/rooms/' + roomIdOf(bookmark)
  const original = await (await dm.request.get(roomPath)).json()
  assert.equal(original.me.name, 'Mira')
  assert.equal(original.me.role, 'dm')
  assert.deepEqual(Object.keys(original.me).sort(), ['id', 'name', 'role'])

  await guest.goto(`${base}/?invite=${original.invite}&room=${original.id}`)
  await guest.getByLabel('ชื่อที่ใช้บนโต๊ะ').fill('Guest')
  await guest.getByRole('button', exact('เข้าร่วม')).click()
  await openPanel(guest, 'ฉากและแผนที่')
  await guest.getByText('2 คน · Mira, Guest', { exact: true }).waitFor()

  await openPanel(dm, 'ตั้งค่าบัญชี')
  await dm.getByLabel('ชื่อตัวละครที่ใช้บนโต๊ะ').fill('Mira Ash')
  await dm.getByRole('button', exact('บันทึกชื่อ')).click()
  await dm.getByText('บันทึกชื่อตัวละครแล้ว', { exact: true }).waitFor()
  await guest.getByText('2 คน · Mira Ash, Guest', { exact: true }).waitFor()
  await openPanel(dm, 'คลังส่วนตัว')
  await dm.getByRole('heading', exact('Mira Ash')).waitFor()

  await openPanel(dm, 'ตั้งค่าบัญชี')
  await dm.getByRole('button', exact('ออกจากระบบ')).click()
  await dm.getByRole('button', exact('เข้าสู่ระบบ')).waitFor()
  assert.equal((await dm.request.get(roomPath)).status(), 403)

  await returning.goto(bookmark)
  await returning.getByLabel('อีเมล').fill(email)
  await returning.getByLabel('รหัสผ่าน', { exact: true }).fill('wrong-password')
  await returning.getByRole('button', exact('เข้าสู่ระบบ')).click()
  await returning.getByText('อีเมลหรือรหัสผ่านไม่ถูกต้อง', { exact: true }).waitFor()
  await returning.getByLabel('รหัสผ่าน', { exact: true }).fill(password)
  await returning.getByRole('button', exact('เข้าสู่ระบบ')).click()
  await openPanel(returning, 'ฉากและแผนที่')
  const rejoined = await (await returning.request.get(roomPath)).json()
  assert.deepEqual(rejoined.me, { ...original.me, name: 'Mira Ash' })
  assert.equal(rejoined.members.length, 2)
})

test('import a supplied D&D Beyond PDF and save a playable sheet', {
  skip: !process.env.BEHOLDER_TEST_PDF, timeout: 60000
}, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER
    ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const page = await seat(browser)
  await page.goto(base)
  await page.getByLabel('ชื่อห้อง').fill('Sheet import verification')
  await page.getByLabel('ชื่อที่ใช้บนโต๊ะ').fill('DM')
  await page.getByRole('button', exact('สร้างห้อง DM')).click()
  await openPanel(page, 'ชีตในห้อง')
  await page.getByRole('button', exact('+ ตัวละคร')).click()
  await page.getByLabel('นำเข้า PDF จาก D&D Beyond').setInputFiles(process.env.BEHOLDER_TEST_PDF!)
  await page.getByText(/อ่าน .+ แล้ว ตรวจข้อมูลก่อนบันทึก/).waitFor()
  assert.equal(await page.getByLabel('HP สูงสุด', { exact: true }).inputValue(), '80')
  assert.equal(await page.getByLabel('AC', { exact: true }).inputValue(), '20')
  assert.equal(await page.getByLabel('WIS', { exact: true }).inputValue(), '18')
  const importedName = await page.getByLabel('ชื่อ', { exact: true }).inputValue()
  await page.getByText('คำนวณค่าสถานะ D&D', { exact: true }).click()
  await page.getByLabel('คำนวณ Max HP แบบค่าคงที่ตามคลาส').check()
  await page.getByLabel('คำนวณ AC จากเกราะ').check()
  await page.getByLabel('ใช้ค่าเกราะสำเร็จรูป').selectOption('Plate')
  await page.getByLabel('ถือโล่ +2').check()
  assert.equal(await page.getByLabel('AC', { exact: true }).inputValue(), '20')
  assert.equal(await page.getByLabel('HP สูงสุด', { exact: true }).inputValue(), '80')
  await page.getByRole('button', exact('บันทึกชีต')).click()
  await page.getByRole('button', exact(importedName)).click()
  await page.getByRole('button', exact('Investigation check')).click()
  await page.getByText(/Investigation check/).first().waitFor()
})

test('a new player builds a character step by step and rolls from the sheet', { timeout: 45000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER
    ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const page = await seat(browser, { viewport: { width: 1280, height: 850 } })
  page.setDefaultTimeout(10000)
  const opened = await page.request.post(base + '/api/rooms', { data: { name: 'Wizard test', member: 'DM' } })
  const room: Snapshot = await opened.json()
  const path = base + '/api/rooms/' + room.id
  assert.equal((await page.request.post(path + '/commands', { data: {
    type: 'scene', name: 'Hall', cell: 48, originX: 0, originY: 0, commandId: randomUUID(), revision: room.revision
  } })).status(), 200)
  await page.goto(base + '/room/' + room.id)
  await openPanel(page, 'ชีตในห้อง')
  await page.getByRole('button', exact('+ ตัวละคร')).click()
  const wizard = page.getByRole('dialog', { name: 'สร้างตัวละคร' })
  await wizard.getByLabel('ชื่อตัวละคร').fill('Lyra')
  await wizard.getByRole('button', exact('ถัดไป')).click()
  // Species and background are optional; skipping them keeps the class's plain numbers.
  await wizard.getByRole('radiogroup', exact('Background')).waitFor()
  await wizard.getByRole('button', exact('ถัดไป')).click()
  await wizard.getByRole('radio', { name: /^Wizard/ }).click()
  await wizard.getByLabel('เลเวล').fill('3')
  await wizard.getByRole('button', exact('ถัดไป')).click()
  await wizard.getByRole('button', exact('ถัดไป')).click()
  await wizard.getByLabel('ชุดเกราะ').selectOption('Unarmored')
  await wizard.getByLabel(/^Longsword/).uncheck()
  await wizard.getByLabel(/^Quarterstaff/).check()
  await wizard.getByRole('button', exact('ถัดไป')).click()
  await wizard.getByText('Wizard 3', { exact: true }).waitFor()
  await wizard.getByRole('button', exact('สร้างตัวละคร')).click()
  await wizard.waitFor({ state: 'hidden' })
  const lyra = (await (await page.request.get(path)).json() as Snapshot).actors.find(actor => actor.name === 'Lyra')!
  assert.deepEqual([lyra.maxHp, lyra.hp, lyra.ac, lyra.attack, lyra.damage, lyra.spellDC], [20, 20, 11, 1, '1d6-1', 12])
  assert.ok(lyra.calculations?.hp, 'the D&D calculator stays on for later edits')

  // The sheet opens on its overview; clicking a score rolls it, and results stack under the sheet.
  await page.getByRole('button', exact('Lyra')).click()
  const sheet = page.getByRole('article', { name: 'ชีต Lyra' })
  await sheet.getByText('20/20', { exact: true }).waitFor()
  await sheet.getByRole('button', exact('Advantage')).click()
  // The dice reveal is brief: start watching for it before the roll, or a quick one can come and go first.
  const revealed = page.locator('.dice-reveal').waitFor({ state: 'attached' })
  await sheet.getByRole('button', exact('INT check')).click()
  // The result shows in the table's dice tray; the sheet stays open instead of being squeezed by the dice panel.
  // 0.23: the roll flashes by in the reveal; the bar announces it.
  await lastRoll(page, 'INT check')
  assert.equal(await page.getByRole('region', exact('ลูกเต๋า')).count(), 0)
  await sheet.getByRole('tab', exact('Actions')).click()
  await sheet.getByRole('button', exact('Damage การโจมตีหลัก')).waitFor()

  // Every new roll gets a short dice animation; the Adventure Log keeps chat and rolls in one timeline.
  await revealed
  await openPanel(page, 'บันทึกการผจญภัย')
  const log = page.getByRole('region', exact('บันทึกการผจญภัย')).locator('.adventure-log-list')
  await log.getByText(/INT check/).waitFor()
  await page.getByLabel('ข้อความถึงโต๊ะ').fill('ตามมาทางนี้')
  await page.getByRole('button', exact('ส่ง')).click()
  await log.getByText('ตามมาทางนี้').waitFor()
  await page.getByLabel('ข้อความถึงโต๊ะ').fill('/r 1d4')
  await page.getByRole('button', exact('ส่ง')).click()
  await log.locator('.log-roll').filter({ hasText: '1d4' }).waitFor()
  // The roll can reach the log a moment before the field clears (0.18: was a flaky one-shot check).
  await page.waitForFunction(() => (document.querySelector('[aria-label="ข้อความถึงโต๊ะ"]') as HTMLInputElement | null)?.value === '')
})

test('a player ends their own turn; timed conditions and spell slots are tracked on the sheet', { timeout: 45000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER
    ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1280, height: 850 } })
  const player = await seat(browser, { viewport: { width: 1280, height: 850 } })
  dm.setDefaultTimeout(10000)
  player.setDefaultTimeout(10000)
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Turn test', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  async function command(page: Page, body: Record<string, unknown>) {
    const state: Snapshot = await (await page.request.get(path)).json()
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: state.revision } })
    assert.equal(response.status(), 200, await response.text())
    return (await page.request.get(path)).json() as Promise<Snapshot>
  }
  const withScene = await command(dm, { type: 'scene', name: 'Arena', cell: 48, originX: 0, originY: 0 })
  const sceneId = withScene.scenes[0].id
  assert.equal((await player.request.post(base + '/api/join', { data: { invite: room.invite, name: 'Mira', role: 'player' } })).status(), 200)
  const withSheet = await command(player, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Lyra', slots: 'L1 2/2' } })
  const lyra = withSheet.actors.find(actor => actor.name === 'Lyra')!
  await command(player, { type: 'place', sceneId, actorId: lyra.id, role: 'character', x: 2, y: 2 })
  await command(dm, { type: 'combat', sceneId, participants: [lyra.id] })
  await dm.goto(base + '/room/' + room.id)
  await player.goto(base + '/room/' + room.id)

  // The combat HUD: turn order across the top, and the player is told it is their turn.
  await player.getByRole('complementary', { name: 'Turn Initiative' }).getByText('รอบ 1', { exact: true }).waitFor()
  const banner = player.getByRole('status').filter({ hasText: 'ถึงเทิร์นของคุณ, Lyra' })
  await banner.waitFor()

  // A condition for one round, picked from the SRD list on the sheet.
  await openPanel(player, 'ชีตในห้อง')
  await player.getByRole('button', exact('Lyra')).click()
  const sheet = player.getByRole('article', { name: 'ชีต Lyra' })
  await sheet.getByRole('button', { name: 'Condition' }).click()
  await sheet.getByLabel('นาน (รอบ)').fill('1')
  await sheet.getByRole('button', { name: /^Prone/ }).click()
  await sheet.locator('.condition-chip').filter({ hasText: 'Prone' }).waitFor()

  // Spell slots are pips: spend one, the count follows.
  await sheet.getByRole('tab', exact('Spells')).click()
  await sheet.getByRole('button', exact('ช่องเวทระดับ 1 ที่ 2 (ยังใช้ได้)')).click()
  await sheet.getByText('1/2', { exact: true }).waitFor()
  assert.equal((await (await player.request.get(path)).json() as Snapshot).actors[0].slots, 'L1 1/2')

  // Ending the turn starts round 2, which wears off the one-round condition.
  await banner.getByRole('button', exact('จบเทิร์น')).click()
  await player.getByRole('complementary', { name: 'Turn Initiative' }).getByText('รอบ 2', { exact: true }).waitFor()
  await sheet.getByRole('tab', exact('ภาพรวม')).click()
  await sheet.locator('.condition-chip').filter({ hasText: 'Prone' }).waitFor({ state: 'detached' })
  const finished = await (await dm.request.get(path)).json() as Snapshot
  assert.ok(finished.log!.some(entry => entry.text === 'Lyra พ้นจาก Prone'))
  await dm.getByRole('complementary', { name: 'Turn Initiative' }).getByText('รอบ 2', { exact: true }).waitFor()
})

test('manage scenes and reuse an account Object in another room', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER
    ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const page = await seat(browser, { viewport: { width: 1280, height: 850 } })
  page.setDefaultTimeout(10000)
  await page.goto(base)
  const account = await page.request.post(base + '/api/account/session', { data: {
    mode: 'register', email: randomUUID() + '@example.com', password: 'scene-library-test', name: 'Scene DM'
  } })
  assert.equal(account.status(), 201)
  await page.reload()

  async function openRoom(name: string, scene: string) {
    await startTable(page, name)
    await openPanel(page, 'ฉากและแผนที่')
    await createScene(page, scene)
    return base + '/api/rooms/' + roomIdOf(page.url())
  }
  async function placeTent() {
    await page.getByRole('button', exact('วางในฉาก')).click()
    await page.getByText('คลิกช่องเพื่อวาง Camp Tent', { exact: true }).waitFor()
    await page.locator(boardCanvas).click({ position: { x: 180, y: 135 } })
    await page.getByText('คลิกช่องเพื่อวาง Camp Tent', { exact: true }).waitFor({ state: 'hidden' })
  }

  const firstRoom = await openRoom('First campsite', 'Camp')
  await openPanel(page, 'คลังส่วนตัว')
  await page.locator('.personal-library').getByRole('button', exact('Object')).click()
  await page.getByRole('button', exact('+ Object')).click()
  await page.getByLabel('ชื่อ Object').fill('Camp Tent')
  await page.getByLabel('กว้าง (ช่อง)').fill('2')
  await page.getByRole('button', exact('บันทึก Object')).click()
  await page.getByRole('heading', exact('Camp Tent')).waitFor()
  await placeTent()
  const initial = await (await page.request.get(firstRoom)).json()
  const tent = initial.scenes[0].objects[0]

  await openPanel(page, 'ฉากและแผนที่')
  await page.getByRole('button', exact('คัดลอกฉาก')).click()
  await page.getByLabel('ชื่อฉากสำเนา').fill('Camp Copy')
  await page.getByRole('button', exact('สร้างสำเนา')).click()
  await page.getByRole('heading', exact('Camp Copy')).waitFor()
  await page.getByRole('button', exact('ย้ายฉาก Camp Copy ขึ้น')).click()
  await page.locator('.scene-row').first().getByText('Camp Copy', { exact: true }).waitFor()
  await page.locator('.scene-item').getByText('Camp', { exact: true }).click()
  await page.getByRole('button', exact('ลบฉาก')).click()
  await page.getByRole('button', exact('ยืนยันลบฉาก')).click()
  await page.getByRole('heading', exact('Camp Copy')).waitFor()
  const modified = await (await page.request.get(firstRoom)).json()
  assert.equal(modified.scenes.length, 1)
  assert.equal(modified.activeSceneId, modified.scenes[0].id)
  assert.notEqual(modified.scenes[0].objects[0].id, tent.id)

  await page.goto(base)
  const secondRoom = await openRoom('Second campsite', 'Forest')
  await openPanel(page, 'คลังส่วนตัว')
  await page.locator('.personal-library').getByRole('button', exact('Object')).click()
  await placeTent()
  const reused = (await (await page.request.get(secondRoom)).json()).scenes[0].objects[0]
  assert.equal(reused.name, tent.name)
  assert.equal(reused.width, 2)
  assert.notEqual(reused.id, tent.id)

  await openPanel(page, 'คลังส่วนตัว')
  await page.getByRole('button', exact('ลบ')).click()
  await page.getByRole('button', exact('ยืนยันลบ Object')).click()
  await page.getByText('ยังไม่มี Object ในคลัง', { exact: true }).waitFor()
  const placed = (await (await page.request.get(secondRoom)).json()).scenes[0].objects[0]
  assert.deepEqual(placed, reused)
})

test('DM reorders scene cards, lines the grid up on the map and tidies up in the management screen', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER
    ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const page = await seat(browser, { viewport: { width: 1280, height: 850 } })
  page.setDefaultTimeout(10000)
  await page.goto(base)
  const account = await page.request.post(base + '/api/account/session', { data: {
    mode: 'register', email: randomUUID() + '@example.com', password: 'back-office-test', name: 'Office DM'
  } })
  assert.equal(account.status(), 201)
  await page.reload()
  await startTable(page, 'Back office')
  await openPanel(page, 'ฉากและแผนที่')
  for (const name of ['Gate', 'Hall', 'Vault']) await createScene(page, name)
  const roomUrl = base + '/api/rooms/' + roomIdOf(page.url())
  const room = async (): Promise<Snapshot> => (await page.request.get(roomUrl)).json()

  // Drag the last card onto the first to reorder.
  const card = (name: string) => page.locator('.scene-row').filter({ has: page.locator('.scene-name', { hasText: new RegExp('^' + name + '$') }) })
  await card('Vault').dragTo(card('Gate'))
  await page.locator('.scene-row').first().locator('.scene-name', { hasText: 'Vault' }).waitFor()
  assert.deepEqual((await room()).scenes.map(scene => scene.name), ['Vault', 'Gate', 'Hall'])
  await card('Hall').getByRole('button', exact('เปิดฉาก Hall ให้ผู้เล่น')).click()
  await card('Hall').locator('.scene-badge.live').waitFor()

  // Calibrate the grid by drawing a box over the map.
  await card('Hall').locator('.scene-item').click()
  assert.ok(await page.getByRole('button', exact('ปรับ Grid บนภาพ')).isDisabled(), 'calibration needs a map')
  const upload = page.waitForResponse(response => response.request().method() === 'PUT' && new URL(response.url()).pathname.endsWith('/map'))
  await page.getByLabel('อัปโหลดแผนที่').setInputFiles({
    name: 'hall.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aP9sAAAAASUVORK5CYII=', 'base64')
  })
  await confirmImageScale(page)
  assert.equal((await upload).status(), 204)
  // The panel folds away after an upload so the new map is in view, and lining the grid up comes next; it can be skipped.
  await page.locator('.scene-panel').waitFor({ state: 'detached' })
  const calibrator = page.getByRole('region', exact('ปรับ Grid บนภาพ'))
  await calibrator.getByRole('button', exact('ข้าม')).click()
  await calibrator.waitFor({ state: 'detached' })
  await openPanel(page, 'ฉากและแผนที่')
  await page.getByRole('button', exact('ปรับ Grid บนภาพ')).click()
  await calibrator.waitFor()
  const box = (await page.locator(boardCanvas).boundingBox())!
  await page.mouse.move(box.x + 500, box.y + 300)
  await page.mouse.down()
  await page.mouse.move(box.x + 580, box.y + 340, { steps: 4 })
  await page.mouse.move(box.x + 660, box.y + 380, { steps: 4 })
  await page.mouse.up()
  await calibrator.getByLabel('กรอบครอบกี่ช่อง (แนวนอน)').fill('2')
  await calibrator.getByRole('button', exact('เพิ่ม ขนาดช่อง (px)')).click()
  const cell = Number(await calibrator.locator('.grid-stepper').first().locator('b').textContent())
  assert.ok(cell > 12 && cell !== 56, 'the drawn box sets the cell size')
  await calibrator.getByRole('button', exact('บันทึก Grid')).click()
  await calibrator.waitFor({ state: 'detached' })
  assert.equal((await room()).scenes.find(scene => scene.name === 'Hall')!.cell, cell)

  // The management screen lists tokens, items and scenes across the whole table.
  assert.equal((await page.request.post(roomUrl + '/commands', { data: { type: 'demoEncounter', commandId: randomUUID(), revision: (await room()).revision } })).status(), 200)
  await page.getByRole('button', exact('ห้องเก็บของ DM')).click()
  const manage = page.getByRole('dialog', exact('ห้องเก็บของ DM'))
  await manage.getByRole('row').filter({ hasText: 'ยามด่าน' }).waitFor()
  const tokensBefore = (await room()).scenes.find(scene => scene.name === 'ด่านร้างริมทาง')!.tokens.length
  await manage.getByLabel('เลือก ลูกสมุน 1 ใน ด่านร้างริมทาง').check()
  await manage.getByLabel('เลือก ลูกสมุน 2 ใน ด่านร้างริมทาง').check()
  await manage.getByRole('button', exact('นำออกจากฉาก')).first().click()
  await manage.getByRole('toolbar', exact('คำสั่งกับรายการที่เลือก')).waitFor({ state: 'detached' })
  await manage.getByRole('row').filter({ hasText: /ลูกสมุน [12]/ }).first().waitFor({ state: 'detached' })
  assert.equal((await room()).scenes.find(scene => scene.name === 'ด่านร้างริมทาง')!.tokens.length, tokensBefore - 2)

  await manage.getByRole('button', { name: /Item และ Loot/ }).click()
  await manage.getByRole('button', exact('ในกล่อง')).click()
  await manage.getByRole('row').filter({ hasText: 'ยารักษา' }).waitFor()
  assert.equal(await manage.getByRole('row').filter({ hasText: 'เหรียญทองแดง' }).count(), 0, 'the filter hides loot carried by monsters')

  await manage.getByRole('button', { name: /ฉากในเรื่อง/ }).click()
  await manage.getByRole('row').filter({ hasText: 'Gate' }).click()
  await manage.getByRole('button', exact('เปิดให้ผู้เล่น')).click()
  await manage.getByRole('row').filter({ hasText: 'Gate' }).getByText('ผู้เล่นเห็นอยู่').waitFor()
  const opened = await room()
  assert.equal(opened.scenes.find(scene => scene.id === opened.activeSceneId)?.name, 'Gate')
  await page.keyboard.press('Escape')
  await manage.waitFor({ state: 'detached' })
  await page.keyboard.press('m')
  await manage.waitFor()
  await manage.getByRole('button', exact('ปิดห้องเก็บของ')).click()
  await manage.waitFor({ state: 'detached' })
})

test('first visit shows the role tour once; display settings stay on this device', { timeout: 45000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER
    ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } })
  page.setDefaultTimeout(10000)
  await page.goto(base)
  await page.getByLabel('ชื่อห้อง').fill('Tour table')
  await page.getByLabel('ชื่อที่ใช้บนโต๊ะ').fill('New DM')
  await page.getByRole('button', exact('สร้างห้อง DM')).click()

  const tour = page.getByRole('dialog', exact('ยินดีต้อนรับสู่โต๊ะของคุณ'))
  await tour.waitFor()
  await page.getByRole('button', exact('ถัดไป')).click()
  await page.getByRole('heading', exact('เริ่มจากฉาก')).waitFor()
  // The spotlight glides to the step target, then surrounds it.
  await page.waitForFunction(() => {
    const spot = document.querySelector('.tour-spot')?.getBoundingClientRect()
    const target = document.querySelector('#hud-rail button[aria-label="ฉากและแผนที่"]')?.getBoundingClientRect()
    return Boolean(spot && target && spot.left <= target.left && spot.right >= target.right && spot.top <= target.top && spot.bottom >= target.bottom)
  })
  await page.getByRole('button', exact('ก่อนหน้า')).click()
  await page.getByRole('heading', exact('ยินดีต้อนรับสู่โต๊ะของคุณ')).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.tour').waitFor({ state: 'detached' })
  // The empty board says what to do next; the sample encounter itself now comes from the API.
  await page.getByText('สร้างฉากเพื่อเริ่มจัดกระดาน', { exact: true }).waitFor()
  const tourRoom = base + '/api/rooms/' + roomIdOf(page.url())
  const revision = ((await (await page.request.get(tourRoom)).json()) as Snapshot).revision
  assert.equal((await page.request.post(tourRoom + '/commands', { data: { type: 'demoEncounter', commandId: randomUUID(), revision } })).status(), 200)
  await page.getByRole('heading', exact('ด่านร้างริมทาง')).waitFor()

  await openPanel(page, 'ตั้งค่าการแสดงผล')
  await page.getByRole('button', exact('110%')).click()
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize), '17.6px')
  await page.getByRole('checkbox', { name: /^ลดแอนิเมชัน/ }).check()
  assert.equal(await page.evaluate(() => document.documentElement.dataset.motion), 'reduce')
  await page.getByLabel('แสดงเส้น Grid บนกระดาน').uncheck()
  assert.equal(await page.getByRole('button', exact('แสดง Grid')).getAttribute('aria-pressed'), 'false')

  await page.reload()
  await page.getByRole('heading', exact('ด่านร้างริมทาง')).waitFor()
  assert.equal(await page.locator('.tour').count(), 0, 'the tour does not come back after it was closed')
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize), '17.6px')
  assert.equal(await page.getByRole('button', exact('แสดง Grid')).getAttribute('aria-pressed'), 'false')
  await page.keyboard.press('g')
  assert.equal(await page.getByRole('button', exact('แสดง Grid')).getAttribute('aria-pressed'), 'true')

  await openPanel(page, 'ตั้งค่าการแสดงผล')
  await page.getByRole('button', exact('เริ่มทัวร์แนะนำอีกครั้ง')).click()
  await page.getByRole('heading', exact('ยินดีต้อนรับสู่โต๊ะของคุณ')).waitFor()
  for (let step = 0; step < 7; step++) await page.getByRole('button', exact('ถัดไป')).click()
  await page.getByRole('button', exact('เริ่มเล่น')).click()
  await page.locator('.tour').waitFor({ state: 'detached' })
})

test('a player takes gear from the SRD item catalog, wields the weapon and wears the armor', { timeout: 45000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const page = await seat(browser, { viewport: { width: 1280, height: 850 } })
  page.setDefaultTimeout(10000)
  const opened = await page.request.post(base + '/api/rooms', { data: { name: 'Armory test', member: 'DM' } })
  const room: Snapshot = await opened.json()
  const path = base + '/api/rooms/' + room.id
  const hero = { ...blankSheet(), name: 'Vex', abilities: { STR: 10, DEX: 16, CON: 12, INT: 10, WIS: 10, CHA: 10 }, proficiency: 2, ac: 10 }
  assert.equal((await page.request.post(path + '/commands', { data: { type: 'sheet', kind: 'pc', sheet: hero, commandId: randomUUID(), revision: room.revision } })).status(), 200)
  const actorOf = async () => ((await (await page.request.get(path)).json()) as Snapshot).actors.find(actor => actor.name === 'Vex')!
  await page.goto(base + '/room/' + room.id)
  await openPanel(page, 'ชีตในห้อง')
  await page.getByRole('button', exact('Vex')).click()
  const sheet = page.getByRole('article', { name: 'ชีต Vex' })
  await sheet.getByRole('tab', exact('Inventory')).click()

  const catalog = sheet.getByRole('region', exact('คลังไอเทม SRD'))
  for (const [search, name] of [['rapier', 'Rapier'], ['leather', 'Leather Armor'], ['healing', 'Potions of Healing']] as const) {
    await sheet.getByRole('button', exact('เลือกจากคลัง SRD')).click()
    await catalog.getByLabel('ค้นหาไอเทม').fill(search)
    await catalog.getByRole('button', { name: new RegExp('^' + name) }).click()
    if (name === 'Potions of Healing') {
      await catalog.getByLabel('รุ่น').selectOption('Potion of Healing (greater)')
      await catalog.getByLabel('จำนวน').fill('2')
    }
    await catalog.getByRole('button', exact('เพิ่มลง Inventory')).click()
    await catalog.getByRole('button', exact('ปิดคลัง')).click()
  }
  await sheet.getByText('Inventory (3)', { exact: true }).waitFor()
  await sheet.getByText('Uncommon', { exact: true }).waitFor()

  await sheet.getByRole('button', exact('ใช้เป็นการโจมตี')).click()
  await sheet.getByRole('button', exact('อยู่ในการโจมตีแล้ว')).waitFor()
  await sheet.getByRole('button', exact('สวมใส่')).click()
  await waitInPage(page, async url => (await (await fetch(url)).json()).actors[0].ac === 14, path)
  const vex = await actorOf()
  assert.deepEqual(vex.attacks?.[0] && { ...vex.attacks[0], notes: undefined }, { name: 'Rapier', bonus: 5, damage: '1d8+3', damageKind: 'piercing', notes: undefined,
    // 0.29: the traits the combat add-ons read.
    ability: 'DEX', light: false, finesse: true, ranged: false })
  assert.equal(vex.ac, 11 + 3, 'Leather Armor: 11 + Dex')
  const potion = vex.inventory!.find(item => item.ref === 'srd-5.2.1:magic:potions-of-healing')!
  assert.deepEqual([potion.name, potion.quantity, potion.rarity], ['Potion of Healing (greater)', 2, 'Uncommon'])
})

test('a dwarf soldier is built with Point Buy and a background, then levels up with a checklist', { timeout: 45000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const page = await seat(browser, { viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(10000)
  const opened = await page.request.post(base + '/api/rooms', { data: { name: 'Origins test', member: 'DM' } })
  const room: Snapshot = await opened.json()
  const path = base + '/api/rooms/' + room.id
  await page.goto(base + '/room/' + room.id)
  await openPanel(page, 'ชีตในห้อง')
  await page.getByRole('button', exact('+ ตัวละคร')).click()
  const wizard = page.getByRole('dialog', { name: 'สร้างตัวละคร' })
  await wizard.getByLabel('ชื่อตัวละคร').fill('Bram')
  await wizard.getByRole('button', exact('ถัดไป')).click()
  await wizard.getByRole('radio', { name: /^Dwarf/ }).click()
  await wizard.getByText(/Dwarven Toughness/).waitFor()
  await wizard.getByRole('radio', { name: /^Soldier/ }).click()
  await wizard.getByRole('button', exact('ถัดไป')).click()
  await wizard.getByRole('radio', { name: /^Fighter/ }).click()
  await wizard.getByLabel('เลเวล').fill('3')
  await wizard.getByRole('button', exact('ถัดไป')).click()

  await wizard.getByRole('radio', exact('Point Buy')).click()
  await wizard.getByText(/ใช้ไป 27 \/ 27/).waitFor()
  await wizard.getByLabel(/^INT/).fill('10')
  await wizard.getByText(/เกินงบ/).waitFor()
  assert.equal(await wizard.getByRole('button', exact('ถัดไป')).isDisabled(), true, 'over budget cannot continue')
  await wizard.getByLabel(/^INT/).fill('8')
  await wizard.getByRole('button', exact('ถัดไป')).click()
  await wizard.getByRole('button', exact('ถัดไป')).click()
  await wizard.getByText(/Dwarf · Soldier · Fighter 3/).waitFor()
  await wizard.getByRole('button', exact('สร้างตัวละคร')).click()
  await wizard.waitFor({ state: 'hidden' })
  const bram = ((await (await page.request.get(path)).json()) as Snapshot).actors.find(actor => actor.name === 'Bram')!
  assert.deepEqual([bram.abilities.STR, bram.abilities.CON, bram.speed, bram.size], [17, 15, 30, 'Medium'])
  assert.equal(bram.maxHp, 12 + 2 * 8 + 3, 'Fighter 3 with CON +2 and Dwarven Toughness')
  assert.deepEqual(Object.keys(bram.skillChecks ?? {}), ['Athletics', 'Intimidation'])

  await page.getByRole('button', exact('Bram')).click()
  const sheet = page.getByRole('article', { name: 'ชีต Bram' })
  await sheet.getByRole('button', exact('เลเวลอัป')).click()
  const levelling = page.getByRole('dialog', { name: 'เลเวลอัป · Bram' })
  // Fighter 4 offers an Ability Score Improvement or a feat; pick +2 CON.
  await levelling.getByText('Ability Score Improvement หรือ Feat', { exact: true }).waitFor()
  await levelling.getByLabel('Feat หรือ ASI').selectOption('Ability Score Improvement')
  await levelling.getByLabel('ค่าแรกที่เพิ่ม').selectOption('CON')
  await levelling.getByRole('button', exact('ยืนยันเลเวลอัป')).click()
  await levelling.waitFor({ state: 'hidden' })
  const levelled = ((await (await page.request.get(path)).json()) as Snapshot).actors.find(actor => actor.name === 'Bram')!
  assert.equal(levelled.abilities.CON, bram.abilities.CON + 2)
  assert.deepEqual(levelled.feats, ['Ability Score Improvement'])
  // CON 15 → 17 (+2 → +3) adds one HP to each earlier level too: the new level (6 + 3 + Dwarf 1) plus 3.
  assert.deepEqual([levelled.classLevel, levelled.maxHp], ['Fighter 4', bram.maxHp + 6 + 3 + 1 + 3])
})

test('a character spends a Hit Die, uses a class resource and takes a Long Rest', { timeout: 45000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const page = await seat(browser, { viewport: { width: 1280, height: 850 } })
  page.setDefaultTimeout(10000)
  const opened = await page.request.post(base + '/api/rooms', { data: { name: 'Rest test', member: 'DM' } })
  const room: Snapshot = await opened.json()
  const path = base + '/api/rooms/' + room.id
  const hero = { ...blankSheet(), name: 'Kael', classLevel: 'Fighter 3', hp: 10, maxHp: 30, abilities: { STR: 16, DEX: 12, CON: 14, INT: 10, WIS: 10, CHA: 10 } }
  assert.equal((await page.request.post(path + '/commands', { data: { type: 'sheet', kind: 'pc', sheet: hero, commandId: randomUUID(), revision: room.revision } })).status(), 200)
  const kael = async () => ((await (await page.request.get(path)).json()) as Snapshot).actors.find(actor => actor.name === 'Kael')!
  await page.goto(base + '/room/' + room.id)
  await openPanel(page, 'ชีตในห้อง')
  await page.getByRole('button', exact('Kael')).click()
  const sheet = page.getByRole('article', { name: 'ชีต Kael' })
  await sheet.getByRole('tab', exact('Rest')).click()

  await sheet.getByRole('button', { name: /^เพิ่มทรัพยากรตามคลาส/ }).click()
  await sheet.getByRole('button', exact('Second Wind ที่ 1 (ยังใช้ได้)')).click()
  await sheet.getByRole('button', exact('Second Wind ที่ 2 (ใช้แล้ว)')).waitFor()
  await sheet.getByRole('button', exact('Action Surge ที่ 1 (ยังใช้ได้)')).click()
  await sheet.getByRole('button', exact('Action Surge ที่ 1 (ใช้แล้ว)')).waitFor()
  await sheet.getByRole('button', exact('ใช้ Hit Die d10')).click()
  await sheet.getByText('2/3', { exact: true }).waitFor()
  const rested = await kael()
  assert.ok(rested.hp > 10, 'a Hit Die heals')
  assert.deepEqual(rested.resources?.map(entry => [entry.name, entry.used]), [['Second Wind', 1], ['Action Surge', 1]])

  await sheet.getByRole('button', exact('พักสั้น (Short Rest)')).click()
  await sheet.getByRole('button', exact('Action Surge ที่ 1 (ยังใช้ได้)')).waitFor()
  await sheet.getByRole('button', exact('พักยาว (Long Rest)')).click()
  await sheet.getByText('3/3', { exact: true }).waitFor()
  const after = await kael()
  assert.deepEqual([after.hp, after.hitDiceSpent, after.resources?.map(entry => entry.used)], [30, {}, [0, 0]])
  await waitInPage(page, async url => (await (await fetch(url)).json()).rolls.some((roll: { label: string }) => /Hit Die · Kael/.test(roll.label)), path)
})

test('the DM opens token conditions from the board, sets Poisoned and steps Exhaustion', { timeout: 45000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const page = await seat(browser, { viewport: { width: 1280, height: 850 } })
  page.setDefaultTimeout(10000)
  const opened = await page.request.post(base + '/api/rooms', { data: { name: 'Condition test', member: 'DM' } })
  const room: Snapshot = await opened.json()
  const path = base + '/api/rooms/' + room.id
  const command = async (body: Record<string, unknown>) => {
    const revision = ((await (await page.request.get(path)).json()) as Snapshot).revision
    assert.equal((await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision } })).status(), 200)
  }
  await command({ type: 'scene', name: 'Cave', cell: 48, originX: 0, originY: 0 })
  await command({ type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Mira' } })
  await page.goto(base + '/room/' + room.id)
  await openPanel(page, 'ชีตในห้อง')
  await page.getByRole('button', exact('วาง Mira')).click()
  await page.locator(boardCanvas).click({ position: { x: 210, y: 160 } })
  await waitInPage(page, async url => (await (await fetch(url)).json()).scenes[0].tokens.length === 1, path)

  await page.locator(boardCanvas).click({ position: { x: 210, y: 160 }, button: 'right' })
  await page.locator('.context-popover').getByRole('button', exact('Condition')).click()
  const panel = page.getByRole('dialog', exact('Condition · Mira'))
  await panel.getByText('ไม่มี Condition', { exact: true }).waitFor()
  await panel.getByRole('button', exact('Condition')).click()
  await panel.getByRole('button', { name: /^Poisoned/ }).click()
  await panel.locator('.condition-chip').filter({ hasText: 'Poisoned' }).waitFor()
  await panel.getByRole('button', { name: /^Exhaustion/ }).click()
  await panel.locator('.condition-chip').filter({ hasText: 'Exhaustion 1' }).waitFor()
  await panel.getByRole('button', exact('เพิ่มระดับ Exhaustion')).click()
  await panel.locator('.condition-chip').filter({ hasText: 'Exhaustion 2' }).waitFor()
  await panel.getByText('-4 D20 Tests · -10 ft. Speed', { exact: true }).waitFor()
  const mira = ((await (await page.request.get(path)).json()) as Snapshot).actors.find(actor => actor.name === 'Mira')!
  assert.equal(mira.conditions, 'Poisoned, Exhaustion 2')

  // The most limiting condition is listed first, with what it does.
  await panel.locator('.condition-details li').first().getByText(/^Poisoned/).waitFor()
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'detached' })
})

test('Hold Person from the board: a repeat save comes due at the end of the target turn, and damage asks for Concentration', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const page = await seat(browser, { viewport: { width: 1280, height: 850 } })
  page.setDefaultTimeout(10000)
  const opened = await page.request.post(base + '/api/rooms', { data: { name: 'Effects test', member: 'DM' } })
  const room: Snapshot = await opened.json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => (await (await page.request.get(path)).json()) as Snapshot
  const command = async (body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state()).revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  await command({ type: 'scene', name: 'Crypt', cell: 48, originX: 0, originY: 0 })
  await command({ type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Kael', hp: 30, maxHp: 30 } })
  await command({ type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Lyra', hp: 30, maxHp: 30 } })
  await page.goto(base + '/room/' + room.id)
  for (const [name, x] of [['Kael', 210], ['Lyra', 330]] as const) {
    await openPanel(page, 'ชีตในห้อง')
    await page.getByRole('button', exact('วาง ' + name)).click()
    await page.locator(boardCanvas).click({ position: { x, y: 160 } })
    await waitInPage(page, async ([url, count]) => (await (await fetch(url)).json()).scenes[0].tokens.length === count, [path, name === 'Kael' ? 1 : 2] as const)
  }
  const actorId = async (name: string) => (await state()).actors.find(actor => actor.name === name)!.id
  const kael = await actorId('Kael')
  const lyra = await actorId('Lyra')
  await command({ type: 'combat', sceneId: (await state()).activeSceneId, participants: [kael, lyra] })

  await page.locator(boardCanvas).click({ position: { x: 210, y: 160 }, button: 'right' })
  await page.locator('.context-popover').getByRole('button', exact('Condition')).click()
  const panel = page.getByRole('dialog', exact('Condition · Kael'))
  await panel.getByText('เพิ่ม Condition แบบมีที่มา', { exact: true }).click()
  await panel.getByLabel('Condition ที่จะเพิ่ม').selectOption('Paralyzed')
  await panel.getByLabel('ผู้ทำ', { exact: true }).selectOption(lyra)
  await panel.getByLabel('มาจาก (เวท / ความสามารถ)').fill('Hold Person')
  await panel.getByLabel(/ทอยเซฟซ้ำตอนจบเทิร์น/).check()
  await panel.getByLabel('DC', { exact: true }).fill('1')
  await panel.getByLabel('ผูกกับ Concentration ของผู้ทำ').check()
  await panel.getByRole('button', exact('เพิ่ม Paralyzed')).click()
  await panel.getByText(/จาก Hold Person · Lyra · ผูกกับ Concentration · ทอย WIS save DC 1/).waitFor()
  let snap = await state()
  assert.ok(snap.actors.find(actor => actor.id === lyra)!.effects!.some(effect => effect.condition === 'Concentration'))
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'detached' })

  // Pass turns until Kael's turn ends; then the save waits for whoever controls Kael.
  for (let turn = 0; turn < 3 && !(await state()).actors.find(actor => actor.id === kael)!.effects!.some(effect => effect.pending); turn++) {
    await command({ type: 'next', sceneId: snap.activeSceneId })
  }
  const waiting = page.getByRole('region', exact('รอทอยเซฟ'))
  await waiting.getByText(/WIS save DC 1 · Paralyzed \(Hold Person\)/).waitFor()
  await waiting.getByRole('button', exact('ทอย')).click()
  await waiting.waitFor({ state: 'detached' })
  snap = await state()
  assert.equal(snap.actors.find(actor => actor.id === kael)!.effects!.length, 0, 'DC 1 always passes; Paralyzed ends')

  // Damage on the caster asks for a Concentration check: DC 10 for 12 damage.
  await command({ type: 'adjustHp', sceneId: snap.activeSceneId, actorId: lyra, amount: 12, mode: 'damage' })
  await waiting.getByText(/CON save DC 10 · Concentration/).waitFor()
  await waiting.getByRole('button', exact('ข้าม')).click()
  await waiting.waitFor({ state: 'detached' })
})

test('a player clicks a monster to target it and attacks from the token bar; the sheet keeps the same target', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1280, height: 850 } })
  const player = await seat(browser, { viewport: { width: 1280, height: 850 } })
  for (const page of [dm, player]) page.setDefaultTimeout(10000)
  const opened = await dm.request.post(base + '/api/rooms', { data: { name: 'Target test', member: 'DM' } })
  const room: Snapshot = await opened.json()
  const path = base + '/api/rooms/' + room.id
  const state = async (page: Page) => (await (await page.request.get(path)).json()) as Snapshot
  const command = async (page: Page, body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state(page)).revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  await command(dm, { type: 'scene', name: 'Road', cell: 48, originX: 0, originY: 0 })
  await player.goto(base + '/?invite=' + room.invite + '&room=' + room.id)
  await player.getByLabel('ชื่อที่ใช้บนโต๊ะ').fill('Vex player')
  await player.getByRole('button', exact('เข้าร่วม')).click()
  await player.getByRole('button', exact('เมนูโต๊ะ')).waitFor()
  await command(player, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Vex', attack: 4, damage: '1d6+2',
    attacks: [{ name: 'Shortbow', bonus: 4, damage: '1d6+2', damageKind: 'piercing' }] } })
  await openPanel(player, 'ชีตในห้อง')
  await player.getByRole('button', exact('วาง Vex')).click()
  await player.locator(boardCanvas).click({ position: { x: 210, y: 160 } })
  await waitInPage(player, async url => (await (await fetch(url)).json()).scenes[0].tokens.length === 1, path)
  const vexToken = (await state(dm)).scenes[0].tokens[0]
  await command(dm, { type: 'place', sceneId: (await state(dm)).scenes[0].id, kind: 'monster',
    sheet: { ...blankSheet('monster'), name: 'Bandit', hp: 11, maxHp: 11, ac: 12 }, x: vexToken.x + 2, y: vexToken.y })
  await command(dm, { type: 'place', sceneId: (await state(dm)).scenes[0].id, kind: 'monster',
    sheet: { ...blankSheet('monster'), name: 'Wolf', hp: 11, maxHp: 11, ac: 13 }, x: vexToken.x + 6, y: vexToken.y + 4 })
  const bandit = (await state(dm)).actors.find(actor => actor.name === 'Bandit')!.id

  // The sheet's target list puts foes first, nearest first, with the distance.
  await openPanel(player, 'ชีตในห้อง')
  await player.getByRole('button', exact('Vex')).click()
  const sheet = player.getByRole('article', { name: 'ชีต Vex' })
  await sheet.getByRole('tab', exact('Actions')).click()
  const picker = sheet.getByLabel('เป้าหมายการโจมตี')
  await picker.locator('option', { hasText: 'Bandit · 10 ft.' }).waitFor({ state: 'attached' })
  assert.equal(await picker.inputValue(), bandit, 'the nearest foe is picked by default')

  // Clicking the monster on the board targets it; the player's own sheet stays open.
  const cell = (await state(player)).scenes[0].cell
  await player.locator(boardCanvas).click({ position: { x: 210 + 2 * cell, y: 160 } })
  const bar = player.getByRole('toolbar', exact('คำสั่งของ Bandit'))
  await bar.waitFor()
  await sheet.waitFor()
  await bar.getByRole('button', { name: /^(⚠ )?Attack · ● Attack/ }).click()
  await waitInPage(player, async ([url, target]) => (await (await fetch(url)).json()).rolls.some((roll: { label: string; targetId?: string }) =>
    roll.label.startsWith('attack · Vex') && roll.targetId === target), [path, bandit] as const)
  await bar.getByRole('button', { name: /^(⚠ )?Shortbow · / }).waitFor()
  assert.equal(await picker.inputValue(), bandit, 'the sheet follows the board target')

  // To Hit on the sheet is the Action Bar's attack on the target it shows; right-click picks Advantage. One press, one command.
  const sent: Record<string, any>[] = []
  player.on('request', request => { if (request.url().endsWith('/commands')) sent.push(request.postDataJSON()) })
  const next = async (press: () => Promise<unknown>) => {
    const from = sent.length
    const answered = player.waitForResponse(response => response.url().endsWith('/commands'))
    await press()
    assert.equal((await answered).status(), 200)
    await player.waitForTimeout(200)
    assert.equal(sent.length, from + 1)
    return sent[from]
  }
  const toHit = sheet.getByRole('button', exact('To Hit Shortbow')), damage = sheet.getByRole('button', exact('Damage Shortbow'))
  assert.equal(await toHit.innerText(), 'To Hit +4')
  let body = await next(() => toHit.click())
  assert.deepEqual([body.type, body.actionId, body.targetIds], ['useAction', 'weapon:0', [bandit]])
  const card = (await player.locator('.action-result').boundingBox())!, dock = (await player.locator('.hud-dock').boundingBox())!
  assert.ok(card.x >= 0 && card.x + card.width <= dock.x, JSON.stringify({ card, dock }))
  await toHit.click({ button: 'right' })
  body = await next(() => player.getByRole('menuitem', { name: /^Advantage/ }).click())
  assert.deepEqual([body.targetIds, body.options], [[bandit], { rollMode: 'advantage' }])

  // Damage: a click is normal; right-click offers Normal and Crit and rolls nothing by itself.
  body = await next(() => damage.click())
  assert.deepEqual([body.rollType, body.critical], ['damage', undefined])
  const menu = player.getByRole('menu', exact('เลือกความเสียหาย · Shortbow')), before = sent.length
  await damage.click({ button: 'right' })
  assert.deepEqual((await menu.getByRole('menuitem').allInnerTexts()).map(text => text.split('\n')[0]), ['Normal', 'Crit'])
  assert.equal(sent.length, before)
  body = await next(() => menu.getByRole('menuitem', { name: /^Crit/ }).click())
  assert.deepEqual([body.weaponIndex, body.critical], [0, true])
  const crit = (await state(player)).rolls.at(-1)!
  assert.deepEqual([crit.critical, crit.faces.length, crit.modifier], [true, 2, 2])

  // No target: To Hit asks on the board, and can go out on no one. The same on a phone, where the sheet steps aside for it.
  const hud = player.getByRole('region', exact('เลือกเป้า · Shortbow'))
  await picker.selectOption('none')
  await toHit.click()
  body = await next(() => hud.getByRole('button', exact('ใช้โดยไม่เลือกเป้า')).click())
  assert.deepEqual([body.actionId, body.targetIds], ['weapon:0', undefined])
  await player.setViewportSize({ width: 390, height: 844 })
  if (!await toHit.isVisible()) await player.locator('.sheet-tab').click()
  for (const button of [toHit, damage]) {
    await button.scrollIntoViewIfNeeded()
    const box = (await button.boundingBox())!
    assert.ok(box.x >= 0 && box.x + box.width <= 390 && box.height >= 30, JSON.stringify(box))
  }
  await damage.click({ button: 'right' })
  if (process.env.BEHOLDER_SHOTS) await player.screenshot({ path: process.env.BEHOLDER_SHOTS + '/phone-crit-menu.png' })
  await player.keyboard.press('Escape')
  await toHit.click()
  await hud.waitFor()
  await player.keyboard.press('Escape')
  await hud.waitFor({ state: 'detached' })
})

test('0.06: dice pool, signed quick HP, box selection, encounter end, and a movable UI that resets', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const page = await seat(browser, { viewport: { width: 1280, height: 850 } })
  page.setDefaultTimeout(10000)
  const opened = await page.request.post(base + '/api/rooms', { data: { name: 'Release 0.06', member: 'DM' } })
  const room: Snapshot = await opened.json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => (await (await page.request.get(path)).json()) as Snapshot
  const command = async (body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state()).revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  await command({ type: 'scene', name: 'Yard', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  for (const [name, x] of [['Rat', 2], ['Bat', 3]] as const) {
    await command({ type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name, hp: 20, maxHp: 20 }, x, y: 2 })
  }
  await page.goto(base + '/room/' + room.id)
  await page.getByRole('button', exact('เมนูโต๊ะ')).waitFor()

  // Dice (0.23 dice bar): tap d6, d6, d4 and the modifier, then roll the whole pool.
  for (const die of ['d6', 'd6', 'd4']) await page.getByRole('button', exact('เพิ่ม ' + die)).click()
  await page.getByRole('button', exact('เพิ่มตัวปรับ')).click()
  await page.getByRole('button', exact('ทอย 2d6+1d4+1')).click()
  await waitInPage(page, async url => (await (await fetch(url)).json()).rolls.some((roll: { formula: string; faces: number[] }) => roll.formula === '2d6+1d4+1' && roll.faces.length === 3), path)
  await page.keyboard.press('d')
  await page.getByRole('dialog', { name: 'เมนูลูกเต๋า' }).getByRole('button', exact('d20 Advantage')).click()
  await waitInPage(page, async url => (await (await fetch(url)).json()).rolls.some((roll: { label: string; faces: number[] }) => roll.label.endsWith('Advantage') && roll.faces.length === 2), path)
  await page.getByRole('button', exact('ย่อเมนูลูกเต๋า')).click()

  // Press and hold on empty map, then drag around both monsters: a selection box.
  const canvas = page.locator(boardCanvas)
  const frame = (await canvas.boundingBox())!
  const cellAt = (x: number, y: number) => ({ x: frame.x + 36 + x * 48, y: frame.y + 36 + y * 48 })
  const from = cellAt(1.2, 1.2)
  const to = cellAt(4.8, 3.6)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.waitForTimeout(400)
  await page.mouse.move(to.x, to.y, { steps: 6 })
  await page.mouse.up()
  await page.getByRole('status').filter({ hasText: 'เลือก 2 Token' }).waitFor()

  // Quick HP from the token bar: -5 is damage, 3 heals.
  await page.keyboard.press('Escape')
  const rat = cellAt(2.5, 2.5)
  await page.mouse.click(rat.x, rat.y)
  const quick = page.getByLabel('ปรับ HP ของ Rat')
  await quick.fill('-5')
  await quick.press('Enter')
  await waitInPage(page, async url => (await (await fetch(url)).json()).actors.find((actor: { name: string }) => actor.name === 'Rat')?.hp === 15, path)
  // 0.32: the field clears once the command's answer reaches the page, which can come after the server already shows
  // the new HP; typing before that lost the "3" (the flaky 0.06 case). Wait for the cleared field.
  await page.waitForFunction(() => (document.querySelector('input[aria-label="ปรับ HP ของ Rat"]') as HTMLInputElement | null)?.value === '')
  await quick.fill('3')
  await quick.press('Enter')
  await waitInPage(page, async url => (await (await fetch(url)).json()).actors.find((actor: { name: string }) => actor.name === 'Rat')?.hp === 18, path)

  // Ending a fight shows the encounter-end banner.
  const s = await state()
  await command({ type: 'combat', sceneId, participants: s.actors.map(actor => actor.id) })
  await page.getByRole('complementary', { name: 'Turn Initiative' }).waitFor()
  await command({ type: 'end', sceneId })
  await page.getByText('การต่อสู้จบลง', { exact: true }).waitFor()

  // Move the dice bar by its grip; the place survives a reload, and reset puts it back.
  const tray = page.getByRole('region', { name: 'แถบลูกเต๋า' })
  const before = (await tray.boundingBox())!
  const grip = (await page.getByRole('button', exact('ย้าย แถบลูกเต๋า')).boundingBox())!
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(grip.x - 200, grip.y - 120, { steps: 8 })
  await page.mouse.up()
  const moved = (await tray.boundingBox())!
  assert.ok(Math.abs(moved.x - (before.x - 200 - grip.width / 2 + grip.width / 2)) < 30 && moved.y < before.y - 80, 'the tray follows the grip')
  await page.reload()
  await page.getByRole('button', exact('เมนูโต๊ะ')).waitFor()
  assert.ok(Math.abs((await tray.boundingBox())!.x - moved.x) < 2, 'the place is kept on this device')
  await openPanel(page, 'ตั้งค่าการแสดงผล')
  await page.getByRole('button', exact('รีเซ็ตตำแหน่ง UI')).click()
  await page.waitForFunction(() => !(document.querySelector('.dice-bar') as HTMLElement).style.translate)
  await page.keyboard.press('Escape')
  await page.waitForFunction(x => Math.abs(document.querySelector('.dice-bar')!.getBoundingClientRect().x - x) < 2, before.x)
})

test('0.07: a player sets an SRD item on the map, drops a bag item to the floor, and a friend picks it up', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser)
  const mira = await seat(browser, { viewport: { width: 1280, height: 850 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Release 0.07 items', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const command = async (page: Page, body: Record<string, unknown>) => {
    const state = await (await page.request.get(path)).json() as Snapshot
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: state.revision } })
    assert.equal(response.status(), 200, await response.text())
    return (await page.request.get(path)).json() as Promise<Snapshot>
  }
  const state = async () => (await (await dm.request.get(path)).json()) as Snapshot
  const sceneId = (await command(dm, { type: 'scene', name: 'Camp', cell: 48, originX: 0, originY: 0 })).scenes[0].id
  assert.equal((await mira.request.post(base + '/api/join', { data: { invite: room.invite, name: 'Mira', role: 'player' } })).status(), 200)
  const lyra = (await command(mira, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Lyra',
    inventory: [{ id: 'g', name: 'Gem', description: 'A blue stone' }] } })).actors.find(actor => actor.name === 'Lyra')!
  await command(mira, { type: 'place', sceneId, actorId: lyra.id, role: 'character', x: 2, y: 2 })
  await mira.goto(base + '/room/' + room.id)
  await mira.getByRole('button', exact('เมนูโต๊ะ')).waitFor()

  // Pick Rope from the SRD item panel and click a square: it lands as a temp item with its map art.
  await openPanel(mira, 'คลังไอเทม SRD')
  await mira.getByLabel('ค้นหาไอเทม').fill('Rope')
  await mira.locator('.item-catalog-list').getByRole('button', { name: /^Rope/ }).first().click()
  await mira.getByRole('button', exact('วางบนฉาก')).click()
  await mira.getByText('คลิกช่องเพื่อวาง Rope').waitFor()
  const frame = (await mira.locator(boardCanvas).boundingBox())!
  const cellAt = (x: number, y: number) => ({ x: frame.x + 36 + x * 48, y: frame.y + 36 + y * 48 })
  const spot = cellAt(3.5, 2.5)
  await mira.mouse.click(spot.x, spot.y)
  await waitInPage(mira, async url => (await (await fetch(url)).json()).scenes[0].objects?.some((object: { name: string; temp?: boolean }) => object.name === 'Rope' && object.temp), path)
  const rope = (await state()).scenes[0].objects!.find(object => object.name === 'Rope')!
  assert.equal(rope.image, '/art/srd/objects/rope.webp')
  assert.ok((await state()).log!.some(entry => entry.text === 'Mira วาง Rope'), 'the DM can see who placed it')

  // Drop the Gem from Lyra's bag: a floor pile appears under her token.
  await openPanel(mira, 'ชีตในห้อง')
  await mira.getByRole('button', exact('Lyra')).click()
  const sheet = mira.getByRole('article', { name: 'ชีต Lyra' })
  await sheet.getByRole('tab', { name: /Inventory|ของ/ }).first().click()
  await sheet.getByRole('button', exact('ทิ้ง Gem ลงพื้น')).click()
  await waitInPage(mira, async url => (await (await fetch(url)).json()).scenes[0].objects?.some((object: { pile?: boolean }) => object.pile), path)
  const after = await state()
  assert.equal(after.actors.find(actor => actor.id === lyra.id)!.inventory?.length ?? 0, 0)

  // Another player next to the pile takes the Gem; the empty pile goes away.
  const bramSeat = await seat(browser)
  assert.equal((await bramSeat.request.post(base + '/api/join', { data: { invite: room.invite, name: 'Bram', role: 'player' } })).status(), 200)
  const bram = (await command(bramSeat, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Bram' } })).actors.find(actor => actor.name === 'Bram')!
  await command(bramSeat, { type: 'place', sceneId, actorId: bram.id, role: 'character', x: 3, y: 3 })
  const pile = after.scenes[0].objects!.find(object => object.pile)!
  assert.ok(pile.kind === 'container')
  await command(bramSeat, { type: 'takeItem', sceneId, objectId: pile.id, actorId: bram.id, itemId: pile.items[0].id })
  await command(bramSeat, { type: 'takeItem', sceneId, objectId: rope.id, actorId: bram.id })
  const final = await state()
  assert.deepEqual(final.actors.find(actor => actor.id === bram.id)!.inventory!.map(item => item.name).sort(), ['Gem', 'Rope'])
  assert.ok(!final.scenes[0].objects!.some(object => object.pile))
})

test('0.07: conditions pick Advantage or Disadvantage on their own, and right-click picks it by hand', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser)
  const mira = await seat(browser, { viewport: { width: 1280, height: 850 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Release 0.07 odds', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const command = async (page: Page, body: Record<string, unknown>) => {
    const state = await (await page.request.get(path)).json() as Snapshot
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: state.revision } })
    assert.equal(response.status(), 200, await response.text())
    return (await page.request.get(path)).json() as Promise<Snapshot>
  }
  const sceneId = (await command(dm, { type: 'scene', name: 'Bog', cell: 48, originX: 0, originY: 0 })).scenes[0].id
  assert.equal((await mira.request.post(base + '/api/join', { data: { invite: room.invite, name: 'Mira', role: 'player' } })).status(), 200)
  const lyra = (await command(mira, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Lyra', conditions: 'Poisoned' } })).actors.find(actor => actor.name === 'Lyra')!
  await command(mira, { type: 'place', sceneId, actorId: lyra.id, role: 'character', x: 2, y: 2 })
  await mira.goto(base + '/room/' + room.id)
  await openPanel(mira, 'ชีตในห้อง')
  await mira.getByRole('button', exact('Lyra')).click()
  const sheet = mira.getByRole('article', { name: 'ชีต Lyra' })
  const lastRoll = async () => ((await (await mira.request.get(path)).json()) as Snapshot).rolls.at(-1)

  // Poisoned: a plain click on a check rolls with Disadvantage and says why.
  await sheet.getByRole('button', exact('STR check')).click()
  await waitInPage(mira, async url => (await (await fetch(url)).json()).rolls.length === 1, path)
  let roll = (await lastRoll())!
  assert.equal(roll.faces.length, 2)
  assert.match(roll.label, /Disadvantage · Poisoned/)

  // Right-click: the menu suggests Disadvantage; picking Advantage overrides it.
  await sheet.getByRole('button', exact('DEX check')).click({ button: 'right' })
  const menu = mira.getByRole('menu', { name: /เลือกการทอย/ })
  await menu.getByRole('menuitem', { name: /Disadvantage.*แนะนำ/ }).waitFor()
  await menu.getByRole('menuitem', { name: /^Advantage/ }).click()
  await waitInPage(mira, async url => (await (await fetch(url)).json()).rolls.length === 2, path)
  roll = (await lastRoll())!
  assert.equal(roll.faces.length, 2)
  assert.match(roll.label, /Advantage \(เลือกเอง\)/)
  await menu.waitFor({ state: 'detached' })
})

test('0.07: phone and tablet seats (touch): no sideways scroll, panels open, and holding a roll opens its menu', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const host = await seat(browser)
  const room: Snapshot = await (await host.request.post(base + '/api/rooms', { data: { name: 'Release 0.07 touch', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const command = async (page: Page, body: Record<string, unknown>) => {
    const state = await (await page.request.get(path)).json() as Snapshot
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: state.revision } })
    assert.equal(response.status(), 200, await response.text())
    return (await page.request.get(path)).json() as Promise<Snapshot>
  }
  const sceneId = (await command(host, { type: 'scene', name: 'Road', cell: 48, originX: 0, originY: 0 })).scenes[0].id
  const devices = [
    { name: 'iPhone', viewport: { width: 390, height: 844 }, deviceScaleFactor: 3 },
    { name: 'iPad', viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2 }
  ]
  for (const device of devices) {
    const page = await seat(browser, { viewport: device.viewport, deviceScaleFactor: device.deviceScaleFactor, hasTouch: true, isMobile: true })
    page.setDefaultTimeout(10000)
    assert.equal((await page.request.post(base + '/api/join', { data: { invite: room.invite, name: device.name, role: 'player' } })).status(), 200)
    const hero = (await command(page, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: device.name + ' Hero' } })).actors.find(actor => actor.name === device.name + ' Hero')!
    await command(page, { type: 'place', sceneId, actorId: hero.id, role: 'character', x: devices.indexOf(device) + 1, y: 1 })
    await page.goto(base + '/room/' + room.id)
    await page.getByRole('button', exact('เมนูโต๊ะ')).waitFor()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    assert.ok(overflow <= 1, device.name + ': the page does not scroll sideways (' + overflow + 'px)')

    // Panels open from the folded rail by tapping.
    await openPanel(page, 'ชีตในห้อง')
    await page.getByRole('button', exact(device.name + ' Hero')).tap()
    const sheet = page.getByRole('article', { name: 'ชีต ' + device.name + ' Hero' })
    const check = sheet.getByRole('button', exact('WIS check'))
    await check.scrollIntoViewIfNeeded()
    const box = (await check.boundingBox())!
    assert.ok(box.x >= 0 && box.x + box.width <= device.viewport.width + 1, device.name + ': the sheet fits on screen')

    // Press and hold a roll: the roll menu opens and the lifting finger does not also roll.
    const before = ((await (await page.request.get(path)).json()) as Snapshot).rolls.length
    const at = { clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, pointerType: 'touch', isPrimary: true, bubbles: true }
    await check.dispatchEvent('pointerdown', at)
    await page.waitForTimeout(650)
    await check.dispatchEvent('pointerup', at)
    await check.dispatchEvent('click', at)
    const menu = page.getByRole('menu', { name: /เลือกการทอย/ })
    await menu.waitFor()
    assert.equal(((await (await page.request.get(path)).json()) as Snapshot).rolls.length, before, device.name + ': holding does not roll by itself')
    await menu.getByRole('menuitem', { name: /^Disadvantage/ }).tap()
    await waitInPage(page, async ([url, count]) => (await (await fetch(url as string)).json()).rolls.length > (count as number), [path, before])
    const roll = ((await (await page.request.get(path)).json()) as Snapshot).rolls.at(-1)!
    assert.equal(roll.faces.length, 2)
    assert.match(roll.label, /Disadvantage \(เลือกเอง\)/)
    await page.close()
  }
})

test('0.08: the board draws with Pixi, a moved token stands on its new square, and an attack plays on the board', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const page = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  const room: Snapshot = await (await page.request.post(base + '/api/rooms', { data: { name: 'Release 0.08 board', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const command = async (body: Record<string, unknown>) => {
    const state = await (await page.request.get(path)).json() as Snapshot
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: state.revision } })
    assert.equal(response.status(), 200, await response.text())
    return (await page.request.get(path)).json() as Promise<Snapshot>
  }
  const sceneId = (await command({ type: 'scene', name: 'Road', cell: 48, originX: 0, originY: 0 })).scenes[0].id
  for (const [name, x] of [['Bandit', 1], ['Wolf', 2]] as const) {
    await command({ type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name, hp: 9, maxHp: 9, ac: 1 }, x, y: 1 })
  }
  await page.goto(base + '/room/' + room.id)
  await page.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  const board = await page.evaluate(() => {
    const b = (window as unknown as { beholderBoard: { app: { renderer: { name: string }; ticker: { started: boolean }; stage: { children: unknown[] } } } }).beholderBoard
    return { backend: b.app.renderer.name, running: b.app.ticker.started, layers: b.app.stage.children.length }
  })
  assert.ok(['webgl', 'webgpu', 'canvas'].includes(board.backend), 'a Pixi backend: ' + board.backend)
  assert.equal(board.running, true)
  assert.ok(board.layers > 0)

  // Moving a token: it stands on the new square (the instant-move tests below watch every frame).
  const state = await (await page.request.get(path)).json() as Snapshot
  const bandit = state.scenes[0].tokens[0]
  const tokenX = () => page.evaluate(id => {
    const b = (window as unknown as { beholderBoard: { tokenCenter: (id: string) => { x: number } | undefined } }).beholderBoard
    return b.tokenCenter(id)!.x
  }, bandit.id)
  const before = await tokenX()
  await command({ type: 'move', sceneId, tokenId: bandit.id, x: 6, y: 1 })
  await page.waitForFunction(([id, start]) => {
    const b = (window as unknown as { beholderBoard: { tokenCenter: (id: string) => { x: number } | undefined } }).beholderBoard
    return (b.tokenCenter(id as string)?.x ?? 0) > (start as number) + 48 * 5 - .5
  }, [bandit.id, before] as const)
  const after = await tokenX()
  assert.equal(Math.round(after), Math.round(before + 48 * 5), 'moved from ' + before + ' ended at ' + after)

  // An attack plays an effect inside the board (no DOM overlay any more).
  const wolf = state.scenes[0].tokens[1]
  await command({ type: 'move', sceneId, tokenId: wolf.id, x: 6, y: 2 })
  await command({ type: 'sheetRoll', sceneId, rollType: 'attack', actorId: state.scenes[0].tokens[0].actorId, targetId: wolf.actorId })
  await page.waitForFunction(() => (window as unknown as { beholderBoard: { effectLayer: { children: unknown[] } } }).beholderBoard.effectLayer.children.length > 0)
  assert.equal(await page.locator('.strike-bolt, .strike-slash').count(), 0)
  assert.deepEqual(errors, [])
})

test('0.09: two players see different parts of a walled map; the DM draws a wall, opens a door and watches as a player', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const mira = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const bram = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Release 0.09 vision', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const command = async (page: Page, body: Record<string, unknown>) => {
    const state = await (await page.request.get(path)).json() as Snapshot
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: state.revision } })
    assert.equal(response.status(), 200, await response.text())
    return (await page.request.get(path)).json() as Promise<Snapshot>
  }
  const sceneId = (await command(dm, { type: 'scene', name: 'Crypt', cell: 48, originX: 0, originY: 0 })).scenes[0].id
  // Two rooms split by a wall at x = 6 with a door between y = 3 and 4; Mira west, Bram east, a ghoul east.
  await command(dm, { type: 'walls', sceneId, add: [
    { a: { x: 6, y: 0 }, b: { x: 6, y: 3 } }, { a: { x: 6, y: 3 }, b: { x: 6, y: 4 }, door: true }, { a: { x: 6, y: 4 }, b: { x: 6, y: 9 } }] })
  await command(dm, { type: 'visionSettings', sceneId, enabled: true, ambient: 'day' })
  await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Ghoul', hp: 9, maxHp: 9 }, x: 10, y: 3 })
  for (const [page, name, x] of [[mira, 'Mira', 2], [bram, 'Bram', 9]] as const) {
    assert.equal((await page.request.post(base + '/api/join', { data: { invite: room.invite, name, role: 'player' } })).status(), 200)
    const hero = (await command(page, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: name + ' Hero' } })).actors.find(actor => actor.name === name + ' Hero')!
    await command(page, { type: 'place', sceneId, actorId: hero.id, role: 'character', x, y: 3 })
  }
  for (const page of [dm, mira, bram]) {
    await page.goto(base + '/room/' + room.id)
    await page.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  }
  const sees = async (page: Page) => ((await (await page.request.get(path)).json()) as Snapshot).scenes[0].tokens.length
  assert.equal(await sees(mira), 1, 'Mira sees only herself: the door is shut')
  assert.equal(await sees(bram), 2, 'Bram shares the east room with the ghoul')
  await mira.waitForTimeout(400)
  await mira.screenshot({ path: '.data/0.09-mira-door-shut.png' })

  // Mira walks to the door and clicks its handle: it opens, and she sees into the east room.
  const state = await (await mira.request.get(path)).json() as Snapshot
  const miraToken = state.scenes[0].tokens[0]
  await command(mira, { type: 'move', sceneId, tokenId: miraToken.id, x: 5, y: 3 })
  await mira.waitForTimeout(500)
  const frame = (await mira.locator(boardCanvas).boundingBox())!
  await mira.mouse.click(frame.x + 36 + 6 * 48, frame.y + 36 + 3.5 * 48)
  await waitInPage(mira, async url => (await (await fetch(url)).json()).scenes[0].tokens.length === 3, path)
  await mira.waitForTimeout(400)
  await mira.screenshot({ path: '.data/0.09-mira-door-open.png' })

  // The DM draws a wall with the tool (two clicks, then right-click to finish) and watches as Mira.
  await dm.getByRole('button', exact('เครื่องมือฉาก')).click()
  const tools = dm.getByRole('toolbar', { name: 'เครื่องมือฉาก' })
  await tools.getByRole('button', exact('ผนัง')).click()
  const board = (await dm.locator(boardCanvas).boundingBox())!
  await dm.mouse.click(board.x + 36 + 2 * 48, board.y + 36 + 6 * 48)
  await dm.mouse.click(board.x + 36 + 4 * 48, board.y + 36 + 6 * 48)
  await dm.mouse.click(board.x + 36 + 4 * 48, board.y + 36 + 6 * 48, { button: 'right' })
  await waitInPage(dm, async url => (await (await fetch(url)).json()).scenes[0].vision.walls.length === 4, path)
  const added = ((await (await dm.request.get(path)).json()) as Snapshot).scenes[0].vision!.walls!.at(-1)!
  assert.deepEqual([added.a, added.b], [{ x: 2, y: 6 }, { x: 4, y: 6 }])
  await tools.getByLabel('ดูจากมุมมองของ').selectOption({ label: 'มุมมองของ Mira' })
  await dm.waitForTimeout(400)
  await dm.screenshot({ path: '.data/0.09-dm-as-mira.png' })

  // Night: the ghoul's room goes dark for Mira unless light reaches it.
  await tools.getByLabel('แสงของฉาก').selectOption({ label: 'กลางคืน' })
  await waitInPage(mira, async url => (await (await fetch(url)).json()).scenes[0].tokens.length === 1, path)
})

test('0.10: dice tumble in 3D and land on the rolled faces; reduced motion keeps the flat die', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const page = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  const room: Snapshot = await (await page.request.post(base + '/api/rooms', { data: { name: 'Release 0.10 dice', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const command = async (body: Record<string, unknown>) => {
    const state = await (await page.request.get(path)).json() as Snapshot
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: state.revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  await command({ type: 'scene', name: 'Tavern', cell: 48, originX: 0, originY: 0 })
  // Delay the first module response past the former 2.5 second flat fallback.
  let resume!: () => void
  const gate = new Promise<void>(resolve => { resume = resolve })
  const chunk = /\/tray(?:-[\w-]+\.js|\.ts)(?:\?.*)?$/
  const requested = page.waitForRequest(chunk)
  await page.route(chunk, async route => {
    await gate
    await route.continue()
  })
  await page.goto(base + '/room/' + room.id)
  await page.locator(boardCanvas + '[data-renderer=pixi]').waitFor()

  await requested // The table preloads three.js before any roll.
  await command({ type: 'roll', formula: '2d6+1d4' })
  const tray = page.locator('.dice-reveal-3d[data-dice="3"]')
  await tray.waitFor()
  await page.waitForTimeout(2700)
  assert.equal(await page.locator('.dice-reveal-die, .dice-reveal [data-settled]').count(), 0)
  const status = page.locator('.dice-bar [role=status]')
  const duringLoad = await status.ariaSnapshot()
  resume()
  await page.locator('.dice-reveal-3d[data-ready=true] canvas').waitFor()
  await page.waitForFunction(() => {
    const dice = (window as unknown as { beholderDice?: { renderer: { info: { render: { calls: number } } } } }).beholderDice
    return (dice?.renderer.info.render.calls ?? 0) > 0
  })
  assert.ok(!duringLoad.includes(' = '), 'no result in the accessibility tree during loading: ' + duringLoad)
  assert.equal(await status.textContent(), '', 'no announcement during the first throw')
  await page.locator('.dice-reveal-text[data-settled]').waitFor()
  const total = (await (await page.request.get(path)).json() as Snapshot).rolls.at(-1)!.total
  await lastRoll(page, ' = ' + total)
  assert.ok((await status.ariaSnapshot()).includes(' = ' + total))
  // The board canvas is still the only one the board tests click.
  assert.equal(await page.locator(boardCanvas).count(), 1)

  // The renderer survives a lost WebGL context.
  await page.evaluate(async () => {
    const dice = (window as unknown as { beholderDice: { renderer: { forceContextLoss: () => void; forceContextRestore: () => void } } }).beholderDice
    dice.renderer.forceContextLoss()
    await new Promise(resolve => setTimeout(resolve, 200))
    dice.renderer.forceContextRestore()
  })
  await page.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 8000 })
  await command({ type: 'roll', formula: '1d20' })
  await page.locator('.dice-reveal-3d[data-dice="1"]').waitFor()
  await page.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 8000 })

  // Reduced motion: the flat die, no 3D tray.
  await openPanel(page, 'ตั้งค่าการแสดงผล')
  await page.getByRole('checkbox', { name: /^ลดแอนิเมชัน/ }).check()
  await command({ type: 'roll', formula: '1d8' })
  await page.locator('.dice-reveal-die').waitFor()
  assert.equal(await page.locator('.dice-reveal-3d').count(), 0)
  assert.deepEqual(errors.filter(message => !/WebGL context|CONTEXT_LOST/i.test(message)), [])
})

/**
 * Timestamps of what the table shows for each roll: the moving dice, the big total, the small label, its line in the
 * dice history and the Adventure Log, the strike, and Wolf's HP on the turn bar.
 */
async function watchRolls(page: Page) {
  await page.evaluate(() => {
    const marks: Record<string, number> = {}
    Object.assign(window, { rollMarks: marks })
    const note = (key: string) => { marks[key] ??= performance.now() }
    const tick = () => {
      const reveal = document.querySelector<HTMLElement>('.dice-reveal')
      const total = reveal?.querySelector<HTMLElement>('.dice-reveal-total')?.dataset.text
      if (reveal) note('start ' + total)
      if (reveal?.querySelector('[data-settled]')) note('total ' + total)
      for (const label of document.querySelectorAll('.roll-feed li strong')) note('label ' + label.textContent)
      for (const line of document.querySelectorAll('.dice-history .rolls li:not([data-before]) strong')) note('history ' + line.textContent)
      for (const line of document.querySelectorAll('.log-roll .log-total')) {
        note('spoken ' + line.textContent)
        if (line.getBoundingClientRect().width && !line.closest('.dice-waiting')) note('log ' + line.textContent)
      }
      const hp = document.querySelector('[aria-label="HP ของ Wolf"]')?.getAttribute('aria-valuenow')
      if (hp) note('hp ' + hp)
      const board = (window as unknown as { beholderBoard?: { effectLayer: { children: unknown[] } } }).beholderBoard
      if (board?.effectLayer.children.length) note('strike')
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  return {
    marks: () => page.evaluate(() => (window as unknown as { rollMarks: Record<string, number> }).rollMarks),
    /** Lines already in the history no longer count, as an older roll may have the same total as the next. */
    clear: () => page.evaluate(() => {
      for (const line of document.querySelectorAll('.dice-history .rolls li')) line.setAttribute('data-before', '')
      const marks = (window as unknown as { rollMarks: Record<string, number> }).rollMarks
      for (const key of Object.keys(marks)) delete marks[key]
    })
  }
}

test('dice label: the small result label waits for the dice, never loses a roll, and attacks keep their pace', { timeout: 180000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const page = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const room: Snapshot = await (await page.request.post(base + '/api/rooms', { data: { name: 'Dice label', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => await (await page.request.get(path)).json() as Snapshot
  const command = async (body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state()).revision } })
    assert.equal(response.status(), 200, await response.text())
    return (await state()).rolls
  }
  const gone = () => page.locator('.dice-reveal, .roll-feed').first().waitFor({ state: 'detached', timeout: 20000 })
  await command({ type: 'scene', name: 'Tavern', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  await command({ type: 'activate', sceneId })
  await command({ type: 'place', sceneId, x: 4, y: 3, sheet: { ...blankSheet(), name: 'Bram', attack: 15, damage: '1d8+50' } })
  await command({ type: 'place', sceneId, x: 5, y: 3, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Wolf', hp: 900, maxHp: 900 } })
  await page.goto(base + '/room/' + room.id)
  await page.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  const watch = await watchRolls(page)

  // One ordinary roll. A modifier makes its total unlike any other here.
  const single = (await command({ type: 'roll', formula: '1d20+100' })).at(-1)!.total
  await page.locator('.roll-feed li strong', { hasText: String(single) }).waitFor()
  let marks = await watch.marks()
  assert.ok(marks['label ' + single] - marks['start ' + single] > 1000, 'the label waits for the roll')
  assert.ok(Math.abs(marks['label ' + single] - marks['total ' + single]) < 120, 'and comes with the big total')
  const shown = Date.now()
  await page.locator('.dice-reveal').waitFor({ state: 'detached' })
  assert.ok(Date.now() - shown > 1200, 'the result stays readable after the dice stop')
  await gone()

  // Six at once: even a burst gets one physical throw per label.
  const totals: number[] = []
  for (let i = 0; i < 6; i++) totals.push((await command({ type: 'roll', formula: '1d4+' + (200 + 10 * i) })).at(-1)!.total)
  for (const total of totals) {
    await page.waitForFunction(text => ('label ' + text) in (window as unknown as { rollMarks: object }).rollMarks, total, { timeout: 20000 })
  }
  marks = await watch.marks()
  for (const total of totals) {
    if (marks['start ' + total]) assert.ok(Math.abs(marks['label ' + total] - marks['total ' + total]) < 120)
  }
  assert.ok(totals.every(total => marks['start ' + total]), 'each result had its own throw')
  await gone()

  // The open history waits like the label, also when its tab is closed and opened again mid-roll.
  const openHistory = async () => {
    await page.locator('.dice-bar').getByRole('button', exact('เปิดเมนูลูกเต๋า')).click()
    await page.getByRole('dialog', exact('เมนูลูกเต๋า')).getByRole('tab', exact('ประวัติ')).click()
  }
  await openHistory()
  const menu = page.getByRole('dialog', exact('เมนูลูกเต๋า'))
  const reopened = (await command({ type: 'roll', formula: '1d20+500' })).at(-1)!.total
  await page.locator('.dice-reveal').waitFor()
  await menu.getByRole('tab', exact('สูตร')).click()
  await menu.getByRole('tab', exact('ประวัติ')).click()
  assert.ok(await menu.locator('.rolls li').count() > 0, 'older rolls are listed')
  await page.evaluate(() => Object.assign((window as unknown as { rollMarks: Record<string, number> }).rollMarks, { reopened: performance.now() }))
  await menu.locator('.rolls li strong', { hasText: String(reopened) }).waitFor()
  marks = await watch.marks()
  assert.ok(marks.reopened < marks['total ' + reopened], 'the tab was opened again while the dice moved')
  assert.ok(Math.abs(marks['history ' + reopened] - marks['total ' + reopened]) < 120, 'the history line comes with the total')
  await gone()
  await page.keyboard.press('Escape')

  // The Adventure Log line comes with the total; 0.32.1 r5: not before it for screen readers either (QA: the hidden
  // line was in the accessibility tree while the dice rolled).
  await openPanel(page, 'บันทึกการผจญภัย')
  const logged = (await command({ type: 'roll', formula: '1d20+600' })).at(-1)!.total
  await page.waitForFunction(text => ('log ' + text) in (window as unknown as { rollMarks: object }).rollMarks, logged)
  marks = await watch.marks()
  assert.ok(Math.abs(marks['log ' + logged] - marks['total ' + logged]) < 120, 'the log line comes with the total')
  assert.ok(marks['spoken ' + logged] >= marks['total ' + logged] - 20, 'and is not in the page before it: ' + Math.round(marks['spoken ' + logged] - marks['total ' + logged]) + ' ms')
  await gone()

  // An attack at every pace: the d20 rests, with its label, before the strike, which keeps its moment.
  // The damage shows in the label, the open history and the HP once both the paced moment and its own dice are
  // done (0.32.1 retest: it showed at the HP drop, before its dice had started; r3: the HP waits for them too).
  await command({ type: 'settings', settings: { autoDamage: true } })
  await command({ type: 'combat', sceneId, participants: (await state()).scenes[0].tokens.map(token => token.actorId) })
  for (const [pace, strike, drop] of [['normal', 1100, 2300], ['slow', 1650, 3450], ['fast', 0, 0]] as const) {
    await page.evaluate(value => {
      localStorage.setItem('beholder.prefs', JSON.stringify({ ...JSON.parse(localStorage.getItem('beholder.prefs')!), attackPace: value }))
    }, pace)
    await page.reload()
    await page.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
    const attack = await watchRolls(page)
    // Load the dice first, so this times the pace and not the download.
    const warm = (await command({ type: 'roll', formula: '1d4+300' })).at(-1)!.total
    await page.locator('.roll-feed li strong', { hasText: String(warm) }).waitFor()
    await gone()
    await openHistory()
    const { scenes } = await state()
    const wolf = async () => (await state()).actors.find(actor => actor.name === 'Wolf')!.hp
    // A natural 1 misses: go again until damage follows.
    let hit: Snapshot['rolls'] = []
    while (hit.length < 2) {
      await gone()
      await attack.clear()
      const before = (await state()).rolls.length
      hit = (await command({ type: 'sheetRoll', rollType: 'attack', sceneId, actorId: scenes[0].tokens[0].actorId, targetId: scenes[0].tokens[1].actorId })).slice(before)
    }
    const total = hit[0].total
    const damage = hit[1].total
    await page.waitForFunction(text => ('label ' + text) in (window as unknown as { rollMarks: object }).rollMarks && 'strike' in (window as unknown as { rollMarks: object }).rollMarks, total)
    const times = await attack.marks()
    const start = times['start ' + total]
    // 0.32.1: dice and total sit between the turn pieces and the Action Bar.
    if (pace === 'slow') assert.deepEqual(await page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect()
      const bar = box('.action-bar')!, dice = box('.dice-reveal-3d')!, text = box('.dice-reveal-text')!
      return { bar: dice.bottom <= bar.top, turn: ['.initiative-bar', '.turn-banner'].every(name => (box(name)?.bottom ?? 0) <= text.top) }
    }), { bar: true, turn: true })
    assert.ok(Math.abs(times.strike - start - strike) < 200, pace + ': strike at ' + Math.round(times.strike - start))
    assert.ok(times['label ' + total] - start < Math.max(strike, 700) + 120, pace + ': label at ' + Math.round(times['label ' + total] - start))
    assert.ok(Math.abs(times['history ' + total] - times['label ' + total]) < 50, pace + ': label at ' + Math.round(times['label ' + total] - start) + ', history at ' + Math.round(times['history ' + total] - start))
    await page.waitForFunction(text => ('total ' + text) in (window as unknown as { rollMarks: object }).rollMarks, damage, { timeout: 10000 })
    // The label and the history line come out in the commit after the dice rest: wait for them, the moments say when.
    await page.waitForFunction(text => ['label ', 'history '].every(kind => (kind + text) in (window as unknown as { rollMarks: object }).rollMarks), damage, { timeout: 5000 })
      .catch(async () => assert.fail(pace + ': the damage label never came ' + JSON.stringify(await attack.marks())))
    const after = await attack.marks()
    const left = await wolf()
    const moments = { hp: after['hp ' + left] - start, dice: after['total ' + damage] - start, label: after['label ' + damage] - start, history: after['history ' + damage] - start }
    t.diagnostic(pace + ' ' + JSON.stringify({ strike: Math.round(times.strike - start), ...Object.fromEntries(Object.entries(moments).map(([key, value]) => [key, Math.round(value)])) }))
    // 0.32.1 r3 (owner): the HP on the board drops with them too, when the damage dice are done (never before the pace).
    assert.ok(Math.abs(moments.hp - Math.max(drop, moments.dice)) < 200, pace + ': HP drops at ' + Math.round(moments.hp) + ', its dice at ' + Math.round(moments.dice))
    assert.ok(Math.abs(moments.label - Math.max(moments.hp, moments.dice)) < 100, pace + ': damage label at ' + Math.round(moments.label) + ', HP at ' + Math.round(moments.hp) + ', its dice at ' + Math.round(moments.dice))
    assert.ok(Math.abs(moments.history - moments.label) < 50, pace + ': damage in the history at ' + Math.round(moments.history))
    // 0.32.1 QA: with the attack's and the damage's labels up, they stay in the gap under the Action Bar.
    const labels = await page.evaluate(() => {
      const bar = document.querySelector('.action-bar')!.getBoundingClientRect()
      return [...document.querySelectorAll('.roll-feed li')].filter(item => getComputedStyle(item).display !== 'none').map(item => {
        const box = item.getBoundingClientRect()
        return { top: Math.round(box.top), bar: Math.round(bar.bottom), clear: box.top >= bar.bottom || box.left >= bar.right || box.right <= bar.left }
      })
    })
    assert.ok(labels.length >= 2 && labels.every(label => label.clear), pace + ': labels clear of the Action Bar ' + JSON.stringify(labels))
    await gone()
  }

  // Reduced motion has no dice to wait for.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.reload()
  await page.locator(boardCanvas).waitFor()
  const still = await watchRolls(page)
  await openHistory()
  const flat = (await command({ type: 'roll', formula: '1d20+400' })).at(-1)!.total
  await page.locator('.roll-feed li strong', { hasText: String(flat) }).waitFor()
  marks = await still.marks()
  assert.ok(marks['label ' + flat] - marks['start ' + flat] < 120)
  assert.ok(marks['history ' + flat] - marks['start ' + flat] < 120)
})

test('0.11: movement counts against Speed, drop on a foe to attack, one-click conditions, play keys and undo', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const mira = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Release 0.11 play', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => (await (await dm.request.get(path)).json()) as Snapshot
  const command = async (page: Page, body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state()).revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  await command(dm, { type: 'scene', name: 'Bridge', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Bandit', hp: 11, maxHp: 11, ac: 1 }, x: 7, y: 2 })
  await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Wolf', hp: 11, maxHp: 11, ac: 1 }, x: 9, y: 4 })
  assert.equal((await mira.request.post(base + '/api/join', { data: { invite: room.invite, name: 'Mira', role: 'player' } })).status(), 200)
  const sheetResponse = await mira.request.post(path + '/commands', { data: { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Lyra', speed: 30 }, commandId: randomUUID(), revision: (await state()).revision } })
  assert.equal(sheetResponse.status(), 200)
  const lyra = (await state()).actors.find(actor => actor.name === 'Lyra')!
  await command(mira, { type: 'place', sceneId, actorId: lyra.id, role: 'character', x: 2, y: 2 })
  const bandit = (await state()).actors.find(actor => actor.name === 'Bandit')!
  const wolf = (await state()).actors.find(actor => actor.name === 'Wolf')!
  // Lyra acts first.
  await command(dm, { type: 'combat', sceneId, participants: [lyra.id, bandit.id, wolf.id] })
  const fight = (await state()).scenes[0].combat!
  const order = [lyra.id, ...fight.order.map(entry => entry.actorId).filter(id => id !== lyra.id)]
  await (async () => { for (const _ of order) { if ((await state()).scenes[0].combat!.order[(await state()).scenes[0].combat!.turn].actorId === lyra.id) break; await command(dm, { type: 'next', sceneId }) } })()
  await mira.goto(base + '/room/' + room.id)
  await dm.goto(base + '/room/' + room.id)
  await mira.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  const frame = (await mira.locator(boardCanvas).boundingBox())!
  const cellAt = (x: number, y: number) => ({ x: frame.x + 36 + (x + .5) * 48, y: frame.y + 36 + (y + .5) * 48 })

  // Drag Lyra three squares: the pill counts 15/30 ft while dragging, the token bar keeps the total.
  const from = cellAt(2, 2)
  await mira.mouse.move(from.x, from.y)
  await mira.mouse.down()
  const to = cellAt(5, 2)
  await mira.mouse.move(to.x, to.y, { steps: 6 })
  await mira.getByRole('status').filter({ hasText: 'เดิน 15/30 ฟุต' }).waitFor()
  await mira.mouse.up()
  await waitInPage(mira, async url => (await (await fetch(url)).json()).scenes[0].combat.moved?.feet === 15, path)
  await mira.mouse.click(to.x, to.y)
  await mira.getByText('เดินได้อีก 15/30 ft').first().waitFor()

  // One click on the token bar puts Lyra Prone, another takes it off.
  await mira.getByRole('button', exact('สภาพ')).click()
  await mira.getByRole('group', { name: 'สภาพของ Lyra' }).getByRole('button', exact('Prone')).click()
  await waitInPage(mira, async url => (await (await fetch(url)).json()).actors.find((actor: { name: string }) => actor.name === 'Lyra').conditions === 'Prone', path)
  await mira.getByRole('group', { name: 'สภาพของ Lyra' }).getByRole('button', exact('Prone')).click()
  await waitInPage(mira, async url => (await (await fetch(url)).json()).actors.find((actor: { name: string }) => actor.name === 'Lyra').conditions === '', path)

  // Drop Lyra on the Bandit: an attack roll, and she stays where she was.
  const bandit2 = cellAt(7, 2)
  await mira.mouse.move(to.x, to.y)
  await mira.mouse.down()
  await mira.mouse.move(bandit2.x, bandit2.y, { steps: 6 })
  await mira.mouse.up()
  await waitInPage(mira, async ([url, id]) => (await (await fetch(url as string)).json()).rolls.some((roll: { targetId?: string }) => roll.targetId === id), [path, bandit.id] as const)
  assert.equal((await state()).scenes[0].tokens.find(token => token.actorId === lyra.id)!.x, 5)

  // Tab picks the next foe, 1 attacks it with the main attack, Enter ends the turn.
  await mira.locator(boardCanvas).focus()
  await mira.keyboard.press('Tab')
  await mira.getByText(/เป้าหมาย: (Bandit|Wolf)/).first().waitFor()
  const rolls = (await state()).rolls.length
  await mira.keyboard.press('1')
  await waitInPage(mira, async ([url, count]) => (await (await fetch(url as string)).json()).rolls.length > (count as number), [path, rolls] as const)
  await mira.keyboard.press('Enter')
  await waitInPage(mira, async ([url, id]) => { const s = await (await fetch(url as string)).json(); return s.scenes[0].combat.order[s.scenes[0].combat.turn].actorId !== id }, [path, lyra.id] as const)

  // Since 0.12 each person undoes their own steps: the DM moves the Wolf, then takes it back with Ctrl+Z.
  await command(dm, { type: 'move', sceneId, tokenId: (await state()).scenes[0].tokens.find(token => token.actorId === wolf.id)!.id, x: 9, y: 7 })
  await dm.locator(boardCanvas).click({ position: { x: 600, y: 300 } })
  await dm.keyboard.press('Control+z')
  await waitInPage(dm, async ([url, id]) => (await (await fetch(url as string)).json()).scenes[0].tokens.find((token: { actorId: string }) => token.actorId === id).y === 4, [path, wolf.id] as const)
})

test('0.12: the board still draws, selects and moves on Pixi\'s canvas fallback (no WebGL)', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const page = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const room: Snapshot = await (await page.request.post(base + '/api/rooms', { data: { name: 'Release 0.12 canvas', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const command = async (body: Record<string, unknown>) => {
    const state = await (await page.request.get(path)).json() as Snapshot
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: state.revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  await command({ type: 'scene', name: 'Cellar', cell: 48, originX: 0, originY: 0 })
  const sceneId = ((await (await page.request.get(path)).json()) as Snapshot).scenes[0].id
  await command({ type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Rat', hp: 5, maxHp: 5 }, x: 2, y: 2 })
  await page.goto(base + '/room/' + room.id + '?renderer=canvas')
  await page.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  assert.equal(await page.evaluate(() => (window as unknown as { beholderBoard: { app: { renderer: { name: string } } } }).beholderBoard.app.renderer.name), 'canvas')
  const frame = (await page.locator(boardCanvas).boundingBox())!
  const cellAt = (x: number, y: number) => ({ x: frame.x + 36 + (x + .5) * 48, y: frame.y + 36 + (y + .5) * 48 })
  const rat = cellAt(2, 2)
  await page.mouse.click(rat.x, rat.y)
  await page.getByRole('toolbar', { name: /คำสั่งของ Rat/ }).waitFor()
  await page.mouse.move(rat.x, rat.y)
  await page.mouse.down()
  const to = cellAt(5, 3)
  await page.mouse.move(to.x, to.y, { steps: 6 })
  await page.mouse.up()
  await waitInPage(page, async url => { const s = await (await fetch(url)).json(); return s.scenes[0].tokens[0].x === 5 && s.scenes[0].tokens[0].y === 3 }, path)
  // Something was actually painted: the canvas is not one flat colour.
  const varied = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas.board-canvas')!
    const copy = document.createElement('canvas')
    copy.width = 200; copy.height = 200
    const ctx = copy.getContext('2d')!
    ctx.drawImage(canvas, 0, 0, 200, 200)
    const data = ctx.getImageData(0, 0, 200, 200).data
    const seen = new Set<number>()
    for (let i = 0; i < data.length; i += 16) seen.add(data[i] << 16 | data[i + 1] << 8 | data[i + 2])
    return seen.size
  })
  assert.ok(varied > 5, 'the canvas shows grid and token, not a blank fill (' + varied + ' colours)')
  assert.deepEqual(errors, [])
})

test('0.12: action chips, an Opportunity Attack card, Difficult Terrain, a whisper, a torch and a player undo', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const mira = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Release 0.12 turns', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => (await (await dm.request.get(path)).json()) as Snapshot
  const command = async (page: Page, body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state()).revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  await command(dm, { type: 'scene', name: 'Ford', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Ogre', hp: 50, maxHp: 50, attack: 0, damage: '1d4',
    monsterReference: { statBlock: 'Multiattack. The ogre makes two attacks.\nGreatclub. Melee Attack Roll: +6, reach 5 ft.' } }, x: 4, y: 2 })
  assert.equal((await mira.request.post(base + '/api/join', { data: { invite: room.invite, name: 'Mira', role: 'player' } })).status(), 200)
  const made = await mira.request.post(path + '/commands', { data: { type: 'sheet', kind: 'pc', commandId: randomUUID(), revision: (await state()).revision,
    sheet: { ...blankSheet(), name: 'Lyra', speed: 30, hp: 30, maxHp: 30, inventory: [{ name: 'Torch', description: '', ref: 'srd-5.2.1:equipment:torch' }] } } })
  assert.equal(made.status(), 200)
  const lyra = (await state()).actors.find(actor => actor.name === 'Lyra')!
  const ogre = (await state()).actors.find(actor => actor.name === 'Ogre')!
  await command(mira, { type: 'place', sceneId, actorId: lyra.id, role: 'character', x: 3, y: 2 })
  await command(dm, { type: 'terrain', sceneId, cells: ['2,2', '1,2'], mode: 'difficult' })
  await command(dm, { type: 'combat', sceneId, participants: [lyra.id, ogre.id] })
  for (let i = 0; i < 2 && (await state()).scenes[0].combat!.order[(await state()).scenes[0].combat!.turn].actorId !== lyra.id; i++) await command(dm, { type: 'next', sceneId })
  await dm.goto(base + '/room/' + room.id)
  await mira.goto(base + '/room/' + room.id)
  await mira.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  const frame = (await mira.locator(boardCanvas).boundingBox())!
  const cellAt = (x: number, y: number) => ({ x: frame.x + 36 + (x + .5) * 48, y: frame.y + 36 + (y + .5) * 48 })

  // Lyra's chips are on her turn banner.
  const chips = mira.getByRole('group', { name: 'การกระทำของ Lyra' }).first()
  await chips.getByRole('button', { name: /^Action เหลือ 1\/1/ }).waitFor()
  await chips.getByRole('button', exact('Bonus เหลือ 1/1')).click()
  await waitInPage(mira, async ([url, id]) => (await (await fetch(url as string)).json()).scenes[0].combat.uses?.[id as string]?.bonus === 1, [path, lyra.id] as const)

  // Lyra walks away from the Ogre through Difficult Terrain: 2 rough squares = 20 ft, and the DM gets a card.
  const start = cellAt(3, 2)
  await mira.mouse.move(start.x, start.y)
  await mira.mouse.down()
  const end = cellAt(1, 2)
  await mira.mouse.move(end.x, end.y, { steps: 6 })
  await mira.getByRole('status').filter({ hasText: 'เดิน 20/30 ฟุต' }).waitFor()
  await mira.mouse.up()
  const card = dm.getByRole('alertdialog', { name: 'Opportunity Attack ของ Ogre' })
  await card.waitFor()
  await card.getByRole('button', exact('ผ่าน')).click()
  await card.waitFor({ state: 'detached' })

  // Mira takes her move back with Ctrl+Z (the Bonus Action mark was hers too, but the move is newest).
  await mira.locator(boardCanvas).focus()
  await mira.keyboard.press('Control+z')
  await waitInPage(mira, async ([url, id]) => (await (await fetch(url as string)).json()).scenes[0].tokens.find((token: { actorId: string }) => token.actorId === id).x === 3, [path, lyra.id] as const)
  await mira.getByText(/ย้อนการเดินแล้ว/).first().waitFor()

  // She lights her torch from the bag, and whispers to the DM.
  await openPanel(mira, 'ชีตในห้อง')
  await mira.getByRole('button', exact('Lyra')).click()
  const sheet = mira.getByRole('article', { name: 'ชีต Lyra' })
  await sheet.getByRole('tab', exact('Inventory')).click()
  await sheet.getByRole('button', exact('จุด')).click()
  await waitInPage(mira, async ([url, id]) => (await (await fetch(url as string)).json()).actors.find((actor: { id: string }) => actor.id === id).inventory[0].lit === true, [path, lyra.id] as const)
  await openPanel(mira, 'บันทึกการผจญภัย')
  await mira.getByLabel('ข้อความถึงโต๊ะ').fill('/w DM ฉันแอบหยิบกุญแจ')
  await mira.getByRole('button', exact('ส่ง')).click()
  await openPanel(dm, 'บันทึกการผจญภัย')
  await dm.getByText('ฉันแอบหยิบกุญแจ').waitFor()
})

/** From the lobby, open a new table as DM. With tables already on the shelf the form sits behind "เขียนเรื่องใหม่". */
test('0.13: a wizard turns old spell notes into SRD spells, adds one from the catalog, casts Fireball on the board and heals', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const mira = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Release 0.13 spells', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => (await (await dm.request.get(path)).json()) as Snapshot
  const command = async (page: Page, body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state()).revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  await command(dm, { type: 'scene', name: 'Crypt', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Ghoul A', hp: 30, maxHp: 30 }, x: 6, y: 2 })
  await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Ghoul B', hp: 30, maxHp: 30 }, x: 7, y: 3 })
  assert.equal((await mira.request.post(base + '/api/join', { data: { invite: room.invite, name: 'Mira', role: 'player' } })).status(), 200)
  await command(mira, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Lyra', classLevel: 'Wizard 5', hp: 5, maxHp: 30, spellDC: 15, spellAttack: 7,
    slots: 'L1 4/4, L2 3/3, L3 2/2', spells: 'Cantrips: Fire Bolt. Prepared: Fireball, Cure Wounds' } })
  const lyra = (await state()).actors.find(actor => actor.name === 'Lyra')!
  await command(mira, { type: 'place', sceneId, actorId: lyra.id, role: 'character', x: 0, y: 2 })
  await mira.goto(base + '/room/' + room.id)
  await openPanel(mira, 'ชีตในห้อง')
  await mira.getByRole('button', exact('Lyra')).click()
  const sheet = mira.getByRole('article', { name: 'ชีต Lyra' })
  await sheet.getByRole('tab', exact('Spells')).click()

  // The old free text becomes catalog spells; one more comes from the SRD catalog, filtered to Wizard spells.
  await sheet.getByRole('button', exact('แปลงจากข้อความเดิม')).click()
  await sheet.getByRole('button', exact('ร่าย Fireball')).waitFor()
  await sheet.getByRole('button', exact('เพิ่มเวท')).click()
  const picker = sheet.getByRole('region', exact('คลังเวท SRD'))
  await picker.getByText('เฉพาะเวทของ Wizard').waitFor()
  await picker.getByLabel('ค้นหาเวท').fill('Shield')
  await picker.getByRole('button', exact('ดูเวท Shield')).click()
  await picker.getByRole('button', exact('เพิ่มเวทลงชีต')).click()
  await sheet.getByRole('button', exact('ร่าย Shield')).waitFor()
  await picker.getByRole('button', exact('ปิดคลังเวท')).click()
  assert.deepEqual((await state()).actors.find(actor => actor.id === lyra.id)!.spellbook!.map(entry => entry.id.split(':').pop()).sort(),
    ['cure-wounds', 'fire-bolt', 'fireball', 'shield'])

  // Fireball: place the 20-ft sphere on the board; both ghouls are asked for a DEX save against 8d6, one level 3 slot gone.
  await sheet.getByRole('button', exact('ร่าย Fireball')).click()
  await sheet.getByRole('button', exact('วางพื้นที่บนกระดาน')).click()
  await mira.getByText(/ลากเพื่อวาง Fireball/).waitFor()
  const frame = (await mira.locator(boardCanvas).boundingBox())!
  const cellAt = (x: number, y: number) => ({ x: frame.x + 36 + x * 48, y: frame.y + 36 + y * 48 })
  const from = cellAt(7, 3)
  const to = cellAt(8, 3)
  await mira.mouse.move(from.x, from.y)
  await mira.mouse.down()
  await mira.mouse.move(to.x, to.y, { steps: 5 })
  await mira.mouse.up()
  await waitInPage(mira, async url => (await (await fetch(url)).json()).rolls.filter((roll: { cast?: unknown }) => roll.cast).length === 2, path)
  const after = await state()
  assert.deepEqual(after.rolls.filter(roll => roll.cast).map(roll => [roll.cast!.ability, roll.cast!.dc, roll.cast!.damage]), [['DEX', 15, '8d6'], ['DEX', 15, '8d6']])
  assert.match(after.actors.find(actor => actor.id === lyra.id)!.slots, /L3 1\/2/)

  // Cure Wounds on herself heals at once.
  await sheet.getByRole('button', exact('ร่าย Cure Wounds')).click()
  await sheet.getByRole('button', { name: /^ร่าย Cure Wounds · ช่องระดับ 1/ }).click()
  await waitInPage(mira, async arg => ((await (await fetch(arg.path)).json()).actors.find((actor: { id: string; hp: number }) => actor.id === arg.id)?.hp ?? 0) > 5, { path, id: lyra.id })
  assert.ok((await state()).log!.some(entry => /Lyra ฟื้น \d+ HP จาก Cure Wounds/.test(entry.text)))
  const healed = (await state()).actors.find(actor => actor.id === lyra.id)!.hp

  // Ctrl+Z takes the healing back (her own cast), Ctrl+Y puts it back.
  await mira.locator('body').click({ position: { x: 5, y: 400 } }).catch(() => {})
  await mira.keyboard.press('Control+z')
  await waitInPage(mira, async arg => (await (await fetch(arg.path)).json()).actors.find((actor: { id: string; hp: number }) => actor.id === arg.id)?.hp === 5, { path, id: lyra.id })
  await mira.keyboard.press('Control+y')
  await waitInPage(mira, async arg => (await (await fetch(arg.path)).json()).actors.find((actor: { id: string; hp: number }) => actor.id === arg.id)?.hp === arg.hp, { path, id: lyra.id, hp: healed })

  // The DM's secret note on Lyra's sheet never reaches Mira.
  await dm.goto(base + '/room/' + room.id)
  await openPanel(dm, 'ชีตในห้อง')
  await dm.getByRole('button', exact('Lyra')).click()
  const dmSheet = dm.getByRole('article', { name: 'ชีต Lyra' })
  await dmSheet.getByRole('tab', exact('Notes')).click()
  await dmSheet.getByPlaceholder('เช่น กับดัก ความลับ แผนของศัตรู').fill('ลิชตามล่าเธออยู่')
  await dmSheet.getByRole('button', exact('บันทึกโน้ต')).click()
  await waitInPage(dm, async url => (await (await fetch(url)).json()).actors.some((actor: { dmNotes?: string }) => actor.dmNotes === 'ลิชตามล่าเธออยู่'), path)
  assert.ok(!(await (await mira.request.get(path)).text()).includes('ลิชตามล่า'))
})

test('0.14: the DM drags and deletes walls, sends a handout to one player and presents it; the player\'s map is cut to what they explored', { timeout: 120000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const mira = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const oren = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Release 0.14', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async (page: Page) => (await page.request.get(path)).json() as Promise<Snapshot>
  const command = async (page: Page, body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state(page)).revision } })
    assert.equal(response.status(), 200, await response.text())
    return state(page)
  }
  const sceneId = (await command(dm, { type: 'scene', name: 'Crypt', cell: 48, originX: 0, originY: 0 })).scenes[0].id
  // A wall at x = 6 with a door from y = 3 to 4; Mira west of it.
  await command(dm, { type: 'walls', sceneId, add: [
    { a: { x: 6, y: 0 }, b: { x: 6, y: 3 } }, { a: { x: 6, y: 3 }, b: { x: 6, y: 4 }, door: true }, { a: { x: 6, y: 4 }, b: { x: 6, y: 9 } }] })
  await command(dm, { type: 'visionSettings', sceneId, enabled: true, ambient: 'day' })
  const players: Record<string, string> = {}
  for (const [page, name] of [[mira, 'Mira'], [oren, 'Oren']] as const) {
    const joined = await page.request.post(base + '/api/join', { data: { invite: room.invite, name, role: 'player' } })
    players[name] = ((await joined.json()) as Snapshot).me.id
  }
  const hero = (await command(mira, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Mira Hero' } })).actors[0]
  await command(mira, { type: 'place', sceneId, actorId: hero.id, role: 'character', x: 2, y: 3 })
  for (const page of [dm, mira, oren]) {
    await page.goto(base + '/room/' + room.id)
    await page.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  }
  const walls = async () => (await state(dm)).scenes[0].vision!.walls!
  const at = async (page: Page, x: number, y: number) => {
    const frame = (await page.locator(boardCanvas).boundingBox())!
    return { x: frame.x + 36 + x * 48, y: frame.y + 36 + y * 48 }
  }

  // Walls: drag the corner where the upper wall meets the door one square east; both ends go with it.
  await dm.getByRole('button', exact('เครื่องมือฉาก')).click()
  const tools = dm.getByRole('toolbar', { name: 'เครื่องมือฉาก' })
  await tools.getByRole('button', exact('เลือกผนัง')).click()
  const corner = await at(dm, 6, 3)
  const east = await at(dm, 7, 3)
  await dm.mouse.move(corner.x, corner.y)
  await dm.mouse.down()
  await dm.mouse.move((corner.x + east.x) / 2, corner.y, { steps: 4 })
  await dm.mouse.move(east.x, east.y, { steps: 4 })
  await dm.mouse.up()
  await waitInPage(dm, async url => (await (await fetch(url)).json()).scenes[0].vision.walls.some((wall: { b: { x: number } }) => wall.b.x === 7), path)
  const moved = await walls()
  assert.deepEqual(moved.find(wall => !wall.door && wall.a.y === 0)!.b, { x: 7, y: 3 }, 'the upper wall stretched')
  assert.deepEqual(moved.find(wall => wall.door)!.a, { x: 7, y: 3 }, 'the door moved with it, so the room stays closed')
  // A box round the lower wall selects it; Delete removes it; Ctrl+Z puts it back.
  const from = await at(dm, 5.5, 3.8)
  const to = await at(dm, 6.5, 9.3)
  await dm.mouse.move(from.x, from.y)
  await dm.mouse.down()
  await dm.mouse.move(to.x, to.y, { steps: 6 })
  await dm.mouse.up()
  await tools.getByRole('status').filter({ hasText: 'เลือกผนังแล้ว 1 เส้น' }).waitFor()
  await dm.screenshot({ path: '.data/0.14-walls-selected.png' })
  await dm.keyboard.press('Delete')
  await waitInPage(dm, async url => (await (await fetch(url)).json()).scenes[0].vision.walls.length === 2, path)
  await dm.keyboard.press('Control+z')
  await waitInPage(dm, async url => (await (await fetch(url)).json()).scenes[0].vision.walls.length === 3, path)
  await tools.getByRole('button', exact('เลือกผนัง')).click()

  // Cutscene (0.19: the DM's only): text, a Canva link and two slides; players have no Cutscene panel.
  await dm.getByRole('button', exact('เครื่องมือฉาก')).click()
  await tools.waitFor({ state: 'detached' })
  const slidePng = async (color: string) => (await import('sharp')).default({ create: { width: 320, height: 180, channels: 3, background: color } }).png().toBuffer()
  await openPanel(dm, 'นำเสนอ')
  await dm.getByRole('button', exact('+ Cutscene')).click()
  const form = dm.getByRole('dialog', { name: 'Cutscene ใหม่' })
  await form.getByLabel('หัวข้อ').fill('จดหมายจากท่านเคานต์')
  await form.getByLabel('ข้อความ').fill('พบข้าที่ประตูเมืองตอนรุ่งสาง')
  await form.getByLabel('ลิงก์ Canva (ไม่บังคับ)').fill('https://www.canva.com/design/DAF1abc/edit')
  await form.getByText('ลิงก์นี้เป็นลิงก์แก้ไข', { exact: false }).waitFor()
  await form.getByLabel('ลิงก์ Canva (ไม่บังคับ)').fill('https://www.canva.com/design/DAF1abc/Xy-9/view?utm_source=share')
  await form.getByLabel('เพิ่มภาพสไลด์').setInputFiles([
    { name: '02.png', mimeType: 'image/png', buffer: await slidePng('#3a6a9a') }, { name: '01.png', mimeType: 'image/png', buffer: await slidePng('#9a3a3a') }])
  await form.getByText('จะเพิ่ม 2 หน้า', { exact: false }).waitFor()
  await form.getByRole('button', exact('สร้าง Cutscene')).click()
  // The size question opens over the form: Escape closes the question only, and the form keeps what was typed.
  await dm.getByRole('dialog', { name: 'เลือกความละเอียดภาพ' }).waitFor()
  await dm.keyboard.press('Escape')
  await dm.getByRole('dialog', { name: 'เลือกความละเอียดภาพ' }).waitFor({ state: 'detached' })
  assert.equal(await form.getByLabel('หัวข้อ').inputValue(), 'จดหมายจากท่านเคานต์')
  await form.getByRole('button', exact('สร้าง Cutscene')).click()
  await confirmImageScale(dm)
  await form.waitFor({ state: 'detached' })
  await waitInPage(dm, async url => (await (await fetch(url)).json()).handouts?.[0]?.slides?.length === 2, path)
  assert.equal((await state(mira)).handouts?.length ?? 0, 0, 'players get no Cutscene until it is presented')
  assert.equal(await mira.getByRole('button', exact('นำเสนอ')).count(), 0, 'no นำเสนอ panel for players')
  // Presenting: Mira sees page 1 full screen with the Canva frame locked; the DM turns to page 2 and she follows.
  await dm.getByRole('button', exact('นำเสนอ จดหมายจากท่านเคานต์')).click()
  const show = mira.getByRole('dialog', { name: 'DM กำลังนำเสนอ · จดหมายจากท่านเคานต์' })
  await show.getByRole('img', exact('จดหมายจากท่านเคานต์ · หน้า 1')).waitFor()
  // 0.24: the Canva frame opens on the DM's page (#1) and follows the DM's page buttons.
  assert.equal(await show.locator('.handout-canva.locked iframe').getAttribute('src'), 'https://www.canva.com/design/DAF1abc/Xy-9/view?embed#1')
  await show.getByText('พบข้าที่ประตูเมืองตอนรุ่งสาง').waitFor()
  const bar = dm.getByRole('region', exact('กำลังนำเสนอ Cutscene'))
  await bar.getByRole('button', exact('หน้าถัดไป')).click()
  await show.getByRole('img', exact('จดหมายจากท่านเคานต์ · หน้า 2')).waitFor()
  assert.equal(await show.locator('.handout-canva.locked iframe').getAttribute('src'), 'https://www.canva.com/design/DAF1abc/Xy-9/view?embed#2')
  await mira.screenshot({ path: '.data/0.19-cutscene.png' })
  // Mira closes it, then opens it again while the DM is still presenting.
  await show.getByRole('button', exact('ปิด')).click()
  await show.waitFor({ state: 'detached' })
  await mira.getByRole('button', exact('ดู Cutscene ที่ DM กำลังนำเสนอ')).click()
  await show.getByRole('img', exact('จดหมายจากท่านเคานต์ · หน้า 2')).waitFor()
  await bar.getByRole('button', exact('หยุดนำเสนอ')).click()
  await show.waitFor({ state: 'detached' })
  assert.equal(await mira.getByRole('button', exact('ดู Cutscene ที่ DM กำลังนำเสนอ')).count(), 0)

  // 0.24: the version sits in the top bar for DM and players, uncovered, to quote in reports.
  for (const page of [dm, mira]) {
    const version = page.locator('.hud-version')
    assert.equal(await version.textContent(), 'v' + appVersion)
    const box = (await version.boundingBox())!
    const atPoint = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.className, [box.x + box.width / 2, box.y + box.height / 2])
    assert.equal(atPoint, 'hud-version', 'nothing covers the version')
  }
  // The map: Mira's copy is black beyond the door; the DM's is whole.
  const sharp = (await import('sharp')).default
  const map = await sharp({ create: { width: 14 * 48, height: 9 * 48, channels: 3, background: '#ffffff' } }).png().toBuffer()
  const upload = await dm.request.put(path + '/scenes/' + sceneId + '/map', { headers: { 'Content-Type': 'image/png' }, data: map })
  assert.equal(upload.status(), 204)
  const mapId = (await state(dm)).scenes[0].map!.id
  const pixel = async (bytes: Buffer, x: number, y: number) => {
    const { data, info } = await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    return data[(Math.round(y) * info.width + Math.round(x)) * info.channels]
  }
  const mine = await mira.request.get(path + '/maps/' + mapId)
  assert.equal(mine.headers()['content-type'], 'image/jpeg')
  const bytes = await mine.body()
  assert.ok(await pixel(bytes, 2.5 * 48, 3.5 * 48) > 240, 'her room is on her map')
  assert.ok(await pixel(bytes, 11.5 * 48, 3.5 * 48) < 20, 'behind the shut door is black')
  assert.equal((await dm.request.get(path + '/maps/' + mapId)).headers()['content-type'], 'image/webp')
  // Her board fetched the cut copy too.
  await waitInPage(mira, async id => performance.getEntriesByType('resource').some(entry => entry.name.includes('/maps/' + id + '?seen=')), mapId, 15000)
  await mira.waitForTimeout(500)
  await mira.screenshot({ path: '.data/0.14-mira-map.png' })
})

test('0.20: token card and AC badge, temporary AC, group HP, ongoing damage and music for the table', { timeout: 120000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const mira = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Release 0.20', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => (await dm.request.get(path)).json() as Promise<Snapshot>
  const command = async (page: Page, body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state()).revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  await command(dm, { type: 'scene', name: 'Ford', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  await command(dm, { type: 'activate', sceneId })
  await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Gob A', hp: 20, maxHp: 20, ac: 13 }, x: 6, y: 2 })
  await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Gob B', hp: 20, maxHp: 20, ac: 13 }, x: 7, y: 2 })
  assert.equal((await mira.request.post(base + '/api/join', { data: { invite: room.invite, name: 'Mira', role: 'player' } })).status(), 200)
  await command(mira, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Lyra', ac: 14, hp: 20, maxHp: 20 } })
  const lyra = (await state()).actors.find(actor => actor.name === 'Lyra')!
  await command(mira, { type: 'place', sceneId, actorId: lyra.id, role: 'character', x: 2, y: 2 })
  const actorNamed = async (name: string) => (await state()).actors.find(actor => actor.name === name)!

  await dm.goto(base + '/room/' + room.id)
  await mira.goto(base + '/room/' + room.id)
  const cells = async (page: Page) => {
    const frame = (await page.locator(boardCanvas + '[data-renderer=pixi]').boundingBox())!
    return (x: number, y: number) => ({ x: frame.x + 36 + (x + .5) * 48, y: frame.y + 36 + (y + .5) * 48 })
  }
  await dm.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  await mira.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  const dmCell = await cells(dm)
  const miraCell = await cells(mira)

  // Resting the mouse on a token shows its card: the DM sees the goblin's AC, a player does not.
  await dm.mouse.move(dmCell(6, 2).x, dmCell(6, 2).y)
  const dmCard = dm.getByRole('complementary', { name: 'การ์ด Gob A' })
  await dmCard.getByText('AC 13').waitFor()
  await mira.mouse.move(miraCell(6, 2).x, miraCell(6, 2).y)
  const miraCard = mira.getByRole('complementary', { name: 'การ์ด Gob A' })
  await miraCard.waitFor()
  assert.equal(await miraCard.getByText(/AC \d/).count(), 0, 'no monster AC for players')
  await mira.mouse.move(miraCell(2, 2).x, miraCell(2, 2).y)
  await mira.getByRole('complementary', { name: 'การ์ด Lyra' }).getByText('AC 14').waitFor()

  // Mira raises Lyra's AC by 2 until her next turn from the token wheel.
  await mira.mouse.click(miraCell(2, 2).x, miraCell(2, 2).y)
  const wheel = mira.getByRole('toolbar', exact('คำสั่งของ Lyra'))
  await wheel.waitFor()
  for (let page = 0; page < 4 && !(await wheel.getByRole('button', exact('AC')).count()); page++) await wheel.getByRole('button', exact('หน้าถัดไปของคำสั่ง')).click()
  await wheel.getByRole('button', exact('AC')).click()
  await mira.getByRole('group', { name: 'AC ของ Lyra' }).getByRole('button', exact('AC +2')).click()
  await waitInPage(mira, async url => (await (await fetch(url)).json()).actors.find((actor: { name: string }) => actor.name === 'Lyra').effects?.some((effect: { ac?: number }) => effect.ac === 2), path)
  await mira.getByRole('group', { name: 'AC ของ Lyra' }).getByText('AC 16').waitFor()
  await mira.keyboard.press('Escape')

  // The DM box-selects both goblins and takes 5 HP from each at once.
  const from = dmCell(5.2, 1.2)
  const to = dmCell(7.8, 2.8)
  await dm.mouse.move(from.x, from.y)
  await dm.mouse.down()
  await dm.waitForTimeout(400)
  await dm.mouse.move(to.x, to.y, { steps: 6 })
  await dm.mouse.up()
  const group = dm.getByRole('form', { name: 'ปรับ HP 2 ตัว' })
  await group.getByLabel('ปรับ HP ทุกตัวที่เลือก').fill('-5')
  await group.getByLabel('ปรับ HP ทุกตัวที่เลือก').press('Enter')
  await waitInPage(dm, async url => (await (await fetch(url)).json()).actors.filter((actor: { name: string; hp: number }) => actor.name.startsWith('Gob') && actor.hp === 15).length === 2, path)
  // A click on an empty square drops the selection.
  await dm.mouse.click(dmCell(3, 6).x, dmCell(3, 6).y)
  await group.waitFor({ state: 'detached' })

  // Ongoing damage from the wheel's conditions: Bleeding 1d4 at the start of Gob A's turn.
  await dm.mouse.click(dmCell(6, 2).x, dmCell(6, 2).y)
  const dmWheel = dm.getByRole('toolbar', exact('คำสั่งของ Gob A'))
  await dmWheel.waitFor()
  for (let page = 0; page < 4 && !(await dmWheel.getByRole('button', exact('สภาพ')).count()); page++) await dmWheel.getByRole('button', exact('หน้าถัดไปของคำสั่ง')).click()
  await dmWheel.getByRole('button', exact('สภาพ')).click()
  const ongoing = dm.getByRole('form', { name: 'ความเสียหายต่อเนื่องของ Gob A' })
  await ongoing.getByRole('button', exact('ใส่')).click()
  await waitInPage(dm, async url => (await (await fetch(url)).json()).actors.find((actor: { name: string }) => actor.name === 'Gob A').effects?.some((effect: { damage?: { formula: string } }) => effect.damage?.formula === '1d4'), path)
  assert.equal((await actorNamed('Gob A')).effects!.find(effect => effect.damage)!.condition, 'Bleeding')
  await dm.keyboard.press('Escape')

  // Music: the DM uploads a song and plays it; Mira's table shows what is playing.
  await openPanel(dm, 'เพลงประกอบ')
  await dm.getByLabel('อัปโหลดเพลง').setInputFiles({ name: 'tavern.mp3', mimeType: 'audio/mpeg', buffer: Buffer.concat([Buffer.from('ID3'), Buffer.alloc(2048)]) })
  await dm.getByRole('button', exact('เล่น tavern')).click()
  await waitInPage(dm, async url => Boolean((await (await fetch(url)).json()).music?.playing), path)
  await mira.getByRole('group', { name: 'เพลงที่เล่นอยู่' }).getByText('tavern').waitFor()
})

test('0.21: the DM hides a monster on the DM layer, reveals it, locks and hides layers; players see only what they should', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const mira = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Release 0.21', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async (page: Page = dm) => (await page.request.get(path)).json() as Promise<Snapshot>
  const command = async (page: Page, body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state()).revision } })
    return response
  }
  await command(dm, { type: 'scene', name: 'Crypt', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  await command(dm, { type: 'activate', sceneId })
  await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Ghast', hp: 20, maxHp: 20 }, x: 5, y: 2 })
  assert.equal((await mira.request.post(base + '/api/join', { data: { invite: room.invite, name: 'Mira', role: 'player' } })).status(), 200)
  await command(mira, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Lyra' } })
  const lyra = (await state()).actors.find(actor => actor.name === 'Lyra')!
  await command(mira, { type: 'place', sceneId, actorId: lyra.id, role: 'character', x: 2, y: 2 })
  const miraSees = async (name: string) => (await state(mira)).publicActors.some(actor => actor.name === name)

  await dm.goto(base + '/room/' + room.id)
  const canvas = dm.locator(boardCanvas + '[data-renderer=pixi]')
  await canvas.waitFor()
  const frame = (await canvas.boundingBox())!
  const cell = (x: number, y: number) => ({ x: frame.x + 36 + (x + .5) * 48, y: frame.y + 36 + (y + .5) * 48 })
  const pageFor = async (wheel: ReturnType<Page['getByRole']>, name: string) => {
    for (let page = 0; page < 4 && !(await wheel.getByRole('button', exact(name)).count()); page++) await wheel.getByRole('button', exact('หน้าถัดไปของคำสั่ง')).click()
  }

  // Move the Ghast to the DM layer from its wheel: it leaves Mira's table entirely.
  await dm.mouse.click(cell(5, 2).x, cell(5, 2).y)
  const wheel = dm.getByRole('toolbar', exact('คำสั่งของ Ghast'))
  await wheel.waitFor()
  await pageFor(wheel, 'ย้ายชั้น')
  await wheel.getByRole('button', exact('ย้ายชั้น')).click()
  await dm.getByRole('group', { name: 'ย้ายไปชั้น' }).getByRole('button', exact('DM')).click()
  await waitInPage(dm, async url => (await (await fetch(url)).json()).scenes[0].tokens.some((token: { layer?: string }) => token.layer === 'dm'), path)
  assert.equal(await miraSees('Ghast'), false)
  assert.equal(await miraSees('Lyra'), true)

  // Reveal it in one click.
  await pageFor(wheel, 'เผยตัว')
  await wheel.getByRole('button', exact('เผยตัว')).click()
  await waitInPage(dm, async url => (await (await fetch(url)).json()).scenes[0].tokens.every((token: { layer?: string }) => !token.layer), path)
  assert.equal(await miraSees('Ghast'), true)
  await dm.keyboard.press('Escape')

  // The layer panel: lock the board (nothing moves, players included), then hide it from players.
  await dm.getByRole('button', exact('Layers')).click()
  const panel = dm.getByRole('group', { name: 'Layers' })
  await panel.getByRole('button', exact('ล็อกชั้น กระดาน')).click()
  await waitInPage(dm, async url => ((await (await fetch(url)).json()).scenes[0].layers?.locked ?? []).includes('board'), path)
  const token = (await state()).scenes[0].tokens.find(item => item.actorId === lyra.id)!
  assert.equal((await command(mira, { type: 'move', sceneId, tokenId: token.id, x: 3, y: 2 })).status(), 400)
  await panel.getByRole('button', exact('ปลดล็อกชั้น กระดาน')).click()
  await panel.getByRole('button', exact('ซ่อนชั้น กระดาน จากผู้เล่น')).click()
  await waitInPage(dm, async url => ((await (await fetch(url)).json()).scenes[0].layers?.hidden ?? []).includes('board'), path)
  assert.equal(await miraSees('Ghast'), false, 'the board layer hidden: the Ghast is gone again')
  assert.equal(await miraSees('Lyra'), true, 'her own token stays')
  // "Layers ที่เลือกอยู่" decides where the next piece goes.
  await panel.getByRole('radio', exact('DM')).check()
  await dm.getByRole('button', exact('Layers')).getByText('DM').waitFor()
  await panel.getByRole('button', exact('แสดงชั้น กระดาน จากผู้เล่น')).click()
})

test('0.21: a player starts from a ready-made wizard at level 5 and gets a full sheet with gear and spells', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1280, height: 850 } })
  const mira = await seat(browser, { viewport: { width: 1280, height: 850 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Pregens', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  assert.equal((await mira.request.post(base + '/api/join', { data: { invite: room.invite, name: 'Mira', role: 'player' } })).status(), 200)
  await mira.goto(base + '/room/' + room.id)
  await openPanel(mira, 'ชีตในห้อง')
  await mira.getByRole('button', exact('+ ตัวละคร')).click()
  const wizard = mira.getByRole('dialog', { name: 'สร้างตัวละคร' })
  await wizard.getByRole('button', { name: /^เริ่มจากตัวละครสำเร็จรูป/ }).click()
  const picker = wizard.getByRole('group', { name: 'ตัวละครสำเร็จรูป' })
  assert.equal(await picker.getByRole('button', { name: /^เลือก / }).count(), 12)
  await picker.getByLabel('เลเวลเริ่มต้น').selectOption('5')
  await picker.getByRole('button', exact('เลือก Fizzwick Brassgear')).click()
  await picker.getByRole('button', exact('ใช้ตัวละครนี้')).click()
  await wizard.waitFor({ state: 'detached' })
  await waitInPage(mira, async url => (await (await fetch(url)).json()).actors.some((actor: { name: string }) => actor.name === 'Fizzwick Brassgear'), path)
  const sheet = (await (await mira.request.get(path)).json() as Snapshot).actors.find(actor => actor.name === 'Fizzwick Brassgear')!
  assert.equal(sheet.classLevel, 'Wizard 5')
  assert.equal(sheet.subclass, 'Evoker')
  assert.ok(sheet.spellbook!.some(entry => entry.id === 'srd-5.2.1:spell:fireball'))
  assert.ok(sheet.inventory!.some(item => item.name === 'Quarterstaff'))
  assert.match(sheet.slots, /L3 2\/2/)
})

test('0.22: rail names, the นำเสนอ panel, resizing a token by its handle with a foot label, attack pace and table status', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1280, height: 850 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Release 0.22', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => (await dm.request.get(path)).json() as Promise<Snapshot>
  const command = async (body: Record<string, unknown>) => {
    const response = await dm.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state()).revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  await command({ type: 'scene', name: 'Keep', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  await command({ type: 'activate', sceneId })
  await command({ type: 'place', sceneId, kind: 'pc', sheet: { ...blankSheet(), name: 'Bram' }, x: 4, y: 3 })
  await dm.goto(base + '/room/' + room.id)

  // Names next to the rail icons; แผนที่โลก and นำเสนอ are easy to find.
  const rail = dm.getByRole('navigation', { name: 'ระบบในห้อง' })
  await rail.locator('.hud-rail-name', { hasText: 'แผนที่โลก' }).waitFor()
  await rail.locator('.hud-rail-name', { hasText: 'นำเสนอ' }).waitFor()
  await openPanel(dm, 'นำเสนอ')
  await dm.locator('.handouts-lead').waitFor()

  // Pick Bram and drag the corner handle out: the label counts whole feet, and the token keeps its rules size.
  const canvas = dm.locator(boardCanvas + '[data-renderer=pixi]')
  await canvas.waitFor()
  const frame = (await canvas.boundingBox())!
  await dm.mouse.click(frame.x + 36 + 4.5 * 48, frame.y + 36 + 3.5 * 48)
  const handle = dm.locator('.transform-handle[data-handle=se]')
  await handle.waitFor()
  const box = (await handle.boundingBox())!
  await dm.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await dm.mouse.down()
  await dm.mouse.move(box.x + box.width / 2 + 24, box.y + box.height / 2 + 24, { steps: 6 })
  await dm.locator('.transform-label').filter({ hasText: /^\d+ ฟุต$/ }).waitFor()
  await dm.mouse.up()
  await waitInPage(dm, async url => ((await (await fetch(url)).json()).scenes[0].tokens[0].size ?? 0) > 5, path)
  const after = await state()
  assert.ok(Number.isInteger(after.scenes[0].tokens[0].size))
  assert.equal(after.actors[0].size, 'Medium', 'rules unchanged')

  // Attack pace and table status live in the display settings.
  await openPanel(dm, 'ตั้งค่าการแสดงผล')
  await dm.getByLabel('จังหวะการโจมตี').selectOption('slow')
  assert.equal(await dm.evaluate(() => JSON.parse(localStorage.getItem('beholder.prefs') ?? '{}').attackPace), 'slow')
  const status = dm.locator('.table-status')
  await status.getByText(/คำสั่งใน 30 นาทีล่าสุด/).waitFor()
  await dm.locator('.hud-ping').waitFor()
})

test('0.23: the dice bar: one-click d20, a pool by keys, character rolls, saved formulas and the DM secret switch', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1280, height: 850 } })
  const mira = await seat(browser, { viewport: { width: 1280, height: 850 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Release 0.23', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => (await dm.request.get(path)).json() as Promise<Snapshot>
  const command = async (page: Page, body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state()).revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  await command(dm, { type: 'scene', name: 'Hall', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  await command(dm, { type: 'activate', sceneId })
  assert.equal((await mira.request.post(base + '/api/join', { data: { invite: room.invite, name: 'Mira', role: 'player' } })).status(), 200)
  await command(mira, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Nim', abilities: { ...blankSheet().abilities, DEX: 16 } } })
  const nim = (await state()).actors.find(actor => actor.name === 'Nim')!
  await command(mira, { type: 'place', sceneId, actorId: nim.id, role: 'character', x: 2, y: 2 })
  const rolls = async () => (await state()).rolls

  await mira.goto(base + '/room/' + room.id)
  const bar = mira.getByRole('region', { name: 'แถบลูกเต๋า' })
  await bar.waitFor()
  // The big d20 is one click.
  await bar.getByRole('button', exact('ทอย 1d20')).click()
  await waitInPage(mira, async url => (await (await fetch(url)).json()).rolls.some((roll: { formula: string }) => roll.formula === '1d20'), path)
  await lastRoll(mira, 'ทอยเต๋า')
  // D opens the menu; 2, 2 and Enter roll 2d6 from the keyboard.
  await mira.locator('body').click({ position: { x: 5, y: 300 } })
  await mira.keyboard.press('d')
  const menu = mira.getByRole('dialog', { name: 'เมนูลูกเต๋า' })
  await menu.waitFor()
  await mira.keyboard.press('2')
  await mira.keyboard.press('2')
  await bar.getByRole('button', exact('ทอย 2d6')).waitFor()
  await mira.keyboard.press('Enter')
  await waitInPage(mira, async url => (await (await fetch(url)).json()).rolls.some((roll: { formula: string; faces: number[] }) => roll.formula === '2d6' && roll.faces.length === 2), path)
  // The character tab rolls Nim's DEX check without the sheet.
  await menu.getByRole('tab', exact('ตัวละคร')).click()
  await menu.getByRole('button', exact('DEX check')).click()
  await waitInPage(mira, async url => (await (await fetch(url)).json()).rolls.some((roll: { label: string }) => /DEX check · Nim/.test(roll.label)), path)
  // A saved formula stays with the sheet and rolls by name.
  await menu.getByRole('tab', exact('สูตร')).click()
  await menu.getByLabel('ชื่อสูตร').fill('Sneak Attack')
  await menu.getByLabel('สูตรที่จะบันทึก').fill('1d6')
  await menu.getByRole('button', exact('บันทึกสูตร')).click()
  await menu.getByRole('button', { name: /^Sneak Attack/ }).click()
  await waitInPage(mira, async url => (await (await fetch(url)).json()).rolls.some((roll: { label: string }) => roll.label === 'Sneak Attack · Nim'), path)
  assert.deepEqual((await state()).actors.find(actor => actor.id === nim.id)!.savedRolls, [{ name: 'Sneak Attack', formula: '1d6' }])
  assert.ok((await rolls()).length >= 4)

  // Unpinned, the bar tucks away to one small die and comes back when the mouse is near.
  await mira.getByRole('button', exact('ย่อเมนูลูกเต๋า')).click()
  await bar.getByRole('button', exact('เปิดแถบลูกเต๋าค้างไว้')).click()
  await mira.mouse.move(640, 150)
  await mira.locator('.dice-bar.tucked').waitFor()
  await mira.getByRole('button', exact('แสดงแถบลูกเต๋า')).waitFor()
  await bar.getByRole('button', exact('ทอย 1d20')).waitFor({ state: 'hidden' })
  const peek = (await mira.getByRole('button', exact('แสดงแถบลูกเต๋า')).boundingBox())!
  await mira.mouse.move(peek.x + peek.width / 2, peek.y - 20)
  await mira.locator('.dice-bar.shown').waitFor()
  // It moves to the right edge (and back), standing as a column.
  await bar.getByRole('button', exact('ย้ายแถบลูกเต๋าไปขอบขวา')).click()
  await mira.locator('.dice-bar.edge-right').waitFor()
  const column = (await mira.locator('.dice-bar .dice-row').boundingBox())!
  assert.ok(column.height > column.width, 'the right-edge bar is a column')
  await bar.getByRole('button', exact('ย้ายแถบลูกเต๋าไปขอบล่าง')).click()
  await mira.locator('.dice-bar.edge-bottom').waitFor()

  // The DM's secret switch sits on the bar: a secret roll never reaches Mira.
  await dm.goto(base + '/room/' + room.id)
  const dmBar = dm.getByRole('region', { name: 'แถบลูกเต๋า' })
  await dmBar.getByRole('button', exact('ทอยลับ')).getByText('ทุกคนเห็น').waitFor()
  await dmBar.getByRole('button', exact('ทอยลับ')).click()
  await dmBar.getByRole('button', exact('ทอยลับ')).getByText('เห็นแค่ DM').waitFor()
  await dmBar.getByRole('button', exact('ทอย 1d20')).click()
  await waitInPage(dm, async url => (await (await fetch(url)).json()).rolls.some((roll: { privateTo?: string }) => roll.privateTo), path)
  await lastRoll(dm, 'เห็นแค่ DM')
  assert.ok(!(await mira.locator('.dice-bar [role=status]').ariaSnapshot()).includes('เห็นแค่ DM'))
  assert.ok(!(await (await mira.request.get(path)).json() as Snapshot).rolls.some(roll => roll.privateTo), 'Mira gets no secret roll')
})

/** 0.20: every picture upload asks for its size first; keep the default 100 %. */
async function confirmImageScale(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'เลือกความละเอียดภาพ' })
  await dialog.getByRole('button', { name: 'อัปโหลด', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
}

test('0.31: on a phone, lifting the finger from a long press keeps the token menu open and runs nothing', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Release 0.31 touch', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => (await (await dm.request.get(path)).json()) as Snapshot
  const command = async (body: Record<string, unknown>) => {
    const response = await dm.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state()).revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  await command({ type: 'scene', name: 'Touch', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  // Low on the screen: the menu opening at the finger is pushed up, so one of its items ends up under the finger.
  await command({ type: 'place', sceneId, kind: 'pc', x: 2, y: 11, sheet: { ...blankSheet(), name: 'Tess', attacks: [{ name: 'Shortsword', bonus: 5, damage: '1d6+3', notes: 'Light, Finesse' }] } })
  await command({ type: 'place', sceneId, kind: 'monster', x: 3, y: 11, sheet: { ...blankSheet('monster'), name: 'Gob', hp: 50, maxHp: 50, ac: 10 } })
  const tess = (await state()).actors.find(actor => actor.name === 'Tess')!
  const gob = (await state()).actors.find(actor => actor.name === 'Gob')!
  await command({ type: 'combat', sceneId, participants: [tess.id, gob.id] })
  for (let i = 0; i < 3 && (await state()).scenes[0].combat!.order[(await state()).scenes[0].combat!.turn].actorId !== tess.id; i++) await command({ type: 'next', sceneId })
  await dm.goto(base + '/room/' + room.id)
  const canvas = dm.locator(boardCanvas + '[data-renderer=pixi]')
  await canvas.waitFor()
  // The sheet tucks away so nothing but the board is under the finger.
  const toggle = dm.locator('.action-bar-toggle[aria-expanded=true]')
  if (await toggle.count()) await toggle.tap()
  const sent: string[] = []
  dm.on('request', request => { if (request.url().endsWith('/commands') && request.postDataJSON()?.type === 'useAction') sent.push(request.postDataJSON().actionId) })
  const frame = (await canvas.boundingBox())!
  const [cx, cy] = (await canvas.getAttribute('data-camera'))!.split(',').map(Number)
  const zoom = Number(await canvas.getAttribute('data-zoom'))
  const at = { x: frame.x + cx + 3.5 * 48 * zoom, y: frame.y + cy + 11.5 * 48 * zoom }
  // A real long press: touch down, hold past the long-press time, lift at the same spot (no second tap).
  const cdp = await dm.context().newCDPSession(dm)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] })
  const menu = dm.locator('.context-popover')
  await menu.getByRole('button', { name: /Shortsword · ● Attack/ }).waitFor()
  await dm.waitForTimeout(150)
  const under = await dm.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.context-popover button')?.textContent ?? '', at)
  assert.ok(under, 'no menu item under the finger: the check would prove nothing')
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await dm.waitForTimeout(800)
  assert.deepEqual(sent, [], 'lifting the finger ran a menu item')
  assert.equal(await menu.count(), 1, 'the menu closed when the finger lifted')
  // A deliberate tap on an item does run it.
  await menu.getByRole('button', { name: /Shortsword · ● Attack/ }).tap()
  await waitInPage(dm, async url => (await (await fetch(url)).json()).rolls.some((roll: { label: string }) => roll.label.includes('Shortsword')), path)
  assert.deepEqual(sent.length, 1)
})

/** 0.32: the screen point of a grid square's centre on a page's board (camera and zoom from the canvas). */
async function squareAt(page: Page, x: number, y: number) {
  const canvas = page.locator(boardCanvas + '[data-renderer=pixi]')
  await canvas.waitFor()
  const frame = (await canvas.boundingBox())!
  const [cx, cy] = (await canvas.getAttribute('data-camera'))!.split(',').map(Number)
  const zoom = Number(await canvas.getAttribute('data-zoom'))
  return { x: frame.x + cx + (x + .5) * 48 * zoom, y: frame.y + cy + (y + .5) * 48 * zoom }
}
const useActionSent = (page: Page) => page.waitForRequest(request => request.url().endsWith('/commands') && request.postDataJSON()?.type === 'useAction')

test('0.32: a wizard casts from the Action Bar: upcast Magic Missile with darts on one goblin, Fireball placed on the board, Concentration ended from the chip', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const mira = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Release 0.32 spells', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => (await (await dm.request.get(path)).json()) as Snapshot
  const command = async (page: Page, body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state()).revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  await command(dm, { type: 'scene', name: 'Tower', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Goblin A', hp: 60, maxHp: 60 }, x: 5, y: 2 })
  await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Goblin B', hp: 60, maxHp: 60 }, x: 6, y: 4 })
  assert.equal((await mira.request.post(base + '/api/join', { data: { invite: room.invite, name: 'Mira', role: 'player' } })).status(), 200)
  const spell = (slug: string) => 'srd-5.2.1:spell:' + slug
  await command(mira, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Lyra', classLevel: 'Wizard 5', proficiency: 3, hp: 30, maxHp: 30, spellDC: 15, spellAttack: 7,
    slots: 'L1 4/4, L2 3/3, L3 2/2', spellbook: [{ id: spell('fire-bolt') }, { id: spell('magic-missile'), prepared: true }, { id: spell('fireball'), prepared: true },
      { id: spell('hold-person'), prepared: true }, { id: spell('detect-magic'), prepared: true }] } })
  const snapshot = await state()
  const lyra = snapshot.actors.find(actor => actor.name === 'Lyra')!
  const [goblinA, goblinB] = ['Goblin A', 'Goblin B'].map(name => snapshot.actors.find(actor => actor.name === name)!)
  await command(mira, { type: 'place', sceneId, actorId: lyra.id, role: 'character', x: 1, y: 2 })
  await mira.goto(base + '/room/' + room.id)
  const lyraAt = await squareAt(mira, 1, 2)
  await mira.mouse.click(lyraAt.x, lyraAt.y)
  const bar = mira.getByRole('region', exact('Action Bar ของ Lyra'))
  const spells = bar.getByRole('group', exact('เวท'))
  // The spell group: cantrip and prepared spells with a level badge, and Concentration / Ritual marks.
  await spells.getByRole('button', exact('Magic Missile')).waitFor()
  assert.match(await spells.getByRole('button', exact('Hold Person')).innerText(), /2\s*Hold Person\s*◎/)
  assert.match(await spells.getByRole('button', exact('Detect Magic')).innerText(), /Ⓡ/)

  // Magic Missile at level 3: five darts; clicking the same goblin again sends another dart.
  await spells.getByRole('button', exact('Magic Missile')).click()
  const panel = bar.getByRole('group', exact('ตัวเลือก Magic Missile'))
  await panel.getByRole('radio', { name: /^L3 · เหลือ 2\/2/ }).click()
  await panel.getByText('5 ลูก', { exact: false }).waitFor()
  await panel.getByRole('button', exact('เลือกเป้า')).click()
  const hud = mira.getByRole('region', exact('เลือกเป้า · Magic Missile'))
  await hud.getByText('ลูก 0/5').waitFor()
  const aAt = await squareAt(mira, 5, 2)
  const bAt = await squareAt(mira, 6, 4)
  for (const at of [aAt, aAt, bAt, aAt, bAt]) { await mira.mouse.click(at.x, at.y); await mira.waitForTimeout(250) }
  await hud.getByText('ลูก 5/5').waitFor()
  await hud.getByText('×3').waitFor()
  const missile = useActionSent(mira)
  await mira.keyboard.press('Enter')
  const missileBody = (await missile).postDataJSON()
  assert.equal(missileBody.actionId, 'spell:' + spell('magic-missile'))
  assert.deepEqual(missileBody.options, { slotLevel: 3 })
  assert.deepEqual([...missileBody.targetIds].sort(), [goblinA.id, goblinA.id, goblinA.id, goblinB.id, goblinB.id].sort())
  await waitInPage(mira, async arg => /L3 1\/2/.test((await (await fetch(arg.path)).json()).actors.find((actor: { id: string }) => actor.id === arg.id).slots), { path, id: lyra.id })

  // Fireball: level 3 is its only slot, so no slot panel; its 20-ft sphere is dragged onto the board and goes out instead of targets.
  await spells.getByRole('button', exact('Fireball')).click()
  await mira.getByText(/ลากเพื่อวาง Fireball/).waitFor()
  const fireball = useActionSent(mira)
  await mira.mouse.move(bAt.x, bAt.y)
  await mira.mouse.down()
  await mira.mouse.move(bAt.x + 48, bAt.y, { steps: 5 })
  await mira.mouse.up()
  const fireballBody = (await fireball).postDataJSON()
  assert.equal(fireballBody.actionId, 'spell:' + spell('fireball'))
  assert.ok(fireballBody.area?.kind && fireballBody.area.from && fireballBody.area.to, JSON.stringify(fireballBody))
  assert.equal(fireballBody.targetIds, undefined)
  await waitInPage(mira, async arg => /L3 0\/2/.test((await (await fetch(arg.path)).json()).actors.find((actor: { id: string }) => actor.id === arg.id).slots), { path, id: lyra.id })

  // Hold Person keeps Concentration; the ◎ chip's X ends it through the Action system.
  await spells.getByRole('button', exact('Hold Person')).click()
  // Level 2 is the only slot left for it: one creature, so the click on it casts.
  await mira.getByRole('region', exact('เลือกเป้า · Hold Person')).waitFor()
  await mira.mouse.click(aAt.x, aAt.y)
  const end = bar.getByRole('button', exact('จบสมาธิ Hold Person'))
  await end.waitFor()
  const ended = useActionSent(mira)
  await end.click()
  assert.equal((await ended).postDataJSON().actionId, 'situational:endConcentration')
  await end.waitFor({ state: 'detached' })
  assert.ok(!(await state()).actors.find(actor => actor.id === lyra.id)!.effects?.some(effect => effect.condition === 'Concentration'))
})

test('0.32: on a phone the token menu asks Lay On Hands\' points and mode in one panel, and a long Dice History stops below the turn banner', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const mira = await seat(browser, { viewport: { width: 390, height: 844 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Release 0.32 phone', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => (await (await dm.request.get(path)).json()) as Snapshot
  const command = async (page: Page, body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state()).revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  await command(dm, { type: 'scene', name: 'Chapel', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Ghoul', hp: 30, maxHp: 30 }, x: 5, y: 5 })
  assert.equal((await mira.request.post(base + '/api/join', { data: { invite: room.invite, name: 'Mira', role: 'player' } })).status(), 200)
  await command(mira, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Galen', classLevel: 'Paladin 5', proficiency: 3, hp: 40, maxHp: 40,
    resources: [{ name: 'Lay On Hands', max: 25, used: 0, short: 'none' }] } })
  await command(mira, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Squire', hp: 5, maxHp: 20 } })
  const snapshot = await state()
  const [galen, squire, ghoul] = ['Galen', 'Squire', 'Ghoul'].map(name => snapshot.actors.find(actor => actor.name === name)!)
  await command(mira, { type: 'place', sceneId, actorId: galen.id, role: 'character', x: 2, y: 5 })
  await command(mira, { type: 'place', sceneId, actorId: squire.id, role: 'companion', x: 3, y: 5 })
  await command(dm, { type: 'combat', sceneId, participants: [galen.id, squire.id, ghoul.id] })
  for (let i = 0; i < 3 && (await state()).scenes[0].combat!.order[(await state()).scenes[0].combat!.turn].actorId !== galen.id; i++) await command(dm, { type: 'next', sceneId })
  for (let i = 0; i < 14; i++) await command(mira, { type: 'roll', formula: '1d20' })
  await mira.goto(base + '/room/' + room.id)
  const banner = mira.locator('.turn-banner')
  await banner.waitFor()
  const toggle = mira.locator('.action-bar-toggle[aria-expanded=true]')
  if (await toggle.count()) await toggle.click()

  // The token menu on the Squire: Lay On Hands asks its points and its mode together, then goes at the Squire.
  const squireAt = await squareAt(mira, 3, 5)
  await mira.mouse.click(squireAt.x, squireAt.y, { button: 'right' })
  await mira.locator('.context-popover').getByRole('button', { name: /^Lay On Hands · ▲ Bonus/ }).click()
  const panel = mira.getByRole('group', exact('ตัวเลือก Lay On Hands'))
  await panel.getByRole('radio', { name: /ฟื้น HP/ }).waitFor()
  assert.equal(await panel.getByRole('radio', { name: /ฟื้น HP/ }).getAttribute('aria-checked'), 'true')
  await panel.getByLabel(/จำนวนแต้ม/).fill('7')
  const box = (await panel.boundingBox())!
  assert.ok(box.x >= 0 && box.x + box.width <= 390, 'the panel fits the phone width')
  const healed = useActionSent(mira)
  await panel.getByRole('button', exact('ใช้ Lay On Hands')).click()
  const body = (await healed).postDataJSON()
  assert.equal(body.actionId, 'feature:layOnHands')
  assert.deepEqual(body.targetIds, [squire.id])
  assert.deepEqual(body.options, { amount: 7, mode: 'heal' })
  await waitInPage(mira, async arg => (await (await fetch(arg.path)).json()).actors.find((actor: { id: string }) => actor.id === arg.id).hp === 12, { path, id: squire.id })

  // A long Dice History (Codex QA 0.31, 3b): the menu scrolls instead of climbing over the turn banner, End Turn stays pressable.
  await mira.locator('.dice-bar').getByRole('button', exact('เปิดเมนูลูกเต๋า')).click()
  const menu = mira.getByRole('dialog', exact('เมนูลูกเต๋า'))
  await menu.waitFor()
  await menu.getByRole('tab', exact('ประวัติ')).click()
  await mira.waitForTimeout(300)
  const [menuBox, bannerBox] = [(await menu.boundingBox())!, (await banner.boundingBox())!]
  assert.ok(menuBox.y >= bannerBox.y + bannerBox.height, 'dice menu top ' + menuBox.y + ' is above the banner bottom ' + (bannerBox.y + bannerBox.height))
  const endTurn = banner.getByRole('button', exact('จบเทิร์น'))
  assert.equal(await endTurn.evaluate(element => { const r = element.getBoundingClientRect(); return element.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) }), true)
  assert.equal(await mira.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
})

test('0.32 QA: a waiting Concentration save stands above the Action Bar, so its targeting button and the save both take a mouse click', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Release 0.32 pending save', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => (await (await dm.request.get(path)).json()) as Snapshot
  const command = async (page: Page, body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state()).revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  const layouts = [{ width: 1280, height: 800 }, { width: 390, height: 844 }]
  for (const viewport of layouts) {
    const mira = await seat(browser, { viewport })
    assert.equal((await mira.request.post(base + '/api/join', { data: { invite: room.invite, name: 'Mira ' + viewport.width, role: 'player' } })).status(), 200)
    if (!(await state()).scenes.length) await command(dm, { type: 'scene', name: 'Shrine', cell: 48, originX: 0, originY: 0 })
    const sceneId = (await state()).scenes[0].id
    const name = 'Ilsa ' + viewport.width
    await command(mira, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name, classLevel: 'Cleric 3', proficiency: 2, hp: 24, maxHp: 24, spellDC: 13, spellAttack: 5,
      slots: 'L1 4/4, L2 2/2', spellbook: [{ id: 'srd-5.2.1:spell:detect-magic', prepared: true }, { id: 'srd-5.2.1:spell:cure-wounds', prepared: true }] } })
    const ilsa = (await state()).actors.find(actor => actor.name === name)!
    await command(mira, { type: 'place', sceneId, actorId: ilsa.id, role: 'character', x: 2, y: viewport.width < 600 ? 2 : 4 })
    // Detect Magic as a Ritual keeps Concentration; 12 damage then asks for a CON save the player still has to roll.
    await command(mira, { type: 'useAction', sceneId, actorId: ilsa.id, actionId: 'spell:srd-5.2.1:spell:detect-magic', options: { ritual: true } })
    await command(dm, { type: 'adjustHp', sceneId, actorId: ilsa.id, amount: 12, mode: 'damage' })
    await mira.goto(base + '/room/' + room.id)
    const waiting = mira.getByRole('region', exact('รอทอยเซฟ'))
    await waiting.getByText(/CON save DC 10 · Concentration/).waitFor()
    const at = await squareAt(mira, 2, viewport.width < 600 ? 2 : 4)
    await mira.mouse.click(at.x, at.y)
    const bar = mira.getByRole('region', exact('Action Bar ของ ' + name))
    const open = bar.locator('.action-bar-toggle[aria-expanded=false]')
    if (await open.count()) await open.click()
    await bar.getByRole('group', exact('เวท')).getByRole('button', exact('Cure Wounds')).click()
    const panel = bar.getByRole('group', exact('ตัวเลือก Cure Wounds'))
    await panel.waitFor()
    // Not a pixel of the card over the bar; a real mouse click (Playwright refuses one that another element would take).
    const [card, sheet] = [(await waiting.boundingBox())!, (await bar.boundingBox())!]
    assert.ok(card.y + card.height <= sheet.y || card.x >= sheet.x + sheet.width || card.x + card.width <= sheet.x,
      viewport.width + ': the save card ' + JSON.stringify(card) + ' covers the bar ' + JSON.stringify(sheet))
    await panel.getByRole('button', exact('เลือกเป้า')).click({ timeout: 5000 })
    await mira.getByRole('region', exact('เลือกเป้า · Cure Wounds')).waitFor()
    await mira.keyboard.press('Escape')
    // The save itself stays reachable: by mouse here (keyboard: it is an ordinary button in the tab order).
    await waiting.getByRole('button', exact('ทอย')).click({ timeout: 5000 })
    await waiting.waitFor({ state: 'detached' })
    await mira.close()
  }
})

/**
 * 0.32.1 QA: one table through the API for the dice tests below. Galen (Mira's) fights a Ghoul with lots of HP
 * (low on the map, clear of the turn pieces), and it is Galen's turn. `autoDamage` as given.
 */
async function duelTable(browser: Browser, name: string, autoDamage: boolean) {
  const dm = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name, member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => (await (await dm.request.get(path)).json()) as Snapshot
  const command = async (page: Page, body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state()).revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  const join = async (page: Page, member: string) =>
    assert.equal((await page.request.post(base + '/api/join', { data: { invite: room.invite, name: member, role: 'player' } })).status(), 200)
  const mira = await seat(browser, { viewport: { width: 1280, height: 800 } })
  await join(mira, 'Mira')
  await command(dm, { type: 'scene', name: 'Crypt', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  await command(dm, { type: 'activate', sceneId })
  // Totals never meet: the attack is 16–35, its damage 51–58.
  await command(mira, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Galen', classLevel: 'Fighter 5', hp: 40, maxHp: 44, ac: 17, attack: 15, damage: '1d8+50' } })
  const galen = (await state()).actors.find(actor => actor.name === 'Galen')!
  await command(mira, { type: 'place', sceneId, actorId: galen.id, role: 'character', x: 6, y: 7 })
  await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Ghoul', hp: 900, maxHp: 900, ac: 10 }, x: 7, y: 7 })
  const ghoul = (await state()).actors.find(actor => actor.name === 'Ghoul')!
  if (autoDamage) await command(dm, { type: 'settings', settings: { autoDamage: true } })
  await command(dm, { type: 'combat', sceneId, participants: [galen.id, ghoul.id] })
  if ((await state()).scenes[0].combat!.order[0].actorId !== galen.id) await command(dm, { type: 'next', sceneId })
  return { dm, mira, room, path, state, command, join, sceneId, galen, ghoul, url: base + '/room/' + room.id }
}

/**
 * Per frame, when each kind of result first shows a total, and when that total's own dice started, settled (3D)
 * or landed (flat die). Lets a test say "nothing told this number before this screen's dice did".
 */
async function watchResults(page: Page) {
  await page.evaluate(() => {
    const marks: Record<string, number> = {}
    Object.assign(window, { resultMarks: marks })
    const note = (key: string) => { marks[key] ??= performance.now() }
    const seen = (element: Element) => element.getBoundingClientRect().width > 0 && !element.closest('.dice-waiting') && getComputedStyle(element).visibility === 'visible'
    const tick = () => {
      const reveal = document.querySelector<HTMLElement>('.dice-reveal')
      const total = reveal?.querySelector<HTMLElement>('.dice-reveal-total')?.dataset.text
      if (reveal) note('start ' + total)
      if (reveal?.querySelector('.dice-reveal-text[data-settled]')) note('settled ' + total)
      const announcement = document.querySelector('.dice-bar [role=status]')?.textContent
      if (announcement) note('status ' + announcement.split(' = ').at(-1))
      if (reveal?.querySelector('.dice-reveal-die')) note('flat ' + total)
      for (const item of document.querySelectorAll('.action-result-total')) if (seen(item)) note('card ' + item.textContent)
      for (const item of document.querySelectorAll('.damage-queue .queue-line')) if (seen(item)) note('queue ' + /โดน (-?\d+)/.exec(item.textContent ?? '')?.[1])
      for (const item of document.querySelectorAll('.combat-history b')) if (seen(item)) note('latest ' + /^(-?\d+)/.exec(item.textContent ?? '')?.[1])
      for (const item of document.querySelectorAll('.adventure-log-list .log-hp')) if (seen(item)) note('hp ' + /เสีย (\d+) HP/.exec(item.textContent ?? '')?.[1])
      for (const item of document.querySelectorAll('.roll-feed li')) if (seen(item)) for (const number of item.textContent?.match(/\d+/g) ?? []) note('label ' + number)
      for (const item of document.querySelectorAll('.adventure-log-list .log-roll .log-total')) if (seen(item)) note('row ' + item.textContent)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  const marks = () => page.evaluate(() => (window as unknown as { resultMarks: Record<string, number> }).resultMarks)
  return {
    marks,
    /** When this screen's dice for `total` were done: the 3D total at rest, or the flat die landed (dice.css, .75 s). */
    done: async (total: number) => {
      const all = await marks()
      return all['settled ' + total] ?? (all['flat ' + total] !== undefined ? all['flat ' + total] + 700 : undefined)
    }
  }
}

/** Galen attacks the Ghoul from the Action Bar (the result card is part of that flow), again after a natural 1. */
async function barAttack(page: Page, state: () => Promise<Snapshot>) {
  for (let tries = 0; tries < 10; tries++) {
    const before = (await state()).rolls.length
    // After a miss the Action is spent: the button warns (⚠) but still works.
    await page.getByRole('region', exact('Action Bar ของ Galen')).getByRole('button', { name: /Attack/ }).first().click()
    const at = await squareAt(page, 7, 7)
    await page.mouse.click(at.x, at.y)
    let fresh: Snapshot['rolls'] = []
    for (let wait = 0; wait < 50 && !fresh.length; wait++) { await page.waitForTimeout(100); fresh = (await state()).rolls.slice(before) }
    if (fresh[0] && fresh[0].outcome !== 'พลาด') return { attack: fresh[0].total, damage: fresh[1].total }
    await page.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 15000 })
  }
  throw new Error('no hit in 10 tries')
}

test('0.32.1 QA: on a phone an open Action Bar never hides the dice or their total, whoever rolls', { timeout: 120000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  for (const viewport of [{ width: 390, height: 844 }, { width: 360, height: 640 }]) {
    const { dm, mira, command, url } = await duelTable(browser, 'Phone dice ' + viewport.width, false)
    // Mira's own seat, on a phone.
    const cookies = await mira.context().cookies()
    await mira.close()
    const phone = await seat(browser, { viewport, hasTouch: true, isMobile: true })
    await phone.context().addCookies(cookies)
    await phone.goto(url)
    await phone.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
    const bar = phone.getByRole('region', exact('Action Bar ของ Galen'))
    await bar.waitFor()
    const open = bar.locator('.action-bar-toggle[aria-expanded=false]')
    if (await open.count()) await open.click()
    assert.ok(await bar.evaluate(element => element.classList.contains('sheet') && !element.classList.contains('collapsed')), 'the Action Bar is the open sheet')
    // Fully on screen, under the turn pieces, and drawn on top of everything at its middle and corners.
    const check = (selector: string) => phone.evaluate(what => {
      const element = document.querySelector<HTMLElement>(what)!
      const box = element.getBoundingClientRect()
      const turn = Math.max(0, ...[...document.querySelectorAll('.initiative-bar, .turn-banner')].map(item => item.getBoundingClientRect().bottom))
      const reveal = document.querySelector<HTMLElement>('.dice-reveal')!
      reveal.style.pointerEvents = 'auto'
      const inset = Math.min(12, box.width / 4, box.height / 4)
      const points = [[box.left + box.width / 2, box.top + box.height / 2], [box.left + inset, box.top + inset], [box.right - inset, box.top + inset], [box.left + inset, box.bottom - inset], [box.right - inset, box.bottom - inset]]
      const covered = points.filter(([x, y]) => !reveal.contains(document.elementFromPoint(x, y))).map(([x, y]) => Math.round(x) + ',' + Math.round(y) + ' ' + document.elementFromPoint(x, y)?.className)
      reveal.style.pointerEvents = ''
      return { box: [box.left, box.top, box.right, box.bottom].map(Math.round), turn: Math.round(turn), inside: box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight, belowTurn: box.top >= turn, covered }
    }, selector)
    const expectClear = (what: string, seen: Awaited<ReturnType<typeof check>>) => {
      assert.ok(seen.inside && seen.belowTurn && !seen.covered.length, viewport.width + 'x' + viewport.height + ' ' + what + ' ' + JSON.stringify(seen))
    }
    // The DM's 8 dice, then Mira's own d20.
    for (const [who, formula] of [[dm, '8d6-61'], [phone, '1d20+40']] as const) {
      await command(who, { type: 'roll', formula })
      await phone.locator('.dice-reveal-3d[data-ready] canvas').waitFor({ timeout: 10000 })
      await phone.waitForTimeout(300)
      assert.ok(await phone.locator('.dice-reveal-text:not([data-settled])').count(), formula + ': still rolling')
      expectClear(formula + ' dice while rolling', await check('.dice-reveal-3d'))
      await phone.locator('.dice-reveal-text[data-settled]').waitFor({ timeout: 10000 })
      expectClear(formula + ' dice at rest', await check('.dice-reveal-3d'))
      expectClear(formula + ' total at rest', await check('.dice-reveal-text'))
      t.diagnostic(viewport.width + 'x' + viewport.height + ' ' + formula + ' ' + JSON.stringify({ dice: (await check('.dice-reveal-3d')).box, total: (await check('.dice-reveal-text')).box, bar: (await bar.boundingBox()) }))
      await phone.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 15000 })
    }
    await phone.close()
    await dm.close()
  }
})

test('0.32.1 retest: on a phone the DM\'s open combat panel never pushes a player\'s total off the screen', { timeout: 120000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const { dm, mira, command, url } = await duelTable(browser, 'DM phone dice', false)
  const cookies = await dm.context().cookies()
  for (const viewport of [{ width: 390, height: 844 }, { width: 390, height: 667 }]) {
    const phone = await seat(browser, { viewport, hasTouch: true, isMobile: true })
    await phone.context().addCookies(cookies)
    await phone.goto(url)
    await phone.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
    await openPanel(phone, 'การต่อสู้')
    await phone.getByRole('complementary', { name: 'แผงต่อสู้ DM' }).waitFor()
    // Mira rolls on her turn; the DM watches her dice.
    await command(mira, { type: 'roll', formula: '4d6' })
    await phone.locator('.dice-reveal-text[data-settled]').waitFor({ timeout: 10000 })
    await phone.waitForTimeout(700)
    const seen = await phone.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect()
      const total = box('.dice-reveal-total'), text = box('.dice-reveal-text'), dice = box('.dice-reveal-3d')
      const turn = Math.max(0, ...[...document.querySelectorAll('.initiative-bar, .turn-banner')].map(item => item.getBoundingClientRect().bottom))
      const reveal = document.querySelector<HTMLElement>('.dice-reveal')!
      reveal.style.pointerEvents = 'auto'
      const hit = document.elementFromPoint(total.left + total.width / 2, total.top + total.height / 2)
      reveal.style.pointerEvents = ''
      return { text: [text.left, text.top, text.right, text.bottom].map(Math.round), dice: [dice.left, dice.top, dice.right, dice.bottom].map(Math.round), turn: Math.round(turn),
        height: innerHeight, width: innerWidth, onTop: reveal.contains(hit), opacity: getComputedStyle(document.querySelector('.dice-reveal-total')!, '::after').opacity }
    })
    t.diagnostic(viewport.width + 'x' + viewport.height + ' ' + JSON.stringify(seen))
    if (process.env.BEHOLDER_SHOTS) await phone.screenshot({ path: process.env.BEHOLDER_SHOTS + '/dm-phone-' + viewport.height + '-settled.png' })
    const [left, top, right, bottom] = seen.text
    assert.ok(top >= 0 && left >= 0 && right <= seen.width && bottom <= seen.height, viewport.height + ': the total is on screen ' + JSON.stringify(seen))
    assert.ok(top >= seen.turn, viewport.height + ': under the turn pieces ' + JSON.stringify(seen))
    assert.ok(seen.dice[3] <= seen.height, viewport.height + ': the dice too ' + JSON.stringify(seen))
    assert.ok(seen.onTop && seen.opacity === '1', viewport.height + ': and readable, on top of the panel ' + JSON.stringify(seen))
    await phone.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 15000 })
    await phone.close()
  }
  await mira.close()
  await dm.close()
})

test('0.32.1 QA: no total, damage or HP change shows before this screen\'s dice for it are done: result card, DM queue and latest results, Adventure Log', { timeout: 180000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  // Auto damage off: the hit waits in the DM's queue.
  const table = await duelTable(browser, 'Spoilers', false)
  const { dm, mira, state, command, join, url } = table
  // A seat with 3D dice off (the flat die still moves) and one with reduced motion (no dice to wait for).
  const flat = await seat(browser, { viewport: { width: 1280, height: 800 } })
  await flat.addInitScript(() => localStorage.setItem('beholder.prefs', JSON.stringify({ ...JSON.parse(localStorage.getItem('beholder.prefs') ?? '{}'), dice3d: false })))
  await join(flat, 'Flat')
  const still = await seat(browser, { viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })
  await join(still, 'Still')
  // Mira's dice bundle comes late, like a slow phone: her card must not show the hit while it loads.
  await mira.route('**/assets/tray-*.js', async route => { await new Promise(resolve => setTimeout(resolve, 3000)); await route.continue() })
  for (const page of [dm, mira, flat, still]) {
    await page.goto(url)
    await page.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  }
  await openPanel(dm, 'การต่อสู้')
  await dm.getByRole('complementary', { name: 'แผงต่อสู้ DM' }).waitFor()
  for (const page of [flat, still, mira]) await openPanel(page, 'บันทึกการผจญภัย')
  const watch = { dm: await watchResults(dm), mira: await watchResults(mira), flat: await watchResults(flat), still: await watchResults(still) }

  // 1. The attacker's result card, and 2. the DM's queue and latest results.
  const first = await barAttack(mira, state)
  // 0.32.1 retest: while its dice roll, the hit keeps its place in the queue without numbers, so the queue and the
  // combat panel's "ยังมีผลรอจัดการ" (it counts every pending result) agree.
  const queueCard = dm.getByRole('region', exact('ผลรอจัดการ'))
  await queueCard.locator('.queue-rolling', { hasText: 'กำลังทอย' }).waitFor({ timeout: 3000 })
  const rollingText = await queueCard.innerText()
  assert.match(rollingText, /รอการตัดสิน · 1/, rollingText)
  assert.ok(!rollingText.includes(String(first.damage)) && !await queueCard.getByRole('button', exact('หัก HP')).count(), 'no damage and nothing to apply yet: ' + rollingText)
  const panel = dm.getByRole('complementary', { name: 'แผงต่อสู้ DM' })
  await panel.getByRole('button', exact('เทิร์นถัดไป')).click()
  await panel.getByText('ยังมีผลรอจัดการ ส่งเทิร์นต่อเลยไหม?').waitFor()
  assert.equal(await queueCard.locator('.queue-item').count(), 1, 'the prompt asks about the one result the queue shows')
  await panel.getByRole('button', exact('ยกเลิก')).click()
  await mira.locator('.action-result-total', { hasText: String(first.damage) }).waitFor({ timeout: 20000 })
  await dm.locator('.damage-queue .queue-line', { hasText: 'โดน ' + first.damage }).waitFor({ timeout: 20000 })
  const card = await watch.mira.marks(), desk = await watch.dm.marks()
  const miraAttack = await watch.mira.done(first.attack), miraDamage = await watch.mira.done(first.damage)
  const dmAttack = await watch.dm.done(first.attack), dmDamage = await watch.dm.done(first.damage)
  t.diagnostic('shown after own dice done (ms) ' + JSON.stringify({ first,
    card: { attack: Math.round(card['card ' + first.attack] - miraAttack!), damage: Math.round(card['card ' + first.damage] - miraDamage!) },
    dm: { latest: Math.round(desk['latest ' + first.attack] - dmAttack!), queue: Math.round(desk['queue ' + first.damage] - dmDamage!) } }))
  assert.ok(miraAttack && card['card ' + first.attack] >= miraAttack - 20, 'the card shows the hit only once Mira\'s d20 is done')
  assert.ok(miraDamage && card['card ' + first.damage] >= miraDamage - 20, 'and the damage once its dice are')
  assert.ok(card['card ' + first.attack] - card['start ' + first.attack] > 1000, 'the late bundle held the card: ' + Math.round(card['card ' + first.attack] - card['start ' + first.attack]))
  assert.ok(dmAttack && desk['latest ' + first.attack] >= dmAttack - 20, 'the DM\'s latest results wait for the DM\'s d20')
  assert.ok(dmDamage && desk['queue ' + first.damage] >= dmDamage - 20, 'the queue waits for the DM\'s damage dice')
  for (const page of [dm, mira]) await page.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 15000 })

  // 3. Auto damage on: "Ghoul เสีย N HP" waits with the HP drop on a 3D screen and a flat-die screen; with reduced motion it is there at once.
  await command(dm, { type: 'settings', settings: { autoDamage: true } })
  // New damage totals (71–78), so no mark from the first hit stands in for this one; marks start over.
  await command(dm, { type: 'sheet', actorId: table.galen.id, sheet: { ...blankSheet(), name: 'Galen', classLevel: 'Fighter 5', hp: 40, maxHp: 44, ac: 17, attack: 15, damage: '1d8+70' } })
  for (const page of [mira, flat, still]) await page.evaluate(() => { for (const key of Object.keys((window as unknown as { resultMarks: object }).resultMarks)) delete (window as unknown as { resultMarks: Record<string, number> }).resultMarks[key] })
  const second = await barAttack(mira, state)
  for (const page of [mira, flat, still]) await page.locator('.adventure-log-list .log-hp:not(.dice-waiting)', { hasText: 'เสีย ' + second.damage + ' HP' }).waitFor({ timeout: 15000 })
  // Then let the damage dice finish everywhere, so their end is known even if the line came before it.
  for (const page of [mira, flat]) await page.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 15000 })
  const timing: Record<string, number> = {}
  for (const [name, seen] of [['mira', watch.mira], ['flat', watch.flat]] as const) {
    const marks = await seen.marks()
    timing[name] = Math.round(marks['hp ' + second.damage] - marks['start ' + second.attack])
    const damageDone = (await seen.done(second.damage))!
    assert.ok(marks['hp ' + second.damage] >= (await seen.done(second.attack))! - 20, name + ': the HP line waits for the d20')
    assert.ok(timing[name] > 2000, name + ': and comes with the HP drop (2300 ms), not at ' + timing[name])
    // 0.32.1 retest: and never before the damage dice that decided it are done here (it came at the HP drop, before they even started).
    assert.ok(damageDone && marks['hp ' + second.damage] >= damageDone - 20, name + ': the HP line waits for the damage dice: ' + Math.round(marks['hp ' + second.damage] - damageDone))
    assert.ok(marks['label ' + second.damage] >= damageDone - 20, name + ': so does the small label by the board: ' + Math.round(marks['label ' + second.damage] - damageDone))
    assert.ok(marks['row ' + second.damage] >= damageDone - 20, name + ': and the damage row in the log: ' + Math.round(marks['row ' + second.damage] - damageDone))
    for (const total of [second.attack, second.damage]) {
      const delay = marks['status ' + total] - (await seen.done(total))!
      t.diagnostic(name + ' status for ' + total + ' after landing (ms) ' + Math.round(delay))
      assert.ok(delay >= -20 && delay < 250, name + ': announcement after own roll (ms) ' + delay)
    }
    timing[name + 'AfterDamageDice'] = Math.round(marks['hp ' + second.damage] - damageDone)
  }
  assert.ok((await watch.flat.marks())['flat ' + second.attack], 'the flat die played on the 3D-off seat')
  const quiet = await watch.still.marks()
  assert.ok(Math.abs(quiet['status ' + second.damage] - quiet['hp ' + second.damage]) < 150, 'reduced motion announces damage immediately')
  timing.still = Math.round(quiet['hp ' + second.damage] - (quiet['start ' + second.attack] ?? quiet['hp ' + second.damage]))
  assert.ok(timing.still < 300, 'reduced motion: no dice to wait for, ' + timing.still)
  t.diagnostic('HP line after the attack reveal starts (ms) ' + JSON.stringify(timing))
})

test('0.32.1 r3: with auto damage the other seats\' board HP bar drops when their own damage dice are done, 3D and flat', { timeout: 180000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const { dm, mira, state, command, join, url, sceneId, galen, ghoul } = await duelTable(browser, 'Board HP waits', true)
  const solid = await seat(browser, { viewport: { width: 1280, height: 800 } })
  await join(solid, 'Solid')
  const flat = await seat(browser, { viewport: { width: 1280, height: 800 } })
  await flat.addInitScript(() => localStorage.setItem('beholder.prefs', JSON.stringify({ ...JSON.parse(localStorage.getItem('beholder.prefs') ?? '{}'), dice3d: false })))
  await join(flat, 'Flat')
  const token = (await state()).scenes[0].tokens.find(item => item.actorId === ghoul.id)!.id
  const seats = { solid, flat }
  const watch: Record<string, Awaited<ReturnType<typeof watchResults>>> = {}
  for (const [name, page] of Object.entries(seats)) {
    await page.goto(url)
    await page.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
    watch[name] = await watchResults(page)
    // Every frame, the HP the board draws on the Ghoul's token (a player sees it as a percentage).
    await page.evaluate(id => {
      const changes: [number, string][] = []
      Object.assign(window, { boardHp: changes })
      const tick = () => {
        const board = (window as unknown as { beholderBoard?: { tokens: Map<string, { look: string }> } }).beholderBoard
        const hp = /"hp":\{"hp":(\d+)/.exec(board?.tokens.get(id)?.look ?? '')?.[1]
        if (hp && hp !== changes.at(-1)?.[1]) changes.push([performance.now(), hp])
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    }, token)
  }
  const hpLog = (page: Page) => page.evaluate(() => (window as unknown as { boardHp: [number, string][] }).boardHp)
  // A natural 1 misses: go again until the damage follows.
  let fresh: Snapshot['rolls'] = []
  for (let tries = 0; tries < 10 && fresh.length < 2; tries++) {
    for (const page of [solid, flat]) await page.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 15000 })
    const before = (await state()).rolls.length
    await command(mira, { type: 'sheetRoll', rollType: 'attack', sceneId, actorId: galen.id, targetId: ghoul.id })
    fresh = (await state()).rolls.slice(before)
  }
  assert.equal(fresh.length, 2, 'a hit with its damage')
  const damage = fresh[1].total
  for (const page of [solid, flat]) await page.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 15000 })
  await solid.waitForTimeout(300)
  const timing: Record<string, unknown> = {}
  for (const [name, page] of Object.entries(seats)) {
    const changes = await hpLog(page)
    const done = (await watch[name].done(damage))!
    const marks = await watch[name].marks()
    assert.ok(done, name + ': its damage dice played')
    assert.equal(changes.length, 2, name + ': the board HP changed once ' + JSON.stringify(changes))
    const drop = changes[1][0]
    timing[name] = { dropAfterDamageDice: Math.round(drop - done), dropAfterAttackStart: Math.round(drop - marks['start ' + fresh[0].total]), hp: changes.map(change => change[1]) }
    t.diagnostic(name + ' ' + JSON.stringify({ timing: timing[name], marks: Object.fromEntries(Object.entries(marks).map(([key, value]) => [key, Math.round(value)])), changes }))
    assert.ok(drop >= done - 20, name + ': no HP change on the board before the damage dice are done: ' + Math.round(drop - done) + ' ms')
    assert.ok(drop - done < 300, name + ': and right after them: ' + Math.round(drop - done) + ' ms')
    if (name === 'flat') assert.ok(marks['flat ' + damage], 'the flat die played on the 3D-off seat')
  }
  t.diagnostic('board HP drop (ms) ' + JSON.stringify(timing))
  for (const page of [dm, mira, solid, flat]) await page.close()
})

/**
 * 0.32.1 r4: per frame, every place a viewer can read Galen's (or the Ghoul's) HP or something that follows from it,
 * as text, so a test can say when each first changed.
 */
async function watchVitals(page: Page, tokenId: string, name: string) {
  await page.evaluate(({ tokenId, name }) => {
    const changes: Record<string, [number, string][]> = {}
    Object.assign(window, { vitalChanges: changes })
    const text = (selector: string) => document.querySelector(selector)?.textContent?.trim()
    const tick = () => {
      const board = (window as unknown as { beholderBoard?: { tokens: Map<string, { look: string }> } }).beholderBoard
      const entry = [...document.querySelectorAll('.initiative-entry')].find(item => item.textContent?.includes(name))
      const order = [...document.querySelectorAll('.combat-order li')].find(item => item.textContent?.includes(name))
      const now: Record<string, string | undefined> = {
        board: /"hp":\{"hp":(\d+),"maxHp":\d+(?:,"temp":(\d+))?/.exec(board?.tokens.get(tokenId)?.look ?? '')?.slice(1).join('/'),
        sheetHp: text(`article[aria-label="ชีต ${name}"] .sheet-hp-text`),
        sheetTemp: text(`article[aria-label="ชีต ${name}"] .sheet-temp`) ?? 'none',
        wound: document.querySelector('.wound-edge')?.getAttribute('data-down') ?? 'none',
        deathSaves: document.querySelector(`article[aria-label="ชีต ${name}"] .sheet-death`) ? 'shown' : 'none',
        initiativeHp: document.querySelector(`[aria-label="HP ของ ${name}"]`)?.getAttribute('aria-valuenow') ?? undefined,
        initiativeTag: entry ? entry.querySelector('.initiative-tag')?.textContent ?? '' : undefined,
        initiativeDown: entry ? String(entry.classList.contains('turn-down')) : undefined,
        dmOrder: order?.querySelector('small')?.textContent ?? undefined,
        dmTarget: text('.combat-target span'),
        card: text(`aside[aria-label="การ์ด ${name}"] .token-card-stats`)
      }
      for (const [key, value] of Object.entries(now)) {
        if (value === undefined) continue
        const list = changes[key] ??= []
        if (list.at(-1)?.[1] !== value) list.push([performance.now(), value])
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, { tokenId, name })
  return () => page.evaluate(() => (window as unknown as { vitalChanges: Record<string, [number, string][]> }).vitalChanges)
}

test('0.32.1 r4: a lethal hit and a Temp HP hit show nothing that follows from the new HP before the viewer\'s damage dice: sheet, Death Saves, Initiative, board, DM panel and card', { timeout: 300000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const results: Record<string, unknown> = {}
  for (const dice3d of [true, false]) for (const kind of ['lethal', 'temp'] as const) {
    const label = (dice3d ? '3d' : 'flat') + ' ' + kind
    const { dm, mira, state, command, url, sceneId, galen, ghoul } = await duelTable(browser, 'Vitals ' + label, true)
    // The Ghoul always hits (61–80, never a damage total) for 41–44 (Galen 32/41 falls, not dead) or 9–12 (all into 20 Temp HP).
    await command(dm, { type: 'sheet', actorId: ghoul.id, sheet: { ...blankSheet('monster'), name: 'Ghoul', hp: 900, maxHp: 900, ac: 10, attack: 60, damage: kind === 'lethal' ? '1d4+40' : '1d4+8' } })
    await command(dm, { type: 'sheet', actorId: galen.id, sheet: { ...blankSheet(), name: 'Galen', classLevel: 'Fighter 5', hp: 32, maxHp: 41, tempHp: kind === 'temp' ? 20 : 0, ac: 17, attack: 15, damage: '1d8+50' } })
    await command(dm, { type: 'next', sceneId })
    if (!dice3d) await mira.addInitScript(() => localStorage.setItem('beholder.prefs', JSON.stringify({ ...JSON.parse(localStorage.getItem('beholder.prefs') ?? '{}'), dice3d: false })))
    const token = (await state()).scenes[0].tokens.find(item => item.actorId === galen.id)!.id
    for (const page of [dm, mira]) {
      await page.goto(url)
      await page.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
    }
    // Galen's player has the sheet open; the DM the combat panel (Galen picked) and Galen's token card.
    await openPanel(mira, 'ชีตในห้อง')
    const sheet = mira.getByRole('article', { name: 'ชีต Galen' })
    if (!await sheet.count()) await mira.getByRole('button', exact('Galen')).click()
    await sheet.locator('.sheet-hp-text', { hasText: '32/41' }).waitFor()
    await openPanel(dm, 'การต่อสู้')
    const panel = dm.getByRole('complementary', { name: 'แผงต่อสู้ DM' })
    await panel.getByRole('combobox').first().selectOption({ label: 'Galen' }).catch(() => {})
    const over = await squareAt(dm, 6, 7)
    await dm.mouse.move(over.x, over.y)
    await dm.locator('aside[aria-label="การ์ด Galen"]').waitFor({ timeout: 5000 })
    const watch = { mira: await watchResults(mira), dm: await watchResults(dm) }
    const vitals = { mira: await watchVitals(mira, token, 'Galen'), dm: await watchVitals(dm, token, 'Galen') }
    await mira.waitForTimeout(300)
    let fresh: Snapshot['rolls'] = []
    for (let tries = 0; tries < 10 && fresh.length < 2; tries++) {
      for (const page of [dm, mira]) await page.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 15000 })
      const before = (await state()).rolls.length
      await command(dm, { type: 'sheetRoll', rollType: 'attack', sceneId, actorId: ghoul.id, targetId: galen.id })
      fresh = (await state()).rolls.slice(before)
    }
    assert.equal(fresh.length, 2, label + ': a hit with its damage')
    const damage = fresh[1].total
    for (const page of [dm, mira]) await page.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 15000 })
    await mira.waitForTimeout(300)
    const after = (await state()).actors.find(actor => actor.id === galen.id)!
    assert.equal(after.hp, kind === 'lethal' ? 0 : 32, label + ': the server took it off')
    for (const [seat, page] of [['mira', mira], ['dm', dm]] as const) {
      const done = (await watch[seat].done(damage))!
      const changes = await vitals[seat]()
      assert.ok(done, label + ' ' + seat + ': its damage dice played')
      const moved = Object.fromEntries(Object.entries(changes).filter(([, list]) => list.length > 1).map(([key, list]) => [key, { at: Math.round(list[1][0] - done), from: list[0][1], to: list.at(-1)![1] }]))
      results[label + ' ' + seat] = moved
      t.diagnostic(label + ' ' + seat + ' (ms after its damage dice) ' + JSON.stringify(moved))
      const expected = seat === 'mira'
        ? kind === 'lethal' ? ['wound', 'board', 'sheetHp', 'deathSaves', 'initiativeHp', 'initiativeTag', 'initiativeDown'] : ['board', 'sheetTemp']
        : kind === 'lethal' ? ['board', 'initiativeHp', 'initiativeTag', 'dmOrder', 'card'] : ['board', 'card']
      for (const key of expected) assert.ok(moved[key], label + ' ' + seat + ': ' + key + ' changed in the end ' + JSON.stringify(changes[key]))
      for (const [key, change] of Object.entries(moved)) {
        assert.ok(change.at >= -20, label + ' ' + seat + ': ' + key + ' changed ' + -change.at + ' ms before the damage dice were done (' + change.from + ' → ' + change.to + ')')
        assert.ok(change.at < 300, label + ' ' + seat + ': ' + key + ' and right after them, not ' + change.at + ' ms later')
      }
      void page
    }
    for (const page of [dm, mira]) await page.close()
  }
})

test('0.32.1 r4: with reduced motion every HP surface, the board bar included, shows a hit at once, with the Log', { timeout: 120000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const { dm, mira, state, command, join, url, sceneId, galen, ghoul } = await duelTable(browser, 'Reduced HP', true)
  const still = await seat(browser, { viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })
  await join(still, 'Still')
  const token = (await state()).scenes[0].tokens.find(item => item.actorId === ghoul.id)!.id
  await still.goto(url)
  await still.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  await openPanel(still, 'บันทึกการผจญภัย')
  const vitals = await watchVitals(still, token, 'Ghoul')
  await still.evaluate(() => {
    const marks: Record<string, number> = {}
    Object.assign(window, { logMarks: marks })
    const tick = () => {
      if (!marks.hp && [...document.querySelectorAll('.adventure-log-list .log-hp')].some(item => !item.closest('.dice-waiting'))) marks.hp = performance.now()
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  // A canvas can mount before Pixi draws the token. Record the starting bar before attacking.
  await still.waitForFunction(() => (window as unknown as { vitalChanges: { board?: unknown[] } }).vitalChanges.board?.length)
  let fresh: Snapshot['rolls'] = []
  for (let tries = 0; tries < 10 && fresh.length < 2; tries++) {
    const before = (await state()).rolls.length
    await command(mira, { type: 'sheetRoll', rollType: 'attack', sceneId, actorId: galen.id, targetId: ghoul.id })
    fresh = (await state()).rolls.slice(before)
  }
  assert.equal(fresh.length, 2, 'a hit with its damage')
  await still.locator('.adventure-log-list .log-hp').waitFor()
  await still.waitForTimeout(3500)
  const board = (await vitals()).board
  const log = await still.evaluate(() => (window as unknown as { logMarks: { hp: number } }).logMarks.hp)
  t.diagnostic('reduced motion: board HP ' + JSON.stringify(board) + ' · Log line at ' + Math.round(log))
  assert.ok(board.length === 2, 'the board bar changed once ' + JSON.stringify(board))
  assert.ok(Math.abs(board[1][0] - log) < 150, 'the board bar changes with the Log line, not ' + Math.round(board[1][0] - log) + ' ms later')
  for (const page of [dm, mira, still]) await page.close()
})

/**
 * 0.32.1 r5: Galen (Mira's Paladin 5, 32/34, HP worked out from class) and a Ghoul that always hits him for 9–12 with
 * auto damage, out of combat so a player may change their own HP. Galen is set back to this before each case.
 */
async function heldTable(browser: Browser, name: string) {
  const table = await duelTable(browser, name, true)
  const { dm, command, sceneId, galen, ghoul, state } = table
  await command(dm, { type: 'end', sceneId })
  await command(dm, { type: 'sheet', actorId: ghoul.id, sheet: { ...blankSheet('monster'), name: 'Ghoul', hp: 900, maxHp: 900, ac: 10, attack: 60, damage: '1d4+8' } })
  const reset = async () => {
    await command(dm, { type: 'sheet', actorId: galen.id, sheet: { ...blankSheet(), name: 'Galen', classLevel: 'Paladin 5', hp: 32, maxHp: 34, ac: 16, attack: 5, damage: '1d8+3',
      calculations: { hp: { classes: [{ name: 'Paladin', levels: 5, die: 10 }], bonus: 0 } } } })
  }
  await reset()
  /** The Ghoul hits Galen (again after a natural 1); the HP the server left him with. */
  const hit = async (page: Page) => {
    for (let tries = 0; tries < 10; tries++) {
      await page.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 15000 })
      const before = (await state()).rolls.length
      await command(dm, { type: 'sheetRoll', rollType: 'attack', sceneId, actorId: ghoul.id, targetId: galen.id })
      const after = await state()
      const fresh = after.rolls.slice(before)
      if (fresh.length === 2) {
        await page.locator('.dice-reveal').waitFor({ timeout: 5000 })
        return { hp: after.actors.find(actor => actor.id === galen.id)!.hp, damage: fresh[1].total }
      }
    }
    throw new Error('no hit in 10 tries')
  }
  return { ...table, reset, hit }
}

/** The next command this page sends, as sent. */
const nextCommand = (page: Page, type: string) => page.waitForRequest(request => request.url().endsWith('/commands') && request.method() === 'POST' && request.postDataJSON()?.type === type)
  .then(request => request.postDataJSON() as Record<string, unknown> & { sheet?: Record<string, unknown> })

test('0.32.1 r5: writes made while a hit is still held on screen go out on the server\'s HP: level up, equip, class resources, sheet edits and two conditions', { timeout: 240000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const { dm, mira, state, url, galen, reset, hit } = await heldTable(browser, 'Held writes')
  for (const page of [dm, mira]) {
    await page.goto(url)
    await page.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
    await openPanel(page, 'ชีตในห้อง')
    const sheet = page.getByRole('article', { name: 'ชีต Galen' })
    if (!await sheet.count()) await page.getByRole('button', exact('Galen')).click()
    await sheet.locator('.sheet-hp-text', { hasText: '32/34' }).waitFor()
  }
  const sheet = mira.getByRole('article', { name: 'ชีต Galen' })
  const real = async () => (await state()).actors.find(actor => actor.id === galen.id)!
  // Leather Armor in Galen's bag, to wear later.
  await sheet.getByRole('tab', exact('Inventory')).click()
  await sheet.getByRole('button', exact('เลือกจากคลัง SRD')).click()
  const catalog = sheet.getByRole('region', exact('คลังไอเทม SRD'))
  await catalog.getByLabel('ค้นหาไอเทม').fill('leather')
  await catalog.getByRole('button', { name: /^Leather Armor/ }).click()
  await catalog.getByRole('button', exact('เพิ่มลง Inventory')).click()
  await catalog.getByRole('button', exact('ปิดคลัง')).click()
  const results: Record<string, unknown> = {}
  /** One write while the hit is held on the writer's screen: what it sent, and where Galen ended up. */
  const during = async (name: string, page: Page, type: string, act: (sent: Promise<Record<string, unknown> & { sheet?: Record<string, unknown> }>) => Promise<void>) => {
    await reset()
    // Saving the editor goes back to the list of sheets: open Galen's again.
    if (!await page.getByRole('article', { name: 'ชีต Galen' }).count()) {
      await openPanel(page, 'ชีตในห้อง')
      await page.getByRole('button', exact('Galen')).first().click()
    }
    await page.getByRole('article', { name: 'ชีต Galen' }).locator('.sheet-hp-text', { hasText: '32/34' }).waitFor().catch(async error => {
      await page.screenshot({ path: (process.env.BEHOLDER_SHOTS ?? '.') + '/held-writes-' + name.replace(/\W+/g, '-') + '.png' })
      throw error
    })
    const { hp, damage } = await hit(page)
    const shown = await page.getByRole('article', { name: 'ชีต Galen' }).locator('.sheet-hp-text').innerText()
    const sent = nextCommand(page, type)
    await act(sent)
    const payload = await sent
    for (const seat of [dm, mira]) await seat.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 15000 })
    const after = await real()
    results[name] = { damagedHp: hp, damage, shownWhenActing: shown, sent: { hp: payload.sheet?.hp, tempHp: payload.sheet?.tempHp, conditions: payload.sheet?.conditions ?? payload.conditions }, after: { hp: after.hp, maxHp: after.maxHp, conditions: after.conditions } }
    t.diagnostic(name + ' ' + JSON.stringify(results[name]))
    return { hp, payload, after, shown }
  }
  // Every case runs and is told apart, so one lost write does not hide the next.
  const failures: string[] = []
  const check = (ok: boolean, message: string) => { if (!ok) failures.push(message) }
  const held = (shown: string, name: string) => assert.match(shown, /^32\/34/, name + ': the hit was still held on screen when the user acted (' + shown + ')')

  // Class resources (Rest tab) and wearing armor (Inventory) send the whole sheet: its HP must be the server's.
  await sheet.getByRole('tab', exact('Rest')).click()
  let out = await during('resources', mira, 'sheet', async () => { await sheet.getByRole('button', { name: /^เพิ่มทรัพยากรตามคลาส/ }).click() })
  held(out.shown, 'resources')
  check(out.payload.sheet!.hp === out.hp, 'resources: sends the server\'s HP, not the 32 on screen')
  check(out.after.hp === out.hp, 'resources: the damage stays')
  await sheet.getByRole('tab', exact('Inventory')).click()
  out = await during('equip', mira, 'sheet', async () => { await sheet.getByRole('button', exact('สวมใส่')).click() })
  held(out.shown, 'equip')
  check(out.payload.sheet!.hp === out.hp, 'equip: sends the server\'s HP')
  check(out.after.hp === out.hp, 'equip: the damage stays')

  // The player's own sheet edit, saved while the dice still roll.
  out = await during('edit', mira, 'sheet', async () => {
    await sheet.getByRole('button', exact('แก้ชีต')).click()
    const form = mira.getByRole('dialog', exact('แก้ไขชีต'))
    await form.getByLabel('ชื่อ', { exact: true }).fill('Galen')
    await form.getByRole('button', exact('บันทึกชีต')).click()
  })
  held(out.shown, 'edit')
  check(out.payload.sheet!.hp === out.hp, 'edit: sends the server\'s HP')
  check(out.after.hp === out.hp, 'edit: the damage stays')

  // QA r5 #2: the DM opens the editor during the roll, changes only the name and saves after the dice settle.
  const dmSheet = dm.getByRole('article', { name: 'ชีต Galen' })
  out = await during('late edit (DM)', dm, 'sheet', async () => {
    await dmSheet.getByRole('button', exact('แก้ชีต')).click()
    const form = dm.getByRole('dialog', exact('แก้ไขชีต'))
    await form.getByLabel('ชื่อ', { exact: true }).fill('Galen')
    await dm.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 15000 })
    await form.getByRole('button', exact('บันทึกชีต')).click()
  })
  held(out.shown, 'late edit')
  check(out.payload.sheet!.hp === out.hp, 'late edit: the HP the editor opened on (32) is not written back: ' + out.payload.sheet!.hp)
  check(out.after.hp === out.hp, 'late edit: the damage stays')

  // QA r5 #3: Poisoned, then Prone, both while the hit is held. The first shows as picked at once; the second keeps it.
  out = await during('conditions', mira, 'conditions', async () => {
    await sheet.getByRole('button', exact('Condition')).click()
    const picker = sheet.getByRole('group', exact('เลือก Condition'))
    const accepted = mira.waitForResponse(response => response.url().endsWith('/commands') && response.request().postDataJSON()?.type === 'conditions')
    await picker.getByRole('button', { name: /^Poisoned/ }).click()
    assert.equal((await accepted).status(), 200)
    check(await picker.locator('button[aria-pressed=true]', { hasText: 'Poisoned' }).waitFor({ timeout: 2000 }).then(() => true, () => false), 'conditions: Poisoned shows as picked at once')
    check(/^32\/34/.test(await sheet.locator('.sheet-hp-text').innerText()), 'conditions: while the hit is still held')
    const second = nextCommand(mira, 'conditions')
    await picker.getByRole('button', { name: /^Prone/ }).click()
    const prone = await second
    const names = (prone.conditions as { name: string }[]).map(item => item.name).sort()
    check(names.join() === 'Poisoned,Prone', 'conditions: the second command keeps Poisoned, sent ' + names.join())
  })
  held(out.shown, 'conditions')
  check(/Poisoned/.test(out.after.conditions), 'conditions: Poisoned stays (' + out.after.conditions + ')')
  check(/Prone/.test(out.after.conditions), 'conditions: Prone was added')
  check(out.after.hp === out.hp, 'conditions: the damage stays')
  await sheet.getByRole('button', exact('Condition')).click()

  // QA r5 #1: level up during the hit. Paladin 5 → 6 adds 6 Max HP; the HP is the server's plus those 6.
  out = await during('level up', mira, 'sheet', async () => {
    await sheet.getByRole('button', exact('เลเวลอัป')).click()
    await mira.getByRole('button', exact('ยืนยันเลเวลอัป')).click()
  })
  held(out.shown, 'level up')
  const gain = out.after.maxHp - 34
  check(gain > 0, 'level up: Max HP went up')
  check(out.payload.sheet!.hp === out.hp + gain, 'level up: sends the server\'s HP plus the gain, not ' + out.payload.sheet!.hp)
  check(out.after.hp === out.hp + gain, 'level up: the damage stays')
  t.diagnostic('writes during a hold ' + JSON.stringify(results))
  assert.deepEqual(failures, [], 'writes during a hold')
  for (const page of [dm, mira]) await page.close()
})

test('0.32.1 r5: an Adventure Log line waiting for its dice is not in the page for screen readers either, and shows with its dice', { timeout: 120000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const { dm, mira, url, hit } = await heldTable(browser, 'Quiet log')
  await mira.goto(url)
  await mira.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  await openPanel(mira, 'บันทึกการผจญภัย')
  const watch = await watchResults(mira)
  // Per frame, when the log's text (all of it, seen or not) first holds each total and the HP line.
  await mira.evaluate(() => {
    const marks: Record<string, number> = {}
    Object.assign(window, { logText: marks })
    const tick = () => {
      const text = document.querySelector('.adventure-log-list')?.textContent ?? ''
      for (const number of text.match(/\d+/g) ?? []) marks['n ' + number] ??= performance.now()
      for (const match of text.matchAll(/เสีย (\d+) HP/g)) marks['hp ' + match[1]] ??= performance.now()
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  const { damage } = await hit(mira)
  const rolling = await mira.getByRole('region', exact('บันทึกการผจญภัย')).ariaSnapshot().catch(() => mira.locator('.adventure-log').ariaSnapshot())
  await mira.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 15000 })
  await mira.waitForTimeout(300)
  const marks = await mira.evaluate(() => (window as unknown as { logText: Record<string, number> }).logText)
  const done = (await watch.done(damage))!
  t.diagnostic(JSON.stringify({ damage, hpLine: Math.round(marks['hp ' + damage] - done), rolling }))
  // Clock times ("- time: 14:57") are not totals: a damage of 5 or 14 must not match them.
  const said = rolling.split('\n').filter(line => !/^\s*- time:/.test(line)).join('\n')
  assert.ok(!said.includes('เสีย ' + damage + ' HP') && !said.match(new RegExp('\\b' + damage + '\\b')), 'while the dice roll, the accessibility tree has neither the damage nor the HP line: ' + rolling)
  assert.ok(marks['hp ' + damage] >= done - 20, 'the HP line enters the page only when the damage dice are done: ' + Math.round(marks['hp ' + damage] - done) + ' ms')
  assert.ok(marks['n ' + damage] >= done - 20, 'so does the damage total')
  assert.ok(marks['hp ' + damage] - done < 300, 'and right then')
  const settled = await mira.locator('.adventure-log').ariaSnapshot()
  assert.ok(settled.includes('เสีย ' + damage + ' HP'), 'then screen readers have it: ' + settled)
  for (const page of [dm, mira]) await page.close()
})

async function startTable(page: Page, name: string) {
  const field = page.getByLabel('ชื่อห้อง')
  const write = page.getByRole('button', exact('เขียนเรื่องใหม่'))
  await field.or(write).first().waitFor()
  if (!await field.isVisible()) await write.click()
  await field.fill(name)
  await page.getByRole('button', exact('สร้างห้อง DM')).click()
}

/** Open a panel from the HUD rail. On narrow screens the rail is folded behind the menu button. */
test('0.18: the token wheel pages its commands and the DM revives a dead monster by healing it', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Release 0.18', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => (await dm.request.get(path)).json() as Promise<Snapshot>
  const command = async (body: Record<string, unknown>) => {
    const response = await dm.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state()).revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  await command({ type: 'scene', name: 'Crypt', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  await command({ type: 'activate', sceneId })
  await command({ type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Ghoul', hp: 0, maxHp: 22 }, x: 5, y: 4 })
  assert.equal((await state()).actors[0].life, 'dead')
  await dm.goto(base + '/room/' + room.id)
  const canvas = dm.locator(boardCanvas + '[data-renderer=pixi]')
  await canvas.waitFor()
  const frame = (await canvas.boundingBox())!
  await dm.mouse.click(frame.x + 36 + 5.5 * 48, frame.y + 36 + 4.5 * 48)
  const wheel = dm.getByRole('toolbar', exact('คำสั่งของ Ghoul'))
  await wheel.waitFor()
  assert.ok(await wheel.locator('.action-wheel-item').count() <= 6, 'six commands at most per page')
  // Page 1 starts with reviving; the rest is one click on the page button away.
  await wheel.getByRole('button', exact('ชุบชีวิต')).waitFor()
  await wheel.getByRole('button', exact('หน้าถัดไปของคำสั่ง')).click()
  await wheel.getByRole('button', exact('เปิดการต่อสู้')).waitFor()
  await wheel.getByRole('button', exact('หน้าถัดไปของคำสั่ง')).click()
  await wheel.getByRole('button', exact('ชุบชีวิต')).click()
  const dialog = dm.locator('.dialog').filter({ hasText: 'ปรับ HP · Ghoul' })
  await dialog.getByText('เสียชีวิตแล้ว').waitFor()
  await dialog.getByLabel('จำนวน').fill('9')
  await dialog.getByRole('button', exact('ยืนยันการปรับ HP')).click()
  await waitInPage(dm, async url => { const ghoul = (await (await fetch(url)).json()).actors[0]; return ghoul.life === 'active' && ghoul.hp === 9 }, path)
  await dm.screenshot({ path: '.data/0.18-wheel.png' })
})

test('0.19: a player writes a note in เอกสาร, and reads the letter the DM put in their bag', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser)
  const mira = await seat(browser)
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Notes', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async (page: Page) => (await page.request.get(path)).json() as Promise<Snapshot>
  const command = async (page: Page, body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state(page)).revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  await mira.request.post(base + '/api/join', { data: { invite: room.invite, name: 'Mira', role: 'player' } })
  await command(mira, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Mira Hero' } })
  const hero = (await state(mira)).actors.find(actor => actor.name === 'Mira Hero')!
  await mira.goto(base + '/room/' + room.id)
  await openPanel(mira, 'เอกสาร')
  await mira.getByText('ยังไม่มีโน้ต').waitFor()
  await mira.getByRole('button', exact('เขียนโน้ต')).click()
  const editor = mira.getByRole('dialog', { name: 'เขียนโน้ต' })
  await editor.getByLabel('หัวข้อ').fill('บันทึกวันแรก')
  await editor.getByLabel('ข้อความ').fill('นายกเทศมนตรีโกหกเรื่องบ่อน้ำ')
  await editor.getByRole('button', exact('บันทึกโน้ต')).click()
  const read = mira.getByRole('dialog', { name: 'บันทึกวันแรก' })
  await read.getByText('นายกเทศมนตรีโกหกเรื่องบ่อน้ำ').waitFor()
  await read.getByRole('button', exact('ปิด')).click()
  // The DM gives a letter: it lands in her bag and in เอกสาร.
  await command(dm, { type: 'inventoryAdd', actorId: hero.id, item: { name: 'จดหมายจากท่านเคานต์', description: '', note: 'มาคนเดียว' } })
  await mira.getByRole('button', exact('อ่าน จดหมายจากท่านเคานต์')).click()
  await mira.getByRole('dialog', { name: 'จดหมายจากท่านเคานต์' }).getByText('มาคนเดียว').waitFor()
  await mira.screenshot({ path: '.data/0.19-note.png' })
  const notes = (await state(dm)).actors.find(actor => actor.id === hero.id)!.inventory!.filter(item => item.note !== undefined).map(item => item.name)
  assert.deepEqual(notes.sort(), ['จดหมายจากท่านเคานต์', 'บันทึกวันแรก'])
})

test('0.15–0.16: the DM builds and places an encounter, a player buys from a shop and edits their purse, and a world map is pinned, shared and presented', { timeout: 180000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const mira = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Release 0.17', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async (page: Page) => (await page.request.get(path)).json() as Promise<Snapshot>
  const command = async (page: Page, body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state(page)).revision } })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  await command(dm, { type: 'scene', name: 'Market', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state(dm)).scenes[0].id
  await command(dm, { type: 'activate', sceneId })
  await mira.request.post(base + '/api/join', { data: { invite: room.invite, name: 'Mira', role: 'player' } })
  await command(mira, { type: 'place', sceneId, sheet: { ...blankSheet(), name: 'Mira Hero', classLevel: 'Fighter 3', inventory: [{ name: '15 gp', description: '' }] }, x: 2, y: 2 })
  await command(dm, { type: 'importObject', sceneId, x: 5, y: 2, definition: { kind: 'shop', name: 'Ironmonger', description: '', items: [
    { name: 'Rope', description: '', ref: 'srd-5.2.1:equipment:rope', price: 100 }, { name: 'Odd Idol', description: '' }] } })
  for (const page of [dm, mira]) {
    await page.goto(base + '/room/' + room.id)
    await page.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  }
  const at = async (page: Page, x: number, y: number) => {
    const frame = (await page.locator(boardCanvas).boundingBox())!
    return { x: frame.x + 36 + x * 48, y: frame.y + 36 + y * 48 }
  }

  // Encounter builder: Mira's level 3 sets the budget; two Goblin Warriors are 100 XP, Low.
  await openPanel(dm, 'Encounter')
  const builder = dm.locator('.encounters')
  await builder.getByText('เลเวล 3').waitFor()
  await builder.getByText('150 XP', { exact: true }).waitFor()
  await builder.getByLabel('ค้นมอนสเตอร์').fill('Goblin Warrior')
  await builder.getByRole('button', exact('เพิ่ม Goblin Warrior')).click()
  await builder.getByRole('button', exact('เพิ่ม Goblin Warrior')).click()
  assert.equal(await builder.getByLabel('จำนวน Goblin Warrior').inputValue(), '2')
  await builder.locator('.encounter-total').getByText('100 XP').waitFor()
  await builder.getByLabel('ชื่อ Encounter').fill('Ambush')
  await builder.getByRole('button', exact('บันทึกไว้ใช้ทีหลัง')).click()
  await builder.getByRole('button', exact('วาง Ambush')).click()
  await dm.getByText('คลิกช่องเพื่อวาง Ambush').waitFor()
  const spot = await at(dm, 8.5, 5.5)
  await dm.mouse.click(spot.x, spot.y)
  await waitInPage(dm, async url => (await (await fetch(url)).json()).actors.filter((actor: { kind: string }) => actor.kind === 'monster').length === 2, path)
  assert.equal((await state(mira)).encounters, undefined, 'Mira never gets the encounter')
  await dm.screenshot({ path: '.data/0.17-encounter.png' })

  // Scene tools and an open panel side by side, not on top of each other.
  await openPanel(dm, 'Encounter')
  await dm.getByRole('button', exact('เครื่องมือฉาก')).click()
  const tools = (await dm.getByRole('toolbar', { name: 'เครื่องมือฉาก' }).boundingBox())!
  const dock = (await dm.locator('.hud-dock').boundingBox())!
  assert.ok(tools.x + tools.width <= dock.x + 1, 'the scene tools end left of the dock: ' + JSON.stringify({ tools, dock }))
  await dm.screenshot({ path: '.data/0.17-tools-and-dock.png' })
  await dm.getByRole('button', exact('เครื่องมือฉาก')).click()

  // Shop: Mira buys a rope with the coins that were an item in her bag, then sets her purse by hand.
  const shopAt = await at(mira, 5.5, 2.5)
  await mira.mouse.click(shopAt.x, shopAt.y, { button: 'right' })
  await mira.getByRole('menuitem', exact('โต้ตอบกับ Object')).or(mira.getByRole('button', exact('โต้ตอบกับ Object'))).first().click()
  const shop = mira.getByRole('dialog', { name: 'Ironmonger' })
  await shop.getByText('ถุงเงินของ Mira Hero:').waitFor()
  await shop.getByText('15 gp', { exact: true }).first().waitFor()
  assert.equal(await shop.getByRole('button', exact('ซื้อ Odd Idol')).count(), 0, 'no price: agree it with the DM')
  await shop.getByRole('button', exact('ซื้อ Rope')).click()
  await waitInPage(mira, async url => (await (await fetch(url)).json()).actors[0].coins?.gp === 14, path)
  assert.ok((await state(mira)).actors[0].inventory!.some(item => item.name === 'Rope'))
  await mira.screenshot({ path: '.data/0.17-shop.png' })
  await shop.getByRole('button', exact('แก้ถุงเงิน')).click()
  await shop.getByLabel('gp', { exact: true }).fill('20')
  await shop.getByRole('button', exact('บันทึก')).click()
  await waitInPage(mira, async url => (await (await fetch(url)).json()).actors[0].coins?.gp === 20, path)
  await shop.getByRole('button', exact('ปิด')).click()

  // World map: the DM adds one with a picture, pins a hidden town, shares it and reveals the pin.
  const sharp = (await import('sharp')).default
  const picture = await sharp({ create: { width: 800, height: 500, channels: 3, background: '#4a6a3a' } }).png().toBuffer()
  await openPanel(dm, 'แผนที่โลก')
  const panel = dm.locator('.world-maps')
  await panel.getByLabel('ชื่อ').fill('Sword Coast')
  await panel.getByLabel('ภาพแผนที่ (PNG, JPEG, WebP)').setInputFiles({ name: 'coast.png', mimeType: 'image/png', buffer: picture })
  await panel.getByRole('button', exact('+ แผนที่')).click()
  await confirmImageScale(dm)
  await panel.getByRole('button', exact('เปิด Sword Coast')).waitFor()
  await waitInPage(dm, async url => Boolean((await (await fetch(url)).json()).worldMaps?.[0]?.image), path)
  await panel.getByRole('button', exact('แชร์ให้ผู้เล่น')).click()
  await panel.getByRole('button', exact('เปิด Sword Coast')).click()
  const viewer = dm.getByRole('dialog', { name: 'แผนที่โลก · Sword Coast' })
  await viewer.locator('.world-layer img').waitFor()
  await viewer.getByRole('button', exact('ปักหมุด')).click()
  const frame = (await viewer.locator('.world-frame').boundingBox())!
  await dm.mouse.click(frame.x + frame.width / 2, frame.y + frame.height / 2)
  const form = viewer.locator('.world-pin-form')
  await form.getByLabel('ชื่อ').fill('Phandalin')
  await form.getByRole('button', exact('ปักหมุด')).click()
  await viewer.getByRole('button', exact('หมุด Phandalin (ซ่อนจากผู้เล่น)')).waitFor()
  const placed = (await state(dm)).worldMaps![0].pins[0]
  assert.ok(Math.abs(placed.x - .5) < .02 && Math.abs(placed.y - .5) < .02, 'the pin lands where it was clicked: ' + JSON.stringify(placed))
  assert.equal((await state(mira)).worldMaps![0].pins.length, 0, 'hidden from Mira')
  await viewer.getByRole('button', exact('หมุด Phandalin (ซ่อนจากผู้เล่น)')).click()
  await viewer.getByRole('button', exact('เปิดเผยให้ผู้เล่น')).click()
  await viewer.getByRole('button', exact('หมุด Phandalin')).waitFor()
  await dm.screenshot({ path: '.data/0.17-world-dm.png' })
  await viewer.locator('.world-tools').getByRole('button', exact('ปิด')).click()
  await viewer.waitFor({ state: 'detached' })

  // Mira opens it, sees the town and moves the party; then the DM presents it full screen.
  await openPanel(mira, 'แผนที่โลก')
  await mira.locator('.world-maps').getByRole('button', exact('เปิด Sword Coast')).click()
  const hers = mira.getByRole('dialog', { name: 'แผนที่โลก · Sword Coast' })
  await hers.getByRole('button', exact('หมุด Phandalin')).waitFor()
  await hers.getByRole('button', exact('ย้ายปาร์ตี้')).click()
  const herFrame = (await hers.locator('.world-frame').boundingBox())!
  await mira.mouse.click(herFrame.x + herFrame.width * .4, herFrame.y + herFrame.height / 2)
  await hers.getByRole('img', exact('ปาร์ตี้อยู่ที่นี่')).waitFor()
  assert.ok((await state(dm)).worldMaps![0].party)
  await mira.screenshot({ path: '.data/0.17-world-player.png' })
  await hers.getByRole('button', exact('ปิด')).click()
  await panel.getByRole('button', exact('นำเสนอ Sword Coast')).click()
  await mira.getByRole('dialog', { name: 'DM กำลังนำเสนอ · Sword Coast' }).waitFor()
  await panel.getByRole('button', exact('หยุดนำเสนอ')).click()
  await mira.getByRole('dialog', { name: 'DM กำลังนำเสนอ · Sword Coast' }).waitFor({ state: 'detached' })
})

/** Mira's Galen (main) and Owl (companion) and the DM's Ghoul on one scene; `mira` has her own sheet open from the list. */
async function sheetTable(browser: Browser, name: string, options: Parameters<Browser['newPage']>[0]) {
  const dm = await seat(browser)
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name, member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => (await (await dm.request.get(path)).json()) as Snapshot
  const command = async (page: Page, body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state()).revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  const mira = await seat(browser, options)
  mira.setDefaultTimeout(10000)
  assert.equal((await mira.request.post(base + '/api/join', { data: { invite: room.invite, name: 'Mira', role: 'player' } })).status(), 200)
  for (const scene of ['Field', 'Cave']) await command(dm, { type: 'scene', name: scene, cell: 48, originX: 0, originY: 0 })
  const [sceneId, caveId] = (await state()).scenes.map(scene => scene.id)
  await command(dm, { type: 'activate', sceneId })
  const actorId = async (actor: string) => (await state()).actors.find(item => item.name === actor)!.id
  for (const [actor, x, y, role] of [['Galen', 2, 3, 'character'], ['Owl', 8, 3, 'companion']] as const) {
    await command(mira, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: actor, hp: 20, maxHp: 20 } })
    await command(mira, { type: 'place', sceneId, actorId: await actorId(actor), role, x, y })
  }
  await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Ghoul', hp: 90, maxHp: 90 }, x: 6, y: 1 })
  const url = base + '/room/' + room.id
  await mira.goto(url)
  await mira.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  await openPanel(mira, 'ชีตในห้อง')
  await mira.locator('.actor-item').getByRole('button', exact('Galen')).click()
  const sheet = mira.getByRole('article', { name: 'ชีต Galen' })
  await sheet.waitFor()
  return { dm, mira, sheet, state, command, sceneId, caveId, actorId, url }
}

test('a player\'s own sheet stays open on its character: board, panels, combat, scenes and reload; Escape and the close button close it', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const table = await sheetTable(browser, 'Kept sheet', { viewport: { width: 1366, height: 768 } })
  const { dm, mira, sheet, command, sceneId, caveId, actorId, url } = table
  const press = async (x: number, y: number) => { const at = await squareAt(mira, x, y); await mira.mouse.click(at.x, at.y) }
  const kept = async (after: string) => {
    await mira.waitForTimeout(250)
    assert.equal(await sheet.isVisible(), true, 'the sheet is open after ' + after)
    assert.equal(await mira.locator('.sheet-view').first().getAttribute('aria-label'), 'ชีต Galen', 'and first after ' + after)
  }
  await press(12, 1); await kept('a click on the empty board')
  await press(8, 3); await kept('picking the companion')
  await mira.locator('.action-bar-who').getByText('Owl').first().waitFor()
  await press(6, 1); await kept('picking an enemy')
  const from = await squareAt(mira, 8, 3), to = await squareAt(mira, 8, 4)
  await mira.mouse.move(from.x, from.y); await mira.mouse.down(); await mira.mouse.move(to.x, to.y, { steps: 4 }); await mira.mouse.up()
  await kept('dragging the companion')

  // Another panel, then another sheet, open under it. The board, Action Bar and dice stay clear of the dock.
  await openPanel(mira, 'บันทึกการผจญภัย'); await kept('opening the log')
  assert.equal(await mira.locator('.hud-dock-panel').count(), 2)
  await openPanel(mira, 'ชีตในห้อง')
  await mira.locator('.actor-item').getByRole('button', exact('Owl')).click()
  await mira.getByRole('article', { name: 'ชีต Owl' }).waitFor(); await kept('opening another sheet')
  const dock = (await mira.locator('.hud-dock').boundingBox())!
  for (const piece of ['.dice-bar', '.action-bar']) {
    const box = (await mira.locator(piece).boundingBox())!
    assert.ok(box.x + box.width <= dock.x, piece + ' is beside the sheet, not under it')
  }
  await mira.keyboard.press('Escape'); await kept('the first Escape, which closes the other sheet')
  assert.equal(await mira.locator('.hud-dock-panel').count(), 1)

  await command(dm, { type: 'combat', sceneId, participants: [await actorId('Galen'), await actorId('Ghoul')] })
  await mira.locator('.initiative-entry').first().waitFor(); await kept('combat starting')
  await command(dm, { type: 'next', sceneId }); await kept('a turn change')
  await mira.locator('.initiative-entry').last().click(); await kept('a click on the turn order')
  await command(dm, { type: 'activate', sceneId: caveId })
  await mira.getByRole('heading', exact('Cave')).waitFor(); await kept('a scene change')

  // Tab and scroll come back after a reload, on this device and in this room.
  await sheet.getByRole('tab', exact('ภาพรวม')).click()
  const scrolled = () => mira.locator('.hud-dock-body').first().evaluate(body => body.scrollTop)
  await mira.locator('.hud-dock-body').first().evaluate(body => { body.scrollTop = 180 })
  await mira.waitForFunction(() => Object.values(JSON.parse(localStorage.getItem('beholder.sheets') ?? '{}') as Record<string, { top: number }>)[0]?.top === 180)
  await mira.reload(); await sheet.waitFor(); await kept('a reload')
  assert.equal(await scrolled(), 180)
  await sheet.getByRole('tab', exact('Inventory')).click()
  await mira.reload(); await sheet.waitFor()
  assert.equal(await sheet.getByRole('tab', exact('Inventory')).getAttribute('aria-selected'), 'true')

  await mira.keyboard.press('Escape')
  await sheet.waitFor({ state: 'detached' })
  await openPanel(mira, 'ชีตในห้อง')
  await mira.locator('.actor-item').getByRole('button', exact('Galen')).click()
  await mira.getByRole('button', exact('ปิด ชีตตัวละคร')).click()
  await sheet.waitFor({ state: 'detached' })
  await mira.goto(url); await mira.locator(boardCanvas).waitFor(); await mira.waitForTimeout(500)
  assert.equal(await sheet.count(), 0, 'a sheet closed by its owner stays closed')
})

test('the DM\'s open sheet does not follow the board, and a pinned one is not replaced', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const { dm, url } = await sheetTable(browser, 'DM sheet', { viewport: { width: 1366, height: 768 } })
  await dm.setViewportSize({ width: 1366, height: 768 })
  await dm.goto(url)
  await dm.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  const open = async (name: string) => { await openPanel(dm, 'ชีตในห้อง'); await dm.locator('.actor-item').getByRole('button', exact(name)).click() }
  const names = () => dm.locator('.sheet-view').evaluateAll(all => all.map(item => item.getAttribute('aria-label')))
  await open('Ghoul')
  await dm.getByRole('article', { name: 'ชีต Ghoul' }).waitFor()
  for (const [x, y] of [[2, 3], [12, 1]]) { const at = await squareAt(dm, x, y); await dm.mouse.click(at.x, at.y); await dm.waitForTimeout(250); assert.deepEqual(await names(), ['ชีต Ghoul']) }
  await dm.getByRole('button', exact('ปักหมุด ชีตตัวละคร')).click()
  await open('Galen')
  await dm.getByRole('article', { name: 'ชีต Galen' }).waitFor()
  assert.deepEqual(await names(), ['ชีต Ghoul', 'ชีต Galen'])
  await dm.getByRole('button', exact('ปิด ชีตตัวละคร')).click()
  await dm.waitForTimeout(250)
  assert.deepEqual(await names(), ['ชีต Galen'], 'the one under it moves up')
})

test('on a phone the open sheet tucks into a tab for the board or another panel, and comes back in place', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const { mira, sheet } = await sheetTable(browser, 'Phone sheet', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const tab = mira.getByRole('button', exact('กลับไปที่ชีต Galen'))
  const body = mira.locator('.hud-dock-body').first()
  await body.evaluate(element => { element.scrollTop = 150 })
  const at = await squareAt(mira, 6, 1)
  await mira.touchscreen.tap(at.x, at.y)
  await tab.waitFor()
  assert.equal(await sheet.isVisible(), false, 'the map is free')
  await tab.tap()
  await sheet.waitFor()
  assert.equal(await body.evaluate(element => element.scrollTop), 150)
  // The menu button makes room for the rail; the panel it opens shows alone, with the tab right above it.
  await openPanel(mira, 'บันทึกการผจญภัย')
  await mira.locator('.adventure-log').waitFor()
  assert.equal(await sheet.isVisible(), false)
  await tab.tap()
  await sheet.waitFor()
  assert.equal(await mira.locator('.adventure-log').count(), 0)
  await mira.getByRole('button', exact('ย่อ ชีตตัวละคร')).tap()
  await tab.waitFor()
  await mira.reload()
  await tab.tap()
  await sheet.waitFor()
  assert.equal(await body.evaluate(element => element.scrollTop), 150, 'tucked, reloaded and back in place')
  await mira.getByRole('button', exact('ปิด ชีตตัวละคร')).tap()
  await sheet.waitFor({ state: 'detached' })
  assert.equal(await tab.count(), 0)
})

test('on a phone your own two sheets never replace each other: closing one returns to the other, in either order', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const { mira, sheet: galen } = await sheetTable(browser, 'Two phone sheets', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const owl = mira.getByRole('article', { name: 'ชีต Owl' })
  const tab = (name: string) => mira.getByRole('button', exact('กลับไปที่ชีต ' + name))
  const open = async (name: string) => { await openPanel(mira, 'ชีตในห้อง'); await mira.locator('.actor-item').getByRole('button', exact(name)).tap() }
  const close = () => mira.locator('.hud-dock-panel:visible').getByRole('button', { name: /^ปิด ชีต/ }).tap()
  // Main first, then the companion: closing the companion returns to the main character.
  await open('Owl'); await owl.waitFor(); await tab('Galen').waitFor()
  await close(); await galen.waitFor()
  assert.equal(await owl.count(), 0)
  // Again, but switch back by the tab and close the main one: the companion returns.
  await open('Owl'); await tab('Galen').tap(); await galen.waitFor(); await tab('Owl').waitFor()
  await close(); await owl.waitFor()
  // Companion first, then the main character (the reported case).
  await open('Galen'); await galen.waitFor(); await tab('Owl').waitFor()
  assert.equal(await owl.isVisible(), false, 'one sheet at a time')
  // Tucked for the map, both are still there.
  await mira.getByRole('button', exact('ย่อ ชีตตัวละคร')).tap()
  await tab('Galen').tap(); await galen.waitFor(); await tab('Owl').waitFor()
  await close(); await owl.waitFor()
  await close(); await owl.waitFor({ state: 'detached' })
  assert.equal(await mira.locator('.sheet-tab').count(), 0)
})

test('on a phone the sheet tab leaves tokens, the dice bar, the token ring and the end-turn button free', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const { dm, mira, command, sceneId, actorId } = await sheetTable(browser, 'Phone tab', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  await mira.getByRole('button', exact('ย่อ ชีตตัวละคร')).tap()
  const tab = mira.locator('.sheet-tab')
  await tab.waitFor()
  // Every square the tab reaches keeps its middle free for the token on it.
  const reached = async () => {
    const box = (await tab.boundingBox())!
    const hits: string[] = []
    for (let x = 0; x < 8; x++) for (let y = 0; y < 17; y++) {
      const at = await squareAt(mira, x, y)
      if (at.x >= box.x && at.x <= box.x + box.width && at.y >= box.y && at.y <= box.y + box.height) hits.push(x + ',' + y)
    }
    return hits
  }
  assert.deepEqual(await reached(), [])
  for (const [name, x] of [['Imp', 5], ['Bat', 6]] as const) {
    await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name }, x, y: 12 })
    await mira.waitForTimeout(400)
    const at = await squareAt(mira, x, 12)
    await mira.touchscreen.tap(at.x, at.y)
    await mira.locator('.action-wheel-plate').getByText(name).first().waitFor()
  }
  // In a fight on her own turn, with the token ring still open: nothing she presses is under the tab.
  await command(dm, { type: 'combat', sceneId, participants: [await actorId('Galen'), await actorId('Ghoul')] })
  const fight = async () => (await (await dm.request.get(base + '/api/rooms/' + roomIdOf(mira.url()))).json() as Snapshot).scenes.find(scene => scene.id === sceneId)!.combat!
  const now = await fight()
  if (now.order[now.turn].actorId !== await actorId('Galen')) await command(dm, { type: 'next', sceneId })
  await mira.locator('.turn-banner-end').waitFor()
  // Her turn opens the Action Bar; folded, the tab is back in its strip.
  await mira.getByRole('button', exact('ย่อ Action Bar')).tap()
  assert.ok(await mira.locator('.action-wheel-item').count())
  const box = (await tab.boundingBox())!
  const overlaps = await mira.evaluate(at => [...document.querySelectorAll('.turn-banner-end, .dice-bar .dice-row, .action-wheel-item, .action-bar, .board-status button')].filter(item => {
    const rect = item.getBoundingClientRect()
    return rect.width && rect.left < at.x + at.width && rect.right > at.x && rect.top < at.y + at.height && rect.bottom > at.y
  }).map(item => item.className + ' ' + item.textContent), box)
  assert.deepEqual(overlaps, [])
  await tab.tap()
  await mira.getByRole('article', { name: 'ชีต Galen' }).waitFor()
})

test('0.27: only the player who placed a Temp monster opens its sheet; another player sees no เปิดชีต', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Release 0.27 temp', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => (await (await dm.request.get(path)).json()) as Snapshot
  const command = async (page: Page, body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state()).revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  await command(dm, { type: 'scene', name: 'Den', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  const seats: Page[] = []
  for (const name of ['Mira', 'Oren']) {
    const page = await seat(browser, { viewport: { width: 1280, height: 800 } })
    assert.equal((await page.request.post(base + '/api/join', { data: { invite: room.invite, name, role: 'player' } })).status(), 200)
    seats.push(page)
  }
  const [mira, oren] = seats
  await command(mira, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Wolf', hp: 11, maxHp: 11, ac: 13 }, x: 5, y: 4 })
  const wolf = (await state()).scenes[0].tokens[0]
  for (const [page, sees] of [[mira, true], [oren, false]] as const) {
    await page.goto(base + '/room/' + room.id)
    await page.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
    // Screen = camera + (cell + ½) × 48 × zoom (scene origin 0).
    const canvas = page.locator(boardCanvas)
    const [cx, cy] = (await canvas.getAttribute('data-camera'))!.split(',').map(Number)
    const zoom = Number(await canvas.getAttribute('data-zoom'))
    const at = { x: cx + (wolf.x + .5) * 48 * zoom, y: cy + (wolf.y + .5) * 48 * zoom }
    await page.locator(boardCanvas).click({ position: at, button: 'right' })
    const menu = page.locator('.context-popover')
    await menu.waitFor()
    assert.equal(await menu.locator('strong').textContent(), 'Wolf', 'the menu is for the Wolf token')
    assert.equal(await menu.getByRole('button', exact('เปิดชีต')).count(), sees ? 1 : 0, (sees ? 'Mira' : 'Oren') + ' and เปิดชีต')
    // The snapshot agrees: no full sheet (and no AC) for the player who did not place it.
    const view = await (await page.request.get(path)).json() as Snapshot
    assert.equal(view.actors.some(actor => actor.id === wolf.actorId), sees)
    assert.equal(view.publicActors.find(actor => actor.id === wolf.actorId)?.ac, sees ? 13 : undefined)
    // Review: the token bar's controls follow the same rule (the placer gets สภาพ, the other player does not).
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })
    await page.locator(boardCanvas).click({ position: at })
    await page.waitForTimeout(400)
    assert.equal(await page.getByRole('button', exact('สภาพ')).count() > 0, sees, (sees ? 'Mira' : 'Oren') + ' and the สภาพ control')
  }
})

test('0.28: a player adjusts their own Character HP from the wheel; the box opens beside the pointer, not over the token', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Release 0.28 hp', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => (await (await dm.request.get(path)).json()) as Snapshot
  const command = async (page: Page, body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state()).revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  await command(dm, { type: 'scene', name: 'Camp', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  const mira = await seat(browser, { viewport: { width: 1280, height: 800 } })
  assert.equal((await mira.request.post(base + '/api/join', { data: { invite: room.invite, name: 'Mira', role: 'player' } })).status(), 200)
  await command(mira, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Lyra', hp: 20, maxHp: 20 } })
  const lyra = (await state()).actors.find(actor => actor.name === 'Lyra')!
  await command(mira, { type: 'place', sceneId, actorId: lyra.id, role: 'character', x: 5, y: 4 })
  await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Rat', hp: 7, maxHp: 7 }, x: 9, y: 4 })
  await mira.goto(base + '/room/' + room.id)
  const canvas = mira.locator(boardCanvas + '[data-renderer=pixi]')
  await canvas.waitFor()
  await mira.waitForTimeout(500)
  const screen = async (x: number, y: number) => {
    const [cx, cy] = (await canvas.getAttribute('data-camera'))!.split(',').map(Number)
    const zoom = Number(await canvas.getAttribute('data-zoom'))
    const frame = (await canvas.boundingBox())!
    return { x: frame.x + cx + (x + .5) * 48 * zoom, y: frame.y + cy + (y + .5) * 48 * zoom, cell: 48 * zoom }
  }
  // Her own character: ปรับ HP is on the menu; the box sits beside the pointer and leaves the token uncovered.
  const at = await screen(5, 4)
  await mira.mouse.click(at.x, at.y, { button: 'right' })
  await mira.locator('.context-popover').getByRole('button', exact('ปรับ HP')).click()
  const box = mira.getByRole('dialog', exact('ปรับ HP · Lyra'))
  await box.waitFor()
  assert.equal(await mira.locator('.scrim').count(), 0, 'no scrim over the board')
  const frame = (await box.boundingBox())!
  const token = { left: at.x - at.cell / 2, right: at.x + at.cell / 2, top: at.y - at.cell / 2, bottom: at.y + at.cell / 2 }
  const overlaps = frame.x < token.right && frame.x + frame.width > token.left && frame.y < token.bottom && frame.y + frame.height > token.top
  assert.ok(!overlaps, 'the box does not cover the token')
  assert.ok(Math.abs(frame.x - at.x) < 340 && Math.abs(frame.y - at.y) < 380, 'the box opens near the pointer')
  // Review: with the fold open (damage type, Temp HP) the confirm button is still inside the window.
  const reachable = async (page: Page, dialog: typeof box) => {
    await dialog.locator('summary').click()
    const button = dialog.getByRole('button', exact('ยืนยันการปรับ HP'))
    await button.scrollIntoViewIfNeeded()
    const b = (await button.boundingBox())!
    const view = page.viewportSize()!
    assert.ok(b.y >= 0 && b.y + b.height <= view.height && b.x >= 0 && b.x + b.width <= view.width, 'confirm button inside the window: ' + JSON.stringify(b))
    await dialog.locator('summary').click()
  }
  await reachable(mira, box)
  await box.getByRole('button', exact('ลด 5')).click()
  await box.getByRole('button', exact('ลด 1')).click()
  assert.equal(await box.getByLabel('จำนวน').inputValue(), '-6')
  await box.getByLabel('จำนวน').press('Enter')
  await box.waitFor({ state: 'detached' })
  await waitInPage(mira, async url => (await (await fetch(url)).json()).actors.find((actor: { name: string }) => actor.name === 'Lyra')?.hp === 14, path)
  // The quick field on her token bar works for her too.
  await mira.mouse.click(at.x, at.y)
  const quick = mira.getByLabel('ปรับ HP ของ Lyra')
  await quick.fill('3')
  await quick.press('Enter')
  await waitInPage(mira, async url => (await (await fetch(url)).json()).actors.find((actor: { name: string }) => actor.name === 'Lyra')?.hp === 17, path)
  // The DM's Rat: no ปรับ HP for her.
  await mira.keyboard.press('Escape')
  const rat = await screen(9, 4)
  await mira.mouse.click(rat.x, rat.y, { button: 'right' })
  const menu = mira.locator('.context-popover')
  await menu.waitFor()
  assert.equal(await menu.locator('strong').textContent(), 'Rat')
  assert.equal(await menu.getByRole('button', exact('ปรับ HP')).count(), 0)
  // Review: on a phone the box leaves the token uncovered too, fold open or not.
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } })
  await phone.context().addCookies(await mira.context().cookies())
  await phone.addInitScript(() => localStorage.setItem('beholder.prefs', JSON.stringify({ tourSeen: { dm: true, player: true }, seenNews: 'all', dicePin: true })))
  await phone.goto(base + '/room/' + room.id)
  const phoneCanvas = phone.locator(boardCanvas + '[data-renderer=pixi]')
  await phoneCanvas.waitFor()
  await phone.waitForTimeout(500)
  const [px, py] = (await phoneCanvas.getAttribute('data-camera'))!.split(',').map(Number)
  const pz = Number(await phoneCanvas.getAttribute('data-zoom'))
  const pf = (await phoneCanvas.boundingBox())!
  const onPhone = { x: pf.x + px + 5.5 * 48 * pz, y: pf.y + py + 4.5 * 48 * pz, cell: 48 * pz }
  await phone.mouse.click(onPhone.x, onPhone.y, { button: 'right' })
  await phone.locator('.context-popover').getByRole('button', exact('ปรับ HP')).click()
  const phoneBox = phone.getByRole('dialog', exact('ปรับ HP · Lyra'))
  await phoneBox.waitFor()
  for (const fold of [false, true]) {
    if (fold) await phoneBox.locator('summary').click()
    await phone.waitForTimeout(200)
    const f = (await phoneBox.boundingBox())!
    const half = onPhone.cell / 2
    // (the token's square: half a cell each way from its centre)
    const over = f.x < onPhone.x + half && f.x + f.width > onPhone.x - half && f.y < onPhone.y + half && f.y + f.height > onPhone.y - half
    assert.ok(!over, 'phone: the box does not cover the token (fold ' + fold + '): ' + JSON.stringify(f))
  }
  await phoneBox.locator('summary').click()
  await reachable(phone, phoneBox)
  await phone.close()
})

test('0.29: a Rogue adds Sneak Attack after a hit; the DM sees it as its own line and can reject it', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Release 0.29 riders', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => (await (await dm.request.get(path)).json()) as Snapshot
  const command = async (page: Page, body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state()).revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  await command(dm, { type: 'scene', name: 'Alley', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  const mira = await seat(browser, { viewport: { width: 1280, height: 800 } })
  assert.equal((await mira.request.post(base + '/api/join', { data: { invite: room.invite, name: 'Mira', role: 'player' } })).status(), 200)
  const dagger = { name: 'Dagger', bonus: 5, damage: '1d4+3', damageKind: 'piercing', notes: 'DEX · Finesse · Light', ability: 'DEX', light: true, finesse: true }
  const sword = { name: 'Shortsword', bonus: 5, damage: '1d6+3', damageKind: 'piercing', notes: 'DEX · Finesse · Light', ability: 'DEX', light: true, finesse: true }
  await command(mira, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Vex', classLevel: 'Rogue 5', abilities: { ...blankSheet().abilities, DEX: 16 }, attacks: [dagger, sword] } })
  const vex = (await state()).actors.find(actor => actor.name === 'Vex')!
  await command(mira, { type: 'place', sceneId, actorId: vex.id, role: 'character', x: 4, y: 4 })
  await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Thug', hp: 200, maxHp: 200, ac: 1 }, x: 5, y: 4 })
  const thug = (await state()).actors.find(actor => actor.name === 'Thug')!
  await command(dm, { type: 'combat', sceneId, participants: [vex.id, thug.id] })
  for (let i = 0; i < 3 && (await state()).scenes[0].combat!.order[(await state()).scenes[0].combat!.turn].actorId !== vex.id; i++) await command(dm, { type: 'next', sceneId })
  await mira.goto(base + '/room/' + room.id)
  await dm.goto(base + '/room/' + room.id)
  await mira.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  // Hit with the Dagger (a natural 1 misses, so try again).
  for (let tries = 0; tries < 20; tries++) {
    await command(mira, { type: 'sheetRoll', rollType: 'attack', sceneId, actorId: vex.id, targetId: thug.id, weaponIndex: 0 })
    const attack = (await state()).rolls.filter(roll => roll.attack).at(-1)!
    if (attack.outcome !== 'พลาด') break
  }
  const offer = mira.getByRole('region', exact('ผลเสริมหลังโจมตีโดน'))
  await offer.getByRole('button', exact('+ Sneak Attack 3d6')).click()
  await waitInPage(mira, async url => (await (await fetch(url)).json()).rolls.some((roll: { label: string; applied?: boolean }) => roll.label.startsWith('Sneak Attack · Thug') && roll.applied === false), path)
  await offer.waitFor({ state: 'detached' })
  // The DM's card lists it on its own; "ไม่เกิดผล" rejects it and everyone's log says so.
  const card = dm.getByRole('region', exact('ผลรอจัดการ'))
  const line = card.locator('.queue-item').filter({ hasText: 'Sneak Attack · Thug' })
  await line.waitFor()
  assert.equal(await card.locator('.queue-item').count(), 2, 'weapon damage and Sneak Attack, separately')
  const hp = (await state()).actors.find(actor => actor.id === thug.id)!.hp
  await line.getByRole('button', exact('ไม่เกิดผล')).click()
  await waitInPage(dm, async url => (await (await fetch(url)).json()).rolls.some((roll: { label: string; rejected?: boolean }) => roll.label.startsWith('Sneak Attack') && roll.rejected), path)
  assert.equal((await state()).actors.find(actor => actor.id === thug.id)!.hp, hp)
  await line.waitFor({ state: 'detached' })
  // The Off-hand Attack is on Mira's token menu for the Thug.
  const canvas = mira.locator(boardCanvas)
  const [cx, cy] = (await canvas.getAttribute('data-camera'))!.split(',').map(Number)
  const zoom = Number(await canvas.getAttribute('data-zoom'))
  await canvas.click({ position: { x: cx + 5.5 * 48 * zoom, y: cy + 4.5 * 48 * zoom }, button: 'right' })
  await mira.locator('.context-popover').getByRole('button', { name: /^(⚠ )?Shortsword \(มือรอง\) · ▲ Bonus/ }).waitFor()
  await mira.keyboard.press('Escape')
  await canvas.click({ position: { x: cx + 4.5 * 48 * zoom, y: cy + 4.5 * 48 * zoom }, button: 'right' })
  await mira.locator('.context-popover').getByRole('button', exact('เปิดชีต')).click()
  await mira.getByRole('button', exact('แก้ชีต')).click()
  const picker = mira.locator('.attack-row').nth(1).getByLabel('Weapon Mastery')
  await picker.selectOption('Vex')
  await mira.getByRole('button', exact('บันทึกชีต')).click()
  await mira.locator('.dialog').waitFor({ state: 'hidden' })
  for (let tries = 0; tries < 20; tries++) {
    await command(mira, { type: 'sheetRoll', rollType: 'attack', sceneId, actorId: vex.id, targetId: thug.id, weaponIndex: 1 })
    if ((await state()).rolls.filter(roll => roll.attack).at(-1)!.outcome !== 'พลาด') break
  }
  const mastery = offer.getByRole('button', exact('+ Vex'))
  await mastery.click()
  await mastery.waitFor({ state: 'detached' })
  assert.equal(await dm.getByRole('button', exact('+ Vex')).count(), 0)
})

async function openPanel(page: Page, name: string) {
  const menu = page.getByRole('button', exact('เมนูโต๊ะ'))
  if (await menu.getAttribute('aria-expanded') === 'false') await menu.click()
  const tab = page.getByRole('navigation', { name: 'ระบบในห้อง' }).getByRole('button', exact(name))
  if (await tab.getAttribute('aria-pressed') === 'false') await tab.click()
}

test('0.30: a Ranger adds Hunter’s Mark after a hit, and Grapple and Dodge are on the token menu', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Release 0.30 actions', member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => (await (await dm.request.get(path)).json()) as Snapshot
  const command = async (page: Page, body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state()).revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  await command(dm, { type: 'scene', name: 'Wood', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  const mira = await seat(browser, { viewport: { width: 1280, height: 800 } })
  assert.equal((await mira.request.post(base + '/api/join', { data: { invite: room.invite, name: 'Mira', role: 'player' } })).status(), 200)
  const bow = { name: 'Longbow', bonus: 5, damage: '1d8+3', damageKind: 'piercing', notes: 'DEX · Ammunition (Range 150/600)', ranged: true }
  await command(mira, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Rin', classLevel: 'Ranger 3', slots: 'L1 3/3', attacks: [bow],
    spellbook: [{ id: 'srd-5.2.1:spell:hunters-mark', prepared: true }] } })
  const rin = (await state()).actors.find(actor => actor.name === 'Rin')!
  await command(mira, { type: 'place', sceneId, actorId: rin.id, role: 'character', x: 4, y: 4 })
  await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Boar', hp: 200, maxHp: 200, ac: 1 }, x: 5, y: 4 })
  const boar = (await state()).actors.find(actor => actor.name === 'Boar')!
  await command(dm, { type: 'combat', sceneId, participants: [rin.id, boar.id] })
  for (let i = 0; i < 3 && (await state()).scenes[0].combat!.order[(await state()).scenes[0].combat!.turn].actorId !== rin.id; i++) await command(dm, { type: 'next', sceneId })
  await command(mira, { type: 'cast', sceneId, actorId: rin.id, spellId: 'srd-5.2.1:spell:hunters-mark', slotLevel: 1, targetIds: [boar.id] })
  await mira.goto(base + '/room/' + room.id)
  await dm.goto(base + '/room/' + room.id)
  await mira.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  for (let tries = 0; tries < 20; tries++) {
    await command(mira, { type: 'sheetRoll', rollType: 'attack', sceneId, actorId: rin.id, targetId: boar.id, weaponIndex: 0 })
    if ((await state()).rolls.filter(roll => roll.attack).at(-1)!.outcome !== 'พลาด') break
  }
  const offer = mira.getByRole('region', exact('ผลเสริมหลังโจมตีโดน'))
  await offer.getByRole('button', exact('+ Hunter’s Mark 1d6')).click()
  await waitInPage(mira, async url => (await (await fetch(url)).json()).rolls.some((roll: { label: string; damageKind?: string }) => roll.label.startsWith('Hunter’s Mark · Boar') && roll.damageKind === 'force'), path)
  await dm.getByRole('region', exact('ผลรอจัดการ')).locator('.queue-item').filter({ hasText: 'Hunter’s Mark · Boar' }).waitFor()
  // Grapple from the Boar's token menu: the DM's card asks for the Boar's save.
  const canvas = mira.locator(boardCanvas)
  const [cx, cy] = (await canvas.getAttribute('data-camera'))!.split(',').map(Number)
  const zoom = Number(await canvas.getAttribute('data-zoom'))
  await canvas.click({ position: { x: cx + 5.5 * 48 * zoom, y: cy + 4.5 * 48 * zoom }, button: 'right' })
  await mira.locator('.context-popover').getByRole('button', { name: /^(⚠ )?Shove · ● Attack/ }).waitFor()
  await mira.locator('.context-popover').getByRole('button', { name: /^(⚠ )?Grapple · ● Attack/ }).click()
  await waitInPage(mira, async url => (await (await fetch(url)).json()).rolls.some((roll: { label: string }) => roll.label.startsWith('Grapple · Boar')), path)
  await dm.getByRole('region', exact('ผลรอจัดการ')).locator('.queue-item').filter({ hasText: 'Grapple · Boar' }).waitFor()
  // Dodge from Rin's own token.
  await canvas.click({ position: { x: cx + 4.5 * 48 * zoom, y: cy + 4.5 * 48 * zoom }, button: 'right' })
  await mira.locator('.context-popover').getByRole('button', { name: /^(⚠ )?Dodge · ● Action/ }).click()
  await waitInPage(mira, async url => (await (await fetch(url)).json()).actors.some((actor: { name: string; effects?: { condition: string }[] }) =>
    actor.name === 'Rin' && actor.effects?.some(effect => effect.condition === 'Dodging')), path)
})

test('a player places an owned main and a library companion, then drives the main with arrow keys', { timeout: 45000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER
    ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser)
  const player = await seat(browser, { viewport: { width: 1280, height: 850 } })
  const opened = await dm.request.post(base + '/api/rooms', { data: { name: 'Arrow verification', member: 'DM' } })
  assert.equal(opened.status(), 201)
  const initial: Snapshot = await opened.json()
  const path = base + '/api/rooms/' + initial.id
  const sceneResult = await dm.request.post(path + '/commands', { data: {
    type: 'scene', name: 'Clearing', cell: 48, originX: 0, originY: 0, commandId: randomUUID(), revision: initial.revision
  } })
  assert.equal(sceneResult.status(), 200)
  await player.goto(base)
  const registered = await player.request.post(base + '/api/account/session', { data: {
    email: randomUUID() + '@example.com', name: 'Player', password: 'arrow-test-password', mode: 'register'
  } })
  assert.equal(registered.status(), 201)
  const sheet = { ...blankSheet(), name: 'Hawk' }
  assert.equal((await player.request.put(base + '/api/library/sheets/' + randomUUID(), { data: sheet })).status(), 200)
  await player.goto(base + '/?invite=' + initial.invite + '&room=' + initial.id)
  await player.getByRole('button', exact('เข้าร่วม')).click()
  await player.getByRole('heading', exact('Clearing')).waitFor()
  const state = async (): Promise<Snapshot> => (await player.request.get(path)).json()
  const joined = await state()
  assert.equal((await player.request.post(path + '/commands', { data: {
    type: 'sheet', sheet: { ...blankSheet(), name: 'Warden' }, revision: joined.revision, commandId: randomUUID()
  } })).status(), 200)
  await player.reload()
  await openPanel(player, 'ชีตในห้อง')
  // The first character a player places is their main token; the next one is a companion, no dialog needed.
  await player.getByRole('button', exact('วาง Warden')).click()
  const board = player.locator(boardCanvas)
  await board.click({ position: { x: 155, y: 120 } })
  await player.getByRole('button', { name: /↑ ↓ ← → Warden/ }).waitFor()
  await openPanel(player, 'คลังส่วนตัว')
  await player.getByRole('button', exact('วาง Token')).click()
  await board.click({ position: { x: 270, y: 120 } })
  await player.getByText('คลิกช่องเพื่อวาง Token', { exact: true }).waitFor({ state: 'hidden' })
  const before = (await state()).scenes[0].tokens
  assert.deepEqual(before.map(token => token.role), ['character', 'companion'])

  // Selecting a token shows its commands without a right-click; clicking empty map clears it.
  await board.click({ position: { x: 155, y: 120 } })
  const wardenBar = player.getByRole('toolbar', { name: 'คำสั่งของ Warden' })
  await wardenBar.getByRole('button', exact('เปิดชีต')).waitFor()
  await board.click({ position: { x: 640, y: 520 } })
  await wardenBar.waitFor({ state: 'hidden' })

  await board.click({ position: { x: 260, y: 110 } })
  const step = player.waitForResponse(response => response.url() === path + '/commands' && response.request().postDataJSON()?.type === 'stepCharacter')
  await player.keyboard.press('ArrowRight')
  assert.equal((await step).status(), 200)
  const after = (await state()).scenes[0].tokens
  assert.equal(after[0].x, before[0].x + 1)
  assert.deepEqual(after[1], before[1])

  // Dragging empty map pans the board: the main token is found where the view moved it.
  const frame = (await board.boundingBox())!
  await player.mouse.move(frame.x + 640, frame.y + 520)
  await player.mouse.down()
  await player.mouse.move(frame.x + 736, frame.y + 568, { steps: 6 })
  await player.mouse.up()
  await board.click({ position: { x: 36 + (after[0].x + .5) * 48 + 96, y: 36 + (after[0].y + .5) * 48 + 48 } })
  await wardenBar.waitFor()
})

async function createScene(page: Page, name: string) {
  await page.getByRole('button', exact('สร้างฉาก')).first().click()
  await page.getByLabel('ชื่อฉาก').fill(name)
  await page.getByRole('button', exact('บันทึกฉาก')).click()
  // The list updates a moment before the dialog closes; wait for both.
  await page.getByRole('button', exact('บันทึกฉาก')).waitFor({ state: 'detached' })
  await page.locator('.scene-item').filter({ hasText: name }).waitFor()
}

async function createSheet(page: Page, name: string, monster = false, picture = false) {
  await page.getByRole('button', exact(monster ? '+ ต้นแบบ' : '+ ตัวละคร')).click()
  if (!monster) await page.getByRole('button', exact('กรอกชีตเองแบบเต็ม')).click()
  await page.locator('.dialog').getByLabel('ชื่อ', { exact: true }).fill(name)
  await page.getByLabel('Attack bonus').fill('50')
  await page.getByLabel('สูตร Damage', { exact: true }).fill('1d4')
  if (monster) {
    await page.getByText('Inventory และ Loot (0)', { exact: true }).click()
    await page.getByRole('button', exact('+ ไอเทม')).click()
    await page.getByLabel('ชื่อไอเทม').fill('Copper token')
  } else {
    await page.getByLabel('HP สูงสุด', { exact: true }).fill('20')
    await page.getByLabel('HP ปัจจุบัน', { exact: true }).fill('20')
  }
  if (picture) {
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 24
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = '#bd5331'
      ctx.fillRect(0, 0, 24, 24)
      return canvas.toDataURL().split(',')[1]
    })
    await page.getByLabel('รูปตัวละครบน Token').setInputFiles({ name: 'portrait.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
    await page.getByRole('img', exact('รูปตัวละครบน Token')).waitFor()
  }
  await page.getByRole('button', exact('บันทึกชีต')).click()
  await page.locator('.dialog').waitFor({ state: 'hidden' })
}

test('three browser seats can place tokens, roll, take a turn and switch scenes', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER
    ? { executablePath: process.env.BEHOLDER_BROWSER }
    : { channel: 'msedge' })
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1440, height: 950 } })
  dm.setDefaultTimeout(10000)
  await dm.goto(base)
  await dm.getByLabel('ชื่อห้อง').fill('Beholder browser verification')
  await dm.getByLabel('ชื่อที่ใช้บนโต๊ะ').fill('DM')
  await dm.getByRole('button', exact('สร้างห้อง DM')).click()
  await openPanel(dm, 'ฉากและแผนที่')
  await dm.getByText('เชิญผู้เล่น', { exact: true }).click()
  const invite = await dm.getByLabel('ลิงก์เชิญ').inputValue()
  const one = await seat(browser)
  const two = await seat(browser)
  one.setDefaultTimeout(10000)
  two.setDefaultTimeout(10000)
  for (const [page, name] of [[one, 'Scout player'], [two, 'Mage player']] as const) {
    await page.goto(invite)
    await page.getByLabel('ชื่อที่ใช้บนโต๊ะ').fill(name)
    await page.getByText('คุณจะเข้าร่วมในฐานะผู้เล่น', { exact: true }).waitFor()
    assert.equal(await page.getByLabel('บทบาท').count(), 0, 'a player invite no longer offers a DM role that would fail')
    await page.getByRole('button', exact('เข้าร่วม')).click()
    await page.getByRole('heading', exact('กระดาน')).waitFor()
  }
  await createScene(dm, 'Gate')
  await createScene(dm, 'Vault')
  // A new scene takes the DM to it; the rest of this test happens in the first one.
  await dm.locator('.scene-item').filter({ hasText: 'Gate' }).click()
  await one.getByRole('heading', exact('Gate')).waitFor()
  assert.equal(await one.locator('#table-drawer').isVisible(), false, 'no panel covers the map when a player arrives')
  // Since 0.07 players may place Manual monsters too (as temp tokens); saving templates stays with the DM.
  assert.equal(await one.getByRole('navigation', { name: 'ระบบในห้อง' }).getByRole('button', exact('Monster Manual')).count(), 1)
  await one.keyboard.press('Control+k')
  await one.getByRole('combobox', exact('ค้นหาคำสั่ง')).fill('ลูกเต๋า')
  await one.keyboard.press('Enter')
  await one.getByRole('dialog', { name: 'เมนูลูกเต๋า' }).waitFor()
  await one.getByRole('button', exact('ย่อเมนูลูกเต๋า')).click()
  await one.keyboard.press('Escape')
  await one.locator('#table-drawer').waitFor({ state: 'hidden' })
  const playerBoard = await one.locator(boardCanvas).boundingBox()
  assert.equal(playerBoard?.width, one.viewportSize()?.width)
  assert.equal(playerBoard?.height, one.viewportSize()!.height - 58)
  await openPanel(two, 'ฉากและแผนที่')
  assert.equal(await two.locator('.scene-item').count(), 1)
  const upload = dm.waitForResponse(response => response.request().method() === 'PUT' && new URL(response.url()).pathname.endsWith('/map'))
  await dm.locator('input[type=file]').setInputFiles({
    name: 'test-map.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aP9sAAAAASUVORK5CYII=', 'base64')
  })
  await confirmImageScale(dm)
  assert.equal((await upload).status(), 204)
  await dm.getByRole('region', exact('ปรับ Grid บนภาพ')).getByRole('button', exact('ข้าม')).click()
  await openPanel(one, 'ชีตในห้อง')
  await openPanel(two, 'ชีตในห้อง')
  await openPanel(dm, 'ชีตในห้อง')
  await createSheet(one, 'Scout', false, true)
  await createSheet(two, 'Mage')
  await createSheet(dm, 'Rat', true)
  const canvas = dm.locator(boardCanvas)
  await openPanel(dm, 'ชีตในห้อง')
  await dm.getByRole('button', exact('วาง Scout')).click()
  await canvas.click({ position: { x: 165, y: 115 } })
  await dm.getByText('คลิกช่องเพื่อวาง Token', { exact: true }).waitFor({ state: 'hidden' })
  // A sheet card can also be dragged straight onto a cell.
  await openPanel(dm, 'ชีตในห้อง')
  const placedMage = dm.waitForResponse(response => response.url().endsWith('/commands') && response.request().postDataJSON()?.type === 'place')
  await dm.locator('.actor-item').filter({ hasText: 'Mage' }).dragTo(canvas, { targetPosition: { x: 210, y: 115 } })
  assert.equal((await placedMage).status(), 200)
  await dm.keyboard.press('Escape')
  await canvas.click({ position: { x: 260, y: 115 }, button: 'right' })
  await dm.getByRole('button', exact('วาง Token ที่นี่')).click()
  await dm.locator('.actor-item').filter({ hasText: 'Rat' }).getByRole('button', exact('วาง')).click()
  await dm.locator('#table-drawer').waitFor({ state: 'hidden' })
  await canvas.click({ position: { x: 260, y: 115 }, button: 'right' })
  await dm.getByRole('button', exact('ปรับ HP')).click()
  await dm.getByLabel('จำนวน').fill('-3')
  await dm.getByRole('button', exact('ยืนยันการปรับ HP')).click()
  await dm.locator('.scrim').waitFor({ state: 'hidden' })
  await canvas.click({ position: { x: 260, y: 115 }, button: 'right' })
  await dm.getByRole('button', exact('เปิดชีต')).click()
  await dm.getByText('7/10', { exact: true }).waitFor()
  await one.keyboard.press('Escape')
  await one.locator(boardCanvas).click({ position: { x: 165, y: 115 }, button: 'right' })
  // 0.28: a player adjusts their own character's HP too.
  assert.equal(await one.getByRole('button', exact('ปรับ HP')).count(), 1)
  await one.getByRole('button', exact('เปิดชีต')).click()
  await one.getByRole('button', exact('STR check')).click()
  // 0.23: everyone gets the result (it flashes by in the reveal).
  await lastRoll(two, 'STR check · Scout')
  await lastRoll(dm, 'STR check · Scout')
  await dm.keyboard.press('Escape')
  const board = (await canvas.boundingBox())!
  async function drag(x: number, y: number, targetX: number, targetY: number) {
    await dm.mouse.move(board.x + x, board.y + y)
    await dm.mouse.down()
    await dm.mouse.move(board.x + targetX, board.y + targetY, { steps: 4 })
    await dm.mouse.up()
  }
  // Shift+drag draws a selection box (a plain drag on empty map pans).
  await dm.keyboard.down('Shift')
  await drag(120, 76, 227, 134)
  await dm.keyboard.up('Shift')
  await dm.getByText('เลือก 2 Token', { exact: true }).waitFor()
  const move = dm.waitForResponse(response => response.url().endsWith('/commands') && response.request().postDataJSON()?.type === 'moveTokens')
  await drag(156, 108, 156, 156)
  assert.equal((await move).status(), 200)
  const state = await (await dm.request.get(base + '/api/rooms/' + roomIdOf(dm.url()))).json()
  assert.deepEqual(state.scenes[0].tokens.slice(0, 2).map((token: { y: number }) => token.y), [2, 2])
  assert.match(state.actors.find((actor: { name: string }) => actor.name === 'Scout').portrait, /^data:image\//)
  await canvas.click({ position: { x: 163, y: 203 }, button: 'right' })
  await dm.getByRole('button', exact('นำเข้า Object ที่นี่')).click()
  await dm.getByRole('dialog', { name: 'นำเข้า Object' }).getByRole('combobox', { name: /^ประเภท/ }).selectOption('item')
  await dm.getByRole('combobox', { name: /^ภาพสำหรับวางบนแผนที่/ }).selectOption('/art/srd/objects/longsword.webp')
  await dm.getByRole('img', { name: 'รูป Object' }).waitFor()
  await dm.getByLabel('ชื่อ Object').fill('Silver key')
  await dm.getByRole('button', exact('วาง Object')).click()
  await dm.getByRole('dialog', { name: 'นำเข้า Object' }).waitFor({ state: 'hidden' })
  await one.keyboard.press('Escape')
  await one.locator(boardCanvas).click({ position: { x: 163, y: 203 }, button: 'right' })
  await one.getByRole('button', exact('โต้ตอบกับ Object')).click()
  await one.getByRole('button', exact('เก็บเข้า Inventory')).click()
  await one.getByRole('dialog', { name: 'Silver key' }).waitFor({ state: 'hidden' })
  await openPanel(one, 'ชีตในห้อง')
  await one.getByRole('button', exact('Scout')).click()
  await one.getByRole('tab', exact('Inventory')).click()
  await one.getByText('Inventory (1)', { exact: true }).waitFor()
  await one.getByText('Silver key', { exact: true }).waitFor()
  await one.getByRole('button', exact('+ ไอเทม')).click()
  await one.getByLabel('ชื่อไอเทม').fill('Lockpick set')
  await one.locator('.inventory-form').getByRole('combobox').selectOption('thievesTools')
  await one.getByRole('button', exact('เก็บใน Inventory')).click()
  await one.getByText('Inventory (2)', { exact: true }).waitFor()
  await canvas.click({ position: { x: 163, y: 203 }, button: 'right' })
  await dm.getByRole('button', exact('นำเข้า Object ที่นี่')).click()
  await dm.getByRole('dialog', { name: 'นำเข้า Object' }).getByRole('combobox', { name: /^ประเภท/ }).selectOption('container')
  await dm.getByLabel('ชื่อ Object').fill('Locked cache')
  await dm.getByLabel(/ของเริ่มต้นในกล่อง/).fill('Letter')
  await dm.getByLabel('ล็อกกล่อง', { exact: true }).check()
  await dm.getByLabel('DC สะเดาะล็อก').fill('1')
  await dm.getByRole('button', exact('วาง Object')).click()
  await dm.getByRole('dialog', { name: 'นำเข้า Object' }).waitFor({ state: 'hidden' })
  await one.keyboard.press('Escape')
  await one.locator(boardCanvas).click({ position: { x: 163, y: 203 }, button: 'right' })
  await one.getByRole('button', exact('โต้ตอบกับ Object')).click()
  await one.getByRole('button', exact('ทอยสะเดาะล็อก')).click()
  await one.getByText(/สะเดาะสำเร็จ · ผลทอย/).waitFor()
  await one.getByText('Letter', { exact: true }).waitFor()
  await one.getByRole('dialog', { name: 'Locked cache' }).getByRole('button', exact('ปิด')).click()
  await openPanel(dm, 'การต่อสู้')
  const combat = dm.getByRole('complementary', { name: 'แผงต่อสู้ DM' })
  await combat.getByRole('button', exact('ทอย Initiative')).click()
  await two.locator('.board-status').getByText(/รอบ 1 · /).waitFor()
  const playerRail = one.getByRole('complementary', { name: 'Turn Initiative' })
  await playerRail.getByRole('heading', exact('Turn Initiative')).waitFor()
  assert.match(await playerRail.getByRole('button', exact('ไปที่ Token Scout')).locator('img').getAttribute('src') ?? '', /^data:image\//)
  await playerRail.getByRole('button', exact('ไปที่ Token Rat 1')).getByText('RA', { exact: true }).waitFor()
  await playerRail.locator('[aria-current=step]').waitFor()
  await playerRail.getByRole('button', exact('ไปที่ Token Scout')).click()
  // Focus centres the board on Scout: the token's centre sits at the middle of the canvas (the view is on data attributes).
  await waitInPage(one, async url => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas.board-canvas')!
    const [x, y] = canvas.dataset.camera!.split(',').map(Number)
    const zoom = Number(canvas.dataset.zoom)
    const room = await (await fetch(url)).json()
    const scene = room.scenes[0]
    const scout = room.actors.find((actor: { name: string }) => actor.name === 'Scout')
    const token = scene.tokens.find((item: { actorId: string }) => item.actorId === scout.id)
    const rect = canvas.getBoundingClientRect()
    const cx = x + (scene.originX + (token.x + .5) * scene.cell) * zoom
    const cy = y + (scene.originY + (token.y + .5) * scene.cell) * zoom
    return Math.abs(cx - rect.width / 2) < 2 && Math.abs(cy - rect.height / 2) < 2
  }, base + '/api/rooms/' + roomIdOf(one.url()))
  const roomUrl = base + '/api/rooms/' + roomIdOf(dm.url())
  const fight = await (await dm.request.get(roomUrl)).json()
  const acting = fight.scenes[0].combat.order[0].actorId
  // The other side from whoever won initiative (a PC attacks a monster, a monster a PC): the token menu lists attacks for foes.
  const kindOf = (id: string) => fight.actors.find((actor: { id: string; kind: string }) => actor.id === id).kind === 'monster'
  const target = fight.scenes[0].tokens.find((token: { actorId: string }) => token.actorId !== acting && kindOf(token.actorId) !== kindOf(acting))
  const targetHP = fight.actors.find((actor: { id: string }) => actor.id === target.actorId).hp
  await canvas.click({ position: { x: 36 + (target.x + .5) * 48, y: 36 + (target.y + .5) * 48 } })
  assert.equal(await combat.getByRole('combobox').first().inputValue(), target.actorId)
  // 0.31: the DM attacks from the target's token menu (the Action Bar's model, for the creature whose turn it is).
  for (let attempt = 0; attempt < 8; attempt++) {
    const rolled = dm.waitForResponse(response => response.url().endsWith('/commands') && response.request().postDataJSON()?.type === 'useAction')
    await canvas.click({ position: { x: 36 + (target.x + .5) * 48, y: 36 + (target.y + .5) * 48 }, button: 'right' })
    await dm.locator('.context-popover').getByRole('button', { name: / · ● Attack/ }).first().click()
    // The two stand apart, so the attack says it is out of reach and waits for a confirm.
    const ask = dm.getByRole('region', { name: /^เลือกเป้า · / })
    await ask.getByText(/อยู่นอกระยะ/).waitFor()
    await ask.getByRole('button', exact('ยืนยัน')).click()
    const response = await rolled
    assert.equal(response.status(), 200)
    if ((await response.json()).rollId) break
  }
  await dm.getByRole('region', { name: 'ผลรอจัดการ' }).getByLabel('ประเภทความเสียหาย').selectOption('fire')
  await dm.getByRole('region', { name: 'ผลรอจัดการ' }).getByRole('button', exact('หัก HP')).click()
  await two.locator('.floating-damage[aria-label$="ไฟ"]').waitFor({ state: 'attached' })
  await dm.getByRole('region', { name: 'ผลรอจัดการ' }).waitFor({ state: 'hidden' })
  const updated = await (await dm.request.get(roomUrl)).json()
  assert.ok(updated.actors.find((actor: { id: string }) => actor.id === target.actorId).hp < targetHP)
  await combat.getByRole('button', exact('เทิร์นถัดไป')).click()
  await combat.locator('[aria-current=step]').getByText(fight.actors.find((actor: { id: string }) =>
    actor.id === fight.scenes[0].combat.order[1].actorId).name, { exact: true }).waitFor()
  await playerRail.locator('[aria-current=step]').getByText(fight.actors.find((actor: { id: string }) =>
    actor.id === fight.scenes[0].combat.order[1].actorId).name, { exact: true }).waitFor()
  const aoe = combat.getByRole('region', { name: 'โจมตีแบบ AoE' })
  await aoe.getByRole('button', exact('สี่เหลี่ยม')).click()
  const inFight = (await canvas.boundingBox())!
  await dm.mouse.move(inFight.x + 120, inFight.y + 120)
  await dm.mouse.down()
  await dm.mouse.move(inFight.x + 230, inFight.y + 198, { steps: 4 })
  await dm.mouse.up()
  await aoe.getByText('สี่เหลี่ยม · 2 เป้าหมาย', { exact: true }).waitFor()
  await aoe.getByLabel('สูตรความเสียหาย').fill('1d4')
  await aoe.getByLabel('ประเภทความเสียหาย').selectOption('cold')
  await aoe.getByRole('button', exact('ทอยและใช้ความเสียหาย AoE')).click()
  await two.locator('.floating-damage[aria-label$="เย็น"]').first().waitFor({ state: 'attached' })
  await canvas.click({ position: { x: 260, y: 115 }, button: 'right' })
  await dm.getByRole('button', exact('ปรับ HP')).click()
  await dm.getByLabel('จำนวน', { exact: true }).fill('-99')
  await dm.getByRole('button', exact('ยืนยันการปรับ HP')).click()
  await dm.locator('.scrim').waitFor({ state: 'hidden' })
  await canvas.click({ position: { x: 260, y: 115 }, button: 'right' })
  await dm.getByRole('button', exact('ค้นศพ / Loot')).click()
  await dm.getByLabel('DC ค้นศพ').fill('1')
  const settings = dm.waitForResponse(response => response.url().endsWith('/commands') && response.request().postDataJSON()?.type === 'lootSettings')
  await dm.getByRole('button', exact('บันทึก DC และทักษะ')).click()
  assert.equal((await settings).status(), 200)
  await dm.getByRole('dialog', { name: 'ค้นศพ Rat 1' }).getByRole('button', exact('ปิด')).click()
  await two.keyboard.press('Escape')
  await two.locator(boardCanvas).click({ position: { x: 260, y: 115 }, button: 'right' })
  await two.getByRole('button', exact('ค้นศพ / Loot')).click()
  await two.getByRole('button', exact('ทอยค้นหาและรับ Loot')).click()
  await two.getByText(/ค้นพบของครบ · ผลทอย/).waitFor()
  await two.getByText('Copper token ×1', { exact: true }).waitFor()
  await two.getByRole('dialog', { name: 'ค้นศพ Rat 1' }).getByRole('button', exact('ปิด')).click()
  await openPanel(dm, 'ฉากและแผนที่')
  await dm.locator('.scene-item').filter({ hasText: 'Vault' }).click()
  await dm.getByRole('button', exact('เปิดให้ผู้เล่น')).click()
  await one.getByRole('heading', exact('Vault')).waitFor()
  await two.reload()
  await two.getByRole('heading', exact('Vault')).waitFor()
  await openPanel(two, 'ชีตในห้อง')
  assert.equal(await two.getByRole('button', exact('Mage')).count(), 1)
  await two.getByRole('button', exact('Mage')).click()
  await two.getByRole('button', exact('คัดลอกเข้าคลังส่วนตัว')).click()
  // A guest saves to the library by creating an account right in the panel; the seat and the draft stay.
  const library = two.locator('.personal-library')
  await library.getByLabel('อีเมล').fill('mage-' + randomUUID() + '@example.com')
  await library.getByLabel('รหัสผ่าน', { exact: true }).fill('browser-test-password')
  await library.getByLabel('ชื่อตัวละครที่ใช้บนโต๊ะ').fill('Mage player')
  await library.getByRole('button', exact('สมัครบัญชี')).click()
  await two.getByRole('button', exact('บันทึกเป็นชีตใหม่')).click()
  await two.getByRole('button', exact('บันทึกชีต')).click()
  // Mage's own sheet stays open above the library.
  await library.getByRole('heading', exact('Mage')).waitFor()
  await two.goto(base)
  await startTable(two, 'Second table')
  await openPanel(two, 'คลังส่วนตัว')
  await two.getByRole('button', exact('ใช้ในห้องนี้')).click()
  await two.getByText('คัดลอกชีตเข้าห้องแล้ว').waitFor()
  await openPanel(two, 'ชีตในห้อง')
  await two.getByRole('button', exact('Mage')).click()
  await two.getByRole('tab', exact('Inventory')).click()
  await two.getByText('Inventory (1)', { exact: true }).waitFor()
  await two.getByText('Copper token', { exact: true }).waitFor()
  await two.setViewportSize({ width: 390, height: 780 })
  await openPanel(two, 'ฉากและแผนที่')
  await createScene(two, 'Mobile')
  await two.keyboard.press('Escape')
  await two.locator('#table-drawer').waitFor({ state: 'hidden' })
  const mobileBoard = (await two.locator(boardCanvas).boundingBox())!
  assert.equal(mobileBoard.width, 390)
  assert.equal(mobileBoard.height, 722)
  await two.getByRole('button', exact('คำสั่งกระดาน')).click()
  await two.getByRole('button', exact('วัดระยะ')).last().waitFor()
  await two.keyboard.press('Escape')
  await two.getByRole('group', { name: 'คำสั่งตามตำแหน่ง' }).waitFor({ state: 'hidden' })
})

test('DM searches the SRD, saves a monster template and places the creature with its reference', { timeout: 45000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const page = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const response = await page.request.post(base + '/api/rooms', { data: { name: 'Bestiary test', member: 'DM' } })
  assert.equal(response.status(), 201)
  const room: Snapshot = await response.json()
  const path = base + '/api/rooms/' + room.id
  const create = await page.request.post(path + '/commands', { data: { commandId: randomUUID(), revision: room.revision, type: 'scene', name: 'Woods', cell: 48, originX: 0, originY: 0 } })
  assert.equal(create.status(), 200)
  await page.goto(base + '/?room=' + room.id)
  await openPanel(page, 'Monster Manual')
  await page.getByLabel('ค้นหาชื่อหรือประเภท').fill('Goblin Warrior')
  await page.locator('.manual-filters').getByLabel('กรองตาม CR').selectOption('1/4')
  await page.locator('.manual-filters').getByLabel('กรองตามประเภท').selectOption('Fey')
  await page.locator('.manual-list button').click()
  await page.getByRole('button', exact('เพิ่มเป็นต้นแบบในห้อง')).click()
  await page.getByRole('button', exact('เพิ่มต้นแบบแล้ว')).waitFor()
  await page.getByRole('button', exact('วางมอนสเตอร์ในฉาก')).click()
  const placed = page.waitForResponse(r => r.url() === path + '/commands' && r.request().postDataJSON()?.type === 'place')
  await page.locator(boardCanvas).click({ position: { x: 210, y: 160 } })
  assert.equal((await placed).status(), 200)
  const result: Snapshot = await (await page.request.get(path)).json()
  const monster = result.actors[0]
  assert.equal(monster.kind, 'monster')
  assert.equal(monster.ac, 15)
  assert.equal(monster.hp, 10)
  assert.equal(monster.attack, 4)
  assert.equal(monster.damage, '1d6+2')
  assert.match(monster.monsterReference!.statBlock, /Nimble Escape/)
  // SRD catalog fields arrive as rollable data, not just text.
  assert.equal(monster.monsterReference!.id, 'srd-5.2.1:goblin-warrior')
  assert.deepEqual(monster.skillChecks?.Stealth, { ability: 'DEX', training: 2, adjustment: 0 })
  assert.equal(monster.attacks?.[1].damageKind, 'piercing')
  assert.equal(monster.characterDetails?.hitDice, '3d6')
  assert.equal(result.templates[0].sheet.monsterReference?.page, monster.monsterReference!.page)
  assert.equal(result.scenes[0].tokens[0].actorId, monster.id)

  // The DM drags an object to a new cell; selecting it shows its commands.
  const canvas = page.locator(boardCanvas)
  await canvas.click({ position: { x: 400, y: 300 }, button: 'right' })
  await page.getByRole('button', exact('นำเข้า Object ที่นี่')).click()
  await page.getByLabel('ชื่อ Object').fill('Barrel')
  await page.getByRole('button', exact('วาง Object')).click()
  await page.getByRole('dialog', { name: 'นำเข้า Object' }).waitFor({ state: 'hidden' })
  const barrel = (await (await page.request.get(path)).json() as Snapshot).scenes[0].objects!.find(item => item.name === 'Barrel')!
  const frame = (await canvas.boundingBox())!
  const moved = page.waitForResponse(r => r.url() === path + '/commands' && r.request().postDataJSON()?.type === 'moveObject')
  await page.mouse.move(frame.x + 36 + (barrel.x + .5) * 48, frame.y + 36 + (barrel.y + .5) * 48)
  await page.mouse.down()
  await page.mouse.move(frame.x + 36 + (barrel.x + 2.5) * 48, frame.y + 36 + (barrel.y + .5) * 48, { steps: 6 })
  await page.mouse.up()
  assert.equal((await moved).status(), 200)
  const after = (await (await page.request.get(path)).json() as Snapshot).scenes[0].objects!.find(item => item.name === 'Barrel')!
  assert.deepEqual([after.x, after.y], [barrel.x + 2, barrel.y])
  await page.getByRole('toolbar', { name: 'คำสั่งของ Barrel' }).getByRole('button', exact('โต้ตอบกับ Object')).waitFor()
})

test('0.32.2: combat reaches both seats and only the wounded player gets the edge', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const { dm, mira, url, command, sceneId, galen, ghoul } = await heldTable(browser, 'Battle standard')
  await mira.setViewportSize({ width: 390, height: 844 })
  await mira.emulateMedia({ reducedMotion: 'reduce' })
  for (const page of [dm, mira]) {
    await page.goto(url)
    await page.locator(boardCanvas).waitFor()
  }
  await command(dm, { type: 'combat', sceneId, participants: [galen.id, ghoul.id] })
  for (const page of [dm, mira]) {
    const banner = page.locator('.combat-entrance')
    await banner.waitFor({ timeout: 5000 })
    assert.equal(await banner.textContent(), 'กำลังต่อสู้')
    assert.equal(await banner.evaluate(el => getComputedStyle(el).pointerEvents), 'none')
    if (page === mira) assert.equal(await banner.evaluate(el => getComputedStyle(el).animationName), 'none')
  }
  if (process.env.BEHOLDER_SHOTS) {
    await dm.waitForTimeout(550)
    await dm.screenshot({ path: process.env.BEHOLDER_SHOTS + '/combat.png' })
    await mira.screenshot({ path: process.env.BEHOLDER_SHOTS + '/combat-mobile.png' })
  }
  for (const page of [dm, mira]) {
    await page.locator('.combat-entrance').waitFor({ state: 'detached', timeout: 5000 })
    await page.locator('.combat-seal').waitFor()
  }
  for (const amount of [24, 8]) {
    await command(dm, { type: 'adjustHp', sceneId, actorId: galen.id, amount, mode: 'damage' })
    await mira.locator('.wound-edge[data-down=' + (amount === 8 ? 'true' : 'false') + ']').waitFor({ timeout: 6000 })
    assert.equal(await mira.locator('.wound-edge').evaluate(el => getComputedStyle(el, '::after').animationName), 'none')
    assert.equal(await dm.locator('.wound-edge').count(), 0)
    if (process.env.BEHOLDER_SHOTS) await mira.screenshot({ path: process.env.BEHOLDER_SHOTS + '/hp-' + (amount === 8 ? 0 : 8) + '.png' })
  }
  await command(dm, { type: 'end', sceneId })
  for (const page of [dm, mira]) await page.locator('.combat-seal').waitFor({ state: 'detached' })
})

test('0.32.2: a chat line on a slow or failed reply is kept (sending, then failed with a retry) and shows once', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const { mira, state, url } = await duelTable(browser, 'Slow chat', false)
  await mira.goto(url)
  await mira.locator(boardCanvas).waitFor()
  await openPanel(mira, 'บันทึกการผจญภัย')
  const log = mira.getByRole('region', exact('บันทึกการผจญภัย')).locator('.adventure-log-list')
  const box = mira.getByLabel('ข้อความถึงโต๊ะ')
  const isChat = (body: string | null) => Boolean(body && JSON.parse(body).type === 'chat')

  // A slow reply: the line leaves the box at once and waits as "กำลังส่ง…"; what she types meanwhile stays.
  let release!: () => void
  const slow = new Promise<void>(resolve => { release = resolve })
  await mira.route('**/commands', async route => {
    if (!isChat(route.request().postData())) return route.continue()
    await slow
    await route.continue()
  })
  await box.fill('ช้าหน่อยนะ')
  await mira.getByRole('button', exact('ส่ง')).click()
  await log.locator('.log-outgoing').filter({ hasText: 'ช้าหน่อยนะ' }).filter({ hasText: 'กำลังส่ง…' }).waitFor()
  assert.equal(await box.inputValue(), '')
  await box.fill('ข้อความถัดไป')
  release()
  await log.locator('li:not(.log-outgoing)').filter({ hasText: 'ช้าหน่อยนะ' }).waitFor()
  await log.locator('.log-outgoing').waitFor({ state: 'detached' })
  assert.equal(await box.inputValue(), 'ข้อความถัดไป', 'the reply no longer wipes what was typed while it was on its way')
  await mira.unroute('**/commands')

  // No reply at all (both tries): the line stays as failed; its retry sends it, once.
  await mira.route('**/commands', route => isChat(route.request().postData()) ? route.abort('failed') : route.continue())
  await box.fill('ได้ยินไหม')
  await mira.getByRole('button', exact('ส่ง')).click()
  const failed = log.locator('.log-failed').filter({ hasText: 'ได้ยินไหม' })
  await failed.getByText('ส่งไม่สำเร็จ').waitFor()
  await mira.unroute('**/commands')
  await failed.getByRole('button', exact('ส่งอีกครั้ง: ได้ยินไหม')).click()
  await log.locator('li:not(.log-outgoing)').filter({ hasText: 'ได้ยินไหม' }).waitFor()

  // The server took it but the reply was lost: the pushed line replaces the failed copy; a retry adds nothing.
  await mira.route('**/commands', async route => {
    if (!isChat(route.request().postData())) return route.continue()
    await route.fetch()
    await route.fulfill({ status: 502, body: '{}', contentType: 'application/json' })
  })
  await box.fill('รับแล้วแต่ตอบหาย')
  await mira.getByRole('button', exact('ส่ง')).click()
  await log.locator('li:not(.log-outgoing)').filter({ hasText: 'รับแล้วแต่ตอบหาย' }).waitFor()
  await log.locator('.log-outgoing').waitFor({ state: 'detached' })
  await mira.unroute('**/commands')
  const texts = ((await state()).log ?? []).filter(entry => entry.kind === 'chat').map(entry => entry.text)
  assert.deepEqual(texts, ['ช้าหน่อยนะ', 'ได้ยินไหม', 'รับแล้วแต่ตอบหาย'], 'each line once')
  assert.equal(await log.locator('li').filter({ hasText: 'ได้ยินไหม' }).count(), 1, 'and on her screen')
})

test('0.32.2: two people on one sheet: a save changes only what was edited, so Speed is not put back', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const { dm, mira, state, url, galen } = await duelTable(browser, 'Two editors', false)
  await mira.goto(url)
  await mira.locator(boardCanvas).waitFor()
  await openPanel(mira, 'ชีตในห้อง')
  await mira.getByRole('button', exact('Galen')).click()
  const sheet = mira.getByRole('article', { name: 'ชีต Galen' })
  await sheet.getByRole('button', exact('แก้ชีต')).click()
  const form = mira.getByRole('dialog', exact('แก้ไขชีต'))
  await form.getByLabel('ชื่อ', { exact: true }).waitFor()
  // While Mira's editor is open (Speed 30), the DM sets Speed 25 in his own editor.
  await dm.goto(url)
  await dm.locator(boardCanvas).waitFor()
  await openPanel(dm, 'ชีตในห้อง')
  await dm.getByRole('button', exact('Galen')).click()
  await dm.getByRole('article', { name: 'ชีต Galen' }).getByRole('button', exact('แก้ชีต')).click()
  const dmForm = dm.getByRole('dialog', exact('แก้ไขชีต'))
  await dmForm.getByLabel('ความเร็ว (ฟุต)').fill('25')
  await dmForm.getByRole('button', exact('บันทึกชีต')).click()
  await waitInPage(mira, async ([address, id]) => (await (await fetch(address as string)).json()).actors.find((actor: { id: string }) => actor.id === id).speed === 25,
    [base + '/api/rooms/' + (await state()).id, galen.id] as const)
  // Mira only renames and saves from her stale copy.
  await form.getByLabel('ชื่อ', { exact: true }).fill('Galen the Bold')
  await form.getByRole('button', exact('บันทึกชีต')).click()
  await form.waitFor({ state: 'detached' })
  const after = (await state()).actors.find(actor => actor.id === galen.id)!
  assert.equal(after.name, 'Galen the Bold')
  assert.equal(after.speed, 25, 'the DM\'s Speed stays')
})

test('0.32.2: a Blinded player\'s board shows only their own token; the DM\'s shows all; it comes back when it ends', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const { dm, mira, state, command, url, galen, ghoul } = await duelTable(browser, 'Blinded board', false)
  const tokenOf = async (actorId: string) => (await state()).scenes[0].tokens.find(token => token.actorId === actorId)!.id
  const [hers, its] = [await tokenOf(galen.id), await tokenOf(ghoul.id)]
  for (const page of [dm, mira]) {
    await page.goto(url)
    await page.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  }
  const drawn = (page: Page) => page.evaluate(() => [...(window as unknown as { beholderBoard: { tokens: Map<string, unknown> } }).beholderBoard.tokens.keys()].sort())
  const until = async (page: Page, ids: string[]) => {
    const want = JSON.stringify([...ids].sort())
    for (let tries = 0; tries < 100 && JSON.stringify(await drawn(page)) !== want; tries++) await page.waitForTimeout(100)
    assert.equal(JSON.stringify(await drawn(page)), want)
  }
  await until(mira, [hers, its])
  await command(dm, { type: 'conditions', actorId: galen.id, conditions: [{ name: 'Blinded' }] })
  await until(mira, [hers])
  await until(dm, [hers, its])
  // Not just covered up: the snapshot she gets has no other token.
  const seen = (await (await mira.request.get(base + '/api/rooms/' + (await state()).id)).json()) as Snapshot
  assert.deepEqual(seen.scenes[0].tokens.map(token => token.id), [hers])
  assert.ok(seen.publicActors.some(actor => actor.id === ghoul.id), 'the Ghoul stays in the turn order')
  await command(dm, { type: 'conditions', actorId: galen.id, conditions: [] })
  await until(mira, [hers, its])
})

test('0.32.2: the DM Action Bar keeps its size beside the combat panel and the queue, and a player sees a downed monster as ล้มแล้ว, not 0 HP', { timeout: 120000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const { dm, mira, state, command, url, sceneId, galen, ghoul } = await duelTable(browser, 'Bar beside queue', false)
  await command(dm, { type: 'sheet', actorId: ghoul.id, sheet: { ...blankSheet('monster'), name: 'Ghoul', hp: 900, maxHp: 900, ac: 10, attack: 60, damage: '1d4+2' } })
  await command(dm, { type: 'next', sceneId })
  assert.equal((await state()).scenes[0].combat!.order[(await state()).scenes[0].combat!.turn].actorId, ghoul.id)
  for (const page of [dm, mira]) {
    await page.goto(url)
    await page.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  }
  await openPanel(dm, 'การต่อสู้')
  await dm.getByRole('complementary', { name: 'แผงต่อสู้ DM' }).waitFor()
  const bar = dm.getByRole('region', exact('Action Bar ของ Ghoul'))
  const normal = (await bar.boundingBox())!
  // The Ghoul hits Galen from the bar (again after a natural 1) so the hit waits in the DM queue.
  const queue = dm.locator('.damage-queue .queue-line')
  for (let tries = 0; tries < 6 && !await queue.count(); tries++) {
    await bar.getByRole('button', { name: /Attack/ }).first().click()
    const at = await squareAt(dm, 6, 7)
    await dm.mouse.click(at.x, at.y)
    await queue.first().waitFor({ timeout: 15000 }).catch(() => undefined)
  }
  await queue.first().waitFor()
  await dm.waitForTimeout(500)
  const box = (await bar.boundingBox())!
  const queueBox = (await dm.locator('.damage-queue').boundingBox())!
  t.diagnostic(JSON.stringify({ normal, box, queueBox }))
  // 0.32.2: it was squeezed to a 44px sliver (the combat panel's width was taken off twice).
  assert.ok(box.width >= 300 && box.height >= normal.height - 1, 'the bar keeps a usable size: ' + JSON.stringify(box))
  assert.ok(box.x + box.width <= queueBox.x + 1, 'and stays left of the queue: ' + JSON.stringify({ box, queueBox }))
  assert.ok(queueBox.x + queueBox.width <= (await dm.locator('.combat-panel').boundingBox())!.x, 'the queue stays out of the combat panel')
  const card = await dm.locator('.action-result').boundingBox()
  if (card) assert.ok(card.x >= 0, 'the result card stays on screen: ' + JSON.stringify(card))
  // Phone: the board has the top half; the open sheet must not shrink to a sliver either.
  await dm.setViewportSize({ width: 390, height: 844 })
  const open = dm.getByRole('button', exact('เปิด Action Bar'))
  if (await open.count()) await open.click()
  await dm.waitForTimeout(500)
  const phone = (await bar.boundingBox())!
  assert.ok(phone.height >= 110, 'the phone sheet keeps a usable height: ' + JSON.stringify(phone))

  // A downed monster: the player reads a word, the DM the number.
  await command(dm, { type: 'sheet', actorId: ghoul.id, sheet: { ...blankSheet('monster'), name: 'Ghoul', hp: 0, maxHp: 900, ac: 10 } })
  const tag = (page: Page) => page.locator('.initiative-entry', { hasText: 'Ghoul' }).locator('.initiative-tag')
  await mira.locator('.initiative-entry.turn-down', { hasText: 'Ghoul' }).waitFor({ timeout: 10000 })
  assert.match(await tag(mira).textContent() ?? '', /ล้มแล้ว/)
  assert.doesNotMatch(await mira.locator('.initiative-bar').textContent() ?? '', /0 HP/, 'no monster HP number for the player')
  await dm.setViewportSize({ width: 1280, height: 800 })
  await dm.locator('.initiative-entry.turn-down', { hasText: 'Ghoul' }).waitFor({ timeout: 10000 })
  assert.match(await tag(dm).textContent() ?? '', /0 HP/)
  void galen
})

test('0.32.2: at 1024 px and on small phones the DM Action Bar, the queue and the result card do not overlap', { timeout: 120000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const { dm, command, url, sceneId, ghoul } = await duelTable(browser, 'Bar queue card', false)
  await command(dm, { type: 'sheet', actorId: ghoul.id, sheet: { ...blankSheet('monster'), name: 'Ghoul', hp: 900, maxHp: 900, ac: 10, attack: 60, damage: '1d4+2' } })
  await command(dm, { type: 'next', sceneId })
  await dm.setViewportSize({ width: 1024, height: 768 })
  await dm.goto(url)
  await dm.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  await openPanel(dm, 'การต่อสู้')
  await dm.getByRole('complementary', { name: 'แผงต่อสู้ DM' }).waitFor()
  const bar = dm.getByRole('region', exact('Action Bar ของ Ghoul'))
  const queue = dm.locator('.damage-queue .queue-line')
  for (let tries = 0; tries < 6 && !await queue.count(); tries++) {
    await bar.getByRole('button', { name: /Attack/ }).first().click()
    const at = await squareAt(dm, 6, 7)
    await dm.mouse.click(at.x, at.y)
    await queue.first().waitFor({ timeout: 15000 }).catch(() => undefined)
  }
  await queue.first().waitFor()
  await dm.locator('.action-result').waitFor()
  type Box = { x: number, y: number, width: number, height: number }
  const rects = () => dm.evaluate(() => {
    const box = (selector: string) => {
      const element = document.querySelector(selector)
      if (!element || getComputedStyle(element).visibility === 'hidden') return null
      const { x, y, width, height } = element.getBoundingClientRect()
      return width && height ? { x, y, width, height } : null
    }
    return { bar: box('.action-bar'), queue: box('.damage-queue'), card: box('.action-result'), panel: box('.combat-panel') }
  })
  const meet = (a: Box | null, b: Box | null) => !!a && !!b && a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1 && a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1
  const failures: string[] = []
  for (const [width, height] of [[1024, 768], [1100, 700], [1280, 800], [1440, 900], [390, 844], [360, 740], [320, 568]]) {
    await dm.setViewportSize({ width, height })
    const open = dm.getByRole('button', exact('เปิด Action Bar'))
    if (await open.count()) await open.click()
    await dm.waitForTimeout(400)
    const seen = await rects()
    t.diagnostic(width + 'x' + height + ' ' + JSON.stringify(seen))
    if (process.env.BEHOLDER_SHOTS) await dm.screenshot({ path: process.env.BEHOLDER_SHOTS + '/bar-' + width + 'x' + height + '.png' })
    const wrong = [
      !(seen.bar && seen.bar.height >= 100 && seen.bar.width >= 200) && 'the bar is a sliver',
      meet(seen.bar, seen.queue) && 'the bar meets the queue',
      meet(seen.bar, seen.card) && 'the bar meets the result card',
      meet(seen.queue, seen.card) && 'the queue meets the result card',
      [seen.bar, seen.queue, seen.card].some(item => item && (item.x < 0 || item.x + item.width > width + 1)) && 'off screen'
    ].filter(Boolean)
    if (wrong.length) failures.push(width + 'x' + height + ': ' + wrong.join(', ') + ' ' + JSON.stringify(seen))
  }
  assert.deepEqual(failures, [])
})

/** Put a page on a slow link: every room request and socket push takes `ms.rtt` there and back. Call before opening the room. */
async function slowLink(page: Page, ms: { rtt: number }) {
  const half = () => new Promise(resolve => setTimeout(resolve, ms.rtt / 2))
  await page.route(url => url.pathname.startsWith('/api/rooms/'), async route => {
    await half()
    const response = await route.fetch().catch(() => undefined)
    await half()
    await (response ? route.fulfill({ response }) : route.abort()).catch(() => {})
  })
  await page.routeWebSocket(/\/socket$/, socket => {
    const server = socket.connectToServer()
    server.onMessage(message => { void half().then(() => socket.send(message)) })
  })
}

/** Every square a token or object is drawn on from now, frame by frame (repeats dropped): "3,4" is a whole square, "3.41,4" is between two. */
async function watchToken(page: Page, tokenId: string) {
  const key = 'track-' + randomUUID()
  await page.evaluate(([key, id]) => {
    const seen: string[] = []
    Object.assign(window, { [key]: seen })
    const tick = () => {
      const board = (window as unknown as { beholderBoard?: { tokenCenter: (id: string) => { x: number; y: number } | undefined
        objects: Map<string, { view: { position: { x: number; y: number } } }> } }).beholderBoard
      const token = board?.tokenCenter(id)
      const at = token ? { x: token.x - 24, y: token.y - 24 } : board?.objects.get(id)?.view.position
      if (at) {
        const square = [at.x, at.y].map(value => Math.round(value / 48 * 100) / 100).join(',')
        if (seen.at(-1) !== square) seen.push(square)
      }
      requestAnimationFrame(tick)
    }
    tick()
  }, [key, tokenId])
  return {
    seen: () => page.evaluate(key => (window as unknown as Record<string, string[]>)[key], key),
    /** Forget what was drawn before now; the square it is on now starts the list again. */
    restart: () => page.evaluate(key => { const seen = (window as unknown as Record<string, string[]>)[key]; seen.splice(0, seen.length - 1) }, key),
    until: (square: string, timeout = 15000) => page.waitForFunction(([key, square]) =>
      (window as unknown as Record<string, string[]>)[key].at(-1) === square, [key, square] as const, { timeout })
  }
}

/** A DM, Mira with Hero (3,4) and Pet (3,5), and Bram with Scout (3,8): no walls, no fight. */
async function moveTable(browser: Browser, name: string) {
  const [dm, mira, bram] = [await seat(browser), await seat(browser), await seat(browser)]
  for (const page of [dm, mira, bram]) await page.setViewportSize({ width: 1280, height: 800 })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name, member: 'DM' } })).json()
  const path = base + '/api/rooms/' + room.id
  const state = async () => (await (await dm.request.get(path)).json()) as Snapshot
  const command = async (page: Page, body: Record<string, unknown>) => {
    const response = await page.request.post(path + '/commands', { data: { ...body, commandId: randomUUID(), revision: (await state()).revision } })
    assert.equal(response.status(), 200, await response.text())
  }
  for (const [page, member] of [[mira, 'Mira'], [bram, 'Bram']] as const) {
    assert.equal((await page.request.post(base + '/api/join', { data: { invite: room.invite, name: member, role: 'player' } })).status(), 200)
  }
  await command(dm, { type: 'scene', name: 'Field', cell: 48, originX: 0, originY: 0 })
  const sceneId = (await state()).scenes[0].id
  await command(dm, { type: 'activate', sceneId })
  for (const [name, y, role] of [['Hero', 4, 'character'], ['Pet', 5, 'companion']] as const) {
    await command(mira, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name, hp: 10, maxHp: 10 } })
    await command(mira, { type: 'place', sceneId, actorId: (await state()).actors.find(actor => actor.name === name)!.id, role, x: 3, y })
  }
  await command(bram, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Scout', hp: 10, maxHp: 10 } })
  await command(bram, { type: 'place', sceneId, actorId: (await state()).actors.find(actor => actor.name === 'Scout')!.id, role: 'character', x: 3, y: 8 })
  const [hero, pet, scout] = (await state()).scenes[0].tokens
  const url = base + '/room/' + room.id
  const open = async (page: Page) => { await page.goto(url); await page.locator(boardCanvas + '[data-renderer=pixi]').waitFor() }
  const at = async (tokenId: string) => { const token = (await state()).scenes[0].tokens.find(item => item.id === tokenId)!; return token.x + ',' + token.y }
  /** Pick the token first, so the sheet that opens with it has settled before the drag. */
  const pick = async (page: Page, x: number, y: number) => {
    const spot = await squareAt(page, x, y)
    await page.mouse.click(spot.x, spot.y)
    await page.locator('.action-wheel, .selection-bar').first().waitFor()
    await page.waitForTimeout(300)
  }
  const grab = async (page: Page, x: number, y: number) => { const spot = await squareAt(page, x, y); await page.mouse.move(spot.x, spot.y); await page.mouse.down() }
  const carry = async (page: Page, x: number, y: number) => { const spot = await squareAt(page, x, y); await page.mouse.move(spot.x, spot.y, { steps: 5 }) }
  return { dm, mira, bram, command, state, sceneId, hero, pet, scout, open, at, pick, grab, carry }
}

for (const rtt of [100, 300, 1000]) test('instant moves: a dropped token stays put and jumps once for everyone else, on a ' + rtt + ' ms link', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const table = await moveTable(browser, 'Instant ' + rtt)
  const { mira, bram, hero } = table
  for (const page of [mira, bram]) { await slowLink(page, { rtt }); await table.open(page) }
  await table.pick(mira, 3, 4)
  const mine = await watchToken(mira, hero.id)
  const theirs = await watchToken(bram, hero.id)
  await table.grab(mira, 3, 4)
  await table.carry(mira, 6, 6)
  await mine.until('6,6')
  await mine.restart()
  const released = Date.now()
  await mira.mouse.up()
  await theirs.until('6,6')
  t.diagnostic('other player saw it after ' + (Date.now() - released) + ' ms')
  await mira.waitForTimeout(rtt * 2 + 500)
  t.diagnostic('mover after release: ' + JSON.stringify(await mine.seen()) + ' · viewer: ' + JSON.stringify(await theirs.seen()))
  assert.deepEqual(await mine.seen(), ['6,6'], 'the mover never sees it anywhere but where it was dropped')
  assert.deepEqual(await theirs.seen(), ['3,4', '6,6'], 'the other player sees no square in between')
  assert.equal(await table.at(hero.id), '6,6')
})

test('instant moves: quick drags of the same token end at the last drop', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const table = await moveTable(browser, 'Quick drags')
  const { mira, bram, hero } = table
  await slowLink(mira, { rtt: 600 })
  for (const page of [mira, bram]) await table.open(page)
  await table.pick(mira, 3, 4)
  const mine = await watchToken(mira, hero.id)
  const theirs = await watchToken(bram, hero.id)
  let from = [3, 4]
  for (const to of [[5, 4], [5, 7], [8, 6]]) {
    await table.grab(mira, from[0], from[1])
    await table.carry(mira, to[0], to[1])
    await mira.mouse.up()
    from = to
  }
  await mine.until('8,6')
  await mine.restart()
  await theirs.until('8,6')
  await mira.waitForTimeout(1500)
  assert.deepEqual(await mine.seen(), ['8,6'], 'replies to the earlier drops do not move it')
  assert.deepEqual(await theirs.seen(), ['3,4', '5,4', '5,7', '8,6'])
  assert.equal(await table.at(hero.id), '8,6')
})

test('instant moves: a refused drop goes straight back with the message, and an update in mid-drag leaves the token under the pointer', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const table = await moveTable(browser, 'Refused')
  const { dm, mira, hero, sceneId } = table
  const link = { rtt: 0 }
  await slowLink(mira, link)
  await table.open(mira)
  await table.pick(mira, 3, 4)
  const mine = await watchToken(mira, hero.id)

  // The DM moves the same token while Mira holds it: it stays in her hand, and her drop wins.
  await table.grab(mira, 3, 4)
  await table.carry(mira, 6, 6)
  await mine.until('6,6')
  await mine.restart()
  await table.command(dm, { type: 'move', sceneId, tokenId: hero.id, x: 1, y: 1 })
  await mira.waitForTimeout(700)
  assert.deepEqual(await mine.seen(), ['6,6'], 'an update in mid-drag does not move it')
  await mira.mouse.up()
  await mira.waitForTimeout(700)
  assert.deepEqual(await mine.seen(), ['6,6'])
  assert.equal(await table.at(hero.id), '6,6', 'it is really where it was dropped')

  // The DM locks the layer and Mira's screen has not heard yet: the server refuses her drop.
  link.rtt = 1600
  await table.command(dm, { type: 'layers', sceneId, locked: ['board'] })
  await table.grab(mira, 6, 6)
  await table.carry(mira, 8, 3)
  await mine.until('8,3')
  await mine.restart()
  const refused = mira.waitForResponse(response => response.url().endsWith('/commands'))
  await mira.mouse.up()
  assert.equal((await refused).status(), 400)
  await mira.getByText('ชั้นนี้ล็อกอยู่').first().waitFor()
  await mine.until('6,6', 700)
  assert.deepEqual(await mine.seen(), ['8,3', '6,6'], 'back in one step, not over the squares between')
  assert.equal(await table.at(hero.id), '6,6')
})

test('instant moves: group drags, DM moves, arrow keys and undo jump without squares in between', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const table = await moveTable(browser, 'Other moves')
  const { dm, mira, bram, hero, pet } = table
  await slowLink(dm, { rtt: 300 })
  for (const page of [dm, mira, bram]) await table.open(page)
  const tracks = [await watchToken(dm, hero.id), await watchToken(dm, pet.id), await watchToken(bram, hero.id), await watchToken(bram, pet.id)]
  const settle = async (heroAt: string, petAt: string) => {
    for (const [index, track] of tracks.entries()) await track.until(index % 2 ? petAt : heroAt)
    await dm.waitForTimeout(800)
  }
  // The DM draws a selection box around both and drags them together.
  await dm.keyboard.down('Shift')
  await table.grab(dm, 1, 3)
  await table.carry(dm, 5, 6)
  await dm.mouse.up()
  await dm.keyboard.up('Shift')
  await dm.getByText('เลือก 2 Token', { exact: true }).waitFor()
  await table.grab(dm, 3, 4)
  await table.carry(dm, 7, 5)
  await tracks[0].until('7,5')
  await tracks[0].restart()
  await tracks[1].restart()
  await dm.mouse.up()
  await settle('7,5', '7,6')
  assert.deepEqual(await Promise.all(tracks.map(track => track.seen())), [['7,5'], ['7,6'], ['3,4', '7,5'], ['3,5', '7,6']])
  // Undo puts both back in one step.
  for (const track of tracks) await track.restart()
  await dm.locator(boardCanvas).focus()
  await dm.keyboard.press('Control+z')
  await settle('3,4', '3,5')
  assert.deepEqual(await Promise.all(tracks.map(track => track.seen())), [['7,5', '3,4'], ['7,6', '3,5'], ['7,5', '3,4'], ['7,6', '3,5']])
  // Arrow keys: one square, nothing in between.
  const mine = await watchToken(mira, hero.id)
  await mira.locator(boardCanvas).focus()
  await mira.keyboard.press('ArrowRight')
  await mine.until('4,4')
  await tracks[2].until('4,4')
  assert.deepEqual([await mine.seen(), (await tracks[2].seen()).slice(-2)], [['3,4', '4,4'], ['3,4', '4,4']])
})

for (const rtt of [300, 1000]) test('instant moves: two players drop different tokens at once, with a chat line and a roll in between, on a ' + rtt + ' ms link', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const table = await moveTable(browser, 'Together ' + rtt)
  const { dm, mira, bram, hero, scout } = table
  for (const page of [mira, bram]) { await slowLink(page, { rtt }); await table.open(page) }
  await Promise.all([table.pick(mira, 3, 4), table.pick(bram, 3, 8)])
  const [heroMira, scoutMira] = [await watchToken(mira, hero.id), await watchToken(mira, scout.id)]
  const [heroBram, scoutBram] = [await watchToken(bram, hero.id), await watchToken(bram, scout.id)]
  await Promise.all([table.grab(mira, 3, 4), table.grab(bram, 3, 8)])
  await Promise.all([table.carry(mira, 6, 6), table.carry(bram, 7, 9)])
  await Promise.all([heroMira.until('6,6'), scoutBram.until('7,9')])
  await Promise.all([heroMira.restart(), scoutBram.restart()])
  // Both let go at once, while a roll and a chat line neither screen has heard of go in.
  const answers = [mira, bram].map(page => page.waitForResponse(response => response.url().endsWith('/commands')))
  await table.command(dm, { type: 'roll', formula: '1d20' })
  await Promise.all([mira.mouse.up(), bram.mouse.up(), table.command(dm, { type: 'chat', text: 'go' })])
  for (const answer of answers) assert.equal((await answer).status(), 200, 'an unrelated change is no reason to refuse a move')
  await Promise.all([heroBram.until('6,6'), scoutMira.until('7,9')])
  await mira.waitForTimeout(rtt * 2 + 300)
  assert.deepEqual([await heroMira.seen(), await scoutBram.seen()], [['6,6'], ['7,9']], 'each stays where its player dropped it')
  assert.deepEqual([await heroBram.seen(), await scoutMira.seen()], [['3,4', '6,6'], ['3,8', '7,9']], 'and jumps once for the other')
  assert.deepEqual([await table.at(hero.id), await table.at(scout.id)], ['6,6', '7,9'])
})

test('instant moves: a dropped object stays put while the server answers, and goes back when refused', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const table = await moveTable(browser, 'Objects')
  const { dm, mira, bram, sceneId } = table
  // Anyone may drag an item set down at the table.
  await table.command(mira, { type: 'placeItem', sceneId, x: 5, y: 3, item: { name: 'Rope', description: '' } })
  const rope = (await table.state()).scenes[0].objects![0].id
  const link = { rtt: 1000 }
  await slowLink(mira, link)
  for (const page of [mira, bram]) await table.open(page)
  await table.pick(mira, 5, 3)
  const mine = await watchToken(mira, rope)
  const theirs = await watchToken(bram, rope)
  await table.grab(mira, 5, 3)
  await table.carry(mira, 8, 5)
  await mine.until('8,5')
  await mine.restart()
  await table.command(dm, { type: 'roll', formula: '1d20' })
  await mira.mouse.up()
  await theirs.until('8,5')
  await mira.waitForTimeout(link.rtt * 2 + 300)
  assert.deepEqual([await mine.seen(), await theirs.seen()], [['8,5'], ['5,3', '8,5']])
  // The DM locks the layer; Mira's screen has not heard.
  link.rtt = 1600
  await table.command(dm, { type: 'layers', sceneId, locked: ['board'] })
  await table.grab(mira, 8, 5)
  await table.carry(mira, 4, 6)
  await mine.until('4,6')
  await mine.restart()
  await mira.mouse.up()
  await mira.getByText('ชั้นนี้ล็อกอยู่').first().waitFor()
  await mine.until('8,5', 700)
  assert.deepEqual(await mine.seen(), ['4,6', '8,5'])
})

for (const kind of ['token', 'object'] as const) test('instant moves: while the reply to a drop is slow, the mover still sees the DM move the same ' + kind + ', also back to its first square', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const table = await moveTable(browser, 'Slow reply ' + kind)
  const { dm, mira, bram, hero, sceneId } = table
  await table.command(mira, { type: 'placeItem', sceneId, x: 3, y: 2, item: { name: 'Rope', description: '' } })
  const id = kind === 'token' ? hero.id : (await table.state()).scenes[0].objects![0].id
  const y = kind === 'token' ? 4 : 2
  for (const page of [mira, bram]) await table.open(page)
  await table.pick(mira, 3, y)
  const mine = await watchToken(mira, id)
  const theirs = await watchToken(bram, id)
  for (const [x2, y2] of [[7, 5], [3, y]]) {
    // Only the HTTP reply to Mira's drop is held; the socket keeps going.
    let release!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    await mira.route('**/api/rooms/*/commands', async route => {
      const response = await route.fetch()
      await hold
      await route.fulfill({ response })
    }, { times: 1 })
    await table.grab(mira, 3, y)
    await table.carry(mira, 5, y)
    await mine.until('5,' + y)
    await Promise.all([mine.restart(), theirs.restart()])
    await mira.mouse.up()
    await theirs.until('5,' + y)
    await table.command(dm, kind === 'token' ? { type: 'move', sceneId, tokenId: id, x: x2, y: y2 } : { type: 'moveObject', sceneId, objectId: id, x: x2, y: y2 })
    await theirs.until(x2 + ',' + y2)
    await mine.until(x2 + ',' + y2, 2000)
    release()
    await mira.waitForTimeout(500)
    assert.deepEqual(await mine.seen(), ['5,' + y, x2 + ',' + y2], 'one jump, and the late reply changes nothing')
    // Start the next round from the first square again.
    if (x2 !== 3) {
      await table.command(dm, kind === 'token' ? { type: 'move', sceneId, tokenId: id, x: 3, y } : { type: 'moveObject', sceneId, objectId: id, x: 3, y })
      await mine.until('3,' + y)
    }
  }
})

for (const kind of ['token', 'object'] as const) test('instant moves: a tab that missed its own drop and 40 more from another tab of the same player shows the latest ' + kind + ' square once it reconnects', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const table = await moveTable(browser, 'Two tabs ' + kind)
  const { mira, hero, sceneId } = table
  await table.command(mira, { type: 'placeItem', sceneId, x: 3, y: 2, item: { name: 'Rope', description: '' } })
  const id = kind === 'token' ? hero.id : (await table.state()).scenes[0].objects![0].id
  const y = kind === 'token' ? 4 : 2
  // Tab A: while `deaf`, no push, poll or reply reaches it. Closing the socket lets it reconnect by itself.
  let deaf = false
  let cut = () => {}
  await mira.routeWebSocket(/\/socket$/, socket => {
    const server = socket.connectToServer()
    server.onMessage(message => { if (!deaf) socket.send(message) })
    cut = () => { void server.close(); void socket.close() }
  })
  await mira.route(/\/api\/rooms\/[^/]+$/, route => deaf ? route.abort() : route.continue())
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  let taken!: (status: number) => void
  const saved = new Promise<number>(resolve => { taken = resolve })
  // Tab B: the same player, cookie and all.
  const tabB = await seat(browser, { viewport: { width: 1280, height: 800 } })
  await tabB.context().addCookies(await mira.context().cookies())
  for (const page of [mira, tabB]) await table.open(page)
  await table.pick(mira, 3, y)
  await mira.route('**/api/rooms/*/commands', async route => {
    const response = await route.fetch()
    taken(response.status())
    await hold
    await route.fulfill({ response })
  }, { times: 1 })
  const mine = await watchToken(mira, id)
  const other = await watchToken(tabB, id)
  await table.grab(mira, 3, y)
  await table.carry(mira, 5, y)
  await mine.until('5,' + y)
  await mine.restart()
  deaf = true
  await mira.mouse.up()
  assert.equal(await saved, 200)
  await other.until('5,' + y)
  for (let count = 0; count < 40; count++) {
    const x = count % 2 ? 7 : 8
    await table.command(tabB, kind === 'token' ? { type: 'moveTokens', sceneId, tokens: [{ id, x, y }] } : { type: 'moveObject', sceneId, objectId: id, x, y })
  }
  await other.until('7,' + y)
  assert.deepEqual(await mine.seen(), ['5,' + y])
  deaf = false
  cut()
  await mine.until('7,' + y, 8000)
  release()
  await mira.waitForTimeout(500)
  assert.deepEqual(await mine.seen(), ['5,' + y, '7,' + y], 'one jump, before the reply and not changed by it')
})

const beyondPages = (extra: Record<string, string> = {}): Record<string, string>[] => [{
  CharacterName: 'Galen', 'CLASS  LEVEL': 'Cleric 6', RACE: 'Dwarf', BACKGROUND: 'Acolyte', STR: '14', DEX: '10', CON: '14', INT: '10', WIS: '18', CHA: '10',
  AC: '18', MaxHP: '45', CurrentHP: '1', ProfBonus: '+3', Speed: '25 ft. (Walking)', 'ST Wisdom': '+7', WisProf: '•', Perception: '+7', PerceptionProf: 'P', ...extra
}, { spellHeader1: '=== 1st LEVEL ===', spellSlotHeader1: '4 Slots OOOO', spellHeader2: '=== 2nd LEVEL ===', spellSlotHeader2: '3 Slots OOO' }]
const beyondFile = (name = 'galen.pdf', extra: Record<string, string> = {}) => ({ name, mimeType: 'application/pdf', buffer: syntheticPdf(beyondPages(extra)) })
const clericSheet = { ...blankSheet(), name: 'Galen', classLevel: 'Cleric 5', abilities: { STR: 14, DEX: 10, CON: 14, INT: 10, WIS: 16, CHA: 10 }, proficiency: 3,
  hp: 20, maxHp: 38, ac: 18, slots: 'L1 1/4, L2 2/2', savingThrows: { WIS: { ability: 'WIS', training: 1, adjustment: 0 } } }

test('D&D Beyond: a player links a character, then updates the sheet in play from a chosen or dropped PDF', { timeout: 90000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const { dm, mira, sheet, state, command, actorId } = await sheetTable(browser, 'Beyond update', { viewport: { width: 1366, height: 768 } })
  // Nothing may reach D&D Beyond: the only request is the tab the player opens, answered here.
  const outside: string[] = []
  await mira.context().route(/dndbeyond\.com/, route => { outside.push(route.request().url()); return route.fulfill({ contentType: 'text/html', body: '<title>stub</title>' }) })
  const id = await actorId('Galen')
  const galen = async () => (await state()).actors.find(actor => actor.id === id)!
  await command(mira, { type: 'sheet', actorId: id, sheet: clericSheet })

  await sheet.getByRole('button', exact('ใส่ลิงก์ D&D Beyond')).click()
  const field = sheet.getByLabel('ลิงก์ตัวละครใน D&D Beyond')
  await field.fill('https://example.com/characters/42')
  await sheet.getByRole('button', exact('บันทึกลิงก์')).click()
  await sheet.getByRole('alert').getByText(/ใช้ลิงก์หน้าตัวละคร/).waitFor()
  await field.fill('https://www.dndbeyond.com/characters/42?from=share#top')
  await sheet.getByRole('button', exact('บันทึกลิงก์')).click()
  const link = sheet.getByRole('link', exact('เปิดใน D&D Beyond'))
  await link.waitFor()
  assert.deepEqual([await link.getAttribute('href'), await link.getAttribute('target'), await link.getAttribute('rel')], ['https://www.dndbeyond.com/characters/42', '_blank', 'noopener noreferrer'])
  await sheet.getByText(/Manage → Export to PDF/).waitFor()
  assert.deepEqual(outside, [])
  const popup = mira.context().waitForEvent('page')
  await link.click()
  const opened = await popup
  await opened.waitForLoadState()
  assert.equal(await opened.evaluate(() => window.opener), null)
  await opened.close()
  outside.length = 0
  await sheet.getByRole('button', exact('แก้ลิงก์ D&D Beyond')).click()
  await sheet.getByRole('button', exact('ลบลิงก์')).click()
  await link.waitFor({ state: 'detached' })
  assert.equal((await galen()).beyondUrl, undefined)
  await command(mira, { type: 'beyondLink', actorId: id, url: 'https://www.dndbeyond.com/characters/42' })

  // Choose a file, look, and cancel: nothing changes.
  const start = sheet.getByRole('button', exact('อัปเดตจาก PDF'))
  const dialog = mira.getByRole('dialog', { name: 'อัปเดตจาก PDF · Galen' })
  const row = (name: string) => dialog.getByRole('checkbox', { name: new RegExp('^' + name) })
  await start.click()
  await dialog.getByLabel('PDF จาก D&D Beyond').setInputFiles({ name: 'not.pdf', mimeType: 'application/pdf', buffer: Buffer.from('hello') })
  await dialog.getByText('เปิดไฟล์นี้เป็น PDF ไม่ได้').waitFor()
  await dialog.getByLabel('PDF จาก D&D Beyond').setInputFiles(beyondFile('other.pdf', { CharacterName: 'Someone Else', MaxHP: '15' }))
  await dialog.getByText(/PDF นี้เป็นของ “Someone Else”/).waitFor()
  assert.equal(await row('HP สูงสุด').isChecked(), false, 'below the HP left: the player decides')
  await dialog.getByText(/HP ปัจจุบัน 20 สูงกว่า/).waitFor()
  await dialog.getByRole('button', exact('ยกเลิก')).click()
  assert.deepEqual([(await galen()).classLevel, (await galen()).maxHp], ['Cleric 5', 38])

  // Drop a file; the DM's hit and a spent slot land while the preview is open.
  await start.click()
  const bytes = beyondFile().buffer.toString('base64')
  const transfer = await mira.evaluateHandle(data => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([Uint8Array.from(atob(data), letter => letter.charCodeAt(0))], 'galen.pdf', { type: 'application/pdf' }))
    return transfer
  }, bytes)
  await dialog.locator('.beyond-drop').dispatchEvent('drop', { dataTransfer: transfer })
  await dialog.getByText('Cleric 6').waitFor()
  await dialog.getByText(/ตรวจเอง/).first().waitFor()
  assert.equal(await row('HP สูงสุด').isChecked(), true)
  await row('ความเร็ว').uncheck()
  await command(dm, { type: 'adjustHp', sceneId: (await state()).activeSceneId, actorId: id, amount: 6, mode: 'damage' })
  await command(mira, { type: 'slots', actorId: id, slots: 'L1 0/4, L2 1/2' })
  const sent = mira.waitForRequest(request => request.url().endsWith('/commands') && request.postDataJSON()?.type === 'beyondUpdate')
  await dialog.getByRole('button', { name: /^อัปเดต \d+ ช่อง$/ }).click()
  assert.equal((await sent).postDataJSON().revision, undefined)
  await dialog.waitFor({ state: 'detached' })
  const updated = await galen()
  assert.deepEqual([updated.classLevel, updated.maxHp, updated.hp, updated.speed, updated.slots, updated.abilities.WIS], ['Cleric 6', 45, 14, 30, 'L1 0/4, L2 2/3', 18])

  await mira.reload()
  await sheet.getByText('14/45').waitFor()
  await link.waitFor()
  await mira.keyboard.press('Control+z')
  await sheet.getByText('14/38').waitFor()
  assert.deepEqual([(await galen()).classLevel, (await galen()).slots], ['Cleric 5', 'L1 0/4, L2 1/2'])
  assert.deepEqual(outside, [], 'the update itself asks D&D Beyond for nothing')

  // The same PDF still makes a new character.
  await openPanel(mira, 'ชีตในห้อง')
  await mira.getByRole('button', exact('+ ตัวละคร')).click()
  await mira.getByLabel('นำเข้า PDF จาก D&D Beyond').setInputFiles(beyondFile('new.pdf', { CharacterName: 'Newcomer', CurrentHP: '40' }))
  await mira.getByText(/อ่าน Newcomer แล้ว ตรวจข้อมูลก่อนบันทึก/).waitFor()
  await mira.getByRole('button', exact('บันทึกชีต')).click()
  await mira.locator('.actor-item').getByRole('button', exact('Newcomer')).waitFor()
  const made = (await state()).actors.find(actor => actor.name === 'Newcomer')!
  assert.deepEqual([made.classLevel, made.maxHp, made.hp, made.ac], ['Cleric 6', 45, 40, 18])
})

test('D&D Beyond: on a phone the PDF preview fits the screen and updates the sheet', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const { mira, sheet, state, command, actorId } = await sheetTable(browser, 'Beyond phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const id = await actorId('Galen')
  await command(mira, { type: 'sheet', actorId: id, sheet: { ...clericSheet, calculations: { hp: { classes: [{ die: 8, levels: 5 }], bonus: 0 } } } })
  await sheet.getByRole('button', exact('อัปเดตจาก PDF')).tap()
  const dialog = mira.getByRole('dialog', { name: 'อัปเดตจาก PDF · Galen' })
  await dialog.getByLabel('PDF จาก D&D Beyond').setInputFiles(beyondFile('galen.pdf', { MaxHP: '47' }))
  await dialog.getByText(/ชีตคำนวณค่านี้จากคลาสและ CON/).waitFor()
  const confirm = dialog.getByRole('button', { name: /^อัปเดต \d+ ช่อง$/ })
  for (const piece of [dialog, confirm]) {
    const box = (await piece.boundingBox())!
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 390 && box.y + box.height <= 844, JSON.stringify(box))
  }
  assert.ok(await dialog.evaluate(body => body.scrollWidth <= body.clientWidth), 'no sideways scrolling')
  await dialog.locator('.beyond-row', { hasText: 'ความเร็ว' }).tap()
  await confirm.tap()
  await dialog.waitFor({ state: 'detached' })
  const updated = (await state()).actors.find(actor => actor.id === id)!
  assert.deepEqual([updated.maxHp, updated.hp, updated.speed, updated.calculations?.hp], [47, 20, 30, { classes: [{ die: 8, levels: 6 }], bonus: 2 }])
})

test('D&D Beyond: a ticked field the DM changes is unticked with a notice, and an unticked Max HP holds HP on a calculated sheet', { timeout: 60000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const { dm, mira, sheet, state, command, actorId } = await sheetTable(browser, 'Beyond edited', { viewport: { width: 1366, height: 768 } })
  const id = await actorId('Galen')
  const galen = async () => (await state()).actors.find(actor => actor.id === id)!
  await command(mira, { type: 'sheet', actorId: id, sheet: { ...clericSheet, hp: 38, calculations: { hp: { classes: [{ die: 8, levels: 5 }], bonus: 0 } } } })
  await sheet.getByRole('button', exact('อัปเดตจาก PDF')).click()
  const dialog = mira.getByRole('dialog', { name: 'อัปเดตจาก PDF · Galen' })
  const row = (name: string) => dialog.getByRole('checkbox', { name: new RegExp('^' + name) })
  const confirm = dialog.getByRole('button', { name: /^อัปเดต \d+ ช่อง$/ })
  await dialog.getByLabel('PDF จาก D&D Beyond').setInputFiles(beyondFile('galen.pdf', { CON: '8', MaxHP: '30' }))
  await row('ความเร็ว').uncheck()
  await row('ความเร็ว').check()
  await row('WIS save').uncheck()
  assert.equal(await row('HP สูงสุด').isChecked(), false)
  await dialog.getByText(/จึงคงที่ 38/).waitFor()
  assert.equal(await dialog.getByText(/HP ปัจจุบันจะลด/).count(), 0)

  await command(dm, { type: 'sheet', actorId: id, sheet: { ...(await galen()), speed: 35 } })
  await dialog.getByText('มีคนแก้ค่านี้จาก 30 เป็น 35 ระหว่างที่เปิดดู', { exact: false }).waitFor()
  assert.deepEqual([await row('ความเร็ว').isChecked(), await row('WIS save').isChecked(), await row('CON').isChecked()], [false, false, true])
  await confirm.click()
  await dialog.waitFor({ state: 'detached' })
  const after = await galen()
  assert.deepEqual([after.speed, after.hp, after.maxHp, after.abilities.CON, after.classLevel], [35, 38, 38, 8, 'Cleric 6'])
})

const phoneSeat = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
const edge = () => chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
/** Hold a finger on a square until the token menu opens, then lift it. */
async function longPress(page: Page, x: number, y: number) {
  const at = await squareAt(page, x, y)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
  await page.locator('.context-popover').waitFor()
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}
/** The turn goes to this creature (by the DM's "next"). */
async function turnTo(table: Awaited<ReturnType<typeof sheetTable>>, name: string) {
  const id = await table.actorId(name)
  for (let i = 0; i < 4; i++) {
    const fight = (await table.state()).scenes.find(scene => scene.id === table.sceneId)!.combat!
    if (fight.order[fight.turn].actorId === id) return
    await table.command(table.dm, { type: 'next', sceneId: table.sceneId })
  }
  throw new Error('no turn for ' + name)
}
const onTop = (element: Element) => { const r = element.getBoundingClientRect(); return element.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) }

test('small gaps: on a phone a long press offers the summary card, with nothing secret on a monster\'s', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const { mira } = await sheetTable(browser, 'Touch card', phoneSeat)
  await mira.getByRole('button', exact('ย่อ ชีตตัวละคร')).tap()
  await longPress(mira, 2, 3)
  await mira.locator('.context-popover').getByRole('button', exact('ดูการ์ดสรุป')).tap()
  const mine = mira.getByRole('complementary', { name: 'การ์ด Galen' })
  await mine.getByText('20/20').waitFor()
  await mine.getByText(/30 ft\./).waitFor()
  await mine.getByText('เซฟ').waitFor()
  // It stays (no pointer rests on it), and its AC control takes a tap.
  await mine.getByRole('button', { name: /ปรับ AC/ }).tap()
  await mira.waitForTimeout(600)
  assert.equal(await mine.isVisible(), true)
  const box = (await mine.boundingBox())!
  assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 390, JSON.stringify(box))
  await mine.getByRole('button', exact('ปิดการ์ด')).tap()
  await mine.waitFor({ state: 'detached' })
  await mira.locator('.action-wheel-item').first().waitFor()
  await longPress(mira, 6, 1)
  await mira.locator('.context-popover').getByRole('button', exact('ดูการ์ดสรุป')).tap()
  const foe = mira.getByRole('complementary', { name: 'การ์ด Ghoul' })
  await foe.waitFor()
  assert.equal((await foe.innerText()).trim(), 'Ghoul', 'no AC, HP or chance to hit')
})

test('small gaps: the turn brings the Action Bar to your creature and opens it on a phone; another pick then stays', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const table = await sheetTable(browser, 'Turn bar', phoneSeat)
  const { dm, mira, command, sceneId, actorId } = table
  await mira.getByRole('button', exact('ย่อ ชีตตัวละคร')).tap()
  await command(dm, { type: 'combat', sceneId, participants: [await actorId('Galen'), await actorId('Ghoul')] })
  await turnTo(table, 'Ghoul')
  const bar = (name: string) => mira.getByRole('region', exact('Action Bar ของ ' + name))
  const fold = mira.getByRole('button', exact('ย่อ Action Bar'))
  await mira.waitForTimeout(500)
  if (await fold.count()) await fold.tap()
  // Owl is picked and its bar folded when Galen's turn comes.
  await command(mira, { type: 'move', sceneId, tokenId: (await table.state()).scenes[0].tokens[1].id, x: 6, y: 9 })
  await mira.waitForTimeout(300)
  const at = await squareAt(mira, 6, 9)
  await mira.touchscreen.tap(at.x, at.y)
  await bar('Owl').waitFor()
  assert.equal(await fold.count(), 0)
  await turnTo(table, 'Galen')
  await bar('Galen').waitFor()
  await fold.waitFor()
  // The tucked sheet is still one tap away, above the open bar.
  const tab = mira.locator('.sheet-tab')
  assert.equal(await tab.evaluate(onTop), true, 'the sheet tab is free')
  // Folding it and picking Owl again both stay for the rest of the turn.
  await fold.tap()
  // Her turn brought her own token out from under the turn pieces, so the map has moved.
  const now = await squareAt(mira, 6, 9)
  await mira.touchscreen.tap(now.x, now.y)
  await bar('Owl').waitFor()
  await command(dm, { type: 'roll', formula: '1d4' })
  await mira.waitForTimeout(600)
  assert.deepEqual([await bar('Owl').count(), await bar('Galen').count(), await fold.count()], [1, 0, 0])
})

test('small gaps: the sheet opens the Action Bar for its character and adds, edits and deletes a Custom Action', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const table = await sheetTable(browser, 'Sheet actions', phoneSeat)
  const { dm, mira, sheet, state, actorId, command, sceneId } = table
  await sheet.getByRole('tab', exact('Actions')).tap()
  const id = await actorId('Galen')
  const list = sheet.getByRole('group', exact('Action ที่กำหนดเอง'))
  const names = async () => (await state()).actors.find(actor => actor.id === id)!.customActions?.map(action => action.name) ?? []
  await list.getByRole('button', exact('สร้าง Action')).tap()
  const form = mira.getByRole('dialog', { name: /Action/ })
  await form.getByLabel('ชื่อ', { exact: true }).fill('Smoke Bomb')
  await form.getByRole('button', exact('บันทึก')).tap()
  await list.getByText('Smoke Bomb').waitFor()
  await list.getByRole('button', exact('แก้ Smoke Bomb')).tap()
  await form.getByLabel('ชื่อ', { exact: true }).fill('Flash Bomb')
  await form.getByRole('button', exact('บันทึก')).tap()
  await list.getByText('Flash Bomb').waitFor()
  assert.deepEqual(await names(), ['Flash Bomb'])
  // The bar for this very character opens, the sheet tucks away for it and comes back where it was.
  await sheet.getByRole('button', exact('เปิดแถบ Action ของ Galen')).tap()
  const bar = mira.getByRole('region', exact('Action Bar ของ Galen'))
  await bar.getByRole('button', exact('Flash Bomb')).waitFor()
  assert.equal(await sheet.isVisible(), false)
  await mira.locator('.sheet-tab').tap()
  await list.getByRole('button', exact('แก้ Flash Bomb')).tap()
  await form.getByRole('button', exact('ลบ')).tap()
  await list.getByText('Flash Bomb').waitFor({ state: 'detached' })
  assert.deepEqual(await names(), [])

  // In a fight, with the character's token picked too, its ring never covers the tab that brings the sheet back.
  await command(dm, { type: 'combat', sceneId, participants: [id, await actorId('Ghoul')] })
  await turnTo(table, 'Galen')
  await mira.getByRole('button', exact('ย่อ ชีตตัวละคร')).tap()
  const fold = mira.getByRole('button', exact('ย่อ Action Bar'))
  if (await fold.count()) await fold.tap()
  // Below the turn banner, which hides its first square on a phone.
  const mine = (await state()).scenes[0].tokens.find(token => token.actorId === id)!
  await command(dm, { type: 'move', sceneId, tokenId: mine.id, x: 5, y: 7 })
  await mira.waitForTimeout(500)
  const at = await squareAt(mira, 5, 7)
  await mira.touchscreen.tap(at.x, at.y)
  await mira.locator('.action-wheel').waitFor()
  await mira.locator('.sheet-tab').tap()
  await sheet.getByRole('button', exact('เปิดแถบ Action ของ Galen')).tap()
  await bar.getByRole('button', exact('Dash')).waitFor()
  assert.equal(await mira.locator('.action-wheel').count(), 0)
  await mira.locator('.sheet-tab').tap()
  await sheet.waitFor()
})

test('small gaps: the DM reads how far a monster has moved out of its Speed; a full quota links to the storage page', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const table = await sheetTable(browser, 'DM gaps', { viewport: { width: 1280, height: 800 } })
  const { dm, mira, command, state, sceneId, actorId, url } = table
  await command(dm, { type: 'combat', sceneId, participants: [await actorId('Galen'), await actorId('Ghoul')] })
  await turnTo(table, 'Ghoul')
  const ghoul = await actorId('Ghoul')
  const token = (await state()).scenes[0].tokens.find(item => item.actorId === ghoul)!
  await command(dm, { type: 'move', sceneId, tokenId: token.id, x: token.x + 2, y: token.y })
  await dm.goto(url)
  const order = dm.getByRole('complementary', { name: 'Turn Initiative' })
  await order.getByText('เดินแล้ว 10/30 ft').waitFor()
  assert.equal(await mira.getByText(/เดินแล้ว/).count(), 0)
  await turnTo(table, 'Galen')
  await order.getByText('เดินได้อีก 30/30 ft').waitFor()

  // The server's own words for a full quota (server/files.ts), on a picture upload.
  await dm.route('**/map?scale=*', route => route.fulfill({ status: 400, json: { error: quotaFullText + ' (ใช้ 200 MB จาก 200 MB) · ลบหรือบีบอัดไฟล์ที่หน้า "พื้นที่ของฉัน"' } }))
  const account = await dm.request.post(base + '/api/account/session', { data: { mode: 'register', email: 'quota-' + randomUUID() + '@example.com', password: 'test-account-pass', name: 'DM' } })
  assert.ok(account.ok(), await account.text())
  await dm.goto(url)
  await openPanel(dm, 'ฉากและแผนที่')
  const picture = await (await import('sharp')).default({ create: { width: 64, height: 64, channels: 3, background: '#456' } }).png().toBuffer()
  await dm.locator('.scene-panel input[type=file]').first().setInputFiles({ name: 'map.png', mimeType: 'image/png', buffer: picture })
  await confirmImageScale(dm)
  const toast = dm.locator('.toast[role=alert]')
  await toast.getByRole('button', exact('เปิดพื้นที่ของฉัน')).click()
  await dm.locator('.hud-dock').getByRole('region', exact('พื้นที่ของฉัน')).getByRole('heading', { name: 'พื้นที่ของฉัน' }).waitFor()
  await toast.waitFor({ state: 'detached' })
})

test('small gaps: a long Dice History leaves จบเทิร์น free at any phone height', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const table = await sheetTable(browser, 'History height', { ...phoneSeat, reducedMotion: 'reduce' })
  const { dm, mira, command, state, sceneId, actorId } = table
  const galen = await actorId('Galen')
  await mira.getByRole('button', exact('ปิด ชีตตัวละคร')).tap()
  await command(dm, { type: 'combat', sceneId, participants: [await actorId('Galen'), await actorId('Ghoul')] })
  await turnTo(table, 'Galen')
  for (let i = 0; i < 12; i++) await command(mira, { type: 'roll', formula: '1d20' })
  const end = mira.locator('.turn-banner-end')
  await end.waitFor()
  await mira.getByRole('button', exact('ย่อ Action Bar')).tap()
  await mira.locator('.dice-bar').getByRole('button', exact('เปิดเมนูลูกเต๋า')).tap()
  const menu = mira.getByRole('dialog', exact('เมนูลูกเต๋า'))
  await menu.getByRole('tab', exact('ประวัติ')).tap()
  await menu.locator('.rolls li').nth(11).waitFor()
  for (const [width, height] of [[390, 844], [375, 667], [360, 560], [320, 480], [844, 390], [667, 375]]) {
    await mira.setViewportSize({ width, height })
    await mira.waitForTimeout(300)
    const seen = await mira.evaluate(() => {
      const box = (selector: string) => { const r = document.querySelector(selector)!.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) } }
      return { banner: box('.turn-banner'), menu: box('.dice-menu'), row: box('.dice-row') }
    })
    const at = width + 'x' + height + ' ' + JSON.stringify(seen)
    // Two whole rows can be read without scrolling the menu.
    assert.equal(await menu.evaluate(element => {
      const rows = [...element.querySelectorAll('.rolls li')].slice(0, 2).map(row => row.getBoundingClientRect())
      const list = element.querySelector('.rolls')!.getBoundingClientRect(), box = element.getBoundingClientRect()
      return element.scrollTop === 0 && rows.length === 2 && rows.every(row => row.height >= 50 && row.top >= list.top - 1 && row.bottom <= Math.min(list.bottom, box.bottom, innerHeight) + 1)
    }), true, at)
    // End Turn is free beside the history, or one tap on its close button away where there is no room for both.
    const close = menu.getByRole('button', exact('ปิดเมนูลูกเต๋า'))
    if (await close.count()) {
      assert.equal(await close.evaluate(onTop), true, at)
      await close.tap()
      await menu.waitFor({ state: 'detached' })
      assert.equal(await end.evaluate(onTop), true, at)
      await mira.locator('.dice-bar').getByRole('button', exact('เปิดเมนูลูกเต๋า')).tap()
      await menu.locator('.rolls li').nth(1).waitFor()
    } else assert.equal(await end.evaluate(onTop), true, at)
  }
  await mira.setViewportSize({ width: 390, height: 844 })
  await mira.locator('.dice-bar').getByRole('button', exact('ย่อเมนูลูกเต๋า')).tap()
  // A picked token's ring has no room beside the history, so it may not land on the button either.
  // Below the turn banner, which hides its first square on a phone.
  const mine = (await state()).scenes[0].tokens.find(token => token.actorId === galen)!
  await command(dm, { type: 'move', sceneId, tokenId: mine.id, x: 5, y: 7 })
  await mira.waitForTimeout(500)
  const at = await squareAt(mira, 5, 7)
  await mira.touchscreen.tap(at.x, at.y)
  await mira.locator('.action-wheel').waitFor()
  await mira.locator('.dice-bar').getByRole('button', exact('เปิดเมนูลูกเต๋า')).tap()
  await menu.locator('.rolls li').nth(11).waitFor()
  assert.equal(await mira.locator('.action-wheel').isVisible(), false)
  assert.equal(await end.evaluate(onTop), true)
})

test('small gaps: on a phone the dice menu opens with the Action Bar open, at any size', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const table = await sheetTable(browser, 'Dice reach', { ...phoneSeat, reducedMotion: 'reduce' })
  const { dm, mira, command, sceneId, actorId } = table
  await mira.getByRole('button', exact('ปิด ชีตตัวละคร')).tap()
  await command(dm, { type: 'combat', sceneId, participants: [await actorId('Galen'), await actorId('Ghoul')] })
  await turnTo(table, 'Galen')
  const bar = mira.getByRole('region', exact('Action Bar ของ Galen'))
  await bar.getByRole('button', exact('ย่อ Action Bar')).waitFor()
  const dice = mira.locator('.dice-bar'), menu = mira.getByRole('dialog', exact('เมนูลูกเต๋า'))
  for (const [width, height] of [[390, 844], [320, 480], [667, 375]]) {
    await mira.setViewportSize({ width, height })
    const open = dice.getByRole('button', exact('เปิดเมนูลูกเต๋า'))
    await mira.waitForTimeout(300)
    assert.equal(await open.evaluate(onTop), true, width + 'x' + height)
    await open.tap()
    await menu.getByRole('tab', exact('ลูกเต๋า')).tap()
    await menu.getByLabel('สูตรเต๋า').waitFor()
    await dice.getByRole('button', exact('ย่อเมนูลูกเต๋า')).tap()
    await menu.waitFor({ state: 'detached' })
    // The bar is as it was.
    await bar.getByRole('button', exact('ย่อ Action Bar')).waitFor()
    // The last action scrolls clear of the dice.
    if (width <= 640) {
      const last = bar.getByRole('button', exact('สร้าง Action'))
      await last.scrollIntoViewIfNeeded()
      assert.equal(await last.evaluate(onTop), true, width + 'x' + height)
    }
  }
})

test('small gaps: a half-typed Custom Action stays with its character when the turn moves on; the bar follows once it closes', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const table = await sheetTable(browser, 'Draft action', phoneSeat)
  const { dm, mira, command, state, sceneId, actorId } = table
  await mira.getByRole('button', exact('ปิด ชีตตัวละคร')).tap()
  await command(dm, { type: 'combat', sceneId, participants: [await actorId('Galen'), await actorId('Owl')] })
  await turnTo(table, 'Galen')
  await mira.getByRole('region', exact('Action Bar ของ Galen')).getByRole('button', exact('สร้าง Action')).tap()
  const form = mira.getByRole('dialog', { name: /Action/ })
  await form.getByLabel('ชื่อ', { exact: true }).fill('Smoke Bomb')
  await turnTo(table, 'Owl')
  await mira.locator('.turn-banner').getByText(/Owl/).first().waitFor()
  assert.equal(await form.getByLabel('ชื่อ', { exact: true }).inputValue(), 'Smoke Bomb')
  await form.getByRole('button', exact('บันทึก')).tap()
  // The bar moves on, opened in full, and the action went to the character it was written for.
  await mira.getByRole('region', exact('Action Bar ของ Owl')).getByRole('button', exact('ย่อ Action Bar')).waitFor()
  await mira.waitForFunction(() => !document.querySelector('.scrim'))
  const customs = async (name: string) => (await state()).actors.find(actor => actor.name === name)!.customActions?.map(action => action.name) ?? []
  for (let i = 0; i < 20 && !(await customs('Galen')).length; i++) await mira.waitForTimeout(100)
  assert.deepEqual([await customs('Galen'), await customs('Owl')], [['Smoke Bomb'], []])
})

test('small gaps: on a phone a dialog from the sheet covers the resize handles of the picked token', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const { mira, sheet } = await sheetTable(browser, 'Dialog layers', phoneSeat)
  await mira.getByRole('button', exact('ย่อ ชีตตัวละคร')).tap()
  const at = await squareAt(mira, 2, 3)
  await mira.touchscreen.tap(at.x, at.y)
  const handles = mira.locator('.transform-handle, .transform-rotate')
  await handles.first().waitFor()
  assert.ok((await handles.evaluateAll((all, test) => all.map(new Function('return ' + test)() as (e: Element) => boolean), onTop.toString())).some(Boolean), 'the handles can be reached on the board')
  await mira.locator('.sheet-tab').tap()
  await sheet.getByRole('button', exact('อัปเดตจาก PDF')).tap()
  await mira.getByRole('dialog', { name: 'อัปเดตจาก PDF · Galen' }).waitFor()
  assert.ok(await handles.count())
  const dock = mira.locator('.hud-dock')
  assert.deepEqual(await dock.evaluate(element => getComputedStyle(element).zIndex), '60', 'the panel that holds the dialog is over everything on the board')
  assert.ok((await handles.evaluateAll((all, test) => all.map(new Function('return ' + test)() as (e: Element) => boolean), onTop.toString())).every(top => !top), 'the dialog covers them')
})

test('small gaps: a phone held sideways plays a turn by taps: dice menu, history, Action Bar, new Action, End Turn', { timeout: 90000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  for (const [width, height] of [[667, 375], [844, 390]]) {
    const table = await sheetTable(browser, 'Sideways ' + width, { ...phoneSeat, viewport: { width, height }, reducedMotion: 'reduce' })
    const { dm, mira, sheet, command, state, sceneId, actorId } = table
    const galen = await actorId('Galen')
    await mira.getByRole('button', exact('ปิด ชีตตัวละคร')).tap()
    // A wide screen goes back to the list of sheets.
    const list = mira.getByRole('button', exact('ปิด ชีตในห้อง'))
    if (await list.count()) await list.tap()
    await command(dm, { type: 'combat', sceneId, participants: [galen, await actorId('Ghoul')] })
    await turnTo(table, 'Ghoul')
    for (let i = 0; i < 3; i++) await command(mira, { type: 'roll', formula: '1d20' })
    // Its token is picked by a tap below the turn order, whoever's turn came first.
    const token = (await state()).scenes[0].tokens.find(item => item.actorId === galen)!
    await command(dm, { type: 'move', sceneId, tokenId: token.id, x: 7, y: 3 })
    await mira.waitForTimeout(500)
    const ring = mira.locator('.action-wheel')
    if (await ring.count()) {
      await mira.keyboard.press('Escape')
      await ring.waitFor({ state: 'detached' })
    }
    const at = await squareAt(mira, 7, 3)
    await mira.touchscreen.tap(at.x, at.y)
    await ring.waitFor()
    // The token and round labels stand under the board tools, not on them, and every tool is on the screen.
    for (const name of ['ซูมออก', 'พอดีกระดาน', 'ซูมเข้า', 'คำสั่งกระดาน'])
      assert.ok(await mira.getByRole('button', exact(name)).evaluate(onTop), name + ' can be tapped at ' + width)
    assert.ok(await mira.locator('.main-token-control').evaluate(onTop), 'and so can the token label')
    await mira.getByRole('button', exact('ซูมออก')).tap()
    await mira.getByRole('button', exact('ซูมเข้า')).tap()
    const dice = mira.locator('.dice-bar'), menu = mira.getByRole('dialog', exact('เมนูลูกเต๋า'))
    const history = async () => {
      await dice.getByRole('button', exact('เปิดเมนูลูกเต๋า')).tap()
      await menu.getByRole('tab', exact('ลูกเต๋า')).tap()
      await menu.getByRole('tab', exact('ประวัติ')).tap()
      await menu.locator('.rolls li').nth(1).waitFor()
      const close = menu.getByRole('button', exact('ปิดเมนูลูกเต๋า'))
      await (await close.count() ? close : dice.getByRole('button', exact('ย่อเมนูลูกเต๋า'))).tap()
      await menu.waitFor({ state: 'detached' })
    }
    await history()
    await ring.waitFor()
    await turnTo(table, 'Galen')
    await mira.locator('.turn-banner-end').waitFor()
    await history()
    assert.equal(await mira.locator('.hud-dock').isVisible(), false, 'the tap that opened the ring did not go on to its เปิดชีต')
    // The bar is on the creature whose turn it is, and waits folded.
    const bar = mira.getByRole('region', exact('Action Bar ของ Galen'))
    await bar.getByRole('button', exact('เปิด Action Bar')).tap()
    await bar.getByRole('button', exact('สร้าง Action')).tap()
    await mira.getByRole('dialog', { name: /Action/ }).getByRole('button', exact('ยกเลิก')).tap()
    await bar.getByRole('button', exact('ย่อ Action Bar')).tap()
    // The sheet stands beside End Turn; tucked away, its tab is clear of it too.
    const end = mira.locator('.turn-banner-end')
    await openPanel(mira, 'ชีตในห้อง')
    await mira.locator('.actor-item').getByRole('button', exact('Galen')).tap()
    await sheet.waitFor()
    assert.ok(await end.evaluate(onTop), 'End Turn is free beside the open sheet')
    await mira.getByRole('button', exact('ย่อ ชีตตัวละคร')).tap()
    await mira.locator('.sheet-tab').waitFor()
    assert.ok(await end.evaluate(onTop), 'and beside its tab')
    await mira.locator('.sheet-tab').tap()
    await mira.locator('.hud-dock').waitFor()
    await end.tap()
    await mira.locator('.turn-banner').waitFor({ state: 'detached' })
    const fight = (await state()).scenes.find(scene => scene.id === sceneId)!.combat!
    assert.notEqual(fight.order[fight.turn].actorId, galen)
    await mira.close()
    await dm.close()
  }
})

/** A panel in a window of its own, over the board. */
const panelWindow = (page: Page, title: string) => page.locator('.hud-window').and(page.getByRole('region', exact(title)))
const detachPanel = async (page: Page, title: string) => {
  await page.getByRole('button', exact('แยก ' + title + ' เป็นหน้าต่างลอย')).click()
  await panelWindow(page, title).waitFor()
}
const boxOf = async (page: Page, title: string) => (await panelWindow(page, title).boundingBox())!

test('floating panels: a panel detaches, follows the pointer, resizes, comes to the front and survives a reload with its text and scroll', { timeout: 120000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const { mira, sheet, state, url } = await sheetTable(browser, 'Floating panels', { viewport: { width: 1366, height: 768 } })
  const sheetTitle = 'ชีตตัวละคร', logTitle = 'บันทึกการผจญภัย'
  const drag = async (from: { x: number; y: number }, dx: number, dy: number) => {
    await mira.mouse.move(from.x, from.y); await mira.mouse.down(); await mira.mouse.move(from.x + dx, from.y + dy, { steps: 5 }); await mira.mouse.up()
  }

  // The sheet: same tab, same scroll, still the same element.
  await sheet.getByRole('tab', exact('ภาพรวม')).click()
  const body = mira.locator('.hud-dock-body').filter({ has: sheet })
  await body.evaluate(element => { element.scrollTop = 150; (element as HTMLElement).dataset.same = 'yes' })
  await detachPanel(mira, sheetTitle)
  assert.equal(await mira.locator('.hud-dock').isVisible(), false, 'the dock is empty')
  assert.deepEqual([await body.evaluate(element => element.scrollTop), await body.getAttribute('data-same')], [150, 'yes'])

  // Moving: under the pointer in mid-drag, with no easing to catch up.
  const start = await boxOf(mira, sheetTitle)
  const grab = { x: start.x + 180, y: start.y + 20 }
  await mira.mouse.move(grab.x, grab.y); await mira.mouse.down(); await mira.mouse.move(grab.x - 300, grab.y - 8)
  const during = await panelWindow(mira, sheetTitle).evaluate(element => { const box = element.getBoundingClientRect(); return { x: box.x, y: box.y } })
  assert.deepEqual([Math.round(during.x - start.x), Math.round(during.y - start.y)], [-300, -8], 'under the pointer')
  await mira.mouse.up()
  const moved = await boxOf(mira, sheetTitle)
  assert.equal(Math.round(moved.x), Math.round(during.x))

  // Resizing from both corners; the other side stays.
  await drag({ x: moved.x + moved.width - 6, y: moved.y + moved.height - 6 }, 60, -120)
  const smaller = await boxOf(mira, sheetTitle)
  assert.deepEqual([smaller.width - moved.width, smaller.height - moved.height, smaller.x].map(Math.round), [60, -120, Math.round(moved.x)])
  await drag({ x: smaller.x + 6, y: smaller.y + smaller.height - 6 }, 40, 0)
  const narrower = await boxOf(mira, sheetTitle)
  assert.deepEqual([narrower.width - smaller.width, narrower.x + narrower.width].map(Math.round), [-40, Math.round(smaller.x + smaller.width)])

  // The log next to it, with a half-typed line, over part of the sheet. The last one clicked is in front.
  await openPanel(mira, logTitle)
  await mira.getByLabel('ข้อความถึงโต๊ะ').fill('ยังพิมพ์ไม่')
  await detachPanel(mira, logTitle)
  const log = await boxOf(mira, logTitle)
  await drag({ x: log.x + 150, y: log.y + 20 }, narrower.x + 200 - log.x, narrower.y + 60 - log.y)
  const front = () => mira.locator('.hud-window[data-front]').getAttribute('aria-label')
  assert.equal(await front(), logTitle)
  const over = await boxOf(mira, logTitle)
  const topAt = (x: number, y: number) => mira.evaluate(at => document.elementFromPoint(at.x, at.y)?.closest('.hud-window')?.getAttribute('aria-label'), { x, y })
  assert.equal(await topAt(over.x + 60, over.y + 120), logTitle)
  await mira.mouse.click(narrower.x + 100, narrower.y + 20)
  assert.deepEqual([await front(), await topAt(over.x + 60, over.y + 120)], [sheetTitle, sheetTitle])
  assert.equal(await mira.getByLabel('ข้อความถึงโต๊ะ').inputValue(), 'ยังพิมพ์ไม่')

  // The board beside the windows still takes clicks and drags.
  await mira.mouse.click(narrower.x + 100, narrower.y + 20)
  const sheetAt = await boxOf(mira, sheetTitle)
  await drag({ x: sheetAt.x + 180, y: sheetAt.y + 20 }, 900, 0)
  const logAt = await boxOf(mira, logTitle)
  await drag({ x: logAt.x + 150, y: logAt.y + 20 }, 700, 100)
  const owl = await squareAt(mira, 8, 3), to = await squareAt(mira, 5, 4)
  await drag(owl, to.x - owl.x, to.y - owl.y)
  for (let tries = 0; ; tries++) {
    const now = await state()
    const token = now.scenes[0].tokens.find(item => item.actorId === now.actors.find(actor => actor.name === 'Owl')!.id)!
    if (token.x === 5 && token.y === 4) break
    assert.ok(tries < 50, 'the token moved'); await mira.waitForTimeout(100)
  }

  // A smaller browser pulls the windows back whole; a bigger one lets them return.
  const wide = await boxOf(mira, sheetTitle)
  await mira.setViewportSize({ width: 900, height: 560 })
  for (const title of [sheetTitle, logTitle]) {
    await mira.waitForFunction(name => { const box = [...document.querySelectorAll('.hud-window')].find(item => item.getAttribute('aria-label') === name)!.getBoundingClientRect(); return box.right <= innerWidth && box.bottom <= innerHeight }, title)
    const box = await boxOf(mira, title)
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 900 && box.y + box.height <= 560, JSON.stringify(box))
  }
  // Too small for windows: today's dock, without the button, and nothing typed is lost.
  await mira.setViewportSize({ width: 700, height: 760 })
  await mira.locator('.hud-window').first().waitFor({ state: 'detached' })
  assert.equal(await mira.getByRole('button', { name: /เป็นหน้าต่างลอย$/ }).count(), 0)
  await mira.setViewportSize({ width: 1366, height: 768 })
  await panelWindow(mira, logTitle).waitFor()
  assert.deepEqual(await boxOf(mira, sheetTitle), wide)
  assert.equal(await mira.getByLabel('ข้อความถึงโต๊ะ').inputValue(), 'ยังพิมพ์ไม่')

  // A reload keeps both, in place, with the sheet's scroll.
  await body.evaluate(element => { element.scrollTop = 120 })
  await mira.waitForFunction(() => Object.values(JSON.parse(localStorage.getItem('beholder.sheets') ?? '{}') as Record<string, { top: number }>)[0]?.top === 120)
  await mira.reload()
  await sheet.waitFor()
  assert.deepEqual(await boxOf(mira, sheetTitle), wide)
  await panelWindow(mira, logTitle).waitFor()
  assert.equal(await body.evaluate(element => element.scrollTop), 120)

  // Back in the dock with its draft; then storage is cleared and everything is docked.
  await mira.getByLabel('ข้อความถึงโต๊ะ').fill('ร่างใหม่')
  await mira.getByRole('button', exact('เก็บ ' + logTitle + ' กลับเข้าแผงด้านขวา')).click()
  await mira.locator('.hud-dock').locator('.adventure-log').waitFor()
  assert.equal(await mira.getByLabel('ข้อความถึงโต๊ะ').inputValue(), 'ร่างใหม่')
  await mira.evaluate(() => localStorage.setItem('beholder.windows', '{broken'))
  await mira.goto(url)
  await mira.locator('.hud-dock').getByRole('article', { name: 'ชีต Galen' }).waitFor()
  assert.equal(await mira.locator('.hud-window').count(), 0)
})

test('floating panels: two sheets side by side; dialogs, the turn order and dice stay above; Escape, × and a lost sheet close windows', { timeout: 120000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const { dm, mira, sheet, state, command, sceneId, actorId } = await sheetTable(browser, 'Floating sheets', { viewport: { width: 1366, height: 768 } })
  const own = 'ชีตตัวละคร', second = 'ชีตที่เปิดเพิ่ม'
  const openSheet = async (name: string) => { await openPanel(mira, 'ชีตในห้อง'); await mira.locator('.actor-item').getByRole('button', exact(name)).click(); await mira.getByRole('article', { name: 'ชีต ' + name }).waitFor() }
  const names = () => mira.locator('.hud-window .sheet-view').evaluateAll(all => all.map(item => item.getAttribute('aria-label')).sort())
  await detachPanel(mira, own)
  await openSheet('Owl')
  await detachPanel(mira, second)
  assert.deepEqual(await names(), ['ชีต Galen', 'ชีต Owl'])
  const owl = await boxOf(mira, second)
  await mira.mouse.move(owl.x + 150, owl.y + 20); await mira.mouse.down(); await mira.mouse.move(400, 90, { steps: 4 }); await mira.mouse.up()
  await mira.reload(); await sheet.waitFor()
  await mira.getByRole('article', { name: 'ชีต Owl' }).waitFor()
  assert.deepEqual(await names(), ['ชีต Galen', 'ชีต Owl'])

  // A fight starts: the turn order lies over the windows, and a title bar under it moves out, buttons and all.
  await command(dm, { type: 'combat', sceneId, participants: [await actorId('Galen'), await actorId('Ghoul')] })
  await mira.locator('.initiative-entry').first().waitFor()
  await mira.waitForTimeout(300)
  const free = (name: string) => mira.getByRole('button', exact(name)).evaluate(button => {
    const box = button.getBoundingClientRect()
    return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
  })
  await mira.locator('.hud-window').filter({ has: mira.getByRole('article', { name: 'ชีต Owl' }) }).locator('h2').first().click()
  assert.equal(await free('ปิด ' + second), true)
  const bar = (await mira.locator('.initiative-bar').boundingBox())!
  const top = (x: number, y: number, selector: string) => mira.evaluate(at => Boolean(document.elementFromPoint(at.x, at.y)?.closest(at.selector)), { x, y, selector })
  assert.ok(await top(bar.x + bar.width / 2, bar.y + bar.height / 2, '.initiative-bar'))

  // A panel opened in the dock is not hidden by a window standing there; a click on the window brings that one up.
  const spot = await boxOf(mira, second)
  await mira.mouse.move(spot.x + 150, spot.y + 20); await mira.mouse.down(); await mira.mouse.move(1000, spot.y + 60, { steps: 4 }); await mira.mouse.up()
  await openPanel(mira, 'เอกสาร')
  const dock = (await mira.locator('.hud-dock').boundingBox())!, there = await boxOf(mira, second)
  const shared = { x: Math.max(dock.x, there.x) + 60, y: Math.max(dock.y, there.y) + 60 }
  assert.ok(await top(shared.x, shared.y, '.hud-dock'))
  await mira.mouse.click(there.x + 20, there.y + there.height - 60)
  assert.ok(await top(shared.x, shared.y, '.hud-window'))
  await mira.getByRole('button', exact('ปิด เอกสาร')).evaluate(button => (button as HTMLElement).click())

  // The dice bar over a window that covers the bottom of the board.
  const at = await boxOf(mira, second)
  await mira.mouse.move(at.x + 150, at.y + 20); await mira.mouse.down(); await mira.mouse.move(at.x + 250, 700, { steps: 4 }); await mira.mouse.up()
  const dice = (await mira.locator('.dice-bar').boundingBox())!
  assert.ok(await top(dice.x + dice.width / 2, dice.y + dice.height / 2, '.dice-bar'))

  // A dialog opened from a window covers the page, windows included.
  await mira.getByRole('article', { name: 'ชีต Owl' }).getByRole('button', exact('อัปเดตจาก PDF')).click()
  await mira.locator('.scrim').first().waitFor()
  for (const [x, y] of [[20, 400], [1340, 400], [700, 30]]) assert.ok(await top(x, y, '.scrim'), 'the dialog covers ' + x + ',' + y)
  await mira.keyboard.press('Escape')
  await mira.locator('.scrim').first().waitFor({ state: 'detached' })
  assert.deepEqual(await names(), ['ชีต Galen', 'ชีต Owl'], 'that Escape was the dialog\'s')

  // Escape: the front window first, the kept own sheet last. × closes one, and the other stays where it stands.
  await openPanel(mira, 'บันทึกการผจญภัย')
  await mira.keyboard.press('Escape')
  await mira.locator('.hud-dock').waitFor({ state: 'hidden' })
  assert.equal((await names()).length, 2)
  const before = await boxOf(mira, second)
  await mira.getByRole('button', exact('ปิด ' + own)).click()
  await sheet.waitFor({ state: 'detached' })
  assert.deepEqual(await names(), ['ชีต Owl'])
  assert.deepEqual(await boxOf(mira, own), before, 'the other sheet did not move')
  await mira.keyboard.press('Escape')
  await mira.locator('.hud-window').waitFor({ state: 'detached' })

  // A sheet its viewer may no longer see closes.
  await command(mira, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Wolf' }, x: 4, y: 6 })
  await openSheet('Wolf')
  if (await mira.locator('.hud-window').count() === 0) await detachPanel(mira, own)
  const now = await state()
  const wolf = now.scenes[0].tokens.find(item => item.actorId === now.actors.find(actor => actor.name === 'Wolf')!.id)!
  await command(dm, { type: 'removeToken', sceneId, tokenId: wolf.id })
  await mira.locator('.hud-window').waitFor({ state: 'detached' })
})

test('floating panels: the rail brings a covered window to the front, and closes it only when it is already there', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const { mira } = await sheetTable(browser, 'Covered window', { viewport: { width: 1366, height: 768 } })
  const title = 'บันทึกการผจญภัย', log = panelWindow(mira, title)
  await openPanel(mira, title)
  await detachPanel(mira, title)
  const drag = async (x: number, y: number, toX: number, toY: number) => {
    await mira.mouse.move(x, y); await mira.mouse.down(); await mira.mouse.move(toX, toY, { steps: 5 }); await mira.mouse.up()
  }
  // Small, and wholly under the dock.
  let at = await boxOf(mira, title)
  await drag(at.x + at.width - 6, at.y + at.height - 6, at.x + 280, at.y + 160)
  await openPanel(mira, 'เอกสาร')
  const dock = (await mira.locator('.hud-dock').boundingBox())!
  at = await boxOf(mira, title)
  await drag(at.x + 100, at.y + 20, dock.x + 120, dock.y + 40)
  await mira.locator('.hud-dock').getByRole('heading', exact('เอกสาร')).first().click()
  assert.equal(await log.evaluate(onTop), false, 'the dock hides the window')

  const rail = mira.getByRole('navigation', { name: 'ระบบในห้อง' }).getByRole('button', exact(title))
  await rail.click()
  assert.ok(await log.evaluate(onTop), 'the first press brings it up')
  await rail.click()
  assert.equal(await log.count(), 0, 'the second closes it')
  await rail.click()
  assert.ok(await log.evaluate(onTop), 'opened again, it is on top')
})

test('an attack is two clicks, a habitual Enter keeps the turn, and the DM settles a Fireball on five goblins in two', { timeout: 120000 }, async t => {
  const browser = await chromium.launch(process.env.BEHOLDER_BROWSER ? { executablePath: process.env.BEHOLDER_BROWSER } : { channel: 'msedge' })
  t.after(() => browser.close())
  const { dm, mira, state, command, url, sceneId, galen, ghoul } = await duelTable(browser, 'Fewer clicks', false)
  const spell = (slug: string) => 'srd-5.2.1:spell:' + slug
  await command(mira, { type: 'sheet', actorId: galen.id, sheet: { ...blankSheet(), name: 'Galen', classLevel: 'Wizard 5', hp: 40, maxHp: 44, ac: 17, attack: 60, damage: '1d8+50',
    spellDC: 40, spellAttack: 60, slots: 'L3 2/2', spellbook: [{ id: spell('fireball'), prepared: true }] } })
  for (const [x, y] of [[13, 6], [14, 6], [13, 7], [14, 7], [13, 8]])
    await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Goblin ' + x + y, hp: 300, maxHp: 300 }, x, y })
  for (const page of [dm, mira]) {
    await page.goto(url)
    await page.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  }
  const turn = async () => { const fight = (await state()).scenes[0].combat!; return fight.round + ':' + fight.turn }
  const before = await turn()
  const bar = mira.getByRole('region', exact('Action Bar ของ Galen'))

  // Fireball: its only slot needs no panel. Then two clicks settle five saves and five hits.
  await bar.getByRole('button', exact('Fireball')).click()
  await mira.getByText(/ลากเพื่อวาง Fireball/).waitFor()
  const from = await squareAt(mira, 13, 7)
  await mira.mouse.move(from.x, from.y)
  await mira.mouse.down()
  await mira.mouse.move(from.x + 48, from.y, { steps: 5 })
  await mira.mouse.up()
  const queue = dm.getByRole('region', { name: 'ผลรอจัดการ' })
  const shot = async (page: Page, name: string) => { if (process.env.BEHOLDER_SHOTS) await page.screenshot({ path: process.env.BEHOLDER_SHOTS + '/' + name + '.png' }) }
  const goblins = async () => (await state()).actors.filter(actor => actor.name.startsWith('Goblin'))
  await queue.getByRole('button', { name: /^ทอยเซฟมอนสเตอร์ทั้งหมด/ }).waitFor()
  const asked = (await state()).combatQueue!.length
  assert.equal(asked, 5, 'every goblin is asked')
  await shot(dm, 'dm-saves')
  await queue.getByRole('button', exact('ทอยเซฟมอนสเตอร์ทั้งหมด (' + asked + ')')).click()
  const all = queue.getByRole('button', exact('หัก HP ทั้งหมด (' + asked + ')'))
  // Five saves and five hits share two throws: the DM waits seconds, not one throw per goblin.
  await all.waitFor({ timeout: 10000 })
  assert.ok((await goblins()).every(actor => actor.hp === 300), 'nothing is taken before the DM says so')
  await shot(dm, 'dm-damage')
  await dm.setViewportSize({ width: 390, height: 844 })
  await dm.waitForTimeout(400)
  await shot(dm, 'dm-damage-phone')
  await dm.setViewportSize({ width: 1280, height: 800 })
  await all.click()
  await queue.waitFor({ state: 'detached', timeout: 15000 })
  assert.ok((await goblins()).every(actor => actor.hp < 300))

  // The attack: the button, then the Ghoul. Enter right after, as when it had to be confirmed, does not end the turn.
  await mira.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 20000 })
  await bar.getByRole('button', { name: /Attack/ }).first().click()
  await mira.getByRole('region', exact('เลือกเป้า · Attack')).waitFor()
  await shot(mira, 'player-aim')
  // Pressing on the Ghoul and dragging moves the map: only a click in place attacks.
  const camera = () => mira.locator(boardCanvas).getAttribute('data-camera')
  const start = await camera(), rolled = (await state()).rolls.length
  let at = await squareAt(mira, 7, 7)
  await mira.mouse.move(at.x, at.y)
  await mira.mouse.down()
  await mira.mouse.move(at.x - 60, at.y - 30, { steps: 5 })
  await mira.mouse.up()
  await mira.waitForTimeout(500)
  assert.notEqual(await camera(), start, 'the drag panned')
  assert.equal((await state()).rolls.length, rolled, 'and attacked nobody')
  await mira.getByRole('region', exact('เลือกเป้า · Attack')).waitFor()
  await mira.keyboard.press('Escape')
  await mira.getByRole('button', exact('พอดีกระดาน')).click()
  await bar.getByRole('button', { name: /Attack/ }).first().click()
  const sent = useActionSent(mira)
  at = await squareAt(mira, 7, 7)
  await mira.mouse.click(at.x, at.y)
  await mira.keyboard.press('Enter')
  const body = (await sent).postDataJSON()
  assert.equal(body.actionId, 'weapon:main')
  assert.deepEqual(body.targetIds, [ghoul.id])
  assert.equal(await mira.getByRole('region', exact('เลือกเป้า · Attack')).count(), 0)
  await mira.waitForTimeout(500)
  assert.equal(await turn(), before, 'still the same turn')

  // From the token menu, a creature out of reach is asked about first.
  await mira.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 20000 })
  const count = (await state()).rolls.length
  at = await squareAt(mira, 13, 8)
  await mira.mouse.click(at.x, at.y, { button: 'right' })
  await mira.locator('.context-popover').getByRole('button', { name: /Attack/ }).first().click()
  const ask = mira.getByRole('region', exact('เลือกเป้า · Attack'))
  await ask.getByText(/อยู่นอกระยะ/).waitFor()
  await mira.waitForTimeout(300)
  assert.equal((await state()).rolls.length, count, 'nothing sent yet')
  await ask.getByRole('button', exact('ยืนยัน')).click()
  await ask.waitFor({ state: 'detached' })
})

test('the picture size question is readable on every screen: Cancel, the picked size and one-line sizes', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const dm = await seat(browser, { viewport: { width: 1280, height: 800 } })
  const room: Snapshot = await (await dm.request.post(base + '/api/rooms', { data: { name: 'Picture size', member: 'DM' } })).json()
  await dm.goto(base + '/room/' + room.id)
  await openPanel(dm, 'นำเสนอ')
  await dm.getByRole('button', exact('+ Cutscene')).click()
  const form = dm.getByRole('dialog', { name: 'Cutscene ใหม่' })
  await form.getByLabel('หัวข้อ').fill('ภาพ')
  const picture = await (await import('sharp')).default({ create: { width: 1600, height: 900, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 40 }, background: '#888' } }).png().toBuffer()
  await form.getByLabel('เพิ่มภาพสไลด์').setInputFiles([{ name: '1.png', mimeType: 'image/png', buffer: picture }])
  await form.getByRole('button', exact('สร้าง Cutscene')).click()
  const dialog = dm.getByRole('dialog', { name: 'เลือกความละเอียดภาพ' })
  await dialog.getByText(/≈/).first().waitFor()
  const cancel = dialog.getByRole('button', exact('ยกเลิก')), upload = dialog.getByRole('button', exact('อัปโหลด'))
  // Contrast of the text with the nearest painted colour behind it (gradients: their first colour).
  const contrast = (element: Element) => {
    const parse = (text: string) => (text.match(/rgba?\([^)]+\)/)?.[0].match(/[\d.]+/g) ?? []).map(Number)
    let behind: number[] = []
    for (let at: Element | null = element; at && !behind.length; at = at.parentElement) {
      const style = getComputedStyle(at)
      for (const found of [parse(style.backgroundImage), parse(style.backgroundColor)]) if (!behind.length && found.length && (found[3] ?? 1) > .6) behind = found
    }
    const light = (color: number[]) => { const [r, g, b] = color.map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b }
    const pair = [light(parse(getComputedStyle(element).color)), light(behind)].sort((a, b) => b - a)
    return (pair[0] + .05) / (pair[1] + .05)
  }
  for (const [width, height] of [[1280, 800], [844, 390], [390, 844]]) {
    await dm.setViewportSize({ width, height })
    const at = ' at ' + width
    await dm.mouse.move(1, 1)
    await dialog.getByRole('radio').first().check()
    await dm.waitForTimeout(300)
    if (process.env.BEHOLDER_SHOTS) await dm.screenshot({ path: process.env.BEHOLDER_SHOTS + '/size-' + width + '.png' })
    assert.ok(await cancel.evaluate(contrast) >= 4.5, 'Cancel reads' + at)
    assert.ok(await upload.evaluate(contrast) >= 4.5, 'Upload reads' + at)
    await cancel.scrollIntoViewIfNeeded()
    await cancel.hover()
    await dm.waitForTimeout(200)
    assert.ok(await cancel.evaluate(contrast) >= 4.5, 'and under the pointer' + at)
    if (process.env.BEHOLDER_SHOTS) await dm.screenshot({ path: process.env.BEHOLDER_SHOTS + '/size-hover-' + width + '.png' })
    const rows = await dialog.locator('.image-scale-option').evaluateAll(list => list.map(row => {
      const size = row.querySelector('span')!, style = getComputedStyle(row)
      const range = document.createRange(); range.selectNodeContents(size)
      return { lines: new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size, mark: style.boxShadow + style.backgroundColor, checked: row.querySelector('input')!.checked, radio: row.querySelector('input')!.getBoundingClientRect().width }
    }))
    assert.deepEqual(rows.map(row => row.lines), [1, 1, 1, 1], 'sizes on one line' + at)
    assert.ok(rows[0].checked && rows[0].radio >= 10 && rows.slice(1).every(row => !row.checked && row.mark !== rows[0].mark), 'the picked size stands out' + at)
  }
  await cancel.click()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await form.isVisible(), true)
})

/** Every total and vital on this screen, frame by frame: what the turn banner says of a downed character, with its times. */
async function watchBanner(page: Page) {
  await page.evaluate(() => {
    const list: [number, string][] = []
    Object.assign(window, { bannerChanges: list })
    const tick = () => {
      const pips = document.querySelector('.turn-banner .death-saves')?.getAttribute('aria-label') ?? 'none'
      const now = pips + ' | ' + (document.querySelector('.turn-banner-text')?.textContent ?? 'none') + ' | ' +
        (document.querySelector('.initiative-entry[aria-current=step] .bh-meter')?.getAttribute('aria-valuenow') ?? 'none')
      if (list.at(-1)?.[1] !== now) list.push([performance.now(), now])
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  return () => page.evaluate(() => (window as unknown as { bannerChanges: [number, string][] }).bannerChanges)
}

test('loop r2: a downed player gets the Death Save on their turn banner, and its result only after their dice', { timeout: 120000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  for (const [viewport, dice3d] of [[{ width: 1366, height: 768 }, true], [{ width: 390, height: 844 }, false]] as const) {
    const at = ' at ' + viewport.width
    const { dm, mira, state, command, url, sceneId, galen } = await duelTable(browser, 'Down' + at, false)
    await command(dm, { type: 'adjustHp', sceneId, actorId: galen.id, amount: 40, mode: 'damage' })
    if (!dice3d) await mira.addInitScript(() => localStorage.setItem('beholder.prefs', JSON.stringify({ ...JSON.parse(localStorage.getItem('beholder.prefs') ?? '{}'), dice3d: false })))
    await mira.setViewportSize(viewport)
    await mira.goto(url)
    await mira.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
    const banner = mira.locator('.turn-banner'), roll = banner.getByRole('button', exact('ทอย Death Save'))
    await banner.getByText('คุณล้มอยู่, Galen').waitFor({ timeout: 5000 })
    await mira.waitForTimeout(600)
    if (process.env.BEHOLDER_SHOTS) await mira.screenshot({ path: process.env.BEHOLDER_SHOTS + '/down-' + viewport.width + '.png' })
    assert.ok(await roll.evaluate(onTop), 'the Death Save can be pressed' + at)
    assert.ok((await roll.boundingBox())!.height >= 40, 'and is a big button' + at)
    assert.ok(await banner.locator('.turn-banner-end').evaluate(onTop), 'End Turn stays' + at)
    assert.equal(await banner.locator('.death-saves').getAttribute('aria-label'), 'Death Save · ผ่าน 0/3 · พลาด 0/3')
    // Beside an open sheet and on a phone held sideways too.
    if (dice3d) {
      const cut: string[] = []
      for (const docked of [false, true]) for (const [width, height] of [[1366, 768], [1024, 768], [844, 390], [667, 375]]) {
        // Loaded at that size: a sideways phone starts with its Action Bar and menu folded.
        await mira.setViewportSize({ width, height })
        await mira.reload()
        await roll.waitFor()
        if (docked) await openPanel(mira, 'ชีตในห้อง')
        await mira.waitForTimeout(600)
        const name = width + (docked ? ' docked' : '')
        if (process.env.BEHOLDER_SHOTS) await mira.screenshot({ path: process.env.BEHOLDER_SHOTS + '/down-fit-' + name.replace(' ', '-') + '.png' })
        for (const button of ['.turn-banner-save', '.turn-banner-end']) if (!await banner.locator(button).evaluate(onTop)) cut.push(button + ' ' + name)
        if (await banner.evaluate(element => { const box = element.getBoundingClientRect(); return [...element.querySelectorAll('button, .death-saves')].some(item => { const own = item.getBoundingClientRect(); return own.width > 0 && (own.right > box.right + 1 || own.left < box.left - 1) }) })) cut.push('spills ' + name)
      }
      assert.deepEqual(cut, [])
      await mira.setViewportSize(viewport)
      await mira.reload()
      await roll.waitFor()
      await mira.waitForTimeout(600)
    }
    const watch = await watchResults(mira), changes = await watchBanner(mira)
    await roll.click()
    await waitInPage(mira, async id => (await (await fetch('/api/rooms/' + id)).json()).rolls.length === 1, roomIdOf(url)!)
    const now = await state(), thrown = now.rolls[0], after = now.actors.find(actor => actor.id === galen.id)!
    assert.match(thrown.label, /Death save/)
    await mira.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 15000 })
    await mira.waitForTimeout(300)
    const done = (await watch.done(thrown.total))!, seen = await changes()
    const change = seen.find(([, text]) => text !== seen[0][1])
    t.diagnostic('rolled ' + thrown.total + at + ' ' + JSON.stringify({ done, seen }))
    assert.ok(done && change, 'the dice played and the banner followed' + at)
    assert.ok(change![0] >= done - 20, 'nothing told the result before the dice' + at)
    assert.ok(change![0] < done + 400, 'and it came right after them' + at)
    if (after.life === 'dying') {
      assert.equal(await banner.locator('.death-saves').getAttribute('aria-label'), 'Death Save · ผ่าน ' + after.successes + '/3 · พลาด ' + after.failures + '/3')
      assert.equal(await banner.getByRole('button', exact('ทอย Death Save แล้ว')).isDisabled(), true, 'once a turn' + at)
    } else await banner.getByText('ถึงเทิร์นของคุณ, Galen').waitFor()
    if (process.env.BEHOLDER_SHOTS) await mira.screenshot({ path: process.env.BEHOLDER_SHOTS + '/down-after-' + viewport.width + '.png' })
    // Up again: the banner is the usual one, with the Action chips back.
    await command(dm, { type: 'heal', actorId: galen.id, amount: 5 })
    await banner.getByText('ถึงเทิร์นของคุณ, Galen').waitFor()
    await banner.locator('.turn-chips').waitFor()
    await mira.close()
    await dm.close()
  }
})

test('loop r2: in a big fight the DM can press next and back turn at every desktop width', { timeout: 90000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const { dm, mira, state, command, url, sceneId, galen, ghoul } = await duelTable(browser, 'Big fight', false)
  await mira.close()
  for (let i = 0; i < 12; i++) await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: 'Skeleton ' + (i + 1), hp: 13, maxHp: 13 }, x: 1 + i, y: 1 })
  await command(dm, { type: 'end', sceneId })
  await command(dm, { type: 'combat', sceneId, participants: [galen.id, ghoul.id, ...(await state()).actors.filter(actor => actor.name.startsWith('Skeleton')).map(actor => actor.id)] })
  await dm.goto(url)
  await dm.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  const next = dm.getByRole('button', exact('ไปเทิร์นถัดไป')), back = dm.getByRole('button', exact('ย้อนเทิร์น'))
  const covered: string[] = []
  for (const docked of ['', ' combat panel', ' docked']) {
    await dm.setViewportSize({ width: 1366, height: 768 })
    if (docked === ' combat panel') await openPanel(dm, 'การต่อสู้')
    if (docked === ' docked') { await dm.getByRole('navigation', { name: 'ระบบในห้อง' }).getByRole('button', exact('การต่อสู้')).click(); await openPanel(dm, 'ชีตในห้อง') }
    for (const width of [1024, 1280, 1366, 1440, 1536, 1920]) {
      await dm.setViewportSize({ width, height: 768 })
      await dm.waitForTimeout(250)
      for (const [name, button] of [['next', next], ['back', back], ['tools', dm.locator('.board-tools button').first()], ['select', dm.locator('.board-tools button:not(.move-handle)').first()]] as const) if (!await button.evaluate(onTop)) covered.push(name + ' ' + width + docked)
      if (process.env.BEHOLDER_SHOTS) await dm.screenshot({ path: process.env.BEHOLDER_SHOTS + '/order-' + width + docked.replaceAll(' ', '-') + '.png', clip: { x: 0, y: 0, width, height: 260 } })
    }
  }
  assert.deepEqual(covered, [], 'nothing lies over the turn buttons, nor the bar over the board tools')
  // A short turn order stays in the middle of the board, over the squares it always covered.
  await dm.getByRole('button', { name: /^ปิด/ }).and(dm.locator('.hud-dock button')).first().click()
  await dm.setViewportSize({ width: 1366, height: 768 })
  await command(dm, { type: 'end', sceneId })
  await command(dm, { type: 'combat', sceneId, participants: [galen.id, ghoul.id] })
  await dm.waitForFunction(() => document.querySelectorAll('.initiative-entry').length === 2)
  await dm.waitForTimeout(250)
  assert.ok(await dm.locator('.initiative-bar').evaluate(element => { const box = element.getBoundingClientRect(); return Math.abs((box.left + box.right) / 2 - innerWidth / 2) < 2 }), 'centred when it fits')
  const turn = async () => (await state()).scenes[0].combat!.turn
  const before = await turn()
  await dm.setViewportSize({ width: 1366, height: 768 })
  await next.click()
  await waitInPage(dm, async ([id, was]) => (await (await fetch('/api/rooms/' + id)).json()).scenes[0].combat.turn !== was, [roomIdOf(url)!, before] as const)
})

test('loop r2: a press that did not get through says so and can be sent again, once; one that crossed another goes out by itself', { timeout: 90000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const { dm, mira, state, command, url, path, sceneId, galen } = await duelTable(browser, 'Lost presses', false)
  await mira.goto(url)
  await mira.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  const card = mira.locator('.action-result'), dodge = mira.getByRole('region', exact('Action Bar ของ Galen')).getByRole('button', { name: /Dodge/ }).first()
  const used = async () => (await state()).scenes[0].combat!.uses?.[galen.id]?.manualActions ?? 0
  const sends = path + '/commands'
  // 1. Someone else's change lands while the press is on its way: it still counts, once.
  await mira.route(sends, async route => { await command(dm, { type: 'roll', formula: '1d4' }); await route.continue() }, { times: 1 })
  await dodge.click()
  await card.getByText('ส่งแล้ว').waitFor()
  assert.equal(await used(), 1, 'a crossed press is sent again by itself')
  // 2. The turn moves on meanwhile: it is not sent into another turn, and the card says so.
  await card.getByRole('button', exact('ปิดการ์ดผล')).click()
  await mira.route(sends, async route => { await command(dm, { type: 'next', sceneId }); await route.continue() }, { times: 1 })
  await dodge.click()
  await card.getByText('Dodge ยังไม่ได้ทำ').waitFor()
  assert.equal(await card.getByText('ส่งแล้ว').count(), 0)
  assert.equal((await state()).scenes[0].combat!.uses?.[galen.id]?.reaction ?? false, false)
  assert.equal(await used(), 1, 'nothing was used')
  await command(dm, { type: 'previousTurn', sceneId })
  await card.getByRole('button', exact('ปิดการ์ดผล')).click()
  // 3. Offline: the card never says it was sent; one press sends it when the line is back.
  const before = await used()
  await mira.route(sends, route => route.abort())
  await dodge.click()
  await card.getByText('Dodge ยังไม่ได้รับคำตอบ').waitFor()
  await mira.waitForTimeout(400)
  if (process.env.BEHOLDER_SHOTS) await mira.screenshot({ path: process.env.BEHOLDER_SHOTS + '/lost.png' })
  assert.equal(await mira.locator('.toast').count(), 0, 'said once, on the card')
  assert.equal(await card.getByText('ส่งแล้ว').count(), 0)
  assert.equal(await mira.getByText('Failed to fetch').count(), 0, 'the message is in Thai')
  await mira.unroute(sends)
  await card.getByRole('button', exact('ส่งอีกครั้ง')).click()
  // The Action was spent already, so the answer is the card with its warning.
  const through = card.locator('.action-result-warn:not(.action-lost)')
  await through.waitFor()
  assert.equal(await card.locator('.action-lost').count(), 0)
  assert.equal(await used(), before + 1)
  await card.getByRole('button', exact('ปิดการ์ดผล')).click()
  // 4. The server did it but both answers were lost: sending again must not do it twice.
  // (Loop r3: the page would ask by itself whether it was done; here that gets no answer either.)
  await mira.route(path + '/drops?*', route => route.abort())
  await mira.route(sends, async route => { await route.fetch(); await route.abort() })
  await dodge.click()
  await card.getByText('Dodge ยังไม่ได้รับคำตอบ').waitFor()
  assert.equal(await used(), before + 2)
  await mira.unroute(sends)
  await command(dm, { type: 'roll', formula: '1d4' })
  await card.getByRole('button', exact('ส่งอีกครั้ง')).click()
  await through.waitFor()
  assert.equal(await used(), before + 2, 'the server answered from its receipt')
})

test('loop r3: an attack whose answer was lost is not made twice by pressing Attack again; a wanted extra attack is one press away', { timeout: 120000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const { mira, state, url, path } = await duelTable(browser, 'Lost answer', false)
  await mira.goto(url)
  await mira.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  const card = mira.locator('.action-result'), again = card.getByRole('button', exact('ใช้อีกครั้ง'))
  const attacks = async () => (await state()).rolls.filter(roll => roll.outcome).length
  const attack = async () => {
    await mira.getByRole('region', exact('Action Bar ของ Galen')).getByRole('button', { name: /Attack/ }).first().click()
    const at = await squareAt(mira, 7, 7)
    await mira.mouse.click(at.x, at.y)
  }
  const reached = async (count: number) => { for (let i = 0; i < 60 && await attacks() < count; i++) await mira.waitForTimeout(100); assert.equal(await attacks(), count) }
  const calm = () => mira.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 20000 })
  // The server does everything, and no answer gets back.
  const cut = async () => {
    await mira.route(path + '/commands', async route => { await route.fetch(); await route.abort() })
    await mira.route(path + '/drops?*', route => route.abort())
  }
  const mend = async () => { await mira.unroute(path + '/commands'); await mira.unroute(path + '/drops?*') }

  // 1. Pressed again on the bar before anything is known: the first attack's result, and nothing new.
  await cut()
  await attack()
  await card.getByText('Attack ยังไม่ได้รับคำตอบ').waitFor()
  await reached(1)
  // The line comes back, but the page has not asked yet: the press goes out first.
  await mira.unroute(path + '/commands')
  await attack()
  await mira.waitForTimeout(1500)
  assert.equal(await attacks(), 1, 'pressed again, not attacked again')
  await card.getByText('ครั้งนี้ยังไม่ได้ส่ง').waitFor()
  await calm()
  for (const [width, height] of [[390, 844], [1366, 768], [1280, 800]]) {
    await mira.setViewportSize({ width, height })
    await mira.waitForTimeout(400)
    if (process.env.BEHOLDER_SHOTS) await mira.screenshot({ path: process.env.BEHOLDER_SHOTS + '/lost-answer-' + width + '.png' })
    for (const button of [again, card.getByRole('button', exact('ปิดการ์ดผล'))]) assert.ok(await button.evaluate(onTop), 'the card\'s buttons can be pressed at ' + width)
  }
  await mira.waitForTimeout(500)
  assert.equal(await attacks(), 1, 'the second press did not attack again')
  const first = (await state()).rolls.find(roll => roll.outcome)!
  assert.equal(await card.locator('.action-result-total').first().textContent(), String(first.total), 'the card shows what the first one did')
  assert.equal(await card.locator('.action-lost').count(), 0)
  // 2. The extra attack was meant: one press sends it, once.
  await again.click()
  await reached(2)
  await calm()
  assert.equal(await again.count(), 0)
  // 3. With nothing lost, attack after attack goes out as always.
  await attack()
  await reached(3)
  await calm()
  // 4. The page asks by itself: the card turns into the result, and the next Attack is a new one.
  await cut()
  await attack()
  await card.getByText('Attack ยังไม่ได้รับคำตอบ').waitFor()
  await reached(4)
  await mend()
  await card.locator('.action-lost').waitFor({ state: 'detached', timeout: 10000 })
  await calm()
  assert.equal(await card.locator('.action-result-total').first().textContent(), String((await state()).rolls.filter(roll => roll.outcome)[3].total))
  await attack()
  await reached(5)
  await mira.waitForTimeout(500)
  assert.equal(await attacks(), 5)
})

test('loop r3: HP the DM takes from the queue drops at once where the dice are done, and never before a screen\'s own dice', { timeout: 180000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const { dm, mira, state, command, join, url, sceneId, galen, ghoul } = await duelTable(browser, 'Queue HP', false)
  const flat = await seat(browser, { viewport: { width: 1280, height: 800 } })
  await flat.addInitScript(() => localStorage.setItem('beholder.prefs', JSON.stringify({ ...JSON.parse(localStorage.getItem('beholder.prefs') ?? '{}'), dice3d: false })))
  await join(flat, 'Flat')
  const seats = { dm, mira, flat }
  const token = (await state()).scenes[0].tokens.find(item => item.actorId === ghoul.id)!.id
  const watch: Record<string, Awaited<ReturnType<typeof watchResults>>> = {}, vitals: Record<string, Awaited<ReturnType<typeof watchVitals>>> = {}
  for (const [name, page] of Object.entries(seats)) {
    await page.goto(url)
    await page.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
    watch[name] = await watchResults(page)
    vitals[name] = await watchVitals(page, token, 'Ghoul')
  }
  const calm = async () => { for (const page of Object.values(seats)) await page.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 20000 }) }
  const hit = async () => {
    for (let tries = 0; tries < 10; tries++) {
      await calm()
      for (const page of Object.values(seats)) await page.evaluate(() => { const marks = (window as unknown as { resultMarks: Record<string, number> }).resultMarks; for (const key of Object.keys(marks)) delete marks[key] })
      const before = (await state()).rolls.length
      await command(mira, { type: 'sheetRoll', rollType: 'attack', sceneId, actorId: galen.id, targetId: ghoul.id })
      const fresh = (await state()).rolls.slice(before)
      if (fresh.length === 2) return fresh[1]
    }
    throw new Error('no hit in 10 tries')
  }
  const drops = async (name: string) => (await vitals[name]()).board
  // 1. The dice rested long ago; the DM presses "หัก HP".
  await hit()
  await calm()
  const was = Object.fromEntries(await Promise.all(Object.keys(seats).map(async name => [name, (await drops(name)).length] as const)))
  const now = () => Promise.all(Object.values(seats).map(page => page.evaluate(() => performance.now())))
  const pressed = await now()
  await dm.getByRole('region', exact('ผลรอจัดการ')).getByRole('button', exact('หัก HP')).click()
  await dm.waitForTimeout(3500)
  const wait: Record<string, number> = {}
  for (const [index, name] of Object.keys(seats).entries()) {
    const list = await drops(name)
    assert.equal(list.length, was[name] + 1, name + ': the board HP dropped once')
    wait[name] = Math.round(list.at(-1)![0] - pressed[index])
  }
  t.diagnostic('HP drop after the DM pressed (ms) ' + JSON.stringify(wait))
  // 2. Settled while every screen's dice still roll: each waits for its own, then drops right away.
  const roll = await hit()
  await command(dm, { type: 'damage', sceneId, rollId: roll.id, actorId: ghoul.id, amount: roll.total, damageKind: 'untyped' })
  await calm()
  await dm.waitForTimeout(2600)
  const own: Record<string, number> = {}
  for (const name of Object.keys(seats)) {
    const list = await drops(name), marks = await watch[name].marks(), done = (await watch[name].done(roll.total))!
    assert.equal(list.length, was[name] + 2, name + ': one more drop')
    own[name] = Math.round(list.at(-1)![0] - done)
    assert.ok(marks['label ' + roll.total] >= done - 20, name + ': the total too waits for the dice')
  }
  t.diagnostic('HP drop after this screen\'s damage dice (ms) ' + JSON.stringify(own))
  for (const [name, value] of Object.entries(own)) assert.ok(value >= -20 && value < 400, name + ': after its own dice, and right after: ' + value)
  for (const [name, value] of Object.entries(wait)) assert.ok(value < 700, name + ': no dead wait after the press: ' + value)
  // 3. HP the DM types in by hand keeps its paced moment.
  const typed = await now()
  await command(dm, { type: 'adjustHp', sceneId, actorId: ghoul.id, amount: 90, mode: 'damage' })
  await dm.waitForTimeout(3000)
  for (const [index, name] of Object.keys(seats).entries()) {
    const after = Math.round((await drops(name)).at(-1)![0] - typed[index])
    assert.ok(after > 2200 && after < 2900, name + ': by hand at the paced moment: ' + after)
  }
})

/** Commands reach the server and are done, but no answer comes back; `mend` brings the line back. */
async function cutAnswers(page: Page, path: string) {
  await page.route(path + '/commands', async route => { await route.fetch(); await route.abort() })
  await page.route(path + '/drops?*', route => route.abort())
  return async () => { await page.unroute(path + '/commands'); await page.unroute(path + '/drops?*') }
}

test('loop r4: two answers lost in a row: once the line is back the card shows the attack that was made, and one press makes the extra one', { timeout: 90000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const { mira, state, url, path } = await duelTable(browser, 'Lost twice', false)
  await mira.goto(url)
  await mira.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  const card = mira.locator('.action-result'), again = card.getByRole('button', exact('ใช้อีกครั้ง'))
  const attacks = async () => (await state()).rolls.filter(roll => roll.outcome)
  const attack = async () => {
    await mira.getByRole('region', exact('Action Bar ของ Galen')).getByRole('button', { name: /Attack/ }).first().click()
    const at = await squareAt(mira, 7, 7)
    await mira.mouse.click(at.x, at.y)
  }
  const mend = await cutAnswers(mira, path)
  await attack()
  await card.getByText('Attack ยังไม่ได้รับคำตอบ').waitFor()
  const refused = mira.waitForEvent('requestfailed', request => request.url().endsWith('/commands') && Boolean(request.postDataJSON().replaces))
  await attack()
  await refused
  await card.getByText('Attack ยังไม่ได้รับคำตอบ').waitFor()
  assert.equal(await again.count(), 0, 'nothing is known yet, and nothing is claimed')
  await mend()
  await card.locator('.action-lost').waitFor({ state: 'detached', timeout: 10000 })
  await again.waitFor()
  await mira.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 20000 })
  const made = await attacks()
  assert.equal(made.length, 1, 'pressed twice, made once')
  assert.equal(await card.locator('.action-result-total').first().textContent(), String(made[0].total))
  if (process.env.BEHOLDER_SHOTS) await mira.screenshot({ path: process.env.BEHOLDER_SHOTS + '/lost-twice.png' })
  await again.click()
  await again.waitFor({ state: 'detached' })
  for (let i = 0; i < 40 && (await attacks()).length < 2; i++) await mira.waitForTimeout(100)
  await mira.waitForTimeout(500)
  assert.equal((await attacks()).length, 2)
})

test('loop r4: an attack by key and damage from the sheet are not made twice after a lost answer; an extra one is one more press', { timeout: 120000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const { mira, state, url, path } = await duelTable(browser, 'Lost on the sheet', false)
  await mira.goto(url)
  await mira.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  const count = async (what: 'attack' | 'damage') => (await state()).rolls.filter(roll => what === 'attack' ? roll.outcome : roll.label.startsWith('Damage · Galen')).length
  const reached = async (what: 'attack' | 'damage', wanted: number) => {
    for (let i = 0; i < 60 && await count(what) < wanted; i++) await mira.waitForTimeout(100)
    await mira.waitForTimeout(400)
    assert.equal(await count(what), wanted)
  }
  const toast = mira.locator('.toast'), warned = () => mira.locator('.toast[role=alert]').waitFor()
  const calm = () => mira.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 20000 })
  const key = async (name: string) => { await mira.locator(boardCanvas).focus(); await mira.keyboard.press(name) }
  await key('Tab')
  await mira.getByText('เป้าหมาย: Ghoul').first().waitFor()
  // 1. Pressed again before the page has found out: told, and not attacked again. Then the extra one goes out.
  let mend = await cutAnswers(mira, path)
  await key('1')
  await warned()
  await reached('attack', 1)
  await mira.unroute(path + '/commands')
  await key('1')
  await toast.getByText('ครั้งนี้ยังไม่ได้ส่ง').waitFor()
  await reached('attack', 1)
  await mend()
  await key('1')
  await reached('attack', 2)
  await calm()
  // 2. With nothing lost, two presses are two attacks.
  await key('1')
  await key('1')
  await reached('attack', 4)
  await calm()
  // 3. Damage from the open sheet. The page finds out by itself: the warning goes, and the next press is a new roll at once.
  await openPanel(mira, 'ชีตในห้อง')
  await mira.locator('.actor-item').getByRole('button', exact('Galen')).click()
  const sheet = mira.getByRole('article', { name: 'ชีต Galen' })
  await sheet.getByRole('tab', exact('Actions')).click()
  const damage = sheet.getByRole('button', exact('Damage การโจมตีหลัก'))
  for (const [index, [width, height]] of [[1280, 800], [390, 844]].entries()) {
    await mira.setViewportSize({ width, height })
    const before = index * 2
    mend = await cutAnswers(mira, path)
    await damage.click()
    await warned()
    await reached('damage', before + 1)
    await mend()
    await toast.getByText('ทำไปแล้ว 1 ครั้ง').waitFor({ timeout: 10000 })
    assert.equal(await mira.locator('.toast[role=alert]').count(), 0)
    if (process.env.BEHOLDER_SHOTS) await mira.screenshot({ path: process.env.BEHOLDER_SHOTS + '/sheet-' + width + '.png' })
    assert.ok(await toast.evaluate(onTop), 'the notice is not under the sheet at ' + width)
    await calm()
    await damage.click()
    await reached('damage', before + 2)
    await calm()
  }
})

test('loop r5: a spell cast from the sheet again after a lost answer is cast once, for one slot; the extra cast and a higher slot are casts of their own', { timeout: 120000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const { dm, mira, state, url, path, command, galen } = await duelTable(browser, 'Lost cast', false)
  const spell = (slug: string) => 'srd-5.2.1:spell:' + slug
  await command(dm, { type: 'sheet', actorId: galen.id, kind: 'pc', sheet: { ...blankSheet(), name: 'Galen', classLevel: 'Cleric 5', hp: 1, maxHp: 400, ac: 17, spellAttack: 15, spellDC: 15,
    slots: 'L1 9/9, L2 3/3', spellbook: [{ id: spell('guiding-bolt'), prepared: true }, { id: spell('cure-wounds'), prepared: true }] } })
  const casts = async () => { const now = await state(); return [now.actors.find(actor => actor.id === galen.id)!.slots, now.rolls.filter(roll => roll.outcome).length] }
  const reached = async (slots: string, attacks: number) => {
    for (let i = 0; i < 60 && (await casts())[0] !== slots; i++) await mira.waitForTimeout(100)
    await mira.waitForTimeout(400)
    assert.deepEqual(await casts(), [slots, attacks])
  }
  await mira.goto(url)
  await mira.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  await openPanel(mira, 'ชีตในห้อง')
  await mira.locator('.actor-item').getByRole('button', exact('Galen')).click()
  const sheet = mira.getByRole('article', { name: 'ชีต Galen' })
  await sheet.getByRole('tab', exact('Spells')).click()
  const toast = mira.locator('.toast'), warned = () => mira.locator('.toast[role=alert]').waitFor()
  const calm = () => mira.locator('.dice-reveal').waitFor({ state: 'detached', timeout: 20000 })
  const panel = (name: string) => sheet.getByRole('group', exact('ร่าย ' + name))
  const open = async (name: string, target: string) => {
    if (!await panel(name).count()) await sheet.getByRole('button', exact('ร่าย ' + name)).click()
    for (const box of await panel(name).getByRole('checkbox').all()) if (await box.isChecked()) await box.uncheck()
    await panel(name).getByRole('checkbox', { name: target }).check()
  }
  const cast = (name: string) => panel(name).getByRole('button', { name: 'ร่าย ' + name + ' · ช่องระดับ' }).click()

  // 1. Pressed again before the page has found out: told, not cast again. Then the extra one goes out.
  await open('Guiding Bolt', 'Ghoul')
  let mend = await cutAnswers(mira, path)
  await cast('Guiding Bolt')
  await warned()
  await reached('L1 8/9, L2 3/3', 1)
  await mira.unroute(path + '/commands')
  await cast('Guiding Bolt')
  await toast.getByText('ครั้งนี้ยังไม่ได้ส่ง').waitFor()
  await reached('L1 8/9, L2 3/3', 1)
  if (process.env.BEHOLDER_SHOTS) await mira.screenshot({ path: process.env.BEHOLDER_SHOTS + '/cast-again.png' })
  await mend()
  await calm()
  await open('Guiding Bolt', 'Ghoul')
  await cast('Guiding Bolt')
  await reached('L1 7/9, L2 3/3', 2)
  await calm()

  // 2. Lost, then a higher slot for the same target: that is another cast.
  await open('Guiding Bolt', 'Ghoul')
  mend = await cutAnswers(mira, path)
  await cast('Guiding Bolt')
  await warned()
  await reached('L1 6/9, L2 3/3', 3)
  await mira.unroute(path + '/commands')
  await panel('Guiding Bolt').getByLabel('ช่องเวทสำหรับ Guiding Bolt').selectOption('2')
  await cast('Guiding Bolt')
  await reached('L1 6/9, L2 2/3', 4)
  await mend()
  await calm()

  // 3. On a phone the page finds out by itself: the warning goes, the notice is not under the sheet, and the next press casts at once.
  await mira.setViewportSize({ width: 390, height: 844 })
  await open('Cure Wounds', 'Galen')
  mend = await cutAnswers(mira, path)
  await cast('Cure Wounds')
  await warned()
  await reached('L1 5/9, L2 2/3', 4)
  await mend()
  await toast.getByText('ทำไปแล้ว 1 ครั้ง').waitFor({ timeout: 10000 })
  assert.equal(await mira.locator('.toast[role=alert]').count(), 0)
  if (process.env.BEHOLDER_SHOTS) await mira.screenshot({ path: process.env.BEHOLDER_SHOTS + '/cast-390.png' })
  assert.ok(await toast.evaluate(onTop), 'the notice is not under the sheet')
  await calm()
  await cast('Cure Wounds')
  await reached('L1 4/9, L2 2/3', 4)
})

/** A duel seen from Galen's sheet, with A1 and A2 two squares apart for a Fireball, and what the server has done so far (loop r6). */
async function lostTable(browser: Browser, name: string, tab: string) {
  const table = await duelTable(browser, name, false), { dm, mira, state, url, path, command, galen, sceneId } = table
  const spell = (slug: string) => ({ id: 'srd-5.2.1:spell:' + slug, prepared: true })
  await command(dm, { type: 'sheet', actorId: galen.id, kind: 'pc', sheet: { ...blankSheet(), name: 'Galen', classLevel: 'Wizard 9', hp: 40, maxHp: 44, ac: 17, spellAttack: 15, spellDC: 15,
    damage: '1d8+50', slots: 'L1 1/9, L2 3/3, L3 9/9', spellbook: [spell('guiding-bolt'), spell('fireball')] } })
  for (const [who, x] of [['A1', 13], ['A2', 15]] as const)
    await command(dm, { type: 'place', sceneId, kind: 'monster', sheet: { ...blankSheet('monster'), name: who, hp: 900, maxHp: 900, ac: 10 }, x, y: 3 })
  await mira.setViewportSize({ width: 1600, height: 1000 })
  await mira.goto(url)
  await mira.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  await openPanel(mira, 'ชีตในห้อง')
  await mira.locator('.actor-item').getByRole('button', exact('Galen')).click()
  const sheet = mira.getByRole('article', { name: 'ชีต Galen' })
  await sheet.getByRole('tab', exact(tab)).click()
  const panel = (spell: string) => sheet.getByRole('group', exact('ร่าย ' + spell)), open = (spell: string) => sheet.getByRole('button', exact('ร่าย ' + spell)).click()
  /** Slots left, Damage rolls, and creatures asked for a save. */
  const done = async () => { const now = await state(); return [now.actors.find(actor => actor.id === galen.id)!.slots, now.rolls.filter(roll => roll.label.startsWith('Damage · ')).length, now.rolls.filter(roll => roll.cast).length] }
  return { ...table, sheet, panel, open,
    notSent: mira.locator('.toast').getByText('ครั้งนี้ยังไม่ได้ส่ง'),
    shot: async (file: string) => { if (process.env.BEHOLDER_SHOTS) await mira.screenshot({ path: process.env.BEHOLDER_SHOTS + '/' + file + '.png' }) },
    reached: async (...want: unknown[]) => {
      for (let i = 0; i < 60 && JSON.stringify((await done()).slice(0, want.length)) !== JSON.stringify(want); i++) await mira.waitForTimeout(100)
      await mira.waitForTimeout(400)
      assert.deepEqual((await done()).slice(0, want.length), want)
    },
    /** Do this and lose its answer; commands get through again after it, the page's questions only after `mend`. */
    lose: async (act: () => Promise<void>) => {
      const mend = await cutAnswers(mira, path)
      await act()
      await mira.locator('.toast[role=alert]').waitFor()
      await mira.unroute(path + '/commands')
      return mend
    },
    tick: async (spell: string, ...targets: string[]) => {
      if (!await panel(spell).count()) await open(spell)
      for (const box of await panel(spell).getByRole('checkbox').all()) if (await box.isChecked()) await box.uncheck()
      for (const target of targets) await panel(spell).getByRole('checkbox', { name: target }).check()
    },
    cast: (spell: string) => panel(spell).getByRole('button', { name: 'ร่าย ' + spell + ' · ช่องระดับ' }).click(),
    draw: async () => {
      if (!await panel('Fireball').count()) await open('Fireball')
      await panel('Fireball').getByRole('button', exact('วางพื้นที่บนกระดาน')).click()
      await mira.getByText(/ลากเพื่อวาง Fireball/).waitFor()
      const from = await squareAt(mira, 14, 3), to = await squareAt(mira, 15, 3)
      await mira.mouse.move(from.x, from.y)
      await mira.mouse.down()
      await mira.mouse.move(to.x, to.y, { steps: 5 })
      await mira.mouse.up()
    } }
}

test('loop r6: "not sent" after a lost Damage on the sheet goes when the wanted roll goes out', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const { sheet, lose, reached, notSent, shot } = await lostTable(browser, 'Lost damage', 'Actions')
  const damage = sheet.getByRole('button', exact('Damage การโจมตีหลัก')), slots = 'L1 1/9, L2 3/3, L3 9/9'
  await lose(() => damage.click())
  await damage.click()
  await notSent.waitFor()
  await reached(slots, 1, 0)
  await damage.click()
  await reached(slots, 2, 0)
  await shot('damage-went-out')
  assert.equal(await notSent.count(), 0)
})

test('loop r6: Fireball drawn and lost, then the same creatures ticked by hand, is one cast; one of them alone is another', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const { lose, reached, notSent, shot, draw, tick, cast } = await lostTable(browser, 'Lost area', 'Spells')
  let mend = await lose(draw)
  await reached('L1 1/9, L2 3/3, L3 8/9', 0, 2)
  await tick('Fireball', 'A1', 'A2')
  await cast('Fireball')
  await reached('L1 1/9, L2 3/3, L3 8/9', 0, 2)
  await notSent.waitFor()
  await shot('area-then-ticked')
  // Wanted once more: it goes out, and the notice with it.
  await tick('Fireball', 'A1', 'A2')
  await cast('Fireball')
  await reached('L1 1/9, L2 3/3, L3 7/9', 0, 4)
  assert.equal(await notSent.count(), 0)
  await mend()
  mend = await lose(draw)
  await reached('L1 1/9, L2 3/3, L3 6/9', 0, 6)
  await tick('Fireball', 'A1')
  await cast('Fireball')
  await reached('L1 1/9, L2 3/3, L3 5/9', 0, 7)
  await mend()
})

test('loop r6: the last slot of a level lost: a panel opened anew stays on it, on the sheet and the Action Bar; a higher one is there to pick', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const { mira, panel, open, lose, reached, notSent, shot, tick, cast } = await lostTable(browser, 'Lost last slot', 'Spells')
  const level = panel('Guiding Bolt').getByLabel('ช่องเวทสำหรับ Guiding Bolt')
  const reopen = async () => { await open('Guiding Bolt'); await panel('Guiding Bolt').waitFor({ state: 'detached' }); await tick('Guiding Bolt', 'A1') }
  await tick('Guiding Bolt', 'A1')
  const mend = await lose(() => cast('Guiding Bolt'))
  await reached('L1 0/9, L2 3/3, L3 9/9')
  await reopen()
  assert.equal(await level.inputValue(), '1')
  await shot('slot-reopened')
  const bar = mira.getByRole('region', exact('Action Bar ของ Galen'))
  await bar.getByRole('group', exact('เวท')).getByRole('button', { name: /Guiding Bolt/ }).click()
  assert.match((await bar.getByRole('radiogroup', exact('ช่องเวท')).getByRole('radio', { checked: true }).textContent())!, /L1 · เหลือ 0\/9/)
  await shot('slot-on-the-bar')
  await mira.keyboard.press('Escape')
  await cast('Guiding Bolt')
  await notSent.waitFor()
  await reached('L1 0/9, L2 3/3, L3 9/9')
  // Its fate is known now: the next slot up, as before.
  await tick('Guiding Bolt', 'A1')
  assert.equal(await level.inputValue(), '2')
  await cast('Guiding Bolt')
  await reached('L1 0/9, L2 2/3, L3 9/9')
  await mend()
  // Lost again, then a higher slot picked on purpose: a cast of its own.
  await tick('Guiding Bolt', 'A1')
  await lose(() => cast('Guiding Bolt'))
  await reached('L1 0/9, L2 1/3, L3 9/9')
  await reopen()
  assert.equal(await level.inputValue(), '2')
  await level.selectOption('3')
  await cast('Guiding Bolt')
  await reached('L1 0/9, L2 1/3, L3 8/9')
})

test('loop r6: a level 3 slot picked for a cast that never reached the server is not offered for the casts after it', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const { mira, path, panel, open, reached, shot, tick, cast } = await lostTable(browser, 'Never arrived', 'Spells')
  const level = panel('Guiding Bolt').getByLabel('ช่องเวทสำหรับ Guiding Bolt')
  await tick('Guiding Bolt', 'A1')
  await level.selectOption('3')
  for (const url of ['/commands', '/drops?*']) await mira.route(path + url, route => route.abort())
  await cast('Guiding Bolt')
  await mira.locator('.toast[role=alert]').waitFor()
  await reached('L1 1/9, L2 3/3, L3 9/9')
  assert.equal(await level.inputValue(), '3', 'the open panel stays as the player set it')
  for (const url of ['/commands', '/drops?*']) await mira.unroute(path + url)
  await open('Guiding Bolt')
  await panel('Guiding Bolt').waitFor({ state: 'detached' })
  await tick('Guiding Bolt', 'A2')
  await shot('never-arrived-next-target')
  assert.equal(await level.inputValue(), '1')
  await cast('Guiding Bolt')
  await reached('L1 0/9, L2 3/3, L3 9/9')
  await tick('Guiding Bolt', 'A2')
  assert.equal(await level.inputValue(), '2', 'the lowest left, as ever')
  await level.selectOption('3')
  await cast('Guiding Bolt')
  await reached('L1 0/9, L2 3/3, L3 8/9')
  await tick('Guiding Bolt', 'A2')
  assert.equal(await level.inputValue(), '2')
})

test('loop r7: a spell filled in by hand and lost is one cast when sent again, also for the last slot; another target or level is another', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const { sheet, lose, reached, notSent, shot } = await lostTable(browser, 'Lost by hand', 'Spells')
  await sheet.getByText('เวทนอกคลัง (กรอกเอง)').click()
  await sheet.getByLabel('ชื่อเวท').fill('Acid Rain')
  const slot = sheet.getByLabel('ใช้ช่องเวท', { exact: true }), target = sheet.getByLabel('เป้าหมายการโจมตี')
  const ask = () => sheet.getByRole('button', { name: /^ขอ DEX Save/ }).click()
  await target.selectOption({ label: await target.locator('option', { hasText: 'A1' }).first().textContent() ?? '' })
  assert.equal(await slot.inputValue(), '1')
  // Sent again before the page has found out: told, not cast again. Then the wanted one goes out.
  await slot.selectOption('3')
  let mend = await lose(ask)
  await reached('L1 1/9, L2 3/3, L3 8/9', 0, 1)
  await ask()
  await reached('L1 1/9, L2 3/3, L3 8/9', 0, 1)
  await notSent.waitFor()
  await shot('by-hand-again')
  await ask()
  await reached('L1 1/9, L2 3/3, L3 7/9', 0, 2)
  assert.equal(await notSent.count(), 0)
  await mend()
  // The last level 1 slot: the form stays on it, and sent again it is the first cast. Then the lowest slot left, as ever.
  await slot.selectOption('1')
  mend = await lose(ask)
  await reached('L1 0/9, L2 3/3, L3 7/9', 0, 3)
  assert.equal(await slot.inputValue(), '1')
  await ask()
  await notSent.waitFor()
  await reached('L1 0/9, L2 3/3, L3 7/9', 0, 3)
  assert.equal(await slot.inputValue(), '2')
  await ask()
  await reached('L1 0/9, L2 2/3, L3 7/9', 0, 4)
  await mend()
  // Lost, then another level, then another target.
  mend = await lose(ask)
  await reached('L1 0/9, L2 1/3, L3 7/9', 0, 5)
  await slot.selectOption('3')
  await ask()
  await reached('L1 0/9, L2 1/3, L3 6/9', 0, 6)
  await slot.selectOption('2')
  await target.selectOption({ label: await target.locator('option', { hasText: 'A2' }).first().textContent() ?? '' })
  await ask()
  await reached('L1 0/9, L2 0/3, L3 6/9', 0, 7)
  await mend()
})

/** Fireball from the Action Bar around A1 and A2. */
async function barFireball(mira: Page) {
  const bar = mira.getByRole('region', exact('Action Bar ของ Galen'))
  await bar.getByRole('group', exact('เวท')).getByRole('button', { name: /Fireball/ }).click()
  const place = bar.getByRole('button', { name: /วางพื้นที่|เลือกตำแหน่ง/ })
  if (await place.count()) await place.first().click()
  await mira.getByText(/ลากเพื่อวาง Fireball/).waitFor()
  const from = await squareAt(mira, 14, 3), to = await squareAt(mira, 15, 3)
  await mira.mouse.move(from.x, from.y)
  await mira.mouse.down()
  await mira.mouse.move(to.x, to.y, { steps: 5 })
  await mira.mouse.up()
}

test('loop r7: the Action Bar\'s card stops offering a spell that was then cast from the sheet', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const { mira, path, reached, shot, tick, cast } = await lostTable(browser, 'Stale card', 'Spells')
  const card = mira.locator('.action-result'), again = card.getByRole('button', exact('ใช้อีกครั้ง')), resend = card.getByRole('button', exact('ส่งอีกครั้ง'))
  // Done with its answer lost, pressed again: the card offers the extra one. It is cast from the sheet instead.
  const mend = await cutAnswers(mira, path)
  await barFireball(mira)
  await resend.waitFor()
  await reached('L1 1/9, L2 3/3, L3 8/9', 0, 2)
  await mira.unroute(path + '/commands')
  await barFireball(mira)
  await again.waitFor()
  await reached('L1 1/9, L2 3/3, L3 8/9', 0, 2)
  await tick('Fireball', 'A1', 'A2')
  await cast('Fireball')
  await reached('L1 1/9, L2 3/3, L3 7/9', 0, 4)
  await shot('card-after-the-sheet')
  assert.equal(await again.count(), 0)
  await mend()
  // Never arrived, then cast from the sheet: that is the one cast, and the card does not ask to send it again.
  for (const url of ['/commands', '/drops?*']) await mira.route(path + url, route => route.abort())
  await barFireball(mira)
  await resend.waitFor()
  for (const url of ['/commands', '/drops?*']) await mira.unroute(path + url)
  await tick('Fireball', 'A1', 'A2')
  await cast('Fireball')
  await reached('L1 1/9, L2 3/3, L3 6/9', 0, 6)
  assert.equal(await resend.count(), 0)
  // The bar itself is as ever: pressed again, that is another cast.
  await barFireball(mira)
  await reached('L1 1/9, L2 3/3, L3 5/9', 0, 8)
})

/** Bram, someone else's character, between A1 and A2: at 0 HP, and dead or only dying, which Mira's screen is not told. */
async function fallen({ dm, state, command, sceneId }: Awaited<ReturnType<typeof lostTable>>, life: 'dying' | 'dead') {
  await command(dm, { type: 'sheet', kind: 'pc', sheet: { ...blankSheet(), name: 'Bram', hp: 10, maxHp: 10, ac: 10 } })
  const find = async () => (await state()).actors.find(actor => actor.name === 'Bram')!
  const { id } = await find()
  const place = () => command(dm, { type: 'place', sceneId, actorId: id, role: 'character', x: 14, y: 4 })
  const hurt = (amount: number) => command(dm, { type: 'adjustHp', sceneId, actorId: id, mode: 'damage', amount })
  await place()
  await hurt(life === 'dead' ? 200 : 10)
  assert.equal((await find()).life, life)
  return { place, kill: () => hurt(200), revive: () => command(dm, { type: 'heal', actorId: id, amount: 5 }),
    remove: async () => command(dm, { type: 'removeToken', sceneId, tokenId: (await state()).scenes[0].tokens.find(token => token.actorId === id)!.id }) }
}

test('loop r7: Fireball lost over someone else\'s character at 0 HP, then the others ticked by hand, is one cast, dying or dead alike', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const table = await lostTable(browser, 'Fallen friend', 'Spells'), { lose, reached, notSent, shot, draw, tick, cast } = table
  const bram = await fallen(table, 'dying')
  let left = 9, saves = 0
  const one = async (hit: number) => reached('L1 1/9, L2 3/3, L3 ' + left + '/9', 0, saves += hit)
  for (const life of ['dying', 'dead']) {
    if (life === 'dead') await bram.kill()
    let mend = await lose(draw)
    left--
    await one(life === 'dying' ? 3 : 2)
    await tick('Fireball', 'A1', 'A2')
    await cast('Fireball')
    await notSent.waitFor()
    await one(0)
    if (life === 'dead') await shot('dead-friend')
    // Wanted: one more press.
    await tick('Fireball', 'A1', 'A2')
    await cast('Fireball')
    left--
    await one(2)
    assert.equal(await notSent.count(), 0)
    await mend()
    // Someone still standing left out: a cast of its own at once.
    mend = await lose(draw)
    left--
    await one(life === 'dying' ? 3 : 2)
    await tick('Fireball', 'A1')
    await cast('Fireball')
    left--
    await one(1)
    assert.equal(await notSent.count(), 0)
    await mend()
    await table.mira.locator('.toast').getByText('ทำไปแล้ว 1 ครั้ง').waitFor({ timeout: 10000 })
  }
})

test('loop r7: a Fireball from the bar that never arrived, then cast from the sheet, is not cast again though the DM removes the body or revives it', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const table = await lostTable(browser, 'Late button', 'Spells'), { mira, path, reached, shot, tick, cast, notSent } = table
  const bram = await fallen(table, 'dead')
  const card = mira.locator('.action-result'), resend = card.getByRole('button', exact('ส่งอีกครั้ง')), again = card.getByRole('button', exact('ใช้อีกครั้ง'))
  const cut = async () => { for (const url of ['/commands', '/drops?*']) await mira.route(path + url, route => route.abort()) }
  const mend = async () => { for (const url of ['/commands', '/drops?*']) await mira.unroute(path + url) }
  // Only the bar's press is lost: the sheet's cast takes its place, and the card with its button is gone.
  await cut()
  await barFireball(mira)
  await resend.waitFor()
  await mend()
  await tick('Fireball', 'A1', 'A2')
  await cast('Fireball')
  await reached('L1 1/9, L2 3/3, L3 8/9', 0, 2)
  assert.equal(await resend.count(), 0)
  await shot('card-settled')

  // The sheet's answer is lost as well, so the card is still there when the DM changes the table.
  let left = 8, saves = 2
  for (const change of [bram.remove, bram.revive]) {
    if (change === bram.revive) { await bram.place(); await mira.waitForTimeout(300) }
    await cut()
    await barFireball(mira)
    await resend.waitFor()
    await mira.unroute(path + '/commands')
    await mira.route(path + '/commands', async route => { await route.fetch(); await route.abort() })
    await tick('Fireball', 'A1', 'A2')
    await cast('Fireball')
    await mira.locator('.toast[role=alert]').waitFor()
    const now = ['L1 1/9, L2 3/3, L3 ' + --left + '/9', 0, saves += 2]
    await reached(...now)
    await change()
    await mira.unroute(path + '/commands')
    // The sheet lies over the card at this size: pressed all the same.
    await resend.dispatchEvent('click')
    await again.waitFor()
    await reached(...now)
    await mend()
    await card.getByRole('button', exact('ปิดการ์ดผล')).dispatchEvent('click')
  }
  assert.equal(await notSent.count(), 0)
})

test('loop r7: a press that never arrived says so once the table has moved on, and can still be made on purpose', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const { mira, path, reached, shot, tick, cast } = await lostTable(browser, 'Never arrived card', 'Spells')
  const card = mira.locator('.action-result'), resend = card.getByRole('button', exact('ส่งอีกครั้ง'))
  for (const url of ['/commands', '/drops?*']) await mira.route(path + url, route => route.abort())
  await barFireball(mira)
  await card.getByText('Fireball ยังไม่ได้รับคำตอบ').waitFor()
  for (const url of ['/commands', '/drops?*']) await mira.unroute(path + url)
  // Another target from the sheet is another cast: the lost one is not done by it, and no longer in doubt.
  await tick('Fireball', 'Ghoul')
  await cast('Fireball')
  await reached('L1 1/9, L2 3/3, L3 8/9', 0, 1)
  await card.getByText('Fireball ยังไม่ได้ทำ').waitFor({ timeout: 10000 })
  assert.equal(await card.getByText('ไม่นับสองครั้ง').count(), 0)
  await shot('card-never')
  await resend.dispatchEvent('click')
  await reached('L1 1/9, L2 3/3, L3 7/9', 0, 3)
  assert.equal(await resend.count(), 0)
})

const shotOf = (page: Page) => async (name: string) => { if (process.env.BEHOLDER_SHOTS) await page.screenshot({ path: process.env.BEHOLDER_SHOTS + '/' + name + '.png' }) }

test('loop r8: a token pressed and dragged opens no wheel, before or after; a plain click still does', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const table = await moveTable(browser, 'Light grab'), { mira, hero } = table
  await table.open(mira)
  const wheel = mira.locator('.action-wheel'), shot = shotOf(mira)
  await table.grab(mira, 3, 4)
  await mira.waitForTimeout(600)
  assert.equal(await wheel.count(), 0, 'pressed')
  await table.carry(mira, 6, 6)
  await mira.mouse.up()
  // Picked all the same: its Action Bar is there.
  await mira.getByRole('region', exact('Action Bar ของ Hero')).waitFor()
  await mira.waitForTimeout(400)
  assert.deepEqual([await table.at(hero.id), await wheel.count()], ['6,6', 0])
  await shot('after-a-drag')
  const spot = await squareAt(mira, 6, 6)
  await mira.mouse.click(spot.x, spot.y)
  await wheel.waitFor()
  // Open, it goes away for a drag and stays away.
  await table.grab(mira, 6, 6)
  await table.carry(mira, 8, 6)
  await mira.mouse.up()
  await mira.waitForTimeout(400)
  assert.deepEqual([await table.at(hero.id), await wheel.count()], ['8,6', 0])
  // Let go of and picked again, by a click on the empty board between.
  const empty = await squareAt(mira, 12, 4), now = await squareAt(mira, 8, 6)
  await mira.mouse.click(empty.x, empty.y)
  await mira.mouse.click(now.x, now.y)
  await wheel.waitFor()
})

test('loop r8: on a phone your turn shows your own token, and the sheet stays folded over what you rolled', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const table = await sheetTable(browser, 'Phone turn', phoneSeat), { dm, mira, command, state, sceneId, actorId } = table
  const shot = shotOf(mira)
  await mira.getByRole('button', exact('ปิด ชีตตัวละคร')).tap()
  const galen = await actorId('Galen'), token = async (id: string) => (await state()).scenes[0].tokens.find(item => item.actorId === id)!
  const go = async (id: string, x: number, y: number) => command(dm, { type: 'move', sceneId, tokenId: (await token(id)).id, x, y })
  await command(dm, { type: 'combat', sceneId, participants: [galen, await actorId('Ghoul')] })
  await turnTo(table, 'Ghoul')
  // Whoever began, the map may have moved to her token by now: take it out of view.
  await go(galen, 14, 9)
  await go(await actorId('Ghoul'), 15, 10)
  await mira.waitForTimeout(400)
  // The own square is off this screen until the turn comes.
  assert.ok((await squareAt(mira, 14, 9)).x > 390)
  await turnTo(table, 'Galen')
  const bar = mira.getByRole('region', exact('Action Bar ของ Galen')), fold = bar.getByRole('button', exact('ย่อ Action Bar'))
  await fold.waitFor()
  await mira.waitForTimeout(700)
  const seen = async () => { const at = await squareAt(mira, 14, 9); return mira.evaluate(([x, y]) => document.elementFromPoint(x, y)?.classList.contains('board-canvas') ?? false, [at.x, at.y]) }
  assert.equal(await seen(), true, 'the own token is in view as the turn starts')
  await shot('phone-turn')
  // Picked by mistake: called off, the sheet is back.
  await bar.getByRole('button', exact('Grapple')).tap()
  assert.equal(await seen(), true, 'and while aiming')
  await mira.locator('.aim-hud').getByRole('button', exact('ยกเลิก')).tap()
  await fold.waitFor()
  await bar.getByRole('button', exact('Grapple')).tap()
  const pick = mira.locator('.ab-panel-actions .primary')
  if (await pick.count()) await pick.tap()
  await mira.locator('.aim-hud').waitFor()
  const foe = await squareAt(mira, 15, 10)
  await mira.touchscreen.tap(foe.x, foe.y)
  await mira.locator('.action-result').waitFor()
  await mira.waitForTimeout(600)
  assert.equal(await fold.count(), 0, 'the sheet does not come back over the result')
  await bar.getByRole('button', exact('เปิด Action Bar')).waitFor()
  await shot('phone-result')
  // A token in view is left where it is.
  const camera = () => mira.locator(boardCanvas).getAttribute('data-camera')
  await turnTo(table, 'Ghoul')
  const before = await camera()
  await turnTo(table, 'Galen')
  await fold.waitFor()
  await mira.waitForTimeout(500)
  assert.equal(await camera(), before)
})

test('loop r8: on a phone held sideways your turn never puts your own token under the turn banner', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  for (const [width, height] of [[667, 375], [844, 390]]) {
    const table = await sheetTable(browser, 'Sideways turn ' + width, { ...phoneSeat, viewport: { width, height }, reducedMotion: 'reduce' }), { dm, mira, command, state, sceneId, actorId } = table
    await mira.getByRole('button', exact('ปิด ชีตตัวละคร')).tap()
    const list = mira.getByRole('button', exact('ปิด ชีตในห้อง'))
    if (await list.count()) await list.tap()
    const galen = await actorId('Galen'), token = async () => (await state()).scenes[0].tokens.find(item => item.actorId === galen)!
    const go = async (x: number, y: number) => command(dm, { type: 'move', sceneId, tokenId: (await token()).id, x, y })
    await command(dm, { type: 'combat', sceneId, participants: [galen, await actorId('Ghoul')] })
    await turnTo(table, 'Ghoul')
    const seen = async () => { const { x, y } = await token(), at = await squareAt(mira, x, y); return mira.evaluate(([x, y]) => document.elementFromPoint(x, y)?.classList.contains('board-canvas') ?? false, [at.x, at.y]) }
    const camera = () => mira.locator(boardCanvas).getAttribute('data-camera')
    // Out of view: the turn brings it, to a spot no HUD covers.
    await go(19, 13)
    await mira.waitForTimeout(400)
    assert.equal(await seen(), false, width + ': out of view before the turn')
    await turnTo(table, 'Galen')
    await mira.waitForTimeout(900)
    assert.equal(await seen(), true, width + ': the turn brings it into view')
    await shotOf(mira)('sideways-turn-' + width)
    // In view: the map stays as it was.
    await turnTo(table, 'Ghoul')
    await mira.waitForTimeout(400)
    assert.equal(await seen(), true, width + ': still in view on the turn after')
    const before = await camera()
    await turnTo(table, 'Galen')
    await mira.waitForTimeout(900)
    assert.deepEqual([await camera(), await seen()], [before, true], width + ': in view, it is left alone')
    await mira.context().close()
    await dm.context().close()
  }
})

test('loop r8: a line that goes silent is said and replaced, and the action pressed on it is done once', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const table = await moveTable(browser, 'Silent line'), { dm, mira, hero, state, command, sceneId } = table
  let dead = false, sockets = 0
  await mira.routeWebSocket(/\/socket$/, async socket => {
    const mine = ++sockets
    // Long enough to read what the page says meanwhile.
    if (mine > 1) await new Promise(resolve => setTimeout(resolve, 700))
    const server = socket.connectToServer()
    server.onMessage(message => { if (!dead || mine > 1) socket.send(message) })
  })
  await table.open(mira)
  const net = mira.locator('.hud-identity')
  await net.getByText('สด').waitFor()
  await command(dm, { type: 'combat', sceneId, participants: [hero.actorId] })
  const dodge = mira.locator('.action-bar').getByRole('button', exact('Dodge'))
  await dodge.waitFor()
  // From here the old connections say nothing: this page's socket, its poll and its first command.
  dead = true
  const path = base + '/api/rooms/' + roomIdOf(mira.url()), ids: string[] = []
  let polls = 0
  await mira.route(path, route => polls++ ? route.continue() : undefined)
  await mira.route(path + '/commands', route => { ids.push(route.request().postDataJSON().commandId); return ids.length === 1 ? undefined : route.continue() })
  await dodge.click()
  await net.getByText('กำลังเชื่อมต่อ').waitFor({ timeout: 15000 })
  await shotOf(mira)('silent-line')
  await net.getByText('สด').waitFor()
  await mira.locator('.action-result').getByText('ส่งแล้ว').waitFor({ timeout: 10000 })
  assert.equal(new Set(ids).size, 1, 'one request, sent again')
  assert.equal((await state()).scenes[0].combat!.uses![hero.actorId].manualActions, 1)
  // The new socket brings the table's news.
  await command(dm, { type: 'move', sceneId, tokenId: table.scout.id, x: 9, y: 9 })
  assert.equal(sockets, 2)
})

test('loop r9: a dragged token keeps its wheel closed while another is pressed, the map is panned or pinched', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const table = await moveTable(browser, 'Quiet wheel'), { mira, hero, scout } = table
  await table.open(mira)
  const wheel = mira.locator('.action-wheel')
  const dragHero = async (from: number, to: number) => {
    await table.grab(mira, from, 4)
    await table.carry(mira, to, 4)
    await mira.mouse.up()
    await mira.getByRole('region', exact('Action Bar ของ Hero')).waitFor()
  }
  const shut = async (when: string) => { await mira.waitForTimeout(400); assert.equal(await wheel.count(), 0, when) }
  await dragHero(3, 5)
  const other = (await table.at(scout.id)).split(',').map(Number)
  await table.grab(mira, other[0], other[1])
  await shut('another token pressed')
  await mira.mouse.up()
  await dragHero(5, 6)
  const empty = await squareAt(mira, 12, 6)
  for (const button of ['left', 'middle'] as const) {
    await mira.mouse.move(empty.x, empty.y)
    await mira.mouse.down({ button })
    await mira.mouse.move(empty.x - 40, empty.y - 10, { steps: 4 })
    await mira.mouse.up({ button })
    await shut('panned with the ' + button + ' button')
  }
  // Two fingers on the empty board, apart and back, so the token ends where it was on the screen.
  const touch = await mira.context().newCDPSession(mira)
  const fingers = (type: 'touchStart' | 'touchMove' | 'touchEnd', spread?: number) => touch.send('Input.dispatchTouchEvent', { type,
    touchPoints: spread === undefined ? [] : [{ x: empty.x - spread, y: empty.y, id: 0 }, { x: empty.x + spread, y: empty.y, id: 1 }] })
  await fingers('touchStart', 20)
  await fingers('touchMove', 30)
  await fingers('touchMove', 40)
  await shut('pinching')
  await fingers('touchMove', 20)
  await fingers('touchEnd')
  await shut('pinched')
  await shotOf(mira)('quiet-wheel')
  assert.equal(await table.at(hero.id), '6,4')
  const now = await squareAt(mira, 6, 4)
  await mira.mouse.click(now.x, now.y)
  await wheel.waitFor()
})

test('loop r9: a slow line that lives keeps its socket, and an action done on it is told though the refresh hangs', { timeout: 90000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const table = await moveTable(browser, 'Slow line'), { dm, mira, hero, state, command, sceneId } = table
  let slow = false, sockets = 0
  // From `slow` on everything the server says takes 10 s, a socket's first word too. In order, as on one line.
  await mira.routeWebSocket(/\/socket$/, socket => {
    sockets++
    const server = socket.connectToServer()
    server.onMessage(message => { if (slow) setTimeout(() => { try { socket.send(message) } catch { /* let go */ } }, 10000); else socket.send(message) })
  })
  await table.open(mira)
  const net = mira.locator('.hud-identity')
  await net.getByText('สด').waitFor()
  await command(dm, { type: 'combat', sceneId, participants: [hero.actorId] })
  const dodge = mira.locator('.action-bar').getByRole('button', exact('Dodge'))
  await dodge.waitFor()
  await mira.evaluate(() => {
    const seen = (window as unknown as { offlineMs: number }); seen.offlineMs = 0
    setInterval(() => { if (document.querySelector('.hud-identity')?.textContent?.includes('กำลังเชื่อมต่อ')) seen.offlineMs += 100 }, 100)
  })
  const path = base + '/api/rooms/' + roomIdOf(mira.url())
  slow = true
  await mira.route(path, async route => { await new Promise(resolve => setTimeout(resolve, 10000)); await route.continue().catch(() => {}) })
  await command(dm, { type: 'move', sceneId, tokenId: table.scout.id, x: 9, y: 9 })
  await mira.waitForTimeout(40000)
  const offlineMs = await mira.evaluate(() => (window as unknown as { offlineMs: number }).offlineMs)
  assert.ok(offlineMs < 4000, 'said offline for ' + offlineMs + ' ms')
  assert.ok(sockets <= 2, sockets + ' sockets')
  // Quick again, but the browser hands the refresh a connection that died: the socket's push is enough.
  slow = false
  await mira.unroute(path)
  await mira.route(path, () => {})
  await net.getByText('สด').waitFor()
  await dodge.click()
  await mira.locator('.action-result').getByText('ส่งแล้ว').waitFor({ timeout: 3000 })
  assert.equal((await state()).scenes[0].combat!.uses![hero.actorId].manualActions, 1)
})

/** Loop r10: a small phone in a fight, with Mira's Galen in view and it is the Ghoul's turn. */
async function smallPhoneFight(browser: Browser, name: string) {
  const table = await sheetTable(browser, name, { ...phoneSeat, viewport: { width: 360, height: 640 } }), { dm, mira, command, state, sceneId, actorId } = table
  await mira.getByRole('button', exact('ปิด ชีตตัวละคร')).tap()
  const bar = mira.getByRole('region', exact('Action Bar ของ Galen'))
  const fold = bar.getByRole('button', exact('ย่อ Action Bar')), open = bar.getByRole('button', exact('เปิด Action Bar'))
  const go = async (who: string, x: number, y: number) => {
    const id = await actorId(who), token = (await state()).scenes[0].tokens.find(item => item.actorId === id)!
    if (token.x !== x || token.y !== y) await command(dm, { type: 'move', sceneId, tokenId: token.id, x, y })
    await mira.waitForTimeout(350)
  }
  const free = async (x: number, y: number) => {
    const at = await squareAt(mira, x, y)
    return await mira.evaluate(([x, y]) => document.elementFromPoint(x, y)?.classList.contains('board-canvas') ?? false, [at.x, at.y]) ? at : undefined
  }
  const foeAt = async (squares: [number, number][]) => {
    for (const [x, y] of squares) if (await free(x, y)) { await go('Ghoul', x, y); if (await free(x, y)) return [x, y] as const }
    throw new Error('no free square for the Ghoul')
  }
  const around: [number, number][] = [[7, 9], [5, 9], [6, 10], [6, 8], [7, 10], [5, 10], [7, 8], [5, 8]]
  /** Grapple from the open bar, up to the targeting HUD. */
  const aim = async () => {
    await bar.getByRole('button', exact('Grapple')).tap()
    const pick = mira.locator('.ab-panel-actions .primary')
    if (await pick.count()) await pick.tap()
    await mira.locator('.aim-hud').waitFor()
    await mira.waitForTimeout(300)
  }
  const tapFoe = async () => { const [x, y] = await foeAt(around), at = await squareAt(mira, x, y); await mira.touchscreen.tap(at.x, at.y) }
  /** The result shows and the sheet is folded, and stays so; a tap still opens it. */
  const resultInView = async (shot: string) => {
    await mira.locator('.action-result').waitFor()
    await mira.waitForTimeout(700)
    await shotOf(mira)(shot)
    assert.deepEqual([await fold.count(), await open.count()], [0, 1], 'the sheet is folded under the result')
    await open.tap()
    await fold.waitFor()
    await mira.waitForTimeout(400)
    assert.equal(await fold.count(), 1, 'opened by hand it stays open')
  }
  await go('Galen', 6, 9)
  await go('Ghoul', 16, 1)
  await command(dm, { type: 'combat', sceneId, participants: [await actorId('Galen'), await actorId('Ghoul')] })
  await turnTo(table, 'Ghoul')
  await mira.waitForTimeout(500)
  return { ...table, fold, open, foeAt, aim, tapFoe, resultInView }
}

test('loop r10: on a phone, a turn that comes while a target is picked does not open the sheet over the result', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const table = await smallPhoneFight(browser, 'Aim before turn'), { mira, open, fold, aim, tapFoe, resultInView } = table
  if (!await open.count()) { const own = await squareAt(mira, 6, 9); await mira.touchscreen.tap(own.x, own.y) }
  await open.tap()
  await aim()
  await turnTo(table, 'Galen')
  await mira.locator('.turn-banner').waitFor()
  await mira.waitForTimeout(700)
  await tapFoe()
  await resultInView('r10-aiming')
  // Called off instead, the sheet is back to pick another action.
  await aim()
  await mira.locator('.aim-hud').getByRole('button', exact('ยกเลิก')).tap()
  await fold.waitFor()
})

type HeldRoom = { on: boolean; events: { socket: WebSocket; data: string }[] }
/** Loop r11: from its next load, this page keeps what its room socket brings while `heldRoom.on`. */
const holdRoom = (page: Page) => page.addInitScript(() => {
  const held: HeldRoom = { on: false, events: [] }
  Object.assign(window, { heldRoom: held })
  window.WebSocket = class extends WebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols)
      // Added first, so it runs before the page's own handler. What the test hands on itself is not trusted.
      this.addEventListener('message', event => {
        if (!held.on || !event.isTrusted) return
        event.stopImmediatePropagation()
        held.events.push({ socket: this, data: event.data })
      })
    }
  }
})
/**
 * A creature's turn comes and goes with nothing between: the page is given the turn, and as soon as the bar is in the
 * document for it, before that bar can do anything, whatever came after. False if the page had moved on by itself (its poll).
 */
async function passTurn(table: Awaited<ReturnType<typeof sheetTable>>, name: string) {
  const { dm, mira, command, sceneId } = table, turn = { actorId: await table.actorId(name), sceneId, bar: 'Action Bar ของ ' + name }
  assert.equal(await mira.getByRole('region', exact(turn.bar)).count(), 0, 'no bar before the turn')
  await mira.evaluate(() => { Object.assign((window as unknown as { heldRoom: HeldRoom }).heldRoom, { on: true, events: [] }) })
  await turnTo(table, name)
  await command(dm, { type: 'next', sceneId })
  const { revision } = await table.state()
  await mira.waitForFunction(last => (window as unknown as { heldRoom: HeldRoom }).heldRoom.events.some(event => JSON.parse(event.data).revision >= last), revision)
  return mira.evaluate(({ actorId, sceneId, bar }) => new Promise<boolean>(resolve => {
    const held = (window as unknown as { heldRoom: HeldRoom }).heldRoom, events = held.events.splice(0)
    const give = (list: typeof events) => { for (const { socket, data } of list) socket.dispatchEvent(new MessageEvent('message', { data })) }
    const starts = events.findIndex(event => {
      const fight = (JSON.parse(event.data) as Snapshot).scenes.find(scene => scene.id === sceneId)!.combat!
      return fight.order[fight.turn].actorId === actorId
    })
    const done = (seen: boolean) => { clearTimeout(limit); watch.disconnect(); held.on = false; give(events.splice(starts + 1)); resolve(seen) }
    const watch = new MutationObserver(() => { if (document.querySelector('.action-bar')?.getAttribute('aria-label') === bar) done(true) })
    const limit = setTimeout(() => done(false), 2000)
    watch.observe(document.body, { childList: true, subtree: true })
    give(events.slice(0, starts + 1))
  }), turn)
}

test('loop r10: on a phone, turns passed over quickly leave nothing that opens the sheet over a later result', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const table = await smallPhoneFight(browser, 'Quick turns'), { mira, fold, open, aim, tapFoe, resultInView } = table
  await holdRoom(mira)
  await mira.reload()
  await mira.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  await mira.locator('.initiative-bar').waitFor()
  let passed = false
  for (let tries = 0; tries < 4 && !passed; tries++) passed = await passTurn(table, 'Galen')
  assert.equal(passed, true, 'the page saw a turn that was over at once')
  await mira.waitForTimeout(300)
  assert.deepEqual([await fold.count(), await open.count()], [0, 0], 'and shows no bar after it')
  await turnTo(table, 'Galen')
  await fold.waitFor()
  await mira.waitForTimeout(700)
  await aim()
  await tapFoe()
  await resultInView('r10-quick')
})

test('loop r10: on a phone, an action from a token\'s menu folds the open sheet for its result', { timeout: 60000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const table = await smallPhoneFight(browser, 'Menu over sheet'), { mira, command, actorId, fold, foeAt, resultInView } = table
  await command(mira, { type: 'customAction', actorId: await actorId('Galen'), action: { name: 'Javelin', cost: 'action', attack: { bonus: 3 }, target: 'enemy' } })
  await turnTo(table, 'Galen')
  await fold.waitFor()
  await mira.waitForTimeout(700)
  // Only a strip of the board is left above the open sheet: two squares from Galen.
  const [x, y] = await foeAt([[6, 7], [7, 7], [5, 7], [8, 7], [4, 7]])
  // It goes out at once, with the sheet open all the while.
  await longPress(mira, x, y)
  await mira.locator('.context-popover').getByRole('button', { name: /Javelin/ }).tap()
  await resultInView('r10-menu')
  // From the ring now around the Ghoul. Too far for a Grapple: that waits for a confirm. The sheet was opened by hand, and called off it is back.
  const grapple = async () => {
    await mira.locator('.action-wheel').getByRole('button', { name: /Grapple/ }).tap()
    const pick = mira.locator('.ab-panel-actions .primary')
    await pick.or(mira.locator('.aim-hud')).first().waitFor()
    if (await pick.count()) await pick.tap()
    await mira.locator('.aim-hud').waitFor()
  }
  await mira.locator('.action-result').getByRole('button').first().tap()
  await grapple()
  await mira.locator('.aim-hud').getByRole('button', exact('ยกเลิก')).tap()
  await fold.waitFor()
  await grapple()
  await mira.locator('.aim-hud').getByRole('button', { name: 'ยืนยัน' }).tap()
  await resultInView('r10-menu-confirm')
})

test('loop r11: on a DM\'s phone with the combat panel open, the folded sheet can be opened and the queue settled, at every size', { timeout: 120000 }, async t => {
  const browser = await edge()
  t.after(() => browser.close())
  const table = await sheetTable(browser, 'DM tab', phoneSeat), { dm, command, state, sceneId, actorId, url } = table
  const ghoul = await actorId('Ghoul'), galen = await actorId('Galen')
  const put = async (id: string, x: number, y: number) => command(dm, { type: 'move', sceneId, tokenId: (await state()).scenes[0].tokens.find(token => token.actorId === id)!.id, x, y })
  const waiting = async () => (await state()).combatQueue?.length ?? 0
  await command(dm, { type: 'sheet', actorId: ghoul, sheet: { ...blankSheet('monster'), name: 'Ghoul', hp: 900, maxHp: 900, attack: 60, damage: '1d4+2' } })
  await put(ghoul, 6, 8)
  await command(dm, { type: 'combat', sceneId, participants: [galen, ghoul] })
  await turnTo(table, 'Galen')
  const phone = await seat(browser, phoneSeat)
  phone.setDefaultTimeout(10000)
  await phone.context().addCookies(await dm.context().cookies())
  await phone.goto(url)
  await phone.locator(boardCanvas + '[data-renderer=pixi]').waitFor()
  await phone.locator('.board-status button').last().tap()
  await phone.locator('.combat-panel').waitFor()
  const open = phone.getByRole('button', exact('เปิด Action Bar')), fold = phone.getByRole('button', exact('ย่อ Action Bar'))
  /** A square with a point of the bare board on screen, well inside it, and that point from its centre. */
  const freeSquare = async () => {
    const origin = await squareAt(phone, 0, 0), size = (await squareAt(phone, 1, 0)).x - origin.x
    return phone.evaluate(({ origin, size }) => {
      for (let y = 1; y < 16; y++) for (let x = 2; x < 16; x++) for (const dy of [0, .25, -.25]) for (const dx of [0, .25, -.25]) {
        const at = document.elementFromPoint(origin.x + (x + dx) * size, origin.y + (y + dy) * size)
        if (at?.classList.contains('board-canvas')) return { x, y, dx: dx * size, dy: dy * size }
      }
    }, { origin, size })
  }
  const failures: string[] = []
  /** The tab on top and clear of its neighbours, and the card's first total (the roll to hit) in view. */
  const look = async (label: string, withCard = false) => {
    for (const [width, height] of [[360, 640], [360, 740], [390, 667], [390, 844], [412, 915]]) {
      await phone.setViewportSize({ width, height })
      await phone.waitForTimeout(300)
      const wrong = await phone.evaluate(withCard => {
        const box = (selector: string) => [...document.querySelectorAll(selector)].map(element => element.getBoundingClientRect()).find(item => item.width && item.height)
        const toggle = document.querySelector('.action-bar.collapsed .action-bar-toggle'), at = toggle?.getBoundingClientRect()
        const tab = box('.action-bar.collapsed'), card = box('.action-result'), total = box('.action-result-total')
        return [
          !(at && toggle!.contains(document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2))) && 'the tab is covered',
          ...['.damage-queue', '.action-result', '.initiative-bar', '.board-status button', '.combat-panel'].map(selector => {
            const other = box(selector)
            return tab && other && tab.left < other.right - 1 && other.left < tab.right - 1 && tab.top < other.bottom - 1 && other.top < tab.bottom - 1 && 'the tab meets ' + selector
          }),
          withCard && !(card && total) && 'no result card',
          card && total && (total.bottom > card.bottom || total.top < card.top) && 'the total is cut off'
        ].filter(Boolean)
      }, withCard)
      if (process.env.BEHOLDER_SHOTS) await phone.screenshot({ path: process.env.BEHOLDER_SHOTS + '/r11-' + label + '-' + width + 'x' + height + '.png' })
      if (wrong.length) failures.push(label + ' ' + width + 'x' + height + ': ' + wrong.join(', '))
    }
    await phone.setViewportSize({ width: 390, height: 844 })
  }
  if (await fold.count()) await fold.tap()
  await open.waitFor()
  await look('idle')
  // The monster's turn brings its token into view.
  await turnTo(table, 'Ghoul')
  await fold.waitFor()
  await phone.waitForTimeout(900)
  // A hit from the bar: its card and the queue show together. A natural 1 misses, so again until one lands.
  for (let tries = 0; tries < 5 && !await waiting(); tries++) {
    if (await open.count()) await open.tap()
    await phone.locator('.action-bar').getByRole('button', exact('Attack')).tap()
    await phone.locator('.aim-hud').waitFor()
    await phone.waitForTimeout(300)
    // Little of the board shows here while aiming: the target stands on a square in view, the monster beside it.
    const spot = await freeSquare()
    if (!spot) await shotOf(phone)('r11-no-square')
    assert.ok(spot, 'a square of the board in view')
    await put(ghoul, spot.x - 1, spot.y)
    await put(galen, spot.x, spot.y)
    await phone.waitForTimeout(500)
    const corner = await squareAt(phone, spot.x, spot.y), target = { x: corner.x + spot.dx, y: corner.y + spot.dy }
    await phone.touchscreen.tap(target.x, target.y)
    await phone.locator('.action-result-total').first().waitFor()
  }
  const settle = phone.locator('.damage-queue-list .queue-item').first().getByRole('button', exact('หัก HP'))
  await settle.waitFor()
  await look('one', true)
  // On the smallest one: the queue settles that hit, and the tab opens the sheet.
  await phone.setViewportSize({ width: 360, height: 640 })
  await phone.locator('.action-result').getByRole('button', exact('ปิดการ์ดผล')).tap()
  for (let tries = 0; tries < 12 && await waiting() < 3; tries++) await command(dm, { type: 'useAction', sceneId, actorId: ghoul, actionId: 'weapon:main', targetIds: [galen] })
  assert.equal(await waiting(), 3)
  // The button counts a hit once its dice lie still.
  try { await phone.getByRole('button', { name: 'หัก HP ทั้งหมด (3)' }).waitFor({ timeout: 30000 }) } catch (error) { await shotOf(phone)('r11-no-three'); throw error }
  await look('three')
  await phone.setViewportSize({ width: 360, height: 640 })
  await settle.tap()
  await waitInPage(phone, async url => ((await (await fetch(url)).json()).combatQueue?.length ?? 0) === 2, base + '/api/rooms/' + url.split('/').at(-1))
  assert.deepEqual(failures, [])
  await open.tap()
  await fold.waitFor()
})
