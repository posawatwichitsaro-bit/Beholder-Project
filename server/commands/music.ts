import { Invalid } from '../rules.ts'
import { get, requireDM, unhandled } from '../commandKit.ts'
import type { CommandContext } from '../commands.ts'

/**
 * Background music (0.20). The DM plays, loops, stops or removes a song; everyone hears the same song
 * from the same point (clients work out the position from `startedAt`). Songs arrive by their own upload.
 */
export function musicCommand(ctx: CommandContext): unknown {
  const { room, member, command } = ctx
  if (command.type !== 'music') return unhandled
  requireDM(member)
  const music = room.music ??= { tracks: [] }
  switch (command.action) {
    case 'play': {
      const track = get(music.tracks, command.trackId)
      music.playing = { trackId: track.id, startedAt: Date.now(), loop: command.loop !== false }
      return {}
    }
    case 'loop': {
      if (!music.playing) throw new Invalid('ยังไม่มีเพลงที่เล่นอยู่')
      music.playing = { ...music.playing, loop: command.loop === true }
      return {}
    }
    case 'stop':
      delete music.playing
      return {}
    case 'remove': {
      // The file stays on the uploader's storage page until they delete it there.
      const track = get(music.tracks, command.trackId)
      music.tracks = music.tracks.filter(item => item.id !== track.id)
      if (music.playing?.trackId === track.id) delete music.playing
      return {}
    }
    default:
      throw new Invalid('เลือกคำสั่งเพลง')
  }
}
