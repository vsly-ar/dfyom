// What the core's sharing rule reads of a setup (`passes/share.ts`), so the UI offers only the joins
// the command takes: the Pass order's Share where safe and a pass's Share with (UXP4).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw8
import { partFromDTO } from '../../../../core/design/operation'
import { operationDependencies } from '../../../../core/plan/order'
import { sameCutOf, type ShareContext } from '../../../../core/plan/passes/share'
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import { slopeNeighbours } from '../../../../core/plan/slope-neighbours'

/** `setup`'s sharing context, as the plan commands build it; undefined when the part does not load. */
export function shareContextOf(
  plan: Pick<PlanDTO, 'setups' | 'design' | 'snapshots'>,
  setup: Pick<SetupDTO, 'operations'>,
): ShareContext | undefined {
  const part = partFromDTO(plan.design.part)
  if (part.isErr()) return undefined
  return {
    sameCut: sameCutOf(plan),
    deps: operationDependencies(setup.operations, part.unwrap()),
    beside: slopeNeighbours(plan, setup.operations, part.unwrap()),
  }
}
