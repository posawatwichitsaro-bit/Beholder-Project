import assert from 'node:assert/strict'
import { test } from 'node:test'

/** A page with only what opening the sound needs. The module keeps one context, so each test loads its own copy. */
async function page(name: string, pressed: boolean) {
  const target = new EventTarget()
  const idle = new Map<number, () => void>()
  const state = { opened: 0, activation: { hasBeenActive: pressed } }
  let id = 0
  const window = Object.assign(target, {
    requestIdleCallback: (work: () => void) => { idle.set(++id, work); return id },
    cancelIdleCallback: (key: number) => { idle.delete(key) }
  })
  Object.defineProperty(globalThis, 'window', { value: window, configurable: true })
  Object.defineProperty(globalThis, 'navigator', { value: { userActivation: state.activation }, configurable: true })
  Object.defineProperty(globalThis, 'AudioContext', { value: class { constructor() { state.opened++ } }, configurable: true })
  const { prepareSound } = await import('./sound.ts?' + name) as typeof import('./sound.ts')
  return {
    state, prepareSound,
    press: (type = 'pointerup') => { target.dispatchEvent(new Event(type)) },
    rest: () => { const work = [...idle.values()]; idle.clear(); for (const run of work) run() }
  }
}

test('sound opens once, in a quiet moment after the first press', async () => {
  const { state, prepareSound, press, rest } = await page('press', false)
  prepareSound()
  rest()
  press('keyup') // Escape does not count as a press for the browser.
  rest()
  assert.equal(state.opened, 0)
  state.activation.hasBeenActive = true
  press()
  assert.equal(state.opened, 0, 'never inside the press itself')
  rest()
  assert.equal(state.opened, 1)
  press()
  prepareSound()
  press()
  rest()
  assert.equal(state.opened, 1)
})

test('sound opens without another press when the page was already used, and not at all once called off', async () => {
  const used = await page('used', true)
  used.prepareSound()
  used.rest()
  assert.equal(used.state.opened, 1)

  const muted = await page('muted', true)
  muted.prepareSound()()
  muted.rest()
  muted.press()
  muted.rest()
  assert.equal(muted.state.opened, 0)
})
