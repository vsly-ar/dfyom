/**
 * Edge breaks follow their targets (proposal-edge-finishes.md § Targets and staying valid, EB1):
 * a target that turns ineligible (moved to another face, a profile turned `on` without a side,
 * moved after the edge break) expands to nothing and comes back when it turns eligible again; a
 * removed target operation is dropped from the edge break in the same command (EBQ4). Pure
 * functions on models: the commands call them before their whole-part checks (`settle`), the
 * document hook `design.edgeBreakFollow` after every other command (edge-break-commands.ts).
 * Doc: docs/plans/proposal-edge-finishes.md#targets-and-staying-valid
 */
import { Ok, type AppResult } from '../../shared/result'
import { deepEqual } from '../library/snapshot'
import type { Clones } from './clones/clones'
import { copySideFlips } from './clones/copies'
import { expandEdgeBreak, type CopyContext, type EdgeBreak } from './edge-break'
import { featureBlock, materialize, type LoadedFeature } from './feature'
import { operationToDTO, type Operation } from './operation'
import type { ShapeDTO } from './shape.dto'
import type { Stock } from '../library/stock'

const isEdgeBreak = (lf: LoadedFeature): boolean => lf.spec.kind === 'edgeBreak'

/**
 * `ops` with every edge break's owned block replaced by its expansion now, where it differs
 * (kept fields per role, A4). In design order; an empty block sits at the end (feature.ts
 * `mayOwnNone`). Returns `ops` itself when nothing changed.
 */
export function followEdgeBreaks(
  ops: readonly Operation[],
  features: readonly LoadedFeature[],
  shapes: readonly ShapeDTO[] = [],
  /** EB3c: the stock (corner pockets sit on its corners); absent: no corner pocket. */
  stock?: Stock,
): AppResult<readonly Operation[]> {
  const breaks = features.filter(isEdgeBreak)
  if (breaks.length === 0) return Ok(ops)
  let next = ops
  const order = breaks
    .map((lf) => ({ lf, at: featureBlock(ops, lf.feature.id).start }))
    .sort((a, b) => a.at - b.at)
  // EB5: a mirrored copy's groove keeps the other wall (as clones.ts turns a one-sided chamfer)
  const clones = features
    .filter((lf) => lf.spec.kind === 'clones')
    .map((lf) => lf.feature as Clones)
  const copies: CopyContext = { sideFlipped: copySideFlips(clones, ops, shapes) }
  for (const { lf } of order) {
    const e = lf.feature as EdgeBreak
    const { start, end } = featureBlock(next, e.id)
    const prev = next.slice(start, end)
    const expanded = expandEdgeBreak(e, next.slice(0, start), copies, stock)
    const owned = materialize(e, expanded, prev, e.name, true)
    if (owned.isErr()) return owned
    const fresh = owned.unwrap()
    if (
      fresh.length === prev.length &&
      fresh.every((o, i) => deepEqual(operationToDTO(o), operationToDTO(prev[i]!)))
    )
      continue
    next = [...next.slice(0, start), ...fresh, ...next.slice(end)]
  }
  return Ok(next)
}

/**
 * One target dropped because its operation was removed (EBQ4), for the command's result and the
 * UI's toast ("Top chamfers: Pocket 2's edge dropped").
 */
export interface DroppedEdge {
  readonly featureId: string
  readonly edgeOf: string
  readonly message: string
}

/**
 * The part's features with every edge break target on an operation of `removed` dropped (EBQ4:
 * the removal is not refused, one undo step); `changed` the edge breaks whose record changed.
 * `ops` are the operations before the removal (for the names in the messages).
 */
export function dropRemovedTargets(
  features: readonly LoadedFeature[],
  removed: ReadonlySet<string>,
  ops: readonly Operation[],
): { features: LoadedFeature[]; changed: string[]; dropped: DroppedEdge[] } {
  const changed: string[] = []
  const dropped: DroppedEdge[] = []
  const next = features.map((lf) => {
    if (!isEdgeBreak(lf)) return lf
    const e = lf.feature as EdgeBreak
    const gone = e.targets.filter((t) => removed.has(t.edgeOf))
    if (gone.length === 0) return lf
    changed.push(e.id)
    for (const t of gone) {
      const name = ops.find((o) => o.id === t.edgeOf)?.name ?? t.edgeOf
      dropped.push({
        featureId: e.id,
        edgeOf: t.edgeOf,
        message: `${e.name}: ${name}'s edge dropped`,
      })
    }
    const feature: EdgeBreak = { ...e, targets: e.targets.filter((t) => !removed.has(t.edgeOf)) }
    return { spec: lf.spec, feature }
  })
  return { features: next, changed, dropped }
}
