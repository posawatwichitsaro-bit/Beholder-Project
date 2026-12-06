import { useState } from 'react'
import type { FormEvent } from 'react'
import type { Ability, Actor, DamageKind, Scene } from '../../../shared/model.ts'
import { abilities, damageKinds } from '../../../shared/model.ts'
import type { ActionCost, ActionTarget, CustomAction } from '../../../shared/actions.ts'
import { Dialog } from '../../ui/Dialog.tsx'
import { conditionThai, srdConditions } from '../../../shared/conditions.ts'

type Kind = 'attack' | 'save' | 'damage' | 'none'
const costs: [ActionCost, string][] = [['action', '● Action'], ['attack', '● Attack (1 ครั้งใน Attack action)'], ['bonus', '▲ Bonus Action'], ['reaction', '⟲ Reaction'], ['free', '○ ฟรี']]
const targets: [ActionTarget, string][] = [['enemy', 'ศัตรู'], ['ally', 'พวกเดียวกัน'], ['creature', 'ใครก็ได้'], ['self', 'ตัวเอง'], ['none', 'ไม่มีเป้า']]
/** Conditions a failed save can put on (Concentration is the caster's, never the target's). */
const saveConditions = srdConditions.filter(name => name !== 'Concentration')
const newId = () => Math.random().toString(36).slice(2, 10)

/**
 * Write an action on the sheet (0.31, contract 2.5): homebrew, a magic item, anything the
 * rules engine does not know. It covers the old typed-in Spell Attack too ("โบนัส: Spell Attack").
 */
export function CustomActionForm({ actor, initial, close, save, remove }: {
  actor: Actor; initial?: CustomAction; dm: boolean; scene?: Scene
  close: () => void; save: (action: CustomAction) => void; remove?: () => void
}) {
  const [name, setName] = useState(initial?.name ?? '')
  const [text, setText] = useState(initial?.text ?? '')
  const [cost, setCost] = useState<ActionCost>(initial?.cost ?? 'action')
  const [kind, setKind] = useState<Kind>(initial?.attack ? 'attack' : initial?.save ? 'save' : initial?.damage ? 'damage' : 'none')
  const [spellBonus, setSpellBonus] = useState(initial?.attack?.bonus === 'spell')
  const [bonus, setBonus] = useState(typeof initial?.attack?.bonus === 'number' ? initial.attack.bonus : 0)
  const [ability, setAbility] = useState<Ability>(initial?.save?.ability ?? 'DEX')
  const [spellDc, setSpellDc] = useState(initial?.save?.dc === 'spell')
  const [dc, setDc] = useState(typeof initial?.save?.dc === 'number' ? initial.save.dc : 13)
  const [half, setHalf] = useState(Boolean(initial?.save?.half))
  const [condition, setCondition] = useState(initial?.save?.condition ?? '')
  const [damage, setDamage] = useState(initial?.attack?.damage ?? initial?.save?.damage ?? initial?.damage?.formula ?? '')
  const [damageKind, setDamageKind] = useState<DamageKind | ''>(initial?.attack?.damageKind ?? initial?.save?.damageKind ?? initial?.damage?.damageKind ?? '')
  const [heal, setHeal] = useState(initial?.heal ?? '')
  const [target, setTarget] = useState<ActionTarget | ''>(initial?.target ?? '')
  const [resource, setResource] = useState(initial?.consumes?.resource ?? '')
  const [slotLevel, setSlotLevel] = useState(initial?.consumes?.slotLevel ?? 0)

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!name.trim()) return
    const kindOf = damageKind || undefined
    const action: CustomAction = {
      id: initial?.id ?? newId(), name: name.trim(), cost,
      ...(text.trim() ? { text: text.trim() } : {}),
      ...(kind === 'attack' ? { attack: { bonus: spellBonus ? 'spell' : bonus, ...(damage ? { damage } : {}), ...(kindOf ? { damageKind: kindOf } : {}) } } : {}),
      ...(kind === 'save' ? { save: { ability, dc: spellDc ? 'spell' : dc, ...(damage ? { damage } : {}), ...(kindOf ? { damageKind: kindOf } : {}), ...(half ? { half } : {}), ...(condition.trim() ? { condition: condition.trim() } : {}) } } : {}),
      ...(kind === 'damage' && damage ? { damage: { formula: damage, ...(kindOf ? { damageKind: kindOf } : {}) } } : {}),
      ...(heal.trim() ? { heal: heal.trim() } : {}),
      ...(target ? { target } : {}),
      ...(resource || slotLevel ? { consumes: { ...(resource ? { resource, amount: 1 } : {}), ...(slotLevel ? { slotLevel } : {}) } } : {})
    }
    save(action)
  }

  return <Dialog title={initial ? 'แก้ Action · ' + initial.name : 'สร้าง Action ของ ' + actor.name} onClose={close}
    footer={<>
      {remove && <button type="button" className="danger" onClick={remove}>ลบ</button>}
      <button type="button" onClick={close}>ยกเลิก</button>
      <button type="submit" form="custom-action-form" className="primary" disabled={!name.trim()}>บันทึก</button>
    </>}>
    <form id="custom-action-form" className="custom-action-form" onSubmit={submit}>
      <label>ชื่อ<input value={name} onChange={event => setName(event.target.value)} maxLength={60} required autoFocus /></label>
      <label>ต้นทุน<select value={cost} onChange={event => setCost(event.target.value as ActionCost)}>
        {costs.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <fieldset><legend>ทอยอะไร</legend>
        {([['attack', 'ทอยโจมตี'], ['save', 'ให้เป้าทอย Save'], ['damage', 'ทอยความเสียหายตรง'], ['none', 'ไม่ทอย']] as [Kind, string][]).map(([value, label]) =>
          <label key={value} className="inline"><input type="radio" name="kind" checked={kind === value} onChange={() => setKind(value)} />{label}</label>)}
      </fieldset>
      {kind === 'attack' && <div className="row">
        <label className="inline"><input type="checkbox" checked={spellBonus} onChange={event => setSpellBonus(event.target.checked)} />ใช้ Spell Attack ({actor.spellAttack >= 0 ? '+' : ''}{actor.spellAttack})</label>
        {!spellBonus && <label>โบนัส<input type="number" value={bonus} onChange={event => setBonus(Number(event.target.value))} /></label>}
      </div>}
      {kind === 'save' && <div className="row">
        <label>Save<select value={ability} onChange={event => setAbility(event.target.value as Ability)}>{abilities.map(item => <option key={item}>{item}</option>)}</select></label>
        <label className="inline"><input type="checkbox" checked={spellDc} onChange={event => setSpellDc(event.target.checked)} />DC เวท ({actor.spellDC})</label>
        {!spellDc && <label>DC<input type="number" value={dc} onChange={event => setDc(Number(event.target.value))} /></label>}
        <label className="inline"><input type="checkbox" checked={half} onChange={event => setHalf(event.target.checked)} />ผ่านแล้วโดนครึ่ง</label>
        <label>ไม่ผ่านแล้วติดสภาพ (ไม่บังคับ)<input value={condition} onChange={event => setCondition(event.target.value)} list="custom-action-conditions"
          maxLength={40} placeholder="เช่น Prone" title="DM ยืนยันก่อนใส่สภาพให้เป้า" /></label>
        <datalist id="custom-action-conditions">{saveConditions.map(item => <option key={item} value={item}>{conditionThai[item]}</option>)}</datalist>
      </div>}
      {kind !== 'none' && <div className="row">
        <label>ความเสียหาย<input value={damage} onChange={event => setDamage(event.target.value)} placeholder="เช่น 2d6+3" /></label>
        <label>ชนิด<select value={damageKind} onChange={event => setDamageKind(event.target.value as DamageKind | '')}>
          <option value="">—</option>{(Object.keys(damageKinds) as DamageKind[]).map(item => <option key={item} value={item}>{damageKinds[item][0]}</option>)}</select></label>
      </div>}
      <label>รักษา (ไม่บังคับ)<input value={heal} onChange={event => setHeal(event.target.value)} placeholder="เช่น 1d8+3" /></label>
      <div className="row">
        <label>เป้า<select value={target} onChange={event => setTarget(event.target.value as ActionTarget | '')}>
          <option value="">อัตโนมัติ</option>{targets.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label>หักทรัพยากร<select value={resource} onChange={event => setResource(event.target.value)}>
          <option value="">—</option>{(actor.resources ?? []).map(item => <option key={item.name}>{item.name}</option>)}</select></label>
        <label>ช่องเวท<select value={slotLevel} onChange={event => setSlotLevel(Number(event.target.value))}>
          <option value={0}>—</option>{[1, 2, 3, 4, 5, 6, 7, 8, 9].map(level => <option key={level} value={level}>L{level}</option>)}</select></label>
      </div>
      <label>ข้อความบนการ์ด<textarea value={text} onChange={event => setText(event.target.value)} rows={2} maxLength={400} /></label>
    </form>
  </Dialog>
}
