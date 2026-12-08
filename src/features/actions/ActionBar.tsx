import { useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { ChevronDown, ChevronUp, Pencil, Plus, X } from 'lucide-react'
import type { Actor, Scene } from '../../../shared/model.ts'
import type { RollMode } from '../../../shared/advantage.ts'
import { rollMenuProps } from '../../ui/RollMenu.tsx'
import type { ActionBarModel, ActionCost, CustomAction, UseActionOptions } from '../../../shared/actions.ts'
import type { BarAction } from './types.ts'
import { CustomActionForm } from './CustomActionForm.tsx'
import { readPref, writePref } from './prefs.ts'
import { econGlyph, econText } from '../combat/economyText.ts'

/** Symbol and word for each cost, so a cost never rests on colour alone. */
export const costMarks: Record<ActionCost, { glyph: string; label: string }> = {
  action: { glyph: '●', label: 'Action' },
  attack: { glyph: '●', label: 'Attack' },
  bonus: { glyph: '▲', label: 'Bonus' },
  reaction: { glyph: '⟲', label: 'Reaction' },
  free: { glyph: '○', label: 'ฟรี' }
}

export function rangeText(range: BarAction['range']) {
  if (!range) return ''
  if (range.normal) return range.long ? range.normal + '/' + range.long + ' ft' : range.normal + ' ft'
  return range.reach ? range.reach + ' ft' : ''
}

const needsTarget = (def: BarAction) => def.target === 'enemy' || def.target === 'ally' || def.target === 'creature'
const rolls = (def: BarAction) => def.steps.some(step => step.kind === 'attack' || step.kind === 'check' || step.kind === 'save')

/**
 * The Action Bar (0.31): one place for a creature's turn. The header gathers what it can spend
 * (symbol + count, never colour alone); the buttons are every action it has, grouped by where
 * they come from, each showing its cost, what it spends, its range and mastery before it is pressed.
 * A button the rules say not to press now keeps working: it only turns to the warning style with the reason.
 */
export function ActionBar({ actor, model, scene, dm, choose, endConcentration, saveCustom, deleteCustom, phone }: {
  actor: Actor; model: ActionBarModel; scene?: Scene; dm: boolean
  /** Pressed: a targeted action goes to the board's targeting mode, the rest run at once. */
  choose: (def: BarAction, options: UseActionOptions) => void
  endConcentration: (effectId: string) => void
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
    if (!element || !table || phone) return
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
    // Shove / Search…: pick the option first (one tap), then go on.
    if (def.options?.length) { setPicking({ def, mode }); return }
    go(def, mode ? { rollMode: mode } : {})
  }
  function go(def: BarAction, options: UseActionOptions) {
    setPicking(undefined)
    if (phone && needsTarget(def)) setCollapsed(true)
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
      <button type="button" aria-label={'จบสมาธิ ' + header.concentration.label} onClick={() => endConcentration(header.concentration!.effectId)}><X size={12} aria-hidden="true" /></button>
    </span>}
  </div>

  const button = (def: BarAction) => {
    const warn = def.warnings.length > 0
    const meta = [rangeText(def.range), def.mastery, ...def.consumes.map(item => item.kind === 'resource' ? item.name + ' ' + item.amount : 'ช่อง L' + item.level)].filter(Boolean)
    const reasons = def.warnings.map(item => item.text).join(' · ')
    const title = [def.label, warn ? reasons : '', rolls(def) ? 'คลิกขวาหรือกดค้าง: เลือก Advantage / Disadvantage' : ''].filter(Boolean).join('\n')
    const custom = def.source === 'custom' ? customs.find(item => 'custom:' + item.id === def.id) : undefined
    return <li key={def.id} className="ab-item">
      <button type="button" className={'ab-action' + (warn ? ' bh-warn' : '')} data-source={def.source}
        aria-label={def.name} aria-description={warn ? reasons : def.label} title={title}
        {...(rolls(def) ? rollMenuProps(mode => press(def, mode), { title: def.name }) : {})}
        onClick={() => press(def)}>
        <span className="ab-cost" aria-hidden="true">{def.cost.length ? def.cost.map(cost => costMarks[cost].glyph).join('') : '○'}</span>
        <span className="ab-name">{warn && <span aria-hidden="true">⚠ </span>}{def.name}</span>
        <span className="ab-meta">{def.cost.map(cost => costMarks[cost].label).join(' + ') || 'ฟรี'}{meta.length ? ' · ' + meta.join(' · ') : ''}</span>
      </button>
      {custom && <button type="button" className="ab-edit" aria-label={'แก้ ' + custom.name} onClick={() => setEditing(custom)}><Pencil size={12} aria-hidden="true" /></button>}
    </li>
  }

  const option = picking?.def.options?.[0]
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
    {picking && option && <div className="ab-options" role="group" aria-label={'ตัวเลือก ' + picking.def.name}>
      <span>{picking.def.name}:</span>
      {option.key === 'shove'
        ? option.choices.map(choice => <button type="button" key={choice} onClick={() => go(picking.def, { shove: choice, ...(picking.mode ? { rollMode: picking.mode } : {}) })}>{choice === 'prone' ? 'ล้ม (Prone)' : 'ผลัก 5 ฟุต'}</button>)
        : option.key === 'skill' && option.choices.map(choice => <button type="button" key={choice} onClick={() => go(picking.def, { skill: choice, ...(picking.mode ? { rollMode: picking.mode } : {}) })}>{choice}</button>)}
      {option.key === 'skill' && picking.def.id === 'basic:utilize' && <button type="button" onClick={() => go(picking.def, {})}>ไม่ทอย</button>}
      <button type="button" aria-label="ยกเลิก" onClick={() => setPicking(undefined)}><X size={14} aria-hidden="true" /></button>
    </div>}
  </section>
    {/* Outside the bar: the bar is transformed and low in the stack, a dialog must not be. */}
    {editing && <CustomActionForm actor={actor} initial={editing === 'new' ? undefined : editing} dm={dm} scene={scene}
      close={() => setEditing(undefined)} save={action => { saveCustom(action); setEditing(undefined) }}
      remove={editing === 'new' ? undefined : () => { deleteCustom((editing as CustomAction).id); setEditing(undefined) }} />}
  </>
}
