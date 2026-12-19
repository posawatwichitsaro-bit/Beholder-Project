import { usePing } from '../help/TableStatus.tsx'
import { Boxes, Menu, Search, Swords, Wifi, WifiOff } from 'lucide-react'
import { BeholderEyeIcon, Button } from '../../ui/index.ts'
import { appVersion } from '../../../shared/version.ts'

/**
 * The 58 px bar above the map: menu toggle, where the table is, the DM's
 * publish button, the Command Palette and who you are.
 */
export function HudTopBar({ fighting, sceneName, roomName, preparing, live, canPublish, publish, railOpen, toggleRail, openPalette, openManage, bringParty, online, me, dm }: {
  fighting: boolean
  sceneName?: string; roomName: string
  /** DM is looking at a scene players cannot see yet. */
  preparing: boolean
  /** Players can see the scene on screen. */
  live: boolean
  canPublish: boolean; publish: () => void
  railOpen: boolean; toggleRail: () => void
  openPalette: () => void
  /** DM only: the "ห้องเก็บของ DM" management screen. */
  openManage?: () => void
  /** DM only: player characters who have a main token elsewhere but none in this scene. */
  bringParty?: { names: string[]; run: () => void }
  online: boolean; me: string; dm: boolean
}) {
  // 0.22: round trip to the server, so lag shows as a number.
  const ping = usePing()
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
  return <header className="table-header hud-top">
    <button type="button" className="hud-menu" aria-label="เมนูโต๊ะ" aria-expanded={railOpen} aria-controls="hud-rail" onClick={toggleRail}>
      <Menu size={20} aria-hidden="true" />
    </button>
    {fighting ? <span className="combat-seal" title="กำลังต่อสู้">
      <Swords size={18} aria-hidden="true" /><span>กำลังต่อสู้</span>
    </span> : <BeholderEyeIcon size={22} className="hud-brand" />}
    <div className="table-location hud-location">
      <h1>{sceneName ?? 'กระดาน'}</h1>
      <span>
        <span className="hud-room-name">{roomName}</span>
        {sceneName && dm && <span className={'hud-scene-state' + (preparing ? ' preparing' : live ? ' live' : '')}>
          {preparing ? ' · ฉากเตรียม' : live ? ' · ผู้เล่นเห็นฉากนี้' : ''}
        </span>}
      </span>
    </div>
    {bringParty && <Button className="bring-party" onClick={bringParty.run} title={'วาง Token ของ ' + bringParty.names.join(', ') + ' ในฉากนี้'}>พาผู้เล่นมา ({bringParty.names.length})</Button>}
    {canPublish && <Button variant="brass" className="primary publish-scene" onClick={publish}>เปิดให้ผู้เล่น</Button>}
    {openManage && <button type="button" className="hud-manage" aria-label="ห้องเก็บของ DM" title="ห้องเก็บของ DM (M)" aria-keyshortcuts="M" onClick={openManage}>
      <Boxes size={17} aria-hidden="true" /><span className="hud-search-text">ห้องเก็บของ</span>
    </button>}
    <button type="button" className="hud-search" aria-label="ค้นหาคำสั่ง" aria-keyshortcuts={mac ? 'Meta+K' : 'Control+K'} onClick={openPalette}>
      <Search size={16} aria-hidden="true" />
      <span className="hud-search-text">ค้นหาคำสั่ง</span>
      <kbd className="bh-kbd" aria-hidden="true">{mac ? '⌘K' : 'Ctrl K'}</kbd>
    </button>
    <div className="identity hud-identity">
      <span className={online ? 'online' : 'offline'} title={online ? 'เชื่อมต่อสด' : 'กำลังเชื่อมต่อใหม่'}>
        {online ? <Wifi size={14} aria-hidden="true" /> : <WifiOff size={14} aria-hidden="true" />}
        {online ? 'สด' : 'กำลังเชื่อมต่อ'}
        {online && ping !== undefined && <small className={'hud-ping' + (ping > 300 ? ' slow' : '')} title="เวลาไปกลับถึง server">{ping} ms</small>}
      </span>
      <span className="hud-me">{me} · {dm ? 'DM' : 'ผู้เล่น'}</span>
      {/* 0.24: the version, always in view, to quote when reporting a problem. */}
      <small className="hud-version" title="เวอร์ชันของ Beholder ที่โต๊ะนี้รันอยู่">v{appVersion}</small>
    </div>
  </header>
}
