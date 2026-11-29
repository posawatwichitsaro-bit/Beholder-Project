import { useState } from 'react'
import { ArrowUpToLine, Eye, EyeOff, Layers, Lock, LockOpen } from 'lucide-react'
import { hiddenLayer, layerNames, layers, lockedLayers } from '../../../shared/layers.ts'
import type { Layer, LayerSettings } from '../../../shared/layers.ts'
import { useBoardLayer } from '../../state/boardLayer.ts'

type Send = (command: Record<string, unknown>) => Promise<boolean>

/**
 * The DM's layers (0.21): pick "Layers ที่เลือกอยู่" for new pieces, hide a layer from players, lock it,
 * and lift the background above the tokens. Changes reach every seat at once.
 */
export function LayerBar({ settings, command }: { settings?: LayerSettings; command: Send }) {
  const [open, setOpen] = useState(false)
  const { layer: current, setLayer } = useBoardLayer()
  const locked = lockedLayers(settings)
  const hidden = settings?.hidden ?? []
  const toggle = (list: Layer[], layer: Layer) => list.includes(layer) ? list.filter(item => item !== layer) : [...list, layer]
  return <span className="layer-bar">
    <button type="button" aria-label="Layers" aria-expanded={open} aria-pressed={current !== 'board'} title={'Layers ที่เลือกอยู่: ' + layerNames[current]}
      onClick={() => setOpen(value => !value)}><Layers size={16} aria-hidden="true" /><span className="board-tool-label">{layerNames[current]}</span></button>
    {open && <div className="layer-panel" role="group" aria-label="Layers">
      <p className="layer-panel-title">Layers ที่เลือกอยู่ <small>ของที่วางใหม่ลงชั้นนี้</small></p>
      {[...layers].reverse().map(layer => {
        const isHidden = hiddenLayer(settings, layer)
        return <div key={layer} className="layer-row" data-current={current === layer || undefined}>
          <label><input type="radio" name="current-layer" checked={current === layer} onChange={() => setLayer(layer)} />{layerNames[layer]}</label>
          <button type="button" disabled={layer === 'dm'} aria-pressed={!isHidden} aria-label={(isHidden ? 'แสดงชั้น ' : 'ซ่อนชั้น ') + layerNames[layer] + ' จากผู้เล่น'}
            title={layer === 'dm' ? 'ชั้น DM ซ่อนจากผู้เล่นเสมอ' : isHidden ? 'ผู้เล่นมองไม่เห็นชั้นนี้' : 'ผู้เล่นเห็นชั้นนี้'}
            onClick={() => void command({ type: 'layers', hidden: toggle(hidden, layer) })}>
            {isHidden ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}</button>
          <button type="button" aria-pressed={locked.includes(layer)} aria-label={(locked.includes(layer) ? 'ปลดล็อกชั้น ' : 'ล็อกชั้น ') + layerNames[layer]}
            onClick={() => void command({ type: 'layers', locked: toggle(locked, layer) })}>
            {locked.includes(layer) ? <Lock size={14} aria-hidden="true" /> : <LockOpen size={14} aria-hidden="true" />}</button>
        </div>
      })}
      <label className="layer-order"><input type="checkbox" checked={settings?.backgroundAbove === true}
        onChange={event => void command({ type: 'layers', backgroundAbove: event.target.checked })} />
        <ArrowUpToLine size={14} aria-hidden="true" /> พื้นหลังอยู่เหนือ Token (หลังคา ยอดไม้)</label>
    </div>}
  </span>
}

/** "ย้ายไปชั้น…": the three layers as buttons for the pieces picked (one, or a selection). */
export function MoveToLayer({ current, move }: { current?: Layer; move: (layer: Layer) => void }) {
  return <span className="move-layer" role="group" aria-label="ย้ายไปชั้น">
    <small>ย้ายไปชั้น</small>
    {layers.map(layer => <button key={layer} type="button" aria-pressed={current === layer} onClick={() => move(layer)}>{layerNames[layer]}</button>)}
  </span>
}
