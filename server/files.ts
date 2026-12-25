import { randomUUID } from 'node:crypto'
import { readFile, stat, statfs, unlink, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Router } from 'express'
import type { Request } from 'express'
import express from 'express'
import sharp from 'sharp'
import type { MapGrid, Member, Room } from '../shared/model.ts'
import { fileKinds, imageScales, quotaFullText, storageLimits } from '../shared/storage.ts'
import type { FileKind, LibraryMap, StorageReport } from '../shared/storage.ts'
import { Invalid } from './rules.ts'
import { Conflict, Forbidden } from './commands.ts'
import { number, record } from './commandKit.ts'
import type { Database, Query } from './store.ts'
import { accountCookie, activeProfile } from './profiles.ts'

/**
 * Uploaded files (0.20): every picture and song is a row in `stored_files` with
 * the person who uploaded it, so each person has a quota (5 GB with an account,
 * 200 MB as a guest) and a page to see and clear what they use. Pictures are
 * re-encoded as WebP at 100/75/50/25 % of their size. Uploads stop for everyone
 * when the computer has less than 3 GB free.
 */
export const ownerKey = (member: Pick<Member, 'id'> & { profileId?: string }) => member.profileId ?? 'guest:' + member.id
const quotaOf = (owner: string) => owner.startsWith('guest:') ? storageLimits.guest : storageLimits.account

export async function usedBy(query: Query, owner: string) {
  const { rows } = await query<{ total: string | null }>('SELECT sum(bytes)::text AS total FROM stored_files WHERE owner_key = $1', [owner])
  return Number(rows[0]?.total ?? 0)
}
export async function diskFree(directory: string) {
  const info = await statfs(directory)
  return Number(info.bavail) * Number(info.bsize)
}

/** Refuse an upload that would pass the person's quota or leave the computer under the disk floor. */
export async function checkSpace(query: Query, directory: string, owner: string, bytes: number) {
  if (await diskFree(directory) - bytes < storageLimits.diskFloor) throw new Invalid('พื้นที่ดิสก์ของเครื่องที่รันโต๊ะใกล้เต็ม ตอนนี้อัปโหลดไม่ได้ · แจ้ง DM')
  const used = await usedBy(query, owner)
  const quota = quotaOf(owner)
  if (used + bytes > quota) {
    throw new Invalid(quotaFullText + ' (ใช้ ' + gb(used) + ' จาก ' + gb(quota) + ') · ลบหรือบีบอัดไฟล์ที่หน้า "พื้นที่ของฉัน"')
  }
}
/** The file name a browser sent (percent-encoded in a header); one that cannot be decoded is the sender's mistake, not a server error. */
export function uploadName(req: Request, fallback = '') {
  try { return decodeURIComponent(String(req.headers['x-file-name'] ?? fallback)) } catch { throw new Invalid('ชื่อไฟล์ไม่ถูกต้อง') }
}
const gb = (bytes: number) => bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(2) + ' GB' : Math.round(bytes / 1024 ** 2) + ' MB'

/** A picture as WebP at `scale` % of its width and height (never above `maxEdge` pixels on its long side). */
export async function encodeImage(bytes: Buffer, scale = 100, maxEdge?: number) {
  if (!imageScales.includes(scale as typeof imageScales[number])) throw new Invalid('เลือกความละเอียด 100, 75, 50 หรือ 25%')
  // Tolerant decoding: a picture with a small flaw still loads; one that cannot be read at all is the uploader's error, not the server's.
  const image = sharp(bytes, { limitInputPixels: 16384 * 16384, failOn: 'none' }).rotate()
  const meta = await image.metadata().catch(() => { throw new Invalid('อ่านภาพไม่ได้ ลองไฟล์ PNG, JPEG หรือ WebP อื่น') })
  if (!meta.width || !meta.height) throw new Invalid('อ่านภาพไม่ได้')
  let width = Math.max(1, Math.round(meta.width * scale / 100))
  let height = Math.max(1, Math.round(meta.height * scale / 100))
  if (maxEdge && Math.max(width, height) > maxEdge) {
    const shrink = maxEdge / Math.max(width, height)
    width = Math.max(1, Math.round(width * shrink))
    height = Math.max(1, Math.round(height * shrink))
  }
  // WebP holds at most 16383 px a side.
  if (Math.max(width, height) > 16383) throw new Invalid('ภาพใหญ่เกิน 16383 px ลองเลือกความละเอียดที่ต่ำลง')
  const out = await image.resize(width, height, { fit: 'fill' }).webp({ quality: 90 }).toBuffer().catch(() => { throw new Invalid('อ่านภาพไม่ได้ ลองไฟล์ PNG, JPEG หรือ WebP อื่น') })
  return { bytes: out, mime: 'image/webp', width, height }
}

/** Write a new file and its row (inside the caller's transaction). The caller removes the file if the transaction fails. */
export async function saveFile(query: Query, directory: string, file: { owner: string; kind: FileKind; roomId?: string; name?: string; bytes: Buffer; mime: string; grid?: MapGrid }) {
  await checkSpace(query, directory, file.owner, file.bytes.length)
  const id = randomUUID()
  await writeFile(resolve(directory, id), file.bytes, { flag: 'wx' })
  await query('INSERT INTO stored_files (id, owner_key, kind, mime, bytes, room_id, name, grid) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
    [id, file.owner, file.kind, file.mime, file.bytes.length, file.roomId ?? null, (file.name ?? '').slice(0, 120), file.grid ? JSON.stringify(file.grid) : null])
  return { id, mime: file.mime, remove: () => unlink(resolve(directory, id)).catch(() => {}) }
}

/**
 * The map library: pictures of kind 'mapLibrary', kept with the account and in no room, each with the grid it was
 * lined up to (`grid`, null until then). A scene made from one gets its own copy of the file, so deleting or
 * compressing either never touches the other.
 */
export async function libraryMap(query: Query, directory: string, owner: string, id: string) {
  const { rows } = await query<Row>("SELECT * FROM stored_files WHERE id = $1 AND owner_key = $2 AND kind = 'mapLibrary'", [id, owner])
  const bytes = rows[0] && await readFile(resolve(directory, rows[0].id)).catch(() => undefined)
  if (!bytes) throw new Invalid('ไม่พบแผนที่นี้ในคลังของคุณ')
  return { name: rows[0].name, mime: rows[0].mime, grid: rows[0].grid ?? undefined, bytes }
}
/** Keep a scene's map. The same picture again only updates its grid (no `remove`: nothing was written). */
export async function keepMap(query: Query, directory: string, owner: string, map: { name: string; mime: string; bytes: Buffer; grid?: MapGrid }): Promise<{ id: string; remove?: () => Promise<void> }> {
  const { rows } = await query<Row>("SELECT * FROM stored_files WHERE owner_key = $1 AND kind = 'mapLibrary' AND bytes = $2", [owner, map.bytes.length])
  for (const row of rows) {
    if (!(await readFile(resolve(directory, row.id)).catch(() => undefined))?.equals(map.bytes)) continue
    if (map.grid) await query('UPDATE stored_files SET grid = $1 WHERE id = $2', [JSON.stringify(map.grid), row.id])
    return { id: row.id }
  }
  return saveFile(query, directory, { owner, kind: 'mapLibrary', ...map })
}
/** The grid of a map made smaller by `scale` %; unset when its squares are no longer whole pixels, so it is lined up again. */
function scaledGrid(grid: MapGrid, scale: number): MapGrid | undefined {
  const cell = grid.cell * scale / 100
  return Number.isInteger(cell) && cell >= 12 ? { cell, originX: Math.round(grid.originX * scale / 100), originY: Math.round(grid.originY * scale / 100) } : undefined
}

/** Every file a room points to, with its kind (scene maps, Cutscene pictures and slides, world maps, songs). */
export function roomFiles(room: Room) {
  const found: { id: string; kind: FileKind; name: string }[] = []
  for (const scene of room.scenes) if (scene.map) found.push({ id: scene.map.id, kind: 'map', name: scene.name })
  for (const handout of room.handouts ?? []) {
    if (handout.image) found.push({ id: handout.image.id, kind: 'handout', name: handout.title })
    for (const [index, slide] of (handout.slides ?? []).entries()) found.push({ id: slide.id, kind: 'slide', name: handout.title + ' · ' + (index + 1) })
  }
  for (const map of room.worldMaps ?? []) if (map.image) found.push({ id: map.image.id, kind: 'world', name: map.name })
  for (const track of room.music?.tracks ?? []) found.push({ id: track.id, kind: 'music', name: track.name })
  return found
}

/**
 * Whether an undo or redo step of the room can bring this file back. Steps hold whole old values (a scene, a handout,
 * a world map), so any mention of the id counts, whatever kind of file it is.
 */
export function historyFiles(room: Room) {
  const steps = JSON.stringify([room.undoSteps, room.redoSteps])
  return (id: string) => steps.includes(id)
}

/**
 * Files stored before 0.20 have no row: give each one to the room's first DM (or the first member) so it counts
 * somewhere and shows on that person's storage page. Safe to run on every start.
 */
export async function adoptStoredFiles(database: Database, directory: string) {
  const { rows } = await database.query<{ id: string; state: Room }>('SELECT id, state FROM rooms')
  const known = new Set((await database.query<{ id: string }>('SELECT id FROM stored_files')).rows.map(row => row.id))
  for (const { id: roomId, state } of rows) {
    const owner = state.members.find(member => member.role === 'dm') ?? state.members[0]
    if (!owner) continue
    for (const file of roomFiles(state)) {
      if (known.has(file.id)) continue
      const size = await stat(resolve(directory, file.id)).then(info => info.size, () => undefined)
      if (size === undefined) continue
      known.add(file.id)
      await database.query('INSERT INTO stored_files (id, owner_key, kind, mime, bytes, room_id, name) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING',
        [file.id, ownerKey(owner), file.kind, mimeIn(state, file.id), size, roomId, file.name.slice(0, 120)])
    }
  }
}
function mimeIn(room: Room, id: string) {
  const match = new RegExp('"id":"' + id + '","mime":"([^"]+)"').exec(JSON.stringify(room)) ?? new RegExp('"mime":"([^"]+)","id":"' + id + '"').exec(JSON.stringify(room))
  return match?.[1] ?? 'application/octet-stream'
}

type Row = { id: string; kind: FileKind; mime: string; bytes: string; room_id: string | null; name: string; created_at: Date; grid: MapGrid | null }

/**
 * /api/files: "พื้นที่ของฉัน" for a signed-in account, and the personal Token library.
 * `rewrite` swaps a file id inside a room (re-compressing makes a new file) and tells the table.
 */
export function fileRoutes(database: Database, directory: string, rewrite: (roomId: string, from: string, to: string) => Promise<void>) {
  const router = Router()
  async function owner(cookie?: string) {
    const account = await activeProfile(database.query, accountCookie, cookie)
    if (!account) throw new Forbidden('กรุณาเข้าสู่ระบบก่อน')
    return account.id
  }
  async function owned(id: string, me: string) {
    const { rows } = await database.query<Row>('SELECT * FROM stored_files WHERE id = $1 AND owner_key = $2', [id, me])
    if (!rows[0]) throw new Invalid('ไม่พบไฟล์นี้ในพื้นที่ของคุณ')
    return rows[0]
  }
  const ids = (value: unknown) => {
    if (!Array.isArray(value) || !value.length || value.length > 500 || value.some(id => typeof id !== 'string')) throw new Invalid('เลือกไฟล์ 1–500 ไฟล์')
    return [...new Set(value as string[])]
  }

  router.get('/', async (req, res) => {
    const me = await owner(req.headers.cookie)
    const { rows } = await database.query<Row>('SELECT * FROM stored_files WHERE owner_key = $1 ORDER BY bytes DESC', [me])
    const roomIds = [...new Set(rows.flatMap(row => row.room_id ? [row.room_id] : []))]
    const rooms = roomIds.length ? (await database.query<{ id: string; state: Room }>('SELECT id, state FROM rooms WHERE id::text = ANY($1::text[])', [roomIds])).rows : []
    const used = new Map(rooms.map(room => [room.id, new Set(roomFiles(room.state).map(file => file.id))]))
    const history = new Map(rooms.map(room => [room.id, historyFiles(room.state)]))
    const names = new Map(rooms.map(room => [room.id, room.state.name]))
    const report: StorageReport = {
      used: rows.reduce((sum, row) => sum + Number(row.bytes), 0), quota: quotaOf(me), diskFree: await diskFree(directory), diskFloor: storageLimits.diskFloor,
      files: rows.map(row => {
        const undoable = Boolean(row.room_id && history.get(row.room_id)?.(row.id))
        return {
          id: row.id, kind: row.kind, mime: row.mime, bytes: Number(row.bytes), name: row.name, createdAt: new Date(row.created_at).toISOString(),
          roomId: row.room_id ?? undefined, roomName: row.room_id ? names.get(row.room_id) : undefined,
          // A file of no room is kept with the account (the Token library, and kinds a newer version may add).
          inUse: !row.room_id || undoable || Boolean(used.get(row.room_id)?.has(row.id)), ...(undoable ? { undoable } : {})
        }
      })
    }
    res.json(report)
  })
  router.post('/delete', async (req, res) => {
    const me = await owner(req.headers.cookie)
    const chosen = ids(req.body?.ids)
    // All or none, with their rooms locked: no command can add an undo step between the check and the delete.
    const freed = await database.transaction(async query => {
      const { rows } = await query<Row>('SELECT * FROM stored_files WHERE id = ANY($1::text[]) AND owner_key = $2', [chosen, me])
      if (rows.length !== chosen.length) throw new Invalid('ไม่พบไฟล์นี้ในพื้นที่ของคุณ')
      const roomIds = [...new Set(rows.flatMap(row => row.room_id ? [row.room_id] : []))]
      const rooms = roomIds.length ? (await query<{ id: string; state: Room }>('SELECT id, state FROM rooms WHERE id::text = ANY($1::text[]) ORDER BY id FOR UPDATE', [roomIds])).rows : []
      for (const { id, state } of rooms) {
        const kept = historyFiles(state)
        const held = rows.filter(row => row.room_id === id && kept(row.id)).length
        if (held) throw new Conflict('ยังไม่ได้ลบ: ' + held + ' ไฟล์ในห้อง "' + state.name + '" ยังเรียกคืนด้วย Ctrl+Z ได้ · เปิดฉากอื่นให้ผู้เล่นในห้องนั้นก่อน หรือไม่เลือกไฟล์เหล่านี้')
      }
      await query('DELETE FROM stored_files WHERE id = ANY($1::text[])', [chosen])
      return rows.reduce((sum, row) => sum + Number(row.bytes), 0)
    })
    for (const id of chosen) await unlink(resolve(directory, id)).catch(() => {})
    res.json({ freed })
  })
  // Re-encode pictures smaller: a new file replaces the old one in its room (cached copies of the old id stay valid).
  router.post('/compress', async (req, res) => {
    const me = await owner(req.headers.cookie)
    const scale = Number(req.body?.scale)
    if (![75, 50, 25].includes(scale)) throw new Invalid('เลือกลดเหลือ 75, 50 หรือ 25%')
    let freed = 0
    for (const id of ids(req.body?.ids)) {
      const row = await owned(id, me)
      if (!row.mime.startsWith('image/')) continue
      const image = await encodeImage(await readFile(resolve(directory, id)), scale, row.kind === 'token' ? 512 : undefined)
      if (image.bytes.length >= Number(row.bytes)) continue
      const next = randomUUID()
      await writeFile(resolve(directory, next), image.bytes, { flag: 'wx' })
      try {
        const grid = row.grid && scaledGrid(row.grid, scale)
        await database.query('UPDATE stored_files SET id = $1, mime = $2, bytes = $3, grid = $4 WHERE id = $5', [next, image.mime, image.bytes.length, grid ? JSON.stringify(grid) : null, id])
        if (row.room_id) await rewrite(row.room_id, id, next)
      } catch (error) {
        await unlink(resolve(directory, next)).catch(() => {})
        throw error
      }
      await unlink(resolve(directory, id)).catch(() => {})
      freed += Number(row.bytes) - image.bytes.length
    }
    res.json({ freed })
  })

  // The Token library: pictures kept with the account, at most 512 px, used across rooms.
  router.get('/tokens', async (req, res) => {
    const me = await owner(req.headers.cookie)
    const { rows } = await database.query<Row>("SELECT * FROM stored_files WHERE owner_key = $1 AND kind = 'token' ORDER BY created_at DESC", [me])
    res.json(rows.map(row => ({ id: row.id, name: row.name, bytes: Number(row.bytes) })))
  })
  router.post('/tokens', express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: '5mb' }), async (req, res) => {
    const me = await owner(req.headers.cookie)
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Invalid('ใช้ไฟล์ PNG, JPEG หรือ WebP ไม่เกิน 5 MB')
    const { rows } = await database.query<{ count: string }>("SELECT count(*)::text AS count FROM stored_files WHERE owner_key = $1 AND kind = 'token'", [me])
    if (Number(rows[0].count) >= storageLimits.tokens) throw new Invalid('คลัง Token เก็บได้ ' + storageLimits.tokens + ' รูป')
    const image = await encodeImage(req.body, 100, 512)
    const name = uploadName(req).replace(/\.[a-z0-9]+$/i, '')
    const file = await database.transaction(query => saveFile(query, directory, { owner: me, kind: 'token', name, ...image }))
    res.status(201).json({ id: file.id, name, bytes: image.bytes.length })
  })
  router.get('/tokens/:id', async (req, res) => {
    const me = await owner(req.headers.cookie)
    const row = await owned(req.params.id, me)
    if (row.kind !== 'token') throw new Forbidden('ไม่ใช่รูปในคลัง Token')
    res.type(row.mime).set('Cache-Control', 'private, max-age=86400').sendFile(row.id, { root: directory })
  })

  // The map library: one collection for every table of the account. Making a scene from one is in app.ts.
  router.get('/maps', async (req, res) => {
    const me = await owner(req.headers.cookie)
    const { rows } = await database.query<Row>("SELECT * FROM stored_files WHERE owner_key = $1 AND kind = 'mapLibrary' ORDER BY lower(name), id", [me])
    res.json(rows.map((row): LibraryMap => ({ id: row.id, name: row.name, bytes: Number(row.bytes), grid: row.grid ?? undefined })))
  })
  router.post('/maps', express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: '15mb' }), async (req, res) => {
    const me = await owner(req.headers.cookie)
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Invalid('ใช้ไฟล์ PNG, JPEG หรือ WebP ไม่เกิน 15 MB')
    const image = await encodeImage(req.body, req.query.scale === undefined ? 100 : Number(req.query.scale))
    const name = uploadName(req).replace(/\.[a-z0-9]+$/i, '')
    const file = await database.transaction(query => saveFile(query, directory, { owner: me, kind: 'mapLibrary', name, bytes: image.bytes, mime: image.mime }))
    res.status(201).json({ id: file.id })
  })
  router.put('/maps/:id/grid', async (req, res) => {
    const me = await owner(req.headers.cookie)
    const row = await owned(req.params.id, me)
    if (row.kind !== 'mapLibrary') throw new Forbidden('ไม่ใช่แผนที่ในคลัง')
    const { cell, originX, originY } = record(req.body)
    const grid: MapGrid = { cell: number(cell, 12, 300), originX: number(originX, -4000, 4000), originY: number(originY, -4000, 4000) }
    await database.query('UPDATE stored_files SET grid = $1 WHERE id = $2', [JSON.stringify(grid), row.id])
    res.status(204).end()
  })
  router.get('/maps/:id', async (req, res) => {
    const me = await owner(req.headers.cookie)
    const row = await owned(req.params.id, me)
    if (row.kind !== 'mapLibrary') throw new Forbidden('ไม่ใช่แผนที่ในคลัง')
    res.type(row.mime).set('Cache-Control', 'private, max-age=86400').sendFile(row.id, { root: directory })
  })
  return router
}

export { fileKinds }
