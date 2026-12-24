import { useEffect } from 'react'
import { stepToken } from '../../state/drops.ts'
import type { Square } from '../../state/drops.ts'

const arrowSteps: Record<string, Square> = {
  ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 }, ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }
}

/** The arrow keys walk a player's main token on the active scene, one square per press or key repeat. */
export function useArrowSteps(tokenId?: string, sceneId?: string) {
  useEffect(() => {
    if (!tokenId || !sceneId) return
    const [token, scene] = [tokenId, sceneId]
    function key(event: KeyboardEvent) {
      const direction = arrowSteps[event.key]
      if (!direction || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
        document.querySelector('.scrim, .context-popover') ||
        (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, summary, [contenteditable]'))) return
      event.preventDefault()
      void stepToken(scene, token, direction)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [tokenId, sceneId])
}
