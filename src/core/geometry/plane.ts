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
import { convexHull } from './hull'
import { turnFrameBy, type RigidTurn } from '../stock/frames'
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

/** The edge of the base face the plane turns about, in the face frame (seen from outside). */
export const PLANE_HINGES = ['uMin', 'uMax', 'vMin', 'vMax'] as const
export type PlaneHinge = (typeof PLANE_HINGES)[number]

/**
 * DF890: the edge opposite `edge` of the face. A plane falls **toward** the edge opposite its
 * hinge (the face beyond the hinge goes into the stock), so `toward = oppositeEdge(hinge)` and back.
 * Doc: docs/plans/proposal-plane-placement.md#say-where-it-falls-not-where-it-turns
 */
export const oppositeEdge = (edge: PlaneHinge): PlaneHinge =>
  edge === 'uMin' ? 'uMax' : edge === 'uMax' ? 'uMin' : edge === 'vMin' ? 'vMax' : 'vMin'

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
  return turnFrameBy(faceFrame(plane.face, stock), planeHinge(plane, stock))
}

/**
 * The plane's turn (part frame): the face frame turned by `angle` (radians, right-handed about the
 * unit `axis`) about the hinge edge's line through `pivot` gives `planeFrame`. SM-10d: the virtual
 * operator's fixture turns the stock about this edge (Run's pose, a wrong angle about it).
 */
export function planeHinge(plane: PlaneGeometry, stock: StockSize): RigidTurn {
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
  return { axis, angle, pivot: applyPlacement(f, [at[0], at[1], 0]) }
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
 * DF890: the plane's section of the stock at a signed `offset` along its normal (plane frame:
 * w = offset, u and v as the plane's): the stock box clipped by that plane, a convex polygon of
 * 3–6 corners counter-clockwise about `n`, float64; empty when the plane misses the stock. At
 * offset 0 its corners are `planeSection`'s rectangle. A sloped floor's sheet is drawn through it.
 * Doc: docs/plans/proposal-plane-placement.md#draw-it-through-its-slope
 */
export function planeSectionAt(
  plane: PlaneGeometry,
  stock: StockSize,
  offset: number,
): readonly Vec2[] {
  return sectionPolygon(planeFrame(plane, stock), stock, offset)
}

/** The stock box cut by the plane w = `offset` of `frame`, as its (u, v) polygon (CCW). */
export function sectionPolygon(frame: Placement, stock: StockSize, offset: number): Vec2[] {
  const corners: Vec3[] = []
  for (const x of [0, stock.length])
    for (const y of [0, stock.width])
      for (const z of [-stock.thickness, 0]) corners.push(unapplyPlacement(frame, [x, y, z]))
  const scale = Math.max(stock.length, stock.width, stock.thickness, 1)
  const eps = 1e-9 * scale
  const at: Vec2[] = []
  const w = (c: Vec3) => c[2] - offset
  for (const c of corners) if (Math.abs(w(c)) <= eps) at.push([c[0], c[1]])
  for (let a = 0; a < 8; a++)
    for (let b = a + 1; b < 8; b++) {
      if ([1, 2, 4].every((bit) => (a ^ b) !== bit)) continue
      const p = corners[a]!
      const q = corners[b]!
      const wp = w(p)
      const wq = w(q)
      if ((wp < -eps && wq > eps) || (wp > eps && wq < -eps)) {
        const t = wp / (wp - wq)
        at.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])])
      }
    }
  // one point per corner (a box vertex on the plane is met by three edges)
  const pts: Vec2[] = []
  for (const p of at)
    if (!pts.some((q) => Math.abs(q[0] - p[0]) <= eps && Math.abs(q[1] - p[1]) <= eps)) pts.push(p)
  if (pts.length < 3) return []
  const cu = pts.reduce((s, p) => s + p[0], 0) / pts.length
  const cv = pts.reduce((s, p) => s + p[1], 0) / pts.length
  return pts.sort((p, q) => Math.atan2(p[1] - cv, p[0] - cu) - Math.atan2(q[1] - cv, q[0] - cu))
}

/**
 * DF918: the part of `box` (part frame) that stands above w = `floor` of `frame`, seen along the
 * frame's normal: a convex (u, v) polygon (CCW), empty when none does. A cut on a user plane down
 * to `floor` takes material of the box where its region meets it.
 */
export function boxAbove(frame: Placement, box: FrameBox, floor: number): readonly Vec2[] {
  const corners: Vec3[] = []
  for (const x of [box.lo[0], box.hi[0]])
    for (const y of [box.lo[1], box.hi[1]])
      for (const z of [box.lo[2], box.hi[2]]) corners.push(unapplyPlacement(frame, [x, y, z]))
  const at: Vec2[] = []
  for (let a = 0; a < 8; a++) {
    const p = corners[a]!
    if (p[2] > floor) at.push([p[0], p[1]])
    for (const bit of [1, 2, 4]) {
      const q = corners[a ^ bit]!
      if (p[2] >= floor || q[2] <= floor) continue
      const t = (floor - p[2]) / (q[2] - p[2])
      at.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])])
    }
  }
  const hull = convexHull(at)
  return hull.length < 3 ? [] : hull
}

/**
 * DF890: where a sloped floor lies along its plane's normal (mm, plane frame w): the floor
 * `slope` (in the base face's frame, `slope.ts` `SlopeFloor`) is parallel to the plane, so every
 * point of it has this w. The sheet drawn through a slope is `planeSectionAt` at it.
 */
export function slopeOffset(
  plane: PlaneGeometry,
  stock: StockSize,
  slope: { readonly z0: number },
): number {
  const p = applyPlacement(faceFrame(plane.face, stock), [0, 0, slope.z0])
  return unapplyPlacement(planeFrame(plane, stock), p)[2]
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
        : op.kind === 'line'
          ? // DF274: a Line's paths (and a split piece's cell)
            {
              ...op,
              paths: op.paths.map((p) => ({ ...p, center: move(p.center) })),
              ...(op.within === undefined
                ? {}
                : { within: { min: move(op.within.min), max: move(op.within.max) } }),
            }
          : op
  return { op: moved as O, stock: local, shift: [u0, v0] }
}

/**
 * The stock box's material along the line through `(u, v)` of `frame` along its `n`: the w range
 * [lo, hi] where the line is inside the box (part frame [0, L] × [0, W] × [−T, 0]); undefined
 * when the line misses it. Float64.
 */
export function columnIn(
  frame: Placement,
  stock: StockSize,
  u: number,
  v: number,
): readonly [number, number] | undefined {
  const p = applyPlacement(frame, [u, v, 0])
  const box: readonly (readonly [number, number])[] = [
    [0, stock.length],
    [0, stock.width],
    [-stock.thickness, 0],
  ]
  let lo = -Infinity
  let hi = Infinity
  for (let a = 0; a < 3; a++) {
    const d = frame.n[a]!
    const [b0, b1] = box[a]!
    if (Math.abs(d) < 1e-15) {
      if (p[a]! < b0 - 1e-9 || p[a]! > b1 + 1e-9) return undefined
      continue
    }
    const t0 = (b0 - p[a]!) / d
    const t1 = (b1 - p[a]!) / d
    lo = Math.max(lo, Math.min(t0, t1))
    hi = Math.min(hi, Math.max(t0, t1))
  }
  return lo <= hi + 1e-12 ? [lo, Math.max(lo, hi)] : undefined
}

/**
 * The highest and lowest w of the stock box inside the prism over the (u, v) box `[lo, hi]` of
 * `frame` (SM-10c, the stock top over an operation's region): the box clipped by the prism's four
 * planes is convex, so both lie at a vertex – every vertex is a meeting of three of the ten
 * planes, tried in turn (exact up to float rounding). Undefined when the prism misses the stock.
 */
export function stockWOver(
  frame: Placement,
  stock: StockSize,
  lo: Vec2,
  hi: Vec2,
): { readonly top: number; readonly bottom: number } | undefined {
  // plain copies: vectors that crossed the worker boundary make the loop below 4× slower
  const [o, U, V, N] = [frame.origin, frame.u, frame.v, frame.n].map((a): Vec3 => [
    a[0],
    a[1],
    a[2],
  ]) as [Vec3, Vec3, Vec3, Vec3]
  // half-spaces a·x ≤ b in the part frame
  const rows: { a: Vec3; b: number }[] = []
  const neg = (a: Vec3): Vec3 => [-a[0], -a[1], -a[2]]
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  rows.push({ a: [1, 0, 0], b: stock.length }, { a: [-1, 0, 0], b: 0 })
  rows.push({ a: [0, 1, 0], b: stock.width }, { a: [0, -1, 0], b: 0 })
  rows.push({ a: [0, 0, 1], b: 0 }, { a: [0, 0, -1], b: stock.thickness })
  // u(x) = (x − o)·U ≤ hi[0]  ⇔  U·x ≤ hi[0] + o·U
  rows.push({ a: U, b: hi[0] + dot(o, U) })
  rows.push({ a: neg(U), b: -lo[0] - dot(o, U) })
  rows.push({ a: V, b: hi[1] + dot(o, V) })
  rows.push({ a: neg(V), b: -lo[1] - dot(o, V) })
  const scale = Math.max(stock.length, stock.width, stock.thickness, 1)
  const tol = 1e-9 * scale
  let top = -Infinity
  let bottom = Infinity
  const n = rows.length
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++)
      for (let k = j + 1; k < n; k++) {
        const x = solve3(rows[i]!, rows[j]!, rows[k]!)
        if (x === undefined) continue
        if (!rows.every((r) => dot(r.a, x) <= r.b + tol)) continue
        const w = dot([x[0] - o[0], x[1] - o[1], x[2] - o[2]], N)
        if (w > top) top = w
        if (w < bottom) bottom = w
      }
  return top >= bottom ? { top, bottom } : undefined
}

/** The point on three planes a·x = b (Cramer's rule); undefined when they meet in no point. */
function solve3(
  p: { a: Vec3; b: number },
  q: { a: Vec3; b: number },
  r: { a: Vec3; b: number },
): Vec3 | undefined {
  const [a, b, c] = [p.a, q.a, r.a]
  const det =
    a[0] * (b[1] * c[2] - b[2] * c[1]) -
    a[1] * (b[0] * c[2] - b[2] * c[0]) +
    a[2] * (b[0] * c[1] - b[1] * c[0])
  if (Math.abs(det) < 1e-12) return undefined
  const d = (x: Vec3, y: Vec3, z: Vec3) =>
    x[0] * (y[1] * z[2] - y[2] * z[1]) -
    x[1] * (y[0] * z[2] - y[2] * z[0]) +
    x[2] * (y[0] * z[1] - y[1] * z[0])
  const col = (k: number): [Vec3, Vec3, Vec3] => {
    const put = (x: Vec3, rhs: number): Vec3 =>
      [k === 0 ? rhs : x[0], k === 1 ? rhs : x[1], k === 2 ? rhs : x[2]] as const
    return [put(a, p.b), put(b, q.b), put(c, r.b)]
  }
  return [d(...col(0)) / det, d(...col(1)) / det, d(...col(2)) / det]
}

/**
 * The material below the plane under a footprint (SM-10c, `aboveStockBottom`): the least depth
 * along −n from w = 0 to the stock's far side over the disc of `radius` about `center` (plane
 * frame). The depth to the far side is concave over the stock's footprint (the box's lower
 * envelope is convex), so its least lies at a vertex of a polygon about the disc: its 16-gon
 * around the disc is read at its vertices; vertices off the stock are left out. Undefined when
 * every vertex is off the stock.
 */
export function depthUnder(
  frame: Placement,
  stock: StockSize,
  center: Vec2,
  radius: number,
): number | undefined {
  const N = 16
  const R = radius / Math.cos(Math.PI / N)
  let least = Infinity
  for (let k = 0; k < N; k++) {
    const a = (2 * Math.PI * k) / N
    const c = columnIn(frame, stock, center[0] + R * Math.cos(a), center[1] + R * Math.sin(a))
    if (c === undefined) continue
    least = Math.min(least, -c[0])
  }
  return Number.isFinite(least) ? least : undefined
}

/**
 * A tilted setup's frame (stock model SM-10c): the plane's frame moved along `u`, `v` to the
 * corner of the stock's footprint seen from the plane (the box's lowest u and v), Z0 on the plane.
 * Generators work in it as in a face frame: the footprint is `[0, length] × [0, width]`, the
 * material reaches `thickness` below the plane and `top` above it. For a `uMin` or `vMin` hinge the
 * corner is the plane frame's own origin (the hinge's left or front end).
 * Doc: docs/architecture/stock-model.md#the-tilted-setup-plan
 */
export interface TiltGeometry {
  readonly plane: PlaneGeometry
  /** The frame in the part frame (float64): `n` the tool axis. */
  readonly frame: Placement
  /** Plane-frame (u, v) of the frame's origin: plane positions less this are frame positions. */
  readonly shift: Vec2
  /** The footprint (length along u, width along v) and the deepest material below the plane. */
  readonly stock: StockSize
  /** The stock's highest w above the plane (≥ 0). */
  readonly top: number
  /** The part's stock box (part frame [0, L] × [0, W] × [−T, 0]). */
  readonly part: StockSize
  /**
   * SM-10r: the turn that takes the base face's frame to the plane's (part frame; `planeHinge`):
   * the hinge edge is its source, the setup frame and Run's pose read it as a rigid turn.
   */
  readonly turn: RigidTurn
}

/** Snaps float noise of a corner to zero (a hinge corner computes as ±1e-15). */
const snap = (x: number): number => (Math.abs(x) < 1e-9 ? 0 : x)

export function tiltGeometry(plane: PlaneGeometry, stock: StockSize): TiltGeometry {
  const turn = planeHinge(plane, stock)
  const f = turnFrameBy(faceFrame(plane.face, stock), turn)
  const box = stockBoxIn(f, stock)
  const shift: Vec2 = [snap(box.lo[0]), snap(box.lo[1])]
  return {
    plane,
    frame: { origin: applyPlacement(f, [shift[0], shift[1], 0]), u: f.u, v: f.v, n: f.n },
    shift,
    stock: {
      length: box.hi[0] - shift[0],
      width: box.hi[1] - shift[1],
      thickness: -snap(box.lo[2]),
    },
    top: Math.max(0, snap(box.hi[2])),
    part: stock,
    turn,
  }
}
