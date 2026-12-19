import { useState } from 'react'
import type { DamageKind, Roll, Snapshot } from '../../../shared/model.ts'
import type { Send } from '../../state/useCommand.ts'
import { MoveHandle, useMovable } from '../../ui/index.ts'
import { useHudHeight } from '../../ui/useHudHeight.ts'
import { useQueueFit } from './queueFit.ts'
import { DamageTypeSelect } from './CombatEffects.tsx'
import { useWaiting } from '../dice/dice3d/waiting.ts'

function QueueItem({ roll, name, send, sceneId }: { roll: Roll; name: string; send: Send; sceneId?: string }) {
  const [amount, setAmount] = useState(String(Math.max(0, roll.total)))
  const [proficient, setProficient] = useState(false)
  const [damageKind, setDamageKind] = useState<DamageKind>(roll.damageKind ?? 'untyped')
  const apply = (value: number) => send({ type: 'damage', rollId: roll.id, actorId: roll.targetId, amount: value, damageKind, sceneId })
  // 0.14: a failed save whose spell gives a condition: apply it here, or let it go.
  if (roll.offer && !roll.cast && roll.applied !== false) {
    const offer = roll.offer
    return <article className="queue-item">
      <p className="queue-line"><b>{name}</b> {offer.dmOnly ? 'ทอยผ่าน · รอ DM ยืนยัน' : 'พลาดเซฟ'} · {offer.label}<small>{roll.label} · {roll.total}</small></p>
      <div className="queue-actions">
        <button className="primary" onClick={() => void send({ type: 'applyOffer', rollId: roll.id, sceneId })}>ใส่ {offer.condition} ให้ {name}</button>
        <button onClick={() => void send({ type: 'dismissOffer', rollId: roll.id, sceneId })}>ไม่ใส่</button>
      </div>
    </article>
  }
  if (roll.cast) return <article className="queue-item">
    <p className="queue-line"><b>{name}</b> ต้องทอย {roll.cast.bestOf?.length ? roll.cast.bestOf.join(' หรือ ') : roll.cast.ability} Save · DC {roll.cast.dc}<small>{roll.label}</small></p>
    <div className="queue-actions">
      <label className="queue-check"><input type="checkbox" checked={proficient} onChange={event => setProficient(event.target.checked)} />มี Proficiency</label>
      <button className="primary" onClick={() => void send({ type: 'spellSave', rollId: roll.id, proficient, sceneId })}>ทอย Save ให้ {name}</button>
    </div>
  </article>
  return <form className="queue-item" onSubmit={event => { event.preventDefault(); void apply(Number(amount)) }}>
    <p className="queue-line"><b>{name}</b> โดน {roll.total}{roll.critical ? ' · คริติคัล' : ''}<small>{roll.label} · {roll.formula} [{roll.faces.join(', ')}]</small></p>
    <div className="queue-actions">
      <DamageTypeSelect value={damageKind} change={setDamageKind} />
      <input aria-label={'ความเสียหายต่อ ' + name} required type="number" min={0} max={9999} value={amount} onChange={event => setAmount(event.target.value)} />
    </div>
    <div className="queue-actions">
      <button className="primary">หัก HP</button>
      <button type="button" onClick={() => void apply(Math.floor(Number(amount) / 2))}>ครึ่ง</button>
      {/* 0.29: "ไม่เกิดผล" rejects it: no HP lost, and the log tells everyone. */}
      <button type="button" onClick={() => void send({ type: 'damage', rollId: roll.id, actorId: roll.targetId, reject: true, sceneId })}>ไม่เกิดผล</button>
    </div>
  </form>
}

/**
 * The DM's one place to settle results: hits waiting for damage and saves
 * waiting to be rolled. Floats over the map while anything is pending, so
 * there is no panel to open; the auto-damage switch lives in its header.
 */
export function DamageQueue({ room, send }: { room: Snapshot; send: Send }) {
  // 0.32.1: a result shows its numbers once its dice have settled on the DM's screen. Until then it holds its place
  // as "กำลังทอย…", so the count here and the combat panel's "ยังมีผลรอจัดการ" agree (retest: 0 here, yet the prompt).
  const waiting = useWaiting(state => state.ids)
  const queue = room.combatQueue ?? []
  const movable = useMovable('damage-queue')
  const shown = room.me.role === 'dm' && queue.length > 0
  // 0.32.2: the card and the phone sheet stack under the queue, so they need its height and its room on the board.
  const ref = useHudHeight<HTMLElement>('--queue-height', shown)
  const fit = useQueueFit(ref, shown)
  if (!shown) return null
  const name = (id?: string) => room.publicActors.find(actor => actor.id === id)?.name ?? 'ตัวละคร'
  return <section ref={ref} className="damage-queue" aria-label="ผลรอจัดการ" data-fit={fit} {...movable}>
    <header>
      <MoveHandle id="damage-queue" label="การ์ดรอการตัดสิน" />
      <h2>รอการตัดสิน · {queue.length}</h2>
      <label className="queue-check"><input type="checkbox" checked={room.settings?.autoDamage === true}
        onChange={event => void send({ type: 'settings', settings: { autoDamage: event.target.checked } })} />หักอัตโนมัติเมื่อโดน</label>
    </header>
    <div className="damage-queue-list">
      {queue.map(roll => waiting.has(roll.id)
        ? <article key={roll.id} className="queue-item queue-rolling"><p className="queue-line"><b>{name(roll.targetId ?? roll.cast?.targetId)}</b> กำลังทอย…<small>{roll.label}</small></p></article>
        : <QueueItem key={roll.id} roll={roll} name={name(roll.targetId ?? roll.cast?.targetId)} send={send} sceneId={roll.sceneId ?? room.activeSceneId} />)}
    </div>
  </section>
}
