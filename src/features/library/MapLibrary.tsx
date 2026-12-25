import { useEffect, useState } from 'react'
import { ImagePlus, Trash2 } from 'lucide-react'
import { sizeText } from '../../../shared/storage.ts'
import type { LibraryMap } from '../../../shared/storage.ts'
import { StorageLink } from '../account/StorageLink.tsx'
import { api, json } from '../../lib/api.ts'
import { askImageScale } from '../../ui/ImageScale.tsx'
import { uploadEach } from './uploadEach.ts'

const base = '/api/files/maps'

/**
 * Maps kept with the account for every table, each with its grid once lined up. "สร้างฉาก" makes a scene
 * of one at the open table; the scene has its own copy, so deleting here leaves it alone.
 */
export function MapLibrary({ makeScene }: { makeScene?: (map: LibraryMap) => Promise<void> }) {
  const [maps, setMaps] = useState<LibraryMap[]>()
  const [filter, setFilter] = useState('')
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function load() {
    try { setMaps(await api<LibraryMap[]>(base)) } catch (problem) { setError((problem as Error).message) }
  }
  useEffect(() => { void load() }, [])
  async function upload(files: File[]) {
    const scale = await askImageScale(files)
    if (!scale) return
    setError('')
    const failed = await uploadEach(files, setProgress, file => api(base + '?scale=' + scale, { method: 'POST', body: file,
      headers: { 'Content-Type': file.type, 'X-File-Name': encodeURIComponent(file.name) } }))
    setError(failed)
    await load()
  }
  const words = filter.trim().toLowerCase()
  const shown = (maps ?? []).filter(map => !words || map.name.toLowerCase().includes(words))
  return <div className="token-library" aria-label="คลังแผนที่">
    <label className="button file token-upload"><ImagePlus size={15} aria-hidden="true" /> อัปโหลดแผนที่เข้าคลัง (เลือกได้หลายภาพ)
      <input type="file" multiple accept="image/png,image/jpeg,image/webp" aria-label="อัปโหลดแผนที่เข้าคลัง" onChange={event => {
        const files = [...event.currentTarget.files ?? []]
        event.currentTarget.value = ''
        if (files.length) void upload(files)
      }} /></label>
    <small className="muted">{maps ? maps.length + ' แผนที่ · ' + sizeText(maps.reduce((sum, map) => sum + map.bytes, 0)) + ' · ' : ''}ใช้ได้ทุกโต๊ะของบัญชีนี้</small>
    {progress && <p role="status" className="feedback">{progress}</p>}
    {error && <p role="alert" className="feedback">{error} <StorageLink message={error} /></p>}
    <label>ค้นหาแผนที่<input value={filter} onChange={event => setFilter(event.target.value)} /></label>
    {maps && !maps.length && <p className="muted">ยังไม่มีแผนที่ในคลัง · อัปโหลดที่นี่ หรือกด “เก็บเข้าคลัง” ที่ฉากซึ่งมีแผนที่อยู่แล้ว</p>}
    <ul className="token-grid map-grid">{shown.map(map => <li key={map.id} aria-label={map.name || 'แผนที่ไม่มีชื่อ'}>
      <figure>
        <img src={base + '/' + map.id} alt="" loading="lazy" />
        <figcaption title={map.name}>{map.name || 'ไม่มีชื่อ'}</figcaption>
      </figure>
      <small className="muted">{map.grid ? 'Grid ' + map.grid.cell + ' px' : 'ยังไม่ได้ปรับ Grid'}</small>
      <div className="inline">
        {makeScene && <button type="button" className="primary" disabled={busy} onClick={async () => {
          setBusy(true)
          setError('')
          try { await makeScene(map) } catch (problem) { setError((problem as Error).message) } finally { setBusy(false) }
        }}>สร้างฉาก</button>}
        <button type="button" className="sheet-icon" aria-label={'ลบแผนที่ ' + (map.name || 'นี้')} onClick={async () => {
          if (!window.confirm('ลบแผนที่ ' + (map.name || 'นี้') + ' จากคลัง? ฉากที่สร้างไปแล้วยังอยู่')) return
          try { await api('/api/files/delete', json({ ids: [map.id] })) } catch (problem) { setError((problem as Error).message) }
          await load()
        }}><Trash2 size={14} aria-hidden="true" /></button>
      </div>
    </li>)}</ul>
  </div>
}
