import type { Ability, Actor, DamageKind } from './model.ts'
import { damageKinds } from './model.ts'
import { multiattack } from './economy.ts'
import type { ActionCost, ActionDef, ActionStep } from './actions.ts'

/**
 * 0.32: a monster's stat block as actions. Weapon attacks already come from `attacks`; here are the rest —
 * Multiattack, save actions (breath weapons), and anything else as a note — from Actions, Bonus Actions,
 * Reactions and Legendary Actions. Recharge and per-day limits are shown, not tracked (the DM keeps them).
 */
export type StatBlockEntry = { section: 'Actions' | 'Bonus Actions' | 'Reactions' | 'Legendary Actions'; name: string; limit?: string; text: string }

const sections = ['Actions', 'Bonus Actions', 'Reactions', 'Legendary Actions'] as const
const abilityWords: Record<string, Ability> = { Strength: 'STR', Dexterity: 'DEX', Constitution: 'CON', Intelligence: 'INT', Wisdom: 'WIS', Charisma: 'CHA' }
const costOf: Record<StatBlockEntry['section'], ActionCost> = { Actions: 'action', 'Bonus Actions': 'bonus', Reactions: 'reaction', 'Legendary Actions': 'free' }

/** The named entries under each action heading of an SRD 5.2.1 stat block ("Fire Breath (Recharge 5–6). Dexterity Saving Throw: …"). */
export function statBlockEntries(statBlock = ''): StatBlockEntry[] {
  const entries: StatBlockEntry[] = []
  let section: StatBlockEntry['section'] | undefined
  let current: StatBlockEntry | undefined
  for (const raw of statBlock.split('\n')) {
    const line = raw.trim()
    if ((sections as readonly string[]).includes(line)) { section = line as StatBlockEntry['section']; current = undefined; continue }
    if (/^(Traits|Lair Actions|Regional Effects)$/.test(line)) { section = undefined; current = undefined; continue }
    if (!section) continue
    const start = /^([A-Z][A-Za-z'’ -]{1,40}?)(?: \(([^)]{1,40})\))?\.\s+(\S.*)$/.exec(line)
    if (start && !/^(Hit|Failure|Success|Trigger|Response)$/.test(start[1])) {
      current = { section, name: start[1].trim(), ...(start[2] ? { limit: start[2] } : {}), text: start[3] }
      entries.push(current)
    } else if (current) current.text += ' ' + line
  }
  for (const entry of entries) entry.text = entry.text.replace(/-\s+(?=[a-z])/g, '').replace(/\s+/g, ' ').trim()
  return entries
}

/** A "Dexterity Saving Throw: DC 21 … Failure: 59 (17d6) Fire damage … Success: Half damage." entry as a save step. */
export function saveStep(text: string): Extract<ActionStep, { kind: 'save' }> | undefined {
  const save = /(Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) Saving Throw:\s*DC (\d+)/.exec(text)
  if (!save) return undefined
  const failure = text.slice(text.search(/Failure:/) >= 0 ? text.search(/Failure:/) : 0)
  const damage = /\((\d+d\d+(?:\s*[+−-]\s*\d+)?)\)\s+([A-Z][a-z]+) damage/.exec(failure)
  const kind = damage?.[2].toLowerCase()
  const condition = /\bthe (Blinded|Charmed|Deafened|Frightened|Grappled|Incapacitated|Paralyzed|Petrified|Poisoned|Prone|Restrained|Stunned|Unconscious) condition/.exec(failure)?.[1]
  return {
    kind: 'save', abilities: [abilityWords[save[1]]], dc: Number(save[2]),
    ...(damage ? { damage: damage[1].replace(/\s+/g, '').replace('−', '-') } : {}),
    ...(kind && Object.hasOwn(damageKinds, kind) ? { damageKind: kind as DamageKind } : {}),
    ...(/Success:\s*Half damage/i.test(text) ? { half: true } : {}),
    ...(condition ? { condition } : {})
  }
}

const slug = (name: string) => name.toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

export function monsterActions(actor: Pick<Actor, 'kind' | 'attacks' | 'monsterReference'>): ActionDef[] {
  const block = actor.monsterReference?.statBlock
  if (!block) return []
  const weapons = new Set((actor.attacks ?? []).map(attack => attack.name.toLowerCase()))
  const seen = new Set<string>()
  return statBlockEntries(block).flatMap(entry => {
    const id = 'monster:' + slug(entry.name)
    if (seen.has(id) || weapons.has(entry.name.toLowerCase()) || /Attack Roll:/.test(entry.text) && entry.section === 'Actions') return []
    seen.add(id)
    const limit = entry.limit ? ' · ' + entry.limit : ''
    const short = entry.text.length > 220 ? entry.text.slice(0, 220) + '…' : entry.text
    if (entry.name === 'Multiattack') {
      const count = multiattack(block)
      return [{ id, name: 'Multiattack', label: (count ? 'โจมตี ' + count + ' ครั้งใน 1 Action · ' : '') + short, source: 'monster' as const, cost: ['free' as const], consumes: [],
        target: 'none' as const, steps: [{ kind: 'note' as const, text: entry.text }], text: entry.text }]
    }
    const save = saveStep(entry.text)
    const area = /(\d+)-foot[- ](Cone|Sphere|Line|Cube|Emanation|Cylinder)/.exec(entry.text)
    const label = (entry.section === 'Legendary Actions' ? 'Legendary' : entry.section === 'Bonus Actions' ? 'Bonus Action' : entry.section === 'Reactions' ? 'Reaction' : 'Action')
      + limit + (save ? ' · ' + save.abilities[0] + ' Save DC ' + save.dc + (save.damage ? ' · ' + save.damage : '') + (area ? ' · ' + area[1] + ' ft ' + area[2] : '') : '')
    const def: ActionDef = {
      id, name: entry.name, label, source: 'monster', cost: [costOf[entry.section]], consumes: [],
      target: save ? 'enemy' : 'none', ...(save ? { maxTargets: area ? 12 : 1 } : {}),
      steps: save ? [save] : [{ kind: 'note', text: entry.text }], text: entry.text,
      ...(entry.limit ? { recharge: entry.limit } : {})
    }
    return [def]
  })
}
