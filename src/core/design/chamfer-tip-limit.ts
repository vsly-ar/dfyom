/**
 * How deep the tip of a chamfer mill may go in a through hole (hardening DF429, DF678): the
 * material left below the chamfer's face plus the default breakthrough, so it never reaches into
 * what lies under the board. Read by the geometry input (fit, DFM, generators) and the plan's entry,
 * depths and checks, so all see one limit.
 * Doc: docs/modes/plan-v0.4.md#depth-limit-in-a-through-hole-df678
 */
import { oppositeDirection } from '../geometry/face'
import { DEFAULT_BREAKTHROUGH } from '../geometry/tool-fit'
import { shapeCentre } from './anchor'
import { isBottomChamfer, type Operation } from './operation'
import type { SurfaceTable } from './surfaces'

/**
 * The limit of `op`'s tip below its face (mm); undefined when there is none to keep: a blind edge,
 * an edge that is no round or slotted through hole, a fillet or a stepped chamfer (no V-bit's tip).
 * `ops` are all the part's operations, `table` their surfaces.
 */
export function chamferTipLimit(
  op: Extract<Operation, { kind: 'chamfer' }>,
  ops: readonly Operation[],
  table: SurfaceTable,
): number | undefined {
  if (op.radius !== undefined || op.stepdown.isSome()) return undefined
  const edge = ops.find((o) => o.id === op.edgeOf)
  const hole = edge === undefined ? undefined : throughHole(edge, isBottomChamfer(op, edge, ops))
  const face = table.get(op.on)
  if (hole === undefined || face.isNone()) return undefined
  const e = face.unwrap()
  const below = e.faceZ.add(table.extentUnder(e, hole.center, hole.radius)).toNumber()
  // one value for both unit systems (the inch default is 8 µm more): no reader can differ
  return below - (e.plane === undefined ? facedBelow(ops, table, e.direction) : 0) + BREAKTHROUGH
}

const BREAKTHROUGH = DEFAULT_BREAKTHROUGH.metric

/**
 * The deepest whole-face facing of the face opposite `direction` (mm), whichever setup comes first
 * (the board may already lie on the faced side). Pockets of that face do not count: the part does
 * not lie in them.
 */
function facedBelow(
  ops: readonly Operation[],
  table: SurfaceTable,
  direction: Parameters<typeof oppositeDirection>[0],
): number {
  const opposite = oppositeDirection(direction)
  return ops.reduce(
    (deepest, o) =>
      o.kind !== 'facing' || o.region !== undefined
        ? deepest
        : table
            .get(`${o.id}.floor`)
            .mapOr(deepest, (f) =>
              f.plane === undefined && f.direction === opposite
                ? Math.max(deepest, -f.faceZ.toNumber())
                : deepest,
            ),
    0,
  )
}

/** A disc over a round or slotted through hole, in its face frame; undefined for another edge. */
function throughHole(
  edge: Operation,
  /** Seen from the far side a blind one is open too (DF1271). */
  far: boolean,
): { readonly center: readonly [number, number]; readonly radius: number } | undefined {
  if (edge.kind === 'drilling')
    return far || edge.bottom === 'through'
      ? {
          center: [edge.center[0].canonical, edge.center[1].canonical],
          radius: edge.diameter.canonical / 2,
        }
      : undefined
  const through =
    edge.kind === 'pocket'
      ? far || edge.through === true
      : edge.kind === 'profile' && edge.side === 'inside' && (far || edge.depth.isNone())
  if (!through || (edge.kind !== 'pocket' && edge.kind !== 'profile')) return undefined
  const s = edge.shape
  if (s.kind === 'circle') return { center: shapeCentre(s), radius: s.diameter.canonical / 2 }
  // a slotted hole's slot
  if (s.kind === 'rectangle' && edge.kind === 'pocket')
    return {
      center: shapeCentre(s),
      radius: Math.hypot(s.length.canonical, s.width.canonical) / 2,
    }
  return undefined
}
