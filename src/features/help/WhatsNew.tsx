import { Sparkles } from 'lucide-react'
import { appVersion } from '../../../shared/version.ts'
import type { PanelId } from '../shell/panelRegistry.ts'

/**
 * "มีอะไรใหม่" (since 0.22): shown once to a DM who had already finished the tour, after the table updates.
 * 0.32.4: tokens and objects move at once, with no glide and no jump back after a drop.
 */
export function WhatsNew({ close, openPanel }: { close: () => void; openPanel: (id: PanelId) => void }) {
  return <aside className="whats-new" role="dialog" aria-label={'มีอะไรใหม่ใน ' + appVersion}>
    <h2><Sparkles size={16} aria-hidden="true" /> มีอะไรใหม่ใน {appVersion}</h2>
    <ul>
      <li><b>ย้ายแล้วถึงช่องทันที</b> Token และของบนกระดานไม่เลื่อนไหลอีกต่อไป ทุกคนในโต๊ะเห็นที่ช่องใหม่เลย</li>
      <li><b>วางตรงไหนอยู่ตรงนั้น</b> ปล่อยแล้วไม่เด้งกลับช่องเดิมระหว่างรอเน็ต ลากติดกันเร็ว ๆ ก็จบที่ช่องสุดท้าย</li>
    </ul>
    <button type="button" className="primary" onClick={close}>เข้าใจแล้ว</button>
  </aside>
}
