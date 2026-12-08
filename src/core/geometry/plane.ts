/**
 * User planes (stock model SM-10b): a stock face tilted about one of its edges by an angle, the
 * face beyond the hinge going into the stock (an angle plate, a sine vise, a wedge). Its frame is
 * the base face's face frame turned rigidly about the hinge edge; operations on it are built in
 * that frame and placed with the (non-axis) rotation, float64 before the float32 mesh I/O.
 * Doc: docs/architecture/stock-model.md#the-user-plane-design,
 * docs/architecture/geometry.md#non-top-faces-v02
 *
 * Pure float64 helpers, headless.
 */
import { turnFrame } from '../stock/frames'
import { faceFrame, localStock, type Direction, type StockSize } from './face'
import {
  applyPlacement,
  unapplyPlacement,
  type OperationGeometry,
  type OperationPlane,
  type Placement,
  type Vec2,
  type Vec3,
} from './model'

/** `plane1`, `plane2`, …: a plane's id is a face target (`on: 'plane1'`), as `stock.top` is. */
export const PLANE_ID_PATTERN = /^plane[1-9]\d{0,5}$/
export const isPlaneId = (id: string): boolean => PLANE_ID_PATTERN.test(id)

/** The edge of the base face the plane turns about, in the face frame (seen from outside). */
export const PLANE_HINGES = ['uMin', 'uMax', 'vMin', 'vMax'] as const
export type PlaneHinge = (typeof PLANE_HINGES)[number]

/** Display name of a hinge ("tilted 15° about the front edge"). */
export const HINGE_LABEL: Readonly<Record<PlaneHinge, string>> = {
  uMin: 'left',
  uMax: 'right',
  vMin: 'front',
  vMax: 'back',
}

/** A plane resolved to float64: the base face, the hinge edge and the angle (degrees, 0 < a < 90). */
export interface PlaneGeometry {
  readonly id: string
  readonly face: Direction
  readonly hinge: PlaneHinge
  readonly angle: number
}

/** The angle's open range (degrees): a plane is neither its face (0) nor a side (90). */
export const PLANE_ANGLE_MIN = 0
export const PLANE_ANGLE_MAX = 90

/**
 * The plane's frame in the part frame: the base face's face frame turned about the hinge edge
 * by the angle, in the sense that takes the face beyond the hinge into the stock. `u`, `v` keep
 * their meaning, `n` points out of the material, the hinge edge lies in the plane (w = 0).
 */
export function planeFrame(plane: PlaneGeometry, stock: StockSize): Placement {
  const f = faceFrame(plane.face, stock)
  const face = localStock(plane.face, stock)
  const a = (plane.angle * Math.PI) / 180
  // right-handed turns: about v, u goes to −n (+a); about u, v goes to +n (+a)
  const [axis, angle, at]: [Vec3, number, readonly [number, number]] =
    plane.hinge === 'uMin'
      ? [f.v, a, [0, 0]]
      : plane.hinge === 'uMax'
        ? [f.v, -a, [face.length, 0]]
        : plane.hinge === 'vMin'
          ? [f.u, -a, [0, 0]]
          : [f.u, a, [0, face.width]]
  const pivot = applyPlacement(f, [at[0], at[1], 0])
  return turnFrame(f, axis, angle, pivot)
}

/** A box in a frame's (u, v, w). */
export interface FrameBox {
  readonly lo: Vec3
  readonly hi: Vec3
}

/** The stock box (part frame: [0, L] × [0, W] × [−T, 0]) seen in `frame`: its corners' box. */
export function stockBoxIn(frame: Placement, stock: StockSize): FrameBox {
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  for (const x of [0, stock.length])
    for (const y of [0, stock.width])
      for (const z of [-stock.thickness, 0]) {
        const q = unapplyPlacement(frame, [x, y, z])
        for (let i = 0; i < 3; i++) {
          lo[i] = Math.min(lo[i]!, q[i]!)
          hi[i] = Math.max(hi[i]!, q[i]!)
        }
      }
  return { lo: [lo[0]!, lo[1]!, lo[2]!], hi: [hi[0]!, hi[1]!, hi[2]!] }
}

/**
 * The plane's section of the stock (plane frame, w = 0): a rectangle from the hinge edge down
 * to where the plane leaves the stock (through the opposite side face or the far face), the
 * full length along the hinge. The face the plane's operations stand on (DFM access checks).
 */
export function planeSection(
  plane: PlaneGeometry,
  stock: StockSize,
): { readonly u: readonly [number, number]; readonly v: readonly [number, number] } {
  const face = localStock(plane.face, stock)
  const a = (plane.angle * Math.PI) / 180
  const across = plane.hinge === 'uMin' || plane.hinge === 'uMax' ? face.length : face.width
  // along the plane from the hinge: to the opposite edge (across / cos a) or the far face (T / sin a)
  const s = Math.min(across / Math.cos(a), face.thickness / Math.sin(a))
  switch (plane.hinge) {
    case 'uMin':
      return { u: [0, s], v: [0, face.width] }
    case 'uMax':
      return { u: [face.length - s, face.length], v: [0, face.width] }
    case 'vMin':
      return { u: [0, face.length], v: [0, s] }
    case 'vMax':
      return { u: [0, face.length], v: [face.width - s, face.width] }
  }
}

/**
 * The stock's section by the plane w = 0 of `frame`, as the box of its (u, v), and the deepest
 * material below the plane (−w): general, from the frame alone (the box's edges cut by the plane).
 */
export function sectionIn(
  frame: Placement,
  stock: StockSize,
): { readonly lo: Vec2; readonly hi: Vec2; readonly below: number } {
  const corners: Vec3[] = []
  for (const x of [0, stock.length])
    for (const y of [0, stock.width])
      for (const z of [-stock.thickness, 0]) corners.push(unapplyPlacement(frame, [x, y, z]))
  const at: Vec2[] = []
  for (let a = 0; a < 8; a++)
    for (let b = a + 1; b < 8; b++) {
      // an edge of the box: the corners differ in one coordinate (bits of the index)
      if ([1, 2, 4].every((bit) => (a ^ b) !== bit)) continue
      const p = corners[a]!
      const q = corners[b]!
      if (p[2] === 0) at.push([p[0], p[1]])
      if ((p[2] < 0 && q[2] > 0) || (p[2] > 0 && q[2] < 0)) {
        const t = p[2] / (p[2] - q[2])
        at.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])])
      }
    }
  if (corners[7]![2] === 0) at.push([corners[7]![0], corners[7]![1]])
  const us = at.map((p) => p[0])
  const vs = at.map((p) => p[1])
  return {
    lo: [Math.min(...us), Math.min(...vs)],
    hi: [Math.max(...us), Math.max(...vs)],
    below: -Math.min(...corners.map((c) => c[2])),
  }
}

/**
 * DFM in the plane frame (SM-10b): the operation read from the corner of the plane's section
 * (positions shifted by the section's lowest (u, v)) and the section as its face, the deepest
 * material below the plane as the extent along `n`; `shift` takes markers back to the plane frame.
 */
export function planeLocal<O extends OperationGeometry>(
  op: O & { readonly plane: OperationPlane },
  stock: StockSize,
): { readonly op: O; readonly stock: StockSize; readonly shift: Vec2 } {
  const s = sectionIn(op.plane.frame, stock)
  const [u0, v0] = s.lo
  const move = (p: Vec2): Vec2 => [p[0] - u0, p[1] - v0]
  const local = { length: s.hi[0] - u0, width: s.hi[1] - v0, thickness: s.below }
  const moved =
    'center' in op
      ? { ...op, center: move(op.center as Vec2) }
      : 'shape' in op
        ? { ...op, shape: { ...op.shape, center: move(op.shape.center) } }
        : op
  return { op: moved as O, stock: local, shift: [u0, v0] }
}
