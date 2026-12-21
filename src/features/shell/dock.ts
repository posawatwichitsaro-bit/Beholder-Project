import type { PanelId } from './panelRegistry.ts'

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
 */
type SheetId = 'actor' | 'actor2'
export type DockState = { open: PanelId[]; pinned: PanelId | null; tucked?: boolean; front?: SheetId }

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

export const emptyDock: DockState = { open: [], pinned: null, tucked: false, front: 'actor' }

const maxPanels = 2
const isSheet = (id: PanelId): id is SheetId => id === 'actor' || id === 'actor2'

function opened(state: DockState, id: PanelId, stack: boolean, pin: boolean): DockState {
  if (pin) return { open: [id, ...state.open.filter(item => item !== id && item === state.pinned)].slice(0, maxPanels), pinned: id, tucked: false, front: 'actor' }
  if (state.open.includes(id)) return isSheet(id) ? { ...state, tucked: false, front: id } : state
  const keep = state.pinned && state.open.includes(state.pinned) ? state.pinned : stack ? state.open[0] : undefined
  const open = keep && keep !== id ? [keep, id] : [id]
  return { ...state, open: open.slice(0, maxPanels), tucked: !isSheet(id) && open.includes('actor'), front: isSheet(id) ? id : 'actor' }
}

export function dockReducer(state: DockState, action: DockAction): DockState {
  switch (action.type) {
    case 'open': return opened(state, action.id, action.stack ?? false, action.pin ?? false)
    case 'toggle': return state.open.includes(action.id) ? dockReducer(state, { type: 'close', id: action.id }) : opened(state, action.id, false, false)
    case 'close': return {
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
  }
}
