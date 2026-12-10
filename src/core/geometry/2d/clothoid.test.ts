// Smooth corners: the clothoid construction (Fresnel integrals, extent, room), curvature
// continuity of the exact curve (sampled curvature oracle), and its fit to lines and arcs:
// accuracy, G1 joins, exact ends, smallest radius kept, speed.
// Spec: docs/modes/shape-curves.md#2-smooth-corners
import { describe, expect, it } from 'vitest'
import type { Vec2 } from '../model'
import { CHORD_TOLERANCE } from '../model'
import {
  fresnel,
  largestSmoothing,
  smoothArcRadius,
  smoothCornerElements,
  smoothCornerExtent,
  smoothCornerParts,
} from './clothoid'
import { elementPointAt } from './measure'
import {
  arcStats,
  chainJoins,
  curvature3,
  curveDeviation,
  sampleCurve,
} from './testing/curve-oracle'

const DEG = Math.PI / 180
const dir = (deg: number): Vec2 => [Math.cos(deg * DEG), Math.sin(deg * DEG)]

/** Simpson's rule on [0, 1] (independent of the series). */
function simpson(f: (v: number) => number, n = 2000): number {
  let s = f(0) + f(1)
  for (let k = 1; k < n; k++) s += f(k / n) * (k % 2 === 1 ? 4 : 2)
  return s / (3 * n)
}

/** The exact smooth corner sampled along its pieces (transition, middle arc, transition). */
function exactPoints(v: Vec2, uIn: Vec2, uOut: Vec2, r: number, s: number, n = 1500): Vec2[] {
  const parts = smoothCornerParts(v, uIn, uOut, r, s)
  const [t1, t2] = parts.transitions
  const pts: Vec2[] = sampleCurve((t) => [t1.p(t).x, t1.p(t).y], n)
  if (parts.middle) for (let k = 1; k < n; k++) pts.push(elementPointAt(parts.middle, k / n).point)
  // without a middle arc (s = 1) the transitions share their meeting point: once
  pts.push(...sampleCurve((t) => [t2.p(t).x, t2.p(t).y], n).slice(parts.middle ? 0 : 1))
  return pts
}

describe('Fresnel integrals', () => {
  for (const phi of [0, 0.1, 0.5, 1, Math.PI / 4, Math.PI / 2])
    it(`match Simpson at φ = ${phi.toFixed(3)}`, () => {
      const f = fresnel(phi)
      expect(f.x).toBeCloseTo(
        simpson((v) => Math.cos(phi * v * v)),
        10,
      )
      expect(f.y).toBeCloseTo(
        simpson((v) => Math.sin(phi * v * v)),
        10,
      )
    })
})

describe('smoothCornerExtent', () => {
  it('is the circular fillet at s = 0 and the documented values for a 90° corner', () => {
    expect(smoothCornerExtent(Math.PI / 2, 0, 3)).toBeCloseTo(3, 12)
    expect(smoothCornerExtent(60 * DEG, 0, 2)).toBeCloseTo(2 * Math.tan(30 * DEG), 12)
    expect(smoothCornerExtent(Math.PI / 2, 0.5)).toBeCloseTo(1.42, 2)
    expect(smoothCornerExtent(Math.PI / 2, 1)).toBeCloseTo(1.87, 2)
  })

  it('grows monotonically with s and scales with r', () => {
    for (const theta of [10, 45, 90, 135, 178].map((d) => d * DEG)) {
      let prev = 0
      for (let s = 0; s <= 1.0001; s += 0.05) {
        const p = smoothCornerExtent(theta, s)
        expect(p).toBeGreaterThan(prev)
        prev = p
        expect(smoothCornerExtent(theta, s, 7)).toBeCloseTo(7 * p, 10)
      }
    }
  })

  it('largestSmoothing lowers s to the room and keeps it when it fits', () => {
    const theta = Math.PI / 2
    expect(largestSmoothing(theta, 2, 0.6, 100)).toBe(0.6)
    const room = smoothCornerExtent(theta, 0.35, 2)
    expect(largestSmoothing(theta, 2, 0.6, room)).toBeCloseTo(0.35, 6)
    expect(largestSmoothing(theta, 2, 0.6, 1.9)).toBe(0) // not even the circular fillet fits
  })

  it("smoothArcRadius keeps an arc's extent (the middle radius shrinks)", () => {
    const theta = 120 * DEG
    const R = 5
    const extent = R * Math.tan(theta / 2)
    expect(smoothArcRadius(theta, 0, extent)).toBeCloseTo(R, 12)
    const r = smoothArcRadius(theta, 0.7, extent)
    expect(r).toBeLessThan(R)
    expect(smoothCornerExtent(theta, 0.7, r)).toBeCloseTo(extent, 10)
  })
})

describe('the exact smooth corner', () => {
  const cases: [string, Vec2, Vec2, number, number][] = [
    ['90° left, s 0.5', dir(0), dir(90), 4, 0.5],
    ['90° right, s 1', dir(0), dir(-90), 4, 1],
    ['30° left, s 0.3', dir(10), dir(40), 10, 0.3],
    ['170° right, s 0.8', dir(0), dir(-170), 2, 0.8],
  ]
  for (const [name, uIn, uOut, r, s] of cases) {
    it(`${name}: leaves and joins the edges at the extent, tangent`, () => {
      const parts = smoothCornerParts([5, 5], uIn, uOut, r, s)
      const [t1, t2] = parts.transitions
      const p = parts.extent
      expect(parts.start[0]).toBeCloseTo(5 - p * uIn[0], 12)
      expect(parts.end[1]).toBeCloseTo(5 + p * uOut[1], 12)
      // the transitions meet the middle arc (or each other) at one point
      const m1 = t1.p(1)
      const m2 = t2.p(0)
      if (parts.middle) {
        expect(Math.hypot(m1.x - parts.middle.a[0], m1.y - parts.middle.a[1])).toBeLessThan(1e-12)
        expect(Math.hypot(m2.x - parts.middle.b[0], m2.y - parts.middle.b[1])).toBeLessThan(1e-9)
      } else expect(Math.hypot(m1.x - m2.x, m1.y - m2.y)).toBeLessThan(1e-9)
      // the end point is the construction's own
      const e = t2.p(1)
      expect(Math.hypot(e.x - parts.end[0], e.y - parts.end[1])).toBeLessThan(1e-12)
    })

    it(`${name}: curvature-continuous, from 0 up to 1/r and back (sampled oracle)`, () => {
      const pts = exactPoints([5, 5], uIn, uOut, r, s, 600)
      const k = pts.slice(1, -1).map((b, i) => Math.abs(curvature3(pts[i]!, b, pts[i + 2]!)))
      expect(k[0]!).toBeLessThan(0.02 / r)
      expect(k[k.length - 1]!).toBeLessThan(0.02 / r)
      expect(Math.max(...k)).toBeLessThan((1 / r) * 1.001)
      expect(Math.max(...k)).toBeGreaterThan((1 / r) * 0.99)
      // no jump anywhere: neighbouring samples differ by a small fraction of 1/r
      let jump = 0
      for (let i = 0; i + 1 < k.length; i++) jump = Math.max(jump, Math.abs(k[i + 1]! - k[i]!))
      expect(jump).toBeLessThan(0.05 / r)
    })

    it(`${name}: fitted within the chord tolerance, G1, exact ends, no arc below r`, () => {
      const c = smoothCornerElements([5, 5], uIn, uOut, r, s)
      const els = c.elements
      expect(els[0]!.a).toEqual(c.start)
      expect(els[els.length - 1]!.b).toEqual(c.end)
      const dev = curveDeviation(exactPoints([5, 5], uIn, uOut, r, s), els)
      expect(dev).toBeLessThanOrEqual(CHORD_TOLERANCE)
      const joins = chainJoins(els)
      expect(joins.gap).toBe(0)
      expect(joins.kink).toBeLessThanOrEqual(2e-4)
      // Meek–Walton: biarcs on a monotone-curvature spiral keep the smallest radius (1 µm)
      expect(arcStats(els).minRadius).toBeGreaterThanOrEqual(r - 1e-3)
      // tangent to the edges at both ends
      const t0 = elementPointAt(els[0]!, 0).tangent
      const t1 = elementPointAt(els[els.length - 1]!, 1).tangent
      expect(Math.abs(t0[0] * uIn[1] - t0[1] * uIn[0])).toBeLessThan(2e-4)
      expect(Math.abs(t1[0] * uOut[1] - t1[1] * uOut[0])).toBeLessThan(2e-4)
    })
  }

  it('fits a corner in well under a millisecond on average', () => {
    const t0 = performance.now()
    for (let i = 0; i < 300; i++) smoothCornerElements([0, 0], dir(0), dir(90), 5 + i * 1e-3, 0.7)
    expect((performance.now() - t0) / 300).toBeLessThan(2)
  })
})
