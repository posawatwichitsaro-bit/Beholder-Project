/**
 * Open modal layers in the order they opened (Dialog, Command Palette).
 * Only the top layer answers Escape and keeps Tab inside itself; DOM order
 * can't tell which is on top because the palette and dialogs mount in
 * different places.
 */
const layers: HTMLElement[] = []

export function pushLayer(box: HTMLElement) {
  layers.push(box)
  return () => { const at = layers.lastIndexOf(box); if (at >= 0) layers.splice(at, 1) }
}

export const isTopLayer = (box: HTMLElement | null) => box !== null && layers[layers.length - 1] === box

/** Keep Tab / Shift+Tab inside `box`. Call from a keydown handler of the top layer. */
export function trapTab(event: KeyboardEvent, box: HTMLElement) {
  if (event.key !== 'Tab') return
  const items = [...box.querySelectorAll<HTMLElement>('input, select, textarea, button, [href], [tabindex]:not([tabindex="-1"])')]
    .filter(item => !item.hasAttribute('disabled') && item.offsetParent !== null)
  if (!items.length) { event.preventDefault(); box.focus(); return }
  const first = items[0], last = items[items.length - 1]
  const inside = box.contains(document.activeElement)
  if (event.shiftKey && (document.activeElement === first || !inside)) { event.preventDefault(); last.focus() }
  else if (!event.shiftKey && (document.activeElement === last || !inside)) { event.preventDefault(); first.focus() }
}
