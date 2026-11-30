import { Sparkles } from 'lucide-react'
import { appVersion } from '../../../shared/version.ts'
import type { PanelId } from '../shell/panelRegistry.ts'

/**
 * "มีอะไรใหม่" (since 0.22): shown once to a DM who had already finished the tour, after the table updates.
 * 0.27: Temp creatures belong to whoever placed them.
 */
export function WhatsNew({ close, openPanel }: { close: () => void; openPanel: (id: PanelId) => void }) {
  return <aside className="whats-new" role="dialog" aria-label={'มีอะไรใหม่ใน ' + appVersion}>
    <h2><Sparkles size={16} aria-hidden="true" /> มีอะไรใหม่ใน {appVersion}</h2>
    <ul>
      <li><b>มอนสเตอร์ Temp</b> ที่ผู้เล่นวาง เป็นของคนวางคนเดียว: คนวาง (และ DM) เปิดชีต ลาก และใช้ Action ได้ ผู้เล่นคนอื่นเห็นแค่ชื่อกับแถบ HP เหมือนมอนสเตอร์ของ DM แต่ยังเลือกเป็นเป้าและโจมตีได้</li>
      <li><b>Temp ที่วางไว้ก่อนเวอร์ชันนี้</b> ระบบไม่รู้ว่าใครวาง จึงเป็นของ DM</li>
    </ul>
    <button type="button" className="primary" onClick={close}>เข้าใจแล้ว</button>
  </aside>
}
