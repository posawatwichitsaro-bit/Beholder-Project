import { Sparkles } from 'lucide-react'
import { appVersion } from '../../../shared/version.ts'
import type { PanelId } from '../shell/panelRegistry.ts'

/**
 * "มีอะไรใหม่" (since 0.22): shown once to a DM who had already finished the tour, after the table updates.
 * 0.32.2: combat banner and low-HP edge, chat kept on a slow reply, sheet edits merged, Blinded board, Action Bar beside the queue.
 */
export function WhatsNew({ close, openPanel }: { close: () => void; openPanel: (id: PanelId) => void }) {
  return <aside className="whats-new" role="dialog" aria-label={'มีอะไรใหม่ใน ' + appVersion}>
    <h2><Sparkles size={16} aria-hidden="true" /> มีอะไรใหม่ใน {appVersion}</h2>
    <ul>
      <li><b>เริ่มต่อสู้ชัดขึ้น</b> ป้าย "กำลังต่อสู้" ขึ้นทั้งโต๊ะเมื่อเริ่ม Initiative · ขอบจอเป็นสีแดงเมื่อตัวละครของคุณ HP ต่ำ ขึ้นพร้อมลูกเต๋าที่หยุด</li>
      <li><b>ข้อความแชตไม่หาย</b> ตอนเน็ตช้าข้อความจะขึ้นว่ากำลังส่ง ถ้าส่งไม่ได้กดส่งใหม่ได้ · ชีตที่แก้พร้อมกันหลายคนรวมกันทีละช่อง ไม่ทับกัน</li>
      <li><b>Blinded มองไม่เห็นจริง</b> ผู้เล่นที่ติด Blinded เห็นแค่ Token ตัวเองบนกระดาน DM ยังเห็นครบ</li>
      <li><b>แถบ Action ของ DM ไม่หด</b> เมื่อเปิดแผงต่อสู้และคิวพร้อมกัน · มอนสเตอร์ที่ล้มขึ้นว่า "ล้มแล้ว" ให้ผู้เล่น ไม่บอก HP</li>
    </ul>
    <button type="button" className="primary" onClick={close}>เข้าใจแล้ว</button>
  </aside>
}
