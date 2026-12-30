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
import { regionArea, regionLoops, type Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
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
import type { TabLift } from '../geometry/through-depth'
import { minOf } from '../../shared/long-arrays'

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
  port?: Region2dPort,
  /** DF953: the tabs' lifts by profile (`planTabLifts`): the air ends at their tops. */
  lifts: ReadonlyMap<string, TabLift> = new Map(),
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
    const room = tipRoom(g, op, edge, materialBelow(table, op.on, stock), port, lifts)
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
  port: Region2dPort | undefined,
  lifts: ReadonlyMap<string, TabLift>,
): TipRoom | undefined {
  // a through cut's air ends at its tabs' tops (or its onion skin) and at the through limit
  const held =
    edge?.kind === 'profile' && edge.depth.isNone()
      ? edge.skin !== undefined
        ? edge.skin.thickness.canonical + (lifts.get(edge.id)?.lift ?? 0)
        : hasTabs(edge)
          ? edge.tabs.thickness.canonical + (lifts.get(edge.id)?.lift ?? 0)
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
    // an inside edge's air may narrow (a slot-like pocket, a gap to an island): the cone's far
    // side must still fit across it; not known without the 2D port: no room
    const inside = e.stock === undefined && e.side === 'inside'
    const narrow = !inside
      ? undefined
      : port === undefined
        ? 0
        : openingRadius(port, loopChamferRegion(g))
    return {
      air,
      // an onion skin is no finished floor: it goes with the offcut
      ...(e.depth !== undefined && held === 0 ? { floor: true as const } : {}),
      ...(corner === undefined ? {} : { corner }),
      ...(narrow === undefined ? {} : { narrow }),
      ...(narrow !== undefined && e.loops !== undefined ? { facing: true as const } : {}),
      ...slot,
      ...(bottom ? { tabs: true as const } : {}),
    }
  }
  // a round chamfer: the hole's bottom, else the cut through
  const bore =
    edge?.kind === 'profile'
      ? edge.depth.mapOr<number | undefined>(undefined, (d) => d.canonical)
      : chamferHole(op, edge === undefined ? [] : [edge]).bore
  return {
    air: bore ?? through,
    ...(bore === undefined ? {} : { floor: true as const }),
    corner: g.edgeDiameter / 2,
    ...slot,
  }
}

const hasTabs = (p: Extract<Operation, { kind: 'profile' }>): boolean =>
  p.tabs.positions.mapOr(p.tabs.count.canonical > 0, (ps) => ps.length > 0)

const smallest = (xs: readonly number[]): number | undefined =>
  xs.length === 0 ? undefined : minOf(xs)

/** Beyond this the opening radius does not matter to a V-bit's tip offset (mm). */
const OPENING_MAX = 10

/**
 * The largest radius `r` (to 0.001 mm, at most `OPENING_MAX`) whose opening of `air` (shrunk by r,
 * grown back by r) loses none of it: half the narrowest width across, or the smallest corner the
 * air turns round. 0 when the port fails.
 */
export function openingRadius(port: Region2dPort, air: Region): number {
  const area = regionArea(air)
  if (!(area > 0)) return 0
  const tol = 1e-4 * area + 1e-4
  const keeps = (r: number): boolean =>
    port
      .offset(air, r)
      .andThen((inner) => port.offset(inner, -r))
      .mapOr(false, (opened) => area - regionArea(opened) <= tol)
  if (keeps(OPENING_MAX)) return OPENING_MAX
  let lo = 0
  let hi = OPENING_MAX
  while (hi - lo > 1e-3) {
    const mid = (lo + hi) / 2
    if (keeps(mid)) lo = mid
    else hi = mid
  }
  return lo
}
