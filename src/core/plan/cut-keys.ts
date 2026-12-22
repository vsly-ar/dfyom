/**
 * What identifies the cut of each operation of a plan (hardening DF691): its chained `inputHash`
 * (the design, the operation, its tool, machine and setup, and everything machined before it) with
 * its Z reference, which moves only the exported program. The same key is the same cut, in the
 * plan or in a duplicate of it; an edit changes the keys of that operation and the ones after it.
 * Doc: docs/modes/run-operations.md#starting-past-an-unfinished-operation-hardening-df691
 */
import type { Region2dPort } from '../geometry/2d/port'
import type { ProjectDoc } from '../project/document'
import { withoutClampsMark } from '../toolpath/cache'
import { planOperationInputs } from './inputs'
import { loadPlan } from './plan'
import { hashJson } from './snapshot'

/**
 * By plan operation id, as the plan is machined (`_rough` ones too). An operation with an error
 * has none (nothing can be told to be its cut), and does not take the others' away.
 */
export function cutKeys(
  doc: ProjectDoc,
  planId: string,
  port: Region2dPort | undefined,
): ReadonlyMap<string, string> {
  const loaded = loadPlan(doc, planId, 'cutKeys')
  if (loaded.isErr()) return new Map()
  const { operations } = loaded.unwrap()
  const of = (ids?: string[]) => planOperationInputs(doc, planId, ids, port)
  const inputs = of().unwrapOrElse(() => operations.flatMap((o) => of([o.id]).unwrapOr([])))
  const zRefs = new Map(operations.map((o) => [o.id, o.zRef]))
  return new Map(
    inputs.map((i) => [
      i.planOperationId,
      hashJson({ input: withoutClampsMark(i.inputHash), zRef: zRefs.get(i.planOperationId) }),
    ]),
  )
}
