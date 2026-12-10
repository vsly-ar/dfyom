/**
 * Cubic Bézier segments of shape paths (shape curves DF455): evaluation for the editor (point,
 * unit tangent, end tangents), the validity predicates of the shape invariants, and the fit to
 * exact lines and arcs within the chord tolerance (biarcs, fit.ts), memoised per segment.
 * Doc: docs/modes/shape-curves.md#1-bézier-segment
 */
import type { Vec2 } from '../model'
import { cubicCurve, type Curve, type Pt } from './curves'
import { arcGeom, elemLength, fitCurve, type BElem, type FitResult } from './fit'
import { arc, line, MIN_ELEMENT_LENGTH, POSITION_EPSILON, type Element } from './model'

/** A cubic from `p0` via the control points `c1`, `c2` to `p3` (mm, one frame). */
export interface Cubic {
  readonly p0: Vec2
  readonly c1: Vec2
  readonly c2: Vec2
  readonly p3: Vec2
}

const pt = (v: Vec2): Pt => ({ x: v[0], y: v[1] })
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]]
const len = (v: Vec2): number => Math.hypot(v[0], v[1])
const unit = (v: Vec2): Vec2 => {
  const l = len(v)
  return l > 0 ? [v[0] / l, v[1] / l] : [0, 0]
}

/** The point at parameter `t` ∈ [0, 1] (de Casteljau weights). */
export function bezierPoint(b: Cubic, t: number): Vec2 {
  const s = 1 - t
  const w0 = s * s * s
  const w1 = 3 * s * s * t
  const w2 = 3 * s * t * t
  const w3 = t * t * t
  return [
    w0 * b.p0[0] + w1 * b.c1[0] + w2 * b.c2[0] + w3 * b.p3[0],
    w0 * b.p0[1] + w1 * b.c1[1] + w2 * b.c2[1] + w3 * b.p3[1],
  ]
}

/** The first derivative at `t` (mm per unit parameter). */
export function bezierDerivative(b: Cubic, t: number): Vec2 {
  const s = 1 - t
  const a = sub(b.c1, b.p0)
  const m = sub(b.c2, b.c1)
  const c = sub(b.p3, b.c2)
  return [
    3 * (s * s * a[0] + 2 * s * t * m[0] + t * t * c[0]),
    3 * (s * s * a[1] + 2 * s * t * m[1] + t * t * c[1]),
  ]
}

/**
 * The unit tangent in the direction of travel at `t`; where the derivative vanishes (a control
 * point on its end point, a cusp) the limit direction (`side` +1 looking forward, −1 backward).
 * [0, 0] only for a cubic with all four points equal.
 */
export function bezierTangent(b: Cubic, t: number, side: 1 | -1 = 1): Vec2 {
  const c = curveOf(b)
  const p = tangentOf(c, t, side)
  return [p.x, p.y]
}

/**
 * The analytic end tangents (unit): at the start `c1 − p0` (or `c2 − p0`, `p3 − p0` when a
 * control point coincides with it), at the end `p3 − c2` likewise. A path's `tangentArc` after a
 * `bezier` is tangent to `end`, a smooth vertex has `end` of one and `start` of the next collinear.
 */
export function bezierEndTangents(b: Cubic): { start: Vec2; end: Vec2 } {
  const first = (vs: Vec2[]): Vec2 =>
    unit(vs.find((v) => len(v) > POSITION_EPSILON * 1e-3) ?? [0, 0])
  return {
    start: first([sub(b.c1, b.p0), sub(b.c2, b.p0), sub(b.p3, b.p0)]),
    end: first([sub(b.p3, b.c2), sub(b.p3, b.c1), sub(b.p3, b.p0)]),
  }
}

/** Length of the control polygon `p0 → c1 → c2 → p3` (≥ the curve's length). */
export function controlPolygonLength(b: Cubic): number {
  return len(sub(b.c1, b.p0)) + len(sub(b.c2, b.c1)) + len(sub(b.p3, b.c2))
}

/**
 * Whether the cubic has no area and no direction (invariant `bezierDegenerate`): all four points
 * on one line (within `POSITION_EPSILON`) **and** the curve runs back over itself along it. A
 * straight cubic that never turns back is valid (it resolves to one line).
 */
export function bezierDegenerate(b: Cubic): boolean {
  const pts = [b.p0, b.c1, b.c2, b.p3]
  // the line through p0 and the point farthest from it
  let far = b.p0
  for (const p of pts) if (len(sub(p, b.p0)) > len(sub(far, b.p0))) far = p
  const d = sub(far, b.p0)
  const l = len(d)
  if (l === 0) return true
  const u: Vec2 = [d[0] / l, d[1] / l]
  for (const p of pts) {
    const v = sub(p, b.p0)
    if (Math.abs(v[0] * u[1] - v[1] * u[0]) > POSITION_EPSILON) return false
  }
  // collinear: x(t) along u must be monotone in the direction p0 → p3
  const x = pts.map((p) => (p[0] - b.p0[0]) * u[0] + (p[1] - b.p0[1]) * u[1])
  const dir = x[3]! - x[0]!
  if (Math.abs(dir) <= POSITION_EPSILON) return true // ends together: a line out and back
  const sgn = Math.sign(dir)
  // x'(t)/3 = (1−t)² a + 2(1−t)t m + t² c, a quadratic; its minimum over [0, 1] (times sgn)
  const a = (x[1]! - x[0]!) * sgn
  const m = (x[2]! - x[1]!) * sgn
  const c = (x[3]! - x[2]!) * sgn
  const at = (t: number) => (1 - t) * (1 - t) * a + 2 * (1 - t) * t * m + t * t * c
  const A = a - 2 * m + c
  const cand = [0, 1]
  if (Math.abs(A) > 1e-15) {
    const tv = (a - m) / A
    if (tv > 0 && tv < 1) cand.push(tv)
  }
  // turning back by more than the position tolerance (a derivative below 0 along the way)
  return Math.min(...cand.map(at)) < -POSITION_EPSILON
}

// ── fitting ──────────────────────────────────────────────────────────────────────────────────

function curveOf(b: Cubic): Curve {
  return cubicCurve(pt(b.p0), pt(b.c1), pt(b.c2), pt(b.p3))
}

function tangentOf(c: Curve, t: number, side: 1 | -1): Pt {
  const d = c.d(t)
  const l = Math.hypot(d.x, d.y)
  if (l > 1e-9 * c.scale) return { x: d.x / l, y: d.y / l }
  const dd = c.dd(t)
  const l2 = Math.hypot(dd.x, dd.y)
  if (l2 > 1e-9 * c.scale) return { x: (dd.x / l2) * side, y: (dd.y / l2) * side }
  const h = 1e-4 * side
  const q = c.d(Math.min(1, Math.max(0, t + h)))
  const lq = Math.hypot(q.x, q.y)
  if (lq > 0) return { x: q.x / lq, y: q.y / lq }
  const e = c.p(1)
  const s = c.p(0)
  const le = Math.hypot(e.x - s.x, e.y - s.y)
  return le > 0 ? { x: (e.x - s.x) / le, y: (e.y - s.y) / le } : { x: 0, y: 0 }
}

/** A fit as 2D model elements, with the fitter's error estimate. */
export interface FittedCurve {
  /** Lines and arcs (≤ 180°) from exactly `start` to exactly `end`, none shorter than `MIN_ELEMENT_LENGTH`. */
  readonly elements: readonly Element[]
  /** Largest in-fit error estimate of an accepted piece (mm, ≤ the chord tolerance). */
  readonly maxError: number
}

/**
 * Elements shorter than `MIN_ELEMENT_LENGTH` (micro corners at near-cusps, a sliver of a fit)
 * merged into their neighbours, the shared point moved to their middle; the run's first and last
 * points stay. As the importers' clean-up (import/common/chain.ts).
 */
function mergeTiny(elems: BElem[]): BElem[] {
  if (elems.length <= 1) return elems
  const out: BElem[] = []
  let pendingA: Pt | undefined
  for (const e0 of elems) {
    const e = pendingA === undefined ? e0 : { ...e0, a: pendingA }
    pendingA = undefined
    if (elemLength(e) >= MIN_ELEMENT_LENGTH) {
      out.push(e)
      continue
    }
    if (out.length === 0) {
      pendingA = e.a // the start stays
      continue
    }
    const m = { x: (e.a.x + e.b.x) / 2, y: (e.a.y + e.b.y) / 2 }
    out[out.length - 1] = { ...out[out.length - 1]!, b: m }
    pendingA = m
  }
  const last = elems[elems.length - 1]!
  if (out.length === 0) return [{ a: elems[0]!.a, b: last.b, bulge: 0 }]
  // a trailing short element: the run's end stays
  out[out.length - 1] = { ...out[out.length - 1]!, b: last.b }
  return out
}

/**
 * The elements of a fitted curve from exactly `start` to exactly `end` (the fitter's first and
 * last points are the curve's own, up to rounding): bulges to centres, joins shared exactly.
 */
export function fittedElements(r: FitResult, start: Vec2, end: Vec2): Element[] {
  const elems = r.elems.length === 0 ? [{ a: pt(start), b: pt(end), bulge: 0 }] : [...r.elems]
  elems[0] = { ...elems[0]!, a: pt(start) }
  elems[elems.length - 1] = { ...elems[elems.length - 1]!, b: pt(end) }
  const merged = mergeTiny(elems)
  const pts: Vec2[] = merged.map((e) => [e.a.x, e.a.y])
  pts[0] = start
  pts.push(end)
  return merged.map((e, i) => {
    const a = pts[i]!
    const b = pts[i + 1]!
    const g = arcGeom(e)
    return g === undefined ? line(a, b) : arc(a, b, [g.c.x, g.c.y], e.bulge > 0)
  })
}

/** Fits kept per segment (the four points), so editing one curve of a long path refits one. */
const FIT_MEMO_SIZE = 4096
const memo = new Map<string, FittedCurve>()

/**
 * The cubic as lines and arcs within the chord tolerance (0.01 mm): split at cusps (corners
 * kept) and inflections, biarcs subdivided until the estimate holds (fit.ts), arcs over 180°
 * split, tiny pieces merged. Starts exactly at `p0`, ends exactly at `p3`. Memoised by the eight
 * numbers (least recently used, `FIT_MEMO_SIZE` entries); the result is frozen, never mutate it.
 */
export function fitBezier(b: Cubic): FittedCurve {
  const key = `${b.p0[0]},${b.p0[1]},${b.c1[0]},${b.c1[1]},${b.c2[0]},${b.c2[1]},${b.p3[0]},${b.p3[1]}`
  const hit = memo.get(key)
  if (hit !== undefined) {
    memo.delete(key)
    memo.set(key, hit)
    return hit
  }
  const r = fitCurve(curveOf(b))
  const out: FittedCurve = Object.freeze({
    elements: Object.freeze(fittedElements(r, b.p0, b.p3)),
    maxError: r.maxError,
  })
  memo.set(key, out)
  if (memo.size > FIT_MEMO_SIZE) memo.delete(memo.keys().next().value as string)
  return out
}
