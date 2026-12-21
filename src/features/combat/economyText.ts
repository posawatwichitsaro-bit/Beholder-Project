/**
 * One way to write what a creature has left this turn (0.31 QA): always what is LEFT, always
 * labelled, always the same symbols, wherever it shows (Action Bar header, turn banner, token
 * bar, initiative). The symbol is decoration; the words carry the meaning, never colour alone,
 * and going over says so in words too ("เกิน").
 */
export const econGlyph = { action: '●', attack: '●', bonus: '▲', reaction: '⟲' } as const

const left = (label: string, value: number, of: number, unit = '', verb = ' เหลือ ') =>
  value < 0 ? label + ' เกิน ' + -value + unit + ' (มี ' + of + unit + ')' : label + verb + value + '/' + of + unit

export const econText = {
  action: (value: number, allowed: number) => left('Action', value, allowed),
  attack: (value: number, perAction: number) => left('Attack', value, perAction),
  bonus: (value: number) => left('Bonus', value, 1),
  reaction: (used: boolean) => left('Reaction', used ? 0 : 1, 1),
  move: (value: number, speed: number) => left('เดิน', value, speed, ' ft', 'ได้อีก '),
  /** For the DM's monsters: how far it went out of its Speed. */
  moved: (used: number, speed: number) => 'เดินแล้ว ' + used + '/' + speed + ' ft' + (used > speed ? ' · เกิน ' + (used - speed) : '')
}
