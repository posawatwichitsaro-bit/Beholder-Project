import type { MapGrid } from './model.ts'

/** A map kept in an account's library; `grid` once someone lined it up. */
export type LibraryMap = { id: string; name: string; bytes: number; grid?: MapGrid }

/** Storage per person (0.20): see server/files.ts. */
export const storageLimits = {
  account: 5 * 1024 ** 3,
  guest: 200 * 1024 ** 2,
  /** Uploads stop for everyone when the computer has less than this free. */
  diskFloor: 3 * 1024 ** 3,
  tokens: 300,
  /** One song file. */
  song: 20 * 1024 ** 2
}
/** How the quota refusal starts; the client adds a link to the storage page to it. */
export const quotaFullText = 'พื้นที่ของคุณเต็ม'
/** Picture sizes offered on upload, in % of width and height; 100 is the default. */
export const imageScales = [100, 75, 50, 25] as const
export type ImageScale = typeof imageScales[number]

export const fileKinds = {
  map: 'แผนที่ฉาก', world: 'แผนที่โลก', handout: 'ภาพ Cutscene', slide: 'สไลด์', token: 'Token', music: 'เพลง', mapLibrary: 'แผนที่ในคลัง'
} as const
export type FileKind = keyof typeof fileKinds

export type StoredFile = {
  id: string; kind: FileKind; mime: string; bytes: number; name: string; createdAt: string
  roomId?: string; roomName?: string
  /** Still shown in its room, kept for Ctrl+Z there, or kept with the account in no room (a library). */
  inUse: boolean
  /** An undo or redo step of its room can bring it back, so it cannot be deleted yet. */
  undoable?: true
}
export type StorageReport = { used: number; quota: number; diskFree: number; diskFloor: number; files: StoredFile[] }

/** "1.2 GB", "340 MB", "12 KB". */
export function sizeText(bytes: number) {
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(2) + ' GB'
  if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + ' MB'
  return Math.max(1, Math.round(bytes / 1024)) + ' KB'
}
