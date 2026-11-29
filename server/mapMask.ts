import { Worker } from 'node:worker_threads'
import { resolve } from 'node:path'
import type { Grid } from './mapMaskRender.ts'
import type { MapAsset } from '../shared/model.ts'

/**
 * The map as one player may see it (0.14): every grid square they have never
 * seen is painted black on the server, so opening devtools shows nothing more
 * than the fog does. Same pixel size as the original, so the board lines up.
 *
 *   original ──► RGB ──► pixels outside the mask (known squares, row by row) set to the fog colour ──► JPEG (0.18; WebP before)
 *
 * Renders are cached by map, player and the exact set of known squares, and
 * identical requests in flight share one render. Since 0.17 the pixel work
 * runs in worker threads (two since 0.18), so a big map no longer stalls other rooms' commands.
 */
export type { Grid } from './mapMaskRender.ts'
export { maskPixels } from './mapMaskRender.ts'

const cacheSize = 32
const cache = new Map<string, Promise<Buffer>>()

/** A short, order-free fingerprint of the known squares (FNV-1a over the sorted keys). */
function fingerprint(known: Set<string>) {
  let hash = 0x811c9dc5
  for (const item of [...known].sort()) for (let index = 0; index < item.length; index++) {
    hash ^= item.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36) + '.' + known.size
}

/**
 * Up to two worker threads (0.18; one in 0.17). A job goes to the worker with the fewest jobs waiting, and a
 * second worker starts only while the first is busy. Jobs are matched to replies by number. If a worker dies,
 * its waiting jobs fail and the next job starts a new one. An idle worker stops after a few seconds (sharp
 * inside it would otherwise keep the process alive). Each worker keeps its last decoded map (~48 MB for 4000²).
 */
const poolSize = 2
const idleMs = 5000
type Slot = { worker: Worker; waiting: Map<number, { done: (bytes: Buffer) => void; fail: (error: Error) => void }>; idle?: ReturnType<typeof setTimeout> }
const pool: Slot[] = []
let next = 0
function startWorker() {
  const slot: Slot = { worker: new Worker(new URL('./mapMaskWorker.ts', import.meta.url)), waiting: new Map() }
  slot.worker.unref()
  const drop = () => { const at = pool.indexOf(slot); if (at >= 0) pool.splice(at, 1) }
  slot.worker.on('message', (reply: { job: number; bytes?: Uint8Array; error?: string }) => {
    const entry = slot.waiting.get(reply.job)
    slot.waiting.delete(reply.job)
    if (reply.bytes) entry?.done(Buffer.from(reply.bytes.buffer, reply.bytes.byteOffset, reply.bytes.byteLength))
    else entry?.fail(new Error(reply.error ?? 'ตัดภาพแผนที่ไม่สำเร็จ'))
    if (!slot.waiting.size) {
      slot.idle = setTimeout(() => { if (!slot.waiting.size) { drop(); void slot.worker.terminate() } }, idleMs)
      slot.idle.unref()
    }
  })
  const lost = (error: Error) => {
    drop()
    for (const entry of slot.waiting.values()) entry.fail(error)
    slot.waiting.clear()
  }
  slot.worker.on('error', lost)
  slot.worker.on('exit', () => lost(new Error('ตัวตัดภาพแผนที่หยุดทำงาน')))
  pool.push(slot)
  return slot
}
function renderInWorker(path: string, grid: Grid, known: Set<string>) {
  const free = [...pool].sort((a, b) => a.waiting.size - b.waiting.size)[0]
  const slot = free && (free.waiting.size === 0 || pool.length >= poolSize) ? free : startWorker()
  clearTimeout(slot.idle)
  const job = ++next
  return new Promise<Buffer>((done, fail) => {
    slot.waiting.set(job, { done, fail })
    slot.worker.postMessage({ job, path, grid, known: [...known] })
  })
}

/** The masked map for one player, as JPEG bytes. */
export function maskedMap(assets: string, map: MapAsset, memberId: string, grid: Grid, known: Set<string>) {
  const key = [map.id, memberId, grid.cell, grid.originX, grid.originY, fingerprint(known)].join(':')
  let job = cache.get(key)
  if (job) {
    cache.delete(key)
    cache.set(key, job)
    return job
  }
  job = renderInWorker(resolve(assets, map.id), grid, known)
  job.catch(() => cache.delete(key))
  cache.set(key, job)
  while (cache.size > cacheSize) cache.delete(cache.keys().next().value!)
  return job
}
