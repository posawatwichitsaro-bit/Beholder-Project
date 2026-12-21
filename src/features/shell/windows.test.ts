import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dockReducer, emptyDock, escapeWindow, isOpen, isWindow, windowsToKeep } from './dock.ts'
import type { DockState } from './dock.ts'
import { detachedPlace, fitWindow, readWindows, resizeWindow, withWindows } from './windows.ts'

const place = { x: 100, y: 80, width: 400, height: 500 }
const run = (...actions: Parameters<typeof dockReducer>[1][]) => actions.reduce<DockState>(dockReducer, emptyDock)
const own = [{ type: 'open', id: 'actor', pin: true }, { type: 'detach', id: 'actor', place }] as const

test('a detached panel leaves the dock, stays put while others open, and goes back with its pin', () => {
  const out = run(...own, { type: 'open', id: 'log' }, { type: 'open', id: 'documents' })
  assert.deepEqual([out.open, out.pinned, isWindow(out, 'actor')], [['documents'], null, true])
  assert.ok(isWindow(dockReducer(out, { type: 'closeAll' }), 'actor'))
  const back = dockReducer(out, { type: 'attach', id: 'actor' })
  assert.deepEqual([back.open, back.pinned, back.windows], [['actor', 'documents'], 'actor', []])
})

test('a closed window opens again as a window; the same key closes it', () => {
  const closed = run(...own, { type: 'toggle', id: 'actor' })
  assert.equal(isOpen(closed, 'actor'), false)
  assert.ok(isWindow(dockReducer(closed, { type: 'open', id: 'actor' }), 'actor'))
})

test('putting a third panel back never closes one: the panel without room takes the window\'s place', () => {
  const out = run({ type: 'open', id: 'log' }, { type: 'detach', id: 'log', place }, { type: 'open', id: 'actor', pin: true }, { type: 'open', id: 'documents' }, { type: 'attach', id: 'log' })
  assert.deepEqual([out.open, out.pinned], [['actor', 'log'], 'actor'])
  assert.deepEqual(out.windows, [{ ...place, id: 'documents', open: true, kept: false }])
})

test('Escape closes one window at a time: the one in use, then the dock, then the front one, your own sheet last', () => {
  const both = run(...own, { type: 'open', id: 'log' }, { type: 'detach', id: 'log', place })
  assert.equal(escapeWindow(both, false), 'log')
  assert.equal(escapeWindow(both, true), undefined, 'the key cancelled something else')
  const docked = dockReducer(both, { type: 'open', id: 'documents' })
  assert.equal(escapeWindow(docked, false), undefined, 'the dock goes first')
  assert.equal(escapeWindow(docked, false, 'log'), 'log')
  assert.equal(escapeWindow(dockReducer(both, { type: 'close', id: 'log' }), false), 'actor')
})

test('closing the first sheet leaves the second where it stands, as the first', () => {
  const both = run(...own, { type: 'open', id: 'actor2' }, { type: 'close', id: 'actor' }, { type: 'promote', pin: true })
  assert.deepEqual([both.open, both.pinned, isWindow(both, 'actor')], [['actor'], 'actor', false])
})

test('a small screen folds windows into the dock and gives them all back', () => {
  const wide = run(...own, { type: 'open', id: 'log' }, { type: 'detach', id: 'log', place }, { type: 'open', id: 'documents' }, { type: 'detach', id: 'documents', place })
  const small = dockReducer(wide, { type: 'fold', narrow: true })
  assert.deepEqual([small.open, small.pinned, small.windows, small.folded!.waiting], [['actor', 'documents'], 'actor', [], ['log']])
  assert.deepEqual(windowsToKeep(small), wide.windows, 'a reload on the small screen still remembers them')
  assert.deepEqual(dockReducer(small, { type: 'fold', narrow: false }).windows, wide.windows)
  const closed = dockReducer(dockReducer(small, { type: 'close', id: 'documents' }), { type: 'fold', narrow: false })
  assert.deepEqual([isOpen(closed, 'documents'), isOpen(closed, 'log')], [false, true])
})

test('a small screen without windows changes nothing: a tucked sheet stays tucked', () => {
  const tucked = run({ type: 'open', id: 'actor', pin: true }, { type: 'tuck' })
  const { folded, windows, ...small } = dockReducer(tucked, { type: 'fold', narrow: true })
  assert.deepEqual([small, windows, folded], [tucked, [], { windows: [], waiting: [] }])
})

test('a window is always pulled back whole, with its title bar out from under the turn order', () => {
  const area = { width: 1000, height: 700 }
  assert.deepEqual(fitWindow({ x: 5000, y: 5000, width: 400, height: 500 }, area), { x: 600, y: 200, width: 400, height: 500 })
  assert.deepEqual(fitWindow({ x: -50, y: 10, width: 4000, height: 9000 }, area), { x: 0, y: 0, width: 1000, height: 700 })
  const covers = [{ left: 300, right: 700, top: 0, bottom: 110 }, { left: 300, right: 700, top: 114, bottom: 160 }]
  assert.equal(fitWindow({ x: 400, y: 0, width: 400, height: 500 }, area, covers).y, 164)
  assert.equal(fitWindow({ x: 700, y: 0, width: 300, height: 500 }, area, covers).y, 0, 'beside it, it may touch the top')
  assert.deepEqual(resizeWindow(place, 'left', -50, 900, area), { x: 50, y: 80, width: 450, height: 620 })
  assert.equal(resizeWindow(place, 'right', -900, 0, area).width, 300)
  assert.equal(detachedPlace({ ...place, y: 12, height: 680 }, [], area).height, 580, 'clear of the dice bar')
  const second = detachedPlace({ ...place, x: 560 }, [{ ...place, x: 144, y: 92 }], area)
  assert.deepEqual([second.x, second.y], [112, 120], 'beside the dock, a step off the first one')
})

test('windows are remembered per viewer and room; broken storage docks everything', () => {
  const kept = { windows: [{ ...place, id: 'log' as const, open: true, kept: false }], other: { actorId: 'owl', tab: 'spells', top: 12 } }
  assert.deepEqual(readWindows(JSON.stringify(withWindows({}, 'room:me', kept))), { 'room:me': kept })
  for (const bad of [null, '{', '[1]', '{"a":1}', '{"a":{"windows":4}}']) assert.deepEqual(readWindows(bad), {})
  assert.deepEqual(readWindows('{"a":{"windows":[null,{"id":"nope","x":1,"y":1,"width":1,"height":1},{"id":"log","x":"1","y":1,"width":1,"height":1}]}}'), { a: { windows: [] } })
})

test('what was opened or used last lies on top: the dock or the windows', () => {
  const docked = run(...own, { type: 'open', id: 'documents' })
  assert.equal(docked.dockFront, true)
  const raised = dockReducer(docked, { type: 'raise', id: 'actor' })
  assert.equal(raised.dockFront, false)
  assert.equal(dockReducer(raised, { type: 'raiseDock' }).dockFront, true)
  const closed = dockReducer(docked, { type: 'toggle', id: 'actor' })
  assert.equal(dockReducer(closed, { type: 'open', id: 'actor' }).dockFront, false, 'opened again, over the dock')
})
