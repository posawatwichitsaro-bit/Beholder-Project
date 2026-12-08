import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Crosshair, X } from 'lucide-react'
import type { Actor, Roll, Scene, Snapshot } from '../../../shared/model.ts'
import { controlsActor, sizes } from '../../../shared/model.ts'
import { actionBar, actionsAgainst, actionWarnings, hitPercent } from '../../../shared/actions.ts'
import type { ActionWarning, CustomAction, UseActionOptions } from '../../../shared/actions.ts'
import { attackOdds, oddsMode, withinReach } from '../../../shared/advantage.ts'
import type { RollMode } from '../../../shared/advantage.ts'
import { acOf } from '../../../shared/effects.ts'
import { sendCommand } from '../../state/useCommand.ts'
import { ActionBar, costMarks } from './ActionBar.tsx'
import type { BarAction } from './types.ts'
import { useEncumbrance } from './useEncumbrance.ts'

/** The board's targeting mode while an action waits for its targets (Board reads it). */
export type Aim = {
  actorId: string; def: BarAction; options: UseActionOptions; picked: string[]
  /** 0.31 QA: its option (Shove, the skill) was already chosen; from the token menu it is asked first. */
  asked?: boolean
}
type Result = { actorId: string; name: string; at: number; rollIds: string[]; warnings: ActionWarning[]; targetIds: string[]; open?: 'spells'; untargeted?: boolean }

const isPhone = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 640px)').matches

/**
 * The 0.31 Action flow around the board: the Action Bar for the creature you run, the targeting
 * HUD while you pick, and one result card afterwards. Everything goes out as one `useAction`.
 */
export function ActionHost({ room, scene, selectedId, aim, setAim, openSpells, fireRef }: {
  room: Snapshot; scene?: Scene; selectedId?: string
  aim?: Aim; setAim: (aim: Aim | undefined) => void
  /** Filled in here: the token menu fires an action at a token through it. */
  fireRef: { current?: (aim: Aim) => void }
  /** basic:magic: open the acting creature's spells. */
  openSpells: (actorId: string) => void
}) {
  const dm = room.me.role === 'dm'
  const encumbrance = useEncumbrance(room)
  const [phone, setPhone] = useState(isPhone)
  useEffect(() => {
    const query = window.matchMedia('(max-width: 640px)')
    const change = () => setPhone(query.matches)
    query.addEventListener('change', change)
    return () => query.removeEventListener('change', change)
  }, [])
  const actor = barActor(room, scene, aim?.actorId) ?? barActor(room, scene, selectedId) ?? barActor(room, scene, scene?.combat?.order[scene.combat.turn]?.actorId)
  const model = useMemo(() => actor ? actionBar(actor, { scene, encumbrance }) : undefined, [actor, scene, encumbrance])
  const [result, setResult] = useState<Result>()
  // An action fired from the token menu that has an option (Shove, Search's skill…): the same choice as the bar, asked first.
  const [asking, setAsking] = useState<Aim>()

  function send(actorId: string, def: BarAction, options: UseActionOptions, targetIds: string[]) {
    const at = Date.now()
    // Used on no one although it takes a target: nothing lands by itself, the DM rules on what happens.
    const untargeted = !targetIds.length && (def.target === 'enemy' || def.target === 'ally' || def.target === 'creature')
    setResult({ actorId, name: def.name, at, rollIds: [], warnings: [], targetIds, untargeted })
    void sendCommand({ type: 'useAction', sceneId: scene?.id, actorId, actionId: def.id, ...(targetIds.length ? { targetIds } : {}), ...(Object.keys(options).length ? { options } : {}) },
      undefined, receipt => {
        setResult({ actorId, name: def.name, at, targetIds, untargeted, rollIds: (receipt.rollIds as string[] | undefined) ?? [],
          warnings: (receipt.warnings as ActionWarning[] | undefined) ?? [], open: receipt.open as 'spells' | undefined })
        if (receipt.open === 'spells') openSpells(actorId)
      })
  }
  function choose(def: BarAction, options: UseActionOptions) {
    if (!actor) return
    if (def.steps.some(step => step.kind === 'open')) { openSpells(actor.id); return }
    if (def.target === 'enemy' || def.target === 'ally' || def.target === 'creature') setAim({ actorId: actor.id, def, options, picked: [] })
    else send(actor.id, def, options, def.target === 'self' ? [actor.id] : [])
  }

  fireRef.current = next => {
    if (next.def.options?.length && !next.asked) { setAsking(next); return }
    send(next.actorId, next.def, next.options, next.picked)
  }
  const answer = (options: UseActionOptions) => {
    if (!asking) return
    setAsking(undefined)
    send(asking.actorId, asking.def, { ...asking.options, ...options }, asking.picked)
  }
  // Targeting keys: one listener, reading the latest state through a ref (AGENTS rule for window keys).
  const latest = useRef({ aim, confirm: () => {}, cancel: () => {} })
  latest.current = {
    aim,
    confirm: () => { if (aim) { setAim(undefined); send(aim.actorId, aim.def, aim.options, aim.picked) } },
    cancel: () => setAim(undefined)
  }
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!latest.current.aim || event.defaultPrevented || document.querySelector('.scrim')) return
      const field = (event.target as HTMLElement | null)?.closest?.('input,select,textarea')
      if (field) return
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); latest.current.cancel() }
      else if (event.key === 'Enter') { event.preventDefault(); event.stopImmediatePropagation(); latest.current.confirm() }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [])

  return <>
    {actor && model && !aim && <ActionBar key={actor.id} actor={actor} model={model} scene={scene} dm={dm} phone={phone} choose={choose}
      endConcentration={effectId => void sendCommand({ type: 'removeEffect', actorId: actor.id, effectId })}
      saveCustom={(action: CustomAction) => void sendCommand({ type: 'customAction', actorId: actor.id, action })}
      deleteCustom={id => void sendCommand({ type: 'customAction', actorId: actor.id, deleteId: id })} />}
    {aim && <TargetingHud room={room} scene={scene} aim={aim} dm={dm} encumbrance={encumbrance}
      confirm={() => latest.current.confirm()} cancel={() => setAim(undefined)}
      unpick={id => setAim({ ...aim, picked: aim.picked.filter(item => item !== id) })}
      noTarget={() => { setAim(undefined); send(aim.actorId, aim.def, aim.options, []) }} />}
    {asking && <OptionPicker aim={asking} answer={answer} cancel={() => setAsking(undefined)} />}
    {result && !aim && <ResultCard room={room} result={result} dm={dm} close={() => setResult(undefined)} />}
  </>
}

/** The bar's option choice for an action fired from the token menu (Shove preselects Prone). */
function OptionPicker({ aim, answer, cancel }: { aim: Aim; answer: (options: UseActionOptions) => void; cancel: () => void }) {
  const option = aim.def.options![0]
  const first = useRef<HTMLButtonElement>(null)
  useEffect(() => { first.current?.focus() }, [])
  return <section className="ab-options ab-options-float" role="group" aria-label={'ตัวเลือก ' + aim.def.name}>
    <span>{aim.def.name}:</span>
    {option.key === 'shove'
      ? option.choices.map((choice, index) => <button type="button" key={choice} ref={index === 0 ? first : undefined} onClick={() => answer({ shove: choice })}>{choice === 'prone' ? 'ล้ม (Prone)' : 'ผลัก 5 ฟุต'}</button>)
      : option.key === 'skill' && option.choices.map((choice, index) => <button type="button" key={choice} ref={index === 0 ? first : undefined} onClick={() => answer({ skill: choice })}>{choice}</button>)}
    {option.key === 'skill' && aim.def.id === 'basic:utilize' && <button type="button" onClick={() => answer({})}>ไม่ทอย</button>}
    <button type="button" aria-label="ยกเลิก" onClick={cancel}><X size={14} aria-hidden="true" /></button>
  </section>
}

/** A creature this seat runs and that stands in the scene (DM: any), else undefined. */
export function barActor(room: Snapshot, scene: Scene | undefined, id: string | undefined): Actor | undefined {
  if (!id || !scene?.tokens.some(token => token.actorId === id)) return undefined
  return room.actors.find(actor => actor.id === id && (room.me.role === 'dm' || controlsActor(actor, room.me.id)))
}

/** How many targets one use takes. */
export const maxTargets = (def: BarAction) => def.target === 'none' || def.target === 'self' ? 0 : def.maxTargets ?? 1

/** What a click on a token does in targeting mode (Board calls it). */
export function aimPick(aim: Aim, actorId: string): Aim {
  if (actorId === aim.actorId && aim.def.target !== 'ally' && aim.def.target !== 'creature') return aim
  const max = maxTargets(aim.def)
  if (aim.picked.includes(actorId) && max <= 1) return { ...aim, picked: [] }
  // Several darts may land on the same creature; a single-target action swaps its target.
  const picked = max <= 1 ? [actorId] : [...aim.picked, actorId].slice(-max)
  return { ...aim, picked }
}

/** The note at the hovered token: DM gets the hit chance, everyone the Advantage reasons. */
export function aimNote(room: Snapshot, scene: Scene | undefined, aim: Aim, targetId: string): string | undefined {
  const attack = aim.def.steps.find(step => step.kind === 'attack')
  const attacker = room.actors.find(actor => actor.id === aim.actorId)
  const target = room.publicActors.find(actor => actor.id === targetId)
  if (!attacker || !target) return undefined
  const mine = scene?.tokens.find(token => token.actorId === attacker.id)
  const theirs = scene?.tokens.find(token => token.actorId === targetId)
  const odds = attackOdds(attacker, target, Boolean(mine && theirs && withinReach(mine, sizes[attacker.size], theirs, sizes[target.size])))
  const mode = aim.options.rollMode ?? oddsMode(odds)
  const reasons = [...odds.advantage.map(text => '▲ ' + text), ...odds.disadvantage.map(text => '▼ ' + text)]
  const sheet = room.me.role === 'dm' && attack ? room.actors.find(actor => actor.id === targetId) : undefined
  const chance = sheet && attack ? hitPercent(attack.bonus, acOf(sheet), mode) + '% โดน' : undefined
  const parts = [chance, odds.autoFail, ...reasons].filter(Boolean)
  return parts.length ? parts.join(' · ') : attack ? 'ทอยปกติ' : undefined
}

function TargetingHud({ room, scene, aim, dm, encumbrance, confirm, cancel, unpick, noTarget }: {
  room: Snapshot; scene?: Scene; aim: Aim; dm: boolean; encumbrance: boolean
  confirm: () => void; cancel: () => void; unpick: (id: string) => void; noTarget: () => void
}) {
  const max = maxTargets(aim.def)
  const actor = room.actors.find(item => item.id === aim.actorId)
  const warnings = actor ? actionWarnings(aim.def, { actor, scene, encumbrance, actors: room.publicActors }, aim.picked) : []
  const name = (id: string) => room.publicActors.find(item => item.id === id)?.name ?? '?'
  return <section className="aim-hud" role="region" aria-label={'เลือกเป้า · ' + aim.def.name}>
    <p className="aim-hud-title"><Crosshair size={16} aria-hidden="true" /> <b>{aim.def.name}</b>
      <span className="aim-count" aria-live="polite">เป้า {aim.picked.length}/{max}</span></p>
    <p className="aim-hud-help">คลิก Token บนกระดานเพื่อเลือกเป้า · Enter ยืนยัน · Esc ยกเลิก</p>
    {aim.picked.length > 0 && <ul className="aim-picked">{aim.picked.map((id, index) => <li key={id + index}>
      <span>{name(id)}{dm && aimNote(room, scene, aim, id)?.includes('%') ? ' · ' + aimNote(room, scene, aim, id)!.split(' · ')[0] : ''}</span>
      <button type="button" aria-label={'เอา ' + name(id) + ' ออก'} onClick={() => unpick(id)}><X size={12} aria-hidden="true" /></button></li>)}</ul>}
    {warnings.length > 0 && <p className="aim-warn" role="status">{warnings.map(item => item.text).join(' · ')}</p>}
    <div className="aim-actions">
      <button type="button" className={'primary' + (warnings.length ? ' bh-warn' : '')} onClick={confirm} disabled={!aim.picked.length}><Check size={14} aria-hidden="true" /> ยืนยัน</button>
      <button type="button" onClick={noTarget} title="ทอยโดยไม่มีเป้า ให้ DM ตัดสินผลเอง">ใช้โดยไม่เลือกเป้า</button>
      <button type="button" onClick={cancel}>ยกเลิก</button>
    </div>
  </section>
}

/** One card for any action's result: what happened, the dice behind it on one click, and warnings. */
function ResultCard({ room, result, dm, close }: { room: Snapshot; result: Result; dm: boolean; close: () => void }) {
  const [open, setOpen] = useState(false)
  const rolls = result.rollIds.length
    ? result.rollIds.map(id => room.rolls.find(roll => roll.id === id)).filter((roll): roll is Roll => Boolean(roll))
    : []
  useEffect(() => {
    const timer = setTimeout(close, rolls.length || result.warnings.length ? 20000 : 6000)
    return () => clearTimeout(timer)
  }, [result.at, rolls.length])
  const name = (id?: string) => id ? room.publicActors.find(item => item.id === id)?.name : undefined
  return <section className="action-result" role="region" aria-label={'ผล ' + result.name}>
    <header><b>{result.name}</b>
      <button type="button" className="bh-icon-button" aria-label="ปิดการ์ดผล" onClick={close}><X size={14} aria-hidden="true" /></button></header>
    {!rolls.length && !result.warnings.length && <p className="action-result-wait">{result.rollIds.length ? '' : 'ส่งแล้ว'}</p>}
    {rolls.map(roll => <div key={roll.id} className="action-result-roll">
      <p><b className="action-result-total">{roll.total}</b>{roll.outcome && <span className="action-result-outcome"> · {roll.outcome}</span>}
        {roll.critical && <span> · คริติคัล</span>}{name(roll.targetId) && <span> → {name(roll.targetId)}</span>}</p>
      <p className="action-result-label">{roll.label}</p>
    </div>)}
    {rolls.length > 0 && <button type="button" className="action-result-more" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />} ที่มาของตัวเลข</button>}
    {open && <dl className="action-result-breakdown">{rolls.map(roll => <div key={roll.id}>
      <dt>{roll.formula}</dt>
      <dd>ลูกเต๋า [{roll.faces.join(', ')}]{roll.modifier ? (roll.modifier > 0 ? ' + ' : ' − ') + Math.abs(roll.modifier) : ''} = {roll.total}</dd>
    </div>)}</dl>}
    {result.warnings.length > 0 && <p className="action-result-warn">{result.warnings.map(item => item.text).join(' · ')}</p>}
    {(result.untargeted || (dm && rolls.some(roll => roll.attack && !roll.targetId))) &&
      <p className="action-result-note action-result-judge">ไม่ได้เลือกเป้า · DM เป็นผู้ตัดสินว่าโดนใครและเกิดผลอะไร</p>}
  </section>
}

/**
 * 0.31: the token right-click menu, from the same model as the bar (`actionsAgainst`).
 * A foe gets the attacks, a friend Help and the like, your own token the self actions.
 * Picking one fires it at that token straight away (the result card shows as usual).
 */
export function tokenMenuActions(room: Snapshot, scene: Scene | undefined, actorId: string | undefined, tokenActorId: string, fire: (aim: Aim) => void,
  openSpells?: (actorId: string) => void) {
  const actor = actorId ? room.actors.find(item => item.id === actorId) : undefined
  const target = room.publicActors.find(item => item.id === tokenActorId)
  if (!actor || !target || !scene?.tokens.some(token => token.actorId === actor.id)) return []
  // The other side is the enemy: a monster acting on its turn attacks the party, a character attacks monsters.
  const kind = target.id === actor.id ? 'self' : (target.kind === 'monster') !== (actor.kind === 'monster') ? 'enemy' : 'ally'
  const model = actionBar(actor, { scene, encumbrance: room.settings?.encumbrance !== false })
  // 0.31 QA: Magic is listed too (on your own token); it opens the Spells tab like the bar.
  return actionsAgainst(model, kind).map(def => {
    const opens = def.steps.some(step => step.kind === 'open')
    const aim = (options: UseActionOptions): Aim => ({ actorId: actor.id, def, options, picked: def.target === 'self' || def.target === 'none' ? [] : [target.id] })
    const cost = def.cost.map(item => costMarks[item].glyph + ' ' + costMarks[item].label).join(' + ') || 'ฟรี'
    return {
      label: (def.warnings.length ? '⚠ ' : '') + def.name + ' · ' + cost + (def.warnings.length ? ' · ' + def.warnings[0].text.replace(/^⚠\s*/, '') : ''),
      run: () => opens ? openSpells?.(actor.id) : fire(aim({})),
      ...(!opens && def.steps.some(step => step.kind === 'attack') ? {
        roll: (mode: RollMode) => fire(aim({ rollMode: mode })),
        odds: () => {
          const mine = scene.tokens.find(token => token.actorId === actor.id)
          const theirs = scene.tokens.find(token => token.actorId === target.id)
          return attackOdds(actor, target, Boolean(mine && theirs && withinReach(mine, sizes[actor.size], theirs, sizes[target.size])))
        }
      } : {})
    }
  })
}
