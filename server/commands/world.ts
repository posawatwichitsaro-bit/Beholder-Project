import { Invalid } from '../rules.ts'
import { canvaEmbed, handoutLimits } from '../../shared/handouts.ts'
import type { Handout } from '../../shared/handouts.ts'
import { canEditPin, pinKinds, worldLimits } from '../../shared/worldMaps.ts'
import type { PinKind, WorldPin } from '../../shared/worldMaps.ts'
import { Forbidden, id, fraction, text, get, requireDM, unhandled } from '../commandKit.ts'
import type { CommandContext } from '../commands.ts'

/** World maps, pins, the party marker and handouts (0.14, 0.16). Returns `unhandled` for any other command. */
export function worldCommand(ctx: CommandContext): unknown {
  const { room, member, command } = ctx
  switch (command.type) {
    case 'worldMap': {
      // 0.16, DM: add a world map, rename or share it, or remove it. The picture comes by its own upload.
      requireDM(member)
      const list = room.worldMaps ??= []
      if (command.mapId === undefined) {
        if (list.length >= worldLimits.maps) throw new Invalid('แผนที่โลกได้สูงสุด ' + worldLimits.maps + ' แผ่น')
        const created = { id: id(), name: text(command.name, worldLimits.name), pins: [] }
        list.push(created)
        return { mapId: created.id }
      }
      const map = get(list, command.mapId)
      if (command.remove === true) {
        room.worldMaps = list.filter(item => item.id !== map.id)
        if (room.presentingMap?.mapId === map.id) delete room.presentingMap
        return {}
      }
      if (command.name !== undefined) map.name = text(command.name, worldLimits.name)
      if (typeof command.shared === 'boolean') {
        if (command.shared) map.shared = true
        else {
          delete map.shared
          if (room.presentingMap?.mapId === map.id) delete room.presentingMap
        }
      }
      return { mapId: map.id }
    }
    case 'pin': {
      // 0.16: pins on a world map. The DM's start hidden; players pin shared maps, always in view, and change only their own.
      const dm = member.role === 'dm'
      const map = get(room.worldMaps ?? [], command.mapId)
      if (!dm && !map.shared) throw new Forbidden('DM ยังไม่ได้แชร์แผนที่นี้')
      const existing = command.pinId === undefined ? undefined : get(map.pins, command.pinId)
      if (existing && !canEditPin(existing, member)) throw new Forbidden('แก้ได้เฉพาะหมุดของคุณ')
      if (command.remove === true) {
        if (!existing) throw new Invalid('ไม่พบหมุด')
        map.pins = map.pins.filter(pin => pin.id !== existing.id)
        return {}
      }
      if (!existing && map.pins.length >= worldLimits.pins) throw new Invalid('หมุดบนแผนที่ได้สูงสุด ' + worldLimits.pins + ' อัน')
      const pin: WorldPin = existing ?? { id: id(), x: 0, y: 0, name: '', kind: 'poi', ownerId: member.id, ...(dm ? { hidden: true } : {}) }
      if (!existing || command.x !== undefined) { pin.x = fraction(command.x); pin.y = fraction(command.y) }
      if (!existing || command.name !== undefined) pin.name = text(command.name, worldLimits.name)
      if (command.kind !== undefined) {
        if (typeof command.kind !== 'string' || !Object.hasOwn(pinKinds, command.kind)) throw new Invalid('ชนิดหมุดไม่ถูกต้อง')
        pin.kind = command.kind as PinKind
      }
      if (command.note !== undefined) {
        if (command.note === '' || command.note === null) delete pin.note
        else pin.note = text(command.note, worldLimits.note)
      }
      if (dm && command.sceneId !== undefined) {
        if (command.sceneId === null) delete pin.sceneId
        else pin.sceneId = get(room.scenes, command.sceneId).id
      }
      if (dm && typeof command.hidden === 'boolean') {
        if (command.hidden) pin.hidden = true
        else delete pin.hidden
      }
      if (!existing) map.pins.push(pin)
      return { pinId: pin.id }
    }
    case 'partyMarker': {
      // 0.16: anyone at the table moves the party marker on a shared map (the DM on any), or takes it off.
      const map = get(room.worldMaps ?? [], command.mapId)
      if (member.role !== 'dm' && !map.shared) throw new Forbidden('DM ยังไม่ได้แชร์แผนที่นี้')
      if (command.x === null) delete map.party
      else map.party = { x: fraction(command.x), y: fraction(command.y) }
      return {}
    }
    case 'presentMap': {
      // 0.16, DM: open a world map full screen for everyone (sharing it), or stop.
      requireDM(member)
      if (command.mapId === null) { delete room.presentingMap; return {} }
      const map = get(room.worldMaps ?? [], command.mapId)
      if (!map.image) throw new Invalid('ใส่ภาพแผนที่ก่อนนำเสนอ')
      map.shared = true
      room.presentingMap = { mapId: map.id, at: Date.now() }
      return {}
    }
    case 'handout': {
      // DM: write a handout (title, text, a Canva view link) for everyone or some players; edit or remove it.
      requireDM(member)
      const list = room.handouts ??= []
      const existing = command.handoutId === undefined ? undefined : get(list, command.handoutId)
      if (command.remove === true) {
        if (!existing) throw new Invalid('ไม่พบ Cutscene')
        room.handouts = list.filter(item => item !== existing)
        if (room.presenting?.handoutId === existing.id) delete room.presenting
        // The picture file stays on disk, so undo can bring the handout back whole.
        return {}
      }
      if (!existing && list.length >= handoutLimits.count) throw new Invalid('Cutscene ในห้องได้สูงสุด ' + handoutLimits.count + ' ชิ้น')
      const handout: Handout = existing ?? { id: id(), title: '', recipients: 'all', at: Date.now() }
      if (command.title !== undefined || !existing) handout.title = text(command.title, handoutLimits.title)
      if (command.text !== undefined) {
        if (command.text === '') delete handout.text
        else handout.text = text(command.text, handoutLimits.text)
      }
      if (command.canva !== undefined) {
        if (command.canva === '') delete handout.canva
        else {
          const embed = canvaEmbed(String(command.canva))
          if ('error' in embed) throw new Invalid(embed.error)
          handout.canva = embed.url
        }
      }
      if (command.recipients !== undefined) {
        if (command.recipients === 'all') handout.recipients = 'all'
        else {
          if (!Array.isArray(command.recipients) || !command.recipients.length) throw new Invalid('เลือกผู้รับอย่างน้อยหนึ่งคน')
          const players = new Set(room.members.filter(item => item.role === 'player').map(item => item.id))
          const ids = [...new Set(command.recipients.map(String))]
          if (ids.some(item => !players.has(item))) throw new Invalid('ผู้รับต้องเป็นผู้เล่นในห้อง')
          handout.recipients = ids
        }
      }
      if (!existing) list.push(handout)
      return { handoutId: handout.id }
    }
    case 'present': {
      // DM: open a handout full screen for everyone who has it, or stop presenting.
      requireDM(member)
      if (command.handoutId === null) { delete room.presenting; return {} }
      const handout = get(room.handouts ?? [], command.handoutId)
      room.presenting = { handoutId: handout.id, at: Date.now() }
      return {}
    }
  }
  return unhandled
}
