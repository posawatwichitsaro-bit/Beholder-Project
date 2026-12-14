import type { Impact } from './motion.ts'

// A damped modal response to a sharp impulse. Frequencies are in Hz,
// decay constants in milliseconds. The floor stays put as the die changes.
const plank = [[148, .28, 23], [234, .34, 19], [381, .44, 14], [628, .32, 9], [983, .27, 7], [1560, .2, 5]]
const resin = [[1160, .42, 4], [2120, .57, 2.6], [3470, .45, 1.8], [5280, .28, 1.1]]
const vary = (amount: number) => 1 + amount * (Math.random() - .5)

/** Mix the whole short throw before playback. Thin simultaneous contacts
 * in very large pools and leave headroom even for coincident transients. */
export function wood(impacts: Impact[], rate: number) {
  const data = new Float32Array(Math.ceil(((impacts.at(-1)?.time ?? 0) + .15) * rate))
  let previous = -1
  for (const { time, speed, sides, collision } of impacts) {
    if (time - previous < .005) continue
    previous = time
    const start = Math.round(time * rate)
    const size = 1 + (20 - sides) * .014
    const force = Math.min(1, (speed / 11) ** .79) * vary(.22) / size
    const pitch = size * vary(.24)
    for (const modes of collision ? [resin] : [plank, resin]) {
      for (const [frequency, level, decay] of modes) {
        const angle = 2 * Math.PI * frequency * (modes === plank ? vary(.055) : pitch) / rate
        const damping = Math.exp(-1000 / (rate * decay * vary(.32)))
        // Second-order resonator, excited once per contact.
        const a = 2 * damping * Math.cos(angle), b = damping * damping
        let x = force * level * vary(.8) * Math.sin(angle), y = 0
        const length = Math.min(data.length - start, Math.ceil(decay * rate * .006))
        for (let j = 0; j < length; j++) {
          data[start + j] += x
          const next = a * x - b * y
          y = x
          x = next
        }
      }
    }
    // Tiny asperities at the strike, then diffuse early floor reflections.
    let noise = 0
    const fade = Math.exp(-1 / (.0016 * rate))
    let amplitude = .63 * force
    for (let j = 0; j < .012 * rate; j++) {
      noise = .48 * noise + Math.random() - .5
      data[start + j] += noise * amplitude
      amplitude *= fade
    }
  }
  const delays = reflections(rate)
  let peak = 1.65
  for (let j = 0; j < data.length; j++) {
    for (const delay of delays) {
      if (j >= delay) data[j] += .097 * data[j - delay]
    }
    peak = Math.max(peak, Math.abs(data[j]))
  }
  for (let j = 0; j < data.length; j++) data[j] *= .79 / peak
  return data
}

function reflections(rate: number) {
  return [.0067, .0113, .0182, .0297].map(t => Math.round(rate * t))
}
