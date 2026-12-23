/**
 * The stretches of chamfer edges a run cut (DF1167), between a plan and a run mark: from the
 * toolpaths of a program (`planCutEdges`), and from the mark for the difference (`edgesCutBefore`).
 * Doc: docs/modes/cut-state.md#which-edges-a-run-cut-df1167
 */
import { placedRuns, recutUnits } from '../design/already-cut'
import { isLoopChamferOp, type Operation } from '../design/operation'
import type { PartDTO } from '../design/part.dto'
import { cutStretches, wholeStretches, type CutStretches } from '../geometry/cut-stretches'
import type { Toolpath } from '../toolpath/model'
import type { PlanOperationInput } from './inputs'

/** What one plan operation cut of a design chamfer's edges. */
export interface OperationCutEdges extends CutStretches {
  readonly planOperationId: string
  /** The design chamfer (the plan's id of it). */
  readonly operation: string
}

/**
 * Whether `input` cuts round chamfer `id` as one level circle (its own generator), not along its
 * edges.
 */
export function cutAsCircle(
  input: Pick<PlanOperationInput, 'operations' | 'strategy'>,
  id: string,
  all: readonly Operation[],
): boolean {
  const o = input.operations.find((x) => x.id === id)
  if (o?.kind !== 'chamfer' || isLoopChamferOp(o, all) || o.edgeSide.isSome()) return false
  return input.strategy.kind === 'chamfer' && input.strategy.alongEdges?.includes(id) !== true
}

/** What `toolpath`, made from `input`, cuts of its chamfers' edges; none of a tile's part. */
export function planCutEdges(input: PlanOperationInput, toolpath: Toolpath): OperationCutEdges[] {
  const { edges, planOperationId } = input
  if (edges === undefined || input.tileClip !== undefined || input.bevelRough?.role === 'rough')
    return []
  return [...edges].flatMap(([operation, runs]) => {
    const points = runs.map((r) => r.points)
    if (cutAsCircle(input, operation, input.part.operations))
      return [{ planOperationId, operation, ...wholeStretches(points) }]
    const along = toolpath.cutEdges?.find((c) => c.operation === operation)?.runs
    // the toolpath's runs are the input's, one for one
    if (along?.length !== points.length) return []
    return [{ planOperationId, operation, ...cutStretches(points, along) }]
  })
}

/**
 * What the latest run cut of chamfer `id`'s edges, when `id` is cut again after an edit;
 * `undefined` = not a recut one, `null` = its mark does not say.
 */
export function edgesCutBefore(part: PartDTO, id: string): CutStretches | null | undefined {
  for (const unit of recutUnits(part)) {
    const mark = part.alreadyCutMarks?.[unit]
    if (placedRuns(mark)[0]?.asCut.some((o) => o.id === id) !== true) continue
    return mark?.cutEdges?.[id] ?? null
  }
  return undefined
}
