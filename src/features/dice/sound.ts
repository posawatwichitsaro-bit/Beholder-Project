import type { DiceOutcome } from './diceOutcome.ts'

let context: AudioContext | undefined
const audio = () => (context ??= new AudioContext())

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

/** A soft room for the dice: a gentle compressor plus a short, warm reverb tail (built once from decaying noise). */
let diceBus: AudioNode | undefined
function bus(ctx: AudioContext) {
  if (diceBus) return diceBus
  const input = ctx.createGain()
  const compressor = ctx.createDynamicsCompressor()
  compressor.threshold.value = -20
  compressor.ratio.value = 3
  compressor.attack.value = 0.003
  compressor.release.value = 0.15
  const length = Math.floor(ctx.sampleRate * 0.45)
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate)
  for (let channel = 0; channel < 2; channel++) {
    const data = impulse.getChannelData(channel)
    for (let sample = 0; sample < length; sample++) data[sample] = (Math.random() * 2 - 1) * (1 - sample / length) ** 3
  }
  const reverb = ctx.createConvolver()
  reverb.buffer = impulse
  const wet = ctx.createGain()
  wet.gain.value = 0.22
  const warmth = ctx.createBiquadFilter()
  warmth.type = 'lowpass'
  warmth.frequency.value = 5200
  input.connect(warmth).connect(compressor).connect(ctx.destination)
  warmth.connect(reverb).connect(wet).connect(compressor)
  return diceBus = input
}

/** One die meeting felt over wood: a rounded low thock, a little click on top, and a soft hiss as it settles. */
function tap(ctx: AudioContext, out: AudioNode, at: number, loudness: number, pitch: number, length = 0.11) {
  const body = ctx.createOscillator()
  const bodyGain = ctx.createGain()
  body.type = 'triangle'
  body.frequency.setValueAtTime(pitch, at)
  body.frequency.exponentialRampToValueAtTime(pitch * 0.72, at + length)
  bodyGain.gain.setValueAtTime(0.0001, at)
  bodyGain.gain.exponentialRampToValueAtTime(loudness, at + 0.003)
  bodyGain.gain.exponentialRampToValueAtTime(0.0001, at + length)
  body.connect(bodyGain).connect(out)
  body.start(at)
  body.stop(at + length + 0.02)

  const click = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.025), ctx.sampleRate)
  const data = click.getChannelData(0)
  for (let sample = 0; sample < data.length; sample++) data[sample] = (Math.random() * 2 - 1) * (1 - sample / data.length) ** 3
  const noise = ctx.createBufferSource()
  const filter = ctx.createBiquadFilter()
  const noiseGain = ctx.createGain()
  noise.buffer = click
  filter.type = 'bandpass'
  filter.Q.value = 2.5
  filter.frequency.value = 2200 + Math.random() * 1400
  noiseGain.gain.value = loudness * 0.35
  noise.connect(filter).connect(noiseGain).connect(out)
  noise.start(at)
}

/** A short shake in the hand before the throw: tiny, quick clicks that swell and stop. */
function rattle(ctx: AudioContext, out: AudioNode, at: number) {
  for (let index = 0; index < 7; index++) {
    const when = at + index * 0.028 + Math.random() * 0.008
    tap(ctx, out, when, 0.035 + index * 0.006, 900 + Math.random() * 500, 0.03)
  }
}

/** A soft bell: a sine with a quiet octave, slow attack and long fade (for the result). */
function bell(ctx: AudioContext, out: AudioNode, at: number, note: number, loudness: number, length: number) {
  for (const [ratio, share] of [[1, 1], [2, 0.35], [3.01, 0.12]] as const) {
    const oscillator = ctx.createOscillator()
    const gain = ctx.createGain()
    oscillator.type = 'sine'
    oscillator.frequency.value = note * ratio
    gain.gain.setValueAtTime(0.0001, at)
    gain.gain.exponentialRampToValueAtTime(loudness * share, at + 0.012)
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length / ratio)
    oscillator.connect(gain).connect(out)
    oscillator.start(at)
    oscillator.stop(at + length + 0.05)
  }
}

/**
 * Dice rolled into a felt tray (synthesized, no files), smoothed in 0.23: a short
 * rattle in the hand, then rounded knocks that bounce closer together and settle with
 * one soft "thock", all through a warm little room. A natural 20 rings a rising
 * three-note bell; a natural 1 sinks with a low, muffled two-note fall.
 * Silent where audio is unavailable.
 */
export function playDiceSound(outcome: DiceOutcome) {
  try {
    const ctx = audio()
    if (ctx.state === 'suspended') void ctx.resume()
    const out = bus(ctx)
    const now = ctx.currentTime + 0.01
    rattle(ctx, out, now)
    const land = now + 0.24
    const bounces = [0, 0.15, 0.26, 0.34, 0.4, 0.44]
    bounces.forEach((offset, index) => tap(ctx, out, land + offset + Math.random() * 0.012, 0.3 * (1 - index / 8), 150 + Math.random() * 70 - index * 6))
    const settle = land + 0.5
    tap(ctx, out, settle, 0.16, 120, 0.16)
    if (outcome === 'critical') [784, 988, 1319].forEach((note, index) => bell(ctx, out, settle + 0.12 + index * 0.09, note, 0.13, 1.4))
    if (outcome === 'fumble') {
      bell(ctx, out, settle + 0.12, 220, 0.12, 0.9)
      bell(ctx, out, settle + 0.34, 165, 0.12, 1.2)
    }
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
