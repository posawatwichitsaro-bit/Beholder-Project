import { Sparkles } from 'lucide-react'
import { appVersion } from '../../../shared/version.ts'
import type { PanelId } from '../shell/panelRegistry.ts'

/**
 * "มีอะไรใหม่" (since 0.22): shown once to a DM who had already finished the tour, after the table updates.
 * 0.32.7: panels detach into floating windows, and turns are easier to play on a phone.
 */
export function WhatsNew({ close, openPanel }: { close: () => void; openPanel: (id: PanelId) => void }) {
  return <aside className="whats-new" role="dialog" aria-label={'มีอะไรใหม่ใน ' + appVersion}>
    <h2><Sparkles size={16} aria-hidden="true" /> มีอะไรใหม่ใน {appVersion}</h2>
    <ul>
      <li><b>แยกแผงเป็นหน้าต่างลอยได้</b> บนจอใหญ่ กดปุ่มแยกหน้าต่างที่หัวแผง แล้วลากไปวางหรือปรับขนาดได้ ชีตกับบันทึกเปิดคู่กันได้ และกลับมาที่เดิมหลังโหลดหน้าใหม่</li>
      <li><b>แถบ Action ตามเทิร์นของคุณ</b> สลับมาที่ตัวละครที่ถึงเทิร์นเอง และสร้างหรือแก้ Custom Action จากแท็บ Actions ในชีตได้</li>
      <li><b>เล่นบนมือถือถนัดขึ้น</b> กดค้างที่ Token เพื่อดูการ์ดสรุป เปิดเมนูลูกเต๋าได้แม้แถบ Action กางอยู่ และเล่นแนวนอนได้</li>
    </ul>
    <button type="button" className="primary" onClick={close}>เข้าใจแล้ว</button>
  </aside>
}
