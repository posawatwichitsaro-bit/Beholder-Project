/**
 * The small tag over a coin: "กำลังเล่น" / "ถัดไป", plus the down state at 0 HP.
 * 0.32.2: when the viewer may not read the numbers (a monster for a player, or hidden HP)
 * the down state is a word, never "0 HP".
 */
export function downTag(turn: 'เล่น' | 'ถัดไป' | '', down: boolean, privateVitals: boolean | undefined) {
  if (!down) return turn === 'เล่น' ? 'กำลังเล่น' : turn
  const state = privateVitals ? 'ล้มแล้ว' : '0 HP'
  return turn ? turn + ' · ' + state : state
}
