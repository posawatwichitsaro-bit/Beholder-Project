import { create } from 'zustand'
import type { Layer } from '../../shared/layers.ts'

/**
 * "Layers ที่เลือกอยู่" (0.21): the DM's layer for new pieces. Every placing command (tokens, objects,
 * catalog items, encounters) carries it, so the place you put something follows the layer bar.
 */
export const useBoardLayer = create<{ layer: Layer; setLayer: (layer: Layer) => void }>(set => ({
  layer: 'board',
  setLayer: layer => set({ layer })
}))

export const placingCommands = new Set(['place', 'importObject', 'placeItem', 'placeEncounter'])
