import assert from 'node:assert/strict'
import { test } from 'node:test'
import { recordCommand, tableStatus } from './status.ts'

test('0.22 table status: command times as middle, slowest 5% and the slowest kinds; CPU and memory present', () => {
  for (let index = 1; index <= 100; index++) recordCommand(index === 100 ? 'move' : 'roll', index)
  const status = tableStatus()
  assert.equal(status.commands.count, 100)
  assert.equal(status.commands.p50, 51)
  assert.equal(status.commands.p95, 96)
  assert.equal(status.commands.max, 100)
  assert.deepEqual(status.commands.slowest[0], { type: 'move', ms: 100 })
  assert.ok(status.memory.total > 0 && status.cpu.cores > 0)
})
