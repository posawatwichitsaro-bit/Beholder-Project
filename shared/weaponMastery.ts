import { levelIn } from './classFeatures.ts'
import { turnKeyOf } from './combatRiders.ts'
import type { Roll, Scene, Sheet } from './model.ts'

export const weaponMasteries = ['Cleave', 'Graze', 'Nick', 'Push', 'Sap', 'Slow', 'Topple', 'Vex'] as const
export type WeaponMastery = typeof weaponMasteries[number]

export function isWeaponMastery(value: unknown): value is WeaponMastery {
  return weaponMasteries.some(mastery => mastery === value)
}

export function canUseMastery(sheet: Pick<Sheet, 'classLevel'>) {
  return ['Barbarian', 'Fighter', 'Paladin', 'Ranger', 'Rogue'].some(name => levelIn(sheet, name) >= 1)
}

export function masteryOffer(roll: Roll, combat: Scene['combat']) {
  const attack = roll.attack
  const mastery = attack?.mastery
  if (!combat || !mastery || mastery.used || roll.undone || attack.turnKey !== turnKeyOf(combat)) return
  const eligible = mastery.kind === 'Graze' ? roll.outcome === 'พลาด' && mastery.modifier > 0
    : roll.outcome === 'โดน' || roll.outcome === 'คริติคัล'
  if (eligible) return mastery
}

// The table adjudicates targeting, timing, and use limits for these optional effects.
export const masteryInstructions: Record<WeaponMastery, string> = {
  Cleave: 'โจมตีประชิดอีกครั้งด้วยอาวุธเดิมใส่ตัวอื่นที่อยู่ในระยะอาวุธและไม่เกิน 5 ฟุตจากเป้าเดิม ถ้าโดนให้ตัดตัวปรับความสามารถที่เป็นบวกออกจากความเสียหาย (หนึ่งครั้งต่อเทิร์น)',
  Graze: 'สร้างความเสียหายชนิดเดียวกับอาวุธเท่าตัวปรับความสามารถที่ใช้โจมตี',
  Nick: 'ย้ายการโจมตีเพิ่มจากคุณสมบัติ Light มาอยู่ใน Attack Action เดิม (หนึ่งครั้งต่อเทิร์น)',
  Push: 'DM ย้ายเป้าขนาด Large หรือต่ำกว่าออกจากผู้โจมตีเป็นเส้นตรงได้สูงสุด 10 ฟุต',
  Sap: 'ให้เป้าเสียเปรียบในการทอยโจมตีครั้งถัดไปก่อนเริ่มเทิร์นถัดไปของผู้โจมตี',
  Slow: 'ลดความเร็วของเป้าที่ได้รับความเสียหายลง 10 ฟุตจนถึงต้นเทิร์นถัดไปของผู้โจมตี (ลดรวมได้สูงสุด 10 ฟุตจาก Slow)',
  Topple: 'ให้เป้าทอย CON Save หากไม่ผ่านให้ DM ใส่ Prone',
  Vex: 'ถ้าเป้าได้รับความเสียหาย ผู้โจมตีได้เปรียบเมื่อโจมตีเป้าเดิมครั้งถัดไปก่อนจบเทิร์นถัดไปของตน'
}
