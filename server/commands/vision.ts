import { d20, Invalid } from '../rules.ts'
import { key } from '../../shared/vision.ts'
import type { ActorVision, Ambient, Door, LightSource, SceneVision } from '../../shared/vision.ts'
import { Forbidden, Conflict, id, number, record, get, requireDM, modifier, unhandled } from '../commandKit.ts'
import type { CommandContext } from '../commands.ts'

/** Facts copied from the SRD item catalog. Optional, so hand-made items and older rooms stay as they are. */
export function parseActorVision(value: unknown): ActorVision {
  const input = record(value)
  const feet = (item: unknown) => item === undefined || item === null || item === '' ? undefined : number(item, 0, 1000)
  const light = input.light === undefined || input.light === null ? undefined : record(input.light)
  return {
    range: feet(input.range), darkvision: feet(input.darkvision),
    light: light && { bright: number(light.bright, 0, 300), dim: number(light.dim, 0, 300), on: light.on === true }
  }
}
export const cellPoint = (value: unknown): { x: number; y: number } => {
  const point = record(value)
  return { x: number(point.x, -1000, 1000, .5), y: number(point.y, -1000, 1000, .5) }
}
export const cellKey = (value: unknown) => {
  const match = /^(-?\d{1,4}),(-?\d{1,4})$/.exec(String(value))
  if (!match) throw new Invalid('ช่องไม่ถูกต้อง')
  return key(Number(match[1]), Number(match[2]))
}

/** Walls, doors, lights, darkness and what a creature sees (0.09). Returns `unhandled` for any other command. */
export function visionCommand(ctx: CommandContext): unknown {
  const { member, command, scene, actor, board, owns, doorReach, saveRoll } = ctx
  switch (command.type) {
    case 'visionSettings': {
      // DM: switch vision on for a scene, and set its light.
      requireDM(member)
      const target = scene()
      const vision: SceneVision = target.vision ??= { enabled: false, ambient: 'day' }
      if (command.enabled !== undefined) vision.enabled = command.enabled === true
      if (command.ambient !== undefined) {
        if (!['day', 'dusk', 'night', 'cave'].includes(String(command.ambient))) throw new Invalid('เลือกแสงของฉาก')
        vision.ambient = command.ambient as Ambient
      }
      if (command.clearExplored === true) delete vision.explored
      return {}
    }
    case 'walls': {
      // DM: add wall segments (doors are walls with a door), or remove some by id.
      requireDM(member)
      const vision: SceneVision = scene().vision ??= { enabled: false, ambient: 'day' }
      const walls = vision.walls ??= []
      const remove = new Set(Array.isArray(command.remove) ? command.remove.map(String) : [])
      vision.walls = walls.filter(wall => !remove.has(wall.id))
      // 0.14: move wall ends (an edit sends every wall it changes, so joined walls move in one step).
      const move = Array.isArray(command.move) ? command.move : []
      if (move.length > 2000) throw new Invalid('ย้ายผนังได้ครั้งละไม่เกิน 2000 เส้น')
      for (const value of move) {
        const input = record(value)
        const wall = get(vision.walls, input.id)
        const a = cellPoint(input.a)
        const b = cellPoint(input.b)
        if (a.x === b.x && a.y === b.y) throw new Invalid('ปลายผนังทั้งสองข้างอยู่จุดเดียวกัน')
        wall.a = a
        wall.b = b
      }
      const add = Array.isArray(command.add) ? command.add : []
      if (vision.walls.length + add.length > 2000) throw new Invalid('ผนังในฉากได้สูงสุด 2000 เส้น')
      for (const value of add) {
        const input = record(value)
        const a = cellPoint(input.a)
        const b = cellPoint(input.b)
        if (a.x === b.x && a.y === b.y) continue
        vision.walls.push({ id: id(), a, b, ...(input.door === true ? { door: { open: false } } : {}) })
      }
      return {}
    }
    case 'doorSettings': {
      // DM: lock or unlock, set a DC, hide as a secret door or reveal it, or turn a door back into wall.
      requireDM(member)
      const wall = get(scene().vision?.walls ?? [], command.wallId)
      if (command.door === null) { delete wall.door; return {} }
      const input = record(command.door)
      const door: Door = wall.door ?? { open: false }
      if (input.locked !== undefined) { door.locked = input.locked === true; if (door.locked) door.open = false }
      if (input.dc !== undefined) door.dc = number(input.dc, 1, 30)
      if (input.secret !== undefined) door.secret = input.secret === true
      if (input.open !== undefined) door.open = input.open === true && !door.locked
      wall.door = door
      return {}
    }
    case 'door': {
      // Open or shut a door: the DM anywhere; a player with a token within one square of it.
      const target = board()
      const wall = get(target.vision?.walls ?? [], command.wallId)
      if (!wall.door || (wall.door.secret && member.role !== 'dm')) throw new Invalid('ตรงนี้ไม่ใช่ประตู')
      if (member.role !== 'dm') {
        const creature = actor()
        owns(member, creature)
        doorReach(target, creature, wall)
      }
      if (wall.door.locked && command.open === true) throw new Invalid('ประตูล็อกอยู่')
      wall.door.open = command.open === true
      return {}
    }
    case 'pickDoor': {
      const target = board()
      const wall = get(target.vision?.walls ?? [], command.wallId)
      const door = wall.door
      if (!door?.locked || door.secret) throw new Invalid('ประตูนี้ไม่ได้ล็อก')
      const creature = actor()
      owns(member, creature)
      doorReach(target, creature, wall)
      door.tried ??= []
      if (door.tried.includes(creature.id)) throw new Conflict('ตัวละครนี้ลองสะเดาะประตูนี้ไปแล้ว')
      if (!creature.inventory?.some(item => item.tool === 'thievesTools')) throw new Invalid('ต้องมี Thieves’ Tools ใน Inventory')
      const hasTool = creature.itemProficiency?.thievesTools === true
      const hasSkill = creature.itemProficiency?.sleight === true
      const dc = door.dc ?? 15
      const result = d20(modifier(creature.abilities.DEX) + (hasTool || hasSkill ? creature.proficiency : 0), hasTool && hasSkill, false)
      const passed = result.total >= dc
      door.tried.push(creature.id)
      if (passed) { door.locked = false; door.open = true }
      return saveRoll('สะเดาะประตู · DC ' + dc, result, { sceneId: target.id, sourceId: creature.id, outcome: passed ? 'ปลดล็อกแล้ว' : 'สะเดาะไม่สำเร็จ' })
    }
    case 'lights': {
      // DM: place a light (torch on a wall, campfire), switch one, or remove it.
      requireDM(member)
      const vision: SceneVision = scene().vision ??= { enabled: false, ambient: 'day' }
      const lights = vision.lights ??= []
      if (command.add !== undefined) {
        if (lights.length >= 200) throw new Invalid('แหล่งแสงในฉากได้สูงสุด 200 จุด')
        const input = record(command.add)
        const at = cellPoint(input)
        const light: LightSource = { id: id(), x: at.x, y: at.y, bright: number(input.bright ?? 20, 0, 300), dim: number(input.dim ?? 20, 0, 300), on: input.on !== false }
        lights.push(light)
      }
      if (command.toggle !== undefined) { const light = get(lights, command.toggle); light.on = !light.on }
      if (command.remove !== undefined) vision.lights = lights.filter(light => light.id !== command.remove)
      return {}
    }
    case 'darkness': {
      // DM: paint darkness ("dark" — Darkvision still sees; "magic" — nothing does) or clear it, cell by cell.
      requireDM(member)
      const vision: SceneVision = scene().vision ??= { enabled: false, ambient: 'day' }
      if (!Array.isArray(command.cells) || command.cells.length > 5000) throw new Invalid('ระบายได้ครั้งละไม่เกิน 5000 ช่อง')
      const cells = new Set(command.cells.map(cellKey))
      const dark = new Set(vision.darkness ?? [])
      const magic = new Set(vision.magicDarkness ?? [])
      for (const cell of cells) {
        dark.delete(cell)
        magic.delete(cell)
        if (command.mode === 'dark') dark.add(cell)
        else if (command.mode === 'magic') magic.add(cell)
        else if (command.mode !== 'clear') throw new Invalid('เลือกชนิดความมืด')
      }
      if (dark.size + magic.size > 40000) throw new Invalid('ความมืดในฉากมากเกินไป')
      vision.darkness = [...dark]
      vision.magicDarkness = [...magic]
      return {}
    }
    case 'actorVision': {
      // DM sets range, Darkvision and a carried light; a player may only light or put out their own light.
      const creature = actor()
      owns(member, creature)
      if (member.role === 'dm') {
        creature.vision = parseActorVision(command.vision)
        return {}
      }
      if (!creature.vision?.light) throw new Forbidden('ให้ DM ตั้งแหล่งแสงก่อน')
      creature.vision.light.on = command.lightOn === true
      return {}
    }
  }
  return unhandled
}
