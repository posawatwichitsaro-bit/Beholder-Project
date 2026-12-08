import { useEffect, useState } from 'react'
import { catalogSpells } from '../../../shared/spells.ts'
import type { Spell } from '../../../shared/spells.ts'
import type { SpellLookup } from '../../../shared/spellActions.ts'

let loading: Promise<Spell[]> | undefined
/** The SRD 5.2.1 spells (~400 KB), fetched once when a sheet first shows its spells. */
export function loadSpellCatalog() {
  loading ??= fetch('/data/srd-spells.json').then(response => {
    if (!response.ok) throw new Error('เปิดคลังเวทไม่สำเร็จ')
    return response.json()
  }).then(catalogSpells).catch(error => { loading = undefined; throw error })
  return loading
}

/** The catalog once loaded, an error message, and a retry. */
export function useSpellCatalog() {
  const [spells, setSpells] = useState<Spell[]>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    setError('')
    loadSpellCatalog().then(list => { if (active) setSpells(list) }).catch(() => { if (active) setError('เปิดคลังเวทไม่สำเร็จ') })
    return () => { active = false }
  }, [attempt])
  return { spells, error, retry: () => setAttempt(value => value + 1) }
}

export const levelName = (level: number) => level === 0 ? 'Cantrip' : 'ระดับ ' + level

let lookup: SpellLookup | undefined
/**
 * 0.32: the catalog as an id lookup for the Action Bar (shared/spellActions.ts). Fetched only once a creature
 * with a spellbook needs it; until it lands (or if it fails) the bar simply has no spell buttons.
 */
export function useSpellLookup(enabled: boolean): SpellLookup | undefined {
  const [ready, setReady] = useState<SpellLookup | undefined>(() => lookup)
  useEffect(() => {
    if (!enabled || ready) return
    let active = true
    loadSpellCatalog().then(list => {
      const byId = new Map(list.map(spell => [spell.id, spell]))
      lookup ??= id => byId.get(id)
      if (active) setReady(() => lookup)
    }).catch(() => { /* the Spells tab shows the error and its retry */ })
    return () => { active = false }
  }, [enabled, ready])
  return ready
}
