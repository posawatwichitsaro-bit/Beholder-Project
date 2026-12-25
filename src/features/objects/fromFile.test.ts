import { test } from 'node:test'
import assert from 'node:assert/strict'
import { footprint, objectFrom } from './fromFile.ts'
import { uploadEach } from '../library/uploadEach.ts'

test('an object from a picture file is named after it and keeps its shape', () => {
  assert.deepEqual(footprint(600, 300), { width: 2, height: 1 })
  assert.deepEqual(footprint(200, 260), { width: 1, height: 1.4 })
  assert.deepEqual(footprint(9000, 30), { width: 50, height: 1 })
  const wagon = objectFrom('Old wagon.v2.png', 'data:image/webp;base64,AA', { width: 600, height: 300 }, false)
  assert.deepEqual([wagon.name, wagon.kind, 'nameHidden' in wagon], ['Old wagon.v2', 'prop', false])
  assert.equal(objectFrom('.png', '', { width: 1, height: 1 }, true).name, 'Object')
  assert.equal(objectFrom('a.png', '', { width: 1, height: 1 }, true).nameHidden, true)
})

test('a file that fails is named and the others still go', async () => {
  const told: string[] = [], sent: string[] = []
  const failed = await uploadEach([new File([], 'a.png'), new File([], 'b.png'), new File([], 'c.png')], text => told.push(text), async file => {
    if (file.name === 'b.png') throw new Error('พัง')
    sent.push(file.name)
  })
  assert.deepEqual([sent, failed, told.at(-1)], [['a.png', 'c.png'], 'b.png: พัง', 'อัปโหลดแล้ว 2 รูป'])
})
