// The step a design selection stands for (hardening DF1126), pure: the operations cut after the
// selected item, or before the one something is picked for, in design order. A feature is one step
// with all it owns; a copy stands for its Clones, a floor for the operation that cuts it.
// Doc: docs/plans/proposal-part-at-step.md#design
import { operationOfSurface } from '../../../../core/design/disabled'
import { edgeStepOperations } from '../../../../core/design/edge-step'
import { leavesSolid } from '../../../../core/design/operation'
import type { OperationDTO } from '../../../../core/design/part.dto'
import type { PickRequestState } from '../../state/ui-store'
import { isChamferEdge } from './chamfer-view'
import { instanceOfOperation, parseInstanceId } from './clones-view'
import { faceSurfaceOf } from './face-selection'
import { findUnit, laterOperations, operationUnits, type OperationUnit } from './feature-view'
import { disabledOf, type DesignPart } from './model'

export interface DesignStep {
  /** The operations cut: without the ones switched off and the laser marks, which cut nothing. */
  readonly operationIds: readonly string[]
  /** The laser marks up to the step. */
  readonly marks: ReadonlySet<string>
  /** The steps a walk through the list, or a pick, comes to next: most likely first. */
  readonly warmUp: readonly (readonly string[])[]
  /** Its edges are picked (RE5). */
  readonly edges?: true
}

/** The part's row a selection id is in; undefined for a stock face, a plane or an unknown id. */
function unitOf(
  part: Pick<DesignPart, 'dto'>,
  units: readonly OperationUnit[],
  id: string,
): OperationUnit | undefined {
  const surface = faceSurfaceOf(id)
  const item = surface === undefined ? id : operationOfSurface(surface)
  const copy = parseInstanceId(part, item) ?? instanceOfOperation(part, item)
  const owner = part.dto.operations.find((o) => o.id === item)?.featureId
  return findUnit(units, copy?.feature.id ?? owner ?? item)
}

/** Every row at every level. */
const flat = (units: readonly OperationUnit[]): OperationUnit[] =>
  units.flatMap((u) => (u.kind === 'feature' ? [u, ...flat(u.nested)] : [u]))

/**
 * Where the row's own cuts start: a Clones' after its source. A pocket's own roughing pass counts
 * to the pocket, so it is left out before it.
 */
function before(part: Pick<DesignPart, 'dto'>, unit: OperationUnit): OperationDTO[] {
  const start = unit.kind === 'feature' ? unit.ownedStart : unit.start
  const own = new Set(unit.kind === 'feature' ? unit.ops.map((o) => o.id) : [unit.id])
  return part.dto.operations
    .slice(0, start)
    .filter((o) => !('roughingOf' in o && o.roughingOf !== undefined && own.has(o.roughingOf)))
}

/**
 * The step at the end of the last of `items`, or right `before` it; undefined when none of them
 * has a place in the order: the finished part.
 */
export function designStep(
  part: Pick<DesignPart, 'dto' | 'loaded'>,
  items: readonly string[],
  at: 'after' | 'before' = 'after',
): DesignStep | undefined {
  const units = operationUnits(part)
  const last = items
    .flatMap((id) => unitOf(part, units, id) ?? [])
    .reduce<OperationUnit | undefined>(
      (a, u) => (a === undefined || u.end > a.end ? u : a),
      undefined,
    )
  if (last === undefined) return undefined
  const off = disabledOf(part).operations
  const cut = (ops: readonly OperationDTO[]) =>
    ops.filter((o) => !off.has(o.id) && !leavesSolid(o)).map((o) => o.id)
  const upTo = (end: number) => part.dto.operations.slice(0, end)
  const after = upTo(last.end)
  const start = before(part, last)
  const shown = at === 'after' ? after : start
  const next = Math.min(
    ...flat(units)
      .map((u) => u.end)
      .filter((end) => end > last.end),
  )
  return {
    operationIds: cut(shown),
    marks: new Set(shown.filter((o) => o.kind === 'mark').map((o) => o.id)),
    warmUp: [
      ...(at === 'after' ? (Number.isFinite(next) ? [cut(upTo(next))] : []) : [cut(after)]),
      ...(at === 'after' ? [cut(start)] : []),
    ],
  }
}

/**
 * RE5: the step whose edges chamfers can break, before edge break `item` or (without one) at the end
 * of the design. Edge breaks in a row share one state (RE-B): the ones right before are not cut
 * either, so each of their edges is there, dimmed with its owner's name.
 */
export function edgeStep(part: Pick<DesignPart, 'dto' | 'loaded'>, item?: string): DesignStep {
  const units = operationUnits(part)
  const unit = item === undefined ? undefined : unitOf(part, units, item)
  const ops = unit === undefined ? part.dto.operations : before(part, unit)
  return {
    operationIds: edgeStepOperations(ops, part.dto.features ?? [], disabledOf(part).operations),
    marks: new Set(ops.filter((o) => o.kind === 'mark').map((o) => o.id)),
    warmUp: [],
    edges: true,
  }
}

/**
 * UXD-07: where the edges of what comes after edge break `item` are read, the end of the design;
 * undefined when nothing after it has an edge to break.
 */
export function laterEdgeStep(
  part: Pick<DesignPart, 'dto' | 'loaded'>,
  item: string,
): DesignStep | undefined {
  const later = laterOperations(part, item).ids
  const off = disabledOf(part).operations
  return part.dto.operations.some((o) => later.has(o.id) && !off.has(o.id) && isChamferEdge(o))
    ? edgeStep(part)
    : undefined
}

/**
 * The item a pick is for and the state it is made on: an operand is there before the item (a
 * surface, a depth, an edge), its own corners after it. Undefined for an item that does not exist
 * yet (a new Clones).
 */
export function pickedFor(
  pick: PickRequestState,
): { readonly item: string; readonly at: 'after' | 'before' } | undefined {
  if (pick.cornersOf !== undefined) return { item: pick.cornersOf, at: 'after' }
  if (pick.edgeBreak !== undefined) return { item: pick.edgeBreak, at: 'before' }
  // `<item>:<field>`, a Clones' `clones:<item>:<row>:about`
  const [first, second] = pick.owner.split(':')
  const item = first === 'clones' ? second : first
  return item === undefined || item === '' ? undefined : { item, at: 'before' }
}
