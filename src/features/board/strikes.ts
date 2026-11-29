import type { Roll, Token } from '../../../shared/model.ts'

export type Strike = { id: string; from: string; to: string; ranged: boolean; outcome: 'hit' | 'miss' | 'critical'; miss: 'dodge' | 'parry' }

/** Dodge or parry for a miss, picked from the roll id so every seat at the table sees and hears the same one. */
export function missKind(rollId: string): Strike['miss'] {
  let hash = 0
  for (const char of rollId) hash = (hash * 31 + char.charCodeAt(0)) | 0
  return hash & 1 ? 'parry' : 'dodge'
}
const outcomes: Record<string, Strike['outcome']> = { 'โดน': 'hit', 'พลาด': 'miss', 'คริติคัล': 'critical' }

/**
 * Attack rolls in this scene that are new since `seen`, as strikes to animate:
 * adjacent tokens (edges within one square) swing in melee, anything farther
 * is a ranged shot. Older rolls (more than `freshMs` ago) are skipped, so a
 * page reload does not replay the fight.
 */
export function newStrikes(rolls: Roll[], tokens: Token[], sceneId: string, seen: Set<string>, now: number, size: (token: Token) => number, freshMs = 4000) {
  const strikes: Strike[] = []
  for (const roll of rolls) {
    if (seen.has(roll.id)) continue
    seen.add(roll.id)
    const outcome = roll.outcome && outcomes[roll.outcome]
    if (!outcome || !roll.sourceId || !roll.targetId || roll.sceneId !== sceneId || now - (roll.at ?? 0) > freshMs) continue
    const from = tokens.find(token => token.actorId === roll.sourceId)
    const to = tokens.find(token => token.actorId === roll.targetId)
    if (!from || !to) continue
    const gapX = Math.max(0, Math.max(from.x, to.x) - Math.min(from.x + size(from), to.x + size(to)))
    const gapY = Math.max(0, Math.max(from.y, to.y) - Math.min(from.y + size(from), to.y + size(to)))
    strikes.push({ id: roll.id, from: from.id, to: to.id, ranged: Math.max(gapX, gapY) >= 1, outcome, miss: missKind(roll.id) })
  }
  return strikes
}
