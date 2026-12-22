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
export const cutKeys = (
  doc: ProjectDoc,
  planId: string,
  port: Region2dPort | undefined,
): ReadonlyMap<string, string> => allCutKeys(doc, planId, port).keys

/** RE7: the key a chamfer had before 0.6.70, and whether that version cut the bevel it has now. */
export interface OlderKey {
  readonly key: string
  readonly same: boolean
}

/** `cutKeys`, and of the operations that have edges the keys they had without them. */
export function allCutKeys(
  doc: ProjectDoc,
  planId: string,
  port: Region2dPort | undefined,
): {
  readonly keys: ReadonlyMap<string, string>
  readonly older: ReadonlyMap<string, OlderKey>
} {
  const loaded = loadPlan(doc, planId, 'cutKeys')
  if (loaded.isErr()) return { keys: new Map(), older: new Map() }
  const { operations } = loaded.unwrap()
  const of = (ids?: string[]) => planOperationInputs(doc, planId, ids, port)
  const inputs = of().unwrapOrElse(() => operations.flatMap((o) => of([o.id]).unwrapOr([])))
  const zRefs = new Map(operations.map((o) => [o.id, o.zRef]))
  const key = (id: string, inputHash: string) =>
    hashJson({ input: withoutClampsMark(inputHash), zRef: zRefs.get(id) })
  // DF1179: what a profile's air trim reads changes its speeds over air, not its cut; without it a
  // profile finished in a version before the trim stays proven
  const cut = (i: (typeof inputs)[number]) =>
    i.kind === 'profile' ? i.generationHash : i.inputHash
  return {
    keys: new Map(inputs.map((i) => [i.planOperationId, key(i.planOperationId, cut(i))])),
    older: new Map(
      inputs.flatMap(({ planOperationId: id, older }) =>
        older === undefined ? [] : [[id, { key: key(id, older.inputHash), same: older.same }]],
      ),
    ),
  }
}
