import { useEffect, useRef, useState } from 'react'
import type { Roll } from '../../../shared/model.ts'
import { usePrefs } from '../../state/prefs.ts'
import { diceOutcome, dieOf, faceOf } from './diceOutcome.ts'
import type { DiceOutcome } from './diceOutcome.ts'
import { playDiceSound } from './sound.ts'
import { currentPace } from '../../state/pacing.ts'
import './dice3d/reveal.css'
import { diceFor } from './dice3d/plan.ts'

type Reveal = { roll: Roll; outcome: DiceOutcome; key: number }
const shapes: Record<number, string> = {
  4: '50,6 94,88 6,88',
  6: '14,14 86,14 86,86 14,86',
  8: '50,4 94,50 50,96 6,50',
  10: '50,4 92,40 76,92 24,92 8,40',
  12: '50,4 90,30 90,72 50,96 10,72 10,30',
  20: '50,3 93,27 93,73 50,97 7,73 7,27'
}

/**
 * A short dice animation for each new roll at the table (yours and others'):
 * the die tumbles, lands on its face, then shows the total. Natural 20s burst
 * gold, natural 1s shake red. Since 0.23 there is no backdrop: the dice land on
 * the map like on a tray and the total bounces up above them. Purely visual — the dice tray and log announce
 * results to screen readers — so its text lives in CSS attributes, not the DOM.
 */
export function DiceReveal({ rolls }: { rolls: Roll[] }) {
  const sound = usePrefs(state => state.sound)
  // 3D dice unless switched off or motion is reduced (the app setting or the system one).
  const dice3d = usePrefs(state => state.dice3d && !state.reduceMotion) && !matchMedia('(prefers-reduced-motion: reduce)').matches
  const [settled, setSettled] = useState<number>()
  const [failed, setFailed] = useState<number>()
  const tray = useRef<HTMLDivElement>(null)
  const seen = useRef<Set<string> | null>(null)
  const queue = useRef<Reveal[]>([])
  const counter = useRef(0)
  const [current, setCurrent] = useState<Reveal>()

  useEffect(() => {
    // Rolls already on the table when the board opens are history, not news.
    if (!seen.current) { seen.current = new Set(rolls.map(roll => roll.id)); return }
    const fresh = rolls.filter(roll => !seen.current!.has(roll.id))
    for (const roll of fresh) {
      seen.current.add(roll.id)
      queue.current.push({ roll, outcome: diceOutcome(roll), key: ++counter.current })
    }
    queue.current = queue.current.slice(-3)
    if (!current && queue.current.length) setCurrent(queue.current.shift())
  }, [rolls])

  useEffect(() => {
    if (!current) return
    // 3D dice need time to land and be read before the reveal fades.
    const dice = diceFor(current.roll)
    const shows3d = dice3d && Boolean(dice)
    if (sound && !shows3d) playDiceSound(dice)
    const timer = setTimeout(() => setCurrent(queue.current.shift()), (current.outcome === 'normal' ? 2000 : 2900) + (shows3d ? 900 : 0))
    return () => clearTimeout(timer)
  }, [current])
  // three.js loads with the first 3D roll; a slow or failed load just leaves the flat die.
  const list = current && current.key !== failed && dice3d ? diceFor(current.roll) : undefined
  useEffect(() => {
    if (!current || !list || !tray.current) return
    let cancelled = false
    const host = tray.current
    const strike = current.roll.sourceId && current.roll.targetId && current.roll.outcome ? currentPace().strike : undefined
    const deadline = performance.now() + (strike === undefined ? 2100 : strike - 60)
    import('./dice3d/tray.ts').then(module => {
      if (cancelled) return
      host.dataset.ready = 'true'
      return module.playDice(host, list, current.outcome, sound, deadline)
    }).then(() => {
      if (!cancelled) setSettled(current.key)
    }).catch(() => {
      if (cancelled) return
      setFailed(current.key)
      if (sound) playDiceSound(list)
    })
    return () => { cancelled = true; import('./dice3d/tray.ts').then(module => module.stopDice()).catch(() => {}) }
  }, [current?.key, Boolean(list)])

  if (!current) return null
  const { roll, outcome } = current
  const sides = dieOf(roll)
  const banner = outcome === 'critical' ? 'CRITICAL!' : outcome === 'fumble' ? 'พลาดเต็ม ๆ' : ''
  return <div key={current.key} className="dice-reveal" data-outcome={outcome} data-3d={list ? 'true' : undefined} aria-hidden="true">
    <div className="dice-reveal-text" data-settled={settled === current.key || undefined}>
      {banner && <span className="dice-reveal-banner" data-text={banner} />}
      <span className="dice-reveal-total" data-text={String(roll.total)} />
      <span className="dice-reveal-who" data-text={roll.name + ' · ' + roll.label} />
    </div>
    {list ? <div className="dice-reveal-3d" ref={tray} data-dice={list.length} />
      : <div className="dice-reveal-die">
        <svg viewBox="0 0 100 100" width="76" height="76"><polygon points={shapes[sides] ?? shapes[20]} /></svg>
        <span className="dice-reveal-face" data-text={String(faceOf(roll))} />
      </div>}
  </div>
}
