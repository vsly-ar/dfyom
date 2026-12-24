/**
 * The floors a run finished flat (DF1334), for its mark: a facing cut again is touched off on them.
 * Doc: docs/modes/z-reference.md#the-floor-a-run-left-df1334
 */
import { machiningDTO, ownerPlanOperation } from '../plan/passes/roughing'
import type { PlanDTO } from '../plan/plan.dto'
import { completedStoppedOperations, foldRoughing } from './cut-marks'
import { recordKey } from './operation-record'
import type { RunStatus } from './service'

/**
 * Whether the last run (`status`) cut the floor of design operation `id` of `plan` to the end, each
 * of its passes with a flat end mill. One it stopped in or skipped, or that the operator took as
 * done, may be cut only partly. `ran`: the plan as run (`plan` is a part's view of it, or it).
 */
export function finishedFlat(
  plan: PlanDTO,
  status: Pick<RunStatus, 'lastRun' | 'operationRecord'> | undefined,
  ran: PlanDTO,
  id: string,
): boolean {
  const last = status?.lastRun
  // a run that ended early may have cut into the floor where no mark says so
  if (last?.real !== true || last.outcome !== 'done') return false
  if (last.planId === undefined || last.setupId === undefined) return false
  const record = status?.operationRecord
  const finished = new Set(
    foldRoughing(ran, last.finished ?? [], completedStoppedOperations(last, record)).finished,
  )
  const own = plan.setups
    .flatMap((s) => s.operations)
    .filter((o) => o.designOperationIds.includes(id))
    .map((o) => o.id)
  if (own.length === 0 || !own.every((o) => finished.has(o))) return false
  const passes = machiningDTO(plan)
    .setups.flatMap((s) => s.operations)
    .filter((o) => own.includes(o.id) || own.includes(ownerPlanOperation(o.id) ?? ''))
  const ids = new Set(passes.map((o) => o.id))
  // the record says more than the run's end: a pass skipped, or stopped and taken as done
  const { planId, setupId } = last
  const key = recordKey({ plan: { planId, setupId }, planHash: last.planHash })
  if (
    record?.key === key &&
    record?.operations.some((e) => e.id !== undefined && ids.has(e.id) && e.status !== 'done')
  )
    return false
  return passes.every((o) => {
    const copy = plan.snapshots.find((s) => s.id === o.tool)
    return copy?.kind === 'tool' && copy.values.type === 'flatEndMill'
  })
}
