import { Footprints } from 'lucide-react'
import { useHudHeight } from '../../ui/useHudHeight.ts'
import { feetMoved } from '../../../shared/movement.ts'
import { speedAllowance } from '../../../shared/actions.ts'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { CSSProperties } from 'react'
import { ChevronLeft, ChevronRight, HeartPulse, Star } from 'lucide-react'
import { nextLivingTurn } from '../../../shared/model.ts'
import type { Actor, Scene, Snapshot } from '../../../shared/model.ts'
import { CrossedSwordsIcon, HpBar } from '../../ui/index.ts'
import { tokenInitials } from '../board/tokenAppearance.ts'
import { ConditionBadges } from './ConditionBadges.tsx'
import { usePrefs } from '../../state/prefs.ts'
import { playTurnSound } from '../dice/sound.ts'
import { MoveHandle, useMovable } from '../../ui/index.ts'
import { acOf, hasCondition } from '../../../shared/effects.ts'
import { TurnChips } from './TurnChips.tsx'
import { downTag } from './downTag.ts'
import { foesDown } from './foesDown.ts'
import { econGlyph, econText } from './economyText.ts'
import { actionCount, attacksPerAction, freshUse } from '../../../shared/economy.ts'
import { hiddenLayer, layerOf } from '../../../shared/layers.ts'
import type { Send } from '../../state/useCommand.ts'
import { isSideways } from '../actions/prefs.ts'

const onTurnedPhone = (told: () => void) => {
  const query = matchMedia('(max-height: 500px) and (orientation: landscape)')
  query.addEventListener('change', told)
  return () => query.removeEventListener('change', told)
}

/**
 * The turn order across the top of the map while a fight is on.
 * The current combatant is larger with an ember ring; the next one is marked.
 * Clicking a portrait centres the camera for you only. The DM also gets
 * back / next controls, and the end of the fight once every foe is down
 * (an offer: nothing ends by itself). A new round flashes "รอบที่ N" over the map.
 */
export function InitiativeBar({ scene, room, focus, send }: {
  scene: Scene; room: Snapshot; focus: (actorId: string) => void; send: Send
}) {
  const fight = scene.combat!
  const movable = useMovable('initiative-bar')
  const dm = room.me.role === 'dm'
  const list = useRef<HTMLOListElement>(null)
  const rail = useHudHeight<HTMLElement>('--initiative-height')
  const [roundFlash, setRoundFlash] = useState<number>()
  const lastRound = useRef(fight.round)
  useEffect(() => {
    list.current?.querySelector('[aria-current=step]')?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [fight.turn, fight.round])
  // 0.31 (QA E): mark which ends can still scroll, so a coin cut by the edge fades out as "more this way".
  useEffect(() => {
    const el = list.current
    if (!el) return
    const mark = () => {
      el.dataset.more = [el.scrollLeft > 1 ? 'start' : '', el.scrollLeft + el.clientWidth < el.scrollWidth - 1 ? 'end' : ''].filter(Boolean).join(' ')
    }
    mark()
    el.addEventListener('scroll', mark, { passive: true })
    const observer = new ResizeObserver(mark)
    observer.observe(el)
    return () => { el.removeEventListener('scroll', mark); observer.disconnect() }
  }, [fight.order.length])
  useEffect(() => {
    if (fight.round === lastRound.current) return
    lastRound.current = fight.round
    setRoundFlash(fight.round)
    const timer = setTimeout(() => setRoundFlash(undefined), 1800)
    return () => clearTimeout(timer)
  }, [fight.round])
  const next = nextLivingTurn(fight, id => room.publicActors.find(actor => actor.id === id)?.hp === 0 &&
    room.publicActors.find(actor => actor.id === id)?.kind === 'monster')
  const owned = new Set(room.actors.map(actor => actor.id))
  // HP waits for its moment: `room` is the held one (state/pacing.ts, useHeldRoom in Table).
  const playing = fight.order[fight.turn]?.actorId
  // The shown HP decides, so the offer never tells a result before this screen's dice rest.
  const won = dm && scene.id === room.activeSceneId && foesDown(fight, room.actors, room.me.id)
  const [ending, setEnding] = useState(false)
  // One press ends the fight, so the button never comes up where another one was: under the coins, or on a sideways
  // phone, whose bar has no room for that, on the board beside the board tools. No button of the bar moves.
  const short = useSyncExternalStore(onTurnedPhone, isSideways)
  const endOffer = won && <button type="button" className={'initiative-won' + (short ? ' apart' : '')} disabled={ending}
    onClick={() => { setEnding(true); void send({ type: 'end' }).finally(() => setEnding(false)) }}><span>ศัตรูล้มหมดแล้ว ·</span> <span>จบการต่อสู้</span></button>
  // The DM gets every sheet, a player only their own: so each sees the counters of a creature they run.
  const playingSheet = room.actors.find(actor => actor.id === playing)
  const moved = playingSheet && playing ? { used: feetMoved(scene, playing), speed: speedAllowance(playingSheet, fight, room.settings?.encumbrance !== false) } : undefined
  // 0.31 QA: the same "what is left" as the Action Bar and the turn banner, in the same symbols.
  const left = playingSheet && playing ? (() => {
    const use = { ...freshUse(), ...fight.uses?.[playing] }
    const actions = actionCount(use, attacksPerAction(playingSheet))
    return { action: actions.allowed - actions.used, allowed: actions.allowed, bonus: 1 - use.bonus, reaction: Boolean(use.reaction) }
  })() : undefined

  return <>
    <aside ref={rail} className={'initiative-bar' + (won && !short ? ' won' : '')} aria-labelledby="turn-initiative-title" {...movable}>
      <MoveHandle id="initiative-bar" label="แถบลำดับเทิร์น" />
      <div className="initiative-emblem">
        <CrossedSwordsIcon size={24} />
        <h2 id="turn-initiative-title" className="bh-visually-hidden">Turn Initiative</h2>
        <span className="initiative-label" aria-hidden="true">การต่อสู้</span>
        <span className="initiative-round">รอบ {fight.round}</span>
      </div>
      {!short && endOffer}
      {dm && <button type="button" className="initiative-step" aria-label="ย้อนเทิร์น" title="ย้อนเทิร์น"
        onClick={() => void send({ type: 'previousTurn', sceneId: scene.id })}><ChevronLeft size={18} aria-hidden="true" /></button>}
      <ol ref={list}>{fight.order.map(({ actorId, initiative }, index) => {
        const actor = room.publicActors.find(item => item.id === actorId)
        if (!actor) return null
        const active = index === fight.turn
        const hp = actor.hp
        const privateVitals = actor.hpHidden || (!dm && actor.kind === 'monster')
        const upNext = !active && next?.turn === index
        const tokenIndex = scene.tokens.findIndex(token => token.actorId === actorId)
        const side = actor.kind === 'monster' ? 'foe' : 'ally'
        const unseen = hasCondition(actor, 'Invisible')
        // 0.21: the DM sees who is still hidden on a layer (players do not get them at all).
        const token = scene.tokens.find(item => item.actorId === actorId)
        const layerHidden = dm && token && hiddenLayer(scene.layers, layerOf(token))
        return <li key={actorId}>
          <button type="button" aria-current={active ? 'step' : undefined} disabled={tokenIndex < 0} onClick={() => focus(actorId)}
            data-side={side} className={'initiative-entry' + (actor.hp === 0 ? ' turn-down' : '') + (owned.has(actorId) && !dm ? ' mine' : '')}
            style={{ '--_rim': side === 'foe' ? 'var(--bh-crimson)' : 'var(--bh-hp-ally)' } as CSSProperties}
            aria-label={tokenIndex < 0 ? actor.name + (unseen ? ' · มองไม่เห็น' : ' · ไม่มี Token ในฉาก') : 'ไปที่ Token ' + actor.name}
            title={actor.name + ' · Initiative ' + initiative + (privateVitals ? '' : ' · HP ' + hp + '/' + actor.maxHp)}>
            <span className="initiative-tag" aria-hidden="true">{downTag(active ? 'เล่น' : upNext ? 'ถัดไป' : '', actor.hp === 0, privateVitals)}</span>
            <span className="initiative-portrait" aria-hidden="true">{actor.portrait ? <img src={actor.portrait} alt="" /> : tokenInitials(actor.name)}</span>
            <HpBar hp={hp} max={actor.maxHp} side={side} label={'HP ของ ' + actor.name} height={4} secret={privateVitals} />
            <span className="initiative-name">{actor.name}{unseen && <small className="initiative-unseen"> · มองไม่เห็น</small>}{layerHidden && <small className="initiative-unseen"> · ซ่อน (DM)</small>}</span>
            {active && playingSheet && !privateVitals && <span className="initiative-vitals">HP {hp}/{actor.maxHp} · AC {acOf(playingSheet)}</span>}
            {/* 0.20: the DM sees how far the creature in play has moved (players get only their own sheets). */}
            {active && left && <small className={'initiative-econ' + (left.action < 0 || left.bonus < 0 ? ' over' : '')} title={[econText.action(left.action, left.allowed), econText.bonus(left.bonus), econText.reaction(left.reaction)].join(' · ')}>
              <span aria-hidden="true">เหลือ {econGlyph.action}{Math.max(0, left.action)} {econGlyph.bonus}{Math.max(0, left.bonus)} {econGlyph.reaction}{left.reaction ? 0 : 1}</span>
              <span className="bh-visually-hidden">{econText.action(left.action, left.allowed)} · {econText.bonus(left.bonus)} · {econText.reaction(left.reaction)}</span></small>}
            {active && moved && <small className={'initiative-moved' + (moved.used > moved.speed ? ' over' : '')} title={econText.move(moved.speed - moved.used, moved.speed)}><Footprints className="bh-movement" size={14} aria-hidden="true" /> {dm && actor.kind === 'monster'
              ? econText.moved(moved.used, moved.speed) : econText.move(moved.speed - moved.used, moved.speed)}</small>}
            {(actor.conditions || actor.effects?.length) ? <ConditionBadges creature={actor} max={2} size={11} /> : null}
            <b className="initiative-score">{initiative}</b>
          </button>
        </li>
      })}</ol>
      {dm && <button type="button" className="initiative-step" aria-label="ไปเทิร์นถัดไป" title="ไปเทิร์นถัดไป"
        onClick={() => void send({ type: 'next', sceneId: scene.id })}><ChevronRight size={18} aria-hidden="true" /></button>}
    </aside>
    {short && endOffer}
    {roundFlash && <div className="round-flash" aria-hidden="true" data-text={'รอบที่ ' + roundFlash} />}
  </>
}

const downText: Record<Actor['life'], string> = { active: 'ถึงเทิร์นของคุณ', dying: 'คุณล้มอยู่', stable: 'คุณหมดสติ อาการคงที่', dead: 'เสียชีวิตแล้ว' }

/** In place of the Action chips while dying: the Death Save of this turn, and how many passed and failed so far. */
function DeathSave({ actor, rolled, roll }: { actor: Actor; rolled: boolean; roll: () => Promise<boolean> }) {
  const [sending, setSending] = useState(false)
  const pips = (kind: 'pass' | 'fail', count: number) => <span className={'death-pips ' + kind}>{kind === 'pass' ? 'ผ่าน' : 'พลาด'}
    {[1, 2, 3].map(index => <i key={index} data-on={index <= count || undefined} />)}</span>
  return <span className="turn-banner-down">
    <button type="button" className="turn-banner-save" disabled={rolled || sending}
      onClick={() => { setSending(true); void roll().finally(() => setSending(false)) }}>{rolled ? 'ทอย Death Save แล้ว' : 'ทอย Death Save'}</button>
    <span className="death-saves" role="img" aria-label={'Death Save · ผ่าน ' + actor.successes + '/3 · พลาด ' + actor.failures + '/3'}>
      {pips('pass', actor.successes)}{pips('fail', actor.failures)}</span>
  </span>
}

/** "ถึงเทิร์นของคุณ" for the player whose character is up, with their own End Turn button. */
export function TurnBanner({ scene, room, send }: { scene: Scene; room: Snapshot; send: Send }) {
  const fight = scene.combat!
  const current = fight.order[fight.turn]
  const bannerMovable = useMovable('turn-banner')
  const mine = room.me.role !== 'dm' ? room.actors.find(actor => actor.id === current.actorId) : undefined
  // A chime when your turn starts (once per turn, not on reconnect into the same turn).
  const turnKey = mine ? scene.id + ':' + fight.round + ':' + fight.turn : ''
  const heard = useRef('')
  useEffect(() => {
    if (!turnKey || heard.current === turnKey) return
    const first = heard.current === ''
    heard.current = turnKey
    // On a fresh load mid-turn stay quiet, except when the fight has just begun with your turn.
    if ((!first || (fight.round === 1 && fight.turn === 0)) && usePrefs.getState().sound) playTurnSound()
  }, [turnKey])
  const banner = useHudHeight<HTMLDivElement>('--banner-height', Boolean(mine))
  if (!mine) return null
  // `room` is the held one: a Death Save's outcome shows here once its dice are done on this screen.
  const Icon = mine.life === 'active' ? Star : HeartPulse
  return <div ref={banner} className="turn-banner" role="status" {...bannerMovable}>
    <MoveHandle id="turn-banner" label="ป้ายถึงเทิร์น" />
    <Icon className="turn-banner-star" size={16} aria-hidden="true" />
    <span className="turn-banner-text">{downText[mine.life]}, {mine.name}</span>
    {mine.life === 'active' && <TurnChips actor={mine} scene={scene} command={command => send({ ...command, sceneId: scene.id })} compact />}
    {mine.life === 'dying' && <DeathSave actor={mine} rolled={fight.deathSaveAt === fight.round + ':' + mine.id}
      roll={() => send({ type: 'sheetRoll', rollType: 'death', sceneId: scene.id, actorId: mine.id })} />}
    <button type="button" className="turn-banner-end" onClick={() => void send({ type: 'endTurn', sceneId: scene.id, actorId: mine.id })}>จบเทิร์น</button>
  </div>
}
