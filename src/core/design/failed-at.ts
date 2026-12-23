// Where a part's evaluation failed (DF1293). Apart from evaluation.ts, which the plan's modules
// cannot import (it imports them). Doc: docs/architecture/workers.md#a-failed-evaluation-is-said-df1293
import type { AppError } from '../../shared/errors/app-error'

/** The operation a failed evaluation names, and ` at <name> (<id>)` for a sentence. */
export function failedAt(
  operations: readonly { readonly id: string; readonly name: string }[],
  error: AppError,
): { readonly id?: string; readonly at: string } {
  const named = error.frames.flatMap(({ data }) => {
    const op = operations.find((o) => o.id === data?.['operation'])
    return op === undefined ? [] : [op]
  })[0]
  return named === undefined ? { at: '' } : { id: named.id, at: ` at ${named.name} (${named.id})` }
}
