import { useEffect, useMemo, useState } from 'react'
import { HardDrive, Trash2, Minimize2 } from 'lucide-react'
import { fileKinds, sizeText } from '../../../shared/storage.ts'
import type { FileKind, StorageReport } from '../../../shared/storage.ts'
import { api } from '../../lib/api.ts'

const json = (body: object) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

/**
 * "พื้นที่ของฉัน" (0.20): what this account stores, by kind and room, largest first.
 * Pick files to delete or to make smaller (75 / 50 / 25 %); files still shown in a room ask first.
 */
export function StoragePanel() {
  const [report, setReport] = useState<StorageReport>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [kind, setKind] = useState<FileKind | ''>('')
  const [busy, setBusy] = useState(false)
  async function load() {
    try { setReport(await api<StorageReport>('/api/files')); setError('') } catch (problem) { setError((problem as Error).message) }
  }
  useEffect(() => { void load() }, [])
  const shown = useMemo(() => (report?.files ?? []).filter(file => !kind || file.kind === kind), [report, kind])
  if (error && !report) return <section className="storage-panel" aria-label="พื้นที่ของฉัน"><p role="alert">{error}</p></section>
  if (!report) return <section className="storage-panel" aria-label="พื้นที่ของฉัน"><p className="muted">กำลังดูพื้นที่…</p></section>
  const chosen = report.files.filter(file => picked.has(file.id))
  const percent = Math.min(100, report.used / report.quota * 100)
  const lowDisk = report.diskFree < report.diskFloor * 2
  const toggle = (id: string) => setPicked(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next })
  async function act(run: () => Promise<{ freed: number }>, verb: string) {
    setBusy(true)
    try {
      const { freed } = await run()
      setNotice(verb + ' · ได้พื้นที่คืน ' + sizeText(freed))
      setPicked(new Set())
      await load()
    } catch (problem) { setError((problem as Error).message) } finally { setBusy(false) }
  }
  function remove() {
    const used = chosen.filter(file => file.inUse)
    if (used.length && !window.confirm(used.length + ' ไฟล์ยังใช้อยู่ในห้อง (' + [...new Set(used.map(file => file.roomName ?? 'คลัง Token'))].join(', ') + ')\nลบแล้วห้องจะเห็นกรอบว่างแทน ลบต่อไหม?')) return
    void act(() => api('/api/files/delete', json({ ids: chosen.map(file => file.id) })), 'ลบ ' + chosen.length + ' ไฟล์แล้ว')
  }
  const compress = (scale: number) => void act(() => api('/api/files/compress', json({ ids: chosen.map(file => file.id), scale })), 'บีบอัดเหลือ ' + scale + '% แล้ว')
  const pictures = chosen.filter(file => file.mime.startsWith('image/'))

  return <section className="storage-panel" aria-label="พื้นที่ของฉัน">
    <h2><HardDrive size={17} aria-hidden="true" /> พื้นที่ของฉัน</h2>
    <div className="storage-meter" role="meter" aria-label="พื้นที่ที่ใช้" aria-valuemin={0} aria-valuemax={report.quota} aria-valuenow={report.used}>
      <span style={{ width: percent + '%' }} data-full={percent >= 90 || undefined} />
    </div>
    <p className="storage-total">ใช้ {sizeText(report.used)} จาก {sizeText(report.quota)} · {report.files.length} ไฟล์</p>
    {lowDisk && <p className="storage-warn" role="status">เครื่องที่รันโต๊ะเหลือที่ว่าง {sizeText(report.diskFree)} · ถ้าต่ำกว่า {sizeText(report.diskFloor)} จะอัปโหลดไม่ได้ทุกคน</p>}
    <div className="inline storage-tools">
      <select aria-label="กรองประเภทไฟล์" value={kind} onChange={event => setKind(event.target.value as FileKind | '')}>
        <option value="">ทุกประเภท</option>{(Object.keys(fileKinds) as FileKind[]).map(key => <option key={key} value={key}>{fileKinds[key]}</option>)}
      </select>
      <button type="button" onClick={() => setPicked(new Set(shown.filter(file => !file.inUse).map(file => file.id)))}>เลือกไฟล์ที่ไม่ได้ใช้</button>
    </div>
    {error && <p role="alert" className="feedback">{error}</p>}
    {notice && <p role="status" className="feedback">{notice}</p>}
    {!report.files.length && <p className="muted">ยังไม่มีไฟล์ที่อัปโหลด</p>}
    <ul className="storage-list">{shown.map(file => <li key={file.id} data-unused={!file.inUse || undefined}>
      <label><input type="checkbox" checked={picked.has(file.id)} onChange={() => toggle(file.id)} aria-label={'เลือก ' + (file.name || fileKinds[file.kind])} />
        <span className="storage-name"><b>{file.name || fileKinds[file.kind]}</b>
          <small>{fileKinds[file.kind]}{file.roomName ? ' · ' + file.roomName : ''}{file.inUse ? '' : ' · ไม่ได้ใช้แล้ว'}</small></span>
        <span className="storage-size">{sizeText(file.bytes)}</span></label>
    </li>)}</ul>
    {chosen.length > 0 && <div className="storage-actions" role="group" aria-label="จัดการไฟล์ที่เลือก">
      <span>เลือก {chosen.length} ไฟล์ · {sizeText(chosen.reduce((sum, file) => sum + file.bytes, 0))}</span>
      <button type="button" className="danger" disabled={busy} onClick={remove}><Trash2 size={14} aria-hidden="true" /> ลบ</button>
      {pictures.length > 0 && [75, 50, 25].map(scale => <button key={scale} type="button" disabled={busy} onClick={() => compress(scale)}>
        <Minimize2 size={14} aria-hidden="true" /> {scale}%</button>)}
    </div>}
  </section>
}
