// DF614: the Simulation view's tool marker shape (pure): the plan operation the playhead is in
// (the last of the scope's units started by then; the first at 0) and its tool's shape at the
// operation's stickout, with the collet nut of its holder (the tool's own, else the machine's).
// Doc: docs/conventions/ui.md#tool-shape-df614-df615
import { resolveHolder } from '../../../../core/library/holder'
import { toolShapeOf, type ToolShape } from '../../../../core/library/tool-shape'
import { stickoutOf } from '../../../../core/plan/evaluate'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { PlanSimUnit } from '../../../../core/plan/sim/job'
import type { ProjectDoc } from '../../../../core/project/document'
import { loadedPlanOf } from './model'

/** The plan operation of the scope's unit at time `t` (s); undefined without one. */
export function playheadOperation(
  units: readonly Pick<PlanSimUnit, 'planOperationId' | 'inScope' | 'start'>[],
  t: number,
): string | undefined {
  let hit: string | undefined
  for (const u of units) {
    if (!u.inScope) continue
    if (hit === undefined || u.start <= t + 1e-6) hit = u.planOperationId
    else break
  }
  return hit
}

/** The shape of plan operation `id`'s tool (any setup), or undefined when it has none or none loads. */
export function operationToolShape(
  doc: Pick<ProjectDoc, 'unitSystem'>,
  plan: PlanDTO,
  id: string | undefined,
): ToolShape | undefined {
  if (id === undefined) return undefined
  const op = plan.setups.flatMap((s) => s.operations).find((o) => o.id === id)
  if (op?.tool === undefined) return undefined
  const loaded = loadedPlanOf(doc, plan)
  const tool = loaded?.tools.get(op.tool)
  if (loaded === undefined || tool === undefined) return undefined
  const nut = resolveHolder(tool, loaded.machine).mapOr(undefined, (h) => ({
    diameter: h.nutDiameter.canonical,
    length: h.nutLength.canonical,
  }))
  return toolShapeOf(tool, stickoutOf(op, tool), nut)
}
