import type { PanelId } from './panelRegistry.ts'
import type { PanelWindow, WindowPlace } from './windows.ts'

/**
 * Which panels are open in the right-hand dock.
 *
 * - The dock shows at most two panels, top first.
 * - Opening a panel replaces what is there, as the old drawer did, unless a
 *   panel is pinned: the pinned one stays on top and the new one goes under it.
 * - `stack` keeps the current top panel and puts the new one under it. It is
 *   used, for example, to show dice results under the sheet the roll came from.
 * - Your own character's sheet opens already pinned (`pin`), so it stays until
 *   you close it: its close button, or Escape once nothing else is open.
 * - A phone shows one panel at a time. There the open sheets tuck into a small
 *   tab (`tucked`) when something else needs the screen; `show` brings one back.
 *   With two sheets open, `front` is the one shown (or named on that tab), and
 *   the other waits in a tab above it. Wider screens ignore both.
 *
 * Desktop: a panel can be detached into a window over the board (`windows`, back to front).
 *
 * - Such a panel stays a window, also when closed and opened again, until it is put back in the dock.
 *   Panels opened, replaced or closed in the dock never touch the windows.
 * - `kept` on a window is what the pin is in the dock: Escape leaves it, or closes your own sheet last.
 * - A screen too small for windows folds them into the dock (`folded`) and gives them back when it grows.
 *   Panels the dock has no room for wait there, mounted but hidden, so nothing typed in them is lost.
 */
type SheetId = 'actor' | 'actor2'
export type DockState = {
  open: PanelId[]; pinned: PanelId | null; tucked?: boolean; front?: SheetId
  windows?: PanelWindow[]
  /** The dock was opened or used after the windows, so it lies over them. */
  dockFront?: boolean
  folded?: { windows: PanelWindow[]; waiting: PanelId[] }
}

export type DockAction =
  | { type: 'open'; id: PanelId; stack?: boolean; pin?: boolean }
  | { type: 'toggle'; id: PanelId }
  | { type: 'close'; id: PanelId }
  | { type: 'closeAll' }
  /** The Escape key: the panel under a pinned sheet first, then the sheet. `busy`: the key already cancelled something else. */
  | { type: 'escape'; busy?: boolean }
  | { type: 'pin'; id: PanelId }
  | { type: 'tuck' }
  | { type: 'show'; id: SheetId }
  | { type: 'detach'; id: PanelId; place: WindowPlace }
  | { type: 'attach'; id: PanelId }
  | { type: 'raise'; id: PanelId }
  | { type: 'raiseDock' }
  | { type: 'place'; id: PanelId; place: WindowPlace }
  | { type: 'closeWindows' }
  /** The two sheets trade places (docked or window). */
  | { type: 'swapSheets' }
  /** The first sheet closed: the second one takes over its role, where it stands. */
  | { type: 'promote'; pin: boolean }
  | { type: 'fold'; narrow: boolean }

export const emptyDock: DockState = { open: [], pinned: null, tucked: false, front: 'actor' }

const maxPanels = 2
const isSheet = (id: PanelId): id is SheetId => id === 'actor' || id === 'actor2'

const windowOf = (state: DockState, id: PanelId) => state.windows?.find(item => item.id === id)
/** Open on screen, in the dock or as a window. */
export const isOpen = (state: DockState, id: PanelId) => state.open.includes(id) || Boolean(windowOf(state, id)?.open)
export const isWindow = (state: DockState, id: PanelId) => Boolean(windowOf(state, id)?.open)
/** Stays on its creature when another sheet is asked for. A sheet in its own window always does. */
export const keepsSheet = (state: DockState) => state.pinned === 'actor' && state.open.includes('actor') || isWindow(state, 'actor')
/** The windows to remember on this device, also while a small screen has them folded away. */
export const windowsToKeep = (state: DockState) => state.folded
  ? unfold(state).windows! : state.windows ?? []

const otherSheet = (id: PanelId): PanelId => id === 'actor' ? 'actor2' : id === 'actor2' ? 'actor' : id
const changeWindow = (state: DockState, id: PanelId, patch: Partial<PanelWindow>, raise = false): DockState => {
  const found = windowOf(state, id)
  if (!found) return state
  const next = { ...found, ...patch }
  return { ...state, windows: raise ? [...state.windows!.filter(item => item !== found), next] : state.windows!.map(item => item === found ? next : item) }
}

/**
 * Which window Escape closes, if any: the one in use (`focused`), else, once the dock has nothing more to
 * close, the front one. Your own kept sheet goes last, and not when the key already cancelled something.
 */
export function escapeWindow(state: DockState, busy: boolean, focused?: PanelId): PanelId | undefined {
  const open = (state.windows ?? []).filter(item => item.open)
  const loose = open.filter(item => !item.kept)
  if (busy) return undefined
  if (focused && loose.some(item => item.id === focused)) return focused
  if (state.open.some(id => id !== state.pinned)) return undefined
  if (loose.length) return loose[loose.length - 1].id
  return state.open.includes('actor') ? undefined : open.find(item => item.id === 'actor')?.id
}

/** Put a window back in the dock. The dock holds two, so a third panel there takes over the window's place. */
function attached(state: DockState, id: PanelId): DockState {
  const from = windowOf(state, id)
  if (!from) return state
  const windows = state.windows!.filter(item => item !== from)
  const pinned = from.kept && (id === 'actor' || !state.pinned) ? id : state.pinned
  const others = state.open.filter(item => item !== id)
  const stays = others.find(item => item === pinned) ?? others[0]
  const open = [id, ...(stays ? [stays] : [])]
  if (id !== 'actor' && id !== pinned) open.reverse()
  const moved = others.filter(item => !open.includes(item)).map(item => ({ ...from, id: item, kept: false }))
  return { ...state, open, pinned: pinned && open.includes(pinned) ? pinned : null, windows: [...windows, ...moved], front: 'actor', tucked: false }
}

/** Small screens: sheets first, then what the dock already shows, then the front window. */
function fold(state: DockState): DockState {
  const windows = state.windows ?? []
  const shown = windows.filter(item => item.open).map(item => item.id).reverse()
  const all = [...state.open, ...shown]
  const wanted = [...all.filter(isSheet).sort(), ...all.filter(id => !isSheet(id))]
  const open = wanted.slice(0, maxPanels)
  const kept = windows.find(item => item.id === 'actor' && item.open)?.kept ? 'actor' : state.pinned
  return {
    ...state, open, pinned: kept && open.includes(kept) ? kept : null, windows: [],
    // Nothing to fold: a tucked sheet stays tucked.
    ...(shown.length ? { tucked: state.tucked || open.includes('actor') && open.some(id => !isSheet(id)), front: open.includes('actor') ? 'actor' as const : 'actor2' as const } : {}),
    folded: { windows, waiting: wanted.slice(maxPanels) }
  }
}
function unfold(state: DockState): DockState {
  if (!state.folded) return state
  const { folded, ...rest } = state
  const all = [...state.open, ...folded.waiting]
  const windows = folded.windows.map(item => ({
    ...item, open: all.includes(item.id), kept: state.open.includes(item.id) ? state.pinned === item.id : item.kept
  }))
  const open = all.filter(id => !windows.some(item => item.id === id)).slice(0, maxPanels)
  return { ...rest, open, pinned: state.pinned && open.includes(state.pinned) ? state.pinned : null, windows }
}

function opened(state: DockState, id: PanelId, stack: boolean, pin: boolean): DockState {
  if (windowOf(state, id)) return changeWindow(state, id, { open: true, ...(pin ? { kept: true } : {}) }, true)
  if (pin) return { ...state, open: [id, ...state.open.filter(item => item !== id && item === state.pinned)].slice(0, maxPanels), pinned: id, tucked: false, front: 'actor' }
  if (state.open.includes(id)) return isSheet(id) ? { ...state, tucked: false, front: id } : state
  const keep = state.pinned && state.open.includes(state.pinned) ? state.pinned : stack ? state.open[0] : undefined
  const open = keep && keep !== id ? [keep, id] : [id]
  return { ...state, open: open.slice(0, maxPanels), tucked: !isSheet(id) && open.includes('actor'), front: isSheet(id) ? id : 'actor' }
}

export function dockReducer(state: DockState, action: DockAction): DockState {
  let next = reduce(state, action)
  // What was opened or used last lies on top, dock or window.
  const used = action.type === 'raiseDock' ? 'dock'
    : (action.type === 'open' || action.type === 'toggle' || action.type === 'detach' || action.type === 'attach' || action.type === 'raise') && isOpen(next, action.id)
      ? isWindow(next, action.id) ? 'window' : 'dock' : undefined
  if (used && next.windows?.length && (next.dockFront ?? false) !== (used === 'dock')) next = { ...next, dockFront: used === 'dock' }
  // A waiting panel opened again is no longer waiting.
  const waiting = next.folded?.waiting.filter(id => !next.open.includes(id))
  return waiting && waiting.length !== next.folded!.waiting.length ? { ...next, folded: { ...next.folded!, waiting } } : next
}

function reduce(state: DockState, action: DockAction): DockState {
  switch (action.type) {
    case 'open': return opened(state, action.id, action.stack ?? false, action.pin ?? false)
    case 'toggle': return isOpen(state, action.id) ? dockReducer(state, { type: 'close', id: action.id }) : opened(state, action.id, false, false)
    case 'close': return windowOf(state, action.id) ? changeWindow(state, action.id, { open: false, kept: false }) : {
      ...state,
      open: state.open.filter(id => id !== action.id),
      pinned: state.pinned === action.id ? null : state.pinned,
      front: action.id === 'actor2' ? 'actor' : state.front
    }
    case 'closeAll': return state.pinned && state.open.includes(state.pinned)
      ? { ...state, open: [state.pinned], tucked: state.pinned === 'actor', front: 'actor' }
      : { ...state, open: [] }
    case 'escape': return state.pinned === 'actor' && state.open.length === 1 && !action.busy
      ? dockReducer(state, { type: 'close', id: 'actor' })
      : { ...dockReducer(state, { type: 'closeAll' }), tucked: state.tucked }
    case 'pin': return { ...state, pinned: state.pinned === action.id ? null : action.id }
    case 'tuck': return state.open.some(isSheet) && !state.tucked ? { ...state, tucked: true } : state
    case 'show': return { ...state, open: state.open.filter(isSheet), tucked: false, front: action.id }
    case 'detach': return state.open.includes(action.id) ? {
      ...state, open: state.open.filter(id => id !== action.id), pinned: state.pinned === action.id ? null : state.pinned,
      windows: [...(state.windows ?? []).filter(item => item.id !== action.id), { id: action.id, ...action.place, open: true, kept: state.pinned === action.id }]
    } : state
    case 'attach': return attached(state, action.id)
    case 'raise': return state.windows?.at(-1)?.id === action.id ? state : changeWindow(state, action.id, {}, true)
    case 'raiseDock': return state
    case 'place': return changeWindow(state, action.id, action.place)
    case 'closeWindows': return state.windows?.length ? { ...state, windows: state.windows.map(item => ({ ...item, open: false, kept: false })) } : state
    case 'swapSheets': {
      const swap = (windows: PanelWindow[]) => windows.map(item => ({ ...item, id: otherSheet(item.id), ...(isSheet(item.id) ? { kept: false } : {}) }))
      return {
        ...state, open: state.open.map(otherSheet), pinned: state.pinned === 'actor' ? null : state.pinned,
        ...(state.windows ? { windows: swap(state.windows) } : {}),
        ...(state.folded ? { folded: { windows: swap(state.folded.windows), waiting: state.folded.waiting.map(otherSheet) } } : {})
      }
    }
    case 'promote': {
      const next = { ...reduce(state, { type: 'swapSheets' }), tucked: false, front: 'actor' as const }
      if (!action.pin) return next
      return next.open.includes('actor') ? { ...next, pinned: 'actor' } : changeWindow(next, 'actor', { kept: true })
    }
    case 'fold': return action.narrow === Boolean(state.folded) ? state : action.narrow ? fold(state) : unfold(state)
  }
}
