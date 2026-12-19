import { useLayoutEffect, useState } from 'react'
import type { RefObject } from 'react'

/** How the DM queue shares the lower board with the Action Bar and the result card (actions.css, 0.32.2). */
export type QueueFit = 'wide' | 'crowded' | 'stacked'

/** Left tool column plus the gap the bar keeps from it (actions.css: the bar sits at left: 76px). */
const TOOLS = 76
const GAP = 12
/** The bar's own min-width (actions.css); below this beside the queue, it runs under the queue instead. */
const BAR = 320
/** Narrower than this, the result card goes under the queue rather than squeezed beside it. */
const CARD = 200

/** Pure so it can be tested: `left` is the queue's layout left inside the board area (no drag offset). */
export function queueFit(left: number): QueueFit {
  const room = left - TOOLS - GAP
  return room >= BAR ? 'wide' : room >= CARD ? 'crowded' : 'stacked'
}

/**
 * 0.32.2: around 1024 px (combat panel open, labelled rail or dock) the room left of the queue is too narrow for
 * the bar (320 px) or the card (300 px), and they slid under the queue. CSS cannot see that room (it depends on
 * the panel, the rail and the dock), so it is measured here: offsetLeft ignores the queue's drag offset, and
 * resizing the board area, the queue, the rail or the dock all re-measure.
 */
export function useQueueFit(ref: RefObject<HTMLElement | null>, visible: boolean) {
  const [fit, setFit] = useState<QueueFit>('wide')
  useLayoutEffect(() => {
    const queue = ref.current
    const table = queue?.closest('.table')
    if (!visible || !queue || !table) return
    const measure = () => setFit(queueFit(queue.offsetLeft))
    measure()
    const observer = new ResizeObserver(measure)
    for (const element of [queue, queue.offsetParent, table.querySelector('.hud-rail'), table.querySelector(':scope > .hud-dock')])
      if (element) observer.observe(element)
    return () => observer.disconnect()
  }, [ref, visible])
  return fit
}
