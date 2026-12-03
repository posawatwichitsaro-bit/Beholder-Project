import { Sparkles } from 'lucide-react'
import { appVersion } from '../../../shared/version.ts'
import type { PanelId } from '../shell/panelRegistry.ts'

/**
 * "มีอะไรใหม่" (since 0.22): shown once to a DM who had already finished the tour, after the table updates.
 * 0.30: Weapon Mastery, Hunter's Mark, Grapple / Shove / Dodge / Help, and rider undo.
 */
export function WhatsNew({ close, openPanel }: { close: () => void; openPanel: (id: PanelId) => void }) {
  return <aside className="whats-new" role="dialog" aria-label={'มีอะไรใหม่ใน ' + appVersion}>
    <h2><Sparkles size={16} aria-hidden="true" /> มีอะไรใหม่ใน {appVersion}</h2>
    <ul>
      <li><b>Weapon Mastery</b> เลือก mastery ให้อาวุธในชีต แล้วโจมตีโดน (Graze: พลาด) จะมีปุ่มให้ใช้ DM ตัดสินผล</li>
      <li><b>Hunter’s Mark</b> ร่ายใส่เป้าหมายจาก Spellbook ทุกครั้งที่ยิงโดนตัวนั้นมีปุ่ม +1d6 Force · เป้าหมายตายย้าย mark ได้ด้วย Bonus Action</li>
      <li><b>Grapple, Shove, Dodge, Help</b> อยู่ในเมนูเมื่อคลิก Token และในแท็บ Actions ของชีต · Grapple/Shove ให้เป้าหมายทอย Save แล้ว DM กดใส่ผล</li>
      <li><b>Undo ผลเสริม</b> ย้อน Sneak Attack หรือ Divine Smite ได้ทั้งก้อน (ความเสียหาย ช่องเวท และสิทธิ์ใช้คืนพร้อมกัน)</li>
    </ul>
    <button type="button" className="primary" onClick={close}>เข้าใจแล้ว</button>
  </aside>
}
