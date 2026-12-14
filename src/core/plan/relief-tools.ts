/**
 * Which tool cuts a design operation's corner reliefs in a plan.
 * Doc: docs/modes/corner-reliefs.md#the-cutters-radius
 *
 * Apart from plan.ts: the readers of as-cut geometry need it too, and plan.ts reaches them.
 */
import type { Part } from '../design/operation'
import type { PartDTO } from '../design/part.dto'
import { withReliefTools } from '../design/relief-tools'
import { Quantity } from '../quantity/quantity'
import { decoratedPlanOperation } from './passes/roughing'
import type { PlanDTO } from './plan.dto'

/**
 * The Ø (mm) of the tool that machines design operation `id` in `plan`, from the tool copies'
 * records (a copy that does not load hides nothing); undefined without one. A decorative pass
 * machines the same operation with a tool of its own, so it does not count.
 */
export function plannedDiameter(plan: PlanDTO, id: string): number | undefined {
  for (const setup of plan.setups)
    for (const op of setup.operations) {
      if (op.tool === undefined || !op.designOperationIds.includes(id)) continue
      if (decoratedPlanOperation(op.id) !== undefined) continue
      const copy = plan.snapshots.find((s) => s.id === op.tool)
      if (copy?.kind !== 'tool') continue
      const d = Quantity.fromDTO(copy.values.diameter)
      if (d.isOk()) return d.unwrap().canonical
    }
  return undefined
}

/**
 * `part` (parsed from `dto`, the plan's copy of the design or a variant of it) with each corner
 * relief as large as the plan's own tool cuts it; not planned or without a tool: the design's.
 * Doc: docs/modes/corner-reliefs.md#the-cutters-radius
 */
export function withPlanReliefs(plan: PlanDTO, part: Part, dto: PartDTO): Part {
  return withReliefTools(part, {
    dto,
    snapshots: Object.fromEntries(plan.snapshots.map((s) => [s.id, s])),
    planned: (id) => plannedDiameter(plan, id),
  })
}
