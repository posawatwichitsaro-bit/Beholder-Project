import { panels } from './panelRegistry.ts'
import type { PanelId } from './panelRegistry.ts'

/**
 * Panels detached from the dock into windows over the board: where each one
 * stands, and what this device remembers per viewer and room.
 * Places are px inside the window area: under the top bar, left of the rail.
 */
export type WindowPlace = { x: number; y: number; width: number; height: number }
export type PanelWindow = WindowPlace & { id: PanelId; open: boolean; kept: boolean }
/** The second sheet's creature, tab and scroll (the first one is in keptSheet.ts). */
export type KeptWindows = { windows: PanelWindow[]; other?: { actorId: string; tab?: string; top: number } }
export type Area = { width: number; height: number }
export type Box = { left: number; top: number; right: number; bottom: number }

export const minWindow = { width: 300, height: 180 }
/** The title bar: it must stay on screen and out from under the turn order. */
export const titleHeight = 50
/** Windows need this much screen; smaller ones keep the dock (a sheet on phones). */
export const windowScreen = '(min-width: 761px) and (min-height: 501px)'

const between = (value: number, low: number, high: number) => Math.max(low, Math.min(value, Math.max(low, high)))

/** Pull a window inside the area, whole. `covers`: HUD pieces that lie over windows; the title bar moves below them. */
export function fitWindow(place: WindowPlace, area: Area, covers: Box[] = []): WindowPlace {
  const width = Math.min(Math.max(place.width, minWindow.width), area.width)
  let height = Math.min(Math.max(place.height, minWindow.height), area.height)
  const x = between(place.x, 0, area.width - width)
  let y = between(place.y, 0, area.height - height)
  for (const cover of [...covers].sort((a, b) => a.top - b.top)) {
    const hidden = x < cover.right && x + width > cover.left && y < cover.bottom && y + titleHeight > cover.top
    if (!hidden || cover.bottom + 4 + minWindow.height > area.height) continue
    y = Math.ceil(cover.bottom) + 4
    height = Math.min(height, area.height - y)
  }
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }
}

/** Drag a bottom corner: the other side and the title bar stay where they are. */
export function resizeWindow(place: WindowPlace, side: 'left' | 'right', dx: number, dy: number, area: Area): WindowPlace {
  const right = place.x + place.width
  const height = between(place.height + dy, minWindow.height, area.height - place.y)
  if (side === 'right') return { ...place, width: between(place.width + dx, minWindow.width, area.width - place.x), height }
  const x = between(place.x + dx, 0, right - minWindow.width)
  return { ...place, x, width: right - x, height }
}

/** What the dice bar takes at the bottom of the board: a new window stops above it. */
const diceSpace = 96

/** Where a panel lands when it leaves the dock: beside the dock, which stays free for the next panel, and a step off any window already there. */
export function detachedPlace(from: WindowPlace, others: WindowPlace[], area: Area): WindowPlace {
  let place = fitWindow({ ...from, x: from.x - from.width - 16, y: from.y + 12, height: Math.max(320, Math.min(from.height, area.height - from.y - 12 - diceSpace)) }, area)
  for (let step = 0; step < 12 && others.some(item => Math.abs(item.x - place.x) < 20 && Math.abs(item.y - place.y) < 20); step++)
    place = fitWindow({ ...place, x: place.x - 32, y: place.y + 28 }, area)
  return place
}

const key = 'beholder.windows'
const maxRooms = 20

/** Stored windows, checked one by one so a bad one is dropped (its panel is then docked). Newest room last. */
export function readWindows(raw: string | null): Record<string, KeptWindows> {
  let stored: unknown
  try { stored = JSON.parse(raw ?? '{}') } catch { return {} }
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {}
  return Object.fromEntries(Object.entries(stored).flatMap(([seat, value]) => {
    const kept = value as Partial<KeptWindows> | null
    if (!Array.isArray(kept?.windows)) return []
    const seen = new Set<string>()
    const windows = kept.windows.flatMap(item => {
      const { id, x, y, width, height } = (item ?? {}) as PanelWindow
      const good = panels.some(panel => panel.id === id) && !seen.has(id)
        && [x, y, width, height].every(part => typeof part === 'number' && Number.isFinite(part) && part >= 0 && part <= 10000)
      if (!good) return []
      seen.add(id)
      return [{ id, x, y, width, height, open: item.open === true, kept: item.kept === true }]
    })
    const other = kept.other
    const top = Number(other?.top)
    return [[seat, {
      windows,
      ...(typeof other?.actorId === 'string' ? { other: { actorId: other.actorId, ...(typeof other.tab === 'string' ? { tab: other.tab } : {}), top: top > 0 && Number.isFinite(top) ? Math.round(top) : 0 } } : {})
    }]]
  }))
}

export function withWindows(all: Record<string, KeptWindows>, seat: string, kept: KeptWindows): Record<string, KeptWindows> {
  const rest = Object.entries(all).filter(([id]) => id !== seat)
  return Object.fromEntries(kept.windows.length ? [...rest, [seat, kept] as const].slice(-maxRooms) : rest)
}

export function loadWindows(seat: string): KeptWindows {
  try { return readWindows(localStorage.getItem(key))[seat] ?? { windows: [] } } catch { return { windows: [] } }
}
export function saveWindows(seat: string, kept: KeptWindows) {
  try { localStorage.setItem(key, JSON.stringify(withWindows(readWindows(localStorage.getItem(key)), seat, kept))) }
  catch { /* storage unavailable: the windows stay for this visit only */ }
}
