import { Sparkles } from 'lucide-react'
import { appVersion } from '../../../shared/version.ts'
import type { PanelId } from '../shell/panelRegistry.ts'

/**
 * "มีอะไรใหม่" (since 0.22): shown once to a DM who had already finished the tour, after the table updates.
 * 0.29: On-hit Riders, the Off-hand Attack and Pending Damage from sheets.
 */
export function WhatsNew({ close, openPanel }: { close: () => void; openPanel: (id: PanelId) => void }) {
  return <aside className="whats-new" role="dialog" aria-label={'มีอะไรใหม่ใน ' + appVersion}>
    <h2><Sparkles size={16} aria-hidden="true" /> มีอะไรใหม่ใน {appVersion}</h2>
    <ul>
      <li><b>Sneak Attack และ Divine Smite</b> โจมตีโดนแล้วมีปุ่มให้เลือกเพิ่มความเสียหาย (คริติคอลคูณลูกเต๋าให้) DM ยืนยันแยกเป็นอีกรายการ</li>
      <li><b>โจมตีมือรอง</b> อาวุธ Light ชิ้นที่สองใช้ Bonus Action ไม่บวกค่า modifier เว้นแต่ติ๊ก Two-Weapon Fighting ในชีต</li>
      <li><b>ความเสียหายจากชีต</b> ระหว่างต่อสู้ ปุ่ม Damage และสูตรที่บันทึกไว้ส่งไปหาเป้าหมายให้ DM ยืนยัน · DM กด "ไม่เกิดผล" ได้</li>
    </ul>
    <button type="button" className="primary" onClick={close}>เข้าใจแล้ว</button>
  </aside>
}
