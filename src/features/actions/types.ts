import type { ActionBarModel } from '../../../shared/actions.ts'
/** One button of the bar: an ActionDef with its warnings right now. */
export type BarAction = ActionBarModel['groups'][number]['actions'][number]
