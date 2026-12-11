// DF306: the posed scene's transform and boxes (pose.ts). DF560: level frames, a frame as drawn
// posed, the part direction up, and the turn between two poses.
import { Matrix4, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { unapplyPlacement, type Placement } from '../../../core/geometry/model'
import {
  easeInOut,
  isLevelFrame,
  pointsBox,
  poseBox,
  poseMatrix,
  posePlacement,
  poseStep,
  poseUp,
} from './pose'

const c = Math.cos(Math.PI / 9)
const s = Math.sin(Math.PI / 9)
// a plane tilted 20° about X, its origin off the part's
const pose: Placement = { origin: [10, -5, 3], u: [1, 0, 0], v: [0, c, s], n: [0, -s, c] }

describe('pose', () => {
  it('the matrix takes a part point into the frame, as unapplyPlacement', () => {
    const m = new Matrix4().fromArray(poseMatrix(pose))
    for (const p of [
      [0, 0, 0],
      [100, 60, 20],
      [10, -5, 3],
    ] as const) {
      const q = new Vector3(...p).applyMatrix4(m)
      const want = unapplyPlacement(pose, p)
      expect(q.x).toBeCloseTo(want[0], 9)
      expect(q.y).toBeCloseTo(want[1], 9)
      expect(q.z).toBeCloseTo(want[2], 9)
    }
  })

  it('a posed box holds every posed corner; points give their box', () => {
    const box = { min: [0, 0, 0] as const, max: [100, 60, 20] as const }
    const b = poseBox(box, pose)
    const corner = unapplyPlacement(pose, [100, 60, 20])
    for (let i = 0; i < 3; i++) {
      expect(b.min[i]).toBeLessThanOrEqual(corner[i]! + 1e-9)
      expect(b.max[i]).toBeGreaterThanOrEqual(corner[i]! - 1e-9)
    }
    expect(poseBox(box, { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] })).toEqual(
      box,
    )
    expect(pointsBox(new Float32Array([1, 2, 3, -1, 5, 0]))).toEqual({
      min: [-1, 2, 0],
      max: [1, 5, 3],
    })
    expect(pointsBox([])).toBeUndefined()
  })

  it('DF560: a level frame needs no pose; a flipped or turned one does', () => {
    expect(isLevelFrame({ origin: [5, 5, 0], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] })).toBe(true)
    expect(isLevelFrame({ origin: [0, 0, 0], u: [1, 0, 0], v: [0, -1, 0], n: [0, 0, -1] })).toBe(
      false,
    )
    expect(isLevelFrame({ origin: [0, 0, 0], u: [0, 1, 0], v: [-1, 0, 0], n: [0, 0, 1] })).toBe(
      false,
    )
    expect(isLevelFrame(pose)).toBe(false)
  })

  it('DF560: a frame drawn in its own pose is the world frame; the up direction is named', () => {
    const flip: Placement = { origin: [0, 60, -20], u: [1, 0, 0], v: [0, -1, 0], n: [0, 0, -1] }
    const same = posePlacement(flip, flip)
    expect(same.origin.map((x) => Math.abs(x))).toEqual([0, 0, 0])
    expect(same.u).toEqual([1, 0, 0])
    expect(same.v).toEqual([0, 1, 0])
    expect(same.n).toEqual([0, 0, 1])
    // the part's top frame seen in the flipped pose looks down
    expect(
      posePlacement({ origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] }, flip).n,
    ).toEqual([0, 0, -1])
    expect(poseUp(flip)).toBe('-z')
    expect(poseUp({ origin: [0, 0, 0], u: [0, 0, 1], v: [1, 0, 0], n: [0, 1, 0] })).toBe('+y')
    expect(poseUp(pose)).toBe('tilted')
  })

  it('DF560: the turn starts and ends on the poses, keeps the pivot on a line, stays rigid', () => {
    const from = new Matrix4().toArray()
    const flip: Placement = { origin: [0, 60, -20], u: [1, 0, 0], v: [0, -1, 0], n: [0, 0, -1] }
    const to = poseMatrix(flip)
    const pivot = [50, 30, -10] as const
    const at = (m: readonly number[]) =>
      new Vector3(...pivot).applyMatrix4(new Matrix4().fromArray(m))
    const close = (a: readonly number[], b: readonly number[]) =>
      a.forEach((x, i) => expect(x).toBeCloseTo(b[i]!, 9))
    close(poseStep(from, to, pivot, 0), from)
    close(poseStep(from, to, pivot, 1), to)
    const a = at(from)
    const b = at(to)
    for (const t of [0.25, 0.5, 0.75]) {
      const m = poseStep(from, to, pivot, t)
      const p = at(m)
      expect(p.distanceTo(a.clone().lerp(b, t))).toBeLessThan(1e-9)
      expect(new Matrix4().fromArray(m).determinant()).toBeCloseTo(1, 9)
    }
    // halfway through a half turn about X: the part's up is level
    const mid = new Vector3(0, 0, 1).transformDirection(
      new Matrix4().fromArray(poseStep(from, to, pivot, 0.5)),
    )
    expect(mid.z).toBeCloseTo(0, 9)
    // a mirror does not turn
    const mirror = new Matrix4().makeScale(1, 1, -1).toArray()
    close(poseStep(from, mirror, pivot, 0.5), mirror)
    expect(easeInOut(0)).toBe(0)
    expect(easeInOut(1)).toBe(1)
    expect(easeInOut(0.5)).toBeCloseTo(0.5, 9)
  })
})
