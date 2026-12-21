import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dockReducer, emptyDock } from './dock.ts'
import type { DockState } from './dock.ts'
import { readKeptSheets, withKeptSheet } from './keptSheet.ts'
import { panelForShortcut, panels, panelsFor } from './panelRegistry.ts'
import { filterCommands } from './commands.ts'

const run = (...actions: Parameters<typeof dockReducer>[1][]) => actions.reduce<DockState>(dockReducer, emptyDock)

test('opening a panel replaces the previous one, like the old drawer', () => {
  assert.deepEqual(run({ type: 'open', id: 'scenes' }, { type: 'open', id: 'sheets' }).open, ['sheets'])
})

test('toggling the open panel closes it', () => {
  assert.deepEqual(run({ type: 'toggle', id: 'dice' }, { type: 'toggle', id: 'dice' }).open, [])
})

test('a pinned panel stays on top when another opens, and unpinning releases it', () => {
  const pinned = run({ type: 'open', id: 'actor' }, { type: 'pin', id: 'actor' }, { type: 'open', id: 'dice' })
  assert.deepEqual(pinned.open, ['actor', 'dice'])
  assert.deepEqual(dockReducer(pinned, { type: 'open', id: 'library' }).open, ['actor', 'library'])
  assert.deepEqual(dockReducer(pinned, { type: 'closeAll' }).open, ['actor'], 'closing panels keeps the pinned panel')
  const released = dockReducer(pinned, { type: 'pin', id: 'actor' })
  assert.deepEqual(dockReducer(released, { type: 'open', id: 'scenes' }).open, ['scenes'])
})

test('stacking keeps the current panel and adds the new one under it, at most two', () => {
  const stacked = run({ type: 'open', id: 'actor' }, { type: 'open', id: 'dice', stack: true })
  assert.deepEqual(stacked.open, ['actor', 'dice'])
  assert.deepEqual(dockReducer(stacked, { type: 'open', id: 'objects', stack: true }).open, ['actor', 'objects'])
})

test('closing a pinned panel clears the pin', () => {
  const state = run({ type: 'open', id: 'scenes' }, { type: 'pin', id: 'scenes' }, { type: 'close', id: 'scenes' })
  assert.deepEqual(state, { open: [], pinned: null, tucked: false, front: 'actor' })
})

test('since 0.07 players get the Monster Manual and the SRD item panel too, with the same shortcuts', () => {
  for (const role of ['dm', 'player'] as const) {
    assert.equal(panelForShortcut('n', role)?.id, 'manual')
    assert.equal(panelForShortcut('i', role)?.id, 'items')
  }
  assert.equal(panelForShortcut('t', 'player')?.id, 'sheets')
  // Every panel is shared except the Encounter builder (0.15), Cutscenes (0.19) and Music (0.20), which are the DM's.
  assert.deepEqual(panelsFor('player').map(panel => panel.id), panelsFor('dm').map(panel => panel.id).filter(id => id !== 'encounters' && id !== 'handouts' && id !== 'music'))
  // 0.19: เอกสาร (notes) for everyone on J; Cutscene (H) only for the DM.
  for (const role of ['dm', 'player'] as const) assert.equal(panelForShortcut('j', role)?.id, 'documents')
  assert.equal(panelForShortcut('h', 'dm')?.id, 'handouts')
  assert.equal(panelForShortcut('h', 'player'), undefined)
  assert.equal(panelForShortcut('e', 'dm')?.id, 'encounters')
  assert.equal(panelForShortcut('u', 'dm')?.id, 'music')
  assert.equal(panelForShortcut('u', 'player'), undefined)
  assert.equal(panelForShortcut('e', 'player'), undefined)
  for (const role of ['dm', 'player'] as const) assert.equal(panelForShortcut('w', role)?.id, 'world')
})

test('shortcuts are unique and never take the board keys R, V and G or the DM storeroom key M', () => {
  const keys = panels.flatMap(panel => panel.shortcut ? [panel.shortcut] : [])
  assert.equal(new Set(keys).size, keys.length)
  for (const reserved of ['R', 'V', 'G', 'M']) assert.ok(!keys.includes(reserved), reserved + ' is taken elsewhere')
})

test('the command palette matches labels and keywords, ignoring case and order', () => {
  const items = [
    { id: 'a', label: 'เปิดให้ผู้เล่น', group: 'DM', keywords: 'publish scene', run: () => {} },
    { id: 'b', label: 'ทอย d20', group: 'ลูกเต๋า', keywords: 'roll dice', run: () => {} },
    { id: 'c', label: 'Monster Manual', group: 'แผง', run: () => {} }
  ]
  assert.deepEqual(filterCommands(items, 'D20').map(item => item.id), ['b'])
  assert.deepEqual(filterCommands(items, 'scene publish').map(item => item.id), ['a'])
  assert.deepEqual(filterCommands(items, 'manual mon').map(item => item.id), ['c'])
  assert.equal(filterCommands(items, '').length, 3)
  assert.deepEqual(filterCommands(items, 'zzz'), [])
})

test('your own sheet opens pinned; Escape closes what is under it first, then the sheet', () => {
  const open = run({ type: 'open', id: 'sheets' }, { type: 'open', id: 'actor', pin: true })
  assert.deepEqual(open.open, ['actor'], 'the list it was opened from makes room')
  const both = dockReducer(open, { type: 'open', id: 'log' })
  assert.deepEqual(both.open, ['actor', 'log'])
  assert.deepEqual(dockReducer(both, { type: 'open', id: 'actor2' }).open, ['actor', 'actor2'], 'another sheet goes under it')
  const first = dockReducer(both, { type: 'escape' })
  assert.deepEqual(first.open, ['actor'])
  assert.deepEqual(dockReducer(first, { type: 'escape', busy: true }).open, ['actor'], 'Escape that cancels a placement leaves the sheet')
  assert.deepEqual(dockReducer(first, { type: 'escape' }).open, [])
})

test('Escape still leaves any other pinned panel, and closes an unpinned sheet', () => {
  assert.deepEqual(run({ type: 'open', id: 'log' }, { type: 'pin', id: 'log' }, { type: 'escape' }).open, ['log'])
  assert.deepEqual(run({ type: 'open', id: 'actor' }, { type: 'escape' }).open, [])
})

test('on a phone the sheet tucks away for another panel and comes back alone', () => {
  const open = run({ type: 'open', id: 'actor', pin: true })
  assert.equal(open.tucked, false)
  const tucked = dockReducer(open, { type: 'open', id: 'log' })
  assert.equal(tucked.tucked, true)
  assert.deepEqual(dockReducer(tucked, { type: 'show', id: 'actor' }), { open: ['actor'], pinned: 'actor', tucked: false, front: 'actor' })
  assert.equal(dockReducer(open, { type: 'closeAll' }).tucked, true)
  assert.equal(run({ type: 'open', id: 'log' }, { type: 'tuck' }).tucked, false, 'nothing to tuck without a sheet')
})

test('on a phone two open sheets take turns: showing or closing one never loses the other', () => {
  const both = run({ type: 'open', id: 'actor', pin: true }, { type: 'open', id: 'actor2' })
  assert.deepEqual([both.front, both.tucked], ['actor2', false])
  const first = dockReducer(both, { type: 'show', id: 'actor' })
  assert.deepEqual([first.open, first.front], [['actor', 'actor2'], 'actor'])
  const tucked = dockReducer(both, { type: 'tuck' })
  assert.deepEqual([tucked.open, tucked.front, tucked.tucked], [['actor', 'actor2'], 'actor2', true])
  const closed = dockReducer(both, { type: 'close', id: 'actor2' })
  assert.deepEqual([closed.open, closed.front, closed.tucked], [['actor'], 'actor', false], 'back to the first sheet')
})

test('the open sheet is remembered per room and broken storage is ignored', () => {
  const sheet = { actorId: 'lyra', pinned: true, tucked: false, tab: 'spells', top: 220 }
  const all = withKeptSheet({}, 'room:me', sheet)
  assert.deepEqual(readKeptSheets(JSON.stringify(all)), { 'room:me': sheet })
  assert.deepEqual(withKeptSheet(all, 'room:me', undefined), {})
  assert.deepEqual(readKeptSheets('{'), {})
  assert.deepEqual(readKeptSheets('[1]'), {})
  assert.deepEqual(readKeptSheets('{"a":null,"b":{"actorId":4},"c":{"actorId":"x","top":"far"}}'), { c: { actorId: 'x', pinned: false, tucked: false, top: 0 } })
  let many = {}
  for (let i = 0; i < 25; i++) many = withKeptSheet(many, 'room' + i, sheet)
  assert.equal(Object.keys(many).length, 20)
  assert.ok('room24' in many && !('room0' in many), 'the oldest rooms go first')
})
