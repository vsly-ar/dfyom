/**
 * The workpiece's geometry (stock and part PF5): every part on a shared stock built where it lies,
 * its operations in stock coordinates, each keeping its part. Planning several parts together
 * (PF6) starts from it. Doc: docs/plans/proposal-stock-and-part.md#implementation-pf5
 */
import { collect, fail, Ok, type AppResult } from '../../shared/result'
import type { Region2dPort } from '../geometry/2d/port'
import type { OperationGeometry, PartGeometryInput } from '../geometry/model'
import type { ProjectDoc } from '../project/document'
import { toGeometryInput } from './geometry-input'
import { loadEnabledPart } from './load'
import { partsOnWorkpiece } from './shared-stock'

/** One operation's geometry on the workpiece, with the part it belongs to. */
export type WorkpieceOperation = OperationGeometry & { readonly part: string }

/**
 * The workpiece's geometry (PF5): every part on `workpieceId` built where it lies on the stock
 * (`workpiecePart`, in `toGeometryInput`: its operations moved by its frame), their operations in document order of the
 * parts, each tagged with its part. Only enabled items (DF106), as each part's evaluation.
 * Doc: docs/plans/proposal-stock-and-part.md#implementation-pf5
 */
export function workpieceGeometry(
  doc: ProjectDoc,
  workpieceId: string,
  region2d?: Region2dPort,
): AppResult<{
  readonly stock: PartGeometryInput['stock']
  readonly operations: readonly WorkpieceOperation[]
}> {
  const where = 'workpieceGeometry'
  const inputs = partsOnWorkpiece(doc, workpieceId).map((p) =>
    loadEnabledPart(doc, p.id, where).andThen((l) =>
      // the input is the workpiece's (toGeometryInput builds `workpiecePart`)
      toGeometryInput(l.part, l.stock, region2d, l.snapshots).map((input) => ({ id: p.id, input })),
    ),
  )
  return collect(inputs).andThen((built) => {
    const stock = built[0]?.input.stock
    if (stock === undefined)
      return fail('input.malformed', `no part sits on ${workpieceId}`, { where })
    return Ok({
      stock,
      operations: built.flatMap(({ id, input }) =>
        input.operations.map((g) => ({ ...g, part: id })),
      ),
    })
  })
}
