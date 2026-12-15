import { useState } from 'react'
import type { Snapshot } from '../../../shared/model.ts'
import { controlsActor } from '../../../shared/model.ts'
import { riderLabels, riderOptions, slotsLeft, smiteDice, sneakDice } from '../../../shared/combatRiders.ts'
import type { RiderKind } from '../../../shared/combatRiders.ts'
import { masteryInstructions, masteryOffer } from '../../../shared/weaponMastery.ts'
import type { Send } from '../../state/useCommand.ts'
import { useWaiting } from '../dice/dice3d/waiting.ts'

/**
 * 0.29 On-hit Riders: after a hit, whoever runs the attacker picks Sneak Attack or Divine Smite here.
 * Each becomes its own Pending Damage on the target for the DM to confirm. The offer lasts the turn of the hit.
 */
export function RiderOffers({ room, send }: { room: Snapshot; send: Send }) {
  const [hidden, setHidden] = useState<string[]>([])
  const [slot, setSlot] = useState<Record<string, string>>({})
  const scene = room.scenes.find(item => item.id === room.activeSceneId)
  const combat = scene?.combat
  // 0.32.1: "hit" is news only once the attack's dice have settled on this screen.
  const waiting = useWaiting(state => state.ids)
  if (!combat) return null
  const offers = room.rolls.slice(-30).flatMap(roll => {
    if (!roll.attack || roll.sceneId !== scene.id || hidden.includes(roll.id) || waiting.has(roll.id)) return []
    const attacker = room.actors.find(actor => actor.id === roll.sourceId)
    // Whoever runs the attacker (a player's own creature, or the DM's own NPC): the DM is not offered players' choices.
    if (!attacker || !controlsActor(attacker, room.me.id)) return []
    const options = riderOptions(roll, attacker, combat, combat.uses?.[attacker.id]?.sneakTurn, room.publicActors.find(actor => actor.id === roll.targetId))
    const mastery = masteryOffer(roll, combat)
    return options.length || mastery ? [{ roll, attacker, options, mastery }] : []
  })
  if (!offers.length) return null
  const name = (id?: string) => room.publicActors.find(actor => actor.id === id)?.name ?? 'เป้าหมาย'
  return <section className="rider-offers" aria-label="ผลเสริมหลังโจมตีโดน">
    {offers.map(({ roll, attacker, options, mastery }) => {
      const slots = slotsLeft(attacker)
      const chosen = slot[roll.id] ?? (slots[0] ? slots[0].level + (slots[0].pact ? 'p' : '') : '')
      const use = (kind: RiderKind) => void send({ type: 'rider', rollId: roll.id, kind, sceneId: scene.id,
        ...(kind === 'divineSmite' ? { slotLevel: Number.parseInt(chosen), pact: chosen.endsWith('p') } : {}) })
      return <article key={roll.id} className="rider-offer">
        <p><b>{attacker.name}</b> {roll.outcome === 'พลาด' ? 'โจมตีพลาด' : 'โจมตีโดน'} {name(roll.targetId)}{roll.outcome === 'คริติคัล' ? ' · คริติคัล (ลูกเต๋าคูณสอง)' : ''}</p>
        <div className="rider-actions">
          {options.includes('sneakAttack') && <button type="button" className="primary" onClick={() => use('sneakAttack')}>
            + {riderLabels.sneakAttack} {sneakDice(attacker)}d6</button>}
          {options.includes('divineSmite') && <span className="rider-smite">
            <select aria-label="ช่องเวทสำหรับ Divine Smite" value={chosen} onChange={event => setSlot({ ...slot, [roll.id]: event.target.value })}>
              {slots.map(entry => <option key={entry.level + String(entry.pact)} value={entry.level + (entry.pact ? 'p' : '')}>
                ระดับ {entry.level}{entry.pact ? ' (Pact)' : ''} · {smiteDice(entry.level, false)}d8</option>)}
            </select>
            <button type="button" className="primary" onClick={() => use('divineSmite')}>+ {riderLabels.divineSmite}</button>
          </span>}
          {options.includes('huntersMark') && <button type="button" className="primary" onClick={() => use('huntersMark')}>+ {riderLabels.huntersMark} 1d6</button>}
          {mastery && <button type="button" className="primary"
            onClick={() => void send({ type: 'weaponMastery', rollId: roll.id, sceneId: scene.id })}>+ {mastery.kind}</button>}
          <button type="button" className="rider-skip" onClick={() => setHidden([...hidden, roll.id])}>ไม่ใช้</button>
        </div>
        {mastery && <small className="rider-hint">{masteryInstructions[mastery.kind]}</small>}
        {options.includes('sneakAttack') && <small className="rider-hint">ต้องมี Advantage หรือมีพวกยืนติดเป้า และไม่มี Disadvantage · DM ยืนยันอีกครั้ง</small>}
      </article>
    })}
  </section>
}
