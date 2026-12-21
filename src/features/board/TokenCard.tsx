import { useState } from 'react'
import { Footprints, HeartPulse, Shield, X } from 'lucide-react'
import { abilities, damageKinds } from '../../../shared/model.ts'
import type { Actor, DamageKind, Snapshot } from '../../../shared/model.ts'
import { abilityModifier, bonusForCheck, commonSkills } from '../../../shared/characterStats.ts'
import type { Skill } from '../../../shared/characterStats.ts'
import { acOf, acSources } from '../../../shared/effects.ts'
import { speedNow } from '../../../shared/movement.ts'
import { ConditionBadges } from '../combat/ConditionBadges.tsx'
import { AcControl } from '../combat/AcControl.tsx'
import type { Command } from '../../state/useCommand.ts'

const signed = (value: number) => (value >= 0 ? '+' : '') + value
type View = Snapshot['publicActors'][number]

/**
 * The card shown while the mouse rests on a token (0.20): AC, HP, Speed, saves, trained skills, conditions
 * and attacks, without opening the sheet. Creatures this seat does not control show only name and conditions
 * (and AC for player characters).
 */
export function TokenCard({ view, sheet, at, command, enter, leave, close }: {
  view: View; sheet?: Actor; at: { x: number; y: number }
  command?: (command: Command) => Promise<boolean>; enter: () => void; leave: () => void
  /** Opened by touch: there is no pointer to rest on it, so it stays until closed. */
  close?: () => void
}) {
  const [editAc, setEditAc] = useState(false)
  const ac = sheet ? acOf(sheet) : view.ac !== undefined ? acOf({ ac: view.ac, effects: view.effects }) : undefined
  const saves = sheet ? abilities.map(key => {
    const trained = sheet.savingThrows?.[key]
    return { key, bonus: trained ? bonusForCheck(sheet, trained) : abilityModifier(sheet.abilities[key]), trained: Boolean(trained) }
  }) : []
  const skills = sheet ? (Object.keys(sheet.skillChecks ?? {}) as Skill[]).map(key => ({ key, bonus: bonusForCheck(sheet, sheet.skillChecks![key]!) })) : []
  return <aside className="token-card" style={{ left: at.x, top: at.y }} aria-label={'การ์ด ' + view.name} onPointerEnter={close ? undefined : enter} onPointerLeave={close ? undefined : leave}>
    {close && <button type="button" className="bh-icon-button token-card-close" aria-label="ปิดการ์ด" onClick={close}><X size={16} aria-hidden="true" /></button>}
    <header><b>{view.name}</b>{sheet?.classLevel && <small>{sheet.classLevel}</small>}</header>
    <div className="token-card-stats">
      {ac !== undefined && <button type="button" className="token-card-ac" disabled={!command} title={sheet ? acSources(sheet) : undefined}
        aria-label={'AC ' + ac + (command ? ' · ปรับ AC' : '')} onClick={() => setEditAc(open => !open)}><Shield size={13} aria-hidden="true" /> AC {ac}</button>}
      {sheet && <span><HeartPulse size={13} aria-hidden="true" /> {sheet.hp}/{sheet.maxHp}{sheet.tempHp ? ' +' + sheet.tempHp : ''}</span>}
      {sheet && <span><Footprints size={13} aria-hidden="true" /> {speedNow(sheet)} ft.</span>}
    </div>
    {editAc && sheet && command && <AcControl actor={sheet} command={command} />}
    {sheet && <p className="token-card-saves">เซฟ {saves.map(save => <span key={save.key} data-trained={save.trained || undefined}>{save.key} {signed(save.bonus)}</span>)}</p>}
    {skills.length > 0 && <p className="token-card-skills">{skills.map(skill => <span key={skill.key}>{skill.key} {signed(skill.bonus)}<small> {commonSkills[skill.key]}</small></span>)}</p>}
    {(view.conditions || view.effects?.length) ? <ConditionBadges creature={view} max={8} size={13} /> : null}
    {sheet && (sheet.attacks?.length ? <ul className="token-card-attacks">{sheet.attacks.slice(0, 4).map((attack, index) =>
      <li key={index}>{attack.name} <b>{signed(attack.bonus)}</b> · {attack.damage}</li>)}</ul>
      : <p className="token-card-attacks">โจมตี <b>{signed(sheet.attack)}</b> · {sheet.damage}</p>)}
  </aside>
}

/** 0.20, DM: the same ±HP to every selected token, with a damage type; one undo step. */
export function GroupHp({ actorIds, command }: { actorIds: string[]; command: (command: Command) => Promise<boolean> }) {
  const [value, setValue] = useState('')
  const [kind, setKind] = useState<DamageKind>('untyped')
  return <form className="group-hp" aria-label={'ปรับ HP ' + actorIds.length + ' ตัว'} onSubmit={async event => {
    event.preventDefault()
    const amount = Math.trunc(Number(value))
    if (!amount) return
    if (await command({ type: 'groupHp', actorIds, mode: amount < 0 ? 'damage' : 'heal', amount: Math.abs(amount), damageKind: kind })) setValue('')
  }}>
    <span>{actorIds.length} ตัว</span>
    <input value={value} onChange={event => setValue(event.target.value)} inputMode="numeric" placeholder="±HP" aria-label="ปรับ HP ทุกตัวที่เลือก" title="-8 เพื่อลด 8 HP ทุกตัว หรือ 5 เพื่อรักษา แล้วกด Enter" />
    <select value={kind} onChange={event => setKind(event.target.value as DamageKind)} aria-label="ประเภทความเสียหาย">
      {(Object.keys(damageKinds) as DamageKind[]).map(key => <option key={key} value={key}>{damageKinds[key][0]}</option>)}
    </select>
    <button>ใช้</button>
  </form>
}
