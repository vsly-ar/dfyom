// Whether a Line may get tabs (DF1198 LC4): a cut through along closed paths, without tabs yet.
// Shared by the inspector's Add tabs and the loose-piece finding's fix.
// Doc: docs/modes/engraved-patterns.md#implementation-lc-3
import { isClosedLine } from '../../../../core/design/surfaces'
import type { DesignPart } from './model'

export function canAddLineTabs(part: DesignPart, operationId: string): boolean {
  const loaded = part.loaded?.part
  const op = loaded?.operations.find((o) => o.id === operationId)
  // an instance of a pattern or Clones is changed in its feature
  if (part.dto.operations.find((o) => o.id === operationId)?.featureId !== undefined) return false
  return (
    loaded !== undefined &&
    op?.kind === 'line' &&
    op.depth.kind === 'through' &&
    op.tabs === undefined &&
    isClosedLine(op, loaded.shapes)
  )
}
