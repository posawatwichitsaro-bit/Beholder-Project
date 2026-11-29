import { useEffect, useState } from 'react'
import { imageScales, sizeText } from '../../shared/storage.ts'

/**
 * Before a picture upload (0.20): pick 100 % (the default), 75, 50 or 25 % of its width and height.
 * Sizes are measured by encoding the first pictures as WebP in the browser, the way the server stores them.
 */
type Ask = { files: File[]; done: (scale: number | undefined) => void }
let show: ((ask: Ask | undefined) => void) | undefined

export function askImageScale(files: File[]): Promise<number | undefined> {
  if (!show) return Promise.resolve(100)
  return new Promise(done => show?.({ files, done }))
}

async function webpSizes(files: File[]) {
  const sizes = imageScales.map(() => 0)
  for (const file of files.slice(0, 3)) {
    const bitmap = await createImageBitmap(file)
    try {
      for (const [index, scale] of imageScales.entries()) {
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(bitmap.width * scale / 100))
        canvas.height = Math.max(1, Math.round(bitmap.height * scale / 100))
        canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
        const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/webp', .9))
        sizes[index] += blob?.size ?? 0
      }
    } finally { bitmap.close() }
  }
  // More than three pictures: scale the estimate by their total file size.
  const sample = files.slice(0, 3).reduce((sum, file) => sum + file.size, 0)
  const total = files.reduce((sum, file) => sum + file.size, 0)
  return sizes.map(size => sample ? Math.round(size * total / sample) : size)
}

export function ImageScaleHost() {
  const [ask, setAsk] = useState<Ask>()
  const [scale, setScale] = useState(100)
  const [sizes, setSizes] = useState<number[]>()
  useEffect(() => {
    show = next => { setAsk(next); setScale(100); setSizes(undefined) }
    return () => { show = undefined }
  }, [])
  useEffect(() => {
    if (!ask) return
    let live = true
    webpSizes(ask.files).then(value => { if (live) setSizes(value) }).catch(() => { if (live) setSizes([]) })
    return () => { live = false }
  }, [ask])
  if (!ask) return null
  const finish = (value: number | undefined) => { ask.done(value); setAsk(undefined) }
  const original = ask.files.reduce((sum, file) => sum + file.size, 0)
  return <div className="scrim" onKeyDown={event => { if (event.key === 'Escape') finish(undefined) }}>
    <form className="dialog compact image-scale" role="dialog" aria-label="เลือกความละเอียดภาพ" onSubmit={event => { event.preventDefault(); finish(scale) }}>
      <header><h2>ความละเอียดภาพ</h2><button type="button" onClick={() => finish(undefined)} aria-label="ปิด">×</button></header>
      <p className="muted">{ask.files.length > 1 ? ask.files.length + ' ภาพ · ' : ''}ไฟล์เดิม {sizeText(original)} · เก็บเป็น WebP และนับในพื้นที่ของคุณ</p>
      <fieldset>
        {imageScales.map((value, index) => <label key={value} className="image-scale-option">
          <input type="radio" name="scale" checked={scale === value} onChange={() => setScale(value)} />
          <b>{value}%</b>{value === 100 && <small> ค่าเริ่มต้น</small>}
          <span>{sizes ? sizes.length ? '≈ ' + sizeText(sizes[index]) : '' : 'กำลังคำนวณ…'}</span>
        </label>)}
      </fieldset>
      <div className="inline"><button className="primary" autoFocus>อัปโหลด</button><button type="button" onClick={() => finish(undefined)}>ยกเลิก</button></div>
    </form>
  </div>
}
