import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { Check, X } from 'lucide-react'
import type { Actor } from '../../../shared/model.ts'
import type { ActionDef, ActionStep, SlotChoice, UseActionOptions } from '../../../shared/actions.ts'
import { beamsAt, defaultSlot, spellAction } from '../../../shared/spellActions.ts'
import type { SpellLookup } from '../../../shared/spellActions.ts'
import { scalesCleanly } from '../../../shared/spells.ts'
import { unsureSlot } from '../../state/useCommand.ts'
import { costMarks } from './costMarks.ts'

const slotKey = (slot: Pick<SlotChoice, 'level' | 'pact'>) => (slot.pact ? 'p' : '') + slot.level
const needsTarget = (def: ActionDef) => def.target === 'enemy' || def.target === 'ally' || def.target === 'creature'
const signed = (value: number) => (value >= 0 ? '+' : '') + value

/** What the action will roll, in one line (the slot's dice once a spell is upcast). */
export function stepsText(steps: ActionStep[]) {
  return steps.map(step => {
    if (step.kind === 'attack') return 'ทอยโจมตี ' + signed(step.bonus) + (step.damage ? ' · ' + step.damage + (step.damageKind ? ' ' + step.damageKind : '') : '')
    if (step.kind === 'save') return step.abilities.join('/') + ' Save DC ' + step.dc + (step.damage ? ' · ' + step.damage + (step.damageKind ? ' ' + step.damageKind : '') : '')
      + (step.half ? ' · ผ่านรับครึ่ง' : '') + (step.condition ? ' · พลาดติด ' + step.condition : '')
    if (step.kind === 'damage') return step.formula + (step.damageKind ? ' ' + step.damageKind : '')
    if (step.kind === 'heal') return step.formula === 'pool' ? '' : 'รักษา ' + step.formula
    if (step.kind === 'check') return step.dc ? 'DC ' + step.dc : ''
    return ''
  }).filter(Boolean).join(' · ')
}

/**
 * 0.32: one panel for every choice an action needs before it goes (Context/RELEASE_0.32_PLAN.md 2.2) — the slot,
 * Ritual, how many points, which way, which skill, Prone or push — asked together, with the defaults already
 * picked, so pressing an action is always the same: pick the action, check the panel, confirm (Enter).
 * The bar and the token menu both use it.
 */
export function ActionOptions({ def, actor, fighting, spells, initial, confirm, cancel, floating }: {
  def: ActionDef; actor: Actor; fighting: boolean; spells?: SpellLookup
  /** Already chosen elsewhere (Advantage from the right-click menu). */
  initial: UseActionOptions
  confirm: (options: UseActionOptions) => void; cancel: () => void
  /** From the token menu: floats over the board instead of sitting in the bar. */
  floating?: boolean
}) {
  const find = <K extends NonNullable<ActionDef['options']>[number]['key']>(key: K) =>
    def.options?.find((option): option is Extract<NonNullable<ActionDef['options']>[number], { key: K }> => option.key === key)
  const slotOption = find('slot'), amountOption = find('amount'), modeOption = find('mode'), skillOption = find('skill'), shoveOption = find('shove')
  const spellLevel = def.spell?.level ?? 1
  const [slot, setSlot] = useState(() => {
    if (!slotOption) return ''
    const unsure = def.spell && unsureSlot(actor.id, def.spell.id)
    return slotKey(slotOption.choices.find(choice => unsure && slotKey(choice) === slotKey(unsure)) ?? defaultSlot(slotOption.choices, spellLevel))
  })
  const [ritual, setRitual] = useState(false)
  const [mode, setMode] = useState(modeOption?.choices[0]?.id ?? '')
  const [amount, setAmount] = useState(() => amountOption ? Math.min(amountOption.max, Math.max(amountOption.min, 5)) : 0)
  const [skill, setSkill] = useState<string>(def.id === 'basic:utilize' ? '' : skillOption?.choices[0] ?? '')
  const [shove, setShove] = useState(shoveOption?.choices[0] ?? 'prone')
  const go = useRef<HTMLButtonElement>(null)
  useEffect(() => { go.current?.focus() }, [])

  const picked = slotOption?.choices.find(choice => slotKey(choice) === slot)
  const slotLevel = picked?.level ?? spellLevel
  const cure = mode === 'cure'
  const spell = def.spell && spells?.(def.spell.id)
  const preview = stepsText(spell && picked ? spellAction(actor, spell, slotLevel).steps : def.steps)
  const beams = def.spell?.beams ? beamsAt(def, ritual ? spellLevel : slotLevel) : undefined
  // Darts and beams already say their count; other upcasts the dice can't show are read out as the spell words them.
  const upcast = def.spell?.higherLevels && !def.spell.beams && !ritual && slotLevel > spellLevel && !(spell && scalesCleanly(spell))
  const ritualOffer = Boolean(def.spell?.ritual && !fighting)
  const area = def.spell?.area && def.target === 'none'
  const amountBad = amountOption && !cure && !(amount >= amountOption.min && amount <= amountOption.max)

  function options(): UseActionOptions {
    return {
      ...initial,
      ...(ritual ? { ritual: true } : picked ? { slotLevel: picked.level, ...(picked.pact ? { pact: true } : {}) } : {}),
      ...(amountOption && !cure ? { amount } : {}),
      ...(modeOption ? { mode } : {}),
      ...(skillOption && skill ? { skill: skill as UseActionOptions['skill'] } : {}),
      ...(shoveOption ? { shove } : {})
    }
  }
  const submit = () => { if (!amountBad) confirm(options()) }
  const keys = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel() }
    else if (event.key === 'Enter' && !(event.target as HTMLElement).closest('button')) { event.preventDefault(); submit() }
  }
  const choice = (key: string, pressed: boolean, label: string, pick: () => void, extra: { warn?: string; disabled?: boolean } = {}) =>
    <button type="button" key={key} role="radio" aria-checked={pressed} className={'ab-choice' + (extra.warn ? ' bh-warn' : '')}
      disabled={extra.disabled} title={extra.warn} onClick={pick}>{extra.warn && <span aria-hidden="true">⚠ </span>}{label}</button>

  // From the token menu the target is already the token.
  const goLabel = area ? 'วางพื้นที่' : needsTarget(def) && !floating ? 'เลือกเป้า' : 'ใช้ ' + def.name
  const cost = def.cost.map(item => costMarks[item].glyph + ' ' + costMarks[item].label).join(' + ') || 'ฟรี'
  return <section className={'ab-panel' + (floating ? ' ab-panel-float' : '')} role="group" aria-label={'ตัวเลือก ' + def.name} onKeyDown={keys}>
    <p className="ab-panel-title"><b>{def.name}</b><span>{cost}</span>{preview && <span className="ab-panel-preview">{preview}</span>}</p>
    {slotOption && <div className="ab-panel-row" role="radiogroup" aria-label="ช่องเวท">
      <span className="ab-panel-label">ช่องเวท</span>
      {slotOption.choices.map(entry => choice(slotKey(entry), !ritual && slot === slotKey(entry),
        (entry.pact ? 'Pact ' : '') + 'L' + entry.level + ' · เหลือ ' + entry.left + '/' + entry.max, () => { setSlot(slotKey(entry)); setRitual(false) },
        { warn: entry.left < 1 ? 'ช่องระดับ ' + entry.level + ' หมดแล้ว (ยังกดได้ DM ตัดสิน)' : undefined }))}
      {ritualOffer && choice('ritual', ritual, 'Ritual · +10 นาที ไม่ใช้ช่อง', () => setRitual(true))}
    </div>}
    {!slotOption && ritualOffer && <div className="ab-panel-row" role="radiogroup" aria-label="วิธีร่าย">
      <span className="ab-panel-label">วิธีร่าย</span>
      {choice('normal', !ritual, 'ปกติ', () => setRitual(false))}
      {choice('ritual', ritual, 'Ritual · +10 นาที', () => setRitual(true))}
    </div>}
    {beams !== undefined && <p className="ab-panel-note">{beams} ลูก · เลือกเป้าซ้ำได้ (คลิก Token เดิมอีกครั้งเพื่อเพิ่มลูก)</p>}
    {upcast && <p className="ab-panel-note"><b>ร่ายระดับสูงขึ้น:</b> {def.spell!.higherLevels}</p>}
    {modeOption && <div className="ab-panel-row" role="radiogroup" aria-label="แบบที่ใช้">
      <span className="ab-panel-label">แบบ</span>
      {modeOption.choices.map(entry => choice(entry.id, mode === entry.id, entry.label, () => setMode(entry.id)))}
    </div>}
    {amountOption && <label className="ab-panel-row ab-panel-amount">
      <span className="ab-panel-label">จำนวนแต้ม</span>
      <input type="number" inputMode="numeric" min={amountOption.min} max={amountOption.max} value={cure ? 5 : amount} disabled={cure}
        aria-label={'จำนวนแต้ม (' + amountOption.min + '–' + amountOption.max + ')'} aria-invalid={amountBad || undefined}
        onChange={event => setAmount(Number(event.target.value))} />
      <span className="ab-panel-hint">{cure ? 'ถอน Poisoned ใช้ 5 แต้ม' : 'ได้ ' + amountOption.min + '–' + amountOption.max}</span>
    </label>}
    {skillOption && <div className="ab-panel-row" role="radiogroup" aria-label="Skill">
      <span className="ab-panel-label">Skill</span>
      {def.id === 'basic:utilize' && choice('none', skill === '', 'ไม่ทอย', () => setSkill(''))}
      {skillOption.choices.map(entry => choice(entry, skill === entry, entry, () => setSkill(entry)))}
    </div>}
    {shoveOption && <div className="ab-panel-row" role="radiogroup" aria-label="ผลของ Shove">
      <span className="ab-panel-label">ผล</span>
      {shoveOption.choices.map(entry => choice(entry, shove === entry, entry === 'prone' ? 'ล้ม (Prone)' : 'ผลัก 5 ฟุต', () => setShove(entry)))}
    </div>}
    {area && <p className="ab-panel-note">ยืนยันแล้วลากบนกระดานเพื่อวาง {def.spell!.area!.label}</p>}
    <div className="ab-panel-actions">
      <button type="button" ref={go} className="primary" disabled={amountBad} onClick={submit}><Check size={14} aria-hidden="true" /> {goLabel}</button>
      <button type="button" onClick={cancel}><X size={14} aria-hidden="true" /> ยกเลิก</button>
    </div>
  </section>
}
