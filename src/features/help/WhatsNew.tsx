import { Sparkles } from 'lucide-react'
import { appVersion } from '../../../shared/version.ts'
import type { PanelId } from '../shell/panelRegistry.ts'

/**
 * "มีอะไรใหม่" (since 0.22): shown once to a DM who had already finished the tour, after the table updates.
 * 0.25: Canva Cutscenes follow the DM's page, and the version in the top bar.
 */
export function WhatsNew({ close, openPanel }: { close: () => void; openPanel: (id: PanelId) => void }) {
  return <aside className="whats-new" role="dialog" aria-label={'มีอะไรใหม่ใน ' + appVersion}>
    <h2><Sparkles size={16} aria-hidden="true" /> มีอะไรใหม่ใน {appVersion}</h2>
    <ul>
      <li><b>Cutscene จาก Canva</b> DM กดหน้าถัดไปบนแถบนำเสนอ (หรือ Shift + →) แล้วผู้เล่นเห็นหน้าเดียวกันทันที ใส่จำนวนหน้าไว้ในฟอร์มเพื่อให้หยุดที่หน้าสุดท้าย</li>
      <li><b>เลขเวอร์ชัน</b> อยู่มุมขวาของแถบบน ใช้อ้างอิงตอนแจ้งปัญหา</li>
    </ul>
    <button type="button" className="primary" onClick={close}>เข้าใจแล้ว</button>
  </aside>
}
