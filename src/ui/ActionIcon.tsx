import {
  BookOpen, PawPrint, EyeOff, Footprints, Hand, HandHelping, Grab, MessageCircle,
  Package, ScanEye, Shield, Sparkles, Swords, WandSparkles, Wind, Wrench, Zap,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

const actions: Record<string, LucideIcon> = {
  'basic:dash': Wind, 'basic:disengage': Footprints, 'basic:dodge': Shield,
  'basic:help': HandHelping, 'basic:hide': EyeOff, 'basic:search': ScanEye,
  'basic:study': BookOpen, 'basic:influence': MessageCircle, 'basic:utilize': Wrench,
  'basic:magic': WandSparkles, 'basic:grapple': Grab, 'basic:shove': Hand,
}
const sources: Record<string, LucideIcon> = {
  weapon: Swords, spell: Sparkles, monster: PawPrint, item: Package, feature: Zap,
}

/** Decorative only. Action name and cost remain text, including for homebrew. */
export function ActionIcon({ id, source }: { id: string; source: string }) {
  const Icon = actions[id] ?? sources[source] ?? Sparkles
  return <Icon className="bh-action-icon" aria-hidden="true" />
}
