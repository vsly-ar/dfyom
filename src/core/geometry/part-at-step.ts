/**
 * The part at a step: the stock with only some of the part's operations cut.
 * Doc: docs/architecture/geometry.md#part-at-a-step
 */
import type { PartGeometryInput } from './model'

/**
 * `input` with only the operations in `operationIds`, in the part's order. The whole part's input
 * is the source, so every height, bevel and through depth is already resolved and a subset never
 * changes an operation. Ids the part does not have (disabled, laser marks) are skipped; no ids is
 * the raw stock. References and dependants only feed the checks, which a step does not run.
 */
export function stepInput(
  input: PartGeometryInput,
  operationIds: readonly string[],
): PartGeometryInput {
  const wanted = new Set(operationIds)
  const cloneGroups = (input.cloneGroups ?? [])
    .map((group) => group.filter((id) => wanted.has(id)))
    .filter((group) => group.length > 0)
  return {
    stock: input.stock,
    operations: input.operations.filter((op) => wanted.has(op.id)),
    ...(cloneGroups.length === 0 ? {} : { cloneGroups }),
  }
}
