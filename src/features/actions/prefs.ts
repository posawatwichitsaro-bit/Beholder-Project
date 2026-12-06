/** Per-viewer Action Bar settings in this browser (a convenience only: storage may be blocked). */
const key = 'beholder.actionBar'
export function readPref(name: string, fallback: boolean): boolean {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, unknown>
    return typeof stored[name] === 'boolean' ? stored[name] as boolean : fallback
  } catch { return fallback }
}
export function writePref(name: string, value: boolean) {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, unknown>
    localStorage.setItem(key, JSON.stringify({ ...stored, [name]: value }))
  } catch { /* storage blocked: the bar just forgets */ }
}
