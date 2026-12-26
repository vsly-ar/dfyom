/**
 * What the plan queries keep between calls (hardening DF1212): one plan edit asks for the plan's
 * operations, findings, pending changes and every toolpath, and each of them loads the plan and
 * evaluates all of its operations. A committed plan record never changes, so its loaded plan is
 * kept by the record, and what is derived from it by the loaded plan.
 *
 * Only **settled** records are kept: frozen by a commit, or a view made of one that is itself kept
 * by identity (`machinedPlan` in left-out.ts). A command's draft is loaded and evaluated anew each
 * time. At most `KEPT_PLANS` loaded plans are held, the least recently used one goes first; no
 * value computed through a 2D-library trap is held (`keepUnlessTrapped`).
 * Doc: docs/architecture/commands.md#kept-per-plan-record
 */
import { isFrozenRecord } from '../design/frozen-memo'
import { regionStackFlag } from './flags'
import type { LoadedPlan } from './plan'
import type { PlanDTO, PlanOperationDTO } from './plan.dto'

/**
 * Loaded plans held: the shown plan and its baseline, each with and without its views, and the
 * roughing trials of both (rough-suggestion.ts), twice.
 */
export const KEPT_PLANS = 16

const views = new WeakSet<PlanDTO>()

/** Whether `plan` never changes: what is derived from it may be kept by its identity. */
export const isSettled = (plan: PlanDTO): boolean => isFrozenRecord(plan) || views.has(plan)

/** `view`, made of `from` and kept by identity by the caller, is as settled as `from`. */
export function settleView(view: PlanDTO, from: PlanDTO): void {
  if (isSettled(from)) views.add(view)
}

interface Entry {
  readonly dto: PlanDTO
  readonly key: string
  readonly plan: LoadedPlan
}

/** Most recently used first. */
let kept: readonly Entry[] = []
const settled = new WeakSet<LoadedPlan>()

/** Plans as `loadPlanDTO` made them: their models follow from their record alone. */
const loaded = new WeakSet<LoadedPlan>()
export const markLoaded = (plan: LoadedPlan): LoadedPlan => (loaded.add(plan), plan)
export const isLoaded = (plan: LoadedPlan): boolean => loaded.has(plan)

/** `plan`, a view of a settled plan that its maker keeps, is as settled (unheld.ts). */
export const settleLoaded = (plan: LoadedPlan): void => void settled.add(plan)

/** The code-level flag the derived values of a loaded plan read (tests switch it). */
const keyOf = (units: string): string => `${units}:${regionStackFlag.bands}`

export function keptLoad(dto: PlanDTO, units: string): LoadedPlan | undefined {
  const key = keyOf(units)
  const found = kept.find((e) => e.dto === dto && e.key === key)
  if (found !== undefined && kept[0] !== found) kept = [found, ...kept.filter((e) => e !== found)]
  return found?.plan
}

export function keepLoad(dto: PlanDTO, units: string, plan: LoadedPlan): void {
  if (!isSettled(dto)) return
  settled.add(plan)
  kept = [{ dto, key: keyOf(units), plan }, ...kept].slice(0, KEPT_PLANS)
}

/**
 * Whether values derived from `plan` may be kept by its identity: it was loaded from a settled
 * record. With `op`: and `op` is one of its own operations, not an edited copy.
 */
export const keepsDerived = (plan: LoadedPlan, op?: object): boolean =>
  settled.has(plan) &&
  (op === undefined || plan.setups.some((s) => s.operations.includes(op as PlanOperationDTO)))
