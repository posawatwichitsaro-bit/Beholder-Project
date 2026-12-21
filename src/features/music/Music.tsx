import { useEffect, useRef, useState } from 'react'
import { Music2, Pause, Play, Repeat, Trash2, Upload, Volume2, VolumeX } from 'lucide-react'
import type { Snapshot } from '../../../shared/model.ts'
import { sizeText, storageLimits } from '../../../shared/storage.ts'
import type { Send } from '../../state/useCommand.ts'
import { StorageLink } from '../account/StorageLink.tsx'
import { api } from '../../lib/api.ts'

const trackUrl = (roomId: string, trackId: string) => '/api/rooms/' + roomId + '/music/' + trackId
const volumeKey = 'beholder.musicVolume'
function savedVolume() {
  try { const value = Number(localStorage.getItem(volumeKey)); return Number.isFinite(value) && localStorage.getItem(volumeKey) !== null ? value : .6 } catch { return .6 }
}

/**
 * The DM's songs (0.20): upload MP3 or Ogg (20 MB each, counted in their storage), then play one for the
 * whole table, loop it or stop it. Removing a song from the list keeps the file on the storage page.
 */
export function MusicPanel({ room, send, refresh }: { room: Snapshot; send: Send; refresh: () => Promise<void> }) {
  const music = room.music ?? { tracks: [] }
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  async function upload(files: File[]) {
    setError('')
    for (const [index, file] of files.entries()) {
      if (file.size > storageLimits.song) { setError(file.name + ' ใหญ่เกิน ' + sizeText(storageLimits.song)); continue }
      setProgress('กำลังอัปโหลด ' + (index + 1) + '/' + files.length + ' · ' + file.name)
      try {
        await api('/api/rooms/' + room.id + '/music', { method: 'POST', body: file, headers: { 'Content-Type': file.type === 'audio/ogg' ? 'audio/ogg' : 'audio/mpeg', 'X-File-Name': encodeURIComponent(file.name) } })
      } catch (problem) { setError(file.name + ': ' + (problem as Error).message) }
    }
    setProgress('')
    await refresh()
  }
  const playing = music.playing
  return <section className="music-panel" aria-label="เพลงประกอบ">
    <div className="section-head"><h2>เพลงประกอบ</h2></div>
    <label className="button file"><Upload size={15} aria-hidden="true" /> อัปโหลดเพลง MP3 / Ogg
      <input type="file" multiple accept="audio/mpeg,audio/ogg,.mp3,.ogg" aria-label="อัปโหลดเพลง" onChange={event => {
        const files = [...event.currentTarget.files ?? []]
        event.currentTarget.value = ''
        if (files.length) void upload(files)
      }} /></label>
    <small className="muted">ไฟล์ละไม่เกิน {sizeText(storageLimits.song)} · นับในพื้นที่ของคุณ · ทุกคนในห้องได้ยินเพลงเดียวกัน</small>
    {progress && <p role="status" className="feedback">{progress}</p>}
    {error && <p role="alert" className="feedback">{error} <StorageLink message={error} /></p>}
    {playing && <div className="music-now">
      <Music2 size={15} aria-hidden="true" /> <b>{music.tracks.find(track => track.id === playing.trackId)?.name}</b>
      <button type="button" aria-pressed={playing.loop} onClick={() => void send({ type: 'music', action: 'loop', loop: !playing.loop })}>
        <Repeat size={14} aria-hidden="true" /> {playing.loop ? 'วนซ้ำ' : 'เล่นจบแล้วหยุด'}</button>
      <button type="button" onClick={() => void send({ type: 'music', action: 'stop' })}><Pause size={14} aria-hidden="true" /> หยุดเพลง</button>
    </div>}
    {!music.tracks.length && <p className="muted">ยังไม่มีเพลง · อัปโหลดเพลงบรรยากาศ เช่น โรงเตี๊ยม ป่า หรือการต่อสู้</p>}
    <ul className="music-list">{music.tracks.map(track => <li key={track.id} data-playing={playing?.trackId === track.id || undefined}>
      <span>{track.name}</span>
      <button type="button" className="primary" aria-label={'เล่น ' + track.name} onClick={() => void send({ type: 'music', action: 'play', trackId: track.id, loop: true })}>
        <Play size={14} aria-hidden="true" /> เล่น</button>
      <button type="button" className="sheet-icon" aria-label={'นำ ' + track.name + ' ออกจากเพลย์ลิสต์'}
        onClick={() => void send({ type: 'music', action: 'remove', trackId: track.id })}><Trash2 size={14} aria-hidden="true" /></button>
    </li>)}</ul>
  </section>
}

/**
 * Every seat plays the room's song from the same point: the position comes from when the DM pressed play.
 * Browsers block sound until the page is touched once, so a "เปิดเสียงเพลง" button shows until then.
 * Volume and mute stay on this device.
 */
export function MusicPlayer({ room }: { room: Snapshot }) {
  const audio = useRef<HTMLAudioElement>(null)
  const [blocked, setBlocked] = useState(false)
  const [volume, setVolume] = useState(savedVolume)
  const playing = room.music?.playing
  const track = playing && room.music?.tracks.find(item => item.id === playing.trackId)
  useEffect(() => {
    const element = audio.current
    if (!element) return
    if (!playing || !track) { element.pause(); element.removeAttribute('src'); element.load(); return }
    element.loop = playing.loop
    const source = trackUrl(room.id, track.id)
    const seek = () => {
      const elapsed = Math.max(0, (Date.now() - playing.startedAt) / 1000)
      const length = element.duration
      if (Number.isFinite(length) && length > 0) {
        if (!playing.loop && elapsed >= length) { element.pause(); return false }
        element.currentTime = playing.loop ? elapsed % length : elapsed
      }
      return true
    }
    const start = () => {
      if (!seek()) return
      element.play().then(() => setBlocked(false)).catch(() => setBlocked(true))
    }
    if (!element.src.endsWith(source)) {
      element.src = source
      element.addEventListener('loadedmetadata', start, { once: true })
    } else start()
    return () => element.removeEventListener('loadedmetadata', start)
  }, [room.id, playing?.trackId, playing?.startedAt, playing?.loop, track])
  useEffect(() => {
    if (audio.current) audio.current.volume = volume
    try { localStorage.setItem(volumeKey, String(volume)) } catch { /* private mode */ }
  }, [volume])
  return <>
    <audio ref={audio} preload="auto" />
    {track && <div className="music-chip" role="group" aria-label="เพลงที่เล่นอยู่">
      <Music2 size={14} aria-hidden="true" /><span>{track.name}</span>
      {blocked ? <button type="button" className="primary" onClick={() => {
        const element = audio.current
        if (!element || !playing) return
        const length = element.duration
        if (Number.isFinite(length) && length > 0) element.currentTime = playing.loop ? ((Date.now() - playing.startedAt) / 1000) % length : (Date.now() - playing.startedAt) / 1000
        void element.play().then(() => setBlocked(false)).catch(() => setBlocked(true))
      }}>เปิดเสียงเพลง</button> : <>
        <button type="button" className="music-mute" aria-label={volume ? 'ปิดเสียงเพลง' : 'เปิดเสียงเพลง'} onClick={() => setVolume(volume ? 0 : .6)}>
          {volume ? <Volume2 size={14} aria-hidden="true" /> : <VolumeX size={14} aria-hidden="true" />}</button>
        <input type="range" min={0} max={1} step={.05} value={volume} aria-label="ความดังเพลง" onChange={event => setVolume(Number(event.target.value))} />
      </>}
    </div>}
  </>
}
