import type { Die } from './dice3d/plan.ts'

let context: AudioContext | undefined
const audio = () => (context ??= new AudioContext())

/**
 * Opening the audio device blocks the page once, for a tenth of a second or so. Do it in a quiet moment after the
 * first press, not in the middle of the first throw. A sound that comes sooner still opens it itself.
 * Before a press the browser would keep it silent, so wait for one. Returns a way to call it off.
 */
export function prepareSound() {
  let idle: number | undefined
  const open = () => {
    if (context || navigator.userActivation?.hasBeenActive === false) return
    stop()
    const work = () => { try { audio() } catch { /* audio unavailable */ } }
    idle = window.requestIdleCallback ? window.requestIdleCallback(work) : window.setTimeout(work, 200)
  }
  const stop = () => {
    window.removeEventListener('pointerup', open)
    window.removeEventListener('keyup', open)
    if (idle !== undefined) (window.cancelIdleCallback ?? window.clearTimeout)(idle)
  }
  if (context) return stop
  window.addEventListener('pointerup', open)
  window.addEventListener('keyup', open)
  if (navigator.userActivation?.hasBeenActive) open()
  return stop
}

/** One woody knock: a short pitched thump with a little filtered noise on top. */
function knock(ctx: AudioContext, at: number, loudness: number, pitch: number) {
  const body = ctx.createOscillator()
  const bodyGain = ctx.createGain()
  body.type = 'sine'
  body.frequency.setValueAtTime(pitch, at)
  body.frequency.exponentialRampToValueAtTime(pitch * 0.6, at + 0.06)
  bodyGain.gain.setValueAtTime(0.0001, at)
  bodyGain.gain.exponentialRampToValueAtTime(loudness, at + 0.004)
  bodyGain.gain.exponentialRampToValueAtTime(0.0001, at + 0.08)
  body.connect(bodyGain).connect(ctx.destination)
  body.start(at)
  body.stop(at + 0.1)

  const length = 0.04
  const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * length), ctx.sampleRate)
  const data = buffer.getChannelData(0)
  for (let sample = 0; sample < data.length; sample++) data[sample] = (Math.random() * 2 - 1) * (1 - sample / data.length) ** 2
  const noise = ctx.createBufferSource()
  const filter = ctx.createBiquadFilter()
  const noiseGain = ctx.createGain()
  noise.buffer = buffer
  filter.type = 'lowpass'
  filter.frequency.value = 1400 + Math.random() * 600
  noiseGain.gain.value = loudness * 0.6
  noise.connect(filter).connect(noiseGain).connect(ctx.destination)
  noise.start(at)
}

function tone(ctx: AudioContext, at: number, from: number, to: number, length: number, type: OscillatorType, loudness: number) {
  const oscillator = ctx.createOscillator()
  const gain = ctx.createGain()
  oscillator.type = type
  oscillator.frequency.setValueAtTime(from, at)
  oscillator.frequency.exponentialRampToValueAtTime(to, at + length * 0.8)
  gain.gain.setValueAtTime(0.0001, at)
  gain.gain.exponentialRampToValueAtTime(loudness, at + 0.02)
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length)
  oscillator.connect(gain).connect(ctx.destination)
  oscillator.start(at)
  oscillator.stop(at + length + 0.05)
}

/** The tray supplies its loaded synthesizer so impact timing never waits for a fetch. */
export function playDiceSound(throwSamples?: Die[] | ((rate: number) => Float32Array<ArrayBuffer>)) {
  try {
    const ctx = audio()
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
    const play = (samples: Float32Array<ArrayBuffer>) => {
      const buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate)
      buffer.copyToChannel(samples, 0)
      const source = ctx.createBufferSource()
      source.buffer = buffer
      source.connect(ctx.destination)
      source.start()
    }
    if (typeof throwSamples === 'function') play(throwSamples(ctx.sampleRate))
    else void import('./dice3d/wood.ts').then(({ wood }) => {
      // The flat reveal has a shorter CSS animation and no WebGL timeline.
      const contacts = (throwSamples ?? [{ sides: 20 }]).flatMap(({ sides }) => {
        const offset = .1 * Math.random()
        return [.12, .35, .46, .515].map((time, i) => ({ time: time + offset, speed: 11 * .48 ** i, sides }))
      })
      play(wood(contacts.sort((a, b) => a.time - b.time), ctx.sampleRate))
    }).catch(() => {})
  } catch { /* audio unavailable */ }
}

/** "Your turn": two quick rising bell notes. */
export function playTurnSound() {
  try {
    const ctx = audio()
    const now = ctx.currentTime
    tone(ctx, now, 523, 530, 0.35, 'triangle', 0.18)
    tone(ctx, now + 0.16, 784, 790, 0.5, 'triangle', 0.2)
  } catch { /* audio unavailable */ }
}

/** End of an encounter: a soft major chord that swells and fades. */
export function playEncounterEndSound() {
  try {
    const ctx = audio()
    const now = ctx.currentTime
    for (const [index, note] of [392, 494, 587, 784].entries()) tone(ctx, now + index * 0.07, note, note, 1.4, 'sine', 0.09)
  } catch { /* audio unavailable */ }
}

/** A burst of filtered noise whose filter sweeps from `from` to `to` Hz: whooshes, swishes and scrapes. */
function swish(ctx: AudioContext, at: number, length: number, from: number, to: number, loudness: number, type: BiquadFilterType = 'bandpass', attack = 0.03) {
  const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * length), ctx.sampleRate)
  const data = buffer.getChannelData(0)
  for (let sample = 0; sample < data.length; sample++) data[sample] = Math.random() * 2 - 1
  const noise = ctx.createBufferSource()
  const filter = ctx.createBiquadFilter()
  const gain = ctx.createGain()
  noise.buffer = buffer
  filter.type = type
  filter.Q.value = 1.2
  filter.frequency.setValueAtTime(from, at)
  filter.frequency.exponentialRampToValueAtTime(to, at + length)
  gain.gain.setValueAtTime(0.0001, at)
  gain.gain.exponentialRampToValueAtTime(loudness, at + attack)
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length)
  noise.connect(filter).connect(gain).connect(ctx.destination)
  noise.start(at)
}

/** A struck metal plate: a few inharmonic partials that ring and fade ("เปร้ง"). */
function clang(ctx: AudioContext, at: number, loudness: number) {
  const base = 480 + Math.random() * 120
  for (const [index, ratio] of [1, 2.76, 5.4, 8.93].entries()) {
    tone(ctx, at, base * ratio, base * ratio * 0.995, 0.9 - index * 0.15, 'sine', loudness / (index + 1.5))
  }
  swish(ctx, at, 0.05, 6000, 3000, loudness * 0.8, 'highpass', 0.002)
}

export type MissKind = 'dodge' | 'parry'

/**
 * An attack landing or missing (0.18), synthesized like the dice:
 *   hit      · a blade swish, then a heavy cut with a low thump
 *   critical · the same, harder, with a second, deeper blow
 *   miss     · a soft "ฟุบ" whoosh past (dodge), or a ringing "เปร้ง" off a shield (parry)
 */
export function playStrikeSound(outcome: 'hit' | 'miss' | 'critical', miss: MissKind = 'dodge', ranged = false) {
  try {
    const ctx = audio()
    const now = ctx.currentTime
    swish(ctx, now, ranged ? 0.22 : 0.14, ranged ? 2400 : 900, ranged ? 900 : 3200, ranged ? 0.12 : 0.18)
    const impact = now + (ranged ? 0.2 : 0.11)
    if (outcome === 'miss') {
      if (miss === 'parry') clang(ctx, impact, 0.32)
      else swish(ctx, impact - 0.04, 0.3, 1500, 350, 0.22, 'bandpass', 0.06)
      return
    }
    const heavy = outcome === 'critical' ? 1.5 : 1
    swish(ctx, impact, 0.09, 2600, 700, 0.3 * heavy, 'bandpass', 0.004)
    tone(ctx, impact, 140, 55, 0.22, 'sine', 0.38 * heavy)
    knock(ctx, impact + 0.01, 0.25 * heavy, 110)
    if (outcome === 'critical') {
      tone(ctx, impact + 0.09, 95, 40, 0.35, 'sine', 0.42)
      swish(ctx, impact + 0.08, 0.2, 1800, 400, 0.25, 'bandpass', 0.004)
    }
  } catch { /* audio unavailable */ }
}
