/**
 * DF1399: which findings say that material the design removes stays, and how many places they
 * name. Doc: docs/architecture/grbl.md#what-stays-uncut-df1399
 */
import type { PlanWarning } from './checks'

const STANDING: ReadonlySet<string> = new Set(['materialStanding', 'nothingCut', 'floorStanding'])

/** Whether a finding says that material the design removes stays. */
export const isUncut = (w: Pick<PlanWarning, 'code' | 'rule' | 'severity'>): boolean =>
  w.severity === 'warning' &&
  (w.code === 'plan.restMaterial' ||
    w.code === 'plan.workholding.unmachined' ||
    (w.code === 'plan.check' && STANDING.has(w.rule)))

/** How many places `uncut` findings name. */
export const uncutPlaces = (uncut: readonly Pick<PlanWarning, 'params'>[]): number =>
  uncut.reduce((sum, { params }) => {
    const [n, more] = [params['count'], params['more']]
    return sum + (typeof n === 'number' ? n : 1 + (typeof more === 'number' ? more : 0))
  }, 0)
