import type { LucideIcon } from 'lucide-react'
import { Tag } from 'lucide-react'
import { conditionBase, isSrdCondition } from '../../../shared/conditions.ts'
import { conditionIcons, effectIcons } from '../combat/ConditionBadges.tsx'

/**
 * Condition icons for the board (0.20): the same shapes as on the sheets, drawn as small SVG pictures the
 * Pixi board can use. Made once per condition and kept.
 */
type IconNode = [string, Record<string, string>][]
const cache = new Map<string, HTMLImageElement>()
const listeners = new Set<() => void>()

/** The path data inside a lucide icon (its forwardRef render hands it to the inner element as `icon`). */
function nodeOf(icon: LucideIcon): IconNode {
  const render = (icon as unknown as { render?: (props: object, ref: null) => { props?: { icon?: { node?: IconNode } } } }).render
  return render?.({}, null)?.props?.icon?.node ?? []
}
const attribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

/** SVG markup for an icon in the board's parchment colour. */
export function iconSvg(icon: LucideIcon, color = '#f3e6cf') {
  const parts = nodeOf(icon).map(([tag, attrs]) =>
    '<' + tag + Object.entries(attrs).filter(([name]) => name !== 'key').map(([name, value]) => ' ' + name + '="' + attribute(String(value)) + '"').join('') + '/>')
  return '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="' + color +
    '" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">' + parts.join('') + '</svg>'
}

/** A loaded picture of a condition's icon, or undefined until it has loaded (then `onIconsLoaded` listeners run). */
export function conditionImage(name: string) {
  const { base } = conditionBase(name)
  const key = isSrdCondition(base) || effectIcons[base] ? base : 'other'
  let image = cache.get(key)
  if (!image) {
    image = new Image()
    image.onload = () => listeners.forEach(listener => listener())
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(iconSvg(iconFor(key)))
    cache.set(key, image)
  }
  return image.complete && image.naturalWidth ? image : undefined
}
export function onIconsLoaded(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function iconFor(key: string): LucideIcon {
  if (isSrdCondition(key)) return conditionIcons[key]
  return effectIcons[key] ?? Tag
}
