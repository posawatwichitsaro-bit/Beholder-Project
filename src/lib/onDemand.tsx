import { lazy, Suspense, useState } from 'react'
import type { ComponentType, ReactNode } from 'react'

/** Shown when a part's file is gone: the table was updated while this page stayed open, or the network dropped. */
function Unavailable() {
  return <p role="alert" className="muted">เปิดส่วนนี้ไม่สำเร็จ <button type="button" onClick={() => location.reload()}>โหลดหน้าใหม่</button></p>
}

/**
 * A screen fetched the first time it is needed instead of with the page. It is used like the component itself;
 * `preload` fetches it early, so opening it later does not wait.
 */
export function onDemand<P extends object>(load: () => Promise<ComponentType<P>>, fallback: ReactNode = <p className="muted">กำลังเปิด…</p>) {
  let file: Promise<ComponentType<P>> | undefined
  let ready: ComponentType<P> | undefined
  // A failed fetch is forgotten, so an early one that failed is tried again when the screen opens.
  const fetchOnce = () => file ??= load().then(part => ready = part, error => { file = undefined; throw error })
  const Part = lazy(() => fetchOnce().then(part => ({ default: part }), () => ({ default: Unavailable as ComponentType<P> })))
  // Already here: drawn at once. Suspense would show the fallback first, and React keeps a fallback up for ~0.3 s.
  // Decided once per opening, so a screen is never replaced (and its state lost) when the file arrives.
  const Screen = (props: P) => {
    const [Loaded] = useState(() => ready)
    return Loaded ? <Loaded {...props} /> : <Suspense fallback={fallback}><Part {...props} /></Suspense>
  }
  return Object.assign(Screen, { preload: (): Promise<void> => fetchOnce().then(() => {}, () => {}) })
}

/** Run `work` once the page has nothing better to do, `after` ms from now at the earliest. Returns a cancel. */
export function whenIdle(work: () => void, after = 0) {
  let idle: number | undefined
  const timer = setTimeout(() => {
    if (typeof requestIdleCallback === 'function') idle = requestIdleCallback(work, { timeout: 5000 })
    else work()
  }, after)
  return () => { clearTimeout(timer); if (idle !== undefined) cancelIdleCallback(idle) }
}
