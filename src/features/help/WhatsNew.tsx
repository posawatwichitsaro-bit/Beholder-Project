import { Sparkles } from 'lucide-react'
import { appVersion } from '../../../shared/version.ts'
import type { PanelId } from '../shell/panelRegistry.ts'

/**
 * "มีอะไรใหม่" (since 0.22): shown once to a DM who had already finished the tour, after the table updates.
 * 0.31: the Action Bar (every action in one place), warnings that never block, one undo per action.
 */
export function WhatsNew({ close, openPanel }: { close: () => void; openPanel: (id: PanelId) => void }) {
  return <aside className="whats-new" role="dialog" aria-label={'มีอะไรใหม่ใน ' + appVersion}>
    <h2><Sparkles size={16} aria-hidden="true" /> มีอะไรใหม่ใน {appVersion}</h2>
    <ul>
      <li><b>แถบ Action</b> ทุกการกระทำอยู่ที่เดียว: อาวุธ, Action พื้นฐาน (Dash, Disengage, Dodge, Help, Hide, Search, Study, Influence, Utilize, Magic, Grapple, Shove), ความสามารถของคลาส และ action ที่สร้างเอง</li>
      <li><b>เตือน ไม่บล็อก</b> ใช้ Action เกิน อยู่ไกลเกินระยะ หรือไม่มีช่องเวท ระบบเตือนแต่ยังให้ทำ DM ตัดสินเสมอ</li>
      <li><b>ไม่เลือกเป้าก็ได้</b> ระบบทอยให้แล้ว DM ตัดสินว่าโดนใคร</li>
      <li><b>Undo ทีละ action</b> ย้อนการโจมตีพร้อมผลเสริมหรือ Weapon Mastery ที่ใช้กับมันได้ในครั้งเดียว · Dash นับระยะเดินเพิ่มบนกระดาน</li>
    </ul>
    <button type="button" className="primary" onClick={close}>เข้าใจแล้ว</button>
  </aside>
}
