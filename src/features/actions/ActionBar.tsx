import { useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { ChevronDown, ChevronUp, Pencil, Plus, X } from 'lucide-react'
import type { Actor, Scene } from '../../../shared/model.ts'
import type { RollMode } from '../../../shared/advantage.ts'
import { rollMenuProps } from '../../ui/RollMenu.tsx'
import type { ActionBarModel, CustomAction, UseActionOptions } from '../../../shared/actions.ts'
import type { SpellLookup } from '../../../shared/spellActions.ts'
import type { BarAction } from './types.ts'
import { CustomActionForm } from './CustomActionForm.tsx'
import { ActionOptions, asksOptions } from './ActionOptions.tsx'
import { readPref, writePref } from './prefs.ts'
import { costMarks } from './costMarks.ts'
import { econGlyph, econText } from '../combat/economyText.ts'

export { costMarks }

export function rangeText(range: BarAction['range']) {
  if (!range) return ''
  if (range.normal) return range.long ? range.normal + '/' + range.long + ' ft' : range.normal + ' ft'
  return range.reach ? range.reach + ' ft' : ''
}

const needsTarget = (def: BarAction) => def.target === 'enemy' || def.target === 'ally' || def.target === 'creature'
/** 0.32: what a button spends, shortly ("ช่อง L1+", "Focus Points 1"). */
const spendText = (def: BarAction) => def.consumes.map(item => item.kind === 'resource' ? item.name + ' ' + item.amount
  : 'ช่อง L' + (def.spell ? def.spell.level + '+' : item.level))
/** The longer text a button shows on hover: its line, a spell's description, a monster's stat block entry. */
const detailText = (def: BarAction) => [def.recharge, def.label, def.text && def.text !== def.label ? def.text : '',
  def.spell?.description ? (def.spell.description.length > 280 ? def.spell.description.slice(0, 280) + '…' : def.spell.description) : ''].filter(Boolean).join('\n')
const rolls = (def: BarAction) => def.steps.some(step => step.kind === 'attack' || step.kind === 'check' || step.kind === 'save')

/**
 * The Action Bar (0.31): one place for a creature's turn. The header gathers what it can spend
 * (symbol + count, never colour alone); the buttons are every action it has, grouped by where
 * they come from, each showing its cost, what it spends, its range and mastery before it is pressed.
 * A button the rules say not to press now keeps working: it only turns to the warning style with the reason.
 */
export function ActionBar({ actor, model, scene, dm, spells, choose, endConcentration, saveCustom, deleteCustom, phone }: {
  actor: Actor; model: ActionBarModel; scene?: Scene; dm: boolean
  /** The spell catalog (0.32): the option panel shows a spell's dice at the picked slot. */
  spells?: SpellLookup
  /** Pressed: a targeted action goes to the board's targeting mode, the rest run at once. */
  choose: (def: BarAction, options: UseActionOptions) => void
  /** The ◎ chip's X: situational:endConcentration. */
  endConcentration: () => void
  saveCustom: (action: CustomAction) => void
  deleteCustom: (id: string) => void
  /** Phones: a bottom sheet with a pull-tab instead of a bar over the board. */
  phone: boolean
}) {
  const [collapsed, setCollapsed] = useState(() => readPref('collapsed', phone))
  const [picking, setPicking] = useState<{ def: BarAction; mode?: RollMode }>()
  const [editing, setEditing] = useState<CustomAction | 'new'>()
  // 0.31 QA: tell the table how tall the bar stands, so the result card floats above it, never over its buttons.
  const section = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const element = section.current
    const table = element?.closest<HTMLElement>('.table')
    // 0.32 QA: on phones too — the pending-save card stands above the sheet instead of over its buttons.
    if (!element || !table) return
    const measure = () => table.style.setProperty('--ab-height', element.offsetHeight + 'px')
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => { observer.disconnect(); table.style.removeProperty('--ab-height') }
  }, [phone])
  const toggle = () => setCollapsed(value => { writePref('collapsed', !value); return !value })
  const { header } = model
  const customs = actor.customActions ?? []

  function press(def: BarAction, mode?: RollMode) {
    // 0.32: anything with a choice (slot, Ritual, points, mode, skill, Shove) asks it in the one option panel first.
    if (asksOptions(def, header.inCombat)) { setPicking({ def, mode }); return }
    go(def, mode ? { rollMode: mode } : {})
  }
  function go(def: BarAction, options: UseActionOptions) {
    setPicking(undefined)
    if (phone && (needsTarget(def) || def.spell?.area)) setCollapsed(true)
    choose(def, options)
  }

  const resourceStrip = <div className="action-bar-header" role="group" aria-label={'ทรัพยากรของ ' + actor.name}>
    {header.inCombat && <>
      <span className="ab-res" data-spent={header.action.used >= header.action.allowed || undefined} data-over={header.action.used > header.action.allowed || undefined}
        title="Action ในเทิร์นนี้"><i aria-hidden="true">{econGlyph.action}</i> {econText.action(header.action.allowed - header.action.used, header.action.allowed)}</span>
      <span className="ab-res" data-spent={header.bonus.used >= 1 || undefined} data-over={header.bonus.used > 1 || undefined}
        title="Bonus Action ในเทิร์นนี้"><i aria-hidden="true">{econGlyph.bonus}</i> {econText.bonus(1 - header.bonus.used)}</span>
      <span className="ab-res" data-spent={header.reaction.used || undefined} title="คืนเมื่อเริ่มเทิร์นของตัวเอง">
        <i aria-hidden="true">{econGlyph.reaction}</i> {econText.reaction(Boolean(header.reaction.used))}</span>
      {header.movement && <span className="ab-res" data-over={header.movement.left < 0 || undefined} title="ระยะเดินที่เหลือในเทิร์นนี้">
        <i aria-hidden="true">{econGlyph.move}</i> {econText.move(header.movement.left, header.movement.speed)}</span>}
      {header.disengaged && <span className="ab-res" title="ใช้ Disengage แล้วในเทิร์นนี้">Disengage</span>}
    </>}
    {!header.inCombat && <span className="ab-res ab-free" title="นอกการต่อสู้ไม่นับต้นทุน">นอกการต่อสู้ · ไม่นับต้นทุน</span>}
    {header.slots.map(slot => <span key={slot.level} className="ab-res ab-slots" title={'ช่องเวทระดับ ' + slot.level + ' เหลือ ' + slot.left + '/' + slot.max}>
      L{slot.level} <span aria-hidden="true">{'◆'.repeat(Math.max(0, slot.left))}{'◇'.repeat(Math.max(0, slot.max - slot.left))}</span>
      <span className="sr-only">{slot.left}/{slot.max}</span></span>)}
    {header.resources.map(item => <span key={item.name} className="ab-res" data-spent={item.max - item.used <= 0 || undefined}
      title={item.name + ' เหลือ ' + (item.max - item.used) + '/' + item.max}>{item.name} {item.max - item.used}/{item.max}</span>)}
    {header.concentration && <span className="ab-res ab-conc" title="กำลังรักษาสมาธิ">
      ◎ {header.concentration.label}
      <button type="button" aria-label={'จบสมาธิ ' + header.concentration.label} onClick={endConcentration}><X size={12} aria-hidden="true" /></button>
    </span>}
  </div>

  const button = (def: BarAction) => {
    const warn = def.warnings.length > 0
    const meta = [rangeText(def.range), def.mastery, def.recharge, ...spendText(def)].filter(Boolean)
    const reasons = def.warnings.map(item => item.text).join(' · ')
    const title = [detailText(def), warn ? reasons : '', rolls(def) ? 'คลิกขวาหรือกดค้าง: เลือก Advantage / Disadvantage' : ''].filter(Boolean).join('\n')
    const spell = def.spell
    const custom = def.source === 'custom' ? customs.find(item => 'custom:' + item.id === def.id) : undefined
    return <li key={def.id} className="ab-item">
      <button type="button" className={'ab-action' + (warn ? ' bh-warn' : '')} data-source={def.source}
        aria-label={def.name} aria-description={warn ? reasons : def.label} title={title}
        {...(rolls(def) ? rollMenuProps(mode => press(def, mode), { title: def.name }) : {})}
        onClick={() => press(def)}>
        <span className="ab-cost" aria-hidden="true">{def.cost.length ? def.cost.map(cost => costMarks[cost].glyph).join('') : '○'}</span>
        <span className="ab-name">{warn && <span aria-hidden="true">⚠ </span>}
          {spell && <span className="ab-level" title={spell.level ? 'เวทระดับ ' + spell.level : 'Cantrip'}>{spell.level || 'C'}</span>}
          {def.name}
          {spell?.concentration && <span className="ab-mark" title="Concentration"> ◎</span>}
          {spell?.ritual && <span className="ab-mark" title="Ritual"> Ⓡ</span>}</span>
        <span className="ab-meta">{def.cost.map(cost => costMarks[cost].label).join(' + ') || 'ฟรี'}{meta.length ? ' · ' + meta.join(' · ') : ''}</span>
      </button>
      {custom && <button type="button" className="ab-edit" aria-label={'แก้ ' + custom.name} onClick={() => setEditing(custom)}><Pencil size={12} aria-hidden="true" /></button>}
    </li>
  }

  return <><section ref={section} className={'action-bar' + (phone ? ' sheet' : '') + (collapsed ? ' collapsed' : '')} aria-label={'Action Bar ของ ' + actor.name}
    style={{ '--ab-groups': model.groups.length } as CSSProperties}>
    <header className="action-bar-top">
      <b className="action-bar-who">{actor.name}{header.myTurn && <span className="ab-turn"> · เทิร์นนี้</span>}</b>
      {!collapsed && resourceStrip}
      <button type="button" className="action-bar-toggle" aria-expanded={!collapsed} aria-label={collapsed ? 'เปิด Action Bar' : 'ย่อ Action Bar'} onClick={toggle}>
        {collapsed ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}</button>
    </header>
    {!collapsed && <div className="action-bar-groups">
      {model.groups.map(group => <div key={group.source} className="ab-group" role="group" aria-label={group.label}>
        <span className="ab-group-label" aria-hidden="true">{group.label}</span>
        <ul>{group.actions.map(button)}</ul>
      </div>)}
      <div className="ab-group" role="group" aria-label="กำหนดเอง (สร้างใหม่)">
        {!model.groups.some(group => group.source === 'custom') && <span className="ab-group-label" aria-hidden="true">กำหนดเอง</span>}
        <ul><li className="ab-item"><button type="button" className="ab-action ab-add" onClick={() => setEditing('new')} title="สร้าง action เอง (homebrew, ของที่ระบบยังไม่รู้จัก)">
          <Plus size={14} aria-hidden="true" /><span className="ab-name">สร้าง Action</span></button></li></ul>
      </div>
    </div>}
    {picking && !collapsed && <ActionOptions key={picking.def.id} def={picking.def} actor={actor} fighting={header.inCombat} spells={spells}
      initial={picking.mode ? { rollMode: picking.mode } : {}} confirm={options => go(picking.def, options)} cancel={() => setPicking(undefined)} />}
  </section>
    {/* Outside the bar: the bar is transformed and low in the stack, a dialog must not be. */}
    {editing && <CustomActionForm actor={actor} initial={editing === 'new' ? undefined : editing} dm={dm} scene={scene}
      close={() => setEditing(undefined)} save={action => { saveCustom(action); setEditing(undefined) }}
      remove={editing === 'new' ? undefined : () => { deleteCustom((editing as CustomAction).id); setEditing(undefined) }} />}
  </>
}
