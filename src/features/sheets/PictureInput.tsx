import { useState } from 'react'

/** A picture as a small inline portrait (WebP data URL, at most ~32 KB). */
export async function portraitFrom(file: Blob) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) {
    throw new Error('ใช้ PNG, JPEG หรือ WebP ขนาดไม่เกิน 10 MB')
  }
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')!
    for (const edge of [256, 192, 128, 80]) {
      const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height))
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const picture = canvas.toDataURL('image/webp', .8)
      if (picture.length <= 32000) return picture
    }
    throw new Error('ย่อรูปให้เล็กพอไม่ได้')
  } finally { bitmap.close() }
}

export function PictureInput({ label, value, change, pending }: {
  label: string; value?: string; change: (value: string | undefined) => void; pending: (busy: boolean) => void
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  return <div className="picture-input">
    {value && <img src={value} alt={label} />}
    <label>{label}<input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={async event => {
      const file = event.currentTarget.files?.[0]
      event.currentTarget.value = ''
      if (!file) return
      setError('')
      setBusy(true)
      pending(true)
      try { change(await portraitFrom(file)) }
      catch { setError('อ่านรูปไม่ได้ กรุณาเลือก PNG, JPEG หรือ WebP ขนาดไม่เกิน 10 MB') }
      finally { setBusy(false); pending(false) }
    }} /></label>
    <TokenPick pick={async id => {
      setBusy(true); pending(true); setError('')
      try { change(await portraitFrom(await (await fetch('/api/files/tokens/' + id)).blob())) }
      catch { setError('เปิดรูปจากคลังไม่ได้') }
      finally { setBusy(false); pending(false) }
    }} />
    {value && <button type="button" disabled={busy} onClick={() => change(undefined)}>เอารูปออก</button>}
    {error && <small role="alert">{error}</small>}
  </div>
}

/** 0.20: pick a sheet picture from the account's Token library (signed-in only). */
function TokenPick({ pick }: { pick: (id: string) => void }) {
  const [tokens, setTokens] = useState<{ id: string; name: string }[]>()
  const [problem, setProblem] = useState('')
  if (!tokens) return <button type="button" onClick={async () => {
    const response = await fetch('/api/files/tokens')
    if (response.ok) setTokens(await response.json())
    else setProblem(response.status === 403 ? 'เข้าสู่ระบบเพื่อใช้คลัง Token' : 'เปิดคลัง Token ไม่ได้')
  }}>เลือกจากคลัง Token{problem && ' · ' + problem}</button>
  return <div className="token-pick" role="group" aria-label="เลือกรูปจากคลัง Token">
    {!tokens.length && <small>คลัง Token ยังว่าง · อัปโหลดได้ที่คลังส่วนตัว</small>}
    {tokens.map(token => <button type="button" key={token.id} title={token.name} aria-label={'ใช้รูป ' + (token.name || 'Token')} onClick={() => { pick(token.id); setTokens(undefined) }}>
      <img src={'/api/files/tokens/' + token.id} alt="" loading="lazy" /></button>)}
    <button type="button" onClick={() => setTokens(undefined)}>ปิด</button>
  </div>
}
