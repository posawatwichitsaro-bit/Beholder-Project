import type { Scene } from '../../../shared/model.ts'

/**
 * Bonus Actions this creature has used on its own turn in the scene's fight
 * (0 outside a fight or off its turn). The UI warns from this; the server
 * only counts, it never blocks (0.29/0.30 policy).
 */
export function bonusUsed(scene: Scene | undefined, actorId: string) {
  const combat = scene?.combat
  if (!combat || combat.order[combat.turn]?.actorId !== actorId) return 0
  return combat.uses?.[actorId]?.bonus ?? 0
}

export const bonusWarning = 'ใช้ Bonus Action ในเทิร์นนี้ไปแล้ว · กดต่อได้ แต่จะนับเกิน 1/1'
