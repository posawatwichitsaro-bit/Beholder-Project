import { abilities } from '../../shared/model.ts'
import type { Ability, Actor } from '../../shared/model.ts'
import { applyBeyondChanges, beyondKeys, beyondLabel, beyondLink, beyondValue, lowersPlay, readClasses, sameBeyondValue } from '../../shared/beyondUpdate.ts'
import type { BeyondChange, BeyondKey, BeyondValue } from '../../shared/beyondUpdate.ts'
import { Invalid } from '../rules.ts'
import { Conflict, Forbidden, number, record, text, unhandled } from '../commandKit.ts'
import type { CommandContext } from '../commands.ts'

/** The only sheet fields a PDF update may write; HP left is here because a lower maximum cuts it. */
const written = ['classLevel', 'abilities', 'characterDetails', 'speed', 'maxHp', 'hp', 'ac', 'proficiency', 'initiative', 'spellAttack', 'spellDC',
  'calculations', 'slots', 'slotsOver', 'savingThrows', 'skillChecks', 'saves', 'skills', 'itemProficiency'] as const

function parseValue(key: BeyondKey, value: unknown): BeyondValue {
  if (key.startsWith('save:') || key.startsWith('skill:')) {
    const check = record(value)
    if (![0, .5, 1, 2].includes(check.training as number)) throw new Invalid('ระดับความชำนาญไม่ถูกต้อง')
    if (check.ability !== undefined && !abilities.includes(check.ability as Ability)) throw new Invalid('ค่าความสามารถไม่ถูกต้อง')
    return { bonus: number(check.bonus, -99, 99), training: check.training as number,
      ...(key.startsWith('skill:') && check.ability ? { ability: check.ability as Ability } : {}) }
  }
  if (key === 'classLevel') {
    const line = text(value)
    if (!readClasses(line)) throw new Invalid('คลาสและเลเวลไม่ถูกต้อง')
    return line
  }
  if (key === 'species' || key === 'background') return text(value, 500)
  if (key.startsWith('ability:')) return number(value, 1, 30)
  if (key.startsWith('slot:')) return number(value, 1, 20)
  return key === 'maxHp' ? number(value, 1, 9999) : number(value, 0, 999)
}

/**
 * D&D Beyond on a sheet in play: its saved link, and an update from the PDF its player exported. Nothing here talks to
 * D&D Beyond. The update arrives as the fields the player ticked, each with the value they saw, and goes on the sheet as
 * it is now: a field someone changed meanwhile is refused, and the same update sent twice changes nothing more.
 */
export function beyondCommand(ctx: CommandContext): unknown {
  const { room, member, command, actor, owns } = ctx
  switch (command.type) {
    case 'beyondLink': {
      const creature = character(actor())
      if (member.role !== 'dm' && creature.ownerId !== member.id) throw new Forbidden('เจ้าของชีตหรือ DM เท่านั้นที่แก้ลิงก์ได้')
      if (command.url === '') { delete creature.beyondUrl; return {} }
      const url = beyondLink(command.url)
      if (!url) throw new Invalid('ใช้ลิงก์หน้าตัวละคร เช่น https://www.dndbeyond.com/characters/12345')
      creature.beyondUrl = url
      return {}
    }
    case 'beyondUpdate': {
      const creature = character(actor())
      owns(member, creature)
      if (!Array.isArray(command.changes) || !command.changes.length || command.changes.length > beyondKeys.length) throw new Invalid('เลือกค่าที่จะอัปเดตอย่างน้อย 1 ช่อง')
      const seen = new Set<BeyondKey>()
      const changes = command.changes.map((entry): BeyondChange => {
        const input = record(entry)
        const key = beyondKeys.find(item => item === input.key)
        if (!key || seen.has(key)) throw new Invalid('ช่องที่จะอัปเดตไม่ถูกต้อง')
        seen.add(key)
        const change = { key, from: (input.from ?? '') as BeyondValue, to: parseValue(key, input.to) }
        const now = beyondValue(creature, key)
        if (!sameBeyondValue(key, now, change.from) && !sameBeyondValue(key, now, change.to)) throw new Conflict(beyondLabel(key) + ' ถูกแก้ระหว่างที่เปิดดูอยู่ ตรวจค่าแล้วกดยืนยันอีกครั้ง')
        return change
      })
      if (command.lowers !== true && lowersPlay(creature, changes)) throw new Conflict('HP หรือช่องเวทเปลี่ยนระหว่างที่เปิดดูอยู่ ตรวจคำเตือนแล้วกดยืนยันอีกครั้ง')
      const next = applyBeyondChanges(creature, changes)
      if (next.hp !== creature.hp && member.role !== 'dm' && room.scenes.some(scene => scene.combat?.order.some(entry => entry.actorId === creature.id))) {
        throw new Forbidden('ให้ DM แก้ HP ระหว่างต่อสู้')
      }
      if (!next.slotsOver) delete creature.slotsOver
      Object.assign(creature, Object.fromEntries(written.flatMap(field => next[field] === undefined ? [] : [[field, next[field]]])))
      return {}
    }
  }
  return unhandled
}

function character(creature: Actor) {
  if (creature.kind !== 'pc') throw new Invalid('ใช้ได้กับชีตตัวละครเท่านั้น')
  return creature
}
