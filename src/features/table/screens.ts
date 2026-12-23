import { onDemand } from '../../lib/onDemand.tsx'

/**
 * Table screens that are not on show when a room opens. Each is its own file, fetched once the board is up
 * (`preloadScreens`), so the board comes sooner and opening one still feels instant.
 */
export const MonsterManual = onDemand(() => import('../manual/MonsterManual.tsx').then(file => file.MonsterManual))
export const ManageScreen = onDemand(() => import('../manage/ManageScreen.tsx').then(file => file.ManageScreen))
export const EncounterPanel = onDemand(() => import('../encounters/EncounterPanel.tsx').then(file => file.EncounterPanel))
export const PersonalLibrary = onDemand(() => import('../library/PersonalLibrary.tsx').then(file => file.PersonalLibrary))
export const CharacterWizard = onDemand(() => import('../sheets/CharacterWizard.tsx').then(file => file.CharacterWizard))
export const SheetEditor = onDemand(() => import('../sheets/SheetEditor.tsx').then(file => file.SheetEditor))

export function preloadScreens() {
  for (const screen of [MonsterManual, ManageScreen, EncounterPanel, PersonalLibrary, CharacterWizard, SheetEditor]) void screen.preload()
}
