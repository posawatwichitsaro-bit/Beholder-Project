import os from 'node:os'

/**
 * Table status (0.22): how long commands take on this server, and how busy the computer is. The DM reads it
 * under ตั้งค่า › สถานะโต๊ะ; it is there to diagnose lag ("หน่วง") with real numbers, not to fix it.
 */
const keep = 300
const timings: { at: number; ms: number; type: string }[] = []

export function recordCommand(type: string, ms: number) {
  timings.push({ at: Date.now(), ms, type })
  if (timings.length > keep) timings.splice(0, timings.length - keep)
}

const percentile = (sorted: number[], fraction: number) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] : 0

let lastCpu = process.cpuUsage()
let lastAt = process.hrtime.bigint()

export type TableStatus = {
  commands: { count: number; p50: number; p95: number; max: number; slowest: { type: string; ms: number }[] }
  cpu: { process: number; load: number[]; cores: number }
  memory: { rss: number; heap: number; free: number; total: number }
  uptime: number
}

export function tableStatus(): TableStatus {
  const recent = timings.filter(entry => Date.now() - entry.at < 30 * 60 * 1000)
  const sorted = recent.map(entry => entry.ms).sort((a, b) => a - b)
  // Process CPU over the time since the last look, as a share of one core.
  const now = process.hrtime.bigint()
  const used = process.cpuUsage(lastCpu)
  const wall = Number(now - lastAt) / 1000
  lastCpu = process.cpuUsage()
  lastAt = now
  const memory = process.memoryUsage()
  return {
    commands: {
      count: recent.length, p50: Math.round(percentile(sorted, .5)), p95: Math.round(percentile(sorted, .95)), max: Math.round(sorted.at(-1) ?? 0),
      slowest: [...recent].sort((a, b) => b.ms - a.ms).slice(0, 5).map(entry => ({ type: entry.type, ms: Math.round(entry.ms) }))
    },
    cpu: { process: wall > 0 ? Math.round((used.user + used.system) / wall * 100) : 0, load: os.loadavg().map(value => Math.round(value * 100) / 100), cores: os.cpus().length },
    memory: { rss: memory.rss, heap: memory.heapUsed, free: os.freemem(), total: os.totalmem() },
    uptime: Math.round(process.uptime())
  }
}
