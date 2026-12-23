/**
 * The tool that cuts a Line in a plan (DF1315), for the mark of its run: what shape the groove has.
 * Doc: docs/modes/cut-state.md#which-tool-cut-a-line-df1315
 */
import { placedRuns, recutUnits } from '../design/already-cut'
import type { PartDTO } from '../design/part.dto'
import type { LineCutter } from '../geometry/model'
import { Snapshot } from '../library/snapshot'
import { Tool } from '../library/tool'
import { toolpathTool } from '../toolpath/inputs'
import { cutterOf } from '../toolpath/line'
import type { PlanDTO } from './plan.dto'

/**
 * The shape of the tool that cuts design Line `id` in `plan`; undefined when none does, two
 * different ones do, or its copy does not load.
 */
export function plannedCutter(plan: PlanDTO, id: string): LineCutter | undefined {
  const cutters = plan.setups
    .flatMap((s) => s.operations)
    .filter((op) => op.designOperationIds.includes(id))
    .map((op) => {
      const copy = plan.snapshots.find((s) => s.id === op.tool)
      const values =
        copy === undefined
          ? undefined
          : Snapshot.fromDTO(copy).mapOr<unknown>(undefined, (s) => s.values)
      return values instanceof Tool ? cutterOf(toolpathTool(values, '')) : undefined
    })
  const same = new Set(cutters.map((c) => JSON.stringify(c)))
  return same.size === 1 ? cutters[0] : undefined
}

/** The shape of the tool the latest run cut Line `id` with; undefined when its mark does not say. */
export function cutterBefore(part: PartDTO, id: string): LineCutter | undefined {
  for (const unit of recutUnits(part)) {
    const mark = part.alreadyCutMarks?.[unit]
    if (placedRuns(mark)[0]?.asCut.some((o) => o.id === id) === true) return mark?.cutters?.[id]
  }
  return undefined
}
