import { useState } from 'react'
import { Shield, X } from 'lucide-react'
import type { Actor } from '../../../shared/model.ts'
import { acOf, acSources } from '../../../shared/effects.ts'
import type { Command } from '../../state/useCommand.ts'

type Lasts = 'turn' | 'rounds' | 'concentration' | 'manual'

/**
 * Temporary AC (0.20): +1 / +2 / +5 / −2 or any number, until the creature's next turn, for N rounds,
 * while it keeps Concentration, or until removed. The badge shows the total and where it comes from.
 */
export function AcControl({ actor, command }: { actor: Actor; command: (command: Command) => Promise<boolean> }) {
  const [lasts, setLasts] = useState<Lasts>('turn')
  const [rounds, setRounds] = useState(3)
  const [custom, setCustom] = useState('')
  const changes = (actor.effects ?? []).filter(effect => effect.ac)
  // Tied to the Concentration already running (named after its spell), so adding it never ends that spell.
  const focus = actor.effects?.find(effect => effect.condition === 'Concentration')
  function add(ac: number) {
    if (!ac) return
    void command({
      type: 'addEffect', targetIds: [actor.id], condition: 'AC', ac, sourceLabel: ac > 0 ? 'AC +' + ac : 'AC ' + ac,
      ...(lasts === 'turn' ? { ends: { at: 'start', actorId: actor.id, turns: 1 } }
        : lasts === 'rounds' ? { ends: { at: 'end', actorId: actor.id, turns: rounds } }
        : lasts === 'concentration' && focus ? { sourceId: actor.id, concentration: true, sourceLabel: focus.sourceLabel } : {})
    })
  }
  return <div className="ac-control" role="group" aria-label={'AC ของ ' + actor.name}>
    <p className="ac-total"><Shield size={15} aria-hidden="true" /> <b>AC {acOf(actor)}</b><small>{acSources(actor)}</small></p>
    <div className="ac-buttons">
      {[1, 2, 5, -2].map(value => <button key={value} type="button" onClick={() => add(value)} aria-label={'AC ' + (value > 0 ? '+' : '') + value}>{value > 0 ? '+' : ''}{value}</button>)}
      <form onSubmit={event => { event.preventDefault(); add(Math.trunc(Number(custom))); setCustom('') }}>
        <input value={custom} onChange={event => setCustom(event.target.value)} inputMode="numeric" placeholder="±" aria-label="ค่า AC ที่เปลี่ยน" />
      </form>
    </div>
    <label className="ac-lasts">นาน<select value={lasts} onChange={event => setLasts(event.target.value as Lasts)} aria-label="AC ที่เปลี่ยนอยู่นานแค่ไหน">
      <option value="turn">ถึงต้นเทิร์นถัดไป</option>
      <option value="rounds">หลายรอบ</option>
      <option value="concentration" disabled={!focus}>ตราบที่ยัง Concentration{focus?.sourceLabel ? ' (' + focus.sourceLabel + ')' : ''}</option>
      <option value="manual">จนกว่าจะเอาออก</option>
    </select>{lasts === 'rounds' && <input type="number" min={1} max={100} value={rounds} onChange={event => setRounds(Math.max(1, Number(event.target.value) || 1))} aria-label="จำนวนรอบ" />}</label>
    {changes.length > 0 && <ul className="ac-changes">{changes.map(effect => <li key={effect.id}>
      {effect.sourceLabel ?? 'AC'} {effect.ac! > 0 ? '+' : ''}{effect.ac}{effect.concentration ? ' · Concentration' : effect.ends ? ' · ' + effect.ends.turns + ' เทิร์น' : ''}
      <button type="button" aria-label={'เอา ' + (effect.sourceLabel ?? 'AC') + ' ออก'} onClick={() => void command({ type: 'removeEffect', actorId: actor.id, effectId: effect.id })}><X size={12} aria-hidden="true" /></button>
    </li>)}</ul>}
  </div>
}
