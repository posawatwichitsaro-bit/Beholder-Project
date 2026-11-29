import { useState } from 'react'
import type { Sheet } from '../../../shared/model.ts'
import { srdSubclasses } from '../../../shared/progression.ts'
import { loadItemCatalog } from '../items/ItemCatalogPicker.tsx'
import { loadSpellCatalog } from '../spells/catalog.ts'
import { buildPregen, pregens } from './pregens.ts'
import type { Pregen } from './pregens.ts'

/**
 * "เริ่มจากตัวละครสำเร็จรูป" (0.21): twelve ready-made characters, one per class, at level 1–5.
 * Choosing one builds the full sheet (gear and spells from the SRD catalogs) and saves it as an ordinary sheet.
 */
export function PregenPicker({ choose, back }: { choose: (sheet: Sheet) => Promise<boolean>; back: () => void }) {
  const [level, setLevel] = useState(1)
  const [picked, setPicked] = useState<Pregen>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function use(pregen: Pregen) {
    setBusy(true)
    setError('')
    try {
      const [items, spells] = await Promise.all([loadItemCatalog(), loadSpellCatalog()])
      await choose(buildPregen(pregen, level, items, spells))
    } catch (problem) { setError((problem as Error).message) } finally { setBusy(false) }
  }
  return <div className="pregen-picker" role="group" aria-label="ตัวละครสำเร็จรูป">
    <div className="pregen-head">
      <button type="button" className="wizard-link" onClick={back}>← กลับไปสร้างเอง</button>
      <label>เลเวลเริ่มต้น<select value={level} onChange={event => setLevel(Number(event.target.value))} aria-label="เลเวลเริ่มต้น">
        {[1, 2, 3, 4, 5].map(value => <option key={value} value={value}>เลเวล {value}</option>)}
      </select></label>
    </div>
    <ul className="pregen-list">{pregens.map(pregen => <li key={pregen.id}>
      <button type="button" aria-pressed={picked?.id === pregen.id} onClick={() => setPicked(pregen)} aria-label={'เลือก ' + pregen.name}>
        <b>{pregen.name}</b>
        <small>{pregen.className} · {pregen.species} · {pregen.background}</small>
        <span>{pregen.blurb}</span>
      </button>
    </li>)}</ul>
    {picked && <div className="pregen-detail">
      <p><b>{picked.name}</b> · {picked.className} เลเวล {level}{level >= 3 && srdSubclasses[picked.className] ? ' · ' + srdSubclasses[picked.className]!.name : ''}</p>
      <small>อาวุธ: {picked.weapons.join(', ')} · เกราะ: {picked.armor}{picked.shield ? ' + Shield' : ''}{picked.spells?.length ? ' · มีเวทจัดไว้ให้' : ''} · แก้ทุกอย่างได้ภายหลัง</small>
      <button type="button" className="primary" disabled={busy} onClick={() => void use(picked)}>{busy ? 'กำลังสร้าง…' : 'ใช้ตัวละครนี้'}</button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </div>
}
