/**
 * The part at a step: the stock with only some of the part's operations cut.
 * Doc: docs/architecture/geometry.md#part-at-a-step
 */
import type { EdgeBreakResult } from './edge-break-bevels'
import type { PartGeometryInput } from './model'

/**
 * `input` with only the operations in `operationIds`, in the part's order. The whole part's input
 * is the source, so every height, bevel and through depth is already resolved and a subset never
 * changes an operation. Ids the part does not have (disabled, laser marks) are skipped; no ids is
 * the raw stock. `breaks` (`PartEvaluation.breaks` of the whole part) says where its chamfers are:
 * they are read from the whole part, so a step shows each one where the finished part has it.
 * References and dependants only feed the checks, which a step does not run.
 */
export function stepInput(
  input: PartGeometryInput,
  operationIds: readonly string[],
  breaks: readonly EdgeBreakResult[] = [],
  /** Read the step's edges too. */
  readEdges = false,
): PartGeometryInput {
  const wanted = new Set(operationIds)
  const cloneGroups = (input.cloneGroups ?? [])
    .map((group) => group.filter((id) => wanted.has(id)))
    .filter((group) => group.length > 0)
  const bevels = breaks.filter((b) => wanted.has(b.operation) && b.bevel !== 'loops')
  return {
    stock: input.stock,
    operations: input.operations.filter((op) => wanted.has(op.id)),
    ...(bevels.length === 0 ? {} : { bevels }),
    ...(cloneGroups.length === 0 ? {} : { cloneGroups }),
    ...(readEdges ? { readEdges: true as const } : {}),
  }
}
