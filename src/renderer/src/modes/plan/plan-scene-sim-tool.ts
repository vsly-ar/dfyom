// DF614, DF888: the Simulation view's tool marker shape (pure): the job unit the playhead is in
// (the last of the scope's units started by then; the first at 0) and the shape of the tool that
// unit cuts with (a roughing or decorative pass's own tool) at its machining operation's
// stickout, with the collet nut of its holder (the tool's own, else the machine's; neither: no
// nut, SVQ3). Doc: docs/conventions/ui.md#tool-shape-df614-df615
import { resolveHolder } from '../../../../core/library/holder'
import { toolShapeOf, type ToolShape } from '../../../../core/library/tool-shape'
import { stickoutOf } from '../../../../core/plan/evaluate'
import { machiningDTO } from '../../../../core/plan/passes/roughing'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { PlanSimUnit } from '../../../../core/plan/sim/job'
import type { ProjectDoc } from '../../../../core/project/document'
import { loadedPlanOf } from './model'

/** What the marker needs of a unit. */
export type SimToolUnit = Pick<PlanSimUnit, 'planOperationId' | 'toolId'>

/** The scope's unit at time `t` (s); undefined without one. */
export function playheadUnit<U extends Pick<PlanSimUnit, 'inScope' | 'start'>>(
  units: readonly U[],
  t: number,
): U | undefined {
  let hit: U | undefined
  for (const u of units) {
    if (!u.inScope) continue
    if (hit === undefined || u.start <= t + 1e-6) hit = u
    else break
  }
  return hit
}

/** The machining view of each stored plan (`<op>_rough` and decorative operations added). */
const machiningCache = new WeakMap<PlanDTO, PlanDTO>()
function machiningOf(plan: PlanDTO): PlanDTO {
  let hit = machiningCache.get(plan)
  if (hit === undefined) machiningCache.set(plan, (hit = machiningDTO(plan)))
  return hit
}

/**
 * The shape of the tool `unit` cuts with, at its machining operation's stickout; undefined when
 * the unit is none or its tool does not load (the generic marker).
 */
export function unitToolShape(
  doc: Pick<ProjectDoc, 'unitSystem'>,
  plan: PlanDTO,
  unit: SimToolUnit | undefined,
): ToolShape | undefined {
  if (unit === undefined || unit.toolId === '') return undefined
  const loaded = loadedPlanOf(doc, plan)
  const tool = loaded?.tools.get(unit.toolId)
  if (loaded === undefined || tool === undefined) return undefined
  const op = machiningOf(plan)
    .setups.flatMap((s) => s.operations)
    .find((o) => o.id === unit.planOperationId)
  const stickout =
    op === undefined
      ? tool.stickout.mapOr(tool.fluteLength.canonical, (q) => q.canonical)
      : stickoutOf(op, tool)
  const nut = resolveHolder(tool, loaded.machine).mapOr(undefined, (h) => ({
    diameter: h.nutDiameter.canonical,
    length: h.nutLength.canonical,
  }))
  return toolShapeOf(tool, stickout, nut)
}
