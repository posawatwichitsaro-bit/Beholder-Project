import { useEffect, useState } from 'react'
import { NotebookPen, ScrollText } from 'lucide-react'
import type { Actor, InventoryItem, Snapshot } from '../../../shared/model.ts'
import { noteLimit } from '../../../shared/model.ts'
import { Button, Dialog, EmptyState } from '../../ui/index.ts'
import type { Send } from '../../state/useCommand.ts'
import { useRoomStore } from '../../state/roomStore.ts'
import './documents.css'

/**
 * เอกสาร (0.19): the notes a seat can read. A note is an inventory item with a
 * `note` text (a letter, a diary page, a clue): players see the notes their own
 * characters carry and can write new ones; the DM sees every character's.
 */
export type NoteRef = { actorId: string; itemId: string }

/** Ask the table to open a note (the inventory's "อ่าน" uses this; Table listens). */
export function openNote(ref: NoteRef) {
  window.dispatchEvent(new CustomEvent<NoteRef>('beholder:open-note', { detail: ref }))
}
export function useOpenNoteRequests(open: (ref: NoteRef) => void) {
  useEffect(() => {
    const listen = (event: Event) => open((event as CustomEvent<NoteRef>).detail)
    window.addEventListener('beholder:open-note', listen)
    return () => window.removeEventListener('beholder:open-note', listen)
  }, [open])
}

const isNote = (item: InventoryItem) => item.note !== undefined
/** Characters whose notes this seat may read and write: the DM's all, a player's own. */
function writers(room: Snapshot) {
  const dm = room.me.role === 'dm'
  return room.actors.filter(actor => dm ? actor.kind === 'pc' || actor.inventory?.some(isNote) : actor.ownerId === room.me.id)
}

export function DocumentsPanel({ room, send, open }: { room: Snapshot; send: Send; open: (ref: NoteRef) => void }) {
  const dm = room.me.role === 'dm'
  const owners = writers(room)
  const withNotes = owners.filter(actor => actor.inventory?.some(isNote))
  const [writer, setWriter] = useState(owners[0]?.id ?? '')
  async function write() {
    const actor = owners.find(item => item.id === writer) ?? owners[0]
    if (!actor) return
    const before = new Set((actor.inventory ?? []).map(item => item.id))
    if (!await send({ type: 'inventoryAdd', actorId: actor.id, item: { name: 'โน้ตใหม่', description: '', note: '' } })) return
    // The new note is the one this character did not have before; open it to write.
    const fresh = await waitForNew(actor.id, before)
    if (fresh) open({ actorId: actor.id, itemId: fresh })
  }
  return <div className="documents">
    <div className="section-head"><h2>เอกสาร</h2></div>
    {owners.length > 0 && <div className="documents-new">
      {owners.length > 1 && <select aria-label="เขียนโน้ตให้" value={writer} onChange={event => setWriter(event.target.value)}>
        {owners.map(actor => <option key={actor.id} value={actor.id}>{actor.name}</option>)}</select>}
      <button onClick={() => void write()}><NotebookPen size={15} aria-hidden="true" /> เขียนโน้ต</button>
    </div>}
    {!withNotes.length ? <EmptyState title="ยังไม่มีโน้ต"
      hint={dm ? 'มอบจดหมายหรือเบาะแสให้ตัวละคร (เขียนโน้ตแล้วเลือกตัวละคร) ผู้เล่นจะเปิดอ่านได้ที่นี่' : 'จดหมาย เบาะแส และบันทึกในกระเป๋าตัวละครจะอยู่ที่นี่ เขียนโน้ตเองก็ได้'} />
      : withNotes.map(actor => <section key={actor.id} className="documents-owner" aria-label={'โน้ตของ ' + actor.name}>
        <h3>{actor.name}</h3>
        <ul>{actor.inventory!.filter(isNote).map(item => <li key={item.id}>
          <button className="documents-note" aria-label={'อ่าน ' + item.name} onClick={() => open({ actorId: actor.id, itemId: item.id })}>
            <ScrollText size={16} aria-hidden="true" /><span><b>{item.name}</b><small>{item.note ? item.note.slice(0, 60) + (item.note.length > 60 ? '…' : '') : 'ยังไม่มีข้อความ'}</small></span>
          </button></li>)}</ul>
      </section>)}
  </div>
}

/** Wait (briefly) for the room snapshot to show a new item on `actorId`. */
async function waitForNew(actorId: string, before: Set<string>) {
  for (let tries = 0; tries < 30; tries++) {
    const actor = useRoomStore.getState().room?.actors.find(item => item.id === actorId)
    const fresh = actor?.inventory?.find(item => !before.has(item.id) && isNote(item))
    if (fresh) return fresh.id
    await new Promise(done => setTimeout(done, 100))
  }
  return undefined
}

/** One note opened: read it; whoever controls the character (or the DM) can rewrite it. */
export function NoteReader({ room, note, send, close }: { room: Snapshot; note: NoteRef; send: Send; close: () => void }) {
  const actor: Actor | undefined = room.actors.find(item => item.id === note.actorId)
  const item = actor?.inventory?.find(entry => entry.id === note.itemId)
  const canWrite = Boolean(actor && (room.me.role === 'dm' || actor.ownerId === room.me.id))
  const [editing, setEditing] = useState(item?.note === '')
  const [title, setTitle] = useState(item?.name ?? '')
  const [body, setBody] = useState(item?.note ?? '')
  if (!actor || !item || item.note === undefined) return null
  async function save() {
    if (await send({ type: 'noteEdit', actorId: actor!.id, itemId: item!.id, name: title.trim() || 'โน้ต', note: body.trim() })) setEditing(false)
  }
  return <Dialog title={editing ? 'เขียนโน้ต' : item.name} onClose={close} footer={editing ? <>
    <Button onClick={() => { setEditing(false); setTitle(item.name); setBody(item.note ?? '') }}>ยกเลิก</Button>
    <Button variant="primary" className="primary" onClick={() => void save()}>บันทึกโน้ต</Button>
  </> : canWrite ? <Button onClick={() => setEditing(true)}>แก้โน้ต</Button> : undefined}>
    {editing ? <div className="note-form">
      <label>หัวข้อ<input value={title} maxLength={120} onChange={event => setTitle(event.target.value)} /></label>
      <label>ข้อความ<textarea value={body} rows={10} maxLength={noteLimit} onChange={event => setBody(event.target.value)} /></label>
    </div> : <article className="note-paper">
      <small>ในกระเป๋าของ {actor.name}</small>
      {item.image && <img src={item.image} alt="" />}
      {item.note ? <p>{item.note}</p> : <p className="muted">ยังไม่มีข้อความ</p>}
    </article>}
  </Dialog>
}
