/**
 * Independent checks of fitted curves (shape curves DF455/DF458): the two-sided sampled deviation
 * between an exact curve (any point function) and the lines and arcs it was fitted to, the tangent
 * kinks at joins, the smallest arc radius, and a numeric curvature profile. Test-only; extends
 * spike S5's oracle (import/svg/testing/oracle.ts) with curvature.
 */
import type { Vec2 } from '../../model'
import { elementClosest, elementPointAt } from '../measure'
import { arcRadius, arcSweep, type Element } from '../model'

/** `n` + 1 points of the curve at even parameters. */
export function sampleCurve(p: (t: number) => Vec2, n = 4000): Vec2[] {
  return Array.from({ length: n + 1 }, (_, k) => p(k / n))
}

function distToSeg(p: Vec2, a: Vec2, b: Vec2): number {
  const vx = b[0] - a[0]
  const vy = b[1] - a[1]
  const l2 = vx * vx + vy * vy
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / l2))
  return Math.hypot(p[0] - a[0] - t * vx, p[1] - a[1] - t * vy)
}

/**
 * Two-sided max distance (mm): every curve sample to the nearest element, every element sample
 * (64 per element) to the curve's polyline (dense enough that its chords are ≪ the tolerance).
 */
export function curveDeviation(curve: readonly Vec2[], elements: readonly Element[]): number {
  let worst = 0
  for (const q of curve) {
    let best = Infinity
    for (const e of elements) {
      const c = elementClosest(e, q)
      best = Math.min(best, Math.hypot(q[0] - c[0], q[1] - c[1]))
    }
    worst = Math.max(worst, best)
  }
  for (const e of elements)
    for (let k = 0; k <= 64; k++) {
      const q = elementPointAt(e, k / 64).point
      let best = Infinity
      for (let i = 0; i + 1 < curve.length; i++)
        best = Math.min(best, distToSeg(q, curve[i]!, curve[i + 1]!))
      worst = Math.max(worst, best)
    }
  return worst
}

/** Largest tangent turn (rad) where one element ends and the next starts; and position gaps. */
export function chainJoins(elements: readonly Element[]): { kink: number; gap: number } {
  let kink = 0
  let gap = 0
  for (let i = 0; i + 1 < elements.length; i++) {
    const a = elements[i]!
    const b = elements[i + 1]!
    const ta = elementPointAt(a, 1).tangent
    const tb = elementPointAt(b, 0).tangent
    kink = Math.max(
      kink,
      Math.abs(Math.atan2(ta[0] * tb[1] - ta[1] * tb[0], ta[0] * tb[0] + ta[1] * tb[1])),
    )
    gap = Math.max(gap, Math.hypot(a.b[0] - b.a[0], a.b[1] - b.a[1]))
  }
  return { kink, gap }
}

/** The smallest arc radius of a chain (Infinity without arcs) and the largest sweep (rad). */
export function arcStats(elements: readonly Element[]): { minRadius: number; maxSweep: number } {
  let minRadius = Infinity
  let maxSweep = 0
  for (const e of elements)
    if (e.kind === 'arc') {
      minRadius = Math.min(minRadius, arcRadius(e))
      maxSweep = Math.max(maxSweep, Math.abs(arcSweep(e)))
    }
  return { minRadius, maxSweep }
}

/** Signed curvature of the circle through three points (1/mm). */
export function curvature3(a: Vec2, b: Vec2, c: Vec2): number {
  const ab = Math.hypot(b[0] - a[0], b[1] - a[1])
  const bc = Math.hypot(c[0] - b[0], c[1] - b[1])
  const ca = Math.hypot(a[0] - c[0], a[1] - c[1])
  const cr = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
  return (2 * cr) / (ab * bc * ca)
}
