// DF306: a scene posed in a frame (the Plan view of a tilted setup): every part-frame layer drawn
// in that frame's coordinates, so the frame's axes become the world's and the stock lies on its
// fixture as on the machine. Pure.
// Doc: docs/architecture/stock-model.md#sm-10e-implemented
import { unapplyPlacement, type Placement } from '../../../core/geometry/model'
import type { Box } from './mesh'

/** The part → posed transform as a column-major 4 × 4 (three.js `Matrix4.fromArray`). */
export function poseMatrix(pose: Placement): number[] {
  const { origin: o, u, v, n } = pose
  const d = (a: readonly number[]) => -(a[0]! * o[0] + a[1]! * o[1] + a[2]! * o[2])
  return [u[0], v[0], n[0], 0, u[1], v[1], n[1], 0, u[2], v[2], n[2], 0, d(u), d(v), d(n), 1]
}

/** The axis-aligned box of a part-frame box's corners, posed. */
export function poseBox(box: Box, pose: Placement): Box {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let k = 0; k < 8; k++) {
    const p = unapplyPlacement(pose, [
      k & 1 ? box.max[0] : box.min[0],
      k & 2 ? box.max[1] : box.min[1],
      k & 4 ? box.max[2] : box.min[2],
    ])
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i]!, p[i]!)
      max[i] = Math.max(max[i]!, p[i]!)
    }
  }
  return { min: [min[0]!, min[1]!, min[2]!], max: [max[0]!, max[1]!, max[2]!] }
}

/** The box of flat xyz triples (a fixture glyph's triangles), undefined when empty. */
export function pointsBox(xyz: ArrayLike<number>): Box | undefined {
  if (xyz.length < 3) return undefined
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let j = 0; j + 2 < xyz.length; j += 3)
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i]!, xyz[j + i]!)
      max[i] = Math.max(max[i]!, xyz[j + i]!)
    }
  return { min: [min[0]!, min[1]!, min[2]!], max: [max[0]!, max[1]!, max[2]!] }
}
