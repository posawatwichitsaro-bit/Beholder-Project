import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Crosshair, X } from 'lucide-react'
import type { Actor, Roll, Scene, Snapshot } from '../../../shared/model.ts'
import { controlsActor, sizes } from '../../../shared/model.ts'
import { actionBar, actionsAgainst, actionWarnings, hitPercent, knownCreatures } from '../../../shared/actions.ts'
import type { ActionWarning, CustomAction, UseActionOptions } from '../../../shared/actions.ts'
import type { SpellLookup } from '../../../shared/spellActions.ts'
import type { Area } from '../../../shared/area.ts'
import type { DrawArea } from '../spells/Spellbook.tsx'
import { useSpellLookup } from '../spells/catalog.ts'
import { ActionOptions } from './ActionOptions.tsx'
import { asksOptions, onlySlot } from './slotChoice.ts'
import { attackOdds, oddsMode, withinReach } from '../../../shared/advantage.ts'
import type { RollMode } from '../../../shared/advantage.ts'
import { acOf } from '../../../shared/effects.ts'
import { checkMs, pressNews, sendCommand, unsureSlot } from '../../state/useCommand.ts'
import type { PressNews } from '../../state/useCommand.ts'
import { sameAction } from '../../state/resend.ts'
import { useRoomStore } from '../../state/roomStore.ts'
import { ActionBar, costMarks, foldsSheet } from './ActionBar.tsx'
import { CustomActionForm } from './CustomActionForm.tsx'
import type { BarAction } from './types.ts'
import { isSideways, writePref } from './prefs.ts'
import { useEncumbrance } from './useEncumbrance.ts'
import { useWaiting } from '../dice/dice3d/waiting.ts'
import { useHudHeight } from '../../ui/useHudHeight.ts'
import { aimPick, maxTargets, needsTarget, pickWarnings, sendsOnPick, withOptions } from './aim.ts'
import type { Aim } from './aim.ts'

export { aimPick, maxTargets, withOptions }
export type { Aim }

const inFight = (scene: Scene | undefined, actorId: string) => Boolean(scene?.combat?.order.some(entry => entry.actorId === actorId))

/** Every action whose list needs the spell catalog: a creature with spells in its book. */
export const hasSpells = (actor: Actor | undefined) => Boolean(actor?.spellbook?.length)
type Result = { actorId: string; actionId: string; name: string; at: number; rollIds: string[]; warnings: ActionWarning[]; targetIds: string[]; open?: 'spells'; untargeted?: boolean
  /** The server has answered. Until then the card says it is on its way, not that it was sent. */
  answered?: boolean
  /** An earlier press of this action, which had no answer, was done after all: the card shows that one, and this sends the new one. */
  extra?: () => void }
/** A press that did not go through: kept on the card until it is sent again or the card is closed. */
type Lost = { at: number; id?: string; actorId: string; actionId: string; name: string; message: string; unsure: boolean; retry?: () => void
  /** Asks whether it was done after all, and turns this into its result if so. */
  check?: () => Promise<void> }

/** To Hit on a sheet: whose, which attack (`weapon:…`), how, and on whom; with no target it is picked on the board. */
export type SheetAttack = (actorId: string, actionId: string, options: UseActionOptions, targetId?: string) => void

const isPhone = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 640px)').matches

/**
 * The 0.31 Action flow around the board: the Action Bar for the creature you run, the targeting
 * HUD while you pick, and one result card afterwards. Everything goes out as one `useAction`.
 */
export function ActionHost({ room, scene, selectedId, barPick, clearSelected, unfold, setUnfold, showToken, aim, setAim, openSpells, fireRef, attackRef, showBoard, pickRef, drawArea }: {
  room: Snapshot; scene?: Scene; selectedId?: string; clearSelected: () => void
  /** The creature the sheet's button brought here; it goes before the token picked on the board, until the next pick. */
  barPick?: string
  /** The creature whose bar is to open in full (the sheet's button asks through it too). */
  unfold?: string; setUnfold: (actorId: string | undefined) => void
  /** Bring this creature's token into view if it is off the screen or covered. */
  showToken: (actorId: string) => void
  aim?: Aim; setAim: (aim: Aim | undefined) => void
  /** Filled in here: the token menu fires an action at a token through it. */
  fireRef: { current?: (aim: Aim) => void }
  /** Filled in here: the sheet's To Hit uses one of the creature's attacks through it, on the target the sheet shows. */
  attackRef: { current?: SheetAttack }
  /** That attack has something to pick or confirm on the board: make room for it (phones). */
  showBoard: () => void
  /** Filled in here: a click on a token while an action waits for its targets. */
  pickRef: { current?: (actorId: string) => void }
  /** basic:magic: open the acting creature's spells. */
  openSpells: (actorId: string) => void
  /** 0.32 area spells: the board's template placement (the sheet's Fireball flow); the cast goes out once placed. */
  drawArea?: DrawArea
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
  // The turn comes to a creature this seat runs: the bar goes to it once, by dropping another pick of yours (picking again
  // afterwards stays), and opens on a phone held upright. A page loaded in mid-turn is left as it was.
  const turnId = scene?.combat?.order[scene.combat.turn]?.actorId
  const mineUp = room.actors.find(item => item.id === turnId && (controlsActor(item, room.me.id) || (dm && item.kind === 'monster')))
  const turnKey = scene?.combat ? scene.id + ':' + scene.combat.round + ':' + turnId : ''
  const seenTurn = useRef(turnKey)
  useEffect(() => {
    if (seenTurn.current === turnKey) return
    seenTurn.current = turnKey
    // The turn went on before the bar could open for it: that request is over. Left there, it would open the bar at some later moment.
    if (!mineUp || !barActor(room, scene, mineUp.id)) { setUnfold(undefined); return }
    const sideways = isSideways()
    if ([barPick, selectedId].some(id => (phone || sideways || id !== mineUp.id) && barActor(room, scene, id))) clearSelected()
    if (phone && !sideways) setUnfold(mineUp.id)
    // A phone shows a small part of the map: a turn that starts with your own token out of it is played blind.
    if (phone || sideways) showToken(mineUp.id)
  }, [turnKey])
  // An open Custom Action form keeps its character, like an open targeting step: the bar moves on when it closes.
  const [editing, setEditing] = useState<{ actorId: string; action: CustomAction | 'new' }>()
  const editor = room.actors.find(item => item.id === editing?.actorId)
  const sendCustom = (body: { action: CustomAction } | { deleteId: string }) => {
    setEditing(undefined)
    if (editing) void sendCommand({ type: 'customAction', actorId: editing.actorId, ...body })
  }
  const actor = barActor(room, scene, aim?.actorId) ?? barActor(room, scene, editing?.actorId) ?? barActor(room, scene, barPick) ?? barActor(room, scene, selectedId) ?? barActor(room, scene, scene?.combat?.order[scene.combat.turn]?.actorId)
  const spells = useSpellLookup(hasSpells(actor))
  const model = useMemo(() => actor ? actionBar(actor, { scene, encumbrance, spells, actors: knownCreatures(room) }) : undefined, [actor, scene, encumbrance, spells, room.actors, room.publicActors])
  const [result, setResult] = useState<Result>()
  /** Counts the times a sent action folded the sheet: the bar is drawn anew, folded. */
  const [folds, setFolds] = useState(0)
  const [lost, setLost] = useState<Lost[]>([])
  // Loop r7: what happens on the sheet, with a key or by a drop. The same action used there takes the place of one this card
  // still offers to send, whatever its target (as on the bar). One nobody answered stays until it is known to be done or never.
  useEffect(() => {
    const hear = (news: PressNews) => {
      if ('never' in news) { setLost(list => list.filter(item => !item.id || !news.never.includes(item.id))); return }
      const same = (item: { actorId: string; actionId: string }) => item.actorId === news.actorId && sameAction(item.actionId) === news.action
      setResult(shown => shown?.extra && same(shown) ? { ...shown, extra: undefined } : shown)
      setLost(list => list.filter(item => item.unsure || !same(item)))
    }
    pressNews.add(hear)
    return () => { pressNews.delete(hear) }
  }, [])
  // An action fired from the token menu that has an option (Shove, Search's skill…): the same choice as the bar, asked first.
  const [asking, setAsking] = useState<Aim>()
  // A press nobody answered may have been done: ask until it is known, and show its result as if it had just come.
  // Not while the next action is being aimed: its press then says the same (`extra`), where the player sees it.
  const unsure = lost.filter(item => item.check)
  const checking = !aim && !asking && unsure.length > 0
  const checks = useRef(unsure)
  checks.current = checking ? unsure : []
  useEffect(() => {
    if (!checking) return
    const ask = () => { for (const item of checks.current) void item.check!().catch(() => {}) }
    ask()
    const timer = setInterval(ask, checkMs)
    return () => clearInterval(timer)
  }, [checking])

  function send(actorId: string, def: BarAction, options: UseActionOptions, targetIds: string[], area?: Area) {
    const at = Date.now()
    // Used on no one although it takes a target: nothing lands by itself, the DM rules on what happens.
    const untargeted = !targetIds.length && needsTarget(def)
    const waiting: Result = { actorId, actionId: def.id, name: def.name, at, rollIds: [], warnings: [], targetIds, untargeted }
    setResult(waiting)
    // A bar still asked to open (the turn came while aiming) would come back open, over this result on a phone.
    setUnfold(undefined)
    // Sent from a token's menu, the sheet may still be open: it folds as it does for its own buttons.
    if (phone && foldsSheet(def)) { writePref('collapsed', true); setFolds(count => count + 1) }
    // Pressed again: this press takes the place of the one that was lost.
    setLost(list => list.filter(item => item.actorId !== actorId || sameAction(item.actionId) !== sameAction(def.id)))
    const show = (receipt: Record<string, unknown>) => setResult({ ...waiting, answered: true, rollIds: (receipt.rollIds as string[] | undefined) ?? [],
      warnings: (receipt.warnings as ActionWarning[] | undefined) ?? [], open: receipt.open as 'spells' | undefined,
      ...(receipt.already ? { untargeted: false, extra: () => send(actorId, def, options, targetIds, area) } : {}) })
    void sendCommand({ type: 'useAction', sceneId: scene?.id, actorId, actionId: def.id, ...(targetIds.length ? { targetIds } : {}),
      ...(area ? { area } : {}), ...(Object.keys(options).length ? { options } : {}) },
      undefined, receipt => {
        show(receipt)
        if (receipt.open === 'spells') openSpells(actorId)
      }, ({ message, status, id, again, made }) => {
        setResult(shown => shown?.at === at ? undefined : shown)
        // The card tells it, with the button; the toast would say the same over the Action Bar.
        useRoomStore.getState().setError('')
        // Turned away by the rules (400, 403): the same press would be again, so the card only says why.
        const retry = again ? () => { setResult(waiting); void again() } : status === 409 || status === 429 ? () => send(actorId, def, options, targetIds, area) : undefined
        setLost(list => [...list.filter(item => item.at !== at), { at, id, actorId, actionId: def.id, name: def.name, message, unsure: Boolean(again),
          retry: retry && (() => { setLost(rest => rest.filter(item => item.at !== at)); retry() }),
          check: made && (async () => {
            const done = await made()
            // Sure to have done nothing: said so. Its button still sends that press, which knows what was done in its place.
            if (done === 'never') { setLost(rest => rest.map(item => item.at === at ? { ...item, unsure: false, check: undefined, message: 'ไปไม่ถึงเซิร์ฟเวอร์ จึงยังไม่มีอะไรเกิดขึ้น' } : item)); return }
            // Pressed, aimed or closed meanwhile: the player would not see it here.
            if (!done || !checks.current.some(item => item.at === at)) return
            done.seen()
            setLost(rest => rest.filter(item => item.at !== at))
            show(done.receipt)
          }) }])
      })
  }
  /**
   * One way out for every action once its options are set (bar or token menu): an area spell places its
   * template on the board, an action with targets waits for them (unless the token menu already gave one),
   * the rest go at once.
   */
  function proceed(next: Aim, fromMenu: boolean) {
    const def = withOptions(next.def, next.options)
    if (def.steps.some(step => step.kind === 'open')) { openSpells(next.actorId); return }
    const placing = def.spell?.area && def.target === 'none' && !next.options.ritual
    const onBoard = scene?.tokens.some(token => token.actorId === next.actorId)
    if (placing && drawArea && onBoard) {
      drawArea({ kind: def.spell!.area!.kind, squares: def.spell!.area!.squares, label: def.spell!.area!.label }, area => send(next.actorId, def, next.options, [], area))
      return
    }
    if (needsTarget(def) && !fromMenu) { setAim({ ...next, def, picked: [] }); return }
    // From the token menu too, a target that brings a warning (out of range) waits in the HUD for a confirm.
    const attacker = room.actors.find(item => item.id === next.actorId)
    if (needsTarget(def) && attacker && pickWarnings({ ...next, def }, { actor: attacker, scene, encumbrance, actors: room.publicActors }).length) { setAim({ ...next, def }); return }
    // From the token menu: every dart or strike at that creature (unpick in the HUD is for the bar's flow).
    const picked = fromMenu && def.repeatTargets && next.picked.length === 1 ? Array.from({ length: maxTargets(def) }, () => next.picked[0]) : next.picked
    send(next.actorId, def, next.options, def.target === 'self' && !picked.length ? [next.actorId] : picked)
  }
  /** The phone's sheet folds for an action picked on it. Called off, it is back to pick another. */
  const fromBar = useRef(false)
  const cancelAim = () => { if (phone && fromBar.current && !isSideways()) setUnfold(aim?.actorId); setAim(undefined) }
  function choose(def: BarAction, options: UseActionOptions) {
    if (!actor) return
    fromBar.current = true
    proceed({ actorId: actor.id, def, options, picked: [] }, false)
  }

  fireRef.current = next => {
    fromBar.current = false
    const unsure = next.def.spell && unsureSlot(next.actorId, next.def.spell.id)
    if (asksOptions(next.def, inFight(scene, next.actorId), unsure) && !next.asked) { setAsking(next); return }
    proceed({ ...next, options: { ...onlySlot(next.def, unsure), ...next.options } }, true)
  }
  attackRef.current = (actorId, actionId, options, targetId) => {
    const who = room.actors.find(item => item.id === actorId)
    const def = who && actionBar(who, { scene, encumbrance, actors: knownCreatures(room) }).groups.flatMap(group => group.actions).find(item => item.id === actionId)
    if (!who || !def) return
    fromBar.current = false
    // No token here: nobody to aim from, so it is a plain roll the DM rules on.
    if (!barActor(room, scene, actorId)) { setAim(undefined); send(actorId, def, options, []); return }
    const next: Aim = { actorId, def, options, picked: targetId ? [targetId] : [] }
    if (!targetId || pickWarnings(next, { actor: who, scene, encumbrance, actors: room.publicActors }).length) showBoard()
    else setAim(undefined)
    proceed(next, Boolean(targetId))
  }
  const answer = (options: UseActionOptions) => {
    if (!asking) return
    setAsking(undefined)
    proceed({ ...asking, options: { ...asking.options, ...options }, asked: true }, true)
  }
  /** The aim a click already sent: a second click of a double-click must not send it again. */
  const sent = useRef<{ aim?: Aim; at: number }>({ at: 0 })
  pickRef.current = actorId => {
    if (!aim || sent.current.aim === aim) return
    const next = aimPick(aim, actorId)
    const attacker = room.actors.find(item => item.id === aim.actorId)
    if (!attacker || !sendsOnPick(next, { actor: attacker, scene, encumbrance, actors: room.publicActors })) { setAim(next); return }
    sent.current = { aim, at: Date.now() }
    setAim(undefined)
    send(next.actorId, next.def, next.options, next.picked)
  }
  const endConcentration = model?.groups.flatMap(group => group.actions).find(def => def.id === 'situational:endConcentration')
  // Targeting keys: one listener, reading the latest state through a ref (AGENTS rule for window keys).
  const latest = useRef({ aim, confirm: () => {}, cancel: () => {} })
  latest.current = {
    aim,
    confirm: () => { if (aim) { setAim(undefined); send(aim.actorId, aim.def, aim.options, aim.picked) } },
    cancel: cancelAim
  }
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      // The click already sent the action: an Enter pressed from habit to confirm it must not end the turn.
      if (!latest.current.aim && event.key === 'Enter' && Date.now() - sent.current.at < 1500 && !(event.target as HTMLElement | null)?.closest?.('input,select,textarea,button,a')) {
        event.preventDefault(); event.stopImmediatePropagation(); return
      }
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
    {actor && model && !aim && <ActionBar key={actor.id + ':' + folds} actor={actor} model={model} scene={scene} dm={dm} phone={phone} choose={choose} spells={spells}
      unfold={unfold === actor.id} unfolded={() => setUnfold(undefined)}
      endConcentration={() => endConcentration ? send(actor.id, endConcentration, {}, [actor.id])
        : model.header.concentration && void sendCommand({ type: 'removeEffect', actorId: actor.id, effectId: model.header.concentration.effectId })}
      customize={action => setEditing({ actorId: actor.id, action })} />}
    {/* Outside the bar: the bar is transformed and low in the stack, a dialog must not be. */}
    {editing && editor && <CustomActionForm actor={editor} initial={editing.action === 'new' ? undefined : editing.action} dm={dm} scene={scene}
      close={() => setEditing(undefined)} save={action => sendCustom({ action })}
      remove={editing.action === 'new' ? undefined : () => sendCustom({ deleteId: (editing.action as CustomAction).id })} />}
    {aim && <TargetingHud room={room} scene={scene} aim={aim} dm={dm} encumbrance={encumbrance}
      confirm={() => latest.current.confirm()} cancel={cancelAim}
      unpick={id => { const at = aim.picked.lastIndexOf(id); setAim({ ...aim, picked: aim.picked.filter((_, index) => index !== at) }) }}
      noTarget={() => { setAim(undefined); send(aim.actorId, aim.def, aim.options, []) }} />}
    {asking && (() => {
      const who = room.actors.find(item => item.id === asking.actorId)
      return who && <ActionOptions key={asking.def.id} floating def={asking.def} actor={who} fighting={inFight(scene, who.id)} spells={spells}
        initial={asking.options} confirm={answer} cancel={() => setAsking(undefined)} />
    })()}
    {result && !aim && <ResultCard room={room} result={result} lost={lost} dm={dm} close={() => setResult(undefined)} />}
    {!result && !aim && lost.length > 0 && <LostCard lost={lost} close={() => setLost([])} />}
  </>
}

/** A creature this seat runs and that stands in the scene (DM: any), else undefined. */
export function barActor(room: Snapshot, scene: Scene | undefined, id: string | undefined): Actor | undefined {
  if (!id || !scene?.tokens.some(token => token.actorId === id)) return undefined
  return room.actors.find(actor => actor.id === id && (room.me.role === 'dm' || controlsActor(actor, room.me.id)))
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
  const state = actor && { actor, scene, encumbrance, actors: room.publicActors }
  const warnings = state ? [...new Set([...actionWarnings(aim.def, state, aim.picked).map(item => item.text), ...pickWarnings(aim, state)])] : []
  const name = (id: string) => room.publicActors.find(item => item.id === id)?.name ?? '?'
  // 0.32: darts and strikes are counted per creature ("Goblin ×2"); the X takes one away.
  const repeat = Boolean(aim.def.repeatTargets)
  const unit = aim.def.spell ? 'ลูก' : 'ครั้ง'
  const chips = repeat ? [...new Set(aim.picked)].map(id => ({ id, count: aim.picked.filter(item => item === id).length })) : aim.picked.map(id => ({ id, count: 1 }))
  return <section className="aim-hud" role="region" aria-label={'เลือกเป้า · ' + aim.def.name}>
    <p className="aim-hud-title"><Crosshair size={16} aria-hidden="true" /> <b>{aim.def.name}</b>
      <span className="aim-count" aria-live="polite">{repeat ? unit + ' ' : 'เป้า '}{aim.picked.length}/{max}</span></p>
    <p className="aim-hud-help">{repeat
      ? 'คลิก Token เพื่อส่ง 1 ' + unit + ' · คลิกตัวเดิมซ้ำเพื่อเพิ่ม' + unit + 'ที่ตัวนั้น · Enter ยืนยัน · Esc ยกเลิก'
      : max > 1 ? 'คลิก Token บนกระดานเพื่อเลือกเป้า · Enter ยืนยัน · Esc ยกเลิก'
      : aim.picked.length ? 'ดูคำเตือนก่อน · Enter ยืนยัน · Esc ยกเลิก' : 'คลิก Token เป้าหมายเพื่อใช้ทันที · Esc ยกเลิก'}</p>
    {chips.length > 0 && <ul className="aim-picked">{chips.map(({ id, count }) => <li key={id}>
      <span>{name(id)}{count > 1 && <b className="aim-times"> ×{count}</b>}{dm && aimNote(room, scene, aim, id)?.includes('%') ? ' · ' + aimNote(room, scene, aim, id)!.split(' · ')[0] : ''}</span>
      <button type="button" aria-label={(count > 1 ? 'เอา 1 ' + unit + 'ออกจาก ' : 'เอา ') + name(id) + (count > 1 ? '' : ' ออก')} onClick={() => unpick(id)}><X size={12} aria-hidden="true" /></button></li>)}</ul>}
    {warnings.length > 0 && <p className="aim-warn" role="status">{warnings.join(' · ')}</p>}
    <div className="aim-actions">
      {(max > 1 || aim.picked.length > 0) && <button type="button" className={'primary' + (warnings.length ? ' bh-warn' : '')} onClick={confirm} disabled={!aim.picked.length}><Check size={14} aria-hidden="true" /> ยืนยัน</button>}
      <button type="button" onClick={noTarget} title="ทอยโดยไม่มีเป้า ให้ DM ตัดสินผลเอง">ใช้โดยไม่เลือกเป้า</button>
      <button type="button" onClick={cancel}>ยกเลิก</button>
    </div>
  </section>
}

/** Presses that did not go through, each with what is known of it. */
function LostPresses({ lost }: { lost: Lost[] }) {
  return <div role="alert">{lost.map(item => <div key={item.at} className="action-result-warn action-lost">
    <p><b>{item.name} {item.unsure ? 'ยังไม่ได้รับคำตอบ' : 'ยังไม่ได้ทำ'}</b></p>
    <p className="action-result-label">{item.message}{item.unsure && ' · ส่งซ้ำได้ ไม่นับสองครั้ง'}</p>
    {item.retry && <button type="button" onClick={item.retry}>ส่งอีกครั้ง</button>}
  </div>)}</div>
}

/** In the result card's place when there is no result to show. Stays until dealt with. */
function LostCard({ lost, close }: { lost: Lost[]; close: () => void }) {
  const ref = useHudHeight<HTMLElement>('--result-height')
  return <section ref={ref} className="action-result" role="region" aria-label="กดแล้วยังไม่ผ่าน">
    <header><b>กดแล้วยังไม่ผ่าน</b>
      <button type="button" className="bh-icon-button" aria-label="ปิดการ์ดผล" onClick={close}><X size={14} aria-hidden="true" /></button></header>
    <LostPresses lost={lost} />
  </section>
}

/** One card for any action's result: what happened, the dice behind it on one click, and warnings. */
function ResultCard({ room, result, lost, dm, close }: { room: Snapshot; result: Result; lost: Lost[]; dm: boolean; close: () => void }) {
  const [open, setOpen] = useState(false)
  // 0.32.2: the DM queue (desktop, little room) and the phone sheet keep clear of the card by its height (actions.css).
  const ref = useHudHeight<HTMLElement>('--result-height')
  const found = result.rollIds.length
    ? result.rollIds.map(id => room.rolls.find(roll => roll.id === id)).filter((roll): roll is Roll => Boolean(roll))
    : []
  // 0.32.1 (Codex QA): each number shows once its dice have settled on this screen, never mid-roll.
  const waiting = useWaiting(state => state.ids)
  const rolls = found.filter(roll => !waiting.has(roll.id))
  const rolling = found.length > rolls.length
  useEffect(() => {
    // An action still to be sent, or not, waits for the player; one on its way stays until it is known what became of it.
    if (result.extra || !result.answered) return
    const timer = setTimeout(close, found.length || result.warnings.length ? 20000 : 6000)
    return () => clearTimeout(timer)
  }, [result.at, found.length, Boolean(result.extra), result.answered])
  const name = (id?: string) => id ? room.publicActors.find(item => item.id === id)?.name : undefined
  return <section ref={ref} className="action-result" role="region" aria-label={'ผล ' + result.name}>
    <header><b>{result.name}</b>
      <button type="button" className="bh-icon-button" aria-label="ปิดการ์ดผล" onClick={close}><X size={14} aria-hidden="true" /></button></header>
    {lost.length > 0 && <LostPresses lost={lost} />}
    {result.extra && <div className="action-result-warn action-extra" role="status">
      <p><b>ครั้งนี้ยังไม่ได้ส่ง</b><span className="action-result-label">ครั้งก่อนทำไปแล้ว นี่คือผล</span></p>
      <button type="button" onClick={result.extra}>ใช้อีกครั้ง</button>
    </div>}
    {!rolls.length && !result.warnings.length && !rolling && <p className="action-result-wait">{result.rollIds.length ? '' : result.answered ? 'ส่งแล้ว' : 'กำลังส่ง…'}</p>}
    {rolls.map(roll => <div key={roll.id} className="action-result-roll">
      <p><b className="action-result-total">{roll.total}</b>{roll.outcome && <span className="action-result-outcome"> · {roll.outcome}</span>}
        {roll.critical && <span> · คริติคัล</span>}{name(roll.targetId) && <span> → {name(roll.targetId)}</span>}</p>
      <p className="action-result-label">{roll.label}</p>
    </div>)}
    {rolling && <p className="action-result-wait action-result-rolling" role="status">กำลังทอย…</p>}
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
  openSpells?: (actorId: string) => void, spells?: SpellLookup) {
  const actor = actorId ? room.actors.find(item => item.id === actorId) : undefined
  const target = room.publicActors.find(item => item.id === tokenActorId)
  if (!actor || !target || !scene?.tokens.some(token => token.actorId === actor.id)) return []
  // The other side is the enemy: a monster acting on its turn attacks the party, a character attacks monsters.
  const kind = target.id === actor.id ? 'self' : (target.kind === 'monster') !== (actor.kind === 'monster') ? 'enemy' : 'ally'
  const model = actionBar(actor, { scene, encumbrance: room.settings?.encumbrance !== false, spells, actors: knownCreatures(room) })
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
