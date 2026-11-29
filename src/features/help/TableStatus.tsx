import { useEffect, useState } from 'react'
import { Activity } from 'lucide-react'
import type { TableStatus as Status } from '../../../server/status.ts'
import { api } from '../../lib/api.ts'

/** Round trip to the server in ms, measured every 15 s while the table is open (0.22). */
export function usePing() {
  const [ms, setMs] = useState<number>()
  useEffect(() => {
    let live = true
    const measure = async () => {
      const start = performance.now()
      try {
        const response = await fetch('/api/health', { cache: 'no-store' })
        if (live && response.ok) setMs(Math.round(performance.now() - start))
      } catch { if (live) setMs(undefined) }
    }
    void measure()
    const timer = setInterval(measure, 15000)
    return () => { live = false; clearInterval(timer) }
  }, [])
  return ms
}

const mb = (bytes: number) => Math.round(bytes / 1024 / 1024) + ' MB'

/**
 * "สถานะโต๊ะ" for the DM (0.22): how long commands took in the last 30 minutes and how busy the server is.
 * Numbers for the lag check later (hardware), not a fix in itself.
 */
export function TableStatusPanel({ roomId }: { roomId: string }) {
  const [status, setStatus] = useState<Status>()
  const [error, setError] = useState('')
  const ping = usePing()
  async function load() {
    try { setStatus(await api<Status>('/api/rooms/' + roomId + '/status')); setError('') } catch (problem) { setError((problem as Error).message) }
  }
  useEffect(() => { void load() }, [roomId])
  return <fieldset className="settings-group table-status">
    <legend><Activity size={14} aria-hidden="true" /> สถานะโต๊ะ</legend>
    {error && <p role="alert">{error}</p>}
    <p>เครื่องคุณถึง server: <b>{ping === undefined ? '—' : ping + ' ms'}</b></p>
    {status && <>
      <p>คำสั่งใน 30 นาทีล่าสุด: <b>{status.commands.count}</b> · ค่ากลาง <b>{status.commands.p50} ms</b> · ช้าสุด 5% <b>{status.commands.p95} ms</b> · ช้าที่สุด {status.commands.max} ms</p>
      {status.commands.slowest.length > 0 && <p className="muted">ช้าที่สุด: {status.commands.slowest.map(entry => entry.type + ' ' + entry.ms + ' ms').join(' · ')}</p>}
      <p>CPU ของ server: <b>{status.cpu.process}%</b> ของ 1 core · load {status.cpu.load.join(' / ')} ({status.cpu.cores} core)</p>
      <p>หน่วยความจำ: server ใช้ <b>{mb(status.memory.rss)}</b> · เครื่องเหลือ {mb(status.memory.free)} จาก {mb(status.memory.total)}</p>
      <small className="muted">ข้อมูลไว้ตรวจความหน่วงภายหลัง เปิดหน้านี้ระหว่างเล่นแล้วกด “อัปเดต”</small>
    </>}
    <button type="button" onClick={() => void load()}>อัปเดต</button>
  </fieldset>
}
