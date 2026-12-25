import { Footprints } from 'lucide-react'
import { currentPace, useDamageLanded } from '../../state/pacing.ts'
import { useDrops, withDrops } from '../../state/drops.ts'
import type { Dropped } from '../../state/drops.ts'
import { TransformControls, TransformHandles } from './TransformHandles.tsx'
import type { Shape } from './TransformHandles.tsx'
import { hiddenLayer, isLocked, layerOf, layers } from '../../../shared/layers.ts'
import type { Layer } from '../../../shared/layers.ts'
import { AcControl } from '../combat/AcControl.tsx'
import { LayerBar, MoveToLayer } from './LayerBar.tsx'
import { OngoingDamage } from '../combat/OngoingDamage.tsx'
import { GroupHp, TokenCard } from './TokenCard.tsx'
import { conditionImage, onIconsLoaded } from './conditionArt.ts'
import type { MarkLook } from './pixiBoard.ts'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent } from 'react'
import { Crosshair, Grid3x3, Maximize, Minus, MousePointer2, MoreHorizontal, Plus, Ruler } from 'lucide-react'
import { controlsActor, damageKinds, sizes } from '../../../shared/model.ts'
import { areaContains, areaOutline, sizedArea, validArea } from '../../../shared/area.ts'
import type { Area, AreaKind, AreaOutline } from '../../../shared/area.ts'
import { tokenColor, tokenInitials } from './tokenAppearance.ts'
import { newStrikes } from './strikes.ts'
import { playStrikeSound } from '../dice/sound.ts'
import type { Scene, SceneObject, Snapshot, Token } from '../../../shared/model.ts'
import { clampZoom, dragThreshold, holdToSelectMs, longPressMs, pinchView, wheelIntent, zoomAround } from './gestures.ts'
import type { Point } from './gestures.ts'
import { carriesToken, readTokenDrag } from './tokenDrag.ts'
import { conditionGlyph, rankConditions } from '../../../shared/conditions.ts'
import { activeConditions, acOf } from '../../../shared/effects.ts'
import type { TokenDragPayload } from './tokenDrag.ts'
import { usePrefs } from '../../state/prefs.ts'
import { MoveHandle, useMovable, hpWord } from '../../ui/index.ts'
import { ConditionBadges } from '../combat/ConditionBadges.tsx'
import { rollMenuProps } from '../../ui/index.ts'
import type { Odds, RollMode } from '../../../shared/advantage.ts'
import { hasCondition } from '../../../shared/effects.ts'
import { isMonsterArt, sceneArtByImage } from '../../../shared/catalogArt.ts'
import { boardTransform, bounds, pieceAt, piecesIn, rulerFeet } from './geometry.ts'
import { VisionToolbar } from './VisionToolbar.tsx'
import { ActionWheel, clearSpace, wheelOrder } from './ActionWheel.tsx'
import { clearSpot, freePoints, shows } from './clearSpot.ts'
import type { WheelAction } from './ActionWheel.tsx'
import { doorAt, knownDoor, lightAt, snapCorner, strokeCells, wallAt, wallEdit, wallEndAt, wallsIn } from './visionTools.ts'
import type { VisionTool, WallGrab } from './visionTools.ts'
import { playerView, visionOf } from '../../../shared/vision.ts'
import type { Wall } from '../../../shared/vision.ts'
import { Eye as EyeIcon } from 'lucide-react'
import { feetMoved, moveCost, speedReasons } from '../../../shared/movement.ts'
import { speedAllowance } from '../../../shared/actions.ts'
import { parseConditions, srdConditions } from '../../../shared/conditions.ts'
import { TurnChips } from '../combat/TurnChips.tsx'
import { econText } from '../combat/economyText.ts'
import type { ObjectLook, PixiBoard, TokenLook } from './pixiBoard.ts'

/** A token-bar / context command. `roll` makes it a d20 roll with a right-click menu for Advantage or Disadvantage. */
type Action = { label: string; run: () => void; disabled?: boolean; roll?: (mode: RollMode) => void; odds?: () => Odds | undefined }
type Props = {
  room: Snapshot; scene: Scene; selected: string; targetId?: string; select: (id: string) => void
  /** Tokens let go on new squares: they stay there while the server confirms. */
  move: (tokens: Dropped[]) => void; place?: (position: Point) => void
  copy: (tokenIds: string[], objectIds: string[]) => void
  paste: (position?: Point) => void
  placementLabel?: string
  mainTokenId?: string
  actions: (token: Token | undefined, position: Point, object?: SceneObject) => Action[]
  /** `ifHidden`: only when the token is off the screen or under the HUD, and never while the viewer is using the board. */
  focus?: { actorId: string; sequence: number; ifHidden?: boolean }; areaKind?: AreaKind; preview?: Area; onArea?: (area: Area) => void
  /** A spell's fixed template size in squares: the drag only aims it. */
  areaSize?: number
  /** Shown at the top while a spell's template is being placed. */
  areaLabel?: string
  /** A sheet or monster card dropped on a cell. */
  drop?: (payload: TokenDragPayload, cell: Point) => void
  /** An object let go on a new cell, kept there like a token. */
  moveObject?: (object: Dropped) => void
  /** Grid calibration: the next drag draws a box over map cells and reports it in map pixels. */
  calibrate?: (rect: { x: number; y: number; width: number; height: number }) => void
  /** DM: a ±HP field in the token bar (8 heals, -15 damages). */
  quickHp?: (actorId: string, text: string) => Promise<boolean>
  /** Preview grid while calibrating (map pixels). */
  gridOverride?: { cell: number; originX: number; originY: number }
  /** Sends a command for this scene: vision tools, doors. */
  command?: (command: Record<string, unknown>) => Promise<boolean>
  /** A token of yours dropped on an enemy: attack it with your main weapon instead of moving there. */
  attackDrop?: (attackerId: string, targetId: string) => void
  /**
   * 0.31 Action Bar targeting mode: a click on a token picks it instead of selecting it, the range
   * shows as rings around the acting creature, and `label` puts a note at the hovered token
   * (the DM's hit chance, a player's Advantage reasons).
   */
  targeting?: { actorId: string; reach?: number; normal?: number; long?: number; picked: string[]; pick: (actorId: string) => void; label: (actorId: string) => string | undefined }
}
const objectColors = { container: '#6e5432', prop: '#4b5e58', structure: '#5c5a66', item: '#6a5470', shop: '#7a6a2a' }
const carried = (pieces: { id: string; x: number; y: number }[], delta: Point): Dropped[] =>
  pieces.map(({ id, x, y }) => ({ id, from: { x, y }, to: { x: x + delta.x, y: y + delta.y } }))
type Mode = 'pan' | 'measure' | 'select' | 'move' | 'area' | 'object' | 'calibrate' | 'paint' | 'wall' | 'wallBox'
type Gesture = {
  from: Point; camera: Point; mode: Mode; tokens: Token[]; delta?: Point
  moved: boolean; token?: Token; object?: SceneObject
  /** The creature pressed while an action waits for its targets: picked when the pointer lifts in place, not on the press. */
  aim?: string
  /** Editing walls (0.14): what was grabbed, and where the pointer went down in cells. */
  wall?: WallGrab; spot?: Point
}
const editableTarget = (target: EventTarget | null) =>
  target instanceof HTMLElement && Boolean(target.closest('input,select,textarea,[contenteditable]'))

/** Background first, then the board, then the DM layer (keeps the order within a layer). */
function sortByLayer<T extends { layer?: Layer }>(list: T[]) {
  const rank = (piece: T) => layers.indexOf(layerOf(piece))
  return [...list].sort((a, b) => rank(a) - rank(b))
}

export function Board({ room, scene: served, selected, targetId, select, move, copy, paste, place, placementLabel, mainTokenId, actions, focus, areaKind, areaSize, areaLabel, preview, onArea, drop, moveObject, calibrate, gridOverride, quickHp, command, attackDrop, targeting }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  // Everything on the board reads `scene`: the server's (`served`) with pieces just dropped kept where they were let go.
  const drops = useDrops(state => state.drops)
  const scene = useMemo(() => withDrops(served, drops, room.revision), [served, drops, room.revision])
  const [size, setSize] = useState({ x: 640, y: 480 })
  const [camera, setCamera] = useState({ x: 36, y: 36 })
  const [zoom, setZoom] = useState(1)
  const [map, setMap] = useState<HTMLImageElement>()
  const [tool, setTool] = useState<'token' | 'measure'>('token')
  const [group, setGroup] = useState<string[]>([])
  const [objectGroup, setObjectGroup] = useState<string[]>([])
  // Tokens in hand, on the squares they would drop on: absolute, so an update in mid-drag cannot pull them away.
  const [draft, setDraft] = useState<Dropped[]>()
  const [objectDraft, setObjectDraft] = useState<Dropped>()
  const [selectedObject, setSelectedObject] = useState<string>()
  // 0.22: the shape being dragged with the handles (drawn before it is sent).
  const [shapeDraft, setShapeDraft] = useState<{ id: string; feet?: { width: number; height: number }; anchor?: { dx: number; dy: number }; rotation?: number }>()
  const [selection, setSelection] = useState<{ from: Point; to: Point }>()
  const [calibration, setCalibration] = useState<{ from: Point; to: Point }>()
  const [areaDraft, setAreaDraft] = useState<Area>()
  const [ruler, setRuler] = useState<{ from: Point; to: Point }>()
  const [dropCell, setDropCell] = useState<Point>()
  const [panning, setPanning] = useState(false)
  const [menu, setMenu] = useState<{ pixel: Point; cell: Point; token?: Token; object?: SceneObject; door?: Wall }>()
  const menuRef = useRef<HTMLDivElement>(null)
  // 0.31 QA: a press must start on the menu before a menu item runs. Lifting the finger from the long press
  // that opened it makes the browser send a click to whatever item is now under it; that click is dropped.
  const menuArmed = useRef(false)
  // 0.20: hovering a token with the mouse shows its card. `held`: asked for by touch, so it stays until closed.
  const [hover, setHover] = useState<{ tokenId: string; held?: boolean }>()
  /** The board was last pressed with a finger: no hover there, so the token menu offers the summary card. */
  const touching = useRef(false)
  const gesture = useRef<Gesture | null>(null)
  // A drag starts light and ends on a clear board: a token's wheel is away while it is pressed, and stays away once it was
  // dragged, whatever else is pressed, panned or pinched after (loop r9), until it is clicked or picked anew. Both are actor ids.
  const [pressed, setPressed] = useState<string>()
  const [dragged, setDragged] = useState<string[]>([])
  useEffect(() => setDragged(ids => ids.some(id => id !== selected) ? ids.filter(id => id === selected) : ids), [selected])
  const pointers = useRef(new Map<number, Point>())
  const mouse = useRef<Point>(undefined)
  const pinch = useRef<{ a: Point; b: Point; ids: [number, number]; camera: Point; zoom: number } | null>(null)
  const longPress = useRef<ReturnType<typeof setTimeout>>(undefined)
  const spaceHeld = useRef(false)
  const images = useRef(new Map<string, HTMLImageElement>())
  const [imageRevision, repaintImages] = useState(0)
  const placing = Boolean(place)
  // Vision (DM): the toolbar, the active tool, a wall being drawn, darkness being painted, and "see as" a player.
  const [visionOpen, setVisionOpen] = useState(false)
  const [visionTool, setVisionTool] = useState<VisionTool>()
  const [drawing, setDrawing] = useState<Point[]>([])
  const [cursor, setCursor] = useState<Point>()
  const [painting, setPainting] = useState<Set<string>>()
  const [viewAs, setViewAs] = useState('')
  // Editing walls (0.14): the selected walls, the walls as they would be mid-drag, and a selection box in cells.
  const [wallSel, setWallSel] = useState<string[]>([])
  const [wallDraft, setWallDraft] = useState<{ id: string; a: Point; b: Point }[]>()
  const [wallBox, setWallBox] = useState<{ from: Point; to: Point }>()
  useEffect(() => { if (visionTool !== 'select') { setWallSel([]); setWallDraft(undefined); setWallBox(undefined) } }, [visionTool])
  useEffect(() => { if (!visionOpen) { setVisionTool(undefined); setViewAs('') } }, [visionOpen])
  useEffect(() => { setDrawing([]); setCursor(undefined) }, [visionTool])
  useEffect(() => { if (placing) setTool('token') }, [placing])

  useEffect(() => {
    const element = canvas.current!
    const observer = new ResizeObserver(([entry]) => setSize({ x: entry.contentRect.width, y: entry.contentRect.height }))
    observer.observe(element)
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const rect = element.getBoundingClientRect()
      const intent = wheelIntent(event)
      if (intent.kind === 'pan') {
        const previous = transform.current
        view({ x: previous.camera.x + intent.dx, y: previous.camera.y + intent.dy }, previous.zoom)
      } else zoomAt(intent.factor, { x: event.clientX - rect.left, y: event.clientY - rect.top })
    }
    const keyDown = (event: KeyboardEvent) => {
      if (event.key === ' ' && !editableTarget(event.target) && !event.repeat) {
        spaceHeld.current = true
        setPanning(true)
        if (event.target === element || event.target === document.body) event.preventDefault()
      }
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || document.querySelector('.scrim') || editableTarget(event.target)) return
      if (event.key.toLowerCase() === 'r') setTool('measure')
      if (event.key.toLowerCase() === 'v') setTool('token')
      if (event.key.toLowerCase() === 'g') usePrefs.getState().update({ showGrid: !usePrefs.getState().showGrid })
      if (event.key === 'Escape') { setGroup([]); setObjectGroup([]); setSelectedObject(undefined); setRuler(undefined); setDrawing([]) }
    }
    const keyUp = (event: KeyboardEvent) => {
      if (event.key === ' ') { spaceHeld.current = false; setPanning(false) }
    }
    element.addEventListener('wheel', wheel, { passive: false })
    window.addEventListener('keydown', keyDown)
    window.addEventListener('keyup', keyUp)
    return () => {
      observer.disconnect()
      element.removeEventListener('wheel', wheel)
      window.removeEventListener('keydown', keyDown)
      window.removeEventListener('keyup', keyUp)
      clearTimeout(longPress.current)
    }
  }, [])
  // 0.14: on a vision scene a player's map comes back with unseen squares painted black by the server,
  // so it is fetched again as they explore: at most every 2 seconds, keeping the old picture until the new one loads.
  const maskedMap = room.me.role !== 'dm' && scene.vision?.enabled === true
  const known = maskedMap ? (scene.view?.explored.length ?? 0) + ':' + (scene.view?.visible.length ?? 0) : ''
  const [mapVersion, setMapVersion] = useState(known)
  const lastMapLoad = useRef(0)
  useEffect(() => {
    if (known === mapVersion) return
    const wait = Math.max(0, lastMapLoad.current + 2000 - Date.now())
    const timer = setTimeout(() => setMapVersion(known), wait)
    return () => clearTimeout(timer)
  }, [known, mapVersion])
  useEffect(() => { setMap(undefined) }, [room.id, scene.map?.id])
  useEffect(() => {
    if (!scene.map) return
    lastMapLoad.current = Date.now()
    const image = new Image()
    image.onload = () => setMap(image)
    image.src = '/api/rooms/' + room.id + '/maps/' + scene.map.id + (maskedMap ? '?seen=' + encodeURIComponent(mapVersion) : '')
    return () => { image.onload = null }
  }, [room.id, scene.map?.id, maskedMap, mapVersion])
  useEffect(() => {
    const sources = new Set([
      ...room.publicActors.map(actor => actor.portrait),
      ...(scene.objects ?? []).map(object => object.image)
    ].filter((value): value is string => Boolean(value)))
    for (const [source, picture] of images.current) {
      if (!sources.has(source)) { picture.onload = null; images.current.delete(source) }
    }
    for (const source of sources) {
      if (images.current.has(source)) continue
      const picture = new Image()
      picture.onload = () => repaintImages(value => value + 1)
      images.current.set(source, picture)
      picture.src = source
    }
  }, [room.publicActors, scene.objects])
  // Condition icon pictures load once; repaint when they arrive.
  useEffect(() => onIconsLoaded(() => repaintImages(value => value + 1)), [])
  useEffect(() => () => {
    for (const picture of images.current.values()) picture.onload = null
    images.current.clear()
  }, [])

  const gridCell = gridOverride?.cell ?? scene.cell
  // Calibration always shows the grid: it is what the DM is lining up.
  const gridPref = usePrefs(state => state.showGrid)
  const showGrid = gridPref || Boolean(calibrate)
  const gridSpec = { cell: gridCell, originX: gridOverride?.originX ?? scene.originX, originY: gridOverride?.originY ?? scene.originY }
  const transformNow = boardTransform({ camera, zoom }, gridSpec)
  const grid = transformNow.size
  const { pixel, cell, areaPoint } = transformNow
  const creature = (token: Token) => room.publicActors.find(actor => actor.id === token.actorId)
  function span(token: Token) { return sizes[creature(token)?.size ?? 'Medium'] }
  const current = scene.combat?.order[scene.combat.turn]?.actorId
  const dm = room.me.role === 'dm'

  const transform = useRef({ camera, zoom })
  /** Something on the board waits for the viewer's next press: the map must not move under it. */
  const busy = useRef(false)
  busy.current = Boolean(menu || targeting || place || areaKind || calibrate || drawing.length)
  function view(nextCamera: Point, nextZoom: number) {
    transform.current = { camera: nextCamera, zoom: nextZoom }
    setCamera(nextCamera)
    setZoom(nextZoom)
  }
  useEffect(() => {
    if (!focus) return
    const token = scene.tokens.find(item => item.actorId === focus.actorId)
    if (!token) return
    const half = span(token) / 2
    const centre = (at: Point) => {
      const { zoom } = transform.current
      view({ x: at.x - (scene.originX + (token.x + half) * scene.cell) * zoom, y: at.y - (scene.originY + (token.y + half) * scene.cell) * zoom }, zoom)
    }
    if (!focus.ifHidden) { centre({ x: size.x / 2, y: size.y / 2 }); return }
    const show = () => {
      const board = canvas.current?.closest('.board')
      if (!board || pointers.current.size || busy.current) return
      const { camera, zoom } = transform.current
      const reach = half * scene.cell * zoom
      const x = camera.x + (scene.originX + (token.x + half) * scene.cell) * zoom, y = camera.y + (scene.originY + (token.y + half) * scene.cell) * zoom
      // No open sheet (a phone held sideways): the HUD stands in pieces with map between them, so ask what lies over a spot.
      if (!board.closest('.table')?.querySelector('.action-bar.sheet:not(.collapsed)')) {
        const frame = canvas.current!.getBoundingClientRect()
        // Looked through: the token's own wheel, which goes where the token goes, and menus and dialogs, which close again.
        const isFree = (at: Point) => document.elementsFromPoint(frame.left + at.x, frame.top + at.y).find(item => !item.closest('.action-wheel, [role=dialog]')) === canvas.current
        const now = freePoints({ x, y }, reach - 3, isFree)
        if (shows(now)) return
        const spot = clearSpot(size, reach - 3, isFree)
        if (spot && freePoints(spot, reach - 3, isFree) > now) centre(spot)
        // Nowhere to show it: only one that is off the board is worth moving the map for.
        else if (!spot && (x < 0 || y < 0 || x > size.x || y > size.y)) centre({ x: size.x / 2, y: size.y / 2 })
        return
      }
      const free = clearSpace(board)
      if (x - reach >= free.left && x + reach <= free.right && y - reach >= free.top && y + reach <= free.bottom) return
      // As near the middle as the HUD leaves room for: the sheet folds and the banner grows once an action is picked.
      const into = (middle: number, from: number, to: number) => to - from < 2 * reach ? middle : Math.min(Math.max(middle, from + reach), to - reach)
      centre({ x: into(size.x / 2, free.left, free.right), y: into(size.y / 2, free.top, free.bottom) })
    }
    // Two frames on, the turn's banner and Action Bar are mostly in place and can be measured. On a slow phone the sheet
    // unfolds later than that: looked at once more, unless the viewer has moved the map since.
    let settled: ReturnType<typeof setTimeout>
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => {
      show()
      const left = transform.current
      settled = setTimeout(() => { if (transform.current === left) show() }, 350)
    }) })
    return () => { cancelAnimationFrame(frame); clearTimeout(settled) }
  }, [focus])
  const activeArea = areaDraft ?? preview
  const outline = activeArea && validArea(activeArea) ? areaOutline(activeArea) : undefined
  const toolsMovable = useMovable('board-tools')
  // Attack animations: a slash for melee, a bolt for ranged, played once per new attack roll.
  const seenRolls = useRef<Set<string> | undefined>(undefined)
  useEffect(() => {
    if (!seenRolls.current) { seenRolls.current = new Set(room.rolls.map(roll => roll.id)); return }
    const fresh = newStrikes(room.rolls, scene.tokens, scene.id, seenRolls.current, Date.now(), span)
    // 0.22: the strike lands once the d20 has settled (the pace setting), not the moment the server answers.
    const { strike: wait } = currentPace()
    for (const strike of fresh) {
      setTimeout(() => {
        pixi.current?.strike(strike.from, strike.to, strike.ranged, strike.outcome, strike.miss)
        if (usePrefs.getState().sound) playStrikeSound(strike.outcome, strike.miss, strike.ranged)
      }, wait)
    }
  }, [room.rolls])
  // 0.22: damage waits for its moment. `room` is the held one (state/pacing.ts, useHeldRoom in Table): the HP drawn
  // keeps its old value until then, and the number pops when the event lands (useDamageLanded).
  const landed = useDamageLanded(state => state.landed)
  const [damageTick, setDamageTick] = useState(0)
  const floated = useRef<Set<string>>(new Set())
  useEffect(() => {
    for (const event of scene.damageEvents ?? []) {
      if (!(event.id in landed) || floated.current.has(event.id)) continue
      floated.current.add(event.id)
      setTimeout(() => setDamageTick(tick => tick + 1), 2450)
      const token = scene.tokens.find(item => item.actorId === event.actorId)
      const creature = room.publicActors.find(actor => actor.id === event.actorId)
      if (token && creature && creature.hp === 0 && !usePrefs.getState().reduceMotion) pixi.current?.floatOver(token.id, '☠', '#e8e0d0')
    }
  }, [landed, scene.damageEvents])
  // 0.18: healing pops up over the token for everyone ("+5" in green). The first snapshot only sets the baseline.
  const lastHp = useRef<Map<string, number> | undefined>(undefined)
  useEffect(() => {
    const now = new Map(room.actors.flatMap(actor => typeof actor.hp === 'number' ? [[actor.id, actor.hp] as const] : []))
    const before = lastHp.current
    lastHp.current = now
    if (!before) return
    for (const token of scene.tokens) {
      const was = before.get(token.actorId), hp = now.get(token.actorId)
      // Damage already pops up as a red number (damageEvents, below); healing gets a green one here.
      if (was === undefined || hp === undefined || hp <= was) continue
      pixi.current?.floatOver(token.id, '+' + (hp - was), '#7ee08a')
    }
  }, [room.actors])
  // A spell area that just went off bursts once on the board (not again after a reload).
  const seenArea = useRef<number | undefined>(undefined)
  function zoomAt(factor: number, at: Point) {
    const previous = transform.current
    const next = clampZoom(previous.zoom * factor)
    view(zoomAround(previous.camera, previous.zoom, next, at), next)
  }
  function fit() {
    if (!map) { view({ x: 36, y: 36 }, 1); return }
    const next = clampZoom(Math.min((size.x - 48) / map.width, (size.y - 96) / map.height))
    view({ x: (size.x - map.width * next) / 2, y: (size.y - map.height * next) / 2 }, next)
  }
  function closeMenu() {
    setMenu(undefined)
    canvas.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return
    const element = menuRef.current
    element.style.left = Math.max(8, Math.min(menu.pixel.x, size.x - element.offsetWidth - 8)) + 'px'
    element.style.top = Math.max(8, Math.min(menu.pixel.y, size.y - element.offsetHeight - 8)) + 'px'
    element.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
  }, [menu, size])
  useEffect(() => {
    menuArmed.current = false
    if (!menu) return
    const dismiss = (event: globalThis.PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenu(undefined)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [menu])
  // A selected object that left the scene is no longer selected.
  useEffect(() => {
    if (selectedObject && !scene.objects?.some(object => object.id === selectedObject)) setSelectedObject(undefined)
  }, [scene.objects, selectedObject])

  // The Pixi renderer: created once per canvas, then fed the view, the pieces and the overlays separately,
  // so panning and zooming only move the camera container.
  const pixi = useRef<PixiBoard>(undefined)
  const [ready, setReady] = useState(false)
  const reduceMotion = usePrefs(state => state.reduceMotion)
  // Zooming scales the pieces on the GPU; their lines and text are rebuilt for the new zoom once it settles.
  const [detailZoom, setDetailZoom] = useState(1)
  useEffect(() => {
    // Detail steps of about 26 % (2^⅓): small zoom changes, or zooming back, never rebuild the pieces.
    const timer = setTimeout(() => setDetailZoom(2 ** (Math.round(Math.log2(zoom) * 3) / 3)), 160)
    return () => clearTimeout(timer)
  }, [zoom])
  useEffect(() => {
    let cancelled = false
    let created: PixiBoard | undefined
    // PixiJS loads with the first board, not with the lobby.
    import('./pixiBoard.ts').then(({ PixiBoard }) => PixiBoard.create(canvas.current!, size)).then(board => {
      if (cancelled) { board.destroy(); return }
      created = board
      pixi.current = board
      Object.assign(window, { beholderBoard: board })
      setReady(true)
    }).catch(error => console.error('board renderer', error))
    return () => {
      cancelled = true
      created?.destroy()
      pixi.current = undefined
    }
  }, [])
  useEffect(() => { if (ready) pixi.current!.resize(size) }, [ready, size])
  useEffect(() => {
    if (ready) pixi.current!.setMotionPreference(reduceMotion || matchMedia('(prefers-reduced-motion: reduce)').matches)
  }, [ready, reduceMotion])
  useEffect(() => {
    if (ready) pixi.current!.setView({ camera, zoom }, gridSpec, transformNow, showGrid, Boolean(map), size)
  }, [ready, camera, zoom, size, gridSpec.cell, gridSpec.originX, gridSpec.originY, showGrid, map])
  useEffect(() => { if (ready) pixi.current!.setMap(map) }, [ready, map])
  useEffect(() => {
    if (!ready) return
    const preview = painting && visionTool === 'terrain' ? [...painting] : []
    const cleared = painting && visionTool === 'terrainClear' ? painting : undefined
    pixi.current!.setTerrain([...(scene.terrain ?? []).filter(cell => !cleared?.has(cell)), ...preview])
  }, [ready, scene.terrain, painting, visionTool, detailZoom, gridSpec.cell, gridSpec.originX, gridSpec.originY])
  useEffect(() => {
    const effect = scene.areaEffect
    if (!ready || !effect || seenArea.current === effect.at) return
    const fresh = seenArea.current !== undefined || Date.now() - effect.at < 1500
    seenArea.current = effect.at
    if (fresh) pixi.current!.areaBurst(areaOutline(effect.area), damageKinds[effect.kind][1])
  }, [ready, scene.areaEffect?.at])
  useEffect(() => {
    if (!ready) return
    const board = pixi.current!
    board.setDetail(detailZoom)
    const ready2 = (picture?: HTMLImageElement) => picture && picture.complete && picture.naturalWidth ? picture : undefined
    // 0.21: draw by layer (background, board, DM); the background may sit above the tokens.
    const settings = scene.layers
    const objects: ObjectLook[] = sortByLayer(scene.objects ?? []).map(object => {
      const at = objectDraft?.id === object.id ? objectDraft.to : object
      const picture = ready2(object.image ? images.current.get(object.image) : undefined)
      return {
        id: object.id, x: at.x, y: at.y, width: object.width, height: object.height, name: object.name,
        color: objectColors[object.kind], picture, contained: Boolean(object.image && sceneArtByImage(object.image)),
        faded: object.kind === 'structure' && object.hp <= 0, selected: selectedObject === object.id || objectGroup.includes(object.id),
        hp: object.kind === 'structure' && object.hp > 0 ? { hp: object.hp, maxHp: object.maxHp } : undefined,
        top: Boolean(settings?.backgroundAbove && layerOf(object) === 'background'),
        rotation: shapeDraft?.id === object.id && shapeDraft.rotation !== undefined ? shapeDraft.rotation : object.rotation, flip: object.flip,
        ...(shapeDraft?.id === object.id && shapeDraft.feet ? { width: shapeDraft.feet.width / 5, height: shapeDraft.feet.height / 5,
          x: at.x + (shapeDraft.anchor?.dx ?? 0) / 5, y: at.y + (shapeDraft.anchor?.dy ?? 0) / 5 } : {}),
        hiddenTag: dm && hiddenLayer(settings, layerOf(object)), nameHidden: object.nameHidden
      }
    })
    const tokens: TokenLook[] = sortByLayer(scene.tokens).map(token => {
      const index = scene.tokens.indexOf(token)
      const veiled = hiddenLayer(settings, layerOf(token))
      const at = draft?.find(item => item.id === token.id)?.to ?? token
      const actor = creature(token)
      const affected = Boolean(outline && areaContains(outline, { x: token.x + span(token) / 2, y: token.y + span(token) / 2 }))
      // AC changes show on the AC shield, not as another icon.
      const conditions = actor ? rankConditions(activeConditions(actor)).filter(item => item.name !== 'AC') : []
      const waiting = actor?.effects?.some(effect => effect.pending)
      // 0.20: the most limiting conditions as an icon ring (4 on a large token, 2 small, 1 far out), then "+N".
      const across = gridCell * detailZoom * span(token)
      const room = across >= 72 ? 4 : across >= 40 ? 2 : 1
      const marks: MarkLook[] = conditions.slice(0, room).map(item => ({ text: conditionGlyph(item.name), image: conditionImage(item.name) }))
      if (conditions.length > room) marks.push({ text: '+' + (conditions.length - room) })
      if (waiting) marks.unshift({ text: '!', alert: true })
      // On a layer players do not see: faded, and tagged for the DM.
      if (veiled && dm) marks.unshift({ text: 'DM' })
      // AC only when this seat may know it (players: player characters and their own creatures).
      const armor = actor && actor.ac !== undefined ? acOf({ ac: actor.ac, effects: actor.effects }) : undefined
      const picked = Boolean(targeting?.picked.includes(token.actorId))
      const highlighted = picked || affected || targetId === token.actorId || group.includes(token.id) || selected === token.actorId
      return {
        id: token.id, x: at.x, y: at.y, span: span(token),
        name: actor?.name ?? '?', initials: actor ? tokenInitials(actor.name) : '?',
        portrait: ready2(actor?.portrait ? images.current.get(actor.portrait) : undefined),
        monsterArt: Boolean(actor?.portrait && isMonsterArt(actor.portrait)),
        ring: picked ? '#ffd08a' : affected || targetId === token.actorId ? '#ff9e88' : group.includes(token.id) ? '#9fc4f0' : current === token.actorId ? '#ffd08a' : selected === token.actorId ? '#e0b878' : tokenColor(index),
        ringWidth: highlighted ? 4 : 2, current: current === token.actorId, main: mainTokenId === token.id,
        faint: veiled || Boolean(actor && hasCondition(actor, 'Invisible')),
        hp: actor ? { hp: actor.hp, maxHp: actor.maxHp, temp: actor.tempHp, foe: actor.kind === 'monster' } : undefined, marks,
        ac: armor !== undefined && actor ? { value: armor, changed: armor > actor.ac! ? 1 : armor < actor.ac! ? -1 : 0 } : undefined,
        look: (() => {
          const draftHere = shapeDraft?.id === token.id ? shapeDraft : undefined
          const size = draftHere?.feet?.width ?? token.size
          const rotation = draftHere?.rotation ?? token.rotation
          return size || rotation || token.flip ? { span: size ? size / 5 : undefined, rotation, flip: token.flip } : undefined
        })()
      }
    })
    board.setObjects(objects)
    board.setTokens(tokens)
    const inUse = new Set([map, ...tokens.map(item => item.portrait), ...objects.map(item => item.picture), ...tokens.flatMap(item => item.marks.map(mark => mark.image))].filter((item): item is HTMLImageElement => Boolean(item)))
    board.prune(inUse)
  }, [ready, scene, room.publicActors, selected, targetId, mainTokenId, draft, objectDraft, shapeDraft, damageTick, selectedObject, objectGroup, group, imageRevision, outline, map, detailZoom, gridSpec.cell, gridSpec.originX, gridSpec.originY, targeting?.picked.join(',')])
  useEffect(() => {
    if (!ready) return
    const areas = outline ? [{ shape: outline, color: '#ffb384' }] : []
    // 0.31: the acting creature's range while it picks targets (long range as a second, fainter ring).
    const origin = targeting && scene.tokens.find(token => token.actorId === targeting.actorId)
    if (origin) {
      const center = { x: origin.x + span(origin) / 2, y: origin.y + span(origin) / 2 }
      const near = targeting.normal ?? targeting.reach
      if (targeting.long && targeting.long !== near) areas.push({ shape: { center, radius: targeting.long / 5 + span(origin) / 2 }, color: '#8a6532' })
      if (near) areas.push({ shape: { center, radius: near / 5 + span(origin) / 2 }, color: '#e0b878' })
    }
    pixi.current!.setOverlay({
      areas, dropCell,
      ruler: ruler && { ...ruler, feet: rulerFeet(ruler.from, ruler.to) },
      selection: selection && bounds(selection.from, selection.to),
      calibration: calibration && bounds(calibration.from, calibration.to)
    })
  }, [ready, outline, dropCell, ruler, selection, calibration, Math.round(zoom * 16), gridSpec.cell, gridSpec.originX, gridSpec.originY, targeting?.actorId, targeting?.reach, targeting?.normal, targeting?.long, scene.tokens])

  // Doors this seat can click: all of them for the DM, known ones for players (seen or explored, never secret).
  const knownCells = new Set([...(scene.view?.visible ?? []), ...(scene.view?.explored ?? [])])
  const knownDoors = (scene.vision?.walls ?? []).filter(wall => wall.door && (dm || !scene.vision?.enabled || knownDoor(wall, knownCells)))
  /** A player opens or shuts a door with their selected token, else their main token, else any token of theirs here. */
  async function useDoor(wall: Wall) {
    if (!command || !wall.door) return
    if (dm) return command({ type: 'doorSettings', wallId: wall.id, door: { open: !wall.door.open } })
    const mine = scene.tokens.filter(token => room.actors.some(actor => actor.id === token.actorId))
    const actorId = mine.find(token => token.actorId === selected)?.actorId ?? mine.find(token => token.id === mainTokenId)?.actorId ?? mine[0]?.actorId
    if (!actorId) return
    return command(wall.door.locked ? { type: 'pickDoor', wallId: wall.id, actorId } : { type: 'door', wallId: wall.id, actorId, open: !wall.door.open })
  }
  useEffect(() => {
    if (!ready) return
    const vision = scene.vision
    const player = !dm && vision?.enabled && scene.view
    const watched = dm && viewAs && vision?.enabled ? playerView(served, room.actors, viewAs) : undefined
    const fog = player ? {
      visible: new Set(scene.view!.visible), dimmed: new Set(scene.view!.dimmed), darkvision: new Set(scene.view!.darkvision),
      explored: new Set(scene.view!.explored), opaque: true
    } : watched ? { ...watched, explored: new Set(vision?.explored?.[viewAs] ?? []), opaque: false } : undefined
    const draftById = new Map((wallDraft ?? []).map(wall => [wall.id, wall]))
    const shown = (list: Wall[]) => wallDraft ? list.map(wall => draftById.has(wall.id) ? { ...wall, ...draftById.get(wall.id)! } : wall) : list
    pixi.current!.setVision({
      fog, walls: dm ? shown(vision?.walls ?? []) : [], showWalls: dm,
      doors: dm ? shown(knownDoors) : knownDoors,
      selectedWalls: dm ? wallSel : undefined, box: dm ? wallBox : undefined,
      lights: dm ? vision?.lights ?? [] : [],
      darkness: dm && visionOpen ? { dark: [...(vision?.darkness ?? []), ...(painting && visionTool === 'dark' ? painting : [])],
        magic: [...(vision?.magicDarkness ?? []), ...(painting && visionTool === 'magic' ? painting : [])] } : undefined,
      drawing, cursor
    })
  }, [ready, scene.vision, scene.view, served.tokens, room.actors, viewAs, visionOpen, visionTool, painting, drawing, cursor, wallSel, wallDraft, wallBox, detailZoom, gridSpec.cell, gridSpec.originX, gridSpec.originY])

  function pointer(event: { clientX: number; clientY: number; currentTarget: Element }) {
    const rect = event.currentTarget.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }
  function canMove(token: Token) {
    return dm || room.actors.some(actor => actor.id === token.actorId)
  }
  // 0.21: pieces on a locked layer cannot be picked: clicks fall through to what is below (or pan the board).
  function objectAt(point: Point) {
    return pieceAt(transformNow, (scene.objects ?? []).filter(object => !isLocked(scene.layers, object)), point, object => object)
  }
  function tokenAt(point: Point) {
    return pieceAt(transformNow, scene.tokens.filter(token => !isLocked(scene.layers, token)), point, token => ({ width: span(token), height: span(token) }))
  }
  function openMenuAt(point: Point) {
    const token = tokenAt(point)
    const object = token ? undefined : objectAt(point)
    if (token) {
      select(token.actorId)
      setSelectedObject(undefined)
      if (!group.includes(token.id)) { setGroup([token.id]); setObjectGroup([]) }
    } else if (object && !objectGroup.includes(object.id)) {
      select('')
      setGroup([])
      setObjectGroup([])
      setSelectedObject(object.id)
    }
    setMenu({ pixel: point, cell: cell(point), token, object })
  }
  const sized = (area: Area) => areaSize ? sizedArea(area, areaSize) : area
  function cancelGesture() {
    clearTimeout(longPress.current)
    gesture.current = null
    setDraft(undefined)
    setObjectDraft(undefined)
    setSelection(undefined)
    setAreaDraft(undefined)
    setPressed(undefined)
  }

  function down(event: PointerEvent<HTMLCanvasElement>) {
    touching.current = event.pointerType === 'touch'
    if (event.pointerType === 'mouse' && event.button !== 0 && event.button !== 1) return
    const point = pointer(event)
    pointers.current.set(event.pointerId, point)
    event.currentTarget.setPointerCapture(event.pointerId)
    // Second finger: the gesture becomes a pinch (zoom + pan).
    if (pointers.current.size === 2) {
      cancelGesture()
      const [[idA, a], [idB, b]] = [...pointers.current.entries()]
      pinch.current = { a, b, ids: [idA, idB], ...transform.current }
      return
    }
    if (pointers.current.size > 2) return
    const pan = event.button === 1 || spaceHeld.current
    if (pan) event.preventDefault()
    if (targeting && !pan && !place) {
      const token = tokenAt(point)
      // The pick may send the action, so a press alone is not enough: a drag pans and a second finger zooms, and neither picks.
      if (token) { gesture.current = { from: point, camera, mode: 'pan', tokens: [], moved: false, token, aim: token.actorId }; return }
    }
    if (areaKind && !pan && !place) {
      gesture.current = { from: point, camera, mode: 'area', tokens: [], moved: false }
      setAreaDraft(sized({ kind: areaKind, from: areaPoint(point), to: areaPoint(point) }))
      return
    }
    if (calibrate && !pan) {
      gesture.current = { from: point, camera, mode: 'calibrate', tokens: [], moved: false }
      setCalibration({ from: point, to: point })
      return
    }
    if (place && tool === 'token' && !pan) { place(cell(point)); return }
    const spot = transformNow.at(point)
    if (dm && visionTool && command && !pan) {
      const walls = scene.vision?.walls ?? []
      if (visionTool === 'select') {
        // Grab an end, else a wall's body (Shift adds it to the selection), else start a selection box.
        const end = wallEndAt(walls, spot, wallSel)
        const hit = end ? undefined : wallAt(walls, spot)
        if (end) {
          if (!wallSel.includes(end.wallId) && !event.shiftKey) setWallSel([end.wallId])
          gesture.current = { from: point, camera, mode: 'wall', tokens: [], moved: false, wall: end, spot }
        } else if (hit) {
          const next = event.shiftKey ? wallSel.includes(hit.id) ? wallSel.filter(id => id !== hit.id) : [...wallSel, hit.id]
            : wallSel.includes(hit.id) ? wallSel : [hit.id]
          setWallSel(next)
          gesture.current = { from: point, camera, mode: 'wall', tokens: [], moved: false, wall: { kind: 'body' }, spot }
        } else {
          if (!event.shiftKey) setWallSel([])
          gesture.current = { from: point, camera, mode: 'wallBox', tokens: [], moved: false, spot }
          setWallBox({ from: spot, to: spot })
        }
        return
      }
      if (visionTool === 'wall' || visionTool === 'door') {
        const corner = snapCorner(spot, event.shiftKey)
        const last = drawing.at(-1)
        if (!last) setDrawing([corner])
        else if (last.x !== corner.x || last.y !== corner.y) {
          void command({ type: 'walls', add: [{ a: last, b: corner, door: visionTool === 'door' }] })
          setDrawing(visionTool === 'wall' ? [corner] : [])
        }
      } else if (visionTool === 'light') {
        const existing = lightAt(scene.vision?.lights ?? [], spot)
        void command(existing ? { type: 'lights', toggle: existing.id } : { type: 'lights', add: { x: Math.floor(spot.x) + .5, y: Math.floor(spot.y) + .5 } })
      } else if (visionTool === 'erase') {
        const wall = wallAt(walls, spot)
        const light = wall ? undefined : lightAt(scene.vision?.lights ?? [], spot)
        if (wall) void command({ type: 'walls', remove: [wall.id] })
        else if (light) void command({ type: 'lights', remove: light.id })
      } else {
        gesture.current = { from: point, camera, mode: 'paint', tokens: [], moved: false }
        setPainting(strokeCells(spot, spot))
      }
      return
    }
    // Doors open and shut with a click on their handle (players: the nearest of their own tokens does it).
    const door = !pan && tool === 'token' && command ? doorAt(knownDoors, spot) : undefined
    if (door) {
      void useDoor(door)
      return
    }
    const measure = tool === 'measure' && !pan
    if (measure) setRuler({ from: cell(point), to: cell(point) })
    else setRuler(undefined)
    const token = !pan && !measure ? tokenAt(point) : undefined
    const object = !pan && !measure && !token ? objectAt(point) : undefined
    let mode: Mode = pan ? 'pan' : measure ? 'measure' : 'pan'
    if (token) {
      // A card about to show, or showing, would lie over where the token goes.
      clearTimeout(hoverTimer.current)
      if (!hover?.held) setHover(undefined)
      setPressed(token.actorId)
      // Picked when let go (`up`): the Action Bar and the panels that follow the pick would hold up the drag's first step.
      setSelectedObject(undefined)
      if (!group.includes(token.id)) { setGroup([token.id]); setObjectGroup([]) }
      mode = canMove(token) ? 'move' : 'pan'
    } else if (object) {
      select('')
      setGroup([])
      setObjectGroup([])
      setSelectedObject(object.id)
      mode = (dm || object.temp) && moveObject ? 'object' : 'pan'
    } else if (!pan && !measure && event.shiftKey) mode = 'select'
    const tokens = mode === 'move' && token
      ? group.includes(token.id) ? scene.tokens.filter(item => group.includes(item.id) && canMove(item)) : [token]
      : []
    gesture.current = { from: point, camera, mode, tokens, moved: false, token, object }
    if (mode === 'pan' && !pan && !token && !object && tool === 'token' && event.pointerType !== 'touch') {
      // Press and hold on empty map, then drag: a selection box. A quick drag still pans.
      clearTimeout(longPress.current)
      longPress.current = setTimeout(() => {
        const action = gesture.current
        if (action && !action.moved && action.mode === 'pan') {
          action.mode = 'select'
          setSelection({ from: action.from, to: action.from })
        }
      }, holdToSelectMs)
    }
    if (event.pointerType === 'touch') {
      clearTimeout(longPress.current)
      longPress.current = setTimeout(() => {
        if (gesture.current && !gesture.current.moved) {
          if (gesture.current.token) select(gesture.current.token.actorId)
          cancelGesture()
          openMenuAt(point)
        }
      }, longPressMs)
    }
  }
  function drag(event: PointerEvent<HTMLCanvasElement>) {
    if (drawing.length) setCursor(snapCorner(transformNow.at(pointer(event)), event.shiftKey))
    if (!pointers.current.has(event.pointerId)) return
    const point = pointer(event)
    if (gesture.current?.mode === 'paint') {
      const from = transformNow.at(gesture.current.from)
      const to = transformNow.at(point)
      gesture.current.from = point
      setPainting(current => new Set([...(current ?? []), ...strokeCells(from, to)]))
      return
    }
    pointers.current.set(event.pointerId, point)
    const pinching = pinch.current
    if (pinching) {
      const a = pointers.current.get(pinching.ids[0])
      const b = pointers.current.get(pinching.ids[1])
      if (a && b) {
        const next = pinchView(pinching, a, b)
        view(next.camera, next.zoom)
      }
      return
    }
    const action = gesture.current
    if (!action) return
    const dx = point.x - action.from.x
    const dy = point.y - action.from.y
    if (!action.moved && Math.hypot(dx, dy) > dragThreshold) {
      action.moved = true
      clearTimeout(longPress.current)
    }
    if (action.mode === 'wall' && action.wall && action.spot) {
      const spot = transformNow.at(point)
      const walls = scene.vision?.walls ?? []
      // A body drag moves the walls selected when it began (the click may have just selected one).
      const grabbed = action.wall
      const selection = grabbed.kind === 'end' ? (wallSel.includes(grabbed.wallId) ? wallSel : [grabbed.wallId])
        : wallSel.length ? wallSel : (() => { const hit = wallAt(walls, action.spot!); return hit ? [hit.id] : [] })()
      setWallDraft(action.moved ? wallEdit(walls, selection, grabbed, grabbed.kind === 'end'
        ? { to: snapCorner(spot, event.shiftKey) }
        : { delta: { x: Math.round(spot.x - action.spot.x), y: Math.round(spot.y - action.spot.y) } }, event.altKey) : undefined)
      return
    }
    if (action.mode === 'wallBox' && action.spot) { setWallBox({ from: action.spot, to: transformNow.at(point) }); return }
    if (action.mode === 'area' && areaKind) setAreaDraft(sized({ kind: areaKind, from: areaPoint(action.from), to: areaPoint(point) }))
    else if (action.mode === 'measure') setRuler({ from: cell(action.from), to: cell(point) })
    else if (action.mode === 'select') setSelection({ from: action.from, to: point })
    else if (action.mode === 'calibrate') setCalibration({ from: action.from, to: point })
    else if (action.mode === 'move') {
      const step = action.tokens.every(token => span(token) === .5) ? .5 : 1
      action.delta = { x: Math.round(dx / grid / step) * step, y: Math.round(dy / grid / step) * step }
      setDraft(carried(action.tokens, action.delta))
    } else if (action.mode === 'object' && action.object) {
      action.delta = { x: Math.round(dx / grid), y: Math.round(dy / grid) }
      setObjectDraft(carried([action.object], action.delta)[0])
    } else if (action.moved) {
      setPanning(true)
      view({ x: action.camera.x + dx, y: action.camera.y + dy }, transform.current.zoom)
    }
  }
  function up(event: PointerEvent<HTMLCanvasElement>) {
    pointers.current.delete(event.pointerId)
    clearTimeout(longPress.current)
    if (pinch.current) {
      if (pointers.current.size < 2) pinch.current = null
      gesture.current = null
      return
    }
    const action = gesture.current
    if (action?.aim && !action.moved) targeting?.pick(action.aim)
    if (action?.mode === 'wall') {
      if (wallDraft?.length && command) void command({ type: 'walls', move: wallDraft })
      setWallDraft(undefined)
    } else if (action?.mode === 'wallBox' && wallBox) {
      const found = wallsIn(scene.vision?.walls ?? [], wallBox.from, wallBox.to).map(wall => wall.id)
      setWallSel(current => [...new Set([...current, ...found])])
      setWallBox(undefined)
    } else if (action?.mode === 'paint' && painting && command) {
      void command(visionTool === 'terrain' || visionTool === 'terrainClear'
        ? { type: 'terrain', cells: [...painting], mode: visionTool === 'terrain' ? 'difficult' : 'clear' }
        : { type: 'darkness', cells: [...painting], mode: visionTool === 'magic' ? 'magic' : visionTool === 'dark' ? 'dark' : 'clear' })
      setPainting(undefined)
    } else if (action?.mode === 'area' && areaKind) {
      const area = sized({ kind: areaKind, from: areaPoint(action.from), to: areaPoint(pointer(event)) })
      if (validArea(area)) onArea?.(area)
      setAreaDraft(undefined)
    } else if (action?.mode === 'move' && action.delta && (action.delta.x || action.delta.y)) {
      // One token of yours let go over an enemy: that is an attack, not a move (the token stays put).
      const dragged = action.tokens.length === 1 ? action.tokens[0] : undefined
      const landing = dragged && { x: dragged.x + action.delta.x + span(dragged) / 2, y: dragged.y + action.delta.y + span(dragged) / 2 }
      const foe = dragged && landing && attackDrop ? scene.tokens.find(token => token.id !== dragged.id &&
        landing.x >= token.x && landing.x < token.x + span(token) && landing.y >= token.y && landing.y < token.y + span(token) &&
        (dm || !room.actors.some(actor => actor.id === token.actorId))) : undefined
      if (dragged && foe && attackDrop) attackDrop(dragged.actorId, foe.actorId)
      else move(carried(action.tokens, action.delta))
    } else if (action?.mode === 'object' && action.object && action.delta && (action.delta.x || action.delta.y)) {
      moveObject?.(carried([action.object], action.delta)[0])
    } else if (action?.mode === 'calibrate' && calibrate) {
      const rect = bounds(action.from, pointer(event))
      const view = transform.current
      if (rect.width > 4 && rect.height > 4) calibrate({ x: (rect.x - view.camera.x) / view.zoom, y: (rect.y - view.camera.y) / view.zoom, width: rect.width / view.zoom, height: rect.height / view.zoom })
      setCalibration(undefined)
    } else if (action?.mode === 'select') {
      const rect = bounds(action.from, pointer(event))
      const found = piecesIn(transformNow, scene.tokens, rect, token => ({ width: span(token), height: span(token) })).slice(0, 100)
      const objects = piecesIn(transformNow, scene.objects ?? [], rect, object => object).slice(0, 100 - found.length)
      setGroup(found.map(token => token.id))
      setObjectGroup(objects.map(object => object.id))
      setSelectedObject(found.length === 0 && objects.length === 1 ? objects[0].id : undefined)
      select(found[0]?.actorId ?? '')
    } else if (action?.mode === 'pan' && !action.moved && !action.token && !action.object && !spaceHeld.current) {
      // A click on empty map clears the selection.
      setGroup([])
      setObjectGroup([])
      setSelectedObject(undefined)
      select('')
    }
    if (!spaceHeld.current) setPanning(false)
    if (action?.token && !action.aim && (!action.moved || action.mode === 'move')) select(action.token.actorId)
    setPressed(undefined)
    if (action?.token && !action.aim) {
      const { actorId } = action.token
      const away = action.moved && (action.mode === 'move' || actorId === selected)
      if (away || !action.moved) setDragged(ids => [...ids.filter(id => id !== actorId), ...(away ? [actorId] : [])])
    }
    gesture.current = null
    setDraft(undefined)
    setObjectDraft(undefined)
    setSelection(undefined)
  }

  const center = { x: size.x / 2, y: size.y / 2 }
  const doorActions = (wall: Wall): Action[] => {
    const state = wall.door!
    const set = (door: Record<string, unknown> | null) => void command?.({ type: 'doorSettings', wallId: wall.id, door })
    return [
      { label: state.open ? 'ปิดประตู' : 'เปิดประตู', run: () => set({ open: !state.open }), disabled: state.locked },
      { label: state.locked ? 'ปลดล็อก' : 'ล็อกประตู', run: () => set({ locked: !state.locked }) },
      ...[10, 15, 20].map(dc => ({ label: 'DC สะเดาะ ' + dc + (state.dc === dc ? ' ✓' : ''), run: () => set({ dc }) })),
      { label: state.secret ? 'เปิดเผยประตูลับ' : 'ทำเป็นประตูลับ', run: () => set({ secret: !state.secret }) },
      { label: 'เปลี่ยนเป็นผนัง', run: () => set(null) }
    ]
  }
  // 0.14: a token carrying a lit Bullseye Lantern can be turned 45° at a time (moving also turns it).
  const lanternActions = (token?: Token): Action[] => {
    const sheet = token && room.actors.find(actor => actor.id === token.actorId)
    if (!token || !sheet || !command || !(dm || controlsActor(sheet, room.me.id)) || !visionOf(sheet).light?.cone) return []
    const turn = (step: number) => void command({ type: 'face', tokenId: token.id, facing: (((token.facing ?? 0) + step) % 360 + 360) % 360 })
    const arrows = ['→', '↘', '↓', '↙', '←', '↖', '↑', '↗']
    const now = arrows[Math.round((token.facing ?? 0) / 45) % 8]
    return [{ label: 'หมุนโคมตามเข็ม ' + now + ' ↻', run: () => turn(45) }, { label: 'หมุนโคมทวนเข็ม ' + now + ' ↺', run: () => turn(-45) }]
  }
  const boardActions: Action[] = menu?.door ? doorActions(menu.door) : menu ? [
    ...(menu.token && touching.current ? [{ label: 'ดูการ์ดสรุป', run: () => {
      clearTimeout(hoverTimer.current)
      setHover({ tokenId: menu.token!.id, held: true })
    } }] : []),
    ...actions(menu.token, menu.cell, menu.object),
    ...lanternActions(menu.token),
    ...(menu.token || menu.object ? [] : [
      { label: 'วัดระยะ', run: () => setTool('measure') },
      { label: 'พอดีกระดาน', run: fit }
    ])
  ] : []

  // The selection bar: what you can do with the selected token or object, without a right-click.
  const selectedToken = scene.tokens.find(token => token.actorId === selected)
  const barObject = !selectedToken && selectedObject ? scene.objects?.find(object => object.id === selectedObject) : undefined
  const barTarget = selectedToken ?? barObject
  const selectionCount = group.length + objectGroup.length
  const heldCard = Boolean(hover?.held && scene.tokens.some(token => token.id === hover.tokenId))
  const showBar = Boolean(barTarget && !(selectedToken && [pressed, ...dragged].includes(selectedToken.actorId)) && !menu && !heldCard && !place && !areaKind && !targeting && selectionCount <= 1 && !draft && !objectDraft)
  const barActions = showBar ? actions(selectedToken, selectedToken ? { x: selectedToken.x, y: selectedToken.y } : { x: barObject!.x, y: barObject!.y }, barObject) : []
  const barActor = selectedToken && creature(selectedToken)
  const barSheet = selectedToken && room.actors.find(actor => actor.id === selectedToken.actorId)
  // Movement this turn: feet used against Speed for the creature whose turn it is (shown on its bar and while dragging it).
  const encumbrance = room.settings?.encumbrance !== false
  const budget = (token: Token | undefined, extra = 0) => {
    const sheet = token && room.actors.find(actor => actor.id === token.actorId)
    if (!token || !sheet || scene.combat?.order[scene.combat.turn]?.actorId !== token.actorId) return undefined
    const used = feetMoved(scene, token.actorId) + extra
    return { used, speed: speedAllowance(sheet, scene.combat, encumbrance), reasons: speedReasons(sheet, encumbrance) }
  }
  const barBudget = budget(selectedToken)
  /** Feet for the drag, plus the way to where it was picked up when the server has not counted that drop yet. */
  function legs(token: Token, { from, to }: Dropped) {
    const actor = room.actors.find(item => item.id === token.actorId)
    return moveCost(scene, actor, token, from) + moveCost(scene, actor, from, to)
  }
  const held = draft?.length === 1 ? draft[0] : undefined
  const dragging = held && served.tokens.find(token => token.id === held.id)
  const dragBudget = dragging && held ? budget(dragging, legs(dragging, held)) : undefined
  // One-click conditions on the token bar (the DM, or the token's owner).
  const [conditionsOpen, setConditionsOpen] = useState(false)
  const [acOpen, setAcOpen] = useState(false)
  // 0.21: the DM moves the picked piece to another layer, or reveals a hidden creature in one click.
  const [layerOpen, setLayerOpen] = useState(false)
  useEffect(() => setLayerOpen(false), [selected, selectedObject])
  const barPiece = selectedToken ?? barObject
  // 0.22: resize / rotate / mirror the picked piece (the look only). Owners and the DM for tokens; objects as dragging.
  const [shapeOpen, setShapeOpen] = useState(false)
  useEffect(() => setShapeOpen(false), [selected, selectedObject])
  const canShape = Boolean(command && barPiece && !isLocked(scene.layers, barPiece) &&
    (selectedToken ? canMove(selectedToken) : dm || Boolean(barObject?.temp)))
  function reshape(patch: Record<string, unknown>) {
    if (!command || !barPiece) return
    void command({ type: 'transform', ...(selectedToken ? { tokenId: selectedToken.id } : { objectId: barObject!.id }), ...patch })
  }
  const moveLayer = (layer: Layer, tokenIds: string[], objectIds: string[]) =>
    command && void command({ type: 'setLayer', layer, ...(tokenIds.length ? { tokenIds } : {}), ...(objectIds.length ? { objectIds } : {}) })
  const hideNames = (objectIds: string[], hidden: boolean) => command && void command({ type: 'objectNames', objectIds, hidden })
  const groupNamed = scene.objects?.some(object => objectGroup.includes(object.id) && !object.nameHidden) ?? false
  useEffect(() => { setConditionsOpen(false); setAcOpen(false) }, [selected])
  // 0.20: the owner (or the DM) changes AC for a while from the wheel.
  const canAc = Boolean(command && barSheet && (dm || controlsActor(barSheet, room.me.id)))
  // The hover card stays while the pointer is on it.
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const onCard = useRef(false)
  const [aimAt, setAimAt] = useState<string>()
  function hoverAt(event: PointerEvent<HTMLCanvasElement>) {
    if (event.pointerType !== 'mouse' || pointers.current.size) return
    const point = pointer(event)
    const token = tokenAt(point)
    if (targeting) { setAimAt(token?.actorId); return }
    clearTimeout(hoverTimer.current)
    if (token?.id === hover?.tokenId) return
    hoverTimer.current = setTimeout(() => {
      if (onCard.current) return
      setHover(token ? { tokenId: token.id } : undefined)
    }, token ? 450 : 250)
  }
  useEffect(() => () => clearTimeout(hoverTimer.current), [])
  // 0.20: Esc also closes the token wheel (the wheel grew an AC command and covers more of the map).
  // Registered once, reading the latest selection from a ref: the table re-renders during the same Esc press,
  // and a listener swapped out mid-event would never run.
  const latestPick = useRef({ selected, select })
  latestPick.current = { selected, select }
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('.scrim') || editableTarget(event.target)) return
      setHover(undefined)
      if (latestPick.current.selected) latestPick.current.select('')
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [])
  // 0.32: no card while picking targets — it would sit over the creatures being clicked.
  const hoverToken = hover && !menu && !draft && !targeting ? scene.tokens.find(token => token.id === hover.tokenId) : undefined
  const canCondition = Boolean(command && barSheet && (dm || controlsActor(barSheet, room.me.id)))
  function toggleCondition(name: string) {
    if (!barSheet || !command) return
    const list = parseConditions(barSheet.conditions)
    const has = list.some(item => item.name === name)
    void command({ type: 'conditions', actorId: barSheet.id, conditions: has ? list.filter(item => item.name !== name) : [...list, { name }], base: barSheet })
  }

  useEffect(() => {
    const track = (event: MouseEvent) => { mouse.current = { x: event.clientX, y: event.clientY } }
    const clear = () => { mouse.current = undefined }
    window.addEventListener('mousemove', track)
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('mousemove', track)
      window.removeEventListener('blur', clear)
    }
  }, [])
  useEffect(() => {
    // Delete / Backspace removes the selected walls (capture phase, so the token shortcuts never see it).
    if (visionTool !== 'select' || !wallSel.length || !command) return
    const remove = (event: KeyboardEvent) => {
      if ((event.key !== 'Delete' && event.key !== 'Backspace') || editableTarget(event.target) || document.querySelector('.scrim')) return
      event.preventDefault()
      event.stopPropagation()
      void command({ type: 'walls', remove: wallSel })
      setWallSel([])
    }
    window.addEventListener('keydown', remove, true)
    return () => window.removeEventListener('keydown', remove, true)
  }, [visionTool, wallSel, command])
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.shiftKey ||
        !(event.ctrlKey || event.metaKey) || editableTarget(event.target) || document.querySelector('.scrim') ||
        window.getSelection()?.isCollapsed === false) return
      const key = event.key.toLowerCase()
      if (key === 'c') {
        const tokenIds = group.length ? group : selectedToken && !selectedObject && !objectGroup.length ? [selectedToken.id] : []
        const objectIds = objectGroup.length ? objectGroup : selectedObject ? [selectedObject] : []
        if (!tokenIds.length && !objectIds.length) return
        event.preventDefault()
        copy(tokenIds, objectIds)
      } else if (key === 'v') {
        event.preventDefault()
        const point = mouse.current
        const element = canvas.current
        const onBoard = point && element && document.elementFromPoint(point.x, point.y) === element
        paste(onBoard ? cell(pointer({ clientX: point.x, clientY: point.y, currentTarget: element })) : undefined)
      }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  })

  void damageTick
  return <section className="board">
    <canvas ref={canvas} className={'board-canvas' + (areaKind || calibrate ? ' drawing-aoe' : '') + (panning ? ' panning' : '') + (tool === 'measure' ? ' measuring' : '')}
      tabIndex={0} aria-label="กระดานแผนที่" data-camera={Math.round(camera.x) + ',' + Math.round(camera.y)} data-zoom={zoom}
      data-renderer={ready ? 'pixi' : 'loading'} onPointerDown={event => { setHover(undefined); down(event) }} onPointerMove={event => { hoverAt(event); drag(event) }} onPointerUp={up}
      onPointerLeave={() => { clearTimeout(hoverTimer.current); hoverTimer.current = setTimeout(() => { if (!onCard.current) setHover(undefined) }, 250) }}
      onContextMenu={event => {
        event.preventDefault()
        if (drawing.length) { setDrawing([]); setCursor(undefined); return }
        const doorHere = dm && command ? doorAt(scene.vision?.walls ?? [], transformNow.at(pointer(event))) : undefined
        if (doorHere) {
          const rect = event.currentTarget.getBoundingClientRect()
          setMenu({ pixel: { x: event.clientX - rect.left, y: event.clientY - rect.top }, cell: cell(pointer(event)), door: doorHere })
          return
        }
        cancelGesture()
        const rect = event.currentTarget.getBoundingClientRect()
        openMenuAt(event.clientX || event.clientY ? { x: event.clientX - rect.left, y: event.clientY - rect.top } : center)
      }}
      onPointerCancel={event => { pointers.current.delete(event.pointerId); pinch.current = null; cancelGesture() }}
      onDragOver={event => {
        if (!drop || !carriesToken(event)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
        const next = cell(pointer(event))
        setDropCell(previous => previous?.x === next.x && previous.y === next.y ? previous : next)
      }}
      onDragLeave={() => setDropCell(undefined)}
      onDrop={event => {
        setDropCell(undefined)
        const payload = drop && readTokenDrag(event)
        if (!payload) return
        event.preventDefault()
        drop(payload, cell(pointer(event)))
      }} />
    {(scene.damageEvents ?? []).filter(event => {
      // Shown from its paced moment for 2.4 s (events from before this board opened are not replayed).
      const from = landed[event.id]
      return from !== undefined && from > 0 && Date.now() >= from && Date.now() - from < 2400
    }).map(event => {
      const token = scene.tokens.find(item => item.actorId === event.actorId)
      if (!token) return null
      const position = pixel({ x: token.x + span(token) / 2, y: token.y })
      const [label, color] = damageKinds[event.kind]
      return <span key={event.id} className="floating-damage" style={{ left: position.x, top: position.y, color }}
        aria-label={'เสีย HP ' + event.amount + ' · ' + label}>−{event.amount}</span>
    })}
    <div className="board-tools" role="toolbar" aria-label="เครื่องมือกระดาน" {...toolsMovable}>
      <MoveHandle id="board-tools" label="แถบเครื่องมือกระดาน" />
      <button aria-label="เลือก Token" aria-pressed={tool === 'token'} onClick={() => setTool('token')} title="เลือกและลาก Token (V) · ลากที่ว่างเพื่อเลื่อนกระดาน · กดค้างแล้วลาก (หรือ Shift+ลาก) เพื่อครอบหลายตัว">
        <MousePointer2 size={16} aria-hidden="true" /><span className="board-tool-label">เลือก Token</span></button>
      <button aria-label="วัดระยะ" aria-pressed={tool === 'measure'} onClick={() => setTool('measure')} title="วัดระยะ (R)">
        <Ruler size={16} aria-hidden="true" /><span className="board-tool-label">วัดระยะ</span></button>
      <button aria-label="แสดง Grid" aria-pressed={gridPref} onClick={() => usePrefs.getState().update({ showGrid: !gridPref })} title="แสดงหรือซ่อนเส้น Grid (G)">
        <Grid3x3 size={16} aria-hidden="true" /></button>
      {dm && command && <LayerBar settings={scene.layers} command={command} />}
      {dm && command && <button aria-label="เครื่องมือฉาก" aria-pressed={visionOpen} onClick={() => setVisionOpen(open => !open)} title="ผนัง ประตู แสง ความมืด Difficult Terrain และการมองเห็นของผู้เล่น">
        <EyeIcon size={16} aria-hidden="true" /></button>}
      <span className="board-tools-sep" aria-hidden="true" />
      <button aria-label="ซูมออก" title="ซูมออก (ล้อเมาส์ หรือหยิกสองนิ้ว)" onClick={() => zoomAt(1 / 1.2, center)}><Minus size={16} aria-hidden="true" /></button>
      <button aria-label="พอดีกระดาน" title="พอดีกระดาน" className="board-zoom" onClick={fit}>{Math.round(zoom * 100)}%</button>
      <button aria-label="ซูมเข้า" title="ซูมเข้า" onClick={() => zoomAt(1.2, center)}><Plus size={16} aria-hidden="true" /></button>
      <button aria-label="คำสั่งกระดาน" title="คำสั่งของ Token ที่เลือก หรือของกระดาน" onClick={() => {
        const token = scene.tokens.find(item => item.actorId === selected)
        setMenu({ pixel: center, cell: cell(center), token })
      }}><MoreHorizontal size={16} aria-hidden="true" /></button>
    </div>
    {dm && command && visionOpen && <VisionToolbar scene={scene} members={room.members} tool={visionTool} setTool={setVisionTool} selectedWalls={wallSel.length}
      viewAs={viewAs} setViewAs={setViewAs} command={command} />}
    {menu && <div className="context-popover" ref={menuRef} aria-label="คำสั่งตามตำแหน่ง" role="group"
      onPointerDownCapture={() => { menuArmed.current = true }}
      // detail 0 is a keyboard press (Enter / Space), which never comes from a finger lifting.
      onClickCapture={event => { if (event.detail !== 0 && !menuArmed.current) { event.preventDefault(); event.stopPropagation() } }}
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); closeMenu() } }}>
      <strong>{menu.door ? 'ประตู' : menu.token ? creature(menu.token)?.name ?? 'Token' : menu.object?.name ?? 'กระดาน'}</strong>
      {boardActions.map(action => <button key={action.label} disabled={action.disabled} onClick={() => {
        closeMenu()
        action.run()
      }}>{action.label}</button>)}
      <button onClick={closeMenu}>ปิดเมนูคลิกขวา</button>
    </div>}
    {showBar && barTarget && !shapeDraft && (() => {
      // 0.18: the commands sit in a wheel around the token (prototype C), several pages when there are many.
      const w = barObject ? barObject.width : span(selectedToken!)
      const h = barObject ? barObject.height : span(selectedToken!)
      const middle = pixel({ x: barTarget.x + w / 2, y: barTarget.y + h / 2 })
      const wheelActions = wheelOrder([
        ...barActions,
        ...(canAc ? [{ label: 'AC', pressed: acOpen, run: () => setAcOpen(open => !open) }] : []),
        ...(dm && command && selectedToken && layerOf(selectedToken) === 'dm' ? [{ label: 'เผยตัว', run: () => moveLayer('board', [selectedToken.id], []) }] : []),
        ...(dm && command && barPiece ? [{ label: 'ย้ายชั้น', pressed: layerOpen, run: () => setLayerOpen(open => !open) }] : []),
        ...(dm && command && barObject ? [{ label: barObject.nameHidden ? 'แสดงชื่อ' : 'ซ่อนชื่อ', run: () => hideNames([barObject.id], !barObject.nameHidden) }] : []),
        ...(canShape ? [{ label: 'ปรับรูป', pressed: shapeOpen, run: () => setShapeOpen(open => !open) }] : []),
        ...(canCondition ? [{ label: 'สภาพ', pressed: conditionsOpen, run: () => setConditionsOpen(open => !open) }] : [])
      ] as WheelAction[])
      // 0.22: with resize handles showing, the wheel orbits outside their frame so both can be reached.
      const drawn = selectedToken ? (selectedToken.size ?? span(selectedToken) * 5) / 5 : Math.max(w, h)
      const wheelRadius = canShape ? Math.max(Math.min(w, h) * scene.cell * zoom * .42, drawn * grid * .71 + 16) : Math.min(w, h) * scene.cell * zoom * .42
      return <ActionWheel tokenHalf={selectedToken ? drawn * grid / 2 + 6 : undefined} center={middle} radius={wheelRadius} bounds={size}
        title={'คำสั่งของ ' + (barActor?.name ?? barObject?.name ?? '')} actions={wheelActions}
        info={<>
          <span className="selection-bar-name">
            <Crosshair size={14} aria-hidden="true" />
            <b>{barActor?.name ?? barObject?.name}</b>
            {barActor && <span className="selection-bar-hp">{barActor.hpHidden ? hpWord(barActor.hp) : barActor.hp + '/' + barActor.maxHp + ' HP'}{barSheet ? ' · AC ' + acOf(barSheet) : barActor.ac !== undefined ? ' · AC ' + acOf({ ac: barActor.ac, effects: barActor.effects }) : ''}</span>}
            {barActor && (barActor.conditions || barActor.effects?.length) ? <span className="selection-bar-conditions"><ConditionBadges creature={barActor} max={4} /></span> : null}
            {barBudget && <span className={'selection-bar-move' + (barBudget.used > barBudget.speed ? ' over' : '')} title={barBudget.reasons.join(' · ') || undefined}>
              <Footprints className="bh-movement" size={14} aria-hidden="true" /> {econText.move(barBudget.speed - barBudget.used, barBudget.speed)}{barBudget.reasons.length ? ' · ' + barBudget.reasons[0] : ''}</span>}
          </span>
          {/* 0.28: players get it for their own Character and Companion; reviving stays with the DM. */}
          {quickHp && barActor && (dm || (barSheet?.kind === 'pc' && barSheet.life !== 'dead' && controlsActor(barSheet, room.me.id))) && <form className="quick-hp" onSubmit={async event => {
            event.preventDefault()
            const field = event.currentTarget.elements.namedItem('hp') as HTMLInputElement
            if (await quickHp(barActor.id, field.value)) field.value = ''
          }}><input name="hp" aria-label={'ปรับ HP ของ ' + barActor.name} placeholder="±HP" inputMode="numeric" title="ใส่ 8 เพื่อรักษา หรือ -15 เพื่อลด HP แล้วกด Enter" /></form>}
        </>}
        extra={<>
          {barSheet && (dm || controlsActor(barSheet, room.me.id)) && <TurnChips actor={barSheet} scene={scene} command={command} />}
          {canAc && acOpen && barSheet && command && <AcControl actor={barSheet} command={command} />}
          {canShape && shapeOpen && barPiece && <TransformControls key={barPiece.id} kind={selectedToken ? 'token' : 'object'}
            feet={selectedToken ? { width: selectedToken.size ?? span(selectedToken) * 5, height: selectedToken.size ?? span(selectedToken) * 5 } : { width: Math.round(barObject!.width * 5), height: Math.round(barObject!.height * 5) }}
            rotation={barPiece.rotation ?? 0} flip={Boolean(barPiece.flip)} change={reshape} />}
          {dm && layerOpen && barPiece && <MoveToLayer current={layerOf(barPiece)} move={layer => moveLayer(layer, selectedToken ? [selectedToken.id] : [], barObject ? [barObject.id] : [])} />}
          {canCondition && conditionsOpen && barSheet && <span className="selection-bar-chips" role="group" aria-label={'สภาพของ ' + barSheet.name}>
            {srdConditions.filter(name => name !== 'Exhaustion').map(name => {
              const on = parseConditions(barSheet.conditions).some(item => item.name === name)
              return <button key={name} type="button" className="bh-chip" aria-pressed={on} onClick={() => toggleCondition(name)}>{name}</button>
            })}
          </span>}
          {canCondition && conditionsOpen && barSheet && command && <OngoingDamage actor={barSheet} command={command} />}
        </>} />
    })()}
    {/* After the wheel, on the same layer: where they meet, the handle is what can be grabbed. */}
    {showBar && canShape && barPiece && !draft && (() => {
      const grid5 = grid / 5
      const tokenFeet = selectedToken ? selectedToken.size ?? span(selectedToken) * 5 : 0
      const feet = shapeDraft?.feet ?? (selectedToken ? { width: tokenFeet, height: tokenFeet } : { width: Math.round(barObject!.width * 5), height: Math.round(barObject!.height * 5) })
      let rect: Shape
      if (selectedToken) {
        const middle = pixel({ x: selectedToken.x + span(selectedToken) / 2, y: selectedToken.y + span(selectedToken) / 2 })
        rect = { x: middle.x - feet.width * grid5 / 2, y: middle.y - feet.height * grid5 / 2, width: feet.width * grid5, height: feet.height * grid5, rotation: shapeDraft?.rotation ?? selectedToken.rotation ?? 0 }
      } else {
        const corner = pixel({ x: barObject!.x + (shapeDraft?.anchor?.dx ?? 0) / 5, y: barObject!.y + (shapeDraft?.anchor?.dy ?? 0) / 5 })
        rect = { x: corner.x, y: corner.y, width: feet.width * grid5, height: feet.height * grid5, rotation: shapeDraft?.rotation ?? barObject!.rotation ?? 0 }
      }
      const base = selectedToken ? { width: tokenFeet, height: tokenFeet } : { width: Math.round(barObject!.width * 5), height: Math.round(barObject!.height * 5) }
      return <TransformHandles rect={rect} pxPerFoot={grid5} kind={selectedToken ? 'token' : 'object'} feet={base}
        preview={next => setShapeDraft(next ? { id: barPiece.id, ...next } : undefined)}
        commit={change => {
          if (change.rotation !== undefined) reshape({ rotation: change.rotation })
          else if (change.feet && selectedToken) reshape({ size: change.feet.width })
          else if (change.feet && barObject) reshape({ widthFeet: change.feet.width, heightFeet: change.feet.height,
            x: barObject.x + (change.anchor?.dx ?? 0) / 5, y: barObject.y + (change.anchor?.dy ?? 0) / 5 })
        }} />
    })()}
    {targeting && aimAt && (() => {
      // 0.31: what the acting creature would face against the token under the cursor.
      const token = scene.tokens.find(item => item.actorId === aimAt)
      const note = token && aimAt !== targeting.actorId ? targeting.label(aimAt) : undefined
      if (!token || !note) return null
      const at = pixel({ x: token.x + span(token) / 2, y: token.y })
      return <div className="aim-note" role="status" style={{ left: at.x, top: at.y }}>{note}</div>
    })()}
    {place && <div className="placing">{placementLabel ?? 'คลิกช่องเพื่อวาง Token'}</div>}
    {areaKind && areaLabel && !place && <div className="placing">{areaLabel}</div>}
    {dragBudget && <div className={'move-budget' + (dragBudget.used > dragBudget.speed ? ' over' : '')} role="status">
      เดิน {dragBudget.used}/{dragBudget.speed} ฟุต{dragBudget.used > dragBudget.speed ? ' · เกิน Speed' : ''}</div>}
    {selectionCount > 1 && <div className="selection-count" role="status">เลือก {selectionCount} {objectGroup.length ? 'ชิ้น' : 'Token'}</div>}
    {dm && command && selectionCount > 1 && !draft && <div className="group-layer"><MoveToLayer move={layer => moveLayer(layer, group, objectGroup)} />
      {objectGroup.length > 0 && <button type="button" onClick={() => hideNames(objectGroup, groupNamed)}>{groupNamed ? 'ซ่อนชื่อ' : 'แสดงชื่อ'}</button>}</div>}
    {dm && command && group.length > 1 && !objectGroup.length && !draft && <GroupHp actorIds={group.map(id => scene.tokens.find(token => token.id === id)?.actorId).filter((id): id is string => Boolean(id))} command={command} />}
    {hoverToken && (() => {
      const view = room.publicActors.find(actor => actor.id === hoverToken.actorId)
      if (!view) return null
      const sheet = room.actors.find(actor => actor.id === hoverToken.actorId)
      const at = pixel({ x: hoverToken.x + span(hoverToken), y: hoverToken.y })
      return <TokenCard view={view} sheet={sheet} at={{ x: Math.min(at.x + 8, size.x - 270), y: Math.max(8, Math.min(at.y, size.y - 280)) }}
        command={command && sheet && (dm || controlsActor(sheet, room.me.id)) ? command : undefined}
        close={heldCard ? () => setHover(undefined) : undefined}
        enter={() => { onCard.current = true; clearTimeout(hoverTimer.current) }} leave={() => { onCard.current = false; setHover(undefined) }} />
    })()}
    <div className="scale">1 ช่อง · 5 ฟุต</div>
  </section>
}
