import { useLayoutEffect, useRef } from 'react'

/** Reserve space for a neighbouring HUD surface as text wraps, fonts load or the user scales the UI. */
export function useHudHeight<T extends HTMLElement>(property: string, visible = true, layoutKey?: string) {
  const ref = useRef<T>(null)
  useLayoutEffect(() => {
    const element = ref.current
    const table = element?.closest<HTMLElement>('.table')
    if (!visible || !element || !table) return
    const measure = () => table.style.setProperty(property, element.offsetHeight + 'px')
    // An opening options row must move adjacent controls in this commit, before ResizeObserver runs.
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => { observer.disconnect(); table.style.removeProperty(property) }
  }, [property, visible, layoutKey])
  return ref
}
