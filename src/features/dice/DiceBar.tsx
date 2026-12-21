import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Eye, EyeOff, Minus, PanelBottom, PanelRight, Pin, PinOff, Plus, RotateCcw, Trash2, X } from 'lucide-react'
import { abilities } from '../../../shared/model.ts'
import type { Actor, Roll, Scene, Snapshot } from '../../../shared/model.ts'
import { abilityModifier, bonusForCheck, commonSkills } from '../../../shared/characterStats.ts'
import type { Skill } from '../../../shared/characterStats.ts'
import type { Send } from '../../state/useCommand.ts'
import { usePrefs } from '../../state/prefs.ts'
import { MoveHandle, rollMenuProps, useMovable } from '../../ui/index.ts'
import { composeFormula } from './dicePool.ts'
import { diceOutcome } from './diceOutcome.ts'
import { readyLabels, useWaiting } from './dice3d/waiting.ts'

const sizes = [4, 6, 8, 10, 12, 20, 100] as const
const signed = (value: number) => (value >= 0 ? '+' : '') + value

/** A die in its own shape (d4 triangle … d20 icosahedron outline), so the bar reads as dice at a glance. */
export function DieShape({ sides, size = 34 }: { sides: number; size?: number }) {
  const shape = {
    4: <polygon points="17,3 31,29 3,29" />,
    6: <rect x="5" y="5" width="24" height="24" rx="3" />,
    8: <polygon points="17,2 31,17 17,32 3,17" />,
    10: <polygon points="17,2 30,13 26,30 8,30 4,13" />,
    12: <polygon points="17,2 31,12 26,30 8,30 3,12" />,
    20: <polygon points="17,2 30,9 30,25 17,32 4,25 4,9" />,
    100: <><circle cx="12" cy="17" r="9" /><circle cx="23" cy="17" r="9" /></>
  }[sides]
  return <svg className="die-shape" width={size} height={size} viewBox="0 0 34 34" aria-hidden="true">{shape}</svg>
}

type Tab = 'dice' | 'character' | 'saved' | 'history'

/**
 * The roll log at the side of the board (0.23 feedback): each new roll shows for a few
 * seconds and fades; the whole list stays in the Log. Rolls already there on load are not shown.
 * A roll whose 3D dice are still moving appears when they stop, and its seconds count from there.
 */
export function RollFeed({ rolls }: { rolls: Roll[] }) {
  const seen = useRef<Set<string> | null>(null)
  const pending = useRef(new Map<string, Roll>())
  const waiting = useWaiting(state => state.ids)
  const [fresh, setFresh] = useState<Roll[]>([])
  const timers = useRef<number[]>([])
  useEffect(() => {
    if (!seen.current) { seen.current = new Set(rolls.map(roll => roll.id)); return }
    for (const roll of rolls) {
      if (seen.current.has(roll.id)) continue
      seen.current.add(roll.id)
      pending.current.set(roll.id, roll)
    }
    // DiceReveal sits before this in the table, so its holds are already in the store.
    const added = readyLabels(pending.current, rolls, useWaiting.getState().ids)
    if (!added.length) return
    setFresh(current => [...current, ...added].slice(-4))
    timers.current.push(window.setTimeout(() => setFresh(current => current.filter(roll => !added.includes(roll))), 6000))
  }, [rolls, waiting])
  useEffect(() => () => timers.current.forEach(timer => window.clearTimeout(timer)), [])
  if (!fresh.length) return null
  return <ol className="roll-feed" aria-hidden="true">{fresh.map(entry => <li key={entry.id} data-outcome={diceOutcome(entry)} data-secret={entry.privateTo ? 'true' : undefined}>
    <span><b>{entry.name}</b> · {entry.label}{entry.privateTo ? ' · เห็นแค่ DM' : ''}{entry.outcome ? ' · ' + entry.outcome : ''}{entry.rejected ? ' · DM ไม่ให้เกิดผล' : entry.applied === false ? ' · รอ DM ยืนยัน' : ''}</span>
    <strong>{entry.total}</strong></li>)}</ol>
}

/** One line of the dice history. It stays away while its dice are moving, also when the tab opens mid-roll. */
export function HistoryRow({ id, children }: { id: string; children: ReactNode }) {
  return useWaiting(state => state.ids.has(id)) ? null : <li>{children}</li>
}

/**
 * The dice bar (0.23): one menu for every roll, at the bottom (or right) edge of the board.
 * Unless pinned it tucks away to one small die and slides back when the mouse comes near,
 * so it never covers the map; it also stays out while its menu is open, dice are in the pool,
 * or the keyboard is inside it.
 * Tap dice into a pool and roll it; the big d20 rolls at once (right-click or hold for Advantage /
 * Disadvantage). The latest results sit above the bar. "D" opens the full menu: more dice options,
 * the character's checks, saves, skills and attacks, saved formulas, and the table's roll history.
 */
export function DiceBar({ room, scene, send, rolls, history, open, setOpen, privateRoll, setPrivateRoll, targetId, pickedActorId }: {
  room: Snapshot; scene?: Scene; send: Send; rolls: Roll[]; history: ReactNode
  open: boolean; setOpen: (open: boolean) => void
  privateRoll: boolean; setPrivateRoll: (on: boolean) => void
  /** Who an attack from the character tab goes at (the board's target). */
  targetId?: string
  /** The creature picked on the board (the DM's character tab starts there). */
  pickedActorId?: string
}) {
  const dm = room.me.role === 'dm'
  const movable = useMovable('dice-bar')
  const pinned = usePrefs(state => state.dicePin)
  const edge = usePrefs(state => state.diceEdge)
  const updatePrefs = usePrefs(state => state.update)
  const host = useRef<HTMLElement>(null)
  const [near, setNear] = useState(false)
  const [keyboard, setKeyboard] = useState(false)
  const lastPointer = useRef(0)
  const [pool, setPool] = useState<Partial<Record<number, number>>>({})
  const [modifier, setModifier] = useState(0)
  const [tab, setTab] = useState<Tab>('dice')
  const formula = composeFormula(pool, modifier)
  const d20 = '1d20' + (modifier ? signed(modifier) : '')
  const add = (sides: number, step: number) => setPool(current => ({ ...current, [sides]: Math.max(0, Math.min(20, (current[sides] ?? 0) + step)) }))
  const clear = () => { setPool({}); setModifier(0) }
  async function roll(value: string, extra: Record<string, unknown> = {}) {
    if (await send({ type: 'roll', formula: value, ...extra })) clear()
  }
  const d20Menu = rollMenuProps(mode => void roll(d20, mode === 'advantage' ? { advantage: true } : mode === 'disadvantage' ? { disadvantage: true } : {}), { title: 'd20' })
  const waiting = useWaiting(state => state.ids)
  const [latest, setLatest] = useState<Roll>()
  useEffect(() => {
    // DiceReveal registers new holds in a sibling layout effect. Reading during
    // render would briefly put the next total in the live region before that.
    const held = useWaiting.getState().ids
    setLatest(rolls.findLast(roll => !held.has(roll.id) && (!roll.privateTo || (dm && roll.privateTo === room.me.id))))
  }, [rolls, waiting, dm, room.me.id])
  const shown = pinned || open || near || keyboard || Boolean(formula) || modifier !== 0
  const right = edge === 'right'

  // Not pinned: show while the pointer is within reach of the bar's place, hide a moment after it leaves.
  // A tap elsewhere (touch has no hover) tucks it away again.
  useEffect(() => {
    if (pinned) return
    let timer: number | undefined
    const within = (event: PointerEvent, pad: number) => {
      const rect = host.current?.getBoundingClientRect()
      return Boolean(rect) && event.clientX > rect!.left - pad && event.clientX < rect!.right + pad && event.clientY > rect!.top - pad && event.clientY < rect!.bottom + pad
    }
    const move = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      if (within(event, 56)) { window.clearTimeout(timer); timer = undefined; setNear(true) }
      else if (timer === undefined) timer = window.setTimeout(() => { timer = undefined; setNear(false) }, 500)
    }
    const down = (event: PointerEvent) => { lastPointer.current = Date.now(); if (!within(event, 8)) setNear(false) }
    window.addEventListener('pointermove', move, { passive: true })
    window.addEventListener('pointerdown', down, true)
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerdown', down, true); window.clearTimeout(timer) }
  }, [pinned])
  const moveTo = (next: 'bottom' | 'right') => {
    const layout = { ...usePrefs.getState().layout }
    delete layout['dice-bar']
    updatePrefs({ diceEdge: next, layout })
  }

  // Keys while the menu is open: 1–7 add d4…d100, Enter rolls the pool. Esc (the table's) clears and closes.
  const state = useRef({ open, formula })
  state.current = { open, formula }
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!state.current.open || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
      const target = event.target as HTMLElement | null
      if (target?.closest('input,select,textarea,[contenteditable]')) return
      if (/^[1-7]$/.test(event.key)) { event.preventDefault(); add(sizes[Number(event.key) - 1], 1) }
      else if (event.key === 'Enter' && state.current.formula) { event.preventDefault(); void roll(state.current.formula) }
      else if (event.key === 'Escape') clear()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [])

  // 0.32 (Codex QA 0.31 3b): on a phone a long history must stop below the turn banner, so End Turn stays pressable.
  const menu = useRef<HTMLDivElement>(null)
  const fighting = Boolean(scene?.combat)
  /** No room under the turn banner: the menu goes over it, with its own close button. */
  const [over, setOver] = useState(false)
  useLayoutEffect(() => {
    const element = menu.current
    if (!open || !element) return
    const fit = () => {
      element.style.removeProperty('max-height')
      const banner = host.current?.closest('.table')?.querySelector('.turn-banner')
      if (!banner || !window.matchMedia('(max-width: 640px), (max-height: 500px)').matches) { setOver(false); return }
      // The bar is anchored at the bottom, so the menu's bottom edge stays put whatever its height.
      const { bottom } = element.getBoundingClientRect()
      const room = Math.floor(bottom - banner.getBoundingClientRect().bottom - 8)
      // Under the banner when the tabs and two rows of the history fit there; else it takes the height up to the top bar.
      const short = room < 200
      const top = host.current?.closest('.table')?.querySelector('.hud-top')?.getBoundingClientRect().bottom ?? 0
      element.style.maxHeight = short ? Math.floor(bottom - top - 8) + 'px' : 'min(50vh, ' + room + 'px)'
      setOver(short)
    }
    fit()
    const observer = new ResizeObserver(fit)
    const banner = host.current?.closest('.table')?.querySelector('.turn-banner')
    if (banner) observer.observe(banner)
    // Picked dice can wrap the row under the menu onto another line, which lifts the menu.
    if (element.nextElementSibling) observer.observe(element.nextElementSibling)
    window.addEventListener('resize', fit)
    return () => { observer.disconnect(); window.removeEventListener('resize', fit) }
  }, [open, fighting, scene?.combat?.turn, tab])

  return <section ref={host} className={'dice-bar edge-' + edge + (open ? ' open' : '') + (privateRoll && dm ? ' secret' : '') + (shown ? ' shown' : ' tucked')}
    aria-label="แถบลูกเต๋า" data-pinned={pinned ? 'true' : undefined} {...movable}
    onPointerDown={() => { lastPointer.current = Date.now() }}
    onFocus={event => { if (Date.now() - lastPointer.current > 400 && event.target.matches(':focus-visible')) setKeyboard(true) }}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setKeyboard(false) }}>
    {!shown && <button type="button" className="dice-peek" aria-label="แสดงแถบลูกเต๋า" title="แถบลูกเต๋า · เลื่อนเมาส์มาใกล้ ๆ หรือแตะเพื่อเปิด" onClick={() => setNear(true)}>
      <DieShape sides={20} size={34} /><span>d20</span></button>}
    {/* On screen each roll shows for a moment (DiceReveal) and the full list lives in the Log; this line is for screen readers. */}
    <p className="sr-only" role="status" aria-label="ผลทอยล่าสุด">{latest ? latest.name + ' · ' + latest.label + (latest.privateTo ? ' · เห็นแค่ DM' : '') + (latest.outcome ? ' · ' + latest.outcome : '') + ' = ' + latest.total : ''}</p>
    {open && <div ref={menu} className="dice-menu" role="dialog" aria-label="เมนูลูกเต๋า">
      <div className="dice-tabs" role="tablist">
        {([['dice', 'ลูกเต๋า'], ['character', 'ตัวละคร'], ['saved', 'สูตร'], ['history', 'ประวัติ']] as const).map(([id, label]) =>
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{label}</button>)}
        {over && <button type="button" className="dice-menu-close" aria-label="ปิดเมนูลูกเต๋า" onClick={() => setOpen(false)}><X size={16} aria-hidden="true" /></button>}
      </div>
      <div className="dice-tab" role="tabpanel">
        {tab === 'dice' && <DiceTab roll={roll} d20={d20} rolls={rolls} me={room.me.name} />}
        {tab === 'character' && <CharacterTab room={room} scene={scene} send={send} targetId={targetId} pickedActorId={pickedActorId} />}
        {tab === 'saved' && <SavedTab room={room} scene={scene} send={send} pickedActorId={pickedActorId} targetId={targetId} />}
        {tab === 'history' && history}
      </div>
    </div>}
    <div className="dice-row">
      <MoveHandle id="dice-bar" label="แถบลูกเต๋า" />
      <button type="button" className="dice-d20" aria-label={'ทอย ' + d20} title="ทอย d20 ทันที · คลิกขวาหรือกดค้างเพื่อเลือก Advantage / Disadvantage" {...d20Menu} onClick={() => void roll(d20)}>
        <DieShape sides={20} size={44} /><span>d20{modifier ? signed(modifier) : ''}</span></button>
      <div className="dice-pool" role="group" aria-label="เลือกลูกเต๋า">
        {sizes.map((sides, index) => <span key={sides} className="dice-pick" data-active={pool[sides] ? 'true' : undefined}>
          <button type="button" className="dice-face" aria-label={'เพิ่ม d' + sides} title={'เพิ่ม d' + sides + (open ? ' (' + (index + 1) + ')' : '')} onClick={() => add(sides, 1)}>
            <DieShape sides={sides} /><span>d{sides}</span>{pool[sides] ? <b>×{pool[sides]}</b> : null}
          </button>
          {pool[sides] ? <button type="button" className="dice-less" aria-label={'ลด d' + sides} onClick={() => add(sides, -1)}><Minus size={11} aria-hidden="true" /></button> : null}
        </span>)}
      </div>
      <div className="dice-modifier" role="group" aria-label="ตัวปรับ">
        <button type="button" aria-label="ลดตัวปรับ" onClick={() => setModifier(value => Math.max(-99, value - 1))}><Minus size={13} aria-hidden="true" /></button>
        <span>{signed(modifier)}</span>
        <button type="button" aria-label="เพิ่มตัวปรับ" onClick={() => setModifier(value => Math.min(99, value + 1))}><Plus size={13} aria-hidden="true" /></button>
      </div>
      {/* A fixed-size button: the formula sits small under "ทอย" and shortens with "…", so picking dice never shifts the bar. */}
      <button type="button" className="primary dice-go" disabled={!formula} aria-label={formula ? 'ทอย ' + formula : 'ทอย'} title={formula ? 'ทอย ' + formula + ' (Enter)' : 'เลือกลูกเต๋าก่อน'}
        onClick={() => void roll(formula)}><b>ทอย</b>{formula && <small>{formula}</small>}</button>
      <button type="button" className="dice-clear" aria-label="ล้างลูกเต๋าที่เลือก" hidden={!formula && modifier === 0} onClick={clear}><RotateCcw size={14} aria-hidden="true" /></button>
      {dm && <button type="button" className="dice-secret" aria-pressed={privateRoll} aria-label="ทอยลับ"
        title={privateRoll ? 'ทอยลับเปิดอยู่: ผลทอยของคุณเห็นแค่ DM · คลิกเพื่อให้ทุกคนเห็น' : 'ตอนนี้ทุกคนเห็นผลทอยของคุณ · คลิกเพื่อทอยลับ (เห็นแค่ DM)'}
        onClick={() => setPrivateRoll(!privateRoll)}>{privateRoll ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
        <span>{privateRoll ? 'เห็นแค่ DM' : 'ทุกคนเห็น'}</span></button>}
      <span className="dice-tools">
        <button type="button" className="dice-pin" aria-pressed={pinned} aria-label="เปิดแถบลูกเต๋าค้างไว้"
          title={pinned ? 'แถบเปิดค้างอยู่ · คลิกเพื่อให้ซ่อนเองเมื่อเมาส์ออกห่าง' : 'คลิกเพื่อเปิดแถบค้างไว้ (ไม่ซ่อนเอง)'}
          onClick={() => updatePrefs({ dicePin: !pinned })}>{pinned ? <Pin size={14} aria-hidden="true" /> : <PinOff size={14} aria-hidden="true" />}</button>
        <button type="button" className="dice-edge" aria-label={right ? 'ย้ายแถบลูกเต๋าไปขอบล่าง' : 'ย้ายแถบลูกเต๋าไปขอบขวา'} title={right ? 'ย้ายไปขอบล่าง' : 'ย้ายไปขอบขวา'}
          onClick={() => moveTo(right ? 'bottom' : 'right')}>{right ? <PanelBottom size={14} aria-hidden="true" /> : <PanelRight size={14} aria-hidden="true" />}</button>
      </span>
      <button type="button" className="dice-expand" aria-expanded={open} aria-label={open ? 'ย่อเมนูลูกเต๋า' : 'เปิดเมนูลูกเต๋า'} title="เมนูลูกเต๋า (D)" onClick={() => setOpen(!open)}>
        {right ? (open ? <ChevronRight size={16} aria-hidden="true" /> : <ChevronLeft size={16} aria-hidden="true" />)
          : open ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronUp size={16} aria-hidden="true" />}</button>
    </div>
  </section>
}

function DiceTab({ roll, d20, rolls, me }: { roll: (value: string, extra?: Record<string, unknown>) => Promise<void>; d20: string; rolls: Roll[]; me: string }) {
  const [typed, setTyped] = useState('')
  const recent = [...new Set(rolls.filter(entry => entry.name === me && entry.label.startsWith('ทอยเต๋า')).map(entry => entry.formula).reverse())].slice(0, 5)
  return <>
    <div className="dice-quick" role="group" aria-label="ทอย d20 ทันที">
      <button type="button" onClick={() => void roll(d20, { advantage: true })}>d20 Advantage</button>
      <button type="button" onClick={() => void roll(d20, { disadvantage: true })}>d20 Disadvantage</button>
    </div>
    {recent.length > 0 && <div className="dice-recent" role="group" aria-label="สูตรล่าสุด">
      {recent.map(value => <button key={value} type="button" className="bh-chip" onClick={() => void roll(value)}>{value}</button>)}
    </div>}
    <form className="inline dice-typed" onSubmit={event => { event.preventDefault(); if (typed.trim()) void roll(typed.trim()).then(() => setTyped('')) }}>
      <input aria-label="สูตรเต๋า" value={typed} placeholder="พิมพ์สูตร เช่น 2d6+1d4+3" onChange={event => setTyped(event.target.value)} /><button className="primary">ทอย</button>
    </form>
    <small className="muted">ปุ่มลัด: 1–7 เพิ่ม d4…d100 · Enter ทอย · Esc ล้าง · D เปิด/ปิดเมนู</small>
  </>
}

/** Whose rolls the character tab and saved formulas use: the picked creature (DM) or your main character. */
function useCharacter(room: Snapshot, scene: Scene | undefined, pickedActorId?: string) {
  const dm = room.me.role === 'dm'
  const inScene = (actor: Actor) => scene?.tokens.some(token => token.actorId === actor.id)
  const choices = dm ? room.actors.filter(inScene) : room.actors.filter(actor => !actor.temp)
  const main = !dm ? scene?.tokens.find(token => token.role === 'character' && choices.some(actor => actor.id === token.actorId))?.actorId : undefined
  const [chosen, setChosen] = useState<string>()
  const id = choices.some(actor => actor.id === chosen) ? chosen : choices.some(actor => actor.id === pickedActorId) ? pickedActorId : main ?? choices[0]?.id
  const actor = choices.find(item => item.id === id)
  const picker = choices.length > 1 ? <label className="dice-who">ทอยให้<select value={id ?? ''} onChange={event => setChosen(event.target.value)} aria-label="ทอยให้ตัวละคร">
    {choices.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label> : null
  return { actor, picker }
}

function CharacterTab({ room, scene, send, targetId, pickedActorId }: { room: Snapshot; scene?: Scene; send: Send; targetId?: string; pickedActorId?: string }) {
  const { actor, picker } = useCharacter(room, scene, pickedActorId)
  if (!actor) return <p className="muted">ยังไม่มีตัวละคร · สร้างจาก ชีตในห้อง (T)</p>
  const rollAs = (rollType: string, extra: Record<string, unknown> = {}, mode?: string) =>
    void send({ type: 'sheetRoll', rollType, actorId: actor.id, sceneId: scene?.id, targetId, ability: 'STR', ...extra, ...(mode ? { rollMode: mode } : {}) })
  const menu = (rollType: string, extra: Record<string, unknown> = {}) => rollMenuProps(mode => rollAs(rollType, extra, mode), { title: actor.name })
  const save = (key: typeof abilities[number]) => actor.savingThrows?.[key] ? bonusForCheck(actor, actor.savingThrows[key]!) : abilityModifier(actor.abilities[key])
  const skillBonus = (key: Skill) => actor.skillChecks?.[key] ? bonusForCheck(actor, actor.skillChecks[key]!) : abilityModifier(actor.abilities[commonSkills[key]])
  return <div className="dice-character">
    {picker}
    <div className="dice-character-row">
      <button type="button" {...menu('initiative')} onClick={() => rollAs('initiative')}>Initiative {signed(actor.initiative)}</button>
    </div>
    <div className="dice-abilities">{abilities.map(key => <span key={key}>
      <button type="button" {...menu('check', { ability: key })} onClick={() => rollAs('check', { ability: key })} aria-label={key + ' check'}>{key} {signed(abilityModifier(actor.abilities[key]))}</button>
      <button type="button" {...menu('save', { ability: key })} onClick={() => rollAs('save', { ability: key })} aria-label={key + ' save'}>Save {signed(save(key))}</button>
    </span>)}</div>
    <div className="dice-skills">{(Object.keys(commonSkills) as Skill[]).map(key => <button key={key} type="button" data-trained={actor.skillChecks?.[key] ? 'true' : undefined}
      {...menu('check', { ability: commonSkills[key], skill: key })} onClick={() => rollAs('check', { ability: commonSkills[key], skill: key })}>{key} {signed(skillBonus(key))}</button>)}</div>
  </div>
}

function SavedTab({ room, scene, send, pickedActorId, targetId }: { room: Snapshot; scene?: Scene; send: Send; pickedActorId?: string; targetId?: string }) {
  const { actor, picker } = useCharacter(room, scene, pickedActorId)
  // 0.29: in a fight with a target picked, a saved roll is Pending Damage on that target (the DM confirms it).
  const target = scene?.combat && targetId && targetId !== actor?.id ? room.publicActors.find(item => item.id === targetId) : undefined
  const [name, setName] = useState('')
  const [formula, setFormula] = useState('')
  if (!actor) return <p className="muted">ยังไม่มีตัวละคร · สูตรจะเก็บไว้กับชีต</p>
  const list = actor.savedRolls ?? []
  const save = (next: { name: string; formula: string }[]) => send({ type: 'savedRolls', actorId: actor.id, savedRolls: next })
  return <div className="dice-saved">
    {picker}
    {!list.length && <p className="muted">ยังไม่มีสูตร · เช่น Sneak Attack 3d6 หรือ Fireball 8d6 (เก็บกับชีตของ {actor.name})</p>}
    <ul>{list.map((entry, index) => <li key={index}>
      <button type="button" className="primary" onClick={() => void send({ type: 'roll', formula: entry.formula, label: entry.name + ' · ' + actor.name,
        actorId: actor.id, ...(target ? { targetId: target.id } : {}) })}>{entry.name} <small>{entry.formula}{target ? ' → ' + target.name : ''}</small></button>
      <button type="button" className="sheet-icon" aria-label={'ลบสูตร ' + entry.name} onClick={() => void save(list.filter((_, at) => at !== index))}><Trash2 size={13} aria-hidden="true" /></button>
    </li>)}</ul>
    <form className="inline" onSubmit={async event => {
      event.preventDefault()
      if (!name.trim() || !formula.trim()) return
      if (await save([...list, { name: name.trim(), formula: formula.trim() }])) { setName(''); setFormula('') }
    }}>
      <input aria-label="ชื่อสูตร" value={name} onChange={event => setName(event.target.value)} placeholder="ชื่อ เช่น Sneak Attack" maxLength={40} />
      <input aria-label="สูตรที่จะบันทึก" value={formula} onChange={event => setFormula(event.target.value)} placeholder="3d6" maxLength={60} />
      <button>บันทึกสูตร</button>
    </form>
  </div>
}
