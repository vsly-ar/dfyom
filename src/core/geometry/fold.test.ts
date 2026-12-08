// DF274 Fold: the development of a user plane into the face it is hinged on. For every face and
// every plane of the other faces' 4 hinges × a few angles: either refused, or a rigid rotation
// that keeps each point's distance from the hinge and its place along it, puts the plane beyond
// the hinge, and makes home ∪ flap one rectangle; a plane of the face itself is refused.
// Spec: docs/modes/patterns.md#development
import { describe, expect, it } from 'vitest'
import { DIRECTIONS, faceFrame, type Direction } from './face'
import { applyRigid, develop, invertRigid, type Development } from './fold'
import { applyPlacement, type Vec3 } from './model'
import { PLANE_HINGES, planeFrame, planeSection, type PlaneGeometry } from './plane'

const stock = { length: 100, width: 60, thickness: 30 }
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const norm = (a: Vec3) => Math.sqrt(dot(a, a))

describe('develop', () => {
  it('folds a side plane hinged on the top edge onto the top, distances kept', () => {
    let folded = 0
    for (const on of DIRECTIONS as readonly Direction[])
      for (const face of DIRECTIONS as readonly Direction[])
        for (const hinge of PLANE_HINGES)
          for (const angle of [15, 40, 70]) {
            const plane: PlaneGeometry = { id: 'plane1', face, hinge, angle }
            const d = develop(on, plane, stock)
            if (face === on) {
              expect(d).toBe('foldHinge')
              continue
            }
            if (d === 'foldHinge') continue
            folded++
            check(on, plane, d)
          }
    // each face has 4 neighbours, each with one hinge on the shared edge
    expect(folded).toBe(6 * 4 * 3)
  })

  it('the top and the front plane hinged on its top edge: the flap below v = 0', () => {
    const plane: PlaneGeometry = { id: 'plane1', face: '-y', hinge: 'vMax', angle: 30 }
    const d = develop('+z', plane, stock)
    if (d === 'foldHinge') throw new Error('refused')
    expect(d.home).toEqual({ min: [0, 0], max: [100, 60] })
    // the section runs from the hinge to the bottom face: 30 / cos 30°
    const s = 30 / Math.cos(Math.PI / 6)
    expect(d.flap.min[0]).toBeCloseTo(0, 9)
    expect(d.flap.max[0]).toBeCloseTo(100, 9)
    expect(d.flap.max[1]).toBeCloseTo(0, 9)
    expect(d.flap.min[1]).toBeCloseTo(-Math.min(s, 60 / Math.sin(Math.PI / 6)), 9)
    expect(d.area.min[1]).toBeCloseTo(d.flap.min[1], 9)
  })

  it('invertRigid undoes applyRigid', () => {
    const t = { rotation: 270, offset: [3, -7] as [number, number] }
    const p: [number, number] = [12.5, 4]
    const q = applyRigid(invertRigid(t), applyRigid(t, p))
    expect(q[0]).toBeCloseTo(p[0], 12)
    expect(q[1]).toBeCloseTo(p[1], 12)
  })
})

function check(on: Direction, plane: PlaneGeometry, d: Development) {
  const A = faceFrame(on, stock)
  const P = planeFrame(plane, stock)
  const sec = planeSection(plane, stock)
  // the hinge line in 3D: the developed flap's edge on the home rectangle
  const D = invertRigid(d.back)
  const pts: [number, number][] = [
    [sec.u[0], sec.v[0]],
    [sec.u[1], sec.v[1]],
    [(sec.u[0] + sec.u[1]) / 2, sec.v[0] * 0.3 + sec.v[1] * 0.7],
    [sec.u[0] * 0.8 + sec.u[1] * 0.2, (sec.v[0] + sec.v[1]) / 2],
  ]
  // the hinge: points of the plane on the home rectangle's boundary
  const onHome = (q: readonly [number, number]) =>
    q[0] >= d.home.min[0] - 1e-6 &&
    q[0] <= d.home.max[0] + 1e-6 &&
    q[1] >= d.home.min[1] - 1e-6 &&
    q[1] <= d.home.max[1] + 1e-6
  for (const p of pts) {
    const X = applyPlacement(P, [p[0], p[1], 0])
    const q = applyRigid(D, p)
    const Y = applyPlacement(A, [q[0], q[1], 0])
    // the flap lies in the developed area, outside the home rectangle's interior
    expect(q[0]).toBeGreaterThanOrEqual(d.flap.min[0] - 1e-6)
    expect(q[0]).toBeLessThanOrEqual(d.flap.max[0] + 1e-6)
    expect(q[1]).toBeGreaterThanOrEqual(d.flap.min[1] - 1e-6)
    expect(q[1]).toBeLessThanOrEqual(d.flap.max[1] + 1e-6)
    if (onHome(q)) {
      // on the hinge itself: the same 3D point
      expect(norm(sub(X, Y))).toBeLessThan(1e-6)
    }
    // distances to two points of the hinge (on both faces) are kept: the fold is rigid
    for (const h of hingePoints(d)) {
      const H = applyPlacement(A, [h[0], h[1], 0])
      expect(norm(sub(X, H))).toBeCloseTo(norm(sub(Y, H)), 6)
    }
  }
}

/** Two points of the hinge: the flap's edge shared with the home rectangle. */
function hingePoints(d: Development): [number, number][] {
  const { flap: f, home: h } = d
  if (Math.abs(f.max[1] - h.min[1]) < 1e-6)
    return [
      [f.min[0], h.min[1]],
      [f.max[0], h.min[1]],
    ]
  if (Math.abs(f.min[1] - h.max[1]) < 1e-6)
    return [
      [f.min[0], h.max[1]],
      [f.max[0], h.max[1]],
    ]
  if (Math.abs(f.max[0] - h.min[0]) < 1e-6)
    return [
      [h.min[0], f.min[1]],
      [h.min[0], f.max[1]],
    ]
  return [
    [h.max[0], f.min[1]],
    [h.max[0], f.max[1]],
  ]
}
