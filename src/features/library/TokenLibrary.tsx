import { useEffect, useState } from 'react'
import { ImagePlus, Trash2 } from 'lucide-react'
import { blankSheet } from '../../../shared/model.ts'
import type { Sheet } from '../../../shared/model.ts'
import { sizeText, storageLimits } from '../../../shared/storage.ts'
import { StorageLink } from '../account/StorageLink.tsx'
import { api } from '../../lib/api.ts'
import type { TokenDragProps } from '../board/tokenDrag.ts'
import { portraitFrom } from '../sheets/PictureInput.tsx'

export type LibraryToken = { id: string; name: string; bytes: number }
export const tokenImage = (id: string) => '/api/files/tokens/' + id

/** A Token picture as a small sheet portrait (the board stores portraits inline, at most ~32 KB). */
export async function tokenPortrait(id: string) {
  const response = await fetch(tokenImage(id))
  if (!response.ok) throw new Error('เปิดรูปไม่ได้')
  return portraitFrom(await response.blob())
}

/**
 * The Token library (0.20): pictures kept with the account (up to 300, at most 512 px, WebP). Pick many at
 * once to upload; drag one onto the board (or press "วางในฉาก") for a new monster with that picture.
 */
export function TokenLibrary({ placeMonster, dragMonster }: {
  placeMonster?: (sheet: Sheet) => void
  dragMonster?: (sheet: Sheet) => TokenDragProps
}) {
  const [tokens, setTokens] = useState<LibraryToken[]>()
  const [portraits, setPortraits] = useState<Record<string, string>>({})
  const [filter, setFilter] = useState('')
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  async function load() {
    try { setTokens(await api<LibraryToken[]>('/api/files/tokens')) } catch (problem) { setError((problem as Error).message) }
  }
  useEffect(() => { void load() }, [])
  async function upload(files: File[]) {
    setError('')
    let done = 0
    for (const file of files) {
      setProgress('กำลังอัปโหลด ' + (done + 1) + '/' + files.length)
      try {
        await api('/api/files/tokens', { method: 'POST', body: file, headers: { 'Content-Type': file.type, 'X-File-Name': encodeURIComponent(file.name) } })
        done++
      } catch (problem) { setError(file.name + ': ' + (problem as Error).message); break }
    }
    setProgress(done ? 'อัปโหลดแล้ว ' + done + ' รูป' : '')
    await load()
  }
  // Drags start synchronously, so each picture is turned into a portrait when the pointer reaches it.
  function warm(token: LibraryToken) {
    if (portraits[token.id]) return
    void tokenPortrait(token.id).then(portrait => setPortraits(current => ({ ...current, [token.id]: portrait }))).catch(() => {})
  }
  const sheetFor = (token: LibraryToken): Sheet => ({ ...blankSheet('monster'), name: token.name || 'มอนสเตอร์', portrait: portraits[token.id] })
  const words = filter.trim().toLowerCase()
  const shown = (tokens ?? []).filter(token => !words || token.name.toLowerCase().includes(words))
  return <div className="token-library" aria-label="คลัง Token">
    <label className="button file token-upload"><ImagePlus size={15} aria-hidden="true" /> อัปโหลดรูป Token (เลือกได้หลายรูป)
      <input type="file" multiple accept="image/png,image/jpeg,image/webp" aria-label="อัปโหลดรูป Token" onChange={event => {
        const files = [...event.currentTarget.files ?? []]
        event.currentTarget.value = ''
        if (files.length) void upload(files)
      }} /></label>
    <small className="muted">{tokens ? tokens.length + '/' + storageLimits.tokens + ' รูป · ' + sizeText(tokens.reduce((sum, token) => sum + token.bytes, 0)) : ''} · ย่อเหลือไม่เกิน 512 px</small>
    {progress && <p role="status" className="feedback">{progress}</p>}
    {error && <p role="alert" className="feedback">{error} <StorageLink message={error} /></p>}
    <label>ค้นหา Token<input value={filter} onChange={event => setFilter(event.target.value)} /></label>
    {tokens && !tokens.length && <p className="muted">ยังไม่มีรูปในคลัง · อัปโหลดได้ทีละหลายรูป แล้วลากลงกระดาน</p>}
    <ul className="token-grid">{shown.map(token => <li key={token.id} onPointerEnter={() => warm(token)} onFocus={() => warm(token)}>
      <figure {...(dragMonster && portraits[token.id] ? dragMonster(sheetFor(token)) : {})}>
        <img src={tokenImage(token.id)} alt="" loading="lazy" />
        <figcaption>{token.name || 'ไม่มีชื่อ'}</figcaption>
      </figure>
      <div className="inline">
        {placeMonster && <button type="button" className="primary" onClick={async () => {
          try { placeMonster({ ...sheetFor(token), portrait: portraits[token.id] ?? await tokenPortrait(token.id) }) } catch (problem) { setError((problem as Error).message) }
        }}>วางในฉาก</button>}
        <button type="button" className="sheet-icon" aria-label={'ลบ ' + (token.name || 'Token')} onClick={async () => {
          if (!window.confirm('ลบรูป ' + (token.name || 'นี้') + ' จากคลัง? Token ที่วางไปแล้วยังอยู่')) return
          await api('/api/files/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [token.id] }) })
          await load()
        }}><Trash2 size={14} aria-hidden="true" /></button>
      </div>
    </li>)}</ul>
  </div>
}
