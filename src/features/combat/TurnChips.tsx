import type { Actor, Scene } from '../../../shared/model.ts'
import { actionCount, attacksPerAction, freshUse } from '../../../shared/economy.ts'
import { hasCondition } from '../../../shared/effects.ts'
import { econGlyph, econText } from './economyText.ts'

type Command = (command: Record<string, unknown>) => Promise<boolean>

/**
 * Action, Bonus Action, Reaction (and Disengage, Action Surge) for one creature
 * in a fight. Attacks and spells fill them in by themselves; a click marks the
 * rest by hand. Over the limit turns the chip red — nothing is ever blocked.
 */
export function TurnChips({ actor, scene, command, compact = false }: { actor: Actor; scene: Scene; command?: Command; compact?: boolean }) {
  const combat = scene.combat
  if (!combat?.order.some(entry => entry.actorId === actor.id)) return null
  const mine = combat.order[combat.turn]?.actorId === actor.id
  const use = { ...freshUse(), ...combat.uses?.[actor.id] }
  const perAction = attacksPerAction(actor)
  const actions = actionCount(use, perAction)
  const surge = actor.resources?.find(resource => resource.name === 'Action Surge')
  const set = (kind: string, value: unknown) => void command?.({ type: 'turnAction', actorId: actor.id, kind, value })
  const chip = (label: string, used: boolean, over: boolean, onClick?: () => void, title?: string, glyph?: string) =>
    <button type="button" className={'turn-chip' + (used ? ' used' : '') + (over ? ' over' : '')} aria-pressed={used} disabled={!command || !onClick}
      onClick={onClick} title={title}>{glyph && <span aria-hidden="true">{glyph} </span>}{label}</button>
  return <span className={'turn-chips' + (compact ? ' compact' : '')} role="group" aria-label={'การกระทำของ ' + actor.name}>
    {mine && chip(econText.action(actions.allowed - actions.used, actions.allowed), actions.used >= actions.allowed, actions.used > actions.allowed,
      () => set('action', use.manualActions ? 0 : 1), 'โจมตีและร่ายเวทนับให้เอง · คลิกเพื่อทำเครื่องหมายว่าใช้ Action อื่น (Dash, Dodge, Help…)', econGlyph.action)}
    {mine && perAction > 1 && use.weaponAttacks > 0 && chip(econText.attack(perAction - (((use.weaponAttacks - 1) % perAction) + 1), perAction),
      use.weaponAttacks % perAction === 0, false, undefined, 'โจมตีได้ ' + perAction + ' ครั้งต่อ Attack action', econGlyph.attack)}
    {mine && chip(econText.bonus(1 - use.bonus), use.bonus >= 1, use.bonus > 1, () => set('bonus', use.bonus ? 0 : 1), 'Bonus Action ในเทิร์นนี้', econGlyph.bonus)}
    {chip(econText.reaction(Boolean(use.reaction)), use.reaction, false, () => set('reaction', !use.reaction), 'คืนเมื่อเริ่มเทิร์นของตัวเอง', econGlyph.reaction)}
    {mine && chip('Disengage', use.disengaged, false, () => set('disengage', !use.disengaged), 'เดินออกจากระยะเอื้อมโดยไม่โดน Opportunity Attack')}
    {hasCondition(actor, 'Prone') && <button type="button" className="turn-chip stand-up" disabled={!command} title="ใช้ระยะเดินครึ่งหนึ่งของ Speed"
      onClick={() => void command?.({ type: 'standUp', actorId: actor.id })}>ลุกขึ้น</button>}
    {mine && surge && surge.used < surge.max && <button type="button" className="turn-chip surge" disabled={!command}
      onClick={() => set('surge', true)}>Action Surge</button>}
  </span>
}
