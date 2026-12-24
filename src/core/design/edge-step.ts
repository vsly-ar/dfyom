/**
 * The state of a part whose edges a chamfer can break (DF1122, RE5): what is cut before an edge
 * break, or at the end of the design. Edge breaks in a row share one state (RE-B): the last ones
 * are not cut either.
 * Doc: docs/architecture/geometry.md#edges-of-a-step
 *
 * Works on records only (as `disabled.ts`), the same in core and renderer.
 */
import { leavesSolid } from './operation'
import { copySource } from './clones/copies'
import type { FeatureDTO } from './feature.dto'
import type { OperationDTO } from './part.dto'

/**
 * The operations of `ops` cut in that state, in design order: without the edge breaks and chamfers
 * at their end, the marks (they cut nothing) and what is `off`.
 */
export function edgeStepOperations(
  ops: readonly OperationDTO[],
  features: readonly FeatureDTO[],
  off: ReadonlySet<string>,
): string[] {
  const kinds = new Map(features.map((f) => [f.id, f.kind]))
  const byId = new Map(ops.map((o) => [o.id, o]))
  const isBreak = (o: OperationDTO): boolean => {
    const source = copySource(o.id)
    const own = source === undefined ? o : (byId.get(source) ?? o)
    const kind = own.featureId === undefined ? undefined : kinds.get(own.featureId)
    return kind === undefined ? own.kind === 'chamfer' : kind === 'edgeBreak'
  }
  const uncut = new Set<string>()
  // the Clones whose copies of an edge break are among them: its other copies are cut
  let copies: string | undefined
  for (const o of [...ops].reverse()) {
    if (leavesSolid(o) || ('roughing' in o && o.roughing === true)) continue
    const copyOf = copySource(o.id) === undefined ? undefined : o.featureId
    if (isBreak(o)) {
      uncut.add(o.id)
      copies = copyOf
    } else if (copyOf === undefined || copyOf !== copies) break
  }
  return ops.filter((o) => !off.has(o.id) && !leavesSolid(o) && !uncut.has(o.id)).map((o) => o.id)
}
