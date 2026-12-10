// Bézier segments of shape paths: evaluation, validity predicates and the fit to lines and arcs
// against an independent sampled oracle (accuracy, exact ends, G1 joins, arcs ≤ 180°, no tiny
// elements), the per-segment memo and its speed.
// Spec: docs/modes/shape-curves.md#1-bézier-segment
import { describe, expect, it } from 'vitest'
import type { Vec2 } from '../model'
import { CHORD_TOLERANCE } from '../model'
import {
  bezierDegenerate,
  bezierEndTangents,
  bezierPoint,
  bezierTangent,
  controlPolygonLength,
  fitBezier,
  type Cubic,
} from './bezier'
import { MIN_ELEMENT_LENGTH, elementLength } from './model'
import { arcStats, chainJoins, curveDeviation, sampleCurve } from './testing/curve-oracle'

const cubic = (p0: Vec2, c1: Vec2, c2: Vec2, p3: Vec2): Cubic => ({ p0, c1, c2, p3 })

/** Cubics of the kinds a user draws: C, S (inflection), a loop, near-cusps, tiny and huge. */
const CORPUS: Record<string, Cubic> = {
  cShape: cubic([0, 0], [10, 20], [40, 20], [50, 0]),
  sShape: cubic([0, 0], [30, 30], [20, -30], [50, 0]),
  loop: cubic([0, 0], [60, 40], [-10, 40], [50, 0]),
  cusp: cubic([0, 0], [50, 30], [0, 30], [50, 0]),
  teardrop: cubic([0, 0], [40, 30], [-40, 30], [0, 0]),
  handleOnEnd: cubic([0, 0], [0, 0], [30, 30], [40, 0]),
  quarterCircle: cubic([10, 0], [10, 5.5228475], [5.5228475, 10], [0, 10]),
  tiny: cubic([0, 0], [0.01, 0.02], [0.03, 0.02], [0.04, 0]),
  huge: cubic([0, 0], [500, 900], [1500, -900], [2000, 0]),
  flat: cubic([0, 0], [100, 0.001], [200, -0.001], [300, 0]),
}

describe('Bézier evaluation', () => {
  it('passes through its ends and evaluates de Casteljau points', () => {
    const b = CORPUS['cShape']!
    expect(bezierPoint(b, 0)).toEqual([0, 0])
    expect(bezierPoint(b, 1)).toEqual([50, 0])
    expect(bezierPoint(b, 0.5)).toEqual([25, 15])
  })

  it('tangents are unit and follow the handles; a handle on its end looks further', () => {
    const b = CORPUS['cShape']!
    const t0 = bezierTangent(b, 0)
    expect(Math.hypot(...t0)).toBeCloseTo(1, 12)
    expect(t0[0]).toBeCloseTo(10 / Math.hypot(10, 20), 12)
    const h = CORPUS['handleOnEnd']!
    const e = bezierEndTangents(h)
    expect(e.start[0]).toBeCloseTo(Math.SQRT1_2, 12) // towards c2
    expect(bezierTangent(h, 0)[0]).toBeCloseTo(Math.SQRT1_2, 6)
    expect(e.end[0]).toBeCloseTo(10 / Math.hypot(10, 30), 12)
  })

  it('the control polygon bounds the length', () => {
    expect(controlPolygonLength(cubic([0, 0], [3, 4], [3, 4], [6, 8]))).toBeCloseTo(10, 12)
  })
})

describe('bezierDegenerate (straight and turning back)', () => {
  it('a straight cubic that never turns back is valid', () => {
    expect(bezierDegenerate(cubic([0, 0], [1, 0], [2, 0], [3, 0]))).toBe(false)
    expect(bezierDegenerate(cubic([0, 0], [0, 0], [3, 0], [3, 0]))).toBe(false)
  })
  it('a straight cubic running back over itself is degenerate', () => {
    expect(bezierDegenerate(cubic([0, 0], [5, 0], [-2, 0], [3, 0]))).toBe(true)
    expect(bezierDegenerate(cubic([0, 0], [5, 0], [5, 0], [0, 0]))).toBe(true)
    expect(bezierDegenerate(cubic([1, 1], [1, 1], [1, 1], [1, 1]))).toBe(true)
  })
  it('anything bent, a teardrop loop included, is not', () => {
    expect(bezierDegenerate(CORPUS['teardrop']!)).toBe(false)
    expect(bezierDegenerate(CORPUS['flat']!)).toBe(false)
  })
})

describe('fitBezier against the sampled oracle', () => {
  for (const [name, b] of Object.entries(CORPUS))
    it(`${name}: within the chord tolerance, exact ends, G1 except at cusps, arcs ≤ 180°`, () => {
      const fit = fitBezier(b)
      const els = fit.elements
      expect(els.length).toBeGreaterThan(0)
      expect(els[0]!.a).toEqual(b.p0)
      expect(els[els.length - 1]!.b).toEqual(b.p3)
      const dev = curveDeviation(
        sampleCurve((t) => bezierPoint(b, t), 2000),
        els,
      )
      expect(dev).toBeLessThanOrEqual(CHORD_TOLERANCE)
      expect(fit.maxError).toBeLessThanOrEqual(CHORD_TOLERANCE)
      const joins = chainJoins(els)
      expect(joins.gap).toBe(0)
      // a cusp keeps a true corner; elsewhere the joins are tangent (biarcs), up to the kink a
      // degenerate arc's line leaves (half sweep ≤ 0.1 mrad, shapes.md § Arc fitting)
      if (name !== 'cusp') expect(joins.kink).toBeLessThanOrEqual(2e-4)
      expect(arcStats(els).maxSweep).toBeLessThanOrEqual(Math.PI + 1e-12)
      for (const e of els) expect(elementLength(e)).toBeGreaterThanOrEqual(MIN_ELEMENT_LENGTH)
    })

  it('a straight cubic without turn-back is one line', () => {
    const els = fitBezier(cubic([0, 0], [1, 1], [2, 2], [5, 5])).elements
    expect(els).toEqual([{ kind: 'line', a: [0, 0], b: [5, 5] }])
  })

  it('a quarter-circle cubic gives a few arcs near its radius', () => {
    const els = fitBezier(CORPUS['quarterCircle']!).elements
    expect(els.length).toBeLessThanOrEqual(4)
    expect(arcStats(els).minRadius).toBeGreaterThan(9.9)
  })

  it('stays a modest chain for an everyday cubic (S5: ≈ 7–8 on its corpus)', () => {
    expect(fitBezier(CORPUS['cShape']!).elements.length).toBeLessThanOrEqual(16)
    expect(fitBezier(CORPUS['sShape']!).elements.length).toBeLessThanOrEqual(40)
  })
})

describe('fitBezier memo and speed', () => {
  it('returns the same frozen fit for the same four points', () => {
    const b = cubic([1, 2], [3, 9], [7, 9], [11, 2])
    const f = fitBezier(b)
    expect(fitBezier(cubic([1, 2], [3, 9], [7, 9], [11, 2]))).toBe(f)
    expect(Object.isFrozen(f.elements)).toBe(true)
  })

  it('fits 500 fresh curves in well under a second; refits from the memo near free', () => {
    const curves = Array.from({ length: 500 }, (_, k) =>
      cubic([k, 0], [k + 0.3, 0.6 + k * 1e-3], [k + 0.7, -0.4], [k + 1, 0.1]),
    )
    const t0 = performance.now()
    for (const c of curves) fitBezier(c)
    const fresh = performance.now() - t0
    const t1 = performance.now()
    for (const c of curves) fitBezier(c)
    const cached = performance.now() - t1
    // S5: ≈ 30 µs per cubic; generous for slow CI machines
    expect(fresh).toBeLessThan(1000)
    expect(cached).toBeLessThan(Math.max(5, fresh / 5))
  })
})
