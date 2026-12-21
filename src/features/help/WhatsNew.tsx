import { Sparkles } from 'lucide-react'
import { appVersion } from '../../../shared/version.ts'
import type { PanelId } from '../shell/panelRegistry.ts'

/**
 * "มีอะไรใหม่" (since 0.22): shown once to a DM who had already finished the tour, after the table updates.
 * 0.32.5: on phones the command ring makes room for a token near the edge of the screen.
 */
export function WhatsNew({ close, openPanel }: { close: () => void; openPanel: (id: PanelId) => void }) {
  return <aside className="whats-new" role="dialog" aria-label={'มีอะไรใหม่ใน ' + appVersion}>
    <h2><Sparkles size={16} aria-hidden="true" /> มีอะไรใหม่ใน {appVersion}</h2>
    <ul>
      <li><b>ปุ่มรอบ Token ไม่บัง Token บนมือถือ</b> Token ที่อยู่ริมจอหรือมุมจอ ปุ่มจะย้ายไปอยู่ในที่ว่างข้าง ๆ แทน</li>
      <li><b>ลาก Token ริมจอได้ถนัดขึ้น</b> แตะที่ตัว Token แล้วลากต่อได้เลย ทุกปุ่มยังอยู่ในจอครบ</li>
    </ul>
    <button type="button" className="primary" onClick={close}>เข้าใจแล้ว</button>
  </aside>
}
