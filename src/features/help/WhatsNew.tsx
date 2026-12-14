import { Sparkles } from 'lucide-react'
import { appVersion } from '../../../shared/version.ts'
import type { PanelId } from '../shell/panelRegistry.ts'

/**
 * "มีอะไรใหม่" (since 0.22): shown once to a DM who had already finished the tour, after the table updates.
 * 0.32.1: new 3D dice and sound, the new look on every screen, a faster first load.
 */
export function WhatsNew({ close, openPanel }: { close: () => void; openPanel: (id: PanelId) => void }) {
  return <aside className="whats-new" role="dialog" aria-label={'มีอะไรใหม่ใน ' + appVersion}>
    <h2><Sparkles size={16} aria-hidden="true" /> มีอะไรใหม่ใน {appVersion}</h2>
    <ul>
      <li><b>ลูกเต๋า 3D ใหม่</b> กลิ้งและกระดอนบนโต๊ะพร้อมเสียงใหม่ · ผลทอยขึ้นเมื่อลูกหยุด จะได้ลุ้นไปด้วยกันทั้งโต๊ะ</li>
      <li><b>หน้าตาใหม่ทุกหน้า</b> โต๊ะไม้ ทองเหลือง และกระดาษ ตั้งแต่หน้าแรก ชีตตัวละคร ไปจนถึงกระดานเล่น ปุ่มและข้อมูลยังอยู่ที่เดิม</li>
      <li><b>เปิดครั้งแรกเร็วขึ้น</b> เพื่อนที่เพิ่งกดลิงก์เชิญหรือใช้เน็ตช้าจะรอน้อยลง</li>
    </ul>
    <button type="button" className="primary" onClick={close}>เข้าใจแล้ว</button>
  </aside>
}
