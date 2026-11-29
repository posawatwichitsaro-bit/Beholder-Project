import { Earth, Presentation, Sparkles } from 'lucide-react'
import { appVersion } from '../../../shared/version.ts'
import type { PanelId } from '../shell/panelRegistry.ts'

/**
 * "มีอะไรใหม่" (0.22): shown once to a DM who had already finished the tour, after the table updates.
 * Points at what DMs said they could not find, and what changed for everyone.
 */
export function WhatsNew({ close, openPanel }: { close: () => void; openPanel: (id: PanelId) => void }) {
  return <aside className="whats-new" role="dialog" aria-label={'มีอะไรใหม่ใน ' + appVersion}>
    <h2><Sparkles size={16} aria-hidden="true" /> มีอะไรใหม่ใน {appVersion}</h2>
    <ul>
      <li><b>ชื่อปุ่ม</b> ขึ้นข้างไอคอนบนแถบด้านขวาแล้ว (ปิดได้ใน ตั้งค่าการแสดงผล)</li>
      <li><button type="button" onClick={() => openPanel('world')}><Earth size={14} aria-hidden="true" /> แผนที่โลก</button> อยู่บนแถบด้านขวา หรือกด W</li>
      <li><button type="button" onClick={() => openPanel('handouts')}><Presentation size={14} aria-hidden="true" /> นำเสนอ</button> (เดิมชื่อ Cutscene) เปิดภาพ สไลด์ หรือแผนที่โลกเต็มจอให้ทุกคน กด H</li>
      <li><b>ย่อ ขยาย หมุน พลิก</b> Token และ Object ด้วยที่จับรอบชิ้นที่เลือก</li>
      <li><b>จังหวะการโจมตี</b> ขึ้นผลทีละขั้น ปรับเร็วหรือช้าได้ใน ตั้งค่าการแสดงผล</li>
    </ul>
    <button type="button" className="primary" onClick={close}>เข้าใจแล้ว</button>
  </aside>
}
