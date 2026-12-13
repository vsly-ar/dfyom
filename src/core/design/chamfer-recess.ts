/**
 * The recess a chamfer stands in (hardening DF429): a recessed countersink's counterbore, or any
 * round pocket whose floor carries the chamfered hole. Read by the geometry input (fit, DFM,
 * generators) and the plan's depths and checks, so both see the same wall.
 * Only a circle pocket around a round edge and a rectangle pocket about a rectangle edge's centre
 * (a slotted hole's recess) are read; another pocket gives undefined (not checked).
 * Doc: docs/modes/hole-slots-and-round-corners.md#keeping-the-cone-off-the-recess-wall-df429
 */
import type { ChamferRecess } from '../geometry/chamfer-recess'
import { oppositeDirection } from '../geometry/face'
import { PLANE_ID_PATTERN } from '../geometry/plane'
import { DEFAULT_BREAKTHROUGH } from '../geometry/tool-fit'
import { shapeCentre } from './anchor'
import { circularEdgeDiameter, type Operation, type Shape } from './operation'
import type { SurfaceTable } from './surfaces'

const FLOOR = '.floor'
/** Centres and rotations count as equal within this (mm, degrees). */
const SAME = 1e-6

/**
 * The recess of `op` among `ops` (all its part's operations, `table` their surfaces); undefined
 * without one.
 */
export function chamferRecess(
  op: Extract<Operation, { kind: 'chamfer' }>,
  ops: readonly Operation[],
  table: SurfaceTable,
): ChamferRecess | undefined {
  // a fillet's rings and a stepped chamfer's terraces are not a chamfer mill's cone
  if (op.radius !== undefined || op.stepdown.isSome() || !op.on.endsWith(FLOOR)) return undefined
  const pocket = ops.find((o) => o.id === op.on.slice(0, -FLOOR.length))
  const edge = ops.find((o) => o.id === op.edgeOf)
  if (pocket?.kind !== 'pocket' || edge === undefined || edge.on !== op.on) return undefined
  const around = wallAround(pocket.shape, edge)
  if (around === undefined) return undefined
  // on a plane that is not faced the recess is cut through the stock above it: no known top
  const open =
    !PLANE_ID_PATTERN.test(pocket.on) || ops.some((o) => o.kind === 'facing' && o.on === pocket.on)
  // single sides or loops, and lifted corners, keep the ring where they expect it
  const whole = op.loops.isNone() && op.sides.isNone() && !op.cornerLift
  const bore =
    edge.kind === 'drilling'
      ? edge.bottom === 'through'
        ? undefined
        : edge.depth.mapOr<number | undefined>(undefined, (d) => d.canonical)
      : edge.kind === 'pocket' && edge.through !== true
        ? edge.depth.canonical
        : undefined
  const through =
    edge.kind === 'drilling' ? edge.bottom === 'through' : edge.kind === 'pocket' && edge.through
  const left = through === true ? materialLeft(edge, ops, table) : undefined
  return {
    clearance: around.clearance,
    ...(open ? { height: pocket.depth.canonical } : {}),
    // an inside profile leaves its core in the hole
    ...(whole && edge.kind !== 'profile' ? { room: around.room } : {}),
    ...(bore === undefined ? {} : { bore }),
    // one value for both unit systems (the inch default is 8 µm more): no reader can differ
    ...(left === undefined ? {} : { tipLimit: left + DEFAULT_BREAKTHROUGH.metric }),
  }
}

/**
 * The material below the face of a through `edge` (mm): the stock less the deepest facing of the
 * opposite face, whichever setup comes first (the board may already lie on the faced side); pockets
 * of that face do not count (the part does not lie in them). On a user plane the least material
 * below the plane under the hole.
 */
function materialLeft(
  edge: Operation,
  ops: readonly Operation[],
  table: SurfaceTable,
): number | undefined {
  const face = table.get(edge.on)
  const foot = footprint(edge)
  if (face.isNone() || foot === undefined) return undefined
  const e = face.unwrap()
  const below = e.faceZ.add(table.extentUnder(e, foot.center, foot.radius)).toNumber()
  if (e.plane !== undefined) return below
  const faced = ops
    .filter((o) => o.kind === 'facing' && o.region === undefined)
    .map((o) =>
      table
        .get(`${o.id}${FLOOR}`)
        .mapOr(0, (f) =>
          f.plane === undefined && f.direction === oppositeDirection(e.direction)
            ? -f.faceZ.toNumber()
            : 0,
        ),
    )
  return below - Math.max(0, ...faced)
}

/** A disc over the edge's hole, in its face frame. */
function footprint(
  edge: Operation,
): { readonly center: readonly [number, number]; readonly radius: number } | undefined {
  if (edge.kind === 'drilling')
    return {
      center: [edge.center[0].canonical, edge.center[1].canonical],
      radius: edge.diameter.canonical / 2,
    }
  if (edge.kind !== 'pocket') return undefined
  const s = edge.shape
  if (s.kind === 'circle') return { center: shapeCentre(s), radius: s.diameter.canonical / 2 }
  if (s.kind === 'rectangle')
    return {
      center: shapeCentre(s),
      radius: Math.hypot(s.length.canonical, s.width.canonical) / 2,
    }
  return undefined
}

/** The least distance from the edge out to the recess wall, and the edge's room (mm). */
function wallAround(
  recess: Shape,
  edge: Operation,
): { readonly clearance: number; readonly room: number } | undefined {
  const diameter = circularEdgeDiameter(edge)?.canonical
  if (diameter !== undefined && recess.kind === 'circle') {
    const at: readonly [number, number] | undefined =
      edge.kind === 'drilling'
        ? [edge.center[0].canonical, edge.center[1].canonical]
        : edge.kind === 'pocket' || edge.kind === 'profile'
          ? shapeCentre(edge.shape)
          : undefined
    if (at === undefined) return undefined
    const c = shapeCentre(recess)
    const off = Math.hypot(at[0] - c[0], at[1] - c[1])
    return { clearance: recess.diameter.canonical / 2 - off - diameter / 2, room: diameter / 2 }
  }
  if (edge.kind !== 'pocket' || edge.shape.kind !== 'rectangle' || recess.kind !== 'rectangle')
    return undefined
  const inner = edge.shape
  const [a, b] = [shapeCentre(inner), shapeCentre(recess)]
  const turn = (s: typeof inner) => s.rotation.mapOr(0, (r) => r.canonical)
  if (Math.hypot(a[0] - b[0], a[1] - b[1]) > SAME || Math.abs(turn(inner) - turn(recess)) > SAME)
    return undefined
  const dx = (recess.length.canonical - inner.length.canonical) / 2
  const dy = (recess.width.canonical - inner.width.canonical) / 2
  // corners: from the inner arc to the recess's, whose centre may lie farther in
  const dr = recess.cornerRadius.canonical - inner.cornerRadius.canonical
  const corner = dr - Math.hypot(Math.max(0, dr - dx), Math.max(0, dr - dy))
  return {
    clearance: dr > Math.min(dx, dy) ? Math.min(dx, dy, corner) : Math.min(dx, dy),
    room: inner.cornerRadius.canonical,
  }
}
