/**
 * Fold (hardening DF274): the development of a user plane hinged on an edge of a stock face into
 * that face's frame. The plane is turned about the hinge into the face's plane, beyond the hinge:
 * a rigid 2D map D(p) = R(θ)(p − b₀) + a₀ from the plane frame to the face frame (both frames
 * right-handed with `n` out of the material, so D is a rotation, never a mirror). A pattern laid
 * out in the face frame over the face rectangle ∪ D(section) continues over the fold.
 * Doc: docs/modes/patterns.md#development
 *
 * Pure float64, headless.
 */
import { faceFrame, localStock, type Direction, type StockSize } from './face'
import { unapplyPlacement, applyPlacement, type Vec2, type Vec3 } from './model'
import { planeFrame, planeSection, type PlaneGeometry } from './plane'
import { maxOf, minOf } from '../../shared/long-arrays'

/** An axis-aligned rectangle of a 2D frame. */
export interface FoldRect {
  readonly min: [number, number]
  readonly max: [number, number]
}

/** A rigid 2D map p ↦ R(rotation) · p + offset (rotation in degrees, a multiple of 90°). */
export interface Rigid2 {
  readonly rotation: number
  readonly offset: [number, number]
}

/** A face and a plane hinged on its edge, developed into the face's frame. */
export interface Development {
  /** The face rectangle (face frame). */
  readonly home: FoldRect
  /** D(the plane's section): the plane's part, developed (face frame), beyond the hinge. */
  readonly flap: FoldRect
  /** home ∪ flap: one rectangle (the hinge is a whole edge of both). */
  readonly area: FoldRect
  /** The plane's face rectangle in its own frame (`[0, 0]`–`[L, W]` of its base face). */
  readonly planeRect: FoldRect
  /** D⁻¹: developed (face frame) → plane frame. */
  readonly back: Rigid2
}

/** Why a plane does not fold over a face (rule names of the doc). */
export type FoldRefusal = 'foldHinge'

const EPS = 1e-6

/** p ↦ R(deg) · p + offset. */
export function applyRigid(t: Rigid2, p: readonly [number, number]): Vec2 {
  const a = (t.rotation * Math.PI) / 180
  const c = Math.round(Math.cos(a) * 1e12) / 1e12
  const s = Math.round(Math.sin(a) * 1e12) / 1e12
  return [c * p[0] - s * p[1] + t.offset[0] + 0, s * p[0] + c * p[1] + t.offset[1] + 0]
}

/** The inverse of a rigid map. */
export function invertRigid(t: Rigid2): Rigid2 {
  const r: Rigid2 = { rotation: -t.rotation, offset: [0, 0] }
  const o = applyRigid(r, t.offset)
  return { rotation: normDeg(-t.rotation), offset: [-o[0] + 0, -o[1] + 0] }
}

const normDeg = (d: number): number => {
  const x = ((Math.round(d) % 360) + 360) % 360
  return x === 0 ? 0 : x
}

function rectOf(points: readonly Vec2[]): FoldRect {
  const xs = points.map((p) => p[0])
  const ys = points.map((p) => p[1])
  const r = (x: number) => Math.round(x * 1e9) / 1e9 + 0
  return {
    min: [r(minOf(xs)), r(minOf(ys))],
    max: [r(maxOf(xs)), r(maxOf(ys))],
  }
}

/** The hinge edge's ends in the plane frame (on the base face's edge, w = 0). */
function hingeEnds(plane: PlaneGeometry, stock: StockSize): [Vec2, Vec2] {
  const f = localStock(plane.face, stock)
  switch (plane.hinge) {
    case 'uMin':
      return [
        [0, 0],
        [0, f.width],
      ]
    case 'uMax':
      return [
        [f.length, 0],
        [f.length, f.width],
      ]
    case 'vMin':
      return [
        [0, 0],
        [f.length, 0],
      ]
    case 'vMax':
      return [
        [0, f.width],
        [f.length, f.width],
      ]
  }
}

/**
 * The development of `plane` into the face of `direction` (its face frame at the stock face), or
 * the refusal: the hinge must be a whole edge of the face rectangle and the developed plane must
 * lie beyond it (a plane of the face itself folds onto the face: `foldHinge`).
 */
export function develop(
  direction: Direction,
  plane: PlaneGeometry,
  stock: StockSize,
): Development | FoldRefusal {
  const A = faceFrame(direction, stock)
  const P = planeFrame(plane, stock)
  const face = localStock(direction, stock)
  const home: FoldRect = { min: [0, 0], max: [face.length, face.width] }
  const [b0, b1] = hingeEnds(plane, stock)
  const inA = (b: Vec2): Vec3 => unapplyPlacement(A, applyPlacement(P, [b[0], b[1], 0]))
  const a0 = inA(b0)
  const a1 = inA(b1)
  if (Math.abs(a0[2]) > EPS || Math.abs(a1[2]) > EPS) return 'foldHinge'
  // the hinge must be a whole edge of the face rectangle
  const onEdge = (k: 0 | 1, x: number) => Math.abs(a0[k] - x) <= EPS && Math.abs(a1[k] - x) <= EPS
  const other = (k: 0 | 1) => (k === 0 ? 1 : 0)
  const whole = ([0, 1] as const).some((k) => {
    if (!(onEdge(k, home.min[k]) || onEdge(k, home.max[k]))) return false
    const o = other(k)
    const lo = Math.min(a0[o], a1[o])
    const hi = Math.max(a0[o], a1[o])
    return Math.abs(lo - home.min[o]) <= EPS && Math.abs(hi - home.max[o]) <= EPS
  })
  if (!whole) return 'foldHinge'
  const angle = (p: Vec2, q: readonly [number, number]) =>
    (Math.atan2(q[1] - p[1], q[0] - p[0]) * 180) / Math.PI
  const theta = normDeg(angle([a0[0], a0[1]], [a1[0], a1[1]]) - angle(b0, b1))
  const turn: Rigid2 = { rotation: theta, offset: [0, 0] }
  const rb0 = applyRigid(turn, b0)
  const D: Rigid2 = { rotation: theta, offset: [a0[0] - rb0[0] + 0, a0[1] - rb0[1] + 0] }
  const sec = planeSection(plane, stock)
  const corners: Vec2[] = [
    [sec.u[0], sec.v[0]],
    [sec.u[1], sec.v[0]],
    [sec.u[1], sec.v[1]],
    [sec.u[0], sec.v[1]],
  ]
  const flap = rectOf(corners.map((c) => applyRigid(D, c)))
  // beyond the hinge: the flap meets the face rectangle along the hinge only
  const overlap = ([0, 1] as const).every(
    (k) => Math.min(flap.max[k], home.max[k]) - Math.max(flap.min[k], home.min[k]) > EPS,
  )
  if (overlap) return 'foldHinge'
  const area = rectOf([home.min, home.max, flap.min, flap.max])
  const pf = localStock(plane.face, stock)
  return {
    home,
    flap,
    area,
    planeRect: { min: [0, 0], max: [pf.length, pf.width] },
    back: invertRigid(D),
  }
}
