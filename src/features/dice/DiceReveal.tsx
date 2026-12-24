import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Roll } from '../../../shared/model.ts'
import { usePrefs } from '../../state/prefs.ts'
import { diceOutcome, dieOf, faceOf } from './diceOutcome.ts'
import type { DiceOutcome } from './diceOutcome.ts'
import { playDiceSound, prepareSound } from './sound.ts'
import { currentPace } from '../../state/pacing.ts'
import './dice3d/reveal.css'
import { diceFor, diceForAll } from './dice3d/plan.ts'
import { fadeTime, flatLanding, hold, inAttack, landsWithHp, readingTime, release, throwsOf, useWaiting } from './dice3d/waiting.ts'

async function readyTray() {
  const tray = await import('./dice3d/tray.ts')
  await tray.prepareDice()
  return tray
}

type Reveal = { roll: Roll; mates: Roll[]; outcome: DiceOutcome; key: number }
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
 * the map like on a tray and the total bounces up above them. While 3D dice are
 * on their way their roll is on hold (dice3d/waiting.ts): the small label by the board
 * and the roll's line in the lists appear with the total. Purely visual — the dice tray and log announce
 * results to screen readers — so its text lives in CSS attributes, not the DOM.
 */
export function DiceReveal({ rolls }: { rolls: Roll[] }) {
  const sound = usePrefs(state => state.sound)
  // Dice move unless motion is reduced (the app setting or the system one); 3D unless that is switched off too.
  const animate = !usePrefs(state => state.reduceMotion) && !matchMedia('(prefers-reduced-motion: reduce)').matches
  const dice3d = usePrefs(state => state.dice3d) && animate
  useEffect(() => {
    if (!dice3d) return
    // Let the table paint first. A roll arriving sooner starts the same work immediately.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => { void readyTray().catch(() => {}) })
    })
    return () => cancelAnimationFrame(frame)
  }, [dice3d])
  useEffect(() => sound ? prepareSound() : undefined, [sound])
  const [settled, setSettled] = useState<number>()
  const [failed, setFailed] = useState<number>()
  const [leaving, setLeaving] = useState<number>()
  const settledAt = useRef(0)
  const tray = useRef<HTMLDivElement>(null)
  const seen = useRef<Set<string> | null>(null)
  const queue = useRef<Reveal[]>([])
  const [queued, setQueued] = useState(false)
  const counter = useRef(0)
  const [current, setCurrent] = useState<Reveal>()
  const next = () => { setCurrent(queue.current.shift()); setQueued(queue.current.length > 0) }
  // A roll is out once its dice here are done; damage already taken off also waits for its HP drop.
  const pacing = useRef(new Set<string>())
  const landed = useRef(new Set<string>())
  const land = ({ roll, mates }: Pick<Reveal, 'roll' | 'mates'>) => {
    const ids = [roll, ...mates].map(item => item.id)
    for (const id of ids) landed.current.add(id)
    release(ids.filter(id => !pacing.current.has(id)))
  }

  // Before the paint, so an open history never shows a new total for a frame.
  useLayoutEffect(() => {
    // Rolls already on the table when the board opens are history, not news.
    if (!seen.current) { seen.current = new Set(rolls.map(roll => roll.id)); return }
    const fresh = rolls.filter(roll => !seen.current!.has(roll.id))
    if (!fresh.length) return
    for (const roll of fresh) seen.current.add(roll.id)
    const waiting = throwsOf(fresh).map(({ roll, mates }) => ({ roll, mates, outcome: mates.length ? 'normal' as const : diceOutcome(roll), key: ++counter.current }))
    queue.current.push(...waiting)
    // 0.32.1: every roll whose dice move on this screen waits for them, 3D or flat (Codex QA: results showed mid-roll).
    if (animate) hold(fresh.map(roll => roll.id))
    if (current) setQueued(true)
    else next()
  }, [rolls])
  // Damage already taken off on arrival comes out with the HP drop on the board, and never before its own dice here are done
  // (0.32.1 retest: the HP line showed while the damage dice had not even started).
  // Each hit is paced once: a later snapshot while its dice still roll must not start its clock again.
  // One the DM takes from the queue has no clock: it comes out with its dice, and HP follows (loop r3).
  const paced = useRef(new Set<string>())
  useLayoutEffect(() => {
    for (const roll of rolls) if (roll.applied === false) paced.current.add(roll.id)
    const hits = rolls.filter(roll => landsWithHp(roll) && useWaiting.getState().ids.has(roll.id) && !paced.current.has(roll.id)).map(roll => roll.id)
    if (!hits.length) return
    for (const id of hits) { pacing.current.add(id); paced.current.add(id) }
    setTimeout(() => {
      for (const id of hits) pacing.current.delete(id)
      release(hits.filter(id => landed.current.has(id)))
    }, currentPace().damage)
  }, [rolls])
  useEffect(() => () => release([...seen.current ?? []]), [])

  const list = current && current.key !== failed && dice3d ? diceForAll([current.roll, ...current.mates]) : undefined
  const attack = Boolean(current && inAttack(current.roll))
  const rolling = Boolean(list) && settled !== current?.key
  // The result is out with the total: when the 3D dice rest, or when the flat die has landed.
  useEffect(() => { if (current && list && !rolling) land(current) }, [current, rolling])
  useEffect(() => {
    if (!current || list) return
    const timer = setTimeout(() => land(current), flatLanding)
    return () => { clearTimeout(timer); land(current) }
  }, [current?.key, Boolean(list)])
  const celebrate = Boolean(current && current.outcome !== 'normal')
  const fixed = Boolean(current && !list)
  useEffect(() => {
    if (!fixed) return
    const timer = setTimeout(next, celebrate ? 2900 : 2000)
    return () => clearTimeout(timer)
  }, [current, fixed])
  // Keep the usual attack cadence, but never advance past a slow first throw.
  const startedAt = useRef(0)
  useEffect(() => {
    if (!current || fixed || rolling || leaving === current.key) return
    const leaveAt = attack
      ? Math.max(startedAt.current + (celebrate ? 3350 : 2450), settledAt.current + 650)
      : settledAt.current + readingTime(celebrate, queued)
    const left = leaveAt - performance.now()
    const timer = setTimeout(() => setLeaving(current.key), Math.max(0, left))
    return () => clearTimeout(timer)
  }, [current, fixed, rolling, queued])
  useEffect(() => {
    if (!current || leaving !== current.key) return
    const timer = setTimeout(next, fadeTime)
    return () => clearTimeout(timer)
  }, [current, leaving])
  useEffect(() => {
    if (current && sound && !list && current.key !== failed) playDiceSound(diceFor(current.roll))
  }, [current])
  useEffect(() => {
    if (!current || !list || !tray.current) return
    let cancelled = false
    const host = tray.current
    startedAt.current = performance.now()
    // The d20 of an attack rests just before the strike. Damage dice, and throws with more rolls waiting, stay short.
    const behind = queue.current.length
    const budget = attack
      ? current.roll.outcome ? currentPace().strike - 60 : 1750
      : behind > 2 ? 1050 : behind ? 2000 : undefined
    const deadline = budget === undefined ? undefined : performance.now() + budget
    const settle = () => {
      if (cancelled) return
      settledAt.current = performance.now()
      setSettled(current.key)
    }
    const fail = () => {
      if (cancelled) return
      setFailed(current.key)
      if (sound) playDiceSound(list)
    }
    let stop: (() => void) | undefined
    readyTray().then(module => {
      if (cancelled) return
      stop = module.stopDice
      host.dataset.ready = 'true'
      return module.playDice(host, list, current.outcome, sound, deadline)
    }).then(settle).catch(fail)
    return () => { cancelled = true; stop?.() }
  }, [current?.key, Boolean(list)])

  if (!current) return null
  const { roll, mates, outcome } = current
  const sides = dieOf(roll)
  // Asks (`cast`) all show the same DC; a long row of totals is read in the queue and the history instead.
  const totals = roll.cast || !mates.length ? String(roll.total) : mates.length < 5 ? [roll, ...mates].map(item => item.total).join(' · ') : mates.length + 1 + ' ผล'
  const banner = outcome === 'critical' ? 'CRITICAL!' : outcome === 'fumble' ? 'พลาดเต็ม ๆ' : ''
  return <div key={current.key} className="dice-reveal" data-still={!animate || undefined} data-outcome={rolling ? 'normal' : outcome} data-3d={list ? 'true' : undefined}
    data-stage={fixed ? undefined : leaving === current.key ? 'leaving' : 'staying'} aria-hidden="true">
    <div className="dice-reveal-text" data-settled={settled === current.key || undefined}>
      {banner && <span className="dice-reveal-banner" data-text={banner} />}
      <span className="dice-reveal-total" data-text={totals}>{list && <i />}</span>
      <span className="dice-reveal-who" data-text={roll.name + ' · ' + roll.label + (mates.length ? ' และอีก ' + mates.length + ' ตัว' : '')} />
    </div>
    {list ? <div className="dice-reveal-3d" ref={tray} data-dice={list.length} />
      : <div className="dice-reveal-die">
        <svg viewBox="0 0 100 100" width="76" height="76"><polygon points={shapes[sides] ?? shapes[20]} /></svg>
        <span className="dice-reveal-face" data-text={String(faceOf(roll))} />
      </div>}
  </div>
}
