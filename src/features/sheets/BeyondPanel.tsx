import { useEffect, useRef, useState } from 'react'
import type { DragEvent } from 'react'
import { ExternalLink, FileUp, Link2 } from 'lucide-react'
import type { Actor } from '../../../shared/model.ts'
import { beyondLink, chooseBeyond, planBeyondUpdate, showBeyondValue } from '../../../shared/beyondUpdate.ts'
import type { BeyondChoice, BeyondKey, BeyondRead } from '../../../shared/beyondUpdate.ts'
import type { Send } from '../../state/useCommand.ts'
import { useRoomStore } from '../../state/roomStore.ts'
import { Button, Dialog } from '../../ui/index.ts'

/**
 * D&D Beyond on a character in play: a link to its page, and an update from the PDF its player exports there.
 * Beholder never loads anything from D&D Beyond: the link only opens a tab, and the PDF is the player's own file.
 */
export function BeyondPanel({ actor, mayLink, send }: { actor: Actor; mayLink: boolean; send: Send }) {
  const [editing, setEditing] = useState(false)
  const [updating, setUpdating] = useState(false)
  const [text, setText] = useState('')
  const [problem, setProblem] = useState('')
  async function save(url: string) {
    if (await send({ type: 'beyondLink', actorId: actor.id, url })) setEditing(false)
    else setProblem(useRoomStore.getState().error)
  }
  return <section className="beyond-panel" aria-label="D&D Beyond">
    <div className="beyond-actions">
      {actor.beyondUrl && <a className="beyond-open" href={actor.beyondUrl} target="_blank" rel="noopener noreferrer"><ExternalLink size={15} aria-hidden="true" />เปิดใน D&amp;D Beyond</a>}
      <button type="button" onClick={() => setUpdating(true)}><FileUp size={15} aria-hidden="true" />อัปเดตจาก PDF</button>
      {mayLink && !editing && <button type="button" className={actor.beyondUrl ? 'sheet-icon' : undefined} title={actor.beyondUrl ? 'แก้ลิงก์ D&D Beyond' : undefined}
        aria-label={actor.beyondUrl ? 'แก้ลิงก์ D&D Beyond' : undefined} onClick={() => { setText(actor.beyondUrl ?? ''); setProblem(''); setEditing(true) }}>
        <Link2 size={15} aria-hidden="true" />{!actor.beyondUrl && 'ใส่ลิงก์ D&D Beyond'}</button>}
    </div>
    {actor.beyondUrl && !editing && <p className="sheet-note">กด Manage → Export to PDF แล้วอัปเดตที่นี่</p>}
    {editing && <form className="beyond-link-form" onSubmit={event => {
      event.preventDefault()
      const url = beyondLink(text)
      if (url) void save(url)
      else setProblem('ใช้ลิงก์หน้าตัวละคร เช่น https://www.dndbeyond.com/characters/12345')
    }}>
      <label>ลิงก์ตัวละครใน D&amp;D Beyond<input autoFocus inputMode="url" autoComplete="off" value={text} placeholder="https://www.dndbeyond.com/characters/12345"
        onChange={event => { setText(event.target.value); setProblem('') }} /></label>
      {problem && <p role="alert">{problem}</p>}
      <div className="beyond-actions">
        <button className="primary">บันทึกลิงก์</button>
        {actor.beyondUrl && <button type="button" onClick={() => void save('')}>ลบลิงก์</button>}
        <button type="button" onClick={() => setEditing(false)}>ยกเลิก</button>
      </div>
    </form>}
    {updating && <BeyondUpdateDialog actor={actor} send={send} close={() => setUpdating(false)} />}
  </section>
}

const groups: [string, (key: BeyondKey) => boolean][] = [
  ['ค่าหลัก', key => !key.includes(':')], ['ค่าพลัง', key => key.startsWith('ability:')], ['ช่องเวท', key => key.startsWith('slot:')],
  ['Saving throws', key => key.startsWith('save:')], ['ทักษะ', key => key.startsWith('skill:')]
]

function BeyondUpdateDialog({ actor, send, close }: { actor: Actor; send: Send; close: () => void }) {
  // The PDF, and the sheet as it was when its preview opened.
  const [preview, setPreview] = useState<{ read: BeyondRead; opened: Actor }>()
  const read = preview?.read
  const latest = useRef(actor)
  latest.current = actor
  const [fileName, setFileName] = useState('')
  const [reading, setReading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState('')
  const [over, setOver] = useState(false)
  // Only what the user set by hand: the rest follows the sheet, which may change while this is open.
  const [choices, setChoices] = useState<Partial<Record<BeyondKey, BeyondChoice>>>({})
  const plan = preview && planBeyondUpdate(actor, preview.read, choices, preview.opened)
  const otherName = read && read.name?.trim().toLowerCase() !== actor.name.trim().toLowerCase()

  // A PDF dropped beside the box must not make the browser leave the table to show it.
  useEffect(() => {
    const stay = (event: globalThis.DragEvent) => event.preventDefault()
    window.addEventListener('dragover', stay)
    window.addEventListener('drop', stay)
    return () => { window.removeEventListener('dragover', stay); window.removeEventListener('drop', stay) }
  }, [])

  async function open(file: File) {
    setReading(true)
    setProblem('')
    setPreview(undefined)
    setChoices({})
    setFileName(file.name)
    try {
      const { readBeyondPdf } = await import('./importBeyondPdf.ts')
      const read = await readBeyondPdf(file)
      setPreview({ read, opened: latest.current })
    } catch (error) { setProblem(error instanceof Error ? error.message : 'อ่าน PDF ไม่สำเร็จ') }
    finally { setReading(false) }
  }
  function drop(event: DragEvent) {
    event.preventDefault()
    setOver(false)
    const file = event.dataTransfer.files[0]
    if (file && !reading && !saving) void open(file)
  }
  async function confirm() {
    if (!plan?.changes.length) return
    setSaving(true)
    setProblem('')
    try {
      if (await send({ type: 'beyondUpdate', actorId: actor.id, changes: plan.changes, ...(plan.lowers ? { lowers: true } : {}) })) {
        useRoomStore.getState().setNotice('อัปเดต ' + actor.name + ' จาก PDF แล้ว ' + plan.changes.length + ' ช่อง · กด Undo ครั้งเดียวเพื่อย้อนทั้งหมด')
        close()
      } else setProblem(useRoomStore.getState().error)
    } finally { setSaving(false) }
  }

  return <Dialog title={'อัปเดตจาก PDF · ' + actor.name} onClose={close} footer={<>
    <Button onClick={close}>ยกเลิก</Button>
    <Button variant="primary" disabled={!plan?.changes.length} pending={saving} onClick={() => void confirm()}>
      {plan?.changes.length ? 'อัปเดต ' + plan.changes.length + ' ช่อง' : 'อัปเดต'}</Button>
  </>}>
    <div className="beyond-update">
      <label className="beyond-drop" data-over={over || undefined} onDragOver={event => { event.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={drop}>
        <span>{read || reading ? 'เลือกไฟล์อื่น' : 'เลือกหรือลาก PDF จาก D&D Beyond มาวาง'}</span>
        <input type="file" aria-label="PDF จาก D&D Beyond" accept="application/pdf,.pdf" disabled={reading || saving}
          onClick={event => { event.currentTarget.value = '' }} onChange={event => { const file = event.currentTarget.files?.[0]; if (file) void open(file) }} />
        <small>{fileName || 'ใน D&D Beyond กด Manage → Export to PDF · ไฟล์ถูกอ่านในเครื่องนี้เท่านั้น'}</small>
      </label>
      {reading && <p role="status">กำลังอ่าน PDF…</p>}
      {problem && <p role="alert">{problem}</p>}
      {read && plan && <>
        {otherName && <p className="beyond-warning" role="alert">{read.name
          ? 'PDF นี้เป็นของ “' + read.name + '” แต่ชีตนี้คือ “' + actor.name + '” ตรวจว่าเลือกไฟล์ถูกตัว'
          : 'อ่านชื่อตัวละครใน PDF ไม่ได้ ตรวจว่าเลือกไฟล์ถูกตัว'}</p>}
        {plan.rows.length ? groups.map(([title, belongs]) => {
          const rows = plan.rows.filter(row => belongs(row.key))
          return rows.length > 0 && <fieldset key={title} className="beyond-rows">
            <legend>{title}</legend>
            {rows.map(row => <label key={row.key} className="beyond-row">
              <input type="checkbox" checked={row.checked} disabled={row.locked || saving} onChange={event => setChoices({ ...choices, [row.key]: chooseBeyond(row, event.target.checked) })} />
              <span className="beyond-name">{row.label}</span>
              <span className="beyond-values"><span>{showBeyondValue(row.from)}</span> → <b>{showBeyondValue(row.to)}</b></span>
              {row.edited !== undefined && <small className="beyond-warning" role="status">มีคนแก้ค่านี้จาก {showBeyondValue(row.edited)} เป็น {showBeyondValue(row.from)} ระหว่างที่เปิดดู ติ๊กใหม่ถ้ายังต้องการค่าจาก PDF</small>}
              {row.warning && <small className="beyond-warning">{row.warning}</small>}
              {row.note && <small>{row.note}</small>}
              {row.result !== undefined && <small>ค่าบนชีตหลังอัปเดตจะเป็น {showBeyondValue(row.result)} ตามค่าพลังหรือเลเวลที่เลือก</small>}
            </label>)}
          </fieldset>
        }) : <p role="status">ค่าใน PDF ที่อ่านได้ตรงกับชีตอยู่แล้ว</p>}
        {plan.hp && <p className="beyond-warning" role="status">HP ปัจจุบันจะลดจาก {plan.hp.from} เป็น {plan.hp.to}</p>}
        {plan.recalculated.length > 0 && <p>เปลี่ยนตามค่าที่เลือก (สูตรของชีต): {plan.recalculated.map(entry => entry.label + ' ' + showBeyondValue(entry.from) + ' → ' + showBeyondValue(entry.to)).join(' · ')}</p>}
        {plan.manual.length > 0 && <p><b>ตรวจเอง</b> (PDF ไม่มีค่าที่ยืนยันได้ จึงไม่อัปเดตให้): {plan.manual.join(' · ')}</p>}
        <p className="beyond-kept">ไม่เปลี่ยนจาก PDF: HP ปัจจุบัน, Temp HP, death saves, condition, ช่องเวทและทรัพยากรที่ใช้ไป, กระเป๋า, เงิน, โน้ต, รูป, รายการเวท, การโจมตี และ Custom Action
          {plan.changes.some(change => change.key === 'classLevel') && ' · เปลี่ยนเลเวลแล้วให้ตรวจ Initiative, Spell attack/DC, การโจมตี, ทรัพยากรคลาส และ Hit Dice เอง'}</p>
      </>}
    </div>
  </Dialog>
}
