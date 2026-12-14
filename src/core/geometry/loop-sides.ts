/**
 * EB3d single sides of a cut loop (a pocket's rim, a profile's outline): where a bevel along
 * chosen elements of one loop ends. Pure, face frame (or local): each end lies at a vertex
 * between a chosen and an unchosen element, and its kind decides what the tool does there:
 * - `convex` (the material turns away, an outline's corner): run out straight past the corner
 *   into the air, so the bevel leaves through the end face (as a stock side's, EB3b);
 * - `concave` (the material turns in, a pocket rim's corner): stop where the ring meets the
 *   corner; the cone mitres into the neighbouring side within one width;
 * - `tangent` (the two elements meet smoothly, a rounded corner's arc): ramp out along the
 *   neighbour, rising `SIDE_RAMP` along per unit up to the face, so the bevel fades.
 * The toolpath (`edge-chamfer.ts`) and the removal solid (`chamfer-solids.ts`) read them; which
 * ring points belong to a chosen side is `nearChosenLoop` (outline.ts).
 * Doc: docs/plans/proposal-edge-finishes.md#implementation-eb3d
 */
import type { Element } from './2d/model'
import type { LoopChamferGeometry, Vec2 } from './model'
import { loopChamferEdgeLoops } from './outline'

/** How a run along chosen sides ends at an unchosen neighbour. */
export type SideEndKind = 'convex' | 'concave' | 'tangent'

/** One end of the chosen sides: the vertex, its kind and the run's direction out of it. */
export interface SideEnd {
  readonly v: Vec2
  readonly kind: SideEndKind
  /** How far the edge turns at `v` (rad). */
  readonly turn: number
  /** Unit tangent of the chosen element at `v`, pointing out of the chosen side. */
  readonly out: Vec2
  /** Unit normal of the chosen element at `v`, into the air. */
  readonly air: Vec2
  /** Where the sides not chosen go on: their loop, the first element, the way along the loop. */
  readonly next: { readonly loop: number; readonly element: number; readonly step: 1 | -1 }
}

/** Corners turning less than this are tangent (rad, 2°). */
export const SIDE_TANGENT_TURN = (2 * Math.PI) / 180

/** A ramp-out runs this far along the edge per unit it rises (a 1 in 4 fade). */
export const SIDE_RAMP = 4

/** The unit tangent of `e` at its end `end`, in its own direction. */
export function elementTangent(e: Element, end: 'a' | 'b'): Vec2 {
  if (e.kind === 'line') {
    const d: Vec2 = [e.b[0] - e.a[0], e.b[1] - e.a[1]]
    const l = Math.hypot(d[0], d[1])
    return l > 0 ? [d[0] / l, d[1] / l] : [1, 0]
  }
  const p = e[end]
  const n: Vec2 = [p[0] - e.centre[0], p[1] - e.centre[1]]
  const l = Math.hypot(n[0], n[1])
  const u: Vec2 = l > 0 ? [n[0] / l, n[1] / l] : [1, 0]
  return e.ccw ? [-u[1], u[0]] : [u[1], -u[0]]
}

/**
 * The ends of a loop chamfer's single sides (`edge.sides`): per vertex between a chosen and an
 * unchosen element of the chosen loop (the air on the loop's left), its kind by the turn there.
 * Empty without single sides, for a stale loop and for a loop chosen whole.
 */
export function loopSideEnds(op: Pick<LoopChamferGeometry, 'edge'>, local = false): SideEnd[] {
  const out: SideEnd[] = []
  for (const [k, { loop, elements: flags }] of loopChamferEdgeLoops(op, local).entries()) {
    if (flags === undefined) continue
    const els = loop.elements
    const n = els.length
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      if (flags[i] === flags[j]) continue
      const te = elementTangent(els[i]!, 'b')
      const tf = elementTangent(els[j]!, 'a')
      const turn = Math.atan2(te[0] * tf[1] - te[1] * tf[0], te[0] * tf[0] + te[1] * tf[1])
      // a left turn with the air on the left: the air is convex there, the material concave
      const kind: SideEndKind =
        Math.abs(turn) <= SIDE_TANGENT_TURN ? 'tangent' : turn > 0 ? 'concave' : 'convex'
      const t = flags[i] ? te : tf
      out.push({
        v: els[i]!.b,
        kind,
        turn: Math.abs(turn),
        out: flags[i] ? te : [-tf[0], -tf[1]],
        air: [-t[1], t[0]],
        next: flags[i] ? { loop: k, element: j, step: 1 } : { loop: k, element: i, step: -1 },
      })
    }
  }
  return out
}

/** The end nearest `p` (a run's first or last point lies beside its own vertex). */
export function nearestSideEnd(ends: readonly SideEnd[], p: Vec2): SideEnd | undefined {
  let best: SideEnd | undefined
  let d = Infinity
  for (const e of ends) {
    const x = Math.hypot(e.v[0] - p[0], e.v[1] - p[1])
    if (x < d) {
      d = x
      best = e
    }
  }
  return best
}
