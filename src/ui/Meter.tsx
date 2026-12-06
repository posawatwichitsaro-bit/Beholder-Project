import type { CSSProperties } from 'react'
import { hpPercent, hpTone, hpToneColor } from './hp.ts'
import type { HpSide } from './hp.ts'
import type { Surface } from './Panel.tsx'

/** Health bar. Reports its value as a meter so screen readers can read HP. */
export function HpBar({ hp, max, temp = 0, side = 'ally', label, height = 8, surface = 'leather', secret = false }: {
  hp: number; max: number; temp?: number; side?: HpSide; label: string; height?: number; surface?: Surface
  /** 0.31: HP the viewer may not read as numbers (a monster for a player): only a word for how hurt it is. */
  secret?: boolean
}) {
  const percent = hpPercent(hp, max)
  const tempPercent = temp > 0 ? Math.min(100 - percent, hpPercent(temp, max)) : 0
  const tone = hpTone(hp, max, side)
  return <span className="bh-meter" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={Math.max(0, hp)}
    aria-valuetext={secret ? hpWord(Math.round(hpPercent(hp, max))) : `${Math.max(0, hp)} / ${max} HP` + (temp > 0 ? ` · Temp ${temp}` : '')}
    data-surface={surface} data-tone={tone} style={{ '--_h': height + 'px' } as CSSProperties}>
    <span className="bh-meter-fill" style={{ width: percent + '%', '--_fill': hpToneColor[tone] } as CSSProperties} />
    {tempPercent > 0 && <span className="bh-meter-temp" style={{ left: percent + '%', width: tempPercent + '%' }} />}
  </span>
}

/** A creature's state in words, from its HP percentage (no numbers): what a player may know of a monster. */
export const hpWord = (percent: number) => percent <= 0 ? 'ล้มแล้ว' : percent <= 25 ? 'สาหัส' : percent <= 50 ? 'บาดเจ็บหนัก' : percent < 100 ? 'บาดเจ็บ' : 'ไม่บาดเจ็บ'
