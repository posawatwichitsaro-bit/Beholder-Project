import { Sparkles } from 'lucide-react'
import { appVersion } from '../../../shared/version.ts'
import type { PanelId } from '../shell/panelRegistry.ts'

/**
 * "มีอะไรใหม่" (since 0.22): shown once to a DM who had already finished the tour, after the table updates.
 * 0.32: spells, class features, situational and monster actions join the Action Bar.
 */
export function WhatsNew({ close, openPanel }: { close: () => void; openPanel: (id: PanelId) => void }) {
  return <aside className="whats-new" role="dialog" aria-label={'มีอะไรใหม่ใน ' + appVersion}>
    <h2><Sparkles size={16} aria-hidden="true" /> มีอะไรใหม่ใน {appVersion}</h2>
    <ul>
      <li><b>ร่ายเวทจากแถบ Action</b> เลือกช่องเวทก่อนร่าย (upcast, Pact Magic, Ritual) · เวทพื้นที่วางบนกระดาน · Magic Missile, Scorching Ray, Eldritch Blast เลือกเป้าทีละลูก · จบ Concentration จากหัวแถบ</li>
      <li><b>ความสามารถคลาส</b> Monk (Martial Arts, Flurry of Blows, Patient Defense, Step of the Wind, Stunning Strike), Rogue (Cunning Action, Steady Aim), Barbarian (Reckless Attack), Paladin (Lay On Hands), Fighter (Action Surge, Tactical Mind)</li>
      <li><b>ปุ่มตามสถานการณ์</b> ลุกจาก Prone, ปล่อยหรือดิ้นหลุดจาก Grapple, ย้าย Hunter’s Mark โผล่เมื่อใช้ได้ · มอนสเตอร์มี Multiattack, Breath Weapon และ Legendary Action จาก stat block</li>
      <li><b>เลือกตัวเลือกที่เดียว</b> ช่องเวท จำนวน และแบบของ action ถามในแผงเดียวกันก่อนยืนยัน · ทุกอย่างยัง Undo ได้ทีละ action และ DM ตัดสินได้เสมอ</li>
    </ul>
    <button type="button" className="primary" onClick={close}>เข้าใจแล้ว</button>
  </aside>
}
