/**
 * The area two loops have in common, measured without finding the loops of the overlap, so that it
 * can check a boolean of the 2D library (`checked-boolean.ts`, hardening DF1461).
 *
 * A loop is cut into curves y(x). A point is inside when the signs of the curves above it add up
 * to 1 (+1 for a curve that runs in −x on a counter-clockwise loop, −1 for one in +x). So the
 * overlap is the sum over all pairs of curves of sign · sign · ∫ min(y₁, y₂) dx over their common
 * stretch of x. Each term changes continuously with the coordinates: loops that run almost on each
 * other, where a boolean must decide what crosses what, are no special case here.
 * Doc: docs/architecture/shapes.md#booleans-of-loops-that-nearly-touch-df1461
 */
import type { Vec2 } from '../model'
import { arcRadius, arcSweep, chainBounds, signedArea, type Loop } from './model'

/** y(x) over [x0, x1]: a line, or the upper (`side` 1) or lower (−1) part of a circle. */
interface Curve {
  readonly x0: number
  readonly x1: number
  readonly sign: number
  readonly line?: { readonly y0: number; readonly slope: number }
  readonly arc?: { readonly c: Vec2; readonly r: number; readonly side: number }
}

/** The common area (mm²) of two simple closed loops, whatever their direction. */
export function overlapArea(a: Loop, b: Loop): number {
  const [ba, bb] = [chainBounds(a.elements), chainBounds(b.elements)]
  if (ba === undefined || bb === undefined) return 0
  const x0 = Math.max(ba.min[0], bb.min[0])
  const x1 = Math.min(ba.max[0], bb.max[0])
  if (x1 <= x0) return 0
  // from the middle of the common stretch and below both loops: small numbers, y never negative
  const from: Vec2 = [(x0 + x1) / 2, Math.min(ba.min[1], bb.min[1])]
  const [ca, cb] = [curves(a, from), curves(b, from)]
  cb.sort((p, q) => p.x0 - q.x0)
  const reach = reaches(cb.map((c) => c.x1))
  let sum = 0
  for (const p of ca)
    for (let j = firstAbove(reach, p.x0); j < cb.length; j++) {
      const q = cb[j]!
      if (q.x0 >= p.x1) break
      const [l, r] = [Math.max(p.x0, q.x0), Math.min(p.x1, q.x1)]
      if (r > l) sum += p.sign * q.sign * lowerIntegral(p, q, l, r)
    }
  return sum
}

/**
 * For stretches sorted by their start: the furthest end up to each one, so that `firstAbove` skips
 * those that end before a place.
 */
export function reaches(ends: readonly number[]): number[] {
  let far = -Infinity
  return ends.map((x) => (far = Math.max(far, x)))
}

/** The first index whose value (ascending) is above `v`. */
export function firstAbove(xs: readonly number[], v: number): number {
  let [lo, hi] = [0, xs.length]
  while (lo < hi) {
    const m = (lo + hi) >> 1
    if (xs[m]! > v) hi = m
    else lo = m + 1
  }
  return lo
}

function curves(l: Loop, from: Vec2): Curve[] {
  const out: Curve[] = []
  const way = signedArea(l) >= 0 ? 1 : -1
  for (const e of l.elements) {
    const [ax, bx] = [e.a[0] - from[0], e.b[0] - from[0]]
    if (e.kind === 'line') {
      if (ax === bx) continue
      const [x0, x1] = [Math.min(ax, bx), Math.max(ax, bx)]
      const [ay, by] = [e.a[1] - from[1], e.b[1] - from[1]]
      const slope = (by - ay) / (bx - ax)
      out.push({ x0, x1, sign: bx < ax ? way : -way, line: { y0: ay - slope * ax, slope } })
      continue
    }
    const c: Vec2 = [e.centre[0] - from[0], e.centre[1] - from[1]]
    const r = arcRadius(e)
    const start = Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0])
    const sweep = arcSweep(e)
    // cut where the arc passes the circle's left and right ends (multiples of π)
    const [lo, hi] = [Math.min(start, start + sweep), Math.max(start, start + sweep)]
    const cuts = [lo]
    for (let k = Math.floor(lo / Math.PI) + 1; k * Math.PI < hi; k++) cuts.push(k * Math.PI)
    cuts.push(hi)
    for (let i = 0; i + 1 < cuts.length; i++) {
      const [u, v] = [cuts[i]!, cuts[i + 1]!]
      const side = Math.sin((u + v) / 2) >= 0 ? 1 : -1
      const [xu, xv] = [c[0] + r * Math.cos(u), c[0] + r * Math.cos(v)]
      if (xu === xv) continue
      const leftwards = sweep > 0 ? xv < xu : xu < xv
      out.push({
        x0: Math.min(xu, xv),
        x1: Math.max(xu, xv),
        sign: leftwards ? way : -way,
        arc: { c, r, side },
      })
    }
  }
  return out
}

/** ∫ min(p, q) dx over [l, r]: between crossings one curve is the lower, so has the smaller integral. */
function lowerIntegral(p: Curve, q: Curve, l: number, r: number): number {
  const at = [l, ...crossings(p, q).filter((x) => x > l && x < r), r].sort((x, y) => x - y)
  let sum = 0
  for (let i = 0; i + 1 < at.length; i++) {
    const [u, v] = [at[i]!, at[i + 1]!]
    sum += Math.min(integral(p, u, v), integral(q, u, v))
  }
  return sum
}

function integral(k: Curve, u: number, v: number): number {
  if (k.line !== undefined) return (k.line.y0 + (k.line.slope * (u + v)) / 2) * (v - u)
  const { c, r, side } = k.arc!
  const F = (x: number): number => {
    const t = Math.min(1, Math.max(-1, (x - c[0]) / r))
    return ((r * r) / 2) * (t * Math.sqrt(1 - t * t) + Math.asin(t))
  }
  return c[1] * (v - u) + side * (F(v) - F(u))
}

/** Where the lines or circles of two curves meet (x); also points on the other half of a circle. */
function crossings(p: Curve, q: Curve): number[] {
  if (p.line !== undefined && q.line !== undefined) {
    const d = p.line.slope - q.line.slope
    return d === 0 ? [] : [(q.line.y0 - p.line.y0) / d]
  }
  if (p.arc !== undefined && q.arc !== undefined) {
    const [dx, dy] = [q.arc.c[0] - p.arc.c[0], q.arc.c[1] - p.arc.c[1]]
    const d2 = dx * dx + dy * dy
    if (d2 === 0) return []
    const t = (d2 + p.arc.r ** 2 - q.arc.r ** 2) / (2 * d2)
    const h2 = p.arc.r ** 2 / d2 - t * t
    if (h2 < 0) return []
    const h = Math.sqrt(h2)
    const x = p.arc.c[0] + t * dx
    return [x - h * dy, x + h * dy]
  }
  const { y0, slope } = (p.line ?? q.line)!
  const { c, r } = (p.arc ?? q.arc)!
  // (x − cx)² + (slope·x + y0 − cy)² = r²
  const [A, k] = [1 + slope * slope, y0 - c[1]]
  const B = slope * k - c[0]
  const D = B * B - A * (c[0] * c[0] + k * k - r * r)
  if (D < 0) return []
  const s = Math.sqrt(D)
  return [(-B - s) / A, (-B + s) / A]
}
