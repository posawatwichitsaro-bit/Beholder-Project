import type { ObjectDefinition } from '../../../shared/model.ts'

/** An object's footprint from its picture: the short side is one square, the long side follows in whole feet (at most 50 squares). */
export function footprint(width: number, height: number) {
  const side = (length: number) => Math.min(50, Math.round(length / Math.min(width, height) * 5) / 5)
  return { width: side(width), height: side(height) }
}

/** A plain object named after its file, as the Token library names pictures. */
export function objectFrom(fileName: string, image: string, size: { width: number; height: number }, nameHidden: boolean): ObjectDefinition {
  return { kind: 'prop', name: fileName.replace(/\.[a-z0-9]+$/i, '').trim().slice(0, 120) || 'Object', description: '', image, ...footprint(size.width, size.height),
    ...(nameHidden ? { nameHidden } : {}) }
}
