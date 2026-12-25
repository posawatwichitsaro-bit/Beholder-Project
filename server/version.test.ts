import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { appVersion, releaseName } from '../shared/version.ts'

test('the shown release matches package.json', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
  assert.equal(releaseName('0.12.0'), '0.12')
  assert.equal(releaseName('0.32.1'), '0.32.1')
  assert.equal(releaseName('0.32.2'), '0.32.2')
  assert.equal(releaseName('0.32.3'), '0.32.3')
  assert.equal(releaseName('0.32.4'), '0.32.4')
  assert.equal(releaseName('0.32.5'), '0.32.5')
  assert.equal(releaseName('0.32.6'), '0.32.6')
  assert.equal(releaseName('0.32.7'), '0.32.7')
  assert.equal(releaseName('0.32.8'), '0.32.8')
  assert.equal(releaseName('0.32.9'), '0.32.9')
  assert.equal(appVersion, releaseName(pkg.version))
})
