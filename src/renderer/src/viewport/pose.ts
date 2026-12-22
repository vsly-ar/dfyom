// DF306: a scene posed in a frame (the Plan view of a tilted setup): every part-frame layer drawn
// in that frame's coordinates, so the frame's axes become the world's and the stock lies on its
// fixture as on the machine. DF560 (UX audit 3 M7): every setup that is not an unrotated top one
// (bottom up, a side, a quarter turn) is posed too, and the scene turns into a new pose. Pure.
// Docs: docs/architecture/stock-model.md#sm-10e-implemented,
// docs/modes/plan-v0.2.md#the-setup-as-it-sits-on-the-machine-df560
import { Matrix4, Quaternion, Vector3 } from 'three'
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

/**
 * DF560: whether a setup's frame needs no pose: its axes are the part's (an unrotated top setup),
 * so the scene stays as Design draws it; any other (bottom, a side, a quarter turn, a plane) is
 * shown as it sits on the machine.
 */
export function isLevelFrame(frame: Placement, eps = 1e-9): boolean {
  const near = (a: readonly number[], b: readonly number[]) =>
    Math.abs(a[0]! - b[0]!) < eps && Math.abs(a[1]! - b[1]!) < eps && Math.abs(a[2]! - b[2]!) < eps
  return near(frame.u, [1, 0, 0]) && near(frame.v, [0, 1, 0]) && near(frame.n, [0, 0, 1])
}

/** A part-frame direction as it is drawn in a posed scene. */
export function posedDirection(a: readonly number[], pose: Placement): [number, number, number] {
  const d = (b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!
  return [d(pose.u), d(pose.v), d(pose.n)]
}

/** A part-frame placement (the setup's WCS) as it is drawn in a posed scene. */
export function posePlacement(p: Placement, pose: Placement): Placement {
  const dir = (a: readonly number[]) => posedDirection(a, pose)
  const o = unapplyPlacement(pose, p.origin)
  return { origin: [o[0]!, o[1]!, o[2]!], u: dir(p.u), v: dir(p.v), n: dir(p.n) }
}

/** The part direction that points up in a posed scene ("+z", "-z", "+x", …; "tilted" otherwise). */
export function poseUp(pose: Placement): string {
  const n = pose.n
  for (let i = 0; i < 3; i++)
    if (Math.abs(Math.abs(n[i]!) - 1) < 1e-9) return `${n[i]! > 0 ? '+' : '-'}${'xyz'[i]}`
  return 'tilted'
}

/** DF560: how long the scene takes to turn into a new pose (ms) and its easing. */
export const POSE_TURN_MS = 450
export const easeInOut = (t: number): number =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2

/**
 * DF560: the scene's matrix (column-major 4 × 4) at `t` ∈ [0, 1] of the turn from the transform
 * `from` to `to` (both rigid, column-major): the rotation slerped, `pivot` (a part point, the
 * stock's centre) moved on a straight line, so the stock turns about its own centre instead of
 * swinging about the origin. A mirroring transform does not turn: `to` at once.
 */
export function poseStep(
  from: readonly number[],
  to: readonly number[],
  pivot: readonly [number, number, number],
  t: number,
): number[] {
  if (t >= 1 || det3(from) < 0 || det3(to) < 0) return [...to]
  const qa = new Quaternion().setFromRotationMatrix(new Matrix4().fromArray(from))
  const qb = new Quaternion().setFromRotationMatrix(new Matrix4().fromArray(to))
  const c = new Vector3(...pivot)
  const pa = c.clone().applyMatrix4(new Matrix4().fromArray(from))
  const pb = c.clone().applyMatrix4(new Matrix4().fromArray(to))
  const q = qa.slerp(qb, Math.max(0, t))
  const p = pa.lerp(pb, Math.max(0, t))
  // M = T(p) · R(q) · T(−c): the pivot lands on p
  const m = new Matrix4().makeRotationFromQuaternion(q)
  const rc = c.clone().applyQuaternion(q)
  m.setPosition(p.x - rc.x, p.y - rc.y, p.z - rc.z)
  return m.toArray()
}

/** The determinant of a column-major 4 × 4's rotation part. */
function det3(m: readonly number[]): number {
  return new Matrix4().fromArray(m).determinant()
}
