// DF306: the posed scene's transform and boxes (pose.ts).
import { Matrix4, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { unapplyPlacement, type Placement } from '../../../core/geometry/model'
import { pointsBox, poseBox, poseMatrix } from './pose'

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
})
