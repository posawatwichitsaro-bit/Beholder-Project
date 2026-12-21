import { Sparkles } from 'lucide-react'
import { appVersion } from '../../../shared/version.ts'
import type { PanelId } from '../shell/panelRegistry.ts'

/**
 * "มีอะไรใหม่" (since 0.22): shown once to a DM who had already finished the tour, after the table updates.
 * 0.32.6: your own sheet stays open, and a sheet in play updates from a D&D Beyond PDF.
 */
export function WhatsNew({ close, openPanel }: { close: () => void; openPanel: (id: PanelId) => void }) {
  return <aside className="whats-new" role="dialog" aria-label={'มีอะไรใหม่ใน ' + appVersion}>
    <h2><Sparkles size={16} aria-hidden="true" /> มีอะไรใหม่ใน {appVersion}</h2>
    <ul>
      <li><b>ชีตของตัวเองเปิดค้างไว้ได้</b> คลิกกระดาน เปิดแผงอื่น หรือโหลดหน้าใหม่ ชีตก็ยังอยู่ กด × เมื่ออยากปิด บนมือถือชีตย่อเป็นแท็บเล็กมุมขวาล่าง</li>
      <li><b>อัปเดตชีตจาก PDF ของ D&amp;D Beyond</b> ในแท็บภาพรวม เลือกค่าที่จะเปลี่ยนก่อนยืนยันได้ และเก็บลิงก์ตัวละครไว้เปิดได้เลย</li>
    </ul>
    <button type="button" className="primary" onClick={close}>เข้าใจแล้ว</button>
  </aside>
}
