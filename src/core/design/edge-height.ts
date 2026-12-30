/**
 * The real height of a chamfered edge (hardening DF668): where the material's top meets the
 * edge's walls, read from the operations before the chamfer, not from the surface the edge
 * operation or the edge break was started from. Sampled along the chosen loops just inside the
 * material: the stock face (z = 0 in the chamfer's face frame) lowered by every earlier removal
 * of the same direction whose region holds the sample (a facing, whole or a region, flat or
 * sloped; a pocket's floor, flat or sloped; a blind inside profile's floor, a blind outside
 * profile's step). A sample inside a through cut, or in one as deep as the edge's own cut, has
 * no edge: it is left out. At a sharp corner the sample steps back into the material. Level within `EDGE_LEVEL_TOLERANCE`: one height; else the samples as an
 * `EdgeTop` the bevel follows.
 * Doc: docs/modes/edge-chamfers.md#edge-height-df668
 *
 * Pure, headless.
 */
import { elementLength, type Element, type Region } from '../geometry/2d/model'
import { elementPointAt } from '../geometry/2d/measure'
import { regionContains } from '../geometry/2d/measure'
import { EDGE_LEVEL_TOLERANCE, type EdgeTop } from '../geometry/edge-top'
import type { Direction } from '../geometry/face'
import {
  outlinesPart,
  type LoopChamferGeometry,
  type OperationGeometry,
  type Vec2,
} from '../geometry/model'
import { loopChamferEdgeLoops, shapeOutline } from '../geometry/outline'
import { slopeZ } from '../geometry/slope'

/** How far into the material beside the edge the height is read (mm). */
export const EDGE_HEIGHT_PROBE = 0.01

/** Largest distance between two samples along the edge (mm). */
export const EDGE_HEIGHT_STEP = 0.5

/** At a corner the material may be narrower than the probe: it is looked for this far back (mm). */
const EDGE_HEIGHT_BACK = [0.02, 0.05, 0.1, 0.2, 0.4]

/** At most this many samples per edge: a longer edge is sampled further apart. */
const MAX_SAMPLES = 4000

export type EdgeHeight =
  | { readonly kind: 'level'; readonly z: number }
  | { readonly kind: 'varying'; readonly top: EdgeTop; readonly min: number; readonly max: number }
  /** No sample has material beside it (every one in a through cut), or the edge is on a plane. */
  | { readonly kind: 'unknown' }

/** One earlier removal as seen from the chamfer's face: where, and the floor's z there. */
interface Floor {
  readonly contains: (p: Vec2) => boolean
  /** The floor's z at `p`; undefined: cut through (no material). */
  readonly z: (p: Vec2) => number | undefined
}

const directionOf = (o: OperationGeometry): Direction => o.direction ?? '+z'

/** The removals of `built` on the chamfer's face (same direction, no user plane), not `self`. */
function floorsOf(
  built: readonly OperationGeometry[],
  direction: Direction,
  self: string | undefined,
  outline: boolean,
): Floor[] {
  const out: Floor[] = []
  const region = (shape: Parameters<typeof shapeOutline>[0]): Region | undefined => {
    const o = shapeOutline(shape)
    return o.kind === 'region' ? o.region : undefined
  }
  for (const o of built) {
    if (o.id === self || o.plane !== undefined || directionOf(o) !== direction) continue
    // a stock outline is gone within a cut of a region (`stockEdgeLeft`): what is left of it lies
    // at the height of the whole facings
    if (outline && (o.kind !== 'facing' || o.region !== undefined)) continue
    if (o.kind === 'facing') {
      const r = o.region === undefined ? undefined : region(o.region)
      if (o.region !== undefined && r === undefined) continue
      const slope = o.slope
      out.push({
        contains: (p) => r === undefined || regionContains(r, p),
        z: (p) => (slope === undefined ? -o.depth : slopeZ(slope, p)),
      })
      continue
    }
    if (o.kind === 'pocket') {
      if (o.roughing === true) continue
      const r = region(o.shape)
      if (r === undefined) continue
      const slope = o.slope
      out.push({
        contains: (p) => regionContains(r, p),
        z: (p) =>
          o.through === true ? undefined : slope === undefined ? o.onZ - o.depth : slopeZ(slope, p),
      })
      continue
    }
    if (o.kind === 'profile' && o.roughing !== true && o.side !== 'on') {
      const r = region(o.shape)
      if (r === undefined) continue
      // an onion skin is no floor of the part either
      const depth = outlinesPart(o) ? undefined : o.depth
      // a through outside profile leaves its offcut standing beside the part: no floor there
      if (o.side === 'outside' && depth === undefined) continue
      out.push({
        contains: (p) => regionContains(r, p) === (o.side === 'inside'),
        z: () => (depth === undefined ? undefined : -depth),
      })
    }
  }
  return out
}

/** The floor of the edge's own blind cut at a point; −∞ when it goes through or is not known. */
function ownFloor(built: readonly OperationGeometry[], edgeOf: string): (p: Vec2) => number {
  const o = built.find((x) => x.id === edgeOf)
  if (o?.kind === 'pocket' && o.through !== true) {
    const slope = o.slope
    return (p) => (slope === undefined ? o.onZ - o.depth : slopeZ(slope, p))
  }
  const depth = o?.kind === 'profile' && !outlinesPart(o) ? o.depth : undefined
  return () => (depth === undefined ? -Infinity : -depth)
}

/**
 * The material's top just inside the material at `p`: the stock face lowered by every floor
 * holding it; undefined when a through cut holds it, or (DF709) a cut as deep as the edge's own
 * (`own`): no edge is left there. `material`: where to ask which floors hold it (at a corner).
 */
function topAt(
  floors: readonly Floor[],
  own: (p: Vec2) => number,
  p: Vec2,
  material: Vec2,
): number | undefined {
  let z = 0
  for (const f of floors) {
    if (!f.contains(material)) continue
    const fz = f.z(p)
    if (fz === undefined || fz <= own(p) + EDGE_LEVEL_TOLERANCE) return undefined
    z = Math.min(z, fz)
  }
  // DF1196: before the line where a sloped floor runs out there is no wall, so no edge
  return own(p) > EDGE_LEVEL_TOLERANCE ? undefined : z
}

/** Whether a place is on the air side of the edge's own outline; undefined: it has no region. */
function airOf(edge: LoopChamferGeometry['edge']): ((p: Vec2) => boolean) | undefined {
  if (edge.stock !== undefined) return undefined
  const o = shapeOutline(edge.shape)
  if (o.kind !== 'region') return undefined
  if (edge.side === 'inside') return (p) => regionContains(o.region, p)
  const part: Region = { pieces: o.region.pieces.map(({ outer }) => ({ outer, holes: [] })) }
  return (p) => !regionContains(part, p)
}

const round4 = (x: number): number => Math.round(x * 1e4) / 1e4

/**
 * DF1670: a place in the material beside share `t` of `e`. Beside the end of an element that is
 * `probe`, unless the material's corner is square or sharper: the probe then lies in the edge's own
 * opening, where a roughing cut on the same outline would be taken for the edge's height.
 */
function inMaterial(
  e: Element,
  t: number,
  probe: Vec2,
  air: ((p: Vec2) => boolean) | undefined,
): Vec2 {
  if (air === undefined || (t !== 0 && t !== 1)) return probe
  const past = t === 0 ? -1 : 1
  const { tangent } = elementPointAt(e, t)
  const beyond = past * 1e-4
  if (!air([probe[0] + tangent[0] * beyond, probe[1] + tangent[1] * beyond])) return probe
  const length = elementLength(e)
  for (const back of EDGE_HEIGHT_BACK) {
    if (back >= length / 2) break
    const { point, tangent: d } = elementPointAt(e, t === 0 ? back / length : 1 - back / length)
    const p: Vec2 = [point[0] + d[1] * EDGE_HEIGHT_PROBE, point[1] - d[0] * EDGE_HEIGHT_PROBE]
    if (!air(p)) return p
  }
  return probe
}

/**
 * The height of chamfer `op`'s edge (its chosen loops, EB3d its chosen sides) in its face frame,
 * from the earlier operations `built` (geometry inputs, design order) of its direction.
 * `edgeOf` is left out (its own cut lies on the air side). A stock outline's height (EB3b) reads
 * whole facings only: any cut of a region crossing the outline takes the edge off there
 * (stock-edge.ts), and the tool must not follow that cut's floor (DF709).
 */
export function edgeHeight(
  op: Pick<LoopChamferGeometry, 'edge' | 'edgeOf'> & {
    readonly direction?: Direction
    readonly plane?: unknown
  },
  built: readonly OperationGeometry[],
): EdgeHeight {
  if (op.plane !== undefined) return { kind: 'unknown' }
  const floors = floorsOf(built, op.direction ?? '+z', op.edgeOf, op.edge.stock !== undefined)
  const own = ownFloor(built, op.edgeOf)
  const loops = loopChamferEdgeLoops(op).filter((l) => l.chosen)
  const air = airOf(op.edge)
  const total = loops.reduce(
    (s, l) => s + l.loop.elements.reduce((t, e) => t + elementLength(e), 0),
    0,
  )
  const step = Math.max(EDGE_HEIGHT_STEP, total / MAX_SAMPLES)
  const chains: [number, number, number][][] = []
  let lo = Infinity
  let hi = -Infinity
  for (const l of loops) {
    let chain: [number, number, number][] = []
    const flush = () => {
      if (chain.length > 0) chains.push(chain)
      chain = []
    }
    l.loop.elements.forEach((e, k) => {
      // EB3d: the chosen sides only
      if (l.elements !== undefined && l.elements[k] !== true) return flush()
      const n = Math.max(1, Math.ceil(elementLength(e) / step))
      for (let i = 0; i <= n; i++) {
        // the start of every element but the chain's first is its predecessor's end
        if (i === 0 && chain.length > 0) continue
        const { point, tangent } = elementPointAt(e, i / n)
        // the air is on the loop's left: the material on its right
        const probe: Vec2 = [
          point[0] + tangent[1] * EDGE_HEIGHT_PROBE,
          point[1] - tangent[0] * EDGE_HEIGHT_PROBE,
        ]
        const z = topAt(floors, own, probe, inMaterial(e, i / n, probe, air))
        if (z === undefined) {
          flush()
          continue
        }
        lo = Math.min(lo, z)
        hi = Math.max(hi, z)
        chain.push([round4(point[0]), round4(point[1]), round4(z)])
      }
    })
    flush()
  }
  if (chains.length === 0) return { kind: 'unknown' }
  if (hi - lo <= EDGE_LEVEL_TOLERANCE) return { kind: 'level', z: round4(hi) }
  return { kind: 'varying', top: { chains }, min: round4(lo), max: round4(hi) }
}
