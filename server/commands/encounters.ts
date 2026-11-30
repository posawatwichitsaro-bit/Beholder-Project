import { sizes } from '../../shared/model.ts'
import type { Actor, Roll, Room, Scene, Token } from '../../shared/model.ts'
import { d20, Invalid } from '../rules.ts'
import { key } from '../../shared/vision.ts'
import { encounterLimits, spreadAround, xpForCr } from '../../shared/encounters.ts'
import type { Encounter } from '../../shared/encounters.ts'
import { monsterSheet } from '../../shared/monsterManual.ts'
import { serverMonster } from '../monsterCatalog.ts'
import { Conflict, id, text, number, record, get, requireDM, addLog, unhandled } from '../commandKit.ts'
import type { CommandContext } from '../commands.ts'

/** A fresh name for one more of a monster: the first Goblin becomes "Goblin 1" once a second arrives as "Goblin 2". */
export function monsterName(room: Room, base: string) {
  const same = room.actors.filter(item => item.kind === 'monster' && (item.name === base || new RegExp('^' + base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\d+$').test(item.name)))
  if (!same.length) return base
  const first = same.find(item => item.name === base)
  if (first) first.name = base + ' 1'
  const used = new Set(room.actors.map(item => item.name))
  let ordinal = same.length + 1
  while (used.has(base + ' ' + ordinal)) ordinal += 1
  return base + ' ' + ordinal
}
/** Roll initiative for everyone named and start the fight on this scene (shared by `combat` and `placeEncounter`). */
export function startCombat(room: Room, target: Scene, list: unknown[], surprisedIds: unknown) {
  if (target.combat) throw new Conflict('กำลังต่อสู้อยู่')
  if (!list.length) throw new Invalid('เลือกผู้ร่วมต่อสู้')
  const participants = [...new Set(list)]
  const initiativeByGroup = new Map<string, number>()
  const order = participants.map(key => {
    const creature = get(room.actors, key)
    if (!target.tokens.some(token => token.actorId === key)) throw new Invalid('ผู้ร่วมต่อสู้ต้องอยู่ในฉาก')
    const surprised = Array.isArray(surprisedIds) && surprisedIds.includes(creature.id)
    const group = creature.templateId && [creature.templateId, creature.initiative, surprised].join(':')
    const grouped = group ? initiativeByGroup.get(group) : undefined
    const initiative = grouped ?? d20(creature.initiative, false, surprised).total
    if (group) initiativeByGroup.set(group, initiative)
    return { actorId: creature.id, initiative }
  })
  target.combat = { id: crypto.randomUUID(), order: order.sort((a, b) => b.initiative - a.initiative), round: 1, turn: 0 }
  target.lastParticipants = participants as string[]
  addLog(room, { kind: 'combat', sceneId: target.id, text: 'เริ่มการต่อสู้ · ' + target.combat.order.map(entry =>
    get(room.actors, entry.actorId).name + ' ' + entry.initiative).join(', ') })
}
/** Encounter groups from a command: catalog monsters only, names and CR taken from the catalog. */
export function parseEncounterGroups(value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > encounterLimits.groups) throw new Invalid('Encounter มีมอนสเตอร์ได้ 1–' + encounterLimits.groups + ' ชนิด')
  const groups = value.map(entry => {
    const input = record(entry)
    const monster = serverMonster(input.monsterId)
    if (!monster) throw new Invalid('ไม่พบมอนสเตอร์นี้ใน Monster Manual')
    return { monsterId: monster.id, name: monster.name, cr: monster.cr, count: number(input.count, 1, encounterLimits.count) }
  })
  if (groups.reduce((sum, group) => sum + group.count, 0) > encounterLimits.placed) throw new Invalid('Encounter หนึ่งมีมอนสเตอร์ได้สูงสุด ' + encounterLimits.placed + ' ตัว')
  return groups
}

/** Saved encounters and placing them (0.15, pins in 0.18). Returns `unhandled` for any other command. */
export function encounterCommand(ctx: CommandContext): unknown {
  const { room, member, command, scene, dmLayer } = ctx
  switch (command.type) {
    case 'encounter': {
      // 0.15: the DM prepares an encounter (create, edit by encounterId, or remove). Players never see these.
      requireDM(member)
      const list = room.encounters ??= []
      if (command.remove === true) {
        const existing = get(list, command.encounterId)
        room.encounters = list.filter(entry => entry.id !== existing.id)
        return {}
      }
      const sceneId = command.sceneId === undefined || command.sceneId === null ? undefined : get(room.scenes, command.sceneId).id
      const pinId = command.pinId === undefined || command.pinId === null ? undefined : text(command.pinId, 80)
      if (pinId && !(room.worldMaps ?? []).some(map => map.pins.some(pin => pin.id === pinId))) throw new Invalid('ไม่พบหมุดบนแผนที่โลก')
      const fields: Omit<Encounter, 'id'> = { name: text(command.name), groups: parseEncounterGroups(command.groups), ...(sceneId ? { sceneId } : {}), ...(pinId ? { pinId } : {}) }
      if (command.encounterId !== undefined) {
        const existing = get(list, command.encounterId)
        delete existing.sceneId
        delete existing.pinId
        Object.assign(existing, fields)
        return { encounterId: existing.id }
      }
      if (list.length >= encounterLimits.encounters) throw new Invalid('เก็บ Encounter ได้สูงสุด ' + encounterLimits.encounters + ' ชุด')
      const created = { id: id(), ...fields }
      list.push(created)
      return { encounterId: created.id }
    }
    case 'placeEncounter': {
      // 0.15: put a whole group of Manual monsters around one square, optionally starting the fight with the party there.
      requireDM(member)
      const target = scene()
      const groups = command.encounterId !== undefined ? get(room.encounters ?? [], command.encounterId).groups : parseEncounterGroups(command.groups)
      const sheets = groups.flatMap(group => {
        const monster = serverMonster(group.monsterId)
        if (!monster) throw new Invalid('ไม่พบ ' + group.name + ' ใน Monster Manual')
        return Array.from({ length: group.count }, () => monsterSheet(monster))
      })
      if (target.tokens.length + sheets.length > 500) throw new Invalid('ฉากนี้มี Token มากเกินไป')
      const taken = new Set<string>()
      for (const token of target.tokens) {
        const creature = room.actors.find(item => item.id === token.actorId)
        const size = Math.max(1, Math.ceil(creature ? sizes[creature.size] : 1))
        for (let dx = 0; dx < size; dx++) for (let dy = 0; dy < size; dy++) taken.add((Math.floor(token.x) + dx) + ',' + (Math.floor(token.y) + dy))
      }
      const spots = spreadAround({ x: number(command.x, -1000, 1000, .5), y: number(command.y, -1000, 1000, .5) }, sheets.map(sheet => sizes[sheet.size]), taken)
      const placed = sheets.map((sheet, index) => {
        const creature: Actor = { ...sheet, id: id(), ownerId: member.id, name: monsterName(room, sheet.name) }
        room.actors.push(creature)
        target.tokens = [...target.tokens, { id: id(), actorId: creature.id, x: spots[index].x, y: spots[index].y, ...dmLayer() }]
        return creature
      })
      const xp = groups.reduce((sum, group) => sum + xpForCr(group.cr) * group.count, 0)
      addLog(room, { kind: 'scene', sceneId: target.id, text: 'DM วาง Encounter · ' + groups.map(group => group.name + ' ×' + group.count).join(', ') + ' (' + xp.toLocaleString('en-US') + ' XP)' })
      if (command.start === true) {
        if (target.id !== room.activeSceneId) throw new Conflict('เริ่มต่อสู้ได้เฉพาะฉากที่กำลังเล่น')
        const party = target.tokens.filter(token => room.actors.find(item => item.id === token.actorId)?.kind === 'pc').map(token => token.actorId)
        startCombat(room, target, [...party, ...placed.map(creature => creature.id)], [])
      }
      return { actorIds: placed.map(creature => creature.id) }
    }
  }
  return unhandled
}
