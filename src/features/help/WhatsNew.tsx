import { Sparkles } from 'lucide-react'
import { appVersion } from '../../../shared/version.ts'
import type { PanelId } from '../shell/panelRegistry.ts'

/**
 * "มีอะไรใหม่" (since 0.22): shown once to a DM who had already finished the tour, after the table updates.
 * 0.32.3: every roll, including the first, is a fresh 3D throw from the edge; results wait for each viewer's dice.
 */
export function WhatsNew({ close, openPanel }: { close: () => void; openPanel: (id: PanelId) => void }) {
  return <aside className="whats-new" role="dialog" aria-label={'มีอะไรใหม่ใน ' + appVersion}>
    <h2><Sparkles size={16} aria-hidden="true" /> มีอะไรใหม่ใน {appVersion}</h2>
    <ul>
      <li><b>ทอยทุกครั้งเป็นลูกเต๋า 3D</b> รวมถึงทอยแรกหลังเปิดหน้า ลูกเต๋าถูกโยนเข้ามาจากขอบจอ และแต่ละครั้งกลิ้งไม่ซ้ำกัน</li>
      <li><b>ผลขึ้นเมื่อลูกเต๋าบนจอคุณหยุด</b> ทั้งตัวเลข HP และข้อความแจ้งผล ทอยติดกันหลายครั้งก็ได้เห็นทุกลูก</li>
    </ul>
    <button type="button" className="primary" onClick={close}>เข้าใจแล้ว</button>
  </aside>
}
