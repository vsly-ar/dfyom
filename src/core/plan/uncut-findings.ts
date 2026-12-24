/**
 * DF1399: what a program leaves uncut, for the export's result and dialog: a part that will not be
 * as designed is said there too, first, and not only in the plan's own list.
 * Doc: docs/architecture/grbl.md#what-stays-uncut-df1399
 */
import type { Region2dPort } from '../geometry/2d/port'
import type { PlanWarning } from './checks'
import { splitDismissed } from './finding-key'
import type { PlanOperationInput } from './inputs'
import { namedPlanMessages } from './labels'
import type { LoadedPlan } from './plan'
import { ownerFindings } from './passes/roughing'
import type { PathOf } from './cleared-elsewhere'
import { regionFindings } from './region-uncut'
import { shapeFindings } from './shape-findings'
import { isUncut, uncutPlaces } from './uncut-places'
import { unmachinedFindings } from './workholding/findings'

/** Findings the summary quotes. */
const FIRST = 3

/** What the operations of setup `setupId` (`plan`: the machining view) leave uncut. */
export function setupUncutFindings(
  plan: LoadedPlan,
  setupId: string,
  inputs: readonly PlanOperationInput[],
  pathOf: PathOf,
  port: Region2dPort,
): PlanWarning[] {
  const own = new Set(plan.setups.find((s) => s.id === setupId)?.operations.map((o) => o.id))
  return [
    ...regionFindings(plan, port, pathOf, setupId),
    // DF1403: a dismissed place is not in the count of the others
    ...folded(
      splitDismissed(
        ownerFindings(
          shapeFindings(plan, port, pathOf).filter(
            (w) => isUncut(w) && w.planOperationId !== undefined && own.has(w.planOperationId),
          ),
        ),
        plan.dto.dismissed,
      ).active,
    ),
    ...unmachinedFindings(plan, inputs, port, pathOf),
  ]
}

/** One finding per operation and rule: its first (largest) place, and how many `more` there are. */
function folded(findings: readonly PlanWarning[]): PlanWarning[] {
  const groups = new Map<string, PlanWarning[]>()
  for (const f of findings) {
    const key = `${f.planOperationId}|${f.rule}|${f.params['operation']}`
    groups.set(key, [...(groups.get(key) ?? []), f])
  }
  return [...groups.values()].map(([first, ...rest]) =>
    rest.length === 0
      ? first!
      : {
          ...first!,
          message: `${first!.message} (and ${rest.length} more such places)`,
          params: {
            ...first!.params,
            more: rest.length,
            scope: [first!, ...rest].map((f) => f.params['scope']).join('.'),
          },
        },
  )
}

/** The count of places and the first of them in words; undefined when nothing stays uncut. */
export function uncutSummary(
  plan: Parameters<typeof namedPlanMessages>[0],
  warnings: readonly PlanWarning[],
): { count: number; first: string[] } | undefined {
  const uncut = warnings.filter(isUncut)
  if (uncut.length === 0) return undefined
  return {
    count: uncutPlaces(uncut),
    first: namedPlanMessages(plan, uncut.slice(0, FIRST)).map((w) => w.message),
  }
}
