import { useEffect, useRef, useState } from 'react'
import { Swords } from 'lucide-react'
import type { Snapshot } from '../../../shared/model.ts'
import { lowHpEdge } from './lowHp.ts'
import './combatFeedback.css'

export function CombatFeedback({ fighting, room }: { fighting: boolean; room: Snapshot }) {
  const edge = lowHpEdge(room.me, room.actors)
  // Joining a fight in progress gets the header seal without replaying the entrance.
  const previous = useRef(fighting)
  const [entering, setEntering] = useState(false)
  useEffect(() => {
    const start = fighting && !previous.current
    previous.current = fighting
    setEntering(start)
    if (!start) return
    const timer = window.setTimeout(() => setEntering(false), 2200)
    return () => window.clearTimeout(timer)
  }, [fighting])

  return <>
    {edge && <div aria-hidden="true" className="wound-edge" data-down={edge.down} style={{ opacity: edge.opacity }} />}
    {fighting && entering && <div role="status" className="combat-entrance">
      <div className="combat-standard"><Swords aria-hidden="true" />กำลังต่อสู้</div>
    </div>}
  </>
}
