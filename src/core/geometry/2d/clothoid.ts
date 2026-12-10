/**
 * Smooth corners (shape curves DF458): a curvature-continuous blend of a corner — line →
 * clothoid transition (curvature 0 → 1/r) → middle arc of radius r → mirrored transition → line —
 * resolved to exact lines and arcs by the biarc fitter (fit.ts) within the chord tolerance; the
 * middle arc stays exact. Smoothing s ∈ [0, 1]: each transition turns β = s·θ/2 of the corner's
 * deflection θ over the length 2rβ; s = 0 is the circular fillet. The construction scales with r.
 * Doc: docs/modes/shape-curves.md#2-smooth-corners
 */
import type { Vec2 } from '../model'
import type { Curve, Pt } from './curves'
import { fitCurve } from './fit'
import { fittedElements } from './bezier'
import { arc, POSITION_EPSILON, type ArcElement, type Element } from './model'

/** Sweeps from this one up (degrees) have no smooth form (`smoothSweep`, shape-curves.md SCQ10). */
export const SMOOTH_SWEEP_MAX_DEG = 179

/**
 * The normalised Fresnel integrals `X(φ) = ∫₀¹ cos(φ v²) dv`, `Y(φ) = ∫₀¹ sin(φ v²) dv` by their
 * power series (|φ| ≤ π/2 here; terms until they vanish, at most 40).
 */
export function fresnel(phi: number): { x: number; y: number } {
  // cos: Σ (−1)ⁿ φ²ⁿ / ((2n)! (4n + 1)); sin: Σ (−1)ⁿ φ²ⁿ⁺¹ / ((2n + 1)! (4n + 3))
  let x = 0
  let y = 0
  let term = 1 // φ^k / k!
  for (let k = 0; k < 80; k++) {
    if (k > 0) term *= phi / k
    const n = k >> 1
    const sign = n % 2 === 0 ? 1 : -1
    const v = (sign * term) / (2 * k + 1)
    if (k % 2 === 0) x += v
    else y += v
    if (k > 4 && Math.abs(term) < 1e-18) break
  }
  return { x, y }
}

/** The unit-radius construction of a corner: deflection θ (rad, 0 < θ < π), smoothing s. */
interface Unit {
  /** Turn of each transition (rad). */
  readonly beta: number
  /** Length of each transition. */
  readonly L: number
  /** End of the first transition, from the start of the blend along the incoming edge. */
  readonly x1: number
  readonly y1: number
  /** The middle arc's centre in the same frame. */
  readonly xc: number
  readonly yc: number
  /** Extent: the corner to where the blend leaves each edge. */
  readonly p: number
}

function unitCorner(theta: number, s: number): Unit {
  const beta = (s * theta) / 2
  const L = 2 * beta
  const f = fresnel(beta)
  const x1 = L * f.x
  const y1 = L * f.y
  const xc = x1 - Math.sin(beta)
  const yc = y1 + Math.cos(beta)
  // the centre lies on the corner's inner bisector
  return { beta, L, x1, y1, xc, yc, p: xc + yc * Math.tan(theta / 2) }
}

/**
 * The extent of a smooth corner: the distance from the corner to where the blend leaves each
 * edge, for deflection `theta` (rad, 0 < θ < π), smoothing `s` ∈ [0, 1] and middle radius `r`.
 * `r · tan(θ/2)` at s = 0 (the circular fillet); grows with s (a 90° corner: r, ≈ 1.42 r at 0.5,
 * ≈ 1.87 r at 1). The editor's echo and the room rule use it.
 */
export function smoothCornerExtent(theta: number, s: number, r = 1): number {
  return r * unitCorner(theta, s).p
}

/**
 * The middle radius of a smoothed arc: an arc keeps its ends and end tangents, so its extent is
 * fixed and the radius shrinks with s (`R · p̂(0) / p̂(s)`, the inspector's "min R"). `extent` is
 * the arc's own `R · tan(θ/2)`.
 */
export function smoothArcRadius(theta: number, s: number, extent: number): number {
  return extent / unitCorner(theta, s).p
}

/**
 * The largest smoothing ≤ `s` whose extent at radius `r` stays within `maxExtent` (the room the
 * edges leave; shape-curves.md § Too little room): `s` itself when it fits, 0 when not even the
 * circular fillet's extent fits (the radius check is the fillet's own). Bisection on the
 * monotone extent, to 1e-9.
 */
export function largestSmoothing(theta: number, r: number, s: number, maxExtent: number): number {
  if (s <= 0) return 0
  const fits = (x: number) => r * unitCorner(theta, x).p <= maxExtent * (1 + 1e-12)
  if (fits(s)) return s
  if (!fits(0)) return 0
  let lo = 0
  let hi = s
  while (hi - lo > 1e-9) {
    const m = (lo + hi) / 2
    if (fits(m)) lo = m
    else hi = m
  }
  return lo
}

/** The pieces of a smooth corner as exact curves (tests' oracle, editor previews). */
export interface SmoothCornerParts {
  /** Where the blend leaves the incoming edge and joins the outgoing one. */
  readonly start: Vec2
  readonly end: Vec2
  /** The two clothoid transitions (kind `spiral`), in the direction of travel. */
  readonly transitions: readonly [Curve, Curve]
  /** The middle arc (absent at s = 1: the transitions meet). */
  readonly middle?: ArcElement
  /** Middle radius and extent (mm). */
  readonly radius: number
  readonly extent: number
}

const add = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]]
const mul = (a: Vec2, k: number): Vec2 => [a[0] * k, a[1] * k]

/**
 * A smooth corner at `v` from the incoming direction `uIn` to the outgoing `uOut` (unit vectors;
 * the deflection between them 0 < θ < π), middle radius `r`, smoothing `s` ∈ (0, 1]. The blend
 * starts at `v − p·uIn` and ends at `v + p·uOut` (p the extent).
 */
export function smoothCornerParts(
  v: Vec2,
  uIn: Vec2,
  uOut: Vec2,
  r: number,
  s: number,
): SmoothCornerParts {
  const cr = uIn[0] * uOut[1] - uIn[1] * uOut[0]
  const theta = Math.atan2(Math.abs(cr), uIn[0] * uOut[0] + uIn[1] * uOut[1])
  const side = cr >= 0 ? 1 : -1
  const u = unitCorner(theta, s)
  const p = r * u.p
  const L = r * u.L
  const nIn: Vec2 = [-uIn[1] * side, uIn[0] * side]
  const nOut: Vec2 = [-uOut[1] * side, uOut[0] * side]
  const a = add(v, mul(uIn, -p))
  const b = add(v, mul(uOut, p))
  const back: Vec2 = [-uOut[0], -uOut[1]]
  /** A transition from `o` along `x` bending to `y`, as a curve of l from 0 (`o`) to L. */
  const frame = (o: Vec2, x: Vec2, y: Vec2, reversed: boolean): Curve => {
    // l(t): forward from o, or backward (from the middle arc to o)
    const lOf = (t: number) => (reversed ? L * (1 - t) : L * t)
    const dl = reversed ? -L : L
    const at = (l: number): Pt => {
      if (l <= 0) return { x: o[0], y: o[1] }
      const f = fresnel((l * l) / (2 * r * L))
      const lx = l * f.x
      const ly = l * f.y
      return { x: o[0] + x[0] * lx + y[0] * ly, y: o[1] + x[1] * lx + y[1] * ly }
    }
    const dir = (l: number): Pt => {
      const phi = L > 0 ? (l * l) / (2 * r * L) : 0
      const c = Math.cos(phi)
      const sn = Math.sin(phi)
      return { x: x[0] * c + y[0] * sn, y: x[1] * c + y[1] * sn }
    }
    return {
      kind: 'spiral',
      scale: L || 1,
      cusps: [],
      breaks: [],
      p: (t) => at(lOf(t)),
      d: (t) => {
        const q = dir(lOf(t))
        return { x: q.x * dl, y: q.y * dl }
      },
      dd: (t) => {
        const l = lOf(t)
        const phi = L > 0 ? (l * l) / (2 * r * L) : 0
        const k = L > 0 ? l / (r * L) : 0 // curvature at l
        const c = Math.cos(phi)
        const sn = Math.sin(phi)
        // d²/dl² of the point: κ · normal; (dl/dt)² = L²
        return {
          x: (-x[0] * sn + y[0] * c) * k * dl * dl,
          y: (-x[1] * sn + y[1] * c) * k * dl * dl,
        }
      },
    }
  }
  const t1 = frame(a, uIn, nIn, false)
  const t2 = frame(b, back, nOut, true)
  const e1 = t1.p(1)
  const e2 = t2.p(0)
  const centre: Vec2 = [
    a[0] + uIn[0] * r * u.xc + nIn[0] * r * u.yc,
    a[1] + uIn[1] * r * u.xc + nIn[1] * r * u.yc,
  ]
  const sweep = theta - 2 * u.beta
  const middle =
    sweep * r > POSITION_EPSILON * 1e-2
      ? arc([e1.x, e1.y], [e2.x, e2.y], centre, side > 0)
      : undefined
  return {
    start: a,
    end: b,
    transitions: [t1, t2],
    ...(middle ? { middle } : {}),
    radius: r,
    extent: p,
  }
}

/**
 * A smooth corner as exact lines and arcs (see `smoothCornerParts`): each transition fitted
 * within the chord tolerance, the middle arc exact, joined exactly, from `start` to `end` (or the
 * given `ends`, which must agree with the construction to rounding).
 * Every fitted arc's radius is ≥ r (biarcs on a monotone-curvature spiral, Meek–Walton; the tests
 * hold it to 1 µm), so the smallest inside radius stays r.
 */
export function smoothCornerElements(
  v: Vec2,
  uIn: Vec2,
  uOut: Vec2,
  r: number,
  s: number,
  ends?: { readonly start: Vec2; readonly end: Vec2 },
): { elements: Element[]; start: Vec2; end: Vec2; extent: number } {
  const parts = smoothCornerParts(v, uIn, uOut, r, s)
  const [t1, t2] = parts.transitions
  // a smoothed arc keeps its own end points exactly (they agree with the construction to rounding)
  const start = ends?.start ?? parts.start
  const end = ends?.end ?? parts.end
  const m1: Vec2 = parts.middle?.a ?? [t1.p(1).x, t1.p(1).y]
  const m2: Vec2 = parts.middle?.b ?? m1
  const first = fittedElements(fitCurve(t1), start, m1)
  const last = fittedElements(fitCurve(t2), m2, end)
  const elements = [...first, ...(parts.middle ? [parts.middle] : []), ...last]
  return { elements, start, end, extent: parts.extent }
}
