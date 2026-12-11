import { describe, expect, it } from 'vitest'
import type { Vec3 } from './model'
import { edgeSnapFeatures, fitCircle } from './snap-features'

/** A closed polygon as segments. */
function ring(ps: readonly Vec3[]): number[] {
  return ps.flatMap((p, i) => [...p, ...ps[(i + 1) % ps.length]!])
}

/** `n` points round a circle about `c` of radius `r`, in the plane normal to Z (or X). */
function circle(c: Vec3, r: number, n: number, axis: 'z' | 'x' = 'z', phase = 0): Vec3[] {
  return Array.from({ length: n }, (_, i): Vec3 => {
    const t = phase + (2 * Math.PI * i) / n
    return axis === 'z'
      ? [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t), c[2]]
      : [c[0], c[1] + r * Math.cos(t), c[2] + r * Math.sin(t)]
  })
}

const close = (a: Vec3, b: Vec3) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 6))

describe('edgeSnapFeatures (hardening DF552, ui.md § Snap and measure)', () => {
  it('two hole rims 80 mm apart: their centres, so the pitch reads 80, not rim to rim', () => {
    const f = edgeSnapFeatures([
      ...ring(circle([10, 30, 0], 3, 24)),
      ...ring(circle([90, 30, 0], 3, 24)),
    ])
    expect(f.circles).toHaveLength(2)
    close(f.circles[0]!.centre, [10, 30, 0])
    close(f.circles[1]!.centre, [90, 30, 0])
    expect(f.circles[0]!.radius).toBeCloseTo(3, 6)
    expect(Math.abs(f.circles[0]!.normal[2])).toBeCloseTo(1, 9)
    // a circle gives no midpoints
    expect(f.midpoints).toEqual([])
  })

  it('a rim whose segments come in any order and direction; a tilted circle', () => {
    const ps = circle([5, 5, -4], 5, 32, 'x', 0.3)
    const segs = ps.map((p, i) =>
      i % 2 === 0 ? [...p, ...ps[(i + 1) % 32]!] : [...ps[(i + 1) % 32]!, ...p],
    )
    const shuffled = segs.filter((_, i) => i % 3 === 0).concat(segs.filter((_, i) => i % 3 !== 0))
    const f = edgeSnapFeatures(shuffled.flat())
    expect(f.circles).toHaveLength(1)
    close(f.circles[0]!.centre, [5, 5, -4])
    expect(Math.abs(f.circles[0]!.normal[0])).toBeCloseTo(1, 9)
  })

  it('unevenly spaced points on a circle still fit it', () => {
    const ps: Vec3[] = [0, 0.2, 0.5, 1.1, 1.5, 2.4, 3, 3.3, 4, 4.6, 5.5, 6].map((t) => [
      20 + 4 * Math.cos(t),
      10 + 4 * Math.sin(t),
      2,
    ])
    const c = fitCircle(ps, 0.02, 1e-3)!
    close(c.centre, [20, 10, 2])
    expect(c.radius).toBeCloseTo(4, 6)
  })

  it('not a circle: a square loop gives its sides’ midpoints, split segments as one side', () => {
    // a 100 × 60 rectangle whose long sides are split in three
    const loop: Vec3[] = [
      [0, 0, 0],
      [30, 0, 0],
      [70, 0, 0],
      [100, 0, 0],
      [100, 60, 0],
      [70, 60, 0],
      [30, 60, 0],
      [0, 60, 0],
    ]
    const f = edgeSnapFeatures(ring(loop))
    expect(f.circles).toEqual([])
    const sorted = [...f.midpoints].sort((a, b) => a[0] - b[0] || a[1] - b[1])
    expect(sorted).toEqual([
      [0, 30, 0],
      [50, 0, 0],
      [50, 60, 0],
      [100, 30, 0],
    ])
  })

  it('an octagon of 8 sides is round enough; a hexagon is not a circle (too few sides)', () => {
    expect(edgeSnapFeatures(ring(circle([0, 0, 0], 10, 8))).circles).toHaveLength(1)
    const hex = edgeSnapFeatures(ring(circle([0, 0, 0], 10, 6)))
    expect(hex.circles).toEqual([])
    expect(hex.midpoints).toHaveLength(6)
  })

  it('an open chain: its straight runs, a short run left out', () => {
    const f = edgeSnapFeatures([0, 0, 0, 10, 0, 0, 10, 0, 0, 20, 0, 0, 20, 0, 0, 20, 0.5, 0])
    expect(f.midpoints).toEqual([[10, 0, 0]])
  })

  it('an ellipse is not a circle', () => {
    const ps = circle([0, 0, 0], 10, 32).map((p): Vec3 => [p[0] * 1.5, p[1], p[2]])
    expect(edgeSnapFeatures(ring(ps)).circles).toEqual([])
  })

  it('past the segment cap nothing is read', () => {
    expect(edgeSnapFeatures(ring(circle([0, 0, 0], 3, 24)), { maxSegments: 10 })).toEqual({
      circles: [],
      midpoints: [],
    })
  })
})
