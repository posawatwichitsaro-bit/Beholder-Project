import { recordCommand, tableStatus } from './status.ts'
import { sceneForPlayer } from '../shared/layers.ts'
import express from 'express'
import type { Request, Response, NextFunction } from 'express'
import { createServer } from 'node:http'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { WebSocketServer, WebSocket } from 'ws'
import { defaultGrid, landedKept } from '../shared/model.ts'
import { afterCommand, beforeCommand } from './undo.ts'
import type { Member, Room, TableSummary } from '../shared/model.ts'
import { addLog, applyCommand, Conflict, copyBoardSelection, Forbidden, snapshot, text } from './commands.ts'
import type { BoardPiece, Command } from './commands.ts'
import { Invalid } from './rules.ts'
import type { Database, Query } from './store.ts'
import { libraryRoutes } from './library.ts'
import { currentPage, handoutLimits, isCanvaShortLink } from '../shared/handouts.ts'
import { worldMapFor } from '../shared/worldMaps.ts'
import { playerView } from '../shared/vision.ts'
import { maskedMap } from './mapMask.ts'
import { createAuthThrottle } from './authThrottle.ts'
import { accountRoutes } from './account.ts'
import { accountCookie, activeProfile, profileSecret, secureCookie } from './profiles.ts'
import { adoptStoredFiles, encodeImage, fileRoutes, keepMap, libraryMap, ownerKey, saveFile, uploadName } from './files.ts'
import { clientRoutes, sendLargeJson } from './static.ts'
import type { FileKind } from '../shared/storage.ts'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const hash = (secret: string) => createHash('sha256').update(secret).digest('hex')
const cookieName = 'beholder_seat'
const clipboardCookie = 'beholder_board_clipboard'
const secretFrom = (cookie = '') => cookie.split(';').map(value => value.trim()).find(value => value.startsWith(cookieName + '='))?.slice(cookieName.length + 1)

/** MP3 (an ID3 tag or a frame sync) or Ogg by their first bytes, else ''. */
function audioType(bytes: Buffer) {
  if (bytes.toString('ascii', 0, 4) === 'OggS') return 'audio/ogg'
  if (bytes.toString('ascii', 0, 3) === 'ID3' || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return 'audio/mpeg'
  return ''
}
/** PNG, JPEG or WebP by their first bytes, else ''. */
function imageType(bytes: Buffer) {
  return bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? 'image/png'
    : bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) ? 'image/jpeg'
    : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : ''
}

function parsePublicOrigins(raw = process.env.PUBLIC_ORIGIN) {
  // Compose passes an empty string when BEHOLDER_PUBLIC_ORIGIN is unset; treat only unset or '' as local mode.
  // A comma-separated list lets one table answer on several public addresses (e.g. its own domain and a Tailscale link).
  if (raw === undefined || raw === '') return []
  const origins = raw.split(',').map(origin => origin.trim()).filter(Boolean)
  if (!origins.length) {
    throw new Error('PUBLIC_ORIGIN must be HTTPS origins without a trailing slash, separated by commas')
  }
  for (const origin of origins) {
    if (new URL(origin).origin !== origin || !origin.startsWith('https://')) {
      throw new Error('PUBLIC_ORIGIN must be HTTPS origins without a trailing slash, separated by commas')
    }
  }
  return origins
}

export async function createApp(database: Database, assetDirectory: string, dist = 'dist') {
  const publicOrigins = parsePublicOrigins(process.env.PUBLIC_ORIGIN)
  const hasPublicOrigin = publicOrigins.length > 0
  const assets = resolve(assetDirectory)
  await mkdir(assets, { recursive: true })
  await adoptStoredFiles(database, assets)
  const app = express()
  app.disable('x-powered-by')
  const server = createServer(app)
  // Browsers only listen on this socket; anything longer than a ping is refused (the default allows 100 MB a message).
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 })
  const subscribers = new Map<WebSocket, { roomId: string; memberId: string; accountSecret?: string; sessionExpires?: number }>()

  async function roomBy(query: Query, id: string, lock = false) {
    if (!uuid.test(id)) throw new Invalid('รหัสห้องไม่ถูกต้อง')
    const { rows } = await query<{ state: Room }>('SELECT state FROM rooms WHERE id = $1' + (lock ? ' FOR UPDATE' : ''), [id])
    if (!rows[0]) throw new Invalid('ไม่พบห้อง')
    return rows[0].state
  }
  async function roomAccess(query: Query, roomId: string, cookie?: string, touch = false) {
    if (!uuid.test(roomId)) throw new Forbidden('กรุณาเข้าห้องก่อน')
    const account = await activeProfile(query, accountCookie, cookie, false, touch)
    if (account) {
      const { rows } = await query<{ state: Room }>('SELECT state FROM rooms WHERE id = $1', [roomId])
      const seat = rows[0]?.state.members.find(member => member.profileId === account.id)
      if (seat) return { memberId: seat.id, accountSecret: profileSecret(accountCookie, cookie), sessionExpires: new Date(account.sessionExpires).getTime() }
    }
    const secret = secretFrom(cookie)
    if (!secret) throw new Forbidden('กรุณาเข้าห้องก่อน')
    const { rows } = await query<{ member_id: string }>('SELECT member_id FROM sessions WHERE room_id = $1 AND token_hash = $2', [roomId, hash(secret)])
    if (!rows[0]) throw new Forbidden('กรุณาเข้าห้องก่อน')
    return { memberId: rows[0].member_id }
  }
  async function memberId(query: Query, roomId: string, cookie?: string, touch = false) {
    return (await roomAccess(query, roomId, cookie, touch)).memberId
  }
  function memberOf(room: Room, memberId: string) {
    const member = room.members.find(entry => entry.id === memberId)
    if (!member) throw new Forbidden('สิทธิ์เข้าห้องหมดอายุ')
    return member
  }
  async function issue(query: Query, room: Room, member: Member) {
    const secret = randomBytes(32).toString('hex')
    await query('INSERT INTO sessions VALUES ($1,$2,$3)', [hash(secret), room.id, member.id])
    return secret
  }
  function setSeat(req: Request, res: Response, room: Room, secret: string) {
    res.cookie(cookieName, secret, { httpOnly: true, sameSite: 'strict', secure: secureCookie(req, hasPublicOrigin), path: '/api/rooms/' + room.id, maxAge: 90 * 86400000 })
  }
  function send(socket: WebSocket, room: Room, id: string) {
    if (socket.readyState !== WebSocket.OPEN) return
    if (socket.bufferedAmount > 2_000_000) return socket.close(1013)
    socket.send(JSON.stringify(snapshot(room, memberOf(room, id))))
  }
  function publish(room: Room) {
    for (const [socket, seat] of subscribers) {
      if (seat.roomId === room.id && (seat.sessionExpires ?? Infinity) > Date.now()) send(socket, room, seat.memberId)
    }
  }
  async function save(query: Query, room: Room) {
    room.revision++
    await query('UPDATE rooms SET state = $2, updated_at = now() WHERE id = $1', [room.id, JSON.stringify(room)])
  }
  async function renameMembers(query: Query, profileId: string, name: string) {
    const { rows } = await query<{ state: Room }>(
      `SELECT state FROM rooms WHERE state @> jsonb_build_object('members', jsonb_build_array(jsonb_build_object('profileId', $1::text)))
       ORDER BY id FOR UPDATE`, [profileId]
    )
    const changed: Room[] = []
    for (const { state: room } of rows) {
      const member = room.members.find(member => member.profileId === profileId)
      if (member && member.name !== name) {
        member.name = name
        await save(query, room)
        changed.push(room)
      }
    }
    return () => changed.forEach(publish)
  }
  function closeAccountSockets(secret?: string) {
    if (!secret) return
    for (const [socket, seat] of subscribers) {
      if (seat.accountSecret === secret) socket.close(1008)
    }
  }
  const sameOrigin = (origin: string | undefined, host: string | undefined, secure: boolean) =>
    origin === undefined || (hasPublicOrigin ? publicOrigins.includes(origin) : origin === (host && (secure ? 'https://' : 'http://') + host))
  const allowAttempt = createAuthThrottle()

  app.use((_req, res, next) => {
    // No other site may put the table in a frame and trick someone into clicking it.
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Content-Security-Policy': "frame-ancestors 'self'" })
    next()
  })
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'private, no-store')
    const site = req.headers['sec-fetch-site']
    if (site === 'cross-site' || site === 'same-site' || !sameOrigin(req.headers.origin, req.headers.host, req.secure)) {
      return next(new Forbidden('Origin ไม่ถูกต้อง'))
    }
    next()
  })
  app.use(express.json({ limit: '128kb' }))
  app.use('/api/account', accountRoutes(database, renameMembers, closeAccountSockets, allowAttempt, hasPublicOrigin))
  app.use('/api/library', libraryRoutes(database, allowAttempt, hasPublicOrigin))
  // 0.20: "พื้นที่ของฉัน" and the Token library. Re-compressing a room's picture swaps its id in that room.
  app.use('/api/files', fileRoutes(database, assets, async (roomId, from, to) => {
    const room = await database.transaction(async query => {
      const room = await roomBy(query, roomId, true)
      const next = JSON.parse(JSON.stringify(room).split(from).join(to)) as Room
      Object.assign(room, next)
      await save(query, room)
      return room
    })
    publish(room)
  }))
  // The lobby's "my tables": every room this account holds a seat in, most recently played first.
  app.get('/api/account/rooms', async (req, res) => {
    const account = await activeProfile(database.query, accountCookie, req.headers.cookie)
    if (!account) throw new Forbidden('กรุณาเข้าสู่ระบบก่อน')
    const { rows } = await database.query<{ state: Room; updated_at: Date }>(
      `SELECT state, updated_at FROM rooms
       WHERE state->'members' @> jsonb_build_array(jsonb_build_object('profileId', $1::text))
       ORDER BY updated_at DESC, id LIMIT 50`, [account.id])
    const tables: TableSummary[] = rows.map(({ state: room, updated_at }) => {
      const me = room.members.find(member => member.profileId === account.id)!
      const scene = room.scenes.find(scene => scene.id === room.activeSceneId)
      const online = new Set([...subscribers.values()].filter(seat => seat.roomId === room.id).map(seat => seat.memberId))
      return {
        id: room.id, name: room.name, role: me.role,
        sceneName: scene?.name,
        mapUrl: scene?.map ? '/api/rooms/' + room.id + '/maps/' + scene.map.id : undefined,
        members: room.members.map(member => ({ name: member.name, role: member.role, online: online.has(member.id) })),
        updatedAt: new Date(updated_at).toISOString()
      }
    })
    res.json(tables)
  })
  // 0.22: the DM's "สถานะโต๊ะ": command times and how busy this computer is.
  app.get('/api/rooms/:id/status', async (req, res) => {
    const id = await memberId(database.query, req.params.id, req.headers.cookie)
    if (memberOf(await roomBy(database.query, req.params.id), id).role !== 'dm') throw new Forbidden('สงวนให้ DM')
    res.set('Cache-Control', 'no-store').json(tableStatus())
  })
  app.get('/api/health', async (_req, res) => {
    await database.query('SELECT 1')
    res.json({ status: 'ok' })
  })
  app.post('/api/rooms', async (req, res) => {
    const { room, member, secret } = await database.transaction(async query => {
      const account = await activeProfile(query, accountCookie, req.headers.cookie, true, true)
      const member: Room['members'][number] = { id: randomUUID(), name: account?.name ?? text(req.body?.member), role: 'dm', profileId: account?.id }
      const room: Room = {
        id: randomUUID(), invite: randomUUID(), name: text(req.body?.name), revision: 0,
        members: [member], scenes: [], actors: [], templates: [], rolls: []
      }
      await query('INSERT INTO rooms VALUES ($1,$2,$3)', [room.id, room.invite, JSON.stringify(room)])
      return { room, member, secret: account ? undefined : await issue(query, room, member) }
    })
    if (secret) setSeat(req, res, room, secret)
    res.status(201).json(snapshot(room, member))
  })
  app.post('/api/join', async (req, res) => {
    const invite = text(req.body?.invite)
    if (!uuid.test(invite)) throw new Invalid('ลิงก์เชิญไม่ถูกต้อง')
    const role = req.body?.role ?? 'player'
    if (role !== 'dm' && role !== 'player') throw new Invalid('เลือก DM หรือ Player')
    const roomId = req.body?.roomId
    if (role === 'dm' && (typeof roomId !== 'string' || !uuid.test(roomId))) throw new Forbidden('ต้องใช้ลิงก์เชิญ DM ของห้องนี้')
    const { room, member, secret, changed } = await database.transaction(async query => {
      const account = await activeProfile(query, accountCookie, req.headers.cookie, true, true)
      const { rows } = await query<{ state: Room }>(role === 'dm'
        ? 'SELECT state FROM rooms WHERE id = $1 AND state->>\'dmInvite\' = $2 FOR UPDATE'
        : 'SELECT state FROM rooms WHERE invite = $1 FOR UPDATE',
      role === 'dm' ? [roomId, invite] : [invite])
      if (!rows[0]) throw new Forbidden('ลิงก์เชิญใช้กับบทบาทนี้ไม่ได้หรือหมดอายุแล้ว')
      const room = rows[0].state
      let member = account && room.members.find(member => member.profileId === account.id)
      if (member && role === 'player') return { room, member, changed: false }
      if (!member) {
        member = { id: randomUUID(), name: account?.name ?? text(req.body?.name), role, profileId: account?.id }
        room.members.push(member)
        addLog(room, { kind: 'join', text: member.name + ' เข้าร่วมโต๊ะ' + (role === 'dm' ? ' (DM)' : '') })
      }
      if (role === 'dm') {
        delete room.dmInvite
        member.role = 'dm'
      }
      const secret = account ? undefined : await issue(query, room, member)
      await save(query, room)
      return { room, member, secret, changed: true }
    })
    if (secret) setSeat(req, res, room, secret)
    if (changed) publish(room)
    await sendLargeJson(req, res, snapshot(room, member))
  })
  app.get('/api/rooms/:id', async (req, res) => {
    const id = await memberId(database.query, req.params.id, req.headers.cookie)
    const room = await roomBy(database.query, req.params.id)
    await sendLargeJson(req, res, snapshot(room, memberOf(room, id)))
  })
  app.get('/api/rooms/:id/rolls', async (req, res) => {
    const id = await memberId(database.query, req.params.id, req.headers.cookie)
    const room = await roomBy(database.query, req.params.id)
    // From the snapshot, so an older page hides the same names (creatures on a hidden layer or out of sight) as the first.
    const { rolls } = snapshot(room, memberOf(room, id), true)
    const end = req.query.before ? rolls.findIndex(roll => roll.id === req.query.before) : rolls.length
    res.json(end < 0 ? [] : rolls.slice(Math.max(0, end - 40), end))
  })
  app.post('/api/rooms/:id/clipboard', async (req, res) => {
    const roomId = req.params.id
    const memberKey = await memberId(database.query, roomId, req.headers.cookie)
    const room = await roomBy(database.query, roomId)
    const member = memberOf(room, memberKey)
    const { pieces, skipped } = copyBoardSelection(room, member, req.body ?? {})
    const payload = JSON.stringify(pieces)
    if (Buffer.byteLength(payload) > 8 * 1024 * 1024) throw new Invalid('ข้อมูลชุดนี้ใหญ่เกินไป กรุณาคัดลอกทีละน้อย')
    const previous = profileSecret(clipboardCookie, req.headers.cookie)
    const secret = previous ?? randomBytes(32).toString('hex')
    await database.query(
      'INSERT INTO board_clipboards VALUES ($1,$2,$3) ON CONFLICT (browser_key,account_key) DO UPDATE SET pieces=EXCLUDED.pieces',
      [hash(secret), member.profileId ?? '', payload]
    )
    if (!previous) res.cookie(clipboardCookie, secret, {
      httpOnly: true, sameSite: 'strict', secure: secureCookie(req, hasPublicOrigin), path: '/api/rooms'
    })
    res.json({ copied: pieces.length, skipped })
  })
  /**
   * Commands taken at any revision. An arrow step is relative and checks the current scene, owner and role under the
   * room lock. A chat line (0.32.2) only adds to the log. A piece let go on the board names the square it was dropped
   * on, and every check (scene, owner, locked layer, still there, feet moved) runs on the latest room, so someone
   * else's roll or move meanwhile is no reason to refuse it. The same piece moved by two people: the last drop wins.
   */
  const revisionFree = (command: Command) => command.type === 'stepCharacter' || command.type === 'chat' || command.type === 'beyondUpdate' || isDrop(command)
  const isDrop = (command: Command) => command.type === 'moveObject' || (command.type === 'moveTokens' && command.tokens !== undefined)
  // Which of these drops of yours the server has made, and in which revision. A screen asks when its snapshots may have
  // skipped past one (another tab of the same member made many more). The page asks the same about a press that got no
  // answer (loop r3), and `result` is that answer. Only the asking member's receipts are read.
  app.get('/api/rooms/:id/drops', async (req, res) => {
    const id = await memberId(database.query, req.params.id, req.headers.cookie)
    const ids = String(req.query.ids ?? '').split(',')
    if (ids.length > 50 || ids.some(key => !uuid.test(key))) throw new Invalid('รหัสคำสั่งไม่ถูกต้อง')
    const { rows } = await database.query<{ id: string; revision: number; result: object }>(
      `SELECT command_id AS id, (result->>'revision')::int AS revision, result FROM command_receipts
       WHERE room_id=$1 AND member_id=$2 AND command_id = ANY($3::uuid[])`, [req.params.id, id, ids])
    res.json(rows)
  })
  const earlierPresses = (value: unknown): string[] => {
    if (value === undefined) return []
    if (!Array.isArray(value) || value.length > 20 || value.some(key => typeof key !== 'string' || !uuid.test(key))) throw new Invalid('รหัสคำสั่งไม่ถูกต้อง')
    return value
  }
  app.post('/api/rooms/:id/commands', async (req, res) => {
    const command = req.body as Command
    if (!command || typeof command.commandId !== 'string' || !uuid.test(command.commandId)) throw new Invalid('รหัสคำสั่งไม่ถูกต้อง')
    const roomId = req.params.id
    const started = performance.now()
    const result = await database.transaction(async query => {
      const id = await memberId(query, roomId, req.headers.cookie, true)
      const room = await roomBy(query, roomId, true)
      const member = memberOf(room, id)
      const key = [roomId, id, command.commandId, JSON.stringify(command)]
      const { rows } = await query<{ matches: boolean; result: object }>(
        'SELECT payload = $4::jsonb AS matches, result FROM command_receipts WHERE room_id=$1 AND member_id=$2 AND command_id=$3', key
      )
      if (rows[0]) {
        if (!rows[0].matches) throw new Conflict('รหัสคำสั่งนี้ถูกใช้แล้ว')
        return { receipt: rows[0].result }
      }
      // An action, or an attack or a cast from the sheet, pressed again while an earlier press of it got no answer names that one (loop r3). If it was done after
      // all, its receipt answers and this press does nothing. If not, it never will be: its revision passes with this one.
      const earlier = ['useAction', 'sheetRoll', 'cast', 'castSave'].includes(String(command.type)) ? earlierPresses(command.replaces) : []
      if (earlier.length) {
        // Only by their ids, and only the member's own: whether two casts were on the same creatures is for the page to tell from what
        // its player is shown. An answer that hung on who is dead here would tell them that (loop r7).
        const { rows } = await query<{ id: string; result: object }>('SELECT command_id AS id, result FROM command_receipts WHERE room_id=$1 AND member_id=$2 AND command_id = ANY($3::uuid[])', [roomId, id, earlier])
        if (rows[0]) return { receipt: { ...rows[0].result, already: true, first: rows[0].id } }
      }
      if (!revisionFree(command) && command.revision !== room.revision) throw new Conflict('ข้อมูลเปลี่ยนแล้ว กรุณาลองอีกครั้ง')
      const clipboardSecret = command.type === 'pasteBoard' && profileSecret(clipboardCookie, req.headers.cookie)
      const clipboard = clipboardSecret ? (await query<{ pieces: BoardPiece[] }>(
        'SELECT pieces FROM board_clipboards WHERE browser_key=$1 AND account_key=$2',
        [hash(clipboardSecret), member.profileId ?? '']
      )).rows[0]?.pieces : undefined
      const output = applyCommand(room, member, command, clipboard)
      // Their screen holds a drop where it was let go until a snapshot names it here, however late this reply is.
      if (isDrop(command)) room.landed = { ...room.landed, [member.id]: [...(room.landed?.[member.id] ?? []), command.commandId as string].slice(-landedKept) }
      await save(query, room)
      const receipt = { revision: room.revision, ...output }
      await query('INSERT INTO command_receipts VALUES ($1,$2,$3,$4,$5)', [...key, JSON.stringify(receipt)])
      return { room, receipt }
    })
    if (result.room) publish(result.room)
    // 0.22: how long the whole command took (lock, apply, save, publish), for the DM's table status.
    recordCommand(String(command.type), performance.now() - started)
    res.json(result.receipt)
  })
  /**
   * 0.20: a DM picture upload. Re-encoded as WebP at the ?scale chosen (100 by default), counted against the
   * uploader's quota, then put in the room by `apply`; the file goes away again if that fails.
   */
  async function uploadImage(req: Request, kind: FileKind, apply: (room: Room, file: { id: string; mime: string }, member: Member) => void) {
    const id = await memberId(database.query, String(req.params.id), req.headers.cookie)
    const member = memberOf(await roomBy(database.query, String(req.params.id)), id)
    if (member.role !== 'dm') throw new Forbidden('สงวนให้ DM')
    if (!Buffer.isBuffer(req.body)) throw new Invalid('ใช้ไฟล์ PNG, JPEG หรือ WebP')
    const mime = imageType(req.body)
    if (mime !== req.headers['content-type']) throw new Invalid('ชนิดไฟล์ไม่ตรงกับข้อมูลภาพ')
    const image = await encodeImage(req.body, req.query.scale === undefined ? 100 : Number(req.query.scale))
    let stored: Awaited<ReturnType<typeof saveFile>> | undefined
    try {
      const room = await database.transaction(async query => {
        const room = await roomBy(query, String(req.params.id), true)
        stored = await saveFile(query, assets, { owner: ownerKey(member), kind, roomId: room.id, name: String(req.headers['x-file-name'] ?? ''), ...image })
        apply(room, { id: stored.id, mime: stored.mime }, member)
        await save(query, room)
        return room
      })
      publish(room)
      return stored!
    } catch (error) {
      await stored?.remove()
      throw error
    }
  }
  app.put('/api/rooms/:id/scenes/:sceneId/map', express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: '15mb' }), async (req, res) => {
    await uploadImage(req, 'map', (room, file, member) => {
        const scene = room.scenes.find(item => item.id === req.params.sceneId)
        if (!scene) throw new Invalid('ไม่พบฉาก')
        // An upload is not a command, so it keeps its own undo step: Ctrl+Z puts the map before it back.
        const before = beforeCommand(room)
        scene.map = file
        afterCommand(room, member, 'map', before)
    })
    res.status(204).end()
  })
  /** The DM asking and the account whose library it is. */
  async function dmAccount(req: Request) {
    const id = await memberId(database.query, String(req.params.id), req.headers.cookie)
    const member = memberOf(await roomBy(database.query, String(req.params.id)), id)
    if (member.role !== 'dm') throw new Forbidden('สงวนให้ DM')
    const account = await activeProfile(database.query, accountCookie, req.headers.cookie)
    if (!account) throw new Forbidden('เข้าสู่ระบบเพื่อใช้คลังแผนที่')
    return { member, account }
  }
  // A scene from a map in the library, with its grid: one step for Ctrl+Z. The room gets its own copy of the file.
  app.post('/api/rooms/:id/library-maps/:mapId/scene', async (req, res) => {
    const { member, account } = await dmAccount(req)
    const sceneId = randomUUID()
    let stored: Awaited<ReturnType<typeof saveFile>> | undefined
    try {
      publish(await database.transaction(async query => {
        const room = await roomBy(query, req.params.id, true)
        const { name, mime, bytes, grid } = await libraryMap(query, assets, account.id, req.params.mapId)
        stored = await saveFile(query, assets, { owner: ownerKey(member), kind: 'map', roomId: room.id, name, mime, bytes })
        const before = beforeCommand(room)
        room.scenes.push({ id: sceneId, name: name.trim() || 'ฉากใหม่', ...(grid ?? defaultGrid), tokens: [], map: { id: stored.id, mime } })
        room.activeSceneId ??= sceneId
        afterCommand(room, member, 'scene', before)
        await save(query, room)
        return room
      }))
    } catch (error) {
      await stored?.remove()
      throw error
    }
    res.status(201).json({ sceneId })
  })
  // The other way: a scene's map and grid into the library. An untouched grid is not kept, so it is lined up on first use.
  app.post('/api/rooms/:id/scenes/:sceneId/library', async (req, res) => {
    const { account } = await dmAccount(req)
    const scene = (await roomBy(database.query, req.params.id)).scenes.find(item => item.id === req.params.sceneId)
    if (!scene?.map) throw new Invalid('ฉากนี้ยังไม่มีแผนที่')
    const { name, cell, originX, originY, map } = scene
    const bytes = await readFile(resolve(assets, map.id)).catch(() => { throw new Invalid('ไม่พบไฟล์แผนที่ของฉากนี้') })
    const untouched = cell === defaultGrid.cell && originX === defaultGrid.originX && originY === defaultGrid.originY
    let kept: Awaited<ReturnType<typeof keepMap>> | undefined
    try {
      await database.transaction(async query => {
        kept = await keepMap(query, assets, account.id, { name, mime: map.mime, bytes, grid: untouched ? undefined : { cell, originX, originY } })
      })
    } catch (error) {
      await kept?.remove?.()
      throw error
    }
    res.status(201).json({ id: kept!.id })
  })
  // 0.18: a Canva short link (canva.link/…) is followed once, server side, to the design address it stands for.
  // Only canva.link is ever fetched, without following further, so this cannot be used to reach other hosts.
  app.post('/api/rooms/:id/canva-link', express.json(), async (req, res) => {
    const id = await memberId(database.query, req.params.id, req.headers.cookie)
    if (memberOf(await roomBy(database.query, req.params.id), id).role !== 'dm') throw new Forbidden('สงวนให้ DM')
    const link = String(req.body?.url ?? '')
    if (!isCanvaShortLink(link)) throw new Invalid('ลิงก์สั้นต้องเป็น https://canva.link/…')
    let target: string | null = null
    try {
      const reply = await fetch(link.trim(), { redirect: 'manual', signal: AbortSignal.timeout(5000) })
      target = reply.headers.get('location')
    } catch { throw new Invalid('เปิดลิงก์ canva.link ไม่ได้ ลองคัดลอกลิงก์เต็มจาก Canva แทน') }
    if (!target) throw new Invalid('ลิงก์ canva.link นี้ไม่ได้พาไปที่งานออกแบบ')
    res.json({ url: target })
  })
  // Handout pictures (0.14): the DM uploads one per handout; only the DM and the handout's recipients can open it.
  app.put('/api/rooms/:id/handouts/:handoutId/image', express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: '15mb' }), async (req, res) => {
    await uploadImage(req, 'handout', (room, file) => {
        const handout = room.handouts?.find(item => item.id === req.params.handoutId)
        if (!handout) throw new Invalid('ไม่พบ Cutscene')
        handout.image = file
    })
    res.status(204).end()
  })
  app.get('/api/rooms/:id/handouts/:handoutId/image', async (req, res) => {
    const id = await memberId(database.query, req.params.id, req.headers.cookie)
    const room = await roomBy(database.query, req.params.id)
    const member = memberOf(room, id)
    // 0.19: players may open a Cutscene's picture only while the DM presents it.
    const handout = room.handouts?.find(item => item.id === req.params.handoutId && (member.role === 'dm' || room.presenting?.handoutId === item.id))
    if (!handout?.image) throw new Forbidden('ไม่สามารถเปิดภาพนี้ได้')
    res.type(handout.image.mime).set('Cache-Control', 'private, max-age=3600').sendFile(handout.image.id, { root: assets })
  })
  // 0.19: Cutscene slides. The DM adds one picture per upload (in order); a player may load only the page being presented.
  app.post('/api/rooms/:id/handouts/:handoutId/slides', express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: '15mb' }), async (req, res) => {
    const stored = await uploadImage(req, 'slide', (room, file) => {
        const handout = room.handouts?.find(item => item.id === req.params.handoutId)
        if (!handout) throw new Invalid('ไม่พบ Cutscene')
        if ((handout.slides?.length ?? 0) >= handoutLimits.slides) throw new Invalid('สไลด์ได้สูงสุด ' + handoutLimits.slides + ' หน้า')
        handout.slides = [...handout.slides ?? [], file]
    })
    res.status(201).json({ slideId: stored.id })
  })
  app.get('/api/rooms/:id/handouts/:handoutId/slides/:slideId', async (req, res) => {
    const id = await memberId(database.query, req.params.id, req.headers.cookie)
    const room = await roomBy(database.query, req.params.id)
    const member = memberOf(room, id)
    const handout = room.handouts?.find(item => item.id === req.params.handoutId)
    const at = handout?.slides?.findIndex(slide => slide.id === req.params.slideId) ?? -1
    const shown = handout && room.presenting?.handoutId === handout.id && at === currentPage(handout, room.presenting)
    if (!handout || at < 0 || (member.role !== 'dm' && !shown)) throw new Forbidden('ไม่สามารถเปิดสไลด์นี้ได้')
    res.type(handout.slides![at].mime).set('Cache-Control', 'private, max-age=3600').sendFile(handout.slides![at].id, { root: assets })
  })
  // World map pictures (0.16): the DM uploads one per map; players can open it once the map is shared.
  app.put('/api/rooms/:id/world/:mapId/image', express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: '25mb' }), async (req, res) => {
    await uploadImage(req, 'world', (room, file) => {
        const map = room.worldMaps?.find(item => item.id === req.params.mapId)
        if (!map) throw new Invalid('ไม่พบแผนที่')
        map.image = file
    })
    res.status(204).end()
  })
  app.get('/api/rooms/:id/world/:mapId/image', async (req, res) => {
    const id = await memberId(database.query, req.params.id, req.headers.cookie)
    const room = await roomBy(database.query, req.params.id)
    const member = memberOf(room, id)
    const map = room.worldMaps?.find(item => item.id === req.params.mapId)
    if (!map?.image || !worldMapFor(map, member)) throw new Forbidden('ไม่สามารถเปิดภาพนี้ได้')
    res.type(map.image.mime).set('Cache-Control', 'private, max-age=3600').sendFile(map.image.id, { root: assets })
  })
  // 0.20: songs. The DM uploads MP3 or Ogg (20 MB each, counted against their quota); every member may play them.
  app.post('/api/rooms/:id/music', express.raw({ type: ['audio/mpeg', 'audio/ogg', 'audio/mp3'], limit: '20mb' }), async (req, res) => {
    const id = await memberId(database.query, req.params.id, req.headers.cookie)
    const member = memberOf(await roomBy(database.query, req.params.id), id)
    if (member.role !== 'dm') throw new Forbidden('สงวนให้ DM')
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Invalid('ใช้ไฟล์ MP3 หรือ Ogg ไม่เกิน 20 MB')
    const mime = audioType(req.body)
    if (!mime) throw new Invalid('ไฟล์นี้ไม่ใช่ MP3 หรือ Ogg')
    const name = uploadName(req, 'เพลง').replace(/\.[a-z0-9]+$/i, '').slice(0, 80) || 'เพลง'
    let stored: Awaited<ReturnType<typeof saveFile>> | undefined
    try {
      const room = await database.transaction(async query => {
        const room = await roomBy(query, req.params.id, true)
        const music = room.music ??= { tracks: [] }
        if (music.tracks.length >= 50) throw new Invalid('เพลย์ลิสต์ได้สูงสุด 50 เพลง')
        stored = await saveFile(query, assets, { owner: ownerKey(member), kind: 'music', roomId: room.id, name, bytes: req.body, mime })
        music.tracks.push({ id: stored.id, name, mime })
        await save(query, room)
        return room
      })
      publish(room)
      res.status(201).json({ trackId: stored!.id })
    } catch (error) {
      await stored?.remove()
      throw error
    }
  })
  app.get('/api/rooms/:id/music/:trackId', async (req, res) => {
    const id = await memberId(database.query, req.params.id, req.headers.cookie)
    const room = await roomBy(database.query, req.params.id)
    memberOf(room, id)
    const track = room.music?.tracks.find(item => item.id === req.params.trackId)
    if (!track) throw new Forbidden('ไม่พบเพลงนี้')
    res.type(track.mime).set('Cache-Control', 'private, max-age=86400').sendFile(track.id, { root: assets })
  })
  app.get('/api/rooms/:id/maps/:assetId', async (req, res) => {
    const id = await memberId(database.query, req.params.id, req.headers.cookie)
    const room = await roomBy(database.query, req.params.id)
    const member = memberOf(room, id)
    const scene = room.scenes.find(scene => scene.map?.id === req.params.assetId && (member.role === 'dm' || scene.id === room.activeSceneId))
    const map = scene?.map
    if (!scene || !map) throw new Forbidden('ไม่สามารถเปิดภาพนี้ได้')
    // 0.14: on a scene with vision on, a player gets the map with every square they have never seen painted black.
    if (member.role !== 'dm' && scene.vision?.enabled) {
      const known = new Set([...(scene.vision.explored?.[member.id] ?? []), ...playerView(sceneForPlayer(scene, room.actors, member.id), room.actors, member.id).visible])
      const bytes = await maskedMap(assets, map, member.id, { cell: scene.cell, originX: scene.originX, originY: scene.originY }, known)
      res.type('image/jpeg').set('Cache-Control', 'private, no-cache').send(bytes)
      return
    }
    res.type(map.mime).sendFile(map.id, { root: assets })
  })
  async function checkSocket(ws: WebSocket, seat: { accountSecret?: string; sessionExpires?: number }) {
    if (!seat.accountSecret) return true
    const profile = await activeProfile(database.query, accountCookie, accountCookie + '=' + seat.accountSecret)
    if (!profile || ws.readyState !== WebSocket.OPEN) {
      ws.close(1008)
      return false
    }
    seat.sessionExpires = new Date(profile.sessionExpires).getTime()
    return true
  }
  const recheck = setInterval(() => {
    for (const [ws, seat] of subscribers) {
      if (seat.accountSecret && ws.readyState === WebSocket.OPEN) {
        void checkSocket(ws, seat).catch(() => ws.close(1011))
      }
    }
  }, 30_000)
  recheck.unref()
  server.once('close', () => clearInterval(recheck))

  server.on('upgrade', (req, socket, head) => {
    const route = /^\/api\/rooms\/([0-9a-f-]+)\/socket$/i.exec(req.url ?? '')
    if (!route || !sameOrigin(req.headers.origin, req.headers.host, 'encrypted' in socket && socket.encrypted === true)) return socket.destroy()
    const roomId = route[1]
    const onSocketError = () => socket.destroy()
    socket.on('error', onSocketError)
    void roomAccess(database.query, roomId, req.headers.cookie).then(access => {
      socket.off('error', onSocketError)
      sockets.handleUpgrade(req, socket, head, ws => {
        const seat = { ...access, roomId }
        subscribers.set(ws, seat)
        ws.on('close', () => subscribers.delete(ws))
        ws.on('error', () => ws.terminate())
        void (async () => {
          if (!await checkSocket(ws, seat)) return
          const room = await roomBy(database.query, roomId)
          if ((seat.sessionExpires ?? Infinity) > Date.now()) send(ws, room, seat.memberId)
        })().catch(() => ws.close(1011))
      })
    }).catch(() => socket.destroy())
  })
  app.use(clientRoutes(dist))
  app.use((error: Error & { status?: number }, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(error)
    const status = error instanceof Invalid ? 400 : error instanceof Forbidden ? 403 : error instanceof Conflict ? 409 : error.status ?? 500
    if (status === 500) console.error(error)
    res.status(status).json({ error: status === 500 ? 'เซิร์ฟเวอร์มีปัญหา' : error.message })
  })
  return server
}
