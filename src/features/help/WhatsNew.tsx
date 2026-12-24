import { Sparkles } from 'lucide-react'
import { appVersion } from '../../../shared/version.ts'
import type { PanelId } from '../shell/panelRegistry.ts'

/**
 * "มีอะไรใหม่" (since 0.22): shown once to a DM who had already finished the tour, after the table updates.
 * 0.32.8: items have their own icons, the table loads and pans faster, and old rolls keep hidden names hidden.
 */
export function WhatsNew({ close, openPanel }: { close: () => void; openPanel: (id: PanelId) => void }) {
  return <aside className="whats-new" role="dialog" aria-label={'มีอะไรใหม่ใน ' + appVersion}>
    <h2><Sparkles size={16} aria-hidden="true" /> มีอะไรใหม่ใน {appVersion}</h2>
    <ul>
      <li><b>ไอเทมมีไอคอนของตัวเอง</b> ในกระเป๋า ร้านค้า และคลังไอเทม ของที่มีอยู่แล้วเปลี่ยนให้เอง ส่วนรูปที่อัปโหลดไว้ยังใช้รูปเดิม</li>
      <li><b>เปิดเว็บเร็วขึ้น กระดานลื่นขึ้น</b> หน้าแรกโหลดน้อยลง และเลื่อนแผนที่ที่มี Token เยอะได้ลื่นกว่าเดิม</li>
      <li><b>ชื่อที่ซ่อนไว้ไม่หลุดในประวัติทอย</b> ผู้เล่นที่เลื่อนดูผลทอยเก่าจะเห็นมอนสเตอร์ที่คุณซ่อนเป็น "บางสิ่ง"</li>
    </ul>
    <button type="button" className="primary" onClick={close}>เข้าใจแล้ว</button>
  </aside>
}
