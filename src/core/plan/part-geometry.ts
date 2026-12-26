/**
 * The plan's part as geometry input: one mapping per plan without its workholding (unheld.ts) and
 * port, for every check that measures the part (DF1260; before, each kept a copy of its own).
 * Never a value made through a 2D-library trap (DF631). Undefined when the part does not map: the
 * toolpath job reports that.
 */
import { toGeometryInput } from '../design/geometry-input'
import type { Region2dPort } from '../geometry/2d/port'
import { portMemo } from '../geometry/2d/traps'
import type { PartGeometryInput } from '../geometry/model'
import type { LoadedPlan } from './plan'
import { withoutHolding } from './unheld'

const memo = portMemo<LoadedPlan, PartGeometryInput | undefined>()

export function partGeometry(plan: LoadedPlan, port?: Region2dPort): PartGeometryInput | undefined {
  const view = withoutHolding(plan)
  return memo(view, port, () =>
    toGeometryInput(view.part, view.stock, port).mapOr<PartGeometryInput | undefined>(
      undefined,
      (g) => g,
    ),
  )
}
