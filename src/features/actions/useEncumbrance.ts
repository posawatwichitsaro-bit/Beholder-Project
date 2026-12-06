import type { Snapshot } from '../../../shared/model.ts'
/** The room's encumbrance rule (on unless the DM turned it off), as Board reads it. */
export const useEncumbrance = (room: Snapshot) => room.settings?.encumbrance !== false
