import { appVersion } from '../../../shared/version.ts'
import { useHeldRoom } from '../../state/pacing.ts'
import { dropObject, dropTokens } from '../../state/drops.ts'
import { useArrowSteps } from './useArrowSteps.ts'
import { isHuntersMark, markedBy } from '../../../shared/combatActions.ts'
import { WhatsNew } from '../help/WhatsNew.tsx'
import { MusicPanel, MusicPlayer } from '../music/Music.tsx'
import type { LibrarySection } from '../library/PersonalLibrary.tsx'
import type { LibraryMap } from '../../../shared/storage.ts'
import { StoragePanel } from '../account/StoragePanel.tsx'
import { StorageLink, useOpenStorageRequests } from '../account/StorageLink.tsx'
import { useEffect, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { blankSheet, controlsActor, sizes, objectDefinition, objectLabels, objectOwner, tokenRoleLabels } from '../../../shared/model.ts'
import type { Actor, InventoryItem, ObjectDefinition, Roll, Scene, Sheet, Snapshot, Template, TokenRole } from '../../../shared/model.ts'
import type { Area, AreaKind } from '../../../shared/area.ts'
import { AccountPanel } from '../account/AccountPanel.tsx'
import { ItemCatalogPicker } from '../items/ItemCatalogPicker.tsx'
import { loadMonsterCatalog } from '../manual/catalog.ts'
import { upgradeFromSrd } from '../../../shared/monsterManual.ts'
import { Board } from '../board/Board.tsx'
import { CombatFeedback } from '../combat/CombatFeedback.tsx'
import { CombatPanel } from '../combat/CombatPanel.tsx'
import { DamageTypeSelect } from '../combat/CombatEffects.tsx'
import { CharacterWizard, EncounterPanel, ManageScreen, MonsterManual, PersonalLibrary, preloadScreens, SheetEditor } from './screens.ts'
import { whenIdle } from '../../lib/onDemand.tsx'
import { hpPopoverPlace, tokenRect } from './hpPopoverPlace.ts'
import type { Rect } from './hpPopoverPlace.ts'
import { InitiativeBar, TurnBanner } from '../combat/InitiativeBar.tsx'
import { DamageQueue } from '../combat/DamageQueue.tsx'
import { RiderOffers } from '../combat/RiderOffers.tsx'
import { EffectsPanel, PendingSaves } from '../combat/EffectsPanel.tsx'
import { EncounterEnd } from '../combat/EncounterEnd.tsx'
import { ActorActions } from '../sheets/ActorActions.tsx'
import { SheetView } from '../sheets/SheetView.tsx'
import { AdventureLog } from '../dice/AdventureLog.tsx'
import { CutsceneStage, HandoutsPanel, HandoutViewer } from '../handouts/Handouts.tsx'
import { DocumentsPanel, NoteReader, useOpenNoteRequests } from '../documents/Documents.tsx'
import type { NoteRef } from '../documents/Documents.tsx'
import { WorldMapPanel, WorldMapPresenter, WorldMapViewer } from '../world/WorldMap.tsx'
import type { EncounterPlacement } from '../encounters/EncounterPanel.tsx'
import type { Handout } from '../../../shared/handouts.ts'
import { DiceReveal } from '../dice/DiceReveal.tsx'
import { DiceBar, RollFeed, HistoryRow } from '../dice/DiceBar.tsx'
import { usePrefs } from '../../state/prefs.ts'
import { ObjectEditor, ObjectActions } from '../objects/Objects.tsx'
import { LootDialog } from '../objects/Inventory.tsx'
import { SceneForm, SceneOperationForm } from '../scenes/SceneForms.tsx'
import type { SceneOperation } from '../scenes/SceneForms.tsx'
import { ScenePanel } from '../scenes/ScenePanel.tsx'
import { GridCalibrator } from '../scenes/GridCalibrator.tsx'
import type { GridFit, MapRect } from '../scenes/gridFit.ts'
import { SettingsPanel } from '../help/SettingsPanel.tsx'
import { Tour } from '../help/Tour.tsx'
import { tokenDragProps } from '../board/tokenDrag.ts'
import type { TokenDragPayload, TokenSource } from '../board/tokenDrag.ts'
import type { AccountProps } from '../entry/Entry.tsx'
import { HudTopBar } from '../shell/HudTopBar.tsx'
import { PanelRail } from '../shell/PanelRail.tsx'
import { Dock, isCovered } from '../shell/Dock.tsx'
import { CommandPalette } from '../shell/CommandPalette.tsx'
import type { PaletteCommand } from '../shell/commands.ts'
import { dockReducer, emptyDock, escapeWindow, isOpen, isWindow, keepsSheet, windowsToKeep } from '../shell/dock.ts'
import type { DockState } from '../shell/dock.ts'
import { loadWindows, saveWindows, windowScreen } from '../shell/windows.ts'
import { loadKeptSheet, saveKeptSheet } from '../shell/keptSheet.ts'
import { groupLabels, panelById, panelForShortcut, panelsFor } from '../shell/panelRegistry.ts'
import type { PanelId, Role } from '../shell/panelRegistry.ts'
import { api, json } from '../../lib/api.ts'
import { EmptyState, MoveHandle, RollMenuHost, useMovable } from '../../ui/index.ts'
import { askImageScale, ImageScaleHost } from '../../ui/ImageScale.tsx'
import { readHpChange } from '../combat/hpChange.ts'
import { currentRoom, roomPath, useRoomStore } from '../../state/roomStore.ts'
import { refreshRoom, useRoomConnection } from '../../state/connection.ts'
import { sendCommand } from '../../state/useCommand.ts'
import { XpAward } from '../combat/XpAward.tsx'
import { OpportunityCards } from '../combat/OpportunityCards.tsx'
import type { Command } from '../../state/useCommand.ts'
import { ActionHost, aimNote, barActor, hasSpells, tokenMenuActions } from '../actions/ActionHost.tsx'
import { useSpellLookup } from '../spells/catalog.ts'
import type { Aim, SheetAttack } from '../actions/ActionHost.tsx'

type Point = { x: number; y: number }
type TokenPlacement = { sceneId: string; source: TokenSource; role?: TokenRole }
/** The closest living creature on the other side from whoever's turn it is: the DM's default target. */
function nearestFoe(room: Snapshot, scene?: Scene) {
  const fight = scene?.combat
  const actingId = fight?.order[fight.turn]?.actorId
  const acting = room.publicActors.find(item => item.id === actingId)
  const from = scene?.tokens.find(token => token.actorId === actingId)
  if (!scene || !acting || !from) return undefined
  return scene.tokens.flatMap(token => {
    const other = room.publicActors.find(item => item.id === token.actorId)
    return other && other.hp > 0 && (other.kind === 'monster') !== (acting.kind === 'monster')
      ? [{ id: other.id, distance: Math.max(Math.abs(token.x - from.x), Math.abs(token.y - from.y)) }] : []
  }).sort((a, b) => a.distance - b.distance)[0]?.id
}
const wideScreen = () => typeof matchMedia === 'undefined' || matchMedia('(min-width: 761px)').matches
const sheetIds: PanelId[] = ['actor', 'actor2']
const roomForWindows = () => typeof matchMedia === 'undefined' || matchMedia(windowScreen).matches
const watchWindowRoom = (change: () => void) => {
  const query = matchMedia(windowScreen)
  query.addEventListener('change', change)
  return () => query.removeEventListener('change', change)
}
const typingTarget = (target: EventTarget | null) =>
  target instanceof HTMLElement && Boolean(target.closest('input, select, textarea, [contenteditable]'))

/** The table view. Renders only while the store holds a room (see RoomRoute). */
export function Table({ account, changeAccount }: AccountProps) {
  // Keep the last snapshot so a store reset during unmount never renders an empty table.
  const stored = useRoomStore(state => state.room)
  const lastRoom = useRef(stored)
  if (stored) lastRoom.current = stored
  // 0.32.1: what this viewer may see now. With auto damage a creature's HP and all that follows from it wait for this
  // screen's damage dice (state/pacing.ts); every panel below reads this held room.
  const room = useHeldRoom(lastRoom.current!)
  const online = useRoomStore(state => state.online)
  const error = useRoomStore(state => state.error)
  const notice = useRoomStore(state => state.notice)
  // Shown only when a command takes a moment, so quick clicks don't flicker.
  const pendingCount = useRoomStore(state => state.pending)
  const [sending, setSending] = useState(0)
  useEffect(() => {
    if (!pendingCount) { setSending(0); return }
    const timer = setTimeout(() => setSending(useRoomStore.getState().pending), 350)
    return () => clearTimeout(timer)
  }, [pendingCount])
  const privateRoll = useRoomStore(state => state.privateRoll)
  const { setError, setNotice, clearMessages, setPrivateRoll } = useRoomStore.getState()
  useEffect(() => whenIdle(preloadScreens, 3000), [])
  // The sheet left open in this room on this device comes back after a reload.
  const seatKey = room.id + ':' + room.me.id
  const [restored] = useState(() => {
    const kept = loadKeptSheet(seatKey)
    return kept && room.actors.some(item => item.id === kept.actorId) ? kept : undefined
  })
  // So do the panels detached into windows, the second sheet among them.
  const [restoredWindows] = useState(() => {
    const { windows, other } = loadWindows(seatKey)
    const allowed = panelsFor(room.me.role === 'dm' ? 'dm' : 'player')
    const second = other && other.actorId !== restored?.actorId && room.actors.some(item => item.id === other.actorId) ? other : undefined
    return { other: second, windows: windows.filter(item => allowed.some(panel => panel.id === item.id)).map(item => ({
      ...item, open: item.id === 'actor' ? Boolean(restored) : item.id === 'actor2' ? item.open && Boolean(second) : item.open,
      kept: item.id === 'actor' ? Boolean(restored?.pinned) : item.kept
    })) }
  })
  const [dock, dispatchDock] = useReducer(dockReducer, undefined, (): DockState => {
    const { windows } = restoredWindows
    const start: DockState = restored && !windows.some(item => item.id === 'actor')
      ? { open: ['actor'], pinned: restored.pinned ? 'actor' : null, tucked: restored.tucked } : { ...emptyDock, tucked: Boolean(restored?.tucked) }
    const state = windows.length ? { ...start, windows } : start
    return roomForWindows() ? state : dockReducer(state, { type: 'fold', narrow: true })
  })
  const floats = useSyncExternalStore(watchWindowRoom, roomForWindows)
  useLayoutEffect(() => dispatchDock({ type: 'fold', narrow: !floats }), [floats])
  /** Narrow or short (a phone, upright or sideways): one sheet at a time, which tucks into a tab for the board. */
  const phone = !floats
  const [dmCombat, setDmCombat] = useState(false)
  const [railOpen, setRailOpen] = useState(wideScreen)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [libraryDraft, setLibraryDraft] = useState<Sheet>()
  const [objectDraft, setObjectDraft] = useState<ObjectDefinition>()
  const [librarySection, setLibrarySection] = useState<LibrarySection>('sheets')
  /** 0.28: whose HP is being adjusted, and where the pointer was (the box opens beside it). */
  const [hpTarget, setHpTargetState] = useState<{ actorId: string; token: Rect }>()
  const lastPointer = useRef({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
  useEffect(() => {
    const remember = (event: PointerEvent) => { lastPointer.current = { x: event.clientX, y: event.clientY } }
    window.addEventListener('pointerdown', remember, true)
    return () => window.removeEventListener('pointerdown', remember, true)
  }, [])
  const setHpTarget = (actorId: string | undefined) => {
    if (!actorId) { setHpTargetState(undefined); return }
    const token = scene?.tokens.find(item => item.actorId === actorId)
    const size = room.publicActors.find(item => item.id === actorId)?.size ?? 'Medium'
    const piece = token && { x: token.x, y: token.y, span: token.size ? token.size / 5 : sizes[size] }
    setHpTargetState({ actorId, token: tokenRect(document.querySelector('canvas.board-canvas'), scene?.cell ?? 48, piece, lastPointer.current) })
  }
  const [conditionTarget, setConditionTarget] = useState<string>()
  const [objectImport, setObjectImport] = useState<{ sceneId: string; point: Point }>()
  const [objectTarget, setObjectTarget] = useState<string>()
  const [lootTarget, setLootTarget] = useState<string>()
  // 0.23: the dice bar's full menu (D).
  const [diceOpen, setDiceOpen] = useState(false)
  const [placementPoint, setPlacementPoint] = useState<Point>()
  const [focusScene, setFocusScene] = useState('')
  /** The sheet shown. Changes only when someone opens a sheet, never by picking a token on the board. */
  const [selected, setSelected] = useState(restored?.actorId ?? '')
  /** Another sheet, opened under a pinned one. */
  const [otherSheet, setOtherSheet] = useState(restoredWindows.other?.actorId ?? '')
  /** Each open sheet's tab and scroll, so it can be put back after a reload. */
  const sheetViews = useRef<Record<string, { tab?: string; top: number }>>(Object.fromEntries(
    [restored, restoredWindows.other].flatMap(item => item ? [[item.actorId, { tab: item.tab, top: item.top }]] : [])))
  /** The token picked on the board. Separate from `selected`, so clicking the board keeps your sheet open. */
  const [boardSelected, setBoardSelected] = useState('')
  // 0.31: an action waiting for its targets (the board is in targeting mode).
  const [aim, setAim] = useState<Aim>()
  /** The creature whose Action Bar was asked for on its sheet, until another pick; and whose bar is to open in full. */
  const [barPick, setBarPick] = useState<string>()
  const [unfoldBar, setUnfoldBar] = useState<string>()
  const fireAction = useRef<(aim: Aim) => void>(undefined)
  const sheetAttack = useRef<SheetAttack>(undefined)
  const pickTarget = useRef<(actorId: string) => void>(undefined)
  // 0.32: the token menu lists spells too (the catalog loads once someone here has a spellbook).
  const spellLookup = useSpellLookup(room.actors.some(hasSpells))
  /** A player's attack target, set by clicking a creature on the board or picking it on the sheet. */
  const [attackTarget, setAttackTarget] = useState('')
  const [modal, setModal] = useState<'createScene' | { sceneId: string }>()
  const [sceneOperation, setSceneOperation] = useState<SceneOperation>()
  const [sheet, setSheet] = useState<{ initial: Sheet; actor?: Actor; template?: Template; asTemplate?: boolean; report?: string[] }>()
  const [wizard, setWizard] = useState(false)
  const [tokenPlacement, setPlacing] = useState<TokenPlacement>()
  const [objectPlacement, setObjectPlacement] = useState<{ sceneId: string; definition: ObjectDefinition }>()
  /** A catalog item waiting for a click on the map (anyone; it lands as a temp item). */
  const [itemPlacement, setItemPlacement] = useState<{ sceneId: string; item: Omit<InventoryItem, 'id'> }>()
  /** A group from the Encounter builder (0.15) waiting for a click on the map. */
  const [encounterPlacement, setEncounterPlacement] = useState<EncounterPlacement & { sceneId: string }>()
  const [combatTarget, setCombatTarget] = useState('')
  const [cameraFocus, setCameraFocus] = useState<{ actorId: string; sequence: number; ifHidden?: boolean }>()
  const [areaKind, setAreaKind] = useState<AreaKind>()
  const [areaPreview, setAreaPreview] = useState<Area>()
  /** A spell's template being placed from a sheet (0.13); its cast goes out once placed. */
  const [spellArea, setSpellArea] = useState<{ kind: AreaKind; squares: number; label: string; done: (area: Area) => void }>()
  const [amounts, setAmounts] = useState<Record<string, number>>({})
  const [older, setOlder] = useState<Roll[]>([])
  const [historyEnded, setHistoryEnded] = useState(false)
  const [saveProficiency, setSaveProficiency] = useState<Record<string, boolean>>({})
  const [calibrating, setCalibrating] = useState<{ sceneId: string; opened: number; uploaded?: boolean; libraryMap?: string; rect?: MapRect }>()
  const [gridPreview, setGridPreview] = useState<GridFit>()
  const [manageOpen, setManageOpen] = useState(false)
  const [touring, setTouring] = useState(false)
  const trayMovable = useMovable('dice-tray')
  const copyingBoard = useRef<Promise<boolean>>(undefined)
  const dm = room.me.role === 'dm'
  const role: Role = dm ? 'dm' : 'player'
  const published = room.scenes.find(item => item.id === room.activeSceneId)
  const scene = (dm && focusScene ? room.scenes.find(item => item.id === focusScene) : undefined) ?? published
  const placingObject = objectPlacement?.sceneId === scene?.id ? objectPlacement?.definition : undefined
  const placing = tokenPlacement?.sceneId === scene?.id ? tokenPlacement : undefined
  const placingItem = itemPlacement && itemPlacement.sceneId === scene?.id ? itemPlacement.item : undefined
  const placingEncounter = encounterPlacement?.sceneId === scene?.id ? encounterPlacement : undefined
  const mainToken = !dm ? scene?.tokens.find(token => token.role === 'character' && room.actors.some(actor => actor.id === token.actorId)) : undefined
  const editingScene = typeof modal === 'object' ? room.scenes.find(item => item.id === modal.sceneId) : undefined
  const actor = room.actors.find(item => item.id === selected)
  const otherActor = room.actors.find(item => item.id === otherSheet)
  /** The creature last picked, on the board or by opening its sheet: the default for Objects and the sheet list. */
  const pickedActor = room.actors.some(item => item.id === boardSelected) ? boardSelected : selected
  const sheetOpen = isOpen(dock, 'actor')
  /** It keeps its character when another sheet is opened: pinned in the dock, or in a window of its own. */
  const sheetPinned = keepsSheet(dock)
  const keptWindows = windowsToKeep(dock)
  const saveSheet = useRef(() => {})
  saveSheet.current = () => {
    const pinned = dock.pinned === 'actor' || Boolean(dock.windows?.some(item => item.id === 'actor' && item.kept))
    saveKeptSheet(seatKey, sheetOpen && selected
      ? { actorId: selected, pinned, tucked: Boolean(dock.tucked), tab: sheetViews.current[selected]?.tab, top: sheetViews.current[selected]?.top ?? 0 } : undefined)
    saveWindows(seatKey, { windows: keptWindows, other: otherSheet && keptWindows.some(item => item.id === 'actor2' && item.open)
      ? { actorId: otherSheet, tab: sheetViews.current[otherSheet]?.tab, top: sheetViews.current[otherSheet]?.top ?? 0 } : undefined })
  }
  const otherOpen = isOpen(dock, 'actor2')
  useEffect(() => {
    // A sheet that was closed starts from the top next time.
    for (const id of Object.keys(sheetViews.current)) if (!(sheetOpen && id === selected) && !(otherOpen && id === otherSheet)) delete sheetViews.current[id]
    saveSheet.current()
  }, [selected, sheetOpen, dock.pinned, dock.tucked, otherSheet, otherOpen, JSON.stringify(keptWindows)])
  // A window goes when its viewer may no longer see that sheet.
  const lostSheet = isWindow(dock, 'actor') && !actor ? 'actor' : isWindow(dock, 'actor2') && !otherActor ? 'actor2' : undefined
  useEffect(() => { if (lostSheet) closePanel(lostSheet) }, [lostSheet])
  const hpActor = room.actors.find(item => item.id === hpTarget?.actorId)
  const conditionCreature = room.publicActors.find(item => item.id === conditionTarget)
  const sceneObject = scene?.objects?.find(item => item.id === objectTarget)
  const lootMonster = room.publicActors.find(item => item.id === lootTarget && item.lootable && scene?.tokens.some(token => token.actorId === item.id))
  const combat = scene?.combat
  const combatOpen = dm && dmCombat
  const showTurnRail = Boolean(combat && (dm || combat.order.some(entry => room.actors.some(actor => actor.id === entry.actorId))))
  const menuOpen = dock.open.length > 0
  const base = roomPath(room.id)
  // Handouts (0.14): the one open in the viewer, by id so edits show at once.
  const [reading, setReading] = useState<string>()
  const readingHandout = room.handouts?.find(item => item.id === reading)
  // Notes (0.19): the one open in the reader; the inventory's "อ่าน" asks through openNote().
  const [readingNote, setReadingNote] = useState<NoteRef>()
  useOpenNoteRequests(setReadingNote)
  // World maps (0.16): the one open full screen, by id so new pins show at once.
  const [viewingMap, setViewingMap] = useState<string>()
  const viewedMap = room.worldMaps?.find(item => item.id === viewingMap)
  const refresh = () => refreshRoom(room.id)
  const send = sendCommand

  useRoomConnection(room.id)
  // Notices fade after a few seconds; errors stay until dismissed.
  useEffect(() => {
    if (!notice || error) return
    const timer = setTimeout(() => { if (!useRoomStore.getState().error) useRoomStore.getState().setNotice('') }, 6000)
    return () => clearTimeout(timer)
  }, [notice, error])
  // First visit as this role on this device: show the tour once.
  useEffect(() => { if (!usePrefs.getState().tourSeen[role]) setTouring(true) }, [role])
  function endTour() {
    setTouring(false)
    // A finished tour already covers what is new in this release.
    usePrefs.getState().update({ tourSeen: { ...usePrefs.getState().tourSeen, [role]: true }, seenNews: appVersion })
  }
  // 0.22: DMs who saw the tour before get a one-time "มีอะไรใหม่" card after an update.
  const seenNews = usePrefs(state => state.seenNews)
  // ('all' is for scripted runs that never want the card.)
  const showNews = dm && !touring && usePrefs.getState().tourSeen.dm && seenNews !== appVersion && seenNews !== 'all'

  /** Open a panel. The DM's combat tracker is its own side panel, not a dock panel. */
  function openPanel(id: PanelId, stack = false) {
    if (dm && id === 'combat') { setDmCombat(true); return }
    // 0.23: dice live in the dice bar; "opening" them opens its menu.
    if (id === 'dice') { setDiceOpen(true); return }
    dispatchDock({ type: 'open', id, stack })
  }
  function choosePanel(id: PanelId) {
    setPlacementPoint(undefined)
    if (dm && id === 'combat') setDmCombat(open => !open)
    else if (id === 'dice') setDiceOpen(open => !open)
    // A window under something else comes up first; it closes only once it can be seen whole.
    else if (isCovered(id)) dispatchDock({ type: 'raise', id })
    else dispatchDock({ type: 'toggle', id })
    if (!wideScreen()) setRailOpen(false)
  }
  useOpenStorageRequests(() => { clearMessages(); setManageOpen(false); openPanel('account') })
  /** Close dock panels (a pinned one stays). */
  const closePanels = () => dispatchDock({ type: 'closeAll' })
  const isPressed = (id: PanelId) => id === 'combat' && dm ? dmCombat
    : isOpen(dock, id) || (id === 'sheets' && sheetOpen && !sheetPinned)

  const mainTokenId = mainToken?.id
  const ownedHere = !dm ? room.actors.filter(item => scene?.tokens.some(token => token.actorId === item.id)) : []
  const attacker = ownedHere.find(item => item.id === combat?.order[combat.turn]?.actorId)
    ?? ownedHere.find(item => item.id === mainToken?.actorId) ?? ownedHere[0]
  // Play keys while the board (or nothing) has focus: Enter ends your turn, Tab picks the next target,
  // 1–3 attack the target with your main attack and the next two, Ctrl+Z (DM) undoes the last move or HP change.
  const playKeys = useRef<{ endTurn?: () => void; nextTarget: (back: boolean) => void; attack: (n: number) => boolean; undo?: () => void; redo?: () => void }>(undefined)
  {
    const current = combat?.order[combat.turn]?.actorId
    const mineNow = !dm && current ? ownedHere.find(item => item.id === current) : undefined
    const actingId = dm ? current : attacker?.id
    const acting = actingId ? room.actors.find(item => item.id === actingId) : undefined
    const target = dm ? combatTarget : attackTarget
    const foes = (scene?.tokens ?? []).map(token => room.publicActors.find(item => item.id === token.actorId)).filter((item): item is NonNullable<typeof item> =>
      Boolean(item && item.id !== actingId && item.hp > 0 && (dm || item.kind === 'monster')))
    playKeys.current = {
      endTurn: dm ? (combat ? () => void commandHere({ type: 'next' }) : undefined) : mineNow ? () => void commandHere({ type: 'endTurn', actorId: mineNow.id }) : undefined,
      nextTarget: back => {
        if (!foes.length) return
        const index = foes.findIndex(item => item.id === target)
        const next = foes[(index + (back ? -1 : 1) + foes.length) % foes.length]
        if (dm) setCombatTarget(next.id)
        else setAttackTarget(next.id)
        setNotice('เป้าหมาย: ' + next.name)
      },
      attack: n => {
        if (!acting || !target) return false
        const weaponIndex = n === 1 ? undefined : n - 2
        if (weaponIndex !== undefined && !acting.attacks?.[weaponIndex]) return false
        void commandHere({ type: 'sheetRoll', rollType: 'attack', actorId: acting.id, targetId: target, weaponIndex })
        return true
      },
      undo: () => void send({ type: 'undo' }),
      redo: () => void send({ type: 'redo' })
    }
  }
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || document.querySelector('.scrim, .context-popover, .roll-menu')) return
      const target = event.target
      // Only from the board or the page itself, so Tab still moves between fields and buttons in panels.
      const onBoard = target === document.body || (target instanceof HTMLElement && Boolean(target.closest('canvas.board-canvas')))
      const keys = playKeys.current
      if (!keys) return
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z' && !typingTarget(target)) {
        if (keys.undo) { event.preventDefault(); keys.undo() }
        return
      }
      // Redo: Ctrl+Y or Ctrl+Shift+Z.
      if ((event.ctrlKey || event.metaKey) && (event.key.toLowerCase() === 'y' || (event.shiftKey && event.key.toLowerCase() === 'z')) && !typingTarget(target)) {
        if (keys.redo) { event.preventDefault(); keys.redo() }
        return
      }
      if (!onBoard || event.ctrlKey || event.metaKey) return
      if (event.key === 'Enter' && keys.endTurn) { event.preventDefault(); keys.endTurn() }
      else if (event.key === 'Tab') { event.preventDefault(); keys.nextTarget(event.shiftKey) }
      else if (/^[1-3]$/.test(event.key) && keys.attack(Number(event.key))) event.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const keyboardSceneId = !dm ? scene?.id : undefined
  useArrowSteps(mainTokenId, keyboardSceneId)
  function switchView(id: string) {
    setFocusScene(id); setPlacing(undefined); setPlacementPoint(undefined); setCombatTarget('')
    setObjectTarget(undefined); setLootTarget(undefined); setObjectImport(undefined); setObjectPlacement(undefined); setItemPlacement(undefined)
  }
  function clearArea() { setAreaKind(undefined); setAreaPreview(undefined); setSpellArea(undefined) }
  useEffect(() => { setOlder([]); setHistoryEnded(false) }, [room.activeSceneId])
  useEffect(() => { setCombatTarget(nearestFoe(room, scene) ?? ''); clearArea() }, [scene?.id, combat?.round, combat?.turn])
  useEffect(() => { if (!combatOpen) clearArea() }, [combatOpen])
  // Escape cancels what is in progress first; the sheet closes when there is nothing else to close.
  const escaping = Boolean(combatOpen || placing || placingObject || placingItem || spellArea || areaKind || areaPreview || calibrating)
  const escapePanels = () => {
    // Placing with the library still open: the key takes back the placing, not the library.
    if ((placing || placingObject) && isOpen(dock, 'library')) return
    const focused = (document.activeElement?.closest('[data-window]') as HTMLElement | null)?.dataset.window as PanelId | undefined
    const front = escapeWindow(dock, escaping, focused)
    if (front) closePanel(front)
    else dispatchDock({ type: 'escape', busy: escaping })
  }
  const shortcutState = useRef({ role, choosePanel, escapePanels })
  shortcutState.current = { role, choosePanel, escapePanels }
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setPaletteOpen(open => !open)
        return
      }
      if (event.defaultPrevented || document.querySelector('.scrim')) return
      if (event.key === 'Escape') {
        shortcutState.current.escapePanels()
        setDmCombat(false)
        setPlacing(undefined)
        setObjectPlacement(undefined)
        setItemPlacement(undefined)
        setPlacementPoint(undefined)
        clearArea()
        setCalibrating(undefined)
        setGridPreview(undefined)
        return
      }
      if (typingTarget(event.target) || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return
      if (shortcutState.current.role === 'dm' && event.key.toLowerCase() === 'm') {
        event.preventDefault()
        setManageOpen(true)
        return
      }
      const panel = panelForShortcut(event.key, shortcutState.current.role)
      // 0.23: D opens the dice bar's menu though dice are no longer on the rail.
      if (panel?.inRail || panel?.id === 'dice') {
        event.preventDefault()
        shortcutState.current.choosePanel(panel.id)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const history = [...older.filter(roll => !room.rolls.some(current => current.id === roll.id)), ...room.rolls]
  const inviteLink = room.invite && location.origin + '/?invite=' + room.invite + '&room=' + room.id
  const dmInviteLink = room.dmInvite && location.origin + '/?invite=' + room.dmInvite + '&room=' + room.id + '&role=dm'
  const actorName = (id: string) => room.publicActors.find(item => item.id === id)?.name ?? 'ตัวละคร'
  const commandHere = (command: Command) => send({ ...command, sceneId: scene?.id })
  function copyBoard(tokenIds: string[], objectIds: string[]) {
    clearMessages()
    copyingBoard.current = api<{ copied: number; skipped: number }>(base + '/clipboard', json({ sceneId: scene?.id, tokenIds, objectIds }))
      .then(({ copied, skipped }) => {
        setNotice('คัดลอก ' + copied + ' ชิ้น' + (skipped ? ' · ข้าม ' + skipped + ' ชิ้น' : ''))
        return true
      })
      .catch(problem => {
        setError(problem instanceof Error ? problem.message : 'คัดลอกไม่สำเร็จ')
        return false
      })
  }
  async function pasteBoard(position?: Point) {
    if (!position) { setNotice('ชี้เมาส์บนกระดานก่อนวาง'); return }
    if (copyingBoard.current && !await copyingBoard.current) return
    const ok = await commandHere({ type: 'pasteBoard', ...position })
    if (ok) setNotice('วางสำเนา Temp แล้ว')
  }
  // 0.31: Magic from the Action Bar or the token menu opens the creature's Spells tab.
  const [sheetTab, setSheetTab] = useState<{ actorId: string; tab: 'spells'; at: number }>()
  const ownCharacter = (item: Actor) => item.kind === 'pc' && !item.temp && item.ownerId === room.me.id
  function showActor(id: string, tab?: 'spells') {
    setSheetTab(tab ? { actorId: id, tab, at: Date.now() } : undefined)
    setBoardSelected(id)
    setBarPick(undefined)
    const kept = sheetPinned && actor ? actor.id : undefined
    if (isWindow(dock, 'actor2') && otherActor?.id === id) { dispatchDock({ type: 'raise', id: 'actor2' }); return }
    if (kept === id) { dispatchDock(phone ? { type: 'show', id: 'actor' } : { type: 'open', id: 'actor' }); return }
    // A pinned sheet is not replaced: the other one opens under it. Only your main character takes the pinned place.
    if (kept && id !== mainToken?.actorId) { setOtherSheet(id); openPanel('actor2'); return }
    const own = room.actors.some(item => item.id === id && ownCharacter(item))
    if (kept && dock.windows?.some(item => item.id === 'actor' || item.id === 'actor2')) {
      // With windows about, the kept sheet stays where it stands and yours takes the other place.
      setOtherSheet(kept); setSelected(id)
      dispatchDock({ type: 'swapSheets' })
      dispatchDock({ type: 'open', id: 'actor', pin: own })
      if (isWindow(dock, 'actor')) dispatchDock({ type: 'open', id: 'actor2' })
      return
    }
    setSelected(id)
    dispatchDock({ type: 'open', id: 'actor', pin: own && !(sheetOpen && selected === id) })
    if (kept) { setOtherSheet(kept); openPanel('actor2'); dispatchDock({ type: 'show', id: 'actor' }) }
  }
  function closePanel(id: PanelId) {
    dispatchDock({ type: 'close', id })
    // The sheet under a closed one moves up, and stays open by itself if it is yours.
    if (id === 'actor' && otherActor && otherOpen) {
      setSelected(otherActor.id)
      dispatchDock({ type: 'promote', pin: ownCharacter(otherActor) })
    }
  }
  /** "รีเซ็ตตำแหน่ง UI": HUD pieces go home, and windows line up again in the top left, at their first size. */
  function resetLayout() {
    usePrefs.getState().update({ layout: {} })
    dock.windows?.filter(item => item.open).forEach((item, index) =>
      dispatchDock({ type: 'place', id: item.id, place: { x: 88 + index * 32, y: 72 + index * 32, width: 400, height: 480 } }))
  }
  const sheetScroll = (id: string) => ({
    top: sheetViews.current[id]?.top ?? 0,
    save: (top: number) => { sheetViews.current[id] = { ...sheetViews.current[id], top }; saveSheet.current() }
  })
  const showSpells = (id: string) => showActor(id, 'spells')
  /** From the sheet: the bar goes to this character and opens; on a phone the sheet tucks away for it. */
  function showActionBar(id: string) {
    setAim(undefined)
    setBarPick(id)
    // Its token ring would sit over the bar (and, on a phone, over the tab that brings the sheet back).
    setBoardSelected('')
    setUnfoldBar(id)
    dispatchDock({ type: 'tuck' })
    if (phone) setDiceOpen(false)
  }
  function saveToLibrary(value: Sheet) {
    setLibraryDraft(value)
    setLibrarySection('sheets')
    openPanel('library')
  }
  function openObjectLibrary() {
    setLibrarySection('objects')
    openPanel('library')
  }
  function hasMain(ownerId: string) {
    return Boolean(scene?.tokens.some(token => token.role === 'character' &&
      room.actors.some(actor => actor.id === token.actorId && actor.ownerId === ownerId)))
  }
  /** `stay`: the panel it came from stays open for the next one (a phone has no room for both). */
  function beginPlace(value: TokenPlacement, stay = false) {
    setObjectPlacement(undefined)
    const makeRoom = () => { if (!stay || phone) closePanels() }
    if (placementPoint) {
      void placeToken(value, placementPoint).then(ok => {
        if (ok) { setPlacementPoint(undefined); makeRoom() }
      })
    } else {
      setPlacing(value)
      makeRoom()
    }
  }
  const placeToken = async (value: TokenPlacement, point: Point) => {
    const ok = await send({ type: 'place', sceneId: value.sceneId, ...value.source, kind: 'sheet' in value.source ? value.source.sheet.kind : undefined, role: value.role, ...point })
    if (ok && value.role === 'companion') setNotice('วางเป็น Companion Token แล้ว · เปลี่ยนเป็นตัวหลักได้จากแถบคำสั่งของ Token')
    return ok
  }
  /** A player's first character in a scene becomes their main token; later ones are companions. */
  function placementFor(source: TokenSource, name?: string, ownerId = room.me.id): TokenPlacement | undefined {
    if (!scene) return undefined
    return { sceneId: scene.id, source, role: name !== undefined ? hasMain(ownerId) ? 'companion' : 'character' : undefined }
  }
  function chooseToken(source: TokenSource, name?: string, ownerId = room.me.id, stay = false) {
    const placement = placementFor(source, name, ownerId)
    if (placement) beginPlace(placement, stay)
  }
  const placeFromLibrary = (sheet: Sheet) => chooseToken({ sheet }, sheet.kind === 'pc' ? sheet.name : undefined, undefined, true)
  function dropToken(payload: TokenDragPayload, point: Point) {
    const placement = placementFor(payload.source, payload.name, payload.ownerId)
    if (!placement) return
    setPlacing(undefined)
    setPlacementPoint(undefined)
    void placeToken(placement, point)
  }
  /** Bring room monster templates up to the current SRD sheets (only ones that match an SRD monster). */
  async function upgradeTemplates(list: Template[]) {
    try {
      const catalog = await loadMonsterCatalog()
      let done = 0
      for (const template of list) {
        const sheet = upgradeFromSrd(template.sheet, catalog)
        if (sheet && await send({ type: 'template', templateId: template.id, sheet })) done++
      }
      setNotice(done ? 'อัปเดตจาก SRD แล้ว ' + done + ' ต้นแบบ' : 'ไม่พบต้นแบบที่ตรงกับมอนสเตอร์ใน SRD')
    } catch (error) { setError((error as Error).message) }
  }
  async function copyInvite() {
    if (!inviteLink) return
    try { await navigator.clipboard.writeText(inviteLink); setNotice('คัดลอกลิงก์แล้ว') }
    catch { setNotice('เลือกข้อความในช่องเพื่อคัดลอกลิงก์') }
  }
  const turnName = combat && actorName(combat.order[combat.turn].actorId)
  // 0.23: the table's roll history, shown in the dice bar's "ประวัติ" tab (saves to roll and conditions to apply stay here).
  const rollHistory = <div className="dice-history">
      <ol className="rolls">{[...history].reverse().map(roll => <HistoryRow key={roll.id} id={roll.id}>
        <div><small>{roll.name} · {roll.label}</small><br /><span>{roll.formula}{roll.faces.length > 0 && ' · [' + roll.faces.join(', ') + ']'}{roll.modifier ? ' ' + (roll.modifier > 0 ? '+' : '') + roll.modifier : ''}</span>
          {roll.outcome && <small> · {roll.outcome}</small>}{roll.applied === false && <small className="roll-waiting"> · รอ DM ยืนยัน</small>}{roll.rejected && <small className="roll-rejected"> · DM ไม่ให้เกิดผล</small>}</div><strong>{roll.total}</strong>
        {roll.cast && !roll.cast.resolved && !dm && room.actors.some(item => item.id === roll.targetId) && <div className="inline damage">
          <label><input type="checkbox" checked={saveProficiency[roll.id] ?? false}
            onChange={event => setSaveProficiency({ ...saveProficiency, [roll.id]: event.target.checked })} />Proficient</label>
          <button onClick={() => void commandHere({ type: 'spellSave', rollId: roll.id, proficient: saveProficiency[roll.id] })}>ทอยให้ {actorName(roll.cast.targetId)}</button>
        </div>}
        {roll.offer && !roll.offer.dismissed && (dm || (!roll.offer.dmOnly && room.actors.some(item => item.id === roll.offer!.sourceId))) && !room.publicActors.find(item => item.id === roll.offer!.targetId)?.effects?.some(effect => effect.condition === roll.offer!.condition && effect.sourceId === roll.offer!.sourceId)
          && <div className="inline damage"><button onClick={() => void commandHere({ type: 'applyOffer', rollId: roll.id })}>ใส่ {roll.offer.condition} ให้ {actorName(roll.offer.targetId)}</button></div>}
        {dm && roll.targetId && roll.applied === false && <small className="pending-note">รอยืนยันในคิว “รอการตัดสิน”</small>}
      </HistoryRow>)}</ol>
      {!historyEnded && history.length >= 40 && <button onClick={async () => {
        try {
          const page = await api<Roll[]>(base + '/rolls?before=' + history[0].id)
          setOlder(previous => [...page, ...previous])
          setHistoryEnded(page.length < 40)
        } catch (error) { setError((error as Error).message) }
      }}>ดูผลทอยก่อนหน้า</button>}
  </div>
  const canPlace = dm && Boolean(scene)
  const preparing = Boolean(dm && scene && scene.id !== room.activeSceneId)
  const focusMain = () => mainToken && setCameraFocus(current => ({ actorId: mainToken.actorId, sequence: (current?.sequence ?? 0) + 1 }))

  async function uploadMap(target: Scene, file: File) {
    const scale = await askImageScale([file])
    if (!scale) return
    try {
      await api(base + '/scenes/' + target.id + '/map?scale=' + scale, { method: 'PUT', body: file, headers: { 'Content-Type': file.type } })
      await refresh()
      // Lining the grid up comes next, on the map just uploaded; "ข้าม" or Esc skips it.
      beginCalibration(target, true)
    } catch (error) { setError((error as Error).message) }
  }
  /** Line the grid up on the map: show the scene, close panels so the map is free, and wait for a drag. */
  function beginCalibration(target: Pick<Scene, 'id'>, uploaded = false, libraryMap?: string) {
    switchView(target.id)
    closePanels()
    setManageOpen(false)
    setGridPreview(undefined)
    setCalibrating({ sceneId: target.id, opened: Date.now(), uploaded, libraryMap })
  }
  /** A map from the library as a new scene here. One never lined up goes on to the grid tool, which then tells the library. */
  async function sceneFromMap(map: LibraryMap) {
    const { sceneId } = await api<{ sceneId: string }>(base + '/library-maps/' + map.id + '/scene', { method: 'POST' })
    await refresh()
    if (!map.grid) { beginCalibration({ id: sceneId }, true, map.id); return }
    switchView(sceneId)
    if (phone) closePanels()
    setNotice('สร้างฉาก ' + map.name + ' แล้ว')
  }
  async function keepMap(target: Scene) {
    try {
      await api(base + '/scenes/' + target.id + '/library', { method: 'POST' })
      setNotice('เก็บแผนที่ของ ' + target.name + ' เข้าคลังแล้ว')
    } catch (error) { setError((error as Error).message) }
  }
  function endCalibration() { setCalibrating(undefined); setGridPreview(undefined) }
  const calibratingScene = dm && calibrating?.sceneId === scene?.id ? scene : undefined

  const sheetBody = (shown: Actor) => <SheetView key={shown.id} actor={shown} scene={scene} room={room} preferredTarget={attackTarget} chooseTarget={setAttackTarget}
    attack={(actionId, options, targetId) => sheetAttack.current?.(shown.id, actionId, options, targetId)}
    openBar={barActor(room, scene, shown.id) && (() => showActionBar(shown.id))}
    edit={() => setSheet({ initial: shown, actor: shown })} copy={() => saveToLibrary(shown)}
    drawArea={(shape, done) => { dispatchDock({ type: 'tuck' }); setSpellArea({ ...shape, done }) }}
    openTab={sheetTab?.actorId === shown.id ? sheetTab : undefined} startTab={sheetViews.current[shown.id]?.tab}
    onTab={tab => { sheetViews.current[shown.id] = { tab, top: sheetViews.current[shown.id]?.top ?? 0 }; saveSheet.current() }} send={send} />
  const bodies: Record<PanelId, () => ReactNode> = {
    scenes: () => <ScenePanel room={room} scene={scene} send={send} commandHere={commandHere} switchView={switchView}
 createScene={() => setModal('createScene')} editGrid={item => setModal({ sceneId: item.id })}
      calibrateGrid={beginCalibration} copyScene={item => setSceneOperation({ mode: 'copy', scene: item })}
      deleteScene={item => setSceneOperation({ mode: 'delete', scene: item })} uploadMap={uploadMap}
      keepMap={account ? target => void keepMap(target) : undefined}
      inviteLink={inviteLink} dmInviteLink={dmInviteLink} copyInvite={() => void copyInvite()} />,
    objects: () => <>
      <div className="section-head"><h2>Object ในฉาก</h2>{dm && scene && <button onClick={() => setObjectImport({ sceneId: scene.id, point: { x: 2, y: 2 } })}>นำเข้า Object</button>}</div>
      <button className="library-shortcut" onClick={openObjectLibrary}>เปิดคลัง Object ส่วนตัว</button>
      {!scene?.objects?.length && <EmptyState title="ยังไม่มี Object ในฉาก"
        hint={dm ? 'คลิกขวาที่ช่องบนกระดานแล้วเลือก “นำเข้า Object ที่นี่” หรือวางจากคลังส่วนตัว' : 'กล่อง ประตู และสิ่งของที่ DM วางในฉากจะแสดงที่นี่'} />}
      {scene?.objects?.map(item => <button className="scene-item" key={item.id} onClick={() => setObjectTarget(item.id)}>
        <span>{item.name}</span><small>{objectLabels[item.kind]}</small>
      </button>)}
    </>,
    sheets: () => <>
      {placementPoint && <p className="feedback">เลือกชีตหรือมอนสเตอร์เพื่อวางที่ช่อง {placementPoint.x}, {placementPoint.y}</p>}
      <div className="section-head"><h2>ชีต</h2><div className="inline">
        <button onClick={() => { setLibrarySection('sheets'); openPanel('library') }}>เปิดคลังชีต</button>
        <button onClick={() => setWizard(true)}>+ ตัวละคร</button>
      </div></div>
      {!room.actors.length && <EmptyState title="ยังไม่มีชีตในห้อง"
        hint={dm ? 'สร้างมอนสเตอร์จาก “+ ต้นแบบ” ด้านล่าง หรือค้นใน Monster Manual (N)' : 'กด “+ ตัวละคร” เพื่อสร้างทีละขั้น หรือเปิดคลังชีตเพื่อใช้ตัวละครเดิม'} />}
      {room.actors.map(item => {
        const token = scene?.tokens.find(token => token.actorId === item.id)
        const roleLabel = token?.role && tokenRoleLabels[token.role]
        return <div className="actor-item" key={item.id}
          {...(scene && !token ? tokenDragProps({ source: { actorId: item.id }, name: item.kind === 'pc' ? item.name : undefined, ownerId: item.ownerId }) : {})}>
          <button className={pickedActor === item.id ? 'selected' : ''} aria-label={item.name} aria-description={roleLabel}
            onClick={() => showActor(item.id)}>{item.name}{roleLabel && <small className="actor-token-role" aria-hidden="true">{roleLabel}</small>}</button>
          {scene && <button aria-label={'วาง ' + item.name} disabled={Boolean(token)}
            onClick={() => chooseToken({ actorId: item.id }, item.kind === 'pc' ? item.name : undefined, item.ownerId)}>วาง</button>}
        </div>
      })}
      {dm && <><div className="section-head"><h2>มอนสเตอร์</h2><div className="inline">
        {room.templates.length > 0 && <button title="ดึงค่าสเตตัส เซฟ สกิล การโจมตี และภาพล่าสุดจาก SRD · ชื่อและของที่ตั้งไว้ยังอยู่ · Token ที่วางแล้วไม่เปลี่ยน"
          onClick={() => void upgradeTemplates(room.templates)}>อัปเดตทั้งหมดจาก SRD</button>}
        <button onClick={() => setSheet({ initial: blankSheet('monster'), asTemplate: true })}>+ ต้นแบบ</button></div></div>
        {!room.templates.length && <EmptyState title="ยังไม่มีต้นแบบมอนสเตอร์" hint="ค้นจาก Monster Manual (N) แล้วบันทึกเป็นต้นแบบ หรือกด “+ ต้นแบบ” เพื่อเขียนเอง" />}
        {room.templates.map(item => <div className="actor-item" key={item.id} {...(scene ? tokenDragProps({ source: { templateId: item.id } }) : {})}>
          <button onClick={() => setSheet({ initial: item.sheet, template: item, asTemplate: true })}>{item.sheet.name}</button>
          <button aria-label={'อัปเดต ' + item.sheet.name + ' จาก SRD'} title="อัปเดตจาก SRD" onClick={() => void upgradeTemplates([item])}>↻</button>
          {scene && <button onClick={() => chooseToken({ templateId: item.id })}>วาง</button>}
        </div>)}</>}
    </>,
    items: () => <ItemCatalogPicker actionLabel={scene ? 'วางบนฉาก' : 'เปิดฉากก่อนวางไอเทม'} close={() => isWindow(dock, 'items') ? closePanel('items') : closePanels()}
      choose={item => {
        if (!scene) return false
        setPlacing(undefined); setObjectPlacement(undefined)
        setItemPlacement({ sceneId: scene.id, item })
        closePanels()
        return true
      }} />,
    manual: () => <MonsterManual
      addTemplate={dm ? sheet => send({ type: 'template', sheet }) : undefined}
      placeMonster={scene ? sheet => chooseToken({ sheet }) : undefined}
      dragMonster={scene ? sheet => tokenDragProps({ source: { sheet } }) : undefined} />,
    library: () => <PersonalLibrary key={account?.email} useAccount={Boolean(account)} roomName={room.me.name} dm={dm} draft={libraryDraft} clearDraft={() => setLibraryDraft(undefined)}
      accountForm={<AccountPanel account={account} change={changeAccount} initialMode="register" />}
      placeMonster={scene ? placeFromLibrary : undefined}
      dragMonster={scene ? value => tokenDragProps({ source: { sheet: value } }) : undefined}
      section={librarySection} selectSection={setLibrarySection} objectDraft={objectDraft} clearObjectDraft={() => setObjectDraft(undefined)}
      makeScene={dm ? sceneFromMap : undefined}
      placeCharacter={scene ? placeFromLibrary : undefined}
      dragCharacter={scene ? value => tokenDragProps({ source: { sheet: value }, name: value.name }) : undefined}
      placeObject={dm && scene ? definition => {
        setPlacing(undefined)
        setObjectPlacement({ sceneId: scene.id, definition })
        if (phone) closePanels()
      } : undefined}
      importSheet={value => send({ type: value.kind === 'monster' ? 'template' : 'sheet', kind: value.kind, sheet: value })} />,
    account: () => <div className="account-settings"><AccountPanel account={account} change={changeAccount} />{account && <StoragePanel />}</div>,
    settings: () => <SettingsPanel role={role} replayTour={() => { closePanels(); setManageOpen(false); setTouring(true) }}
      windows={Boolean(dock.windows?.length)} resetLayout={resetLayout} />,
    combat: () => <>
      <div className="section-head"><h2>การต่อสู้</h2></div>
      {combat && <div className="encounter">
        <p>รอบ {combat.round}</p>
        {combat.order.map((entry, index) => <div key={entry.actorId} className={'turn ' + (index === combat.turn ? 'current' : '')}>
          <button onClick={() => room.actors.some(item => item.id === entry.actorId) && showActor(entry.actorId)}>{actorName(entry.actorId)}</button><b>{entry.initiative}</b>
        </div>)}
      </div>}
      {!combat && <EmptyState title="ยังไม่มีการต่อสู้ในฉากนี้" hint="เมื่อ DM เริ่มการต่อสู้ ลำดับเทิร์นจะขึ้นที่ด้านบนของกระดาน และจะมีป้ายบอกเมื่อถึงเทิร์นของคุณ" />}
    </>,
    actor: () => actor && sheetBody(actor),
    actor2: () => otherActor && sheetBody(otherActor),
    log: () => <AdventureLog room={room} send={send} />,
    handouts: () => <HandoutsPanel room={room} send={send} open={handout => setReading(handout.id)} />,
    documents: () => <DocumentsPanel room={room} send={send} open={setReadingNote} />,
    music: () => <MusicPanel room={room} send={send} refresh={refresh} />,
    // 0.23: the dice bar holds the dice; this panel body is never opened (openPanel routes 'dice' to the bar).
    dice: () => rollHistory,
    world: () => <WorldMapPanel room={room} send={send} open={setViewingMap} />,
    encounters: () => <EncounterPanel room={room} sceneId={scene?.id} send={send} place={placement => {
      if (!scene) return
      setPlacing(undefined); setObjectPlacement(undefined); setItemPlacement(undefined)
      setEncounterPlacement({ ...placement, sceneId: scene.id })
      closePanels()
    }} />,
  }

  // On a phone one sheet shows at a time: the tab stands for the tucked one, or for the second one while the first shows.
  const frontSheet = dock.front === 'actor2' && otherOpen && otherActor ? 'actor2' : 'actor'
  const backSheet = frontSheet === 'actor2' ? 'actor' : 'actor2'
  const tabId: 'actor' | 'actor2' | undefined = !phone ? undefined : dock.tucked ? frontSheet : dock.open.includes(backSheet) ? backSheet : undefined
  const tabActor = tabId === 'actor' ? sheetOpen ? actor : undefined : otherOpen ? otherActor : undefined
  const roleDefs = panelsFor(role)
  /** DM: player characters with a main token in another scene but none in the scene on screen. */
  const partyMissing = dm && scene ? room.actors.filter(item => item.kind === 'pc' && !scene.tokens.some(token => token.actorId === item.id)
    && room.scenes.some(other => other.id !== scene.id && other.tokens.some(token => token.actorId === item.id && token.role === 'character'))) : []
  /** Player characters with a token in the scene on screen: who a party rest covers. */
  const partyIds = room.actors.filter(item => item.kind === 'pc' && scene?.tokens.some(token => token.actorId === item.id)).map(item => item.id).slice(0, 12)
  const paletteCommands: PaletteCommand[] = [
    ...roleDefs.filter(panel => panel.inRail || panel.id === 'dice').map(panel => ({
      id: 'panel-' + panel.id, label: 'เปิด ' + panel.label, group: 'แผง · ' + groupLabels[panel.group],
      keywords: panel.keywords, shortcut: panel.shortcut, run: () => openPanel(panel.id)
    })),
    ...(dm ? [
      { id: 'create-scene', label: 'สร้างฉากใหม่', group: 'DM', keywords: 'scene new ฉาก', run: () => setModal('createScene') },
      ...(scene && preparing ? [{ id: 'publish', label: 'เปิดฉากนี้ให้ผู้เล่น', group: 'DM', keywords: 'publish activate show เปิด', run: () => void commandHere({ type: 'activate' }) }] : []),
      ...(scene ? [{ id: 'grid', label: 'ตั้งค่า Grid ของฉากนี้', group: 'DM', keywords: 'grid cell origin', run: () => setModal({ sceneId: scene.id }) }] : []),
      ...(scene?.tokens.length ? [{ id: 'combat', label: combat ? 'เปิดแผงต่อสู้' : 'เตรียมการต่อสู้', group: 'DM', keywords: 'combat initiative fight', run: () => openPanel('combat') }] : []),
      { id: 'manage', label: 'เปิดห้องเก็บของ DM', group: 'DM', keywords: 'manage token item loot scene จัดการ', shortcut: 'M', run: () => setManageOpen(true) },
      ...(scene?.map ? [{ id: 'calibrate', label: 'ปรับ Grid บนภาพ', group: 'DM', keywords: 'grid calibrate align map ปรับ', run: () => beginCalibration(scene) }] : []),
      ...(partyIds.length ? [
        { id: 'short-rest-party', label: 'พักสั้นทั้งกลุ่ม (Short Rest)', group: 'DM', keywords: 'rest short party พัก', run: () => void send({ type: 'rest', actorIds: partyIds, kind: 'short' }) },
        { id: 'long-rest-party', label: 'พักยาวทั้งกลุ่ม (Long Rest)', group: 'DM', keywords: 'rest long party พัก นอน', run: () => void send({ type: 'rest', actorIds: partyIds, kind: 'long' }) }
      ] : []),
      ...(partyMissing.length ? [{ id: 'bring-party', label: 'พาผู้เล่นมาฉากนี้ (' + partyMissing.length + ')', group: 'DM', keywords: 'party move bring scene พา ย้าย กลุ่ม', run: () => void commandHere({ type: 'bringParty' }) }] : []),
      { id: 'private-roll', label: privateRoll ? 'เลิกทอยลับ' : 'ทอยลับ (เฉพาะ DM เห็น)', group: 'DM', keywords: 'private secret roll ลับ', run: () => setPrivateRoll(!privateRoll) }
    ] : []),
    { id: 'roll-d20', label: 'ทอย d20', group: 'ลูกเต๋า', keywords: 'roll dice', run: () => void send({ type: 'roll', formula: '1d20' }) },
    { id: 'sound', label: usePrefs.getState().sound ? 'ปิดเสียงลูกเต๋า' : 'เปิดเสียงลูกเต๋า', group: 'ลูกเต๋า', keywords: 'sound mute audio เสียง',
      run: () => usePrefs.getState().setSound(!usePrefs.getState().sound) },
    ...[4, 6, 8, 10, 12, 100].map(die => ({ id: 'roll-d' + die, label: 'ทอย d' + die, group: 'ลูกเต๋า', keywords: 'roll dice', run: () => void send({ type: 'roll', formula: '1d' + die }) })),
    ...(mainToken ? [{ id: 'focus-main', label: 'ไปที่ ' + actorName(mainToken.actorId), group: 'กระดาน', keywords: 'camera center main character ตัวหลัก', run: focusMain }] : []),
    ...(inviteLink ? [{ id: 'invite', label: 'คัดลอกลิงก์เชิญผู้เล่น', group: 'โต๊ะ', keywords: 'invite link share เชิญ', run: () => void copyInvite() }] : []),
    { id: 'undo', label: 'ย้อนสิ่งที่ฉันทำล่าสุด (Ctrl+Z)', group: 'โต๊ะ', keywords: 'undo ย้อน ctrl z', run: () => void send({ type: 'undo' }) },
    { id: 'redo', label: 'ทำซ้ำสิ่งที่เพิ่งย้อน (Ctrl+Y)', group: 'โต๊ะ', keywords: 'redo ทำซ้ำ ctrl y', run: () => void send({ type: 'redo' }) },
    { id: 'reset-ui', label: 'รีเซ็ตตำแหน่ง UI', group: 'โต๊ะ', keywords: 'reset layout ui move position รีเซ็ต ย้าย', run: resetLayout },
    { id: 'close-panels', label: 'ปิดแผงทั้งหมด', group: 'โต๊ะ', keywords: 'close hide escape', shortcut: 'Esc', run: () => { dispatchDock({ type: 'close', id: 'actor' }); dispatchDock({ type: 'closeAll' }); dispatchDock({ type: 'closeWindows' }); setDmCombat(false) } },
    { id: 'tour', label: 'เริ่มทัวร์แนะนำ', group: 'ช่วยเหลือ', keywords: 'tour help guide ทัวร์ ช่วยเหลือ วิธีใช้', run: () => { closePanels(); setManageOpen(false); setTouring(true) } },
    { id: 'home', label: 'กลับหน้าแรก', group: 'โต๊ะ', keywords: 'home lobby leave ออก', run: () => { location.href = '/' } }
  ]

  return <main className={'table hud' + (combatOpen ? ' with-combat' : '') + (showTurnRail ? ' in-combat' : '')}>
    <HudTopBar fighting={Boolean(published?.combat)} sceneName={scene?.name} roomName={room.name} preparing={preparing} live={Boolean(scene && scene.id === room.activeSceneId)}
      canPublish={preparing} publish={() => void commandHere({ type: 'activate' })}
      railOpen={railOpen} toggleRail={() => { if (!railOpen) dispatchDock({ type: 'tuck' }); setRailOpen(open => !open) }} openPalette={() => setPaletteOpen(true)}
      openManage={dm ? () => setManageOpen(true) : undefined} bringParty={partyMissing.length ? { names: partyMissing.map(item => item.name), run: () => void commandHere({ type: 'bringParty' }) } : undefined} online={online} me={room.me.name} dm={dm} />
    <PanelRail items={roleDefs} isPressed={isPressed} choose={choosePanel} open={railOpen} />
    <Dock items={[...dock.open, ...(dock.folded?.waiting ?? []), ...(dock.windows ?? []).filter(item => item.open).map(item => item.id).sort()]
      .filter(id => id === 'actor' ? actor : id === 'actor2' ? otherActor : true).map(id => ({
      id, title: panelById(id).label, body: bodies[id](),
      ...(id === 'actor' ? { key: 'sheet-' + selected, scroll: sheetScroll(selected) } : id === 'actor2' ? { key: 'sheet-' + otherSheet, scroll: sheetScroll(otherSheet) } : {})
    }))}
      pinned={dock.pinned} pin={id => dispatchDock({ type: 'pin', id })} close={closePanel}
      tuck={phone ? () => dispatchDock({ type: 'tuck' }) : undefined}
      hidden={[...(dock.folded?.waiting ?? []), ...(!phone ? [] : dock.tucked ? sheetIds : tabId ? [tabId] : [])]}
      windows={(dock.windows ?? []).filter(item => item.open)} dockFront={Boolean(dock.dockFront)} raiseDock={() => dispatchDock({ type: 'raiseDock' })} detach={floats ? (id, place) => dispatchDock({ type: 'detach', id, place }) : undefined}
      attach={id => dispatchDock({ type: 'attach', id })} raise={id => dispatchDock({ type: 'raise', id })} place={(id, place) => dispatchDock({ type: 'place', id, place })}
      tab={tabId && tabActor && { name: tabActor.name, show: () => dispatchDock({ type: 'show', id: tabId }) }} />
    <section className="workspace" aria-label="ฉากปัจจุบัน">
      {scene ? <Board key={scene.id} command={commandHere} attackDrop={(attackerId, targetId) => {
        if (dm) { setCombatTarget(targetId); void commandHere({ type: 'sheetRoll', rollType: 'attack', actorId: attackerId, targetId }) }
        else { setAttackTarget(targetId); void commandHere({ type: 'sheetRoll', rollType: 'attack', actorId: attackerId, targetId }) }
      }} scene={scene} room={room} selected={boardSelected} targetId={combatOpen ? combatTarget : attackTarget || undefined}
        mainTokenId={mainTokenId}
        quickHp={async (actorId, text) => {
          const change = readHpChange(text)
          if (!change) { setError('ใส่ตัวเลข เช่น 8 เพื่อรักษา หรือ -15 เพื่อลด HP'); return false }
          return commandHere({ type: 'adjustHp', actorId, ...change })
        }}
        calibrate={calibratingScene ? rect => setCalibrating(current => current && { ...current, rect }) : undefined}
        gridOverride={calibratingScene ? gridPreview : undefined}
        focus={cameraFocus} areaKind={spellArea?.kind ?? (combatOpen ? areaKind : undefined)} preview={!spellArea && combatOpen ? areaPreview : undefined}
        targeting={aim ? { actorId: aim.actorId, ...aim.def.range, picked: aim.picked,
          pick: actorId => pickTarget.current?.(actorId),
          label: actorId => aimNote(room, scene, aim, actorId) } : undefined}
        areaSize={spellArea?.squares} areaLabel={spellArea && 'ลากเพื่อวาง ' + spellArea.label + ' · Esc ยกเลิก'}
        onArea={area => {
          if (spellArea) { setSpellArea(undefined); spellArea.done(area); return }
          setAreaPreview(area); setAreaKind(undefined)
        }}
        select={value => {
          // An open sheet stays on its character; on a phone it tucks away for the map.
          dispatchDock({ type: 'tuck' })
          setBarPick(undefined)
          if (combatOpen && combat) {
            setCombatTarget(value === combat.order[combat.turn].actorId ? '' : value)
            return
          }
          setBoardSelected(value)
          // Someone else's creature becomes the attack target.
          if (value && !dm && !room.actors.some(item => item.id === value)) setAttackTarget(value)
        }}
        move={tokens => void dropTokens(scene.id, tokens)}
        copy={copyBoard} paste={position => void pasteBoard(position)}
        drop={dropToken}
        moveObject={object => void dropObject(scene.id, object)}
        place={placingEncounter ? point => {
          const { label: _label, sceneId: _scene, ...placement } = placingEncounter
          void commandHere({ type: 'placeEncounter', ...placement, x: Math.floor(point.x), y: Math.floor(point.y) })
            .then(ok => { if (ok) setEncounterPlacement(undefined) })
        } : placingItem ? point => void commandHere({ type: 'placeItem', item: placingItem, ...point })
          .then(ok => { if (ok) setItemPlacement(undefined) })
          : placingObject ? point => void commandHere({ type: 'importObject', definition: placingObject, ...point })
          .then(ok => { if (ok) setObjectPlacement(undefined) })
          : placing && (point => void placeToken(placing, point).then(ok => { if (ok) setPlacing(undefined) }))}
        placementLabel={placingEncounter ? 'คลิกช่องเพื่อวาง ' + placingEncounter.label + (placingEncounter.start ? ' แล้วเริ่มต่อสู้' : '') : placingItem ? 'คลิกช่องเพื่อวาง ' + placingItem.name : placingObject && 'คลิกช่องเพื่อวาง ' + placingObject.name}
        actions={(token, point, object) => {
          if (object) return [
            { label: 'โต้ตอบกับ Object', run: () => setObjectTarget(object.id) },
            ...(objectOwner(object, room.members) === room.me.id ? [{
              label: object.copyShared ? 'ปิดสิทธิ์คัดลอก' : 'อนุญาตให้คนในห้องคัดลอก',
              run: () => void commandHere({ type: 'boardCopySharing', objectId: object.id, shared: !object.copyShared })
            }] : [])
          ]
          if (!token) return [
            { label: 'วาง Token ที่นี่', run: () => { setPlacementPoint(point); openPanel('sheets') } },
            ...(canPlace ? [
              { label: 'นำเข้า Object ที่นี่', run: () => setObjectImport({ sceneId: scene.id, point }) },
              { label: 'เปิดคลัง Object ส่วนตัว', run: openObjectLibrary },
              { label: 'ตั้งค่า Grid', run: () => setModal({ sceneId: scene.id }) }
            ] : []),
            // 0.18: encounters saved on this scene go straight onto the clicked square.
            ...(dm ? (room.encounters ?? []).filter(item => item.sceneId === scene.id).map(item => ({
              label: 'วาง Encounter ' + item.name + ' ที่นี่',
              run: () => void commandHere({ type: 'placeEncounter', encounterId: item.id, x: Math.floor(point.x), y: Math.floor(point.y) })
            })) : []),
            { label: 'เปิดลูกเต๋า', run: () => openPanel('dice') }
          ]
          const accessible = room.actors.find(item => item.id === token.actorId)
          const lootable = room.publicActors.find(item => item.id === token.actorId && item.lootable)
          const foe = room.publicActors.find(item => item.id === token.actorId && item.kind === 'monster' && item.hp > 0)
          // 0.30: move Hunter's Mark once its creature is down (attacks, Grapple, Help, Dodge… come from the Action Bar's model below).
          const marking = attacker?.effects?.some(effect => effect.condition === 'Concentration' && isHuntersMark(effect.sourceLabel ?? ''))
            && !room.publicActors.some(item => markedBy(attacker.id, item) && item.hp > 0)
          const combatMoves = !dm && attacker && foe && marking && !markedBy(attacker.id, foe) ? [{ label: 'ย้าย Hunter’s Mark มาที่ ' + foe.name + ' (Bonus Action)',
            run: () => void commandHere({ type: 'moveMark', actorId: attacker.id, targetId: foe.id }) }] : []
          // 0.31: the Action Bar's actions that fit this token (same model as the bar).
          const acting = barActor(room, scene, [barPick, boardSelected].find(id => id && id !== token.actorId))
            ?? barActor(room, scene, combat?.order[combat.turn]?.actorId) ?? (dm ? undefined : attacker)
          const barMenu = acting ? tokenMenuActions(room, scene, acting.id, token.actorId, next => fireAction.current?.(next), showSpells, spellLookup) : []
          return [
            ...barMenu,
            ...combatMoves,
            ...(lootable ? [{ label: lootable.lootResult ? 'ดูผลค้นศพ' : 'ค้นศพ / Loot', run: () => setLootTarget(token.actorId) }] : []),
            ...(accessible ? [{ label: 'เปิดชีต', run: () => showActor(accessible.id) }] : []),
            { label: 'Condition', run: () => setConditionTarget(token.actorId) },
            ...(accessible?.ownerId === room.me.id && token.role !== 'character' ? [{
              label: token.copyShared ? 'ปิดสิทธิ์คัดลอก' : 'อนุญาตให้คนในห้องคัดลอก',
              run: () => void commandHere({ type: 'boardCopySharing', tokenId: token.id, shared: !token.copyShared })
            }] : []),
            ...(accessible?.kind === 'pc' && !accessible.temp && token.role ? [{
              label: token.role === 'character' ? 'ตั้งเป็น Companion Token' : 'ตั้งเป็น Character Token',
              run: () => void commandHere({ type: 'tokenRole', tokenId: token.id, role: token.role === 'character' ? 'companion' : 'character' })
            }] : []),
            // 0.28: players adjust their own Character's and Companion's HP too (the DM: anyone's).
            ...(dm || (accessible && accessible.kind === 'pc' && accessible.life !== 'dead' && controlsActor(accessible, room.me.id))
              ? [{ label: 'ปรับ HP', run: () => setHpTarget(token.actorId) }] : []),
            ...(dm ? [
              // 0.18: the DM brings the dead back by healing them (the HP dialog, heal mode).
              ...(accessible?.life === 'dead' ? [{ label: 'ชุบชีวิต', run: () => setHpTarget(token.actorId) }] : []),
              { label: 'นำ Token ออกจากฉาก', disabled: combat?.order.some(entry => entry.actorId === token.actorId),
                run: () => void commandHere({ type: 'removeToken', tokenId: token.id }) }
            ] : []),
            { label: 'เปิดการต่อสู้', run: () => openPanel('combat') }
          ]
        }} />
        : <div className="empty">{dm
          ? <EmptyState title="สร้างฉากเพื่อเริ่มจัดกระดาน" hint="ตั้งชื่อฉาก อัปโหลดแผนที่ แล้ววาง Token ผู้เล่นและมอนสเตอร์จาก Monster Manual">
              <button className="primary" onClick={() => setModal('createScene')}>สร้างฉาก</button>
            </EmptyState>
          : <EmptyState title="รอ DM เปิดฉาก" hint="ระหว่างนี้สร้างตัวละครไว้ก่อนได้ พอ DM เปิดฉากแล้วค่อยลากลงกระดาน">
              <button className="primary" onClick={() => setWizard(true)}>สร้างตัวละคร</button>
            </EmptyState>}</div>}
      {(placing || placingObject || placingItem || placingEncounter) && <button className="cancel-placement" onClick={() => { setPlacing(undefined); setObjectPlacement(undefined); setItemPlacement(undefined); setEncounterPlacement(undefined) }}>ยกเลิกการวาง</button>}
      {!placing && !placingObject && !placingItem && !placingEncounter && <div className="board-status">
        {mainToken && <button className="main-token-control" title="คลิกเพื่อไปที่ตัวละครหลัก" onClick={focusMain}>
          <kbd>↑ ↓ ← →</kbd><span>{actorName(mainToken.actorId)}</span>
        </button>}
        {combat ? <button onClick={() => choosePanel('combat')}>รอบ {combat.round} · {turnName}</button>
          : dm && scene?.tokens.length ? <button onClick={() => choosePanel('combat')}>เตรียมการต่อสู้</button> : null}
      </div>}
      <DiceBar room={room} scene={scene} send={commandHere} rolls={room.rolls} history={rollHistory} open={diceOpen} setOpen={setDiceOpen}
        privateRoll={privateRoll} setPrivateRoll={setPrivateRoll} targetId={dm ? combatTarget || boardSelected || undefined : attackTarget || undefined} pickedActorId={boardSelected || undefined} />
      <CombatFeedback fighting={Boolean(published?.combat)} room={room} />
      <DiceReveal rolls={room.rolls} />
      <RollFeed rolls={room.rolls} />
      {scene && showTurnRail && <InitiativeBar scene={scene} room={room} send={commandHere} focus={actorId => {
        if (menuOpen) closePanels()
        setCameraFocus(current => ({ actorId, sequence: (current?.sequence ?? 0) + 1 }))
      }} />}
      {scene?.combat && scene.id === room.activeSceneId && <TurnBanner scene={scene} room={room} send={commandHere} />}
      <DamageQueue room={room} send={send} />
      <RiderOffers room={room} send={commandHere} />
      <ActionHost room={room} scene={scene} selectedId={boardSelected || undefined} barPick={barPick} clearSelected={() => { setBoardSelected(''); setBarPick(undefined) }}
        unfold={unfoldBar} setUnfold={setUnfoldBar}
        showToken={actorId => setCameraFocus(current => ({ actorId, sequence: (current?.sequence ?? 0) + 1, ifHidden: true }))} aim={aim} setAim={setAim} openSpells={showSpells} fireRef={fireAction} attackRef={sheetAttack} showBoard={() => { if (phone) dispatchDock({ type: 'tuck' }) }} pickRef={pickTarget}
        drawArea={(shape, done) => setSpellArea({ ...shape, done })} />
      <EncounterEnd scene={scene} />
      <PendingSaves room={room} send={commandHere} />
      <OpportunityCards room={room} scene={scene} send={commandHere} />
      {calibratingScene && <GridCalibrator key={calibrating!.opened} scene={calibratingScene} rect={calibrating!.rect} uploaded={calibrating!.uploaded} preview={setGridPreview} cancel={endCalibration}
        save={async fit => {
          const ok = await send({ type: 'scene', sceneId: calibratingScene.id, name: calibratingScene.name, ...fit })
          if (ok) {
            endCalibration()
            setNotice('บันทึก Grid ของ ' + calibratingScene.name + ' แล้ว')
            if (calibrating!.libraryMap) await api('/api/files/maps/' + calibrating!.libraryMap + '/grid', json(fit, 'PUT')).catch(error => setError('คลังยังไม่ได้ค่า Grid นี้: ' + (error as Error).message))
          }
          return ok
        }} />}
    </section>
    {combatOpen && <CombatPanel key={scene?.id} room={room} scene={scene} targetId={combatTarget} setTarget={setCombatTarget}
      shape={areaKind} preview={areaPreview} clearArea={clearArea}
      chooseArea={kind => { setAreaPreview(undefined); setAreaKind(kind) }}
      send={commandHere} close={() => setDmCombat(false)}
      advanced={(acting, target) => <ActorActions key={acting.id} actor={acting} room={room} scene={scene} send={commandHere} combatTarget={target} />} />}
    <CutsceneStage room={room} send={send} />
    {readingNote && <NoteReader key={readingNote.itemId} room={room} note={readingNote} send={send} close={() => setReadingNote(undefined)} />}
    {readingHandout && dm && <HandoutViewer room={room} handout={readingHandout} close={() => setReading(undefined)} />}
    <WorldMapPresenter room={room} send={send} />
    {viewedMap && <WorldMapViewer room={room} map={viewedMap} send={send} close={() => setViewingMap(undefined)}
      placeEncounter={dm ? (encounter, sceneId) => {
        // 0.18: from a pin, straight to placing its encounter in the pin's scene (or the scene on screen).
        const target = sceneId ?? scene?.id
        if (!target) { setError('ยังไม่มีฉากให้วาง Encounter'); return }
        if (target !== scene?.id) setFocusScene(target)
        setPlacing(undefined); setObjectPlacement(undefined); setItemPlacement(undefined)
        setEncounterPlacement({ label: encounter.name, start: false, encounterId: encounter.id, sceneId: target })
        setViewingMap(undefined)
        closePanels()
      } : undefined} />}
    <RollMenuHost />
    <ImageScaleHost />
    <MusicPlayer room={room} />
    <XpAward room={room} scene={scene} send={commandHere} />
    {sending > 0 && <div className="send-status" aria-live="polite">กำลังส่ง…{sending > 1 ? ` (${sending})` : ''}</div>}
    {(error || notice) && <div className="toast" role={error ? 'alert' : 'status'}>{error || notice}<StorageLink message={error} /><button aria-label="ปิดข้อความ" onClick={clearMessages}>×</button></div>}
    {manageOpen && dm && <ManageScreen room={room} send={send} close={() => setManageOpen(false)}
      openSheet={target => { setManageOpen(false); showActor(target.id) }}
      goTo={(sceneId, actorId) => {
        setManageOpen(false)
        switchView(sceneId)
        setCameraFocus(current => ({ actorId, sequence: (current?.sequence ?? 0) + 1 }))
      }}
      viewScene={sceneId => { setManageOpen(false); switchView(sceneId) }}
      copyScene={item => setSceneOperation({ mode: 'copy', scene: item })}
      deleteScene={item => setSceneOperation({ mode: 'delete', scene: item })} />}
    {touring && <Tour key={role} role={role} close={endTour} />}
    {showNews && <WhatsNew close={() => usePrefs.getState().update({ seenNews: appVersion })} openPanel={id => { usePrefs.getState().update({ seenNews: appVersion }); openPanel(id) }} />}
    {conditionCreature && <EffectsPanel key={conditionCreature.id} room={room} creature={conditionCreature} send={commandHere} close={() => setConditionTarget(undefined)}
      sources={(dm ? room.publicActors : room.actors).filter(item => scene?.tokens.some(token => token.actorId === item.id)).map(item => ({ id: item.id, name: item.name }))} />}
    {paletteOpen && <CommandPalette commands={paletteCommands} close={() => setPaletteOpen(false)} />}
    {(modal === 'createScene' || editingScene) && <SceneForm scene={editingScene} save={command => send(command, switchView)} cancel={() => setModal(undefined)} />}
    {sceneOperation && <SceneOperationForm key={sceneOperation.mode + sceneOperation.scene.id} operation={sceneOperation}
      save={async command => {
        const ok = await send(command, switchView)
        if (ok && sceneOperation.mode === 'delete' && sceneOperation.scene.id === scene?.id) switchView('')
        return ok
      }} cancel={() => setSceneOperation(undefined)} />}
    {objectImport && dm && objectImport.sceneId === scene?.id && <ObjectEditor point={objectImport.point}
      save={(definition, position) => send({ type: 'importObject', sceneId: objectImport.sceneId, definition, ...position })}
      close={() => setObjectImport(undefined)} />}
    {sceneObject && <ObjectActions key={sceneObject.id} item={sceneObject} selected={pickedActor} dm={dm}
      actors={sceneObject.kind === 'shop' ? room.actors.filter(actor => actor.kind === 'pc' || scene?.tokens.some(token => token.actorId === actor.id))
        : room.actors.filter(actor => scene?.tokens.some(token => token.actorId === actor.id))}
      send={commandHere} close={() => setObjectTarget(undefined)} copy={dm ? () => {
        setObjectDraft(objectDefinition(sceneObject))
        setObjectTarget(undefined)
        openObjectLibrary()
      } : undefined} />}
    {lootMonster && <LootDialog key={lootMonster.id} monster={lootMonster} stats={room.actors.find(item => item.id === lootMonster.id)}
      characters={room.actors.filter(item => item.kind === 'pc' && item.life === 'active' && scene?.tokens.some(token => token.actorId === item.id))}
      dm={dm} sceneActive={scene?.id === room.activeSceneId} send={commandHere} close={() => setLootTarget(undefined)} />}
    {hpActor && hpTarget && <HpPopover actor={hpActor} token={hpTarget.token} close={() => setHpTarget(undefined)}
      submit={async (text, mode, damageKind) => {
        if (mode === 'temp') {
          const amount = readHpChange(text)?.amount
          return Boolean(amount) && commandHere({ type: 'adjustHp', actorId: hpActor.id, amount, mode: 'temp' })
        }
        const change = readHpChange(text)
        if (!change) { setError('ใส่ตัวเลข เช่น 8 เพื่อรักษา หรือ -15 เพื่อลด HP'); return false }
        return commandHere({ type: 'adjustHp', actorId: hpActor.id, ...change, damageKind })
      }} />}
    {wizard && <CharacterWizard close={() => setWizard(false)}
      save={async value => {
        const ok = await send({ type: 'sheet', kind: 'pc', sheet: value })
        if (ok) { setNotice('สร้าง ' + value.name + ' แล้ว · ลากชื่อจากชีตในห้องลงกระดานเพื่อวาง'); openPanel('sheets') }
        return ok
      }}
      openEditor={(initial, report) => { setWizard(false); setSheet({ initial: initial ?? blankSheet(), report }) }} />}
    {sheet && <SheetEditor initial={sheet.initial} editInventory={!sheet.actor} report={sheet.report} copy={sheet.template ? () => { saveToLibrary(sheet.template!.sheet); setSheet(undefined) } : undefined}
      cancel={() => setSheet(undefined)} save={value => void send({
      type: sheet.asTemplate ? 'template' : 'sheet', actorId: sheet.actor?.id, templateId: sheet.template?.id, kind: value.kind, sheet: value,
      // 0.32.1 r5: the creature as the editor opened, so fields left alone follow the server, not the screen then.
      base: sheet.actor
    }).then(ok => { if (ok) { setSheet(undefined); if (!sheetPinned) openPanel('sheets') } })} />}
  </main>
}

/**
 * 0.28: adjusting HP opens beside the pointer instead of over the board, so the token stays in view.
 * Quick steps fill the amount; Enter (or the button) applies it. Esc or a click elsewhere closes it.
 */
function HpPopover({ actor, token, close, submit }: {
  actor: Actor; token: Rect; close: () => void
  submit: (text: string, mode: string, damageKind: string) => Promise<boolean>
}) {
  const [amount, setAmount] = useState('')
  const box = useRef<HTMLFormElement>(null)
  const width = Math.min(288, window.innerWidth - 16)
  const [place, setPlace] = useState<{ left: number; top: number; maxHeight?: number }>({ left: -9999, top: 0 })
  // Placed from its real height (it grows when the fold opens): beside the token if it fits,
  // else below or above it; never over the token, and always inside the window (it scrolls inside if it must).
  useLayoutEffect(() => {
    const element = box.current
    if (!element) return
    const fit = () => setPlace(hpPopoverPlace(token, { width, height: element.scrollHeight }, { width: window.innerWidth, height: window.innerHeight }))
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(element)
    window.addEventListener('resize', fit)
    return () => { watch.disconnect(); window.removeEventListener('resize', fit) }
  }, [token.left, token.top, width])
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (box.current && !box.current.contains(event.target as Node)) close() }
    // Registered after the click that opened it.
    const timer = setTimeout(() => window.addEventListener('pointerdown', outside, true))
    return () => { clearTimeout(timer); window.removeEventListener('pointerdown', outside, true) }
  }, [])
  const step = (by: number) => setAmount(value => {
    const next = (Number(value) || 0) + by
    return next ? String(next) : ''
  })
  return <form ref={box} className="dialog compact hp-popover" role="dialog" aria-label={'ปรับ HP · ' + actor.name} style={{ left: place.left, top: place.top, width, maxHeight: place.maxHeight }}
    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); close() } }}
    onSubmit={async event => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      if (await submit(amount, String(form.get('mode')), String(form.get('damageKind') ?? ''))) close()
    }}>
    <header><h2>ปรับ HP · {actor.name}</h2><button type="button" aria-label="ปิด" onClick={close}>×</button></header>
    <p className="hp-popover-now">HP <b>{actor.hp}/{actor.maxHp}</b>{actor.tempHp > 0 && <> · Temp {actor.tempHp}</>}</p>
    {actor.life === 'dead' && <p className="hp-revive-hint">เสียชีวิตแล้ว · ใส่จำนวนบวก เช่น 8 เพื่อชุบชีวิตด้วย HP เท่านั้น</p>}
    <label>จำนวน (ใส่ 8 = รักษา · -15 = ลด HP)<input aria-label="จำนวน" name="amount" value={amount} onChange={event => setAmount(event.target.value)}
      inputMode="numeric" autoFocus required placeholder="เช่น -15 หรือ 8" /></label>
    <div className="hp-popover-steps" role="group" aria-label="ขั้นปรับ HP">
      {[-10, -5, -1, 1, 5, 10].map(by => <button type="button" key={by} className={by < 0 ? 'hp-step-down' : 'hp-step-up'}
        aria-label={(by < 0 ? 'ลด ' : 'เพิ่ม ') + Math.abs(by)} onClick={() => step(by)}>{by > 0 ? '+' + by : '−' + Math.abs(by)}</button>)}
    </div>
    <details className="hp-popover-more"><summary>ประเภทความเสียหาย และ Temp HP</summary>
      <label>ประเภทเมื่อเป็นความเสียหาย<DamageTypeSelect /></label>
      <label>การปรับ<select name="mode"><option value="auto">เพิ่ม/ลด HP ตามเครื่องหมาย</option><option value="temp">ตั้ง Temporary HP</option></select></label>
    </details>
    <footer><button type="button" onClick={close}>ยกเลิก</button><button className="primary">ยืนยันการปรับ HP</button></footer>
  </form>
}

