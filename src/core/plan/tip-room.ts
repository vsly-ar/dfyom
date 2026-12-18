/**
 * What the cuts before a chamfer leave its V-bit's point below the bevel (hardening DF886): the
 * air under the edge, the radius the air turns round, a profile's slot, a bottom chamfer's tabs.
 * `tipOffsetOf` (geometry/chamfer-recess.ts) clamps a chamfer's tip offset by it, so the point
 * never goes into material no earlier cut removed. Pure, headless.
 * Doc: docs/modes/edge-chamfers.md#tip-offset-df886
 */
import { chamferHole } from '../design/chamfer-recess'
import { isStockEdgeId, type Operation, type Part } from '../design/operation'
import { SurfaceTable } from '../design/surfaces'
import { regionLoops } from '../geometry/2d/model'
import type { TipRoom } from '../geometry/chamfer-recess'
import { edgeTopRange } from '../geometry/edge-top'
import {
  isLoopChamfer,
  isWallChamfer,
  type CircleChamferGeometry,
  type LoopChamferGeometry,
  type PartGeometryInput,
} from '../geometry/model'
import { loopChamferRegion } from '../geometry/outline'
import { insideCorners } from '../geometry/shape-measure'
import type { Stock } from '../library/stock'

/** The tip rooms of the part's chamfers, by design operation id; one without room is absent. */
export type TipRooms = ReadonlyMap<string, TipRoom>

/**
 * The tip room of every contoured V-bit chamfer of `input` (a loop chamfer or a round one): none
 * for a fillet, a stepped chamfer, a one-sided Line chamfer, or an edge the plan does not cut
 * `before` it (the air is not there yet).
 */
export function tipRoomsOf(
  part: Part,
  stock: Stock,
  input: PartGeometryInput,
  before: (a: { readonly id: string }, b: { readonly id: string }) => boolean,
): TipRooms {
  const ops = part.operations
  const out = new Map<string, TipRoom>()
  let table: SurfaceTable | undefined
  for (const g of input.operations) {
    if (g.kind !== 'chamfer' || isWallChamfer(g) || g.stepdown !== undefined) continue
    const op = ops.find((o) => o.id === g.id)
    if (op?.kind !== 'chamfer' || op.radius !== undefined) continue
    const stockEdge = isStockEdgeId(op.edgeOf)
    const edge = ops.find((o) => o.id === op.edgeOf)
    if (!stockEdge && (edge === undefined || !before({ id: edge.id }, g))) continue
    table ??= SurfaceTable.of(ops, stock, part.planes)
    const room = tipRoom(g, op, edge, materialBelow(table, op.on, stock))
    if (room !== undefined) out.set(g.id, room)
  }
  return out
}

/** The material below the surface `on` along its normal (mm), as the plan's `materialBelow`. */
function materialBelow(table: SurfaceTable, on: string, stock: Stock): number {
  return table
    .get(on)
    .mapOr(stock.thickness.canonical, (e) =>
      e.faceZ.add(e.plane === undefined ? table.extent(e.direction) : table.extentOf(e)).toNumber(),
    )
}

function tipRoom(
  g: CircleChamferGeometry | LoopChamferGeometry,
  op: Extract<Operation, { kind: 'chamfer' }>,
  edge: Operation | undefined,
  below: number,
): TipRoom | undefined {
  // a through cut's air ends at its tabs' tops (or its onion skin) and at the through limit
  const held =
    edge?.kind === 'profile' && edge.depth.isNone()
      ? edge.skin !== undefined
        ? edge.skin.thickness.canonical
        : hasTabs(edge)
          ? edge.tabs.thickness.canonical
          : 0
      : 0
  const through = Math.min(g.tipLimit ?? Infinity, below) - held
  const slot =
    edge?.kind === 'profile' && edge.side !== 'on' ? { slot: edge.slotWidth.canonical } : {}
  if (isLoopChamfer(g)) {
    const e = g.edge
    // a bottom chamfer (E4b) lifts over its tabs at the face: the air between is the cut's
    const bottom = e.tabs !== undefined && e.tabs.length > 0
    // DF668: an edge that is not level counts from its lowest point
    const fall =
      e.top === undefined ? 0 : (([lo, hi]) => (hi > lo ? hi - lo : 0))(edgeTopRange(e.top))
    const air =
      (e.depth !== undefined
        ? e.depth
        : bottom
          ? Math.min(g.tipLimit ?? Infinity, below)
          : through) - fall
    const corner =
      e.stock !== undefined
        ? undefined
        : smallest(
            insideCorners(regionLoops(loopChamferRegion(g)), e.side === 'inside' ? 1 : -1).map(
              (c) => c.radius,
            ),
          )
    return {
      air,
      ...(corner === undefined ? {} : { corner }),
      ...slot,
      ...(bottom ? { tabs: true as const } : {}),
    }
  }
  // a round chamfer: the hole's bottom, else the cut through
  const bore =
    edge?.kind === 'profile'
      ? edge.depth.mapOr<number | undefined>(undefined, (d) => d.canonical)
      : chamferHole(op, edge === undefined ? [] : [edge]).bore
  return { air: bore ?? through, corner: g.edgeDiameter / 2, ...slot }
}

const hasTabs = (p: Extract<Operation, { kind: 'profile' }>): boolean =>
  p.tabs.positions.mapOr(p.tabs.count.canonical > 0, (ps) => ps.length > 0)

const smallest = (xs: readonly number[]): number | undefined =>
  xs.length === 0 ? undefined : Math.min(...xs)
