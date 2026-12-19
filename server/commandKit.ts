import { randomUUID } from 'node:crypto'
import { damageKinds, noteLimit } from '../shared/model.ts'
import type { Actor, DamageKind, InventoryItem, LogEntry, Member, Room } from '../shared/model.ts'
import { Invalid } from './rules.ts'
import { effectName, tiedTo } from '../shared/effects.ts'
import { key } from '../shared/vision.ts'
import { isCatalogArt } from '../shared/catalogArt.ts'

/**
 * Small helpers shared by every command handler (split out of server/commands.ts in 0.18):
 * errors, input checks, item parsing and the Adventure Log.
 */
export class Forbidden extends Error {}
export class Conflict extends Error {}
export type Command = Record<string, unknown>
export const id = randomUUID
/** A spot on a world map: a fraction of the picture, 0–1. */
export function fraction(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) throw new Invalid('ตำแหน่งบนแผนที่ไม่ถูกต้อง')
  return Math.round(value * 10000) / 10000
}
export function text(value: unknown, max = 120) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Invalid('กรุณากรอกข้อความให้ถูกต้อง')
  return value.trim()
}
export function number(value: unknown, min: number, max: number, step = 1) {
  if (typeof value !== 'number' || !Number.isInteger(value / step) || value < min || value > max) {
    throw new Invalid('ตัวเลขอยู่นอกช่วงที่รองรับ')
  }
  return value
}
export function record(value: unknown): Command {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Invalid('ข้อมูลไม่ถูกต้อง')
  return value as Command
}
export function get<T extends { id: string }>(items: T[], key: unknown): T {
  const item = items.find(item => item.id === key)
  if (!item) throw new Invalid('ไม่พบรายการ')
  return item
}
export function requireDM(member: Member) {
  if (member.role !== 'dm') throw new Forbidden('สงวนให้ DM')
}
export function image(value: unknown) {
  if (value === undefined || value === '') return undefined
  if (typeof value === 'string' && isCatalogArt(value)) return value
  if (typeof value !== 'string' || value.length > 32000 || !/^data:image\/(webp|png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new Invalid('รูปต้องเป็น PNG, JPEG หรือ WebP ที่ระบบย่อแล้ว')
  }
  return value
}
export function description(value: unknown) {
  return value ? text(value, 2000) : ''
}
export const rarities = ['Common', 'Uncommon', 'Rare', 'Very Rare', 'Legendary', 'Artifact', 'Varies']
export function baseRef(value: unknown) {
  const ref = String(value)
  if (!/^srd-5\.2\.1:equipment:[a-z0-9-]+$/.test(ref)) throw new Invalid('ไอเทมพื้นฐานไม่ถูกต้อง')
  return ref
}
export function catalogFields(item: Record<string, unknown>): Partial<InventoryItem> {
  if (item.ref === undefined) return {}
  const ref = text(item.ref)
  if (!/^srd-5\.2\.1:(equipment|magic):[a-z0-9-]+$/.test(ref)) throw new Invalid('รหัสไอเทมจากคลัง SRD ไม่ถูกต้อง')
  if (item.rarity !== undefined && !rarities.includes(item.rarity as string)) throw new Invalid('Rarity ไม่ถูกต้อง')
  const weight = item.weight === undefined ? undefined : Number(item.weight)
  if (weight !== undefined && !(Number.isFinite(weight) && weight >= 0 && weight <= 100000)) throw new Invalid('น้ำหนักไม่ถูกต้อง')
  return {
    ref, category: item.category === undefined ? undefined : text(item.category, 40),
    rarity: item.rarity as string | undefined, attunement: item.attunement === true ? true : undefined, weight,
    bonus: item.bonus === undefined || item.bonus === 0 ? undefined : number(item.bonus, 1, 3),
    base: item.base === undefined ? undefined : baseRef(item.base)
  }
}
export function parseItem(value: unknown, monster: boolean): InventoryItem {
  const item = record(value)
  return {
    id: id(), name: text(item.name), description: description(item.description), image: image(item.image),
    quantity: number(item.quantity ?? 1, 1, 999), tool: item.tool === 'thievesTools' ? 'thievesTools' : undefined,
    lootTier: monster ? item.lootTier === 'bonus' ? 'bonus' : 'basic' : undefined,
    lit: item.lit === true ? true : undefined,
    note: item.note === undefined ? undefined : item.note === '' ? '' : text(item.note, noteLimit),
    ...catalogFields(item)
  }
}
export function modifier(score: number) { return Math.floor((score - 10) / 2) }
export function damageKind(value: unknown): DamageKind {
  if (value === undefined) return 'untyped'
  if (typeof value !== 'string' || !Object.hasOwn(damageKinds, value)) throw new Invalid('เลือกประเภทความเสียหาย')
  return value as DamageKind
}
export const sceneOf = (room: Room, actorId: string) => room.scenes.find(scene => scene.tokens.some(token => token.actorId === actorId))?.id
export const logLimit = 300
/** Append an Adventure Log entry (keeps the most recent 300). */
/** Add a line to the adventure log; `entryId` (a chat line's commandId, 0.32.2) lets the sender match it to what they sent. */
export function addLog(room: Room, entry: Omit<LogEntry, 'id' | 'at'>, entryId?: string) {
  const known = entryId && !(room.log ?? []).some(item => item.id === entryId)
  room.log = [...(room.log ?? []), { id: known ? entryId : id(), at: Date.now(), ...entry }].slice(-logLimit)
}
/** End `caster`'s Concentration and every effect tied to it, on anyone. */
export function breakConcentration(room: Room, caster: Actor, reason: string) {
  const ended: string[] = []
  let secret = true
  for (const creature of room.actors) {
    const before = creature.effects ?? []
    const keep = before.filter(effect => !(tiedTo(caster.id, effect) || (creature.id === caster.id && effect.condition === 'Concentration')))
    if (keep.length === before.length) continue
    for (const effect of before) if (!keep.includes(effect)) {
      if (!effect.hidden) secret = false
      if (effect.condition !== 'Concentration') ended.push(creature.name + ' พ้นจาก ' + effectName(effect))
    }
    creature.effects = keep
  }
  if (!secret) addLog(room, { kind: 'combat', text: [caster.name + ' เสีย Concentration (' + reason + ')', ...ended].join(' · ') })
}

/** Returned by an area's handler when the command is not one of its own. */
export const unhandled = Symbol('unhandled')
