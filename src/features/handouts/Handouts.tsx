import { askImageScale } from '../../ui/ImageScale.tsx'
import { useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Clapperboard, Pencil, Presentation, Trash2, X, Earth } from 'lucide-react'
import type { Snapshot } from '../../../shared/model.ts'
import type { Handout } from '../../../shared/handouts.ts'
import { canvaAtPage, canvaEmbed, currentPage, handoutLimits, handoutPages, isCanvaShortLink, pagesKnown } from '../../../shared/handouts.ts'
import { Button, Dialog, EmptyState } from '../../ui/index.ts'
import { api, json } from '../../lib/api.ts'
import { refreshRoom } from '../../state/connection.ts'
import { roomPath, useRoomStore } from '../../state/roomStore.ts'
import { sendCommand } from '../../state/useCommand.ts'
import type { Send } from '../../state/useCommand.ts'
import './handouts.css'

/**
 * Cutscenes (handouts, 0.14; DM-run since 0.19). The DM writes them (text, a
 * picture, slide pictures or a Canva design), previews them, and presents one
 * full screen to every player, turning its slides. Players have no list: they
 * see the presentation, can close it, and can reopen it while it runs.
 */
export const imageUrl = (roomId: string, handout: Handout) => roomPath(roomId) + '/handouts/' + handout.id + '/image?v=' + handout.image!.id
const slideUrl = (roomId: string, handout: Handout, slideId: string) => roomPath(roomId) + '/handouts/' + handout.id + '/slides/' + slideId

/** The DM's list of Cutscenes (the panel is the DM's only). */
export function HandoutsPanel({ room, send, open }: { room: Snapshot; send: Send; open: (handout: Handout) => void }) {
  const [editing, setEditing] = useState<Handout | 'new'>()
  const handouts = [...(room.handouts ?? [])].sort((a, b) => b.at - a.at)
  return <div className="handouts">
    <div className="section-head"><h2>นำเสนอ</h2><button onClick={() => setEditing('new')}>+ Cutscene</button></div>
    <p className="muted handouts-lead">เลือกสิ่งที่จะเปิดเต็มจอให้ผู้เล่นทุกคน: Cutscene หรือแผนที่โลก</p>
    {room.worldMaps?.some(map => map.image) && <section className="present-maps" aria-label="แผนที่โลกที่นำเสนอได้">
      <h3>แผนที่โลก</h3>
      <ul className="handout-list">{room.worldMaps.filter(map => map.image).map(map => <li key={map.id} className={room.presentingMap?.mapId === map.id ? 'presenting' : ''}>
        <span className="handout-open"><Earth size={16} aria-hidden="true" /><span><b>{map.name}</b><small>{map.shared ? 'แชร์แล้ว' : 'ยังไม่แชร์ · นำเสนอแล้วแชร์ให้อัตโนมัติ'}</small></span></span>
        <span className="handout-actions">{room.presentingMap?.mapId === map.id
          ? <button className="primary" onClick={() => void send({ type: 'presentMap', mapId: null })}>หยุดนำเสนอ</button>
          : <button aria-label={'นำเสนอแผนที่ ' + map.name} onClick={() => void send({ type: 'presentMap', mapId: map.id })}><Presentation size={15} aria-hidden="true" /> นำเสนอ</button>}</span>
      </li>)}</ul>
      <h3>Cutscene</h3>
    </section>}
    {!handouts.length && <EmptyState title="ยังไม่มี Cutscene"
      hint="สร้างฉากเล่าเรื่องด้วยข้อความ ภาพ สไลด์ หรืองานจาก Canva แล้วกดนำเสนอให้ผู้เล่นทุกคนดูพร้อมกัน" />}
    <ul className="handout-list">{handouts.map(handout => <li key={handout.id} className={room.presenting?.handoutId === handout.id ? 'presenting' : ''}>
      <button className="handout-open" onClick={() => open(handout)} aria-label={'เปิด ' + handout.title}>
        <Clapperboard size={16} aria-hidden="true" />
        <span><b>{handout.title}</b><small>{[handout.slides?.length && 'สไลด์ ' + handout.slides.length + ' หน้า', handout.image && 'ภาพ',
          handout.canva && 'Canva', handout.text && 'ข้อความ'].filter(Boolean).join(' · ')}</small></span>
      </button>
      <span className="handout-actions">
        {room.presenting?.handoutId === handout.id
          ? <button className="primary" onClick={() => void send({ type: 'present', handoutId: null })}>หยุดนำเสนอ</button>
          : <button title="เปิดเต็มจอให้ผู้เล่นทุกคน" aria-label={'นำเสนอ ' + handout.title} onClick={() => void send({ type: 'present', handoutId: handout.id })}><Presentation size={15} aria-hidden="true" /> นำเสนอ</button>}
        <button aria-label={'แก้ ' + handout.title} onClick={() => setEditing(handout)}><Pencil size={14} aria-hidden="true" /></button>
        <button aria-label={'ลบ ' + handout.title} onClick={() => void send({ type: 'handout', handoutId: handout.id, remove: true })}><Trash2 size={14} aria-hidden="true" /></button>
      </span>
    </li>)}</ul>
    {editing && <HandoutForm room={room} handout={editing === 'new' ? undefined : room.handouts?.find(item => item.id === editing.id) ?? editing}
      close={() => setEditing(undefined)} />}
  </div>
}

/** The DM's form: title, text, a Canva view link, a picture and slide pictures (in order). */
function HandoutForm({ room, handout, close }: { room: Snapshot; handout?: Handout; close: () => void }) {
  const [title, setTitle] = useState(handout?.title ?? '')
  const [text, setText] = useState(handout?.text ?? '')
  const [canva, setCanva] = useState(handout?.canva?.replace('?embed', '') ?? '')
  const [canvaPages, setCanvaPages] = useState(handout?.canvaPages ? String(handout.canvaPages) : '')
  const [file, setFile] = useState<File>()
  const [slides, setSlides] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const short = isCanvaShortLink(canva)
  const checked = canva.trim() && !short ? canvaEmbed(canva) : undefined
  const canvaProblem = checked && 'error' in checked ? checked.error : ''
  const canvaWarning = checked && 'warning' in checked ? checked.warning : undefined
  const room_slides = handout?.slides ?? []
  const tooMany = room_slides.length + slides.length > handoutLimits.slides
  const pageCount = canvaPages.trim() ? Number(canvaPages) : undefined
  const pagesProblem = pageCount !== undefined && !(Number.isInteger(pageCount) && pageCount >= 1 && pageCount <= handoutLimits.canvaPages)
  const ready = title.trim() && !canvaProblem && !pagesProblem && !tooMany && !busy
  /** 0.18: a canva.link short link is followed by the server to the full design link, then checked like any other. */
  async function expand(link: string) {
    try {
      const { url } = await api<{ url: string }>(roomPath(room.id) + '/canva-link', json({ url: link }))
      setCanva(url)
      return url
    } catch (error) { useRoomStore.getState().setError((error as Error).message); return undefined }
  }
  async function submit() {
    let link = canva.trim()
    if (short) {
      const full = await expand(link)
      if (!full || 'error' in canvaEmbed(full)) return
      link = full
    }
    // 0.20: pictures go up at the size picked here (100 % unless lowered).
    const pictures = [...(file ? [file] : []), ...slides]
    const scale = pictures.length ? await askImageScale(pictures) : 100
    if (!scale) return
    setBusy(true)
    let handoutId = handout?.id
    const ok = await sendCommand({
      type: 'handout', ...(handout ? { handoutId: handout.id } : {}), title: title.trim(), text: text.trim(), canva: link,
      canvaPages: link && pageCount !== undefined ? pageCount : null
    }, undefined, receipt => { if (typeof receipt.handoutId === 'string') handoutId = receipt.handoutId })
    if (ok && handoutId) {
      try {
        const base = roomPath(room.id) + '/handouts/' + handoutId
        if (file) await api(base + '/image?scale=' + scale, { method: 'PUT', body: file, headers: { 'Content-Type': file.type } })
        // Slides go up one by one, in the order they were picked (file names sort the pages: 01.png, 02.png…).
        for (const slide of slides) await api(base + '/slides?scale=' + scale, { method: 'POST', body: slide, headers: { 'Content-Type': slide.type } })
        if (file || slides.length) await refreshRoom(room.id)
      } catch (error) { useRoomStore.getState().setError((error as Error).message) }
    }
    setBusy(false)
    if (ok) close()
  }
  return <Dialog title={handout ? 'แก้ Cutscene' : 'Cutscene ใหม่'} onClose={close} footer={<>
    <Button onClick={close}>ยกเลิก</Button>
    <Button variant="primary" className="primary" disabled={!ready} pending={busy} onClick={() => void submit()}>{handout ? 'บันทึก' : 'สร้าง Cutscene'}</Button>
  </>}>
    <form className="handout-form" onSubmit={event => { event.preventDefault(); if (ready) void submit() }}>
      <label>หัวข้อ<input value={title} maxLength={handoutLimits.title} onChange={event => setTitle(event.target.value)} placeholder="เช่น ประตูปราสาทเปิดออก" required /></label>
      <label>ข้อความ<textarea value={text} rows={4} maxLength={handoutLimits.text} onChange={event => setText(event.target.value)} /></label>
      <label>สไลด์ (ภาพหลายหน้า · DM เปลี่ยนหน้าแล้วผู้เล่นตามทันที)
        <input type="file" multiple accept="image/png,image/jpeg,image/webp" aria-label="เพิ่มภาพสไลด์"
          onChange={event => setSlides([...event.target.files ?? []].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })))} />
        <small className={tooMany ? 'field-error' : 'field-hint'}>{tooMany ? 'สไลด์ได้สูงสุด ' + handoutLimits.slides + ' หน้า'
          : slides.length ? 'จะเพิ่ม ' + slides.length + ' หน้า เรียงตามชื่อไฟล์' : 'ใน Canva กด แชร์ → ดาวน์โหลด → PNG (ทุกหน้า) แล้วเลือกไฟล์ทั้งหมดที่นี่'}</small></label>
      {handout && room_slides.length > 0 && <ol className="handout-slides" aria-label="สไลด์ที่มีอยู่">{room_slides.map((slide, index) => <li key={slide.id}>
        <img src={slideUrl(room.id, handout, slide.id)} alt={'หน้า ' + (index + 1)} />
        <span>หน้า {index + 1}</span>
        <button type="button" aria-label={'เลื่อนหน้า ' + (index + 1) + ' ขึ้น'} disabled={index === 0}
          onClick={() => void sendCommand({ type: 'handout', handoutId: handout.id, moveSlide: slide.id, by: -1 })}><ArrowUp size={14} aria-hidden="true" /></button>
        <button type="button" aria-label={'เลื่อนหน้า ' + (index + 1) + ' ลง'} disabled={index === room_slides.length - 1}
          onClick={() => void sendCommand({ type: 'handout', handoutId: handout.id, moveSlide: slide.id, by: 1 })}><ArrowDown size={14} aria-hidden="true" /></button>
        <button type="button" aria-label={'ลบหน้า ' + (index + 1)}
          onClick={() => void sendCommand({ type: 'handout', handoutId: handout.id, removeSlide: slide.id })}><X size={14} aria-hidden="true" /></button>
      </li>)}</ol>}
      <label>ลิงก์ Canva (ไม่บังคับ)<input value={canva} onChange={event => setCanva(event.target.value)} onBlur={() => { if (short) void expand(canva.trim()) }} inputMode="url"
        placeholder="https://www.canva.com/design/…/view" aria-invalid={Boolean(canvaProblem)} />
        <small className={canvaProblem ? 'field-error' : canvaWarning ? 'field-warning' : 'field-hint'}>{canvaProblem || canvaWarning || (short ? 'ลิงก์สั้น canva.link จะถูกแปลงเป็นลิงก์เต็มให้'
          : 'ตอนนำเสนอ DM เปลี่ยนหน้าด้วยปุ่มของ Beholder แล้วผู้เล่นเปลี่ยนตาม (กดเปลี่ยนหน้าใน Canva เองจะไม่ซิงก์)')}</small></label>
      {canva.trim() && <label>จำนวนหน้าใน Canva (ไม่บังคับ)<input value={canvaPages} onChange={event => setCanvaPages(event.target.value)} inputMode="numeric"
        placeholder="เช่น 12" aria-invalid={pagesProblem} />
        <small className={pagesProblem ? 'field-error' : 'field-hint'}>{pagesProblem ? 'ใส่ 1–' + handoutLimits.canvaPages + ' หน้า'
          : 'ใส่ไว้เพื่อให้ปุ่มหน้าถัดไปหยุดที่หน้าสุดท้าย'}</small></label>}
      <label>ภาพ (ไม่บังคับ){handout?.image && !file && <small className="field-hint"> · มีภาพอยู่แล้ว เลือกไฟล์ใหม่เพื่อแทน</small>}
        <input type="file" accept="image/png,image/jpeg,image/webp" aria-label="ภาพประกอบ" onChange={event => setFile(event.target.files?.[0])} /></label>
    </form>
  </Dialog>
}

/**
 * A Cutscene's content. `page` shows one slide (the presentation's page, or the DM's preview page);
 * `locked` stops clicks on the Canva frame (players: the DM runs it).
 */
function CutsceneBody({ room, handout, page, locked, full }: { room: Snapshot; handout: Handout; page: number; locked?: boolean; full?: boolean }) {
  const slide = handout.slides?.[page]
  return <div className={'handout-view' + (full ? ' handout-full' : '')}>
    {slide && <img className="handout-slide" src={slideUrl(room.id, handout, slide.id)} alt={handout.title + ' · หน้า ' + (page + 1)} />}
    {handout.canva && <div className={'handout-canva' + (locked ? ' locked' : '')}>
      <iframe src={canvaAtPage(handout.canva, page)} title={'Canva · ' + handout.title} loading="lazy" allow="fullscreen" tabIndex={locked ? -1 : undefined} /></div>}
    {handout.canva && !locked && <p className="handout-canva-open">ภาพไม่ขึ้น? <a href={handout.canva.replace(/\?embed$/, '')} target="_blank" rel="noopener noreferrer">เปิดใน Canva</a></p>}
    {handout.image && <img className="handout-image" src={imageUrl(room.id, handout)} alt={handout.title} />}
    {handout.text && <p className="handout-text">{handout.text}</p>}
  </div>
}

/** The DM's preview of a Cutscene, with its own page buttons (players are not affected). */
export function HandoutViewer({ room, handout, close }: { room: Snapshot; handout: Handout; close: () => void }) {
  const [page, setPage] = useState(0)
  const pages = handoutPages(handout)
  return <Dialog title={handout.title} size="lg" onClose={close}>
    <CutsceneBody room={room} handout={handout} page={Math.min(page, Math.max(0, pages - 1))} />
    {pages > 1 && <Pager page={page} pages={pages} known={pagesKnown(handout)} turn={setPage} label="ตัวอย่าง" />}
  </Dialog>
}

/** Page buttons; `known` false (a Canva design without a page count) shows only the page number. */
function Pager({ page, pages, known = true, turn, label }: { page: number; pages: number; known?: boolean; turn: (page: number) => void; label: string }) {
  return <div className="cutscene-pager" role="group" aria-label={label}>
    <button aria-label="หน้าก่อน" disabled={page <= 0} onClick={() => turn(page - 1)}><ChevronLeft size={18} aria-hidden="true" /></button>
    <span aria-live="polite">หน้า {page + 1}{known ? '/' + pages : ''}</span>
    <button aria-label="หน้าถัดไป" disabled={page >= pages - 1} onClick={() => turn(page + 1)}><ChevronRight size={18} aria-hidden="true" /></button>
  </div>
}

/**
 * The presentation. Players: full screen on the DM's page, with ปิด; once closed, a button brings it back while it runs.
 * DM: a bar to turn pages (←/→ work too) and stop; what players see is the DM's own preview.
 */
export function CutsceneStage({ room, send }: { room: Snapshot; send: Send }) {
  const dm = room.me.role === 'dm'
  const presenting = room.presenting
  const handout = presenting && room.handouts?.find(item => item.id === presenting.handoutId)
  const [closedAt, setClosedAt] = useState<number>()
  const [watching, setWatching] = useState(false)
  const page = handout ? currentPage(handout, presenting) : 0
  const pages = handout ? handoutPages(handout) : 0
  const known = handout ? pagesKnown(handout) : true
  const turn = (next: number) => { if (handout && presenting && next >= 0 && next < pages) void send({ type: 'present', handoutId: handout.id, page: next }) }
  useEffect(() => {
    if (!dm || !handout || pages < 2) return
    const keys = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement)?.closest('input, textarea, select, [contenteditable=true]')) return
      if (event.key === 'ArrowRight' && event.shiftKey) { event.preventDefault(); turn(page + 1) }
      if (event.key === 'ArrowLeft' && event.shiftKey) { event.preventDefault(); turn(page - 1) }
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  }, [dm, handout?.id, page, pages])
  if (!presenting || !handout) return null
  if (dm) return <div className="cutscene-dm-bar" role="region" aria-label="กำลังนำเสนอ Cutscene">
    <Clapperboard size={16} aria-hidden="true" /><b>กำลังนำเสนอ · {handout.title}</b>
    {pages > 1 && <Pager page={page} pages={pages} known={known} turn={turn} label="หน้าที่ผู้เล่นเห็น" />}
    <button onClick={() => setWatching(true)}>ดูแบบผู้เล่น</button>
    <button className="primary" onClick={() => void send({ type: 'present', handoutId: null })}>หยุดนำเสนอ</button>
    {watching && <div className="handout-present" role="dialog" aria-modal="true" aria-label={'ตัวอย่างที่ผู้เล่นเห็น · ' + handout.title}>
      <header><b>ผู้เล่นเห็นแบบนี้ · {handout.title}</b>{pages > 1 && <Pager page={page} pages={pages} known={known} turn={turn} label="หน้าที่ผู้เล่นเห็น" />}
        <button className="primary" onClick={() => setWatching(false)}>ปิด</button></header>
      <CutsceneBody room={room} handout={handout} page={page} locked full />
    </div>}
  </div>
  if (closedAt === presenting.at) return <button className="cutscene-reopen" onClick={() => setClosedAt(undefined)}>
    <Clapperboard size={16} aria-hidden="true" /> ดู Cutscene ที่ DM กำลังนำเสนอ</button>
  return <div className="handout-present" role="dialog" aria-modal="true" aria-label={'DM กำลังนำเสนอ · ' + handout.title}>
    <header><b>DM กำลังนำเสนอ · {handout.title}</b>{pages > 1 && <span className="cutscene-page">หน้า {page + 1}{known ? '/' + pages : ''}</span>}
      <button className="primary" onClick={() => setClosedAt(presenting.at)}>ปิด</button></header>
    <CutsceneBody room={room} handout={handout} page={page} locked full />
  </div>
}
