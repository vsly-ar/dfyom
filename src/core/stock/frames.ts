/**
 * Setup frames of any orientation (stock model SM-10a): the rigid-frame check, a frame turned
 * about an axis through a point (a tilted setup's frame: the face frame turned about a hinge
 * edge), and the stock box seen in a frame. Pure float64 helpers.
 * Doc: docs/architecture/stock-model.md#the-stock-truth-in-any-frame-sm-10a
 *
 * Pure, headless.
 */
import { fail, Ok, type AppResult } from '../../shared/result'
import type { Vec3 } from '../geometry/model'
import type { SetupFrame, StockBox } from './query'

/** How far a frame may be from orthonormal and right-handed (unit lengths, dot and cross products). */
export const RIGID_TOL = 1e-9

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]

/** The frame is rigid: `u`, `v`, `n` unit and orthogonal, `u × v = n` (within `RIGID_TOL`). */
export function isRigid(frame: SetupFrame): boolean {
  const { u, v, n, origin } = frame
  if (![...origin, ...u, ...v, ...n].every(Number.isFinite)) return false
  const near = (x: number, y: number) => Math.abs(x - y) <= RIGID_TOL
  if (!near(dot(u, u), 1) || !near(dot(v, v), 1) || !near(dot(n, n), 1)) return false
  if (!near(dot(u, v), 0) || !near(dot(u, n), 0) || !near(dot(v, n), 0)) return false
  const c = cross(u, v)
  return near(c[0], n[0]) && near(c[1], n[1]) && near(c[2], n[2])
}

/** The frame if it is rigid; else `input.malformed`, rule `frameNotRigid`. */
export function rigidFrame(frame: SetupFrame, where: string): AppResult<SetupFrame> {
  if (isRigid(frame)) return Ok(frame)
  return fail('input.malformed', 'a setup frame must be rigid (orthonormal, right-handed)', {
    where,
    issues: [
      {
        path: ['frame'],
        rule: 'frameNotRigid',
        message: 'u, v, n unit and orthogonal, u × v = n',
      },
    ],
  })
}

/** `p` rotated by `angle` (radians, right-handed) about the unit axis `k` through the origin. */
function rotate(p: Vec3, k: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  const kp = cross(k, p)
  const d = dot(k, p) * (1 - c)
  return [
    p[0] * c + kp[0] * s + k[0] * d,
    p[1] * c + kp[1] * s + k[1] * d,
    p[2] * c + kp[2] * s + k[2] * d,
  ]
}

/**
 * A rigid turn by `angle` (radians, right-handed about the unit `axis`) about the line through
 * `pivot` (SM-10r): a tilted setup's hinge edge is one source, a rotary axis's index about its
 * centre line another. Not hinge-specific. Doc: docs/architecture/stock-model.md#rotary-fit-4th-axis
 */
export interface RigidTurn {
  readonly axis: Vec3
  readonly angle: number
  readonly pivot: Vec3
}

/** The frame turned by `t` (`turnFrame`). */
export const turnFrameBy = (frame: SetupFrame, t: RigidTurn): SetupFrame =>
  turnFrame(frame, t.axis, t.angle, t.pivot)

/** The turn moved by `d` (e.g. from the part frame into the stock frame: `[0, 0, thickness]`). */
export const shiftTurn = (t: RigidTurn, d: Vec3): RigidTurn => ({
  axis: t.axis,
  angle: t.angle,
  pivot: [t.pivot[0] + d[0], t.pivot[1] + d[1], t.pivot[2] + d[2]],
})

/**
 * The frame turned rigidly by `angle` (radians, right-handed about `axis`) about the line through
 * `pivot` (stock frame) along the unit `axis`: a tilted setup's frame is its face frame turned
 * about the hinge edge (SM-10's user plane).
 */
export function turnFrame(frame: SetupFrame, axis: Vec3, angle: number, pivot: Vec3): SetupFrame {
  const len = Math.hypot(axis[0], axis[1], axis[2])
  const k: Vec3 = [axis[0] / len, axis[1] / len, axis[2] / len]
  const rel: Vec3 = [
    frame.origin[0] - pivot[0],
    frame.origin[1] - pivot[1],
    frame.origin[2] - pivot[2],
  ]
  const o = rotate(rel, k, angle)
  return {
    origin: [pivot[0] + o[0], pivot[1] + o[1], pivot[2] + o[2]],
    u: rotate(frame.u, k, angle),
    v: rotate(frame.v, k, angle),
    n: rotate(frame.n, k, angle),
  }
}

/** A stock-frame point in the frame: (u, v, w). */
export function toFrame(frame: SetupFrame, p: Vec3): Vec3 {
  const d: Vec3 = [p[0] - frame.origin[0], p[1] - frame.origin[1], p[2] - frame.origin[2]]
  return [dot(d, frame.u), dot(d, frame.v), dot(d, frame.n)]
}

/** A frame point (u, v, w) in the stock frame. */
export function fromFrame(frame: SetupFrame, q: Vec3): Vec3 {
  const { origin: o, u, v, n } = frame
  return [
    o[0] + q[0] * u[0] + q[1] * v[0] + q[2] * n[0],
    o[1] + q[0] * u[1] + q[1] * v[1] + q[2] * n[1],
    o[2] + q[0] * u[2] + q[1] * v[2] + q[2] * n[2],
  ]
}

/** The stock box's extent in a frame: the box of its eight corners in (u, v, w). */
export interface FrameBounds {
  readonly lo: Vec3
  readonly hi: Vec3
}

export function stockInFrame(frame: SetupFrame, stock: StockBox): FrameBounds {
  const lo: [number, number, number] = [Infinity, Infinity, Infinity]
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (const x of [0, stock.length])
    for (const y of [0, stock.width])
      for (const z of [0, stock.thickness]) {
        const q = toFrame(frame, [x, y, z])
        for (let a = 0; a < 3; a++) {
          if (q[a]! < lo[a]!) lo[a] = q[a]!
          if (q[a]! > hi[a]!) hi[a] = q[a]!
        }
      }
  return { lo, hi }
}
