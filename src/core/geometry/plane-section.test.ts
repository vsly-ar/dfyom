/**
 * DF890: a plane's section of the stock at an offset along its normal (`planeSectionAt`) and the
 * offset of a sloped floor on it (`slopeOffset`): offset 0 is `planeSection`'s rectangle, every
 * corner lies on the stock box, and the 40_clamp's bevel lies on the sheet drawn through it.
 * Doc: docs/plans/proposal-plane-placement.md#draw-it-through-its-slope
 */
import { describe, expect, it } from 'vitest'
import { DIRECTIONS, faceFrame, localStock } from './face'
import { applyPlacement, unapplyPlacement, type Vec2 } from './model'
import {
  oppositeEdge,
  PLANE_HINGES,
  planeFrame,
  planeSection,
  planeSectionAt,
  slopeOffset,
  type PlaneGeometry,
} from './plane'
import { contourRange, hingeDistance, slopeFloor } from './slope'

const stock = { length: 100, width: 40, thickness: 10.1 }

/** The polygon's corners in the part frame. */
const partCorners = (g: PlaneGeometry, poly: readonly Vec2[], w: number) =>
  poly.map((p) => applyPlacement(planeFrame(g, stock), [p[0], p[1], w]))

const onBox = (c: readonly number[]) => {
  const lim = [stock.length, stock.width]
  const inside =
    c[0]! > -1e-9 &&
    c[0]! < lim[0]! + 1e-9 &&
    c[1]! > -1e-9 &&
    c[1]! < lim[1]! + 1e-9 &&
    c[2]! < 1e-9 &&
    c[2]! > -stock.thickness - 1e-9
  const onFace =
    Math.abs(c[0]!) < 1e-9 ||
    Math.abs(c[0]! - stock.length) < 1e-9 ||
    Math.abs(c[1]!) < 1e-9 ||
    Math.abs(c[1]! - stock.width) < 1e-9 ||
    Math.abs(c[2]!) < 1e-9 ||
    Math.abs(c[2]! + stock.thickness) < 1e-9
  return inside && onFace
}

/** Twice the signed area (u, v): positive counter-clockwise. */
const area2 = (poly: readonly Vec2[]) =>
  poly.reduce((s, p, i) => {
    const q = poly[(i + 1) % poly.length]!
    return s + p[0] * q[1] - q[0] * p[1]
  }, 0)

describe('planeSectionAt (DF890)', () => {
  it('at offset 0 is planeSection, for every face, hinge and a few angles', () => {
    for (const face of DIRECTIONS)
      for (const hinge of PLANE_HINGES)
        for (const angle of [5, 30, 45, 80]) {
          const g: PlaneGeometry = { id: 'plane1', face, hinge, angle }
          const r = planeSection(g, stock)
          const poly = planeSectionAt(g, stock, 0)
          expect(poly).toHaveLength(4)
          const want = [
            [r.u[0], r.v[0]],
            [r.u[1], r.v[0]],
            [r.u[1], r.v[1]],
            [r.u[0], r.v[1]],
          ]
          for (const w of want)
            expect(
              poly.some((p) => Math.abs(p[0] - w[0]!) < 1e-9 && Math.abs(p[1] - w[1]!) < 1e-9),
              `${face} ${hinge} ${angle}: ${JSON.stringify(w)} in ${JSON.stringify(poly)}`,
            ).toBe(true)
        }
  })

  it('is convex (3–6 corners, counter-clockwise), its corners on the stock box', () => {
    for (const face of DIRECTIONS)
      for (const hinge of PLANE_HINGES)
        for (const angle of [10, 45, 70])
          for (const offset of [-12, -6, -2.5, -0.5, 0.5, 3]) {
            const g: PlaneGeometry = { id: 'plane1', face, hinge, angle }
            const poly = planeSectionAt(g, stock, offset)
            if (poly.length === 0) continue
            expect(poly.length).toBeGreaterThanOrEqual(3)
            expect(poly.length).toBeLessThanOrEqual(6)
            expect(area2(poly)).toBeGreaterThan(0)
            for (const c of partCorners(g, poly, offset))
              expect(onBox(c), JSON.stringify(c)).toBe(true)
          }
  })

  it('misses the stock far off it', () => {
    const g: PlaneGeometry = { id: 'plane1', face: '+z', hinge: 'vMin', angle: 15 }
    expect(planeSectionAt(g, stock, 50)).toEqual([])
    expect(planeSectionAt(g, stock, -50)).toEqual([])
  })

  it("the 40_clamp: the bevel's floor lies on the sheet through its slope, its shallowest line inside it", () => {
    // Plane 1: the bottom face, hinged on vMax (the part's front), 45°: it falls toward vMin
    const g: PlaneGeometry = { id: 'plane1', face: '-z', hinge: 'vMax', angle: 45 }
    expect(oppositeEdge(g.hinge)).toBe('vMin')
    const face = localStock('-z', stock)
    // pocket1 "Slope": 70 × 13 at (37.5, 1) on facing2.floor (0.4 mm), depth 0
    const { dir } = hingeDistance(g.hinge, face)
    const range = contourRange(
      [37.5, 1],
      { kind: 'rectangle', length: 70, width: 13, cornerRadius: 0 },
      dir,
    )
    const floor = slopeFloor(g.hinge, g.angle, face, -0.4, 0, range)
    const offset = slopeOffset(g, stock, floor)
    expect(offset).not.toBeCloseTo(0, 3)
    const toPlane = (u: number, v: number) =>
      unapplyPlacement(
        planeFrame(g, stock),
        applyPlacement(faceFrame('-z', stock), [
          u,
          v,
          floor.z0 + floor.gradient[0] * u + floor.gradient[1] * v,
        ]),
      )
    // every floor point has the sheet's w
    for (const [u, v] of [
      [2.5, 7.5],
      [72.5, 7.5],
      [37.5, 0],
      [10, 3],
    ] as const)
      expect(toPlane(u, v)[2]).toBeCloseTo(offset, 9)
    // the shallowest line (v = 7.5, z = −0.4) lies inside the sheet's polygon
    const poly = planeSectionAt(g, stock, offset)
    expect(poly.length).toBeGreaterThanOrEqual(3)
    const p = toPlane(37.5, 7.5)
    expect(floor.z0 + floor.gradient[1] * 7.5).toBeCloseTo(-0.4, 9)
    const inside = poly.every((a, i) => {
      const b = poly[(i + 1) % poly.length]!
      return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) >= -1e-9
    })
    expect(inside).toBe(true)
    // the hinge's sheet (offset 0) does not reach it: before DF890 the plane was drawn there
    const hinge = planeSectionAt(g, stock, 0)
    const vs = hinge.map((c) => c[1])
    expect(p[1] >= Math.min(...vs) && p[1] <= Math.max(...vs)).toBe(false)
  })
})
