import type { ActionCost } from '../../../shared/actions.ts'

/** Symbol and word for each cost, so a cost never rests on colour alone. */
export const costMarks: Record<ActionCost, { glyph: string; label: string }> = {
  action: { glyph: '●', label: 'Action' },
  attack: { glyph: '●', label: 'Attack' },
  bonus: { glyph: '▲', label: 'Bonus' },
  reaction: { glyph: '⟲', label: 'Reaction' },
  free: { glyph: '○', label: 'ฟรี' }
}
