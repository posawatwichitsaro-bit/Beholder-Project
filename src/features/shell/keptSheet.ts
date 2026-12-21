/**
 * The character sheet left open in each room, kept on this device so a reload
 * brings it back as it was: which sheet, pinned or not, its tab and scroll.
 * Storage can be unavailable; the sheet then just does not survive a reload.
 */
export type KeptSheet = { actorId: string; pinned: boolean; tucked: boolean; tab?: string; top: number }

const key = 'beholder.sheets'
const maxRooms = 20

/** Stored entries, checked one by one so a bad one is dropped. Newest last. */
export function readKeptSheets(raw: string | null): Record<string, KeptSheet> {
  let stored: unknown
  try { stored = JSON.parse(raw ?? '{}') } catch { return {} }
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {}
  return Object.fromEntries(Object.entries(stored).flatMap(([seat, value]) => {
    const item = value as Partial<KeptSheet> | null
    if (!item || typeof item.actorId !== 'string') return []
    const top = Number(item.top)
    return [[seat, {
      actorId: item.actorId, pinned: item.pinned === true, tucked: item.tucked === true,
      ...(typeof item.tab === 'string' ? { tab: item.tab } : {}), top: Number.isFinite(top) && top > 0 ? Math.round(top) : 0
    }]]
  }))
}

/** `sheet` undefined forgets this seat's entry. Only the latest rooms are kept. */
export function withKeptSheet(all: Record<string, KeptSheet>, seat: string, sheet: KeptSheet | undefined): Record<string, KeptSheet> {
  const rest = Object.entries(all).filter(([id]) => id !== seat)
  return Object.fromEntries(sheet ? [...rest, [seat, sheet] as const].slice(-maxRooms) : rest)
}

export function loadKeptSheet(seat: string): KeptSheet | undefined {
  try { return readKeptSheets(localStorage.getItem(key))[seat] } catch { return undefined }
}
export function saveKeptSheet(seat: string, sheet: KeptSheet | undefined) {
  try { localStorage.setItem(key, JSON.stringify(withKeptSheet(readKeptSheets(localStorage.getItem(key)), seat, sheet))) }
  catch { /* storage unavailable: the sheet stays for this visit only */ }
}
