import { Sparkles } from 'lucide-react'
import { appVersion } from '../../../shared/version.ts'
import type { PanelId } from '../shell/panelRegistry.ts'

/**
 * "มีอะไรใหม่" (since 0.22): shown once to a DM who had already finished the tour, after the table updates.
 * 0.28: players adjust their own HP; the HP box opens beside the pointer.
 */
export function WhatsNew({ close, openPanel }: { close: () => void; openPanel: (id: PanelId) => void }) {
  return <aside className="whats-new" role="dialog" aria-label={'มีอะไรใหม่ใน ' + appVersion}>
    <h2><Sparkles size={16} aria-hidden="true" /> มีอะไรใหม่ใน {appVersion}</h2>
    <ul>
      <li><b>ปรับ HP</b> ผู้เล่นปรับ HP ของ Character และ Companion ของตัวเองได้ (คลิกขวาที่ Token หรือช่อง ±HP บนแถบ Token) DM ยังเป็นผู้ชุบชีวิต</li>
      <li><b>กล่องปรับ HP</b> ขึ้นข้างเมาส์แทนกลางจอ เห็น Token ที่กำลังปรับ มีปุ่ม −10 −5 −1 +1 +5 +10 กด Enter เพื่อยืนยัน</li>
    </ul>
    <button type="button" className="primary" onClick={close}>เข้าใจแล้ว</button>
  </aside>
}
