import { useState } from 'react'
import { Droplet, X } from 'lucide-react'
import { damageKinds } from '../../../shared/model.ts'
import type { Actor, DamageKind } from '../../../shared/model.ts'
import type { Command } from '../../state/useCommand.ts'

/**
 * Ongoing damage (0.20): Bleeding 1d4 at the start of its turn, Burning 1d6 fire at the end… rolled and taken
 * by itself on that creature's turn. Optionally a save at the end of each turn ends it.
 */
export function OngoingDamage({ actor, command }: { actor: Actor; command: (command: Command) => Promise<boolean> }) {
  const [name, setName] = useState('Bleeding')
  const [formula, setFormula] = useState('1d4')
  const [kind, setKind] = useState<DamageKind>('slashing')
  const [at, setAt] = useState<'start' | 'end'>('start')
  const [dc, setDc] = useState('')
  const [ability, setAbility] = useState('CON')
  const running = (actor.effects ?? []).filter(effect => effect.damage)
  return <form className="ongoing-damage" aria-label={'ความเสียหายต่อเนื่องของ ' + actor.name} onSubmit={event => {
    event.preventDefault()
    void command({
      type: 'addEffect', targetIds: [actor.id], condition: name.trim() || 'Ongoing', damage: { formula: formula.trim(), kind, at },
      ...(dc ? { save: { ability, dc: Number(dc), at: 'end' } } : {})
    })
  }}>
    <b><Droplet size={13} aria-hidden="true" /> ความเสียหายต่อเนื่อง</b>
    <div className="ongoing-fields">
      <input value={name} onChange={event => setName(event.target.value)} aria-label="ชื่อ" maxLength={40} list="ongoing-names" />
      <datalist id="ongoing-names"><option value="Bleeding" /><option value="Burning" /><option value="Poisoned" /><option value="Acid" /></datalist>
      <input value={formula} onChange={event => setFormula(event.target.value)} aria-label="สูตรเต๋า" placeholder="1d6" size={5} />
      <select value={kind} onChange={event => setKind(event.target.value as DamageKind)} aria-label="ประเภทความเสียหาย">
        {(Object.keys(damageKinds) as DamageKind[]).map(key => <option key={key} value={key}>{damageKinds[key][0]}</option>)}
      </select>
      <select value={at} onChange={event => setAt(event.target.value as 'start' | 'end')} aria-label="หักเมื่อ">
        <option value="start">ต้นเทิร์น</option><option value="end">ท้ายเทิร์น</option>
      </select>
      <select value={ability} onChange={event => setAbility(event.target.value)} aria-label="เซฟเพื่อหยุด">
        {['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'].map(key => <option key={key}>{key}</option>)}
      </select>
      <input value={dc} onChange={event => setDc(event.target.value.replace(/\D/g, ''))} aria-label="DC เซฟเพื่อหยุด (เว้นว่างได้)" placeholder="DC" size={3} />
      <button>ใส่</button>
    </div>
    {running.length > 0 && <ul>{running.map(effect => <li key={effect.id}>
      {effect.condition} {effect.damage!.formula} {damageKinds[effect.damage!.kind][0]} · {effect.damage!.at === 'start' ? 'ต้นเทิร์น' : 'ท้ายเทิร์น'}
      <button type="button" aria-label={'หยุด ' + effect.condition} onClick={() => void command({ type: 'removeEffect', actorId: actor.id, effectId: effect.id })}><X size={12} aria-hidden="true" /></button>
    </li>)}</ul>}
  </form>
}
