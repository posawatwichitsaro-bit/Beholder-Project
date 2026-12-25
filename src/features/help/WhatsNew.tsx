import { Sparkles } from 'lucide-react'
import { appVersion } from '../../../shared/version.ts'
import type { PanelId } from '../shell/panelRegistry.ts'

/**
 * "มีอะไรใหม่" (since 0.22): shown once to a DM who had already finished the tour, after the table updates.
 * 0.32.9: scenes and grids take fewer steps, objects upload in batches, and maps are kept in a library.
 */
export function WhatsNew({ close, openPanel }: { close: () => void; openPanel: (id: PanelId) => void }) {
  return <aside className="whats-new" role="dialog" aria-label={'มีอะไรใหม่ใน ' + appVersion}>
    <h2><Sparkles size={16} aria-hidden="true" /> มีอะไรใหม่ใน {appVersion}</h2>
    <ul>
      <li><b>เตรียมฉากเร็วขึ้น</b> สร้างฉากแล้วไปที่ฉากนั้นทันที อัปโหลดแผนที่แล้วปรับ Grid ต่อได้เลย และวางมอนสเตอร์จากคลังได้ด้วยปุ่ม "วาง Token"</li>
      <li><b>อัปโหลด object ได้หลายภาพพร้อมกัน</b> object ที่มีรูปไม่มีกล่องทึบแล้ว และเลือกซ่อนชื่อได้</li>
      <li><b>คลังแผนที่</b> เก็บแผนที่พร้อม Grid ไว้ แล้วใช้สร้างฉากในโต๊ะไหนของคุณก็ได้</li>
    </ul>
    <button type="button" className="primary" onClick={close}>เข้าใจแล้ว</button>
  </aside>
}
