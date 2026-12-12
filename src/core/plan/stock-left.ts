/**
 * The stock's height on the machine when a setup starts (hardening DF586, UX audit 3 M6 / DF551's
 * note): the raw thickness less what the setups before it faced off the top and the bottom, so
 * the setup change shows the height the operator measures ("Z 20", not the raw "Z 22").
 * Doc: docs/modes/run.md#tool-and-setup-change-dialogs-df206
 *
 * Headless.
 */
import { DEFAULT_STOCK_FACE } from '../design/operation'
import type { LoadedPlan } from './plan'

/** What the height needs of a plan: the part's operations, the raw stock and the setups in order. */
export type StockLeftPlan = Pick<LoadedPlan, 'part' | 'stock' | 'setups'>

/**
 * The raw thickness (mm) less the deepest whole-face facing of the top and of the bottom in the
 * setups before `setupId` (machining order). A facing of a region or onto a slope leaves the full
 * height somewhere, so it does not count; neither do other operations (the stock's highest point
 * stays). An unknown setup gets the raw thickness.
 */
export function stockHeightLeft(plan: StockLeftPlan, setupId: string): number {
  const raw = plan.stock.thickness.canonical
  const at = plan.setups.findIndex((s) => s.id === setupId)
  if (at <= 0) return raw
  const byId = new Map(plan.part.operations.map((o) => [o.id, o]))
  const faced = { top: 0, bottom: 0 }
  for (const setup of plan.setups.slice(0, at))
    for (const op of setup.operations)
      for (const id of op.designOperationIds) {
        const o = byId.get(id)
        if (o?.kind !== 'facing' || o.region !== undefined || o.slope !== undefined) continue
        const on = o.on === '' ? DEFAULT_STOCK_FACE : o.on
        const face = on === 'stock.top' ? 'top' : on === 'stock.bottom' ? 'bottom' : undefined
        if (face !== undefined) faced[face] = Math.max(faced[face], o.depth.canonical)
      }
  return Math.max(0, raw - faced.top - faced.bottom)
}
