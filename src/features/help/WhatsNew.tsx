import { Dices, Sparkles } from 'lucide-react'
import { appVersion } from '../../../shared/version.ts'
import type { PanelId } from '../shell/panelRegistry.ts'

/**
 * "มีอะไรใหม่" (since 0.22): shown once to a DM who had already finished the tour, after the table updates.
 * 0.24: the dice bar from 0.23 (with its feedback round) the wood look with readable fields, and Canva Cutscenes that follow the DM's page.
 */
export function WhatsNew({ close, openPanel }: { close: () => void; openPanel: (id: PanelId) => void }) {
  return <aside className="whats-new" role="dialog" aria-label={'มีอะไรใหม่ใน ' + appVersion}>
    <h2><Sparkles size={16} aria-hidden="true" /> มีอะไรใหม่ใน {appVersion}</h2>
    <ul>
      <li><button type="button" onClick={() => openPanel('dice')}><Dices size={14} aria-hidden="true" /> แถบลูกเต๋า</button> อยู่ขอบล่าง ซ่อนเองจนกว่าเมาส์จะเข้าใกล้ กดหมุดเพื่อเปิดค้าง หรือย้ายไปขอบขวาได้ · D เปิดเมนูเต็ม</li>
      <li><b>ลูกเต๋า 3D</b> ตกลงบนแผนที่เหมือนทอยในถาด ผลทอยขึ้นมุมขวาล่างชั่วคราว (ดูย้อนหลังใน Log)</li>
      <li><b>ทอยลับของ DM</b> ปุ่มบอกชัดว่า "ทุกคนเห็น" หรือ "เห็นแค่ DM"</li>
      <li><b>Cutscene จาก Canva</b> DM กดหน้าถัดไปบนแถบนำเสนอ (หรือ Shift + →) แล้วผู้เล่นเห็นหน้าเดียวกันทันที</li>
      <li><b>ช่องพิมพ์ข้อความ</b> เป็นกระดาษพื้นสว่าง ตัวอักษรเข้ม อ่านออกทุกที่ และแผงต่าง ๆ เป็นลายไม้</li>
    </ul>
    <button type="button" className="primary" onClick={close}>เข้าใจแล้ว</button>
  </aside>
}
