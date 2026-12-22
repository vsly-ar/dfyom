/**
 * Sloped floors (hardening DF280) read in design terms: the hinge-distance range an operation's
 * region spans on its face, the material below its `on` surface, the floor's deepest point, and
 * the angle a new plane gets so a freshly sloped floor fits the stock (DF572).
 * Doc: docs/modes/sloped-floor.md#model
 *
 * Pure, headless.
 */
import { DIRECTION } from '../geometry/face'
import type { Vec2 } from '../geometry/model'
import type { PlaneHinge } from '../geometry/plane'
import { contourRange, hingeDistance, slopeFloor, type FaceSize } from '../geometry/slope'
import type { Stock } from '../library/stock'
import { shapeCentre } from './anchor'
import { isGeneralShape, type Operation, type Shape } from './operation'
import { slopeHinge } from './plane'
import type { SurfaceEntry, SurfaceTable } from './surfaces'

type Sloping = Extract<Operation, { kind: 'pocket' | 'facing' }>

/** DF572: the steepest angle a new plane of a sloped floor gets (degrees). */
export const NEW_SLOPE_ANGLE = 15

/** The hinge-distance range of an axis-aligned rectangle or a circle (its geometric centre). */
function analyticRange(s: Shape, dir: Vec2): [number, number] {
  const [cu, cv] = shapeCentre(s)
  return s.kind === 'circle'
    ? contourRange([cu, cv], { kind: 'circle', radius: s.diameter.canonical / 2 }, dir)
    : s.kind === 'rectangle'
      ? contourRange(
          [cu, cv],
          {
            kind: 'rectangle',
            length: s.length.canonical,
            width: s.width.canonical,
            cornerRadius: 0,
          },
          dir,
        )
      : [cu, cv]
}

/** The face an operation on `on` sees (u along `length`, v along `width`). */
export function faceOf(on: SurfaceEntry, stock: Stock): FaceSize {
  const d = DIRECTION[on.direction]
  return { length: stock[d.uSize].canonical, width: stock[d.vSize].canonical }
}

/**
 * The range of `dir · (u, v)` the operation's region spans (`dir` the hinge's, `hingeDistance`):
 * a facing's whole face or band, an axis-aligned rectangle or circle; undefined for a rotated or
 * named shape (the geometry reads those).
 */
export function slopeRange(
  op: Sloping,
  hinge: PlaneHinge,
  face: FaceSize,
): [number, number] | undefined {
  const { dir } = hingeDistance(hinge, face)
  if (op.kind === 'facing') {
    const r = op.region
    if (r === undefined)
      return [
        Math.min(0, dir[0] * face.length + dir[1] * face.width),
        Math.max(0, dir[0] * face.length + dir[1] * face.width),
      ]
    if (r.kind === 'band') {
      const w = r.width.canonical
      const box: [number, number, number, number] =
        r.edge === 'front'
          ? [0, face.length, 0, w]
          : r.edge === 'back'
            ? [0, face.length, face.width - w, face.width]
            : r.edge === 'left'
              ? [0, w, 0, face.width]
              : [face.length - w, face.length, 0, face.width]
      const centre: Vec2 = [(box[0] + box[1]) / 2, (box[2] + box[3]) / 2]
      return contourRange(
        centre,
        { kind: 'rectangle', length: box[1] - box[0], width: box[3] - box[2], cornerRadius: 0 },
        dir,
      )
    }
    return isGeneralShape(r.shape) ? undefined : analyticRange(r.shape, dir)
  }
  return isGeneralShape(op.shape) ? undefined : analyticRange(op.shape, dir)
}

/**
 * The material below the operation's `on` surface down to the opposite stock face (mm): a
 * pocket's `on` level plus the stock's extent; a facing's depth counts from its face.
 */
export const materialUnder = (op: Sloping, on: SurfaceEntry, stock: Stock): number =>
  stock[DIRECTION[on.direction].extent].canonical + (op.kind === 'facing' ? 0 : on.faceZ.toNumber())

/**
 * The sloped floor's deepest point below `on` (mm) over the operation's region; undefined when
 * flat, the plane or `on` is unknown, or the region is not known here (`slopeRange`).
 */
export function slopeDeepest(op: Sloping, table: SurfaceTable, stock: Stock): number | undefined {
  if (op.slope === undefined) return undefined
  const on = table.get(op.on).unwrapOr(undefined as unknown as SurfaceEntry)
  const tilt = table.planeTilt(op.slope)
  if (on === undefined || tilt === undefined) return undefined
  const face = faceOf(on, stock)
  const hinge = op.kind === 'pocket' ? slopeHinge(op, tilt) : tilt.hinge
  const range = slopeRange(op, hinge, face)
  if (range === undefined) return undefined
  return slopeFloor(hinge, tilt.angle, face, on.faceZ.toNumber(), op.depth.canonical, range).deepest
}

/**
 * DF1196: how far the sloped floor falls over the operation's region (mm): its deepest point lies
 * `depth + fall` below `on`, so a negative depth cuts nothing from `-fall` on. `bounds` are the
 * placed bounds of a rotated or named shape, which `slopeRange` does not know; undefined when flat
 * or without them.
 * Doc: docs/modes/sloped-floor.md#negative-depth-a-slope-that-runs-out-df1196
 */
export function slopeFall(
  op: Sloping,
  table: SurfaceTable,
  stock: Stock,
  bounds: { readonly min: Vec2; readonly max: Vec2 } | undefined,
): number | undefined {
  if (op.slope === undefined) return undefined
  const on = table.get(op.on).unwrapOr(undefined as unknown as SurfaceEntry)
  const tilt = table.planeTilt(op.slope)
  if (on === undefined || tilt === undefined) return undefined
  const face = faceOf(on, stock)
  const hinge = op.kind === 'pocket' ? slopeHinge(op, tilt) : tilt.hinge
  const range =
    slopeRange(op, hinge, face) ??
    (bounds === undefined ? undefined : boundsRange(bounds, hingeDistance(hinge, face).dir))
  if (range === undefined) return undefined
  return slopeFloor(hinge, tilt.angle, face, 0, 0, range).deepest
}

/**
 * DF1196: how far from its shallow end a sloped floor of a negative depth meets the surface it was
 * started from (mm, `|depth| / tan θ`): the run-out line. Undefined for any other floor.
 */
export function runOutDistance(op: Operation, table: SurfaceTable): number | undefined {
  if (op.kind !== 'pocket' && op.kind !== 'facing') return undefined
  if (op.slope === undefined || !(op.depth.canonical < 0)) return undefined
  const tilt = table.planeTilt(op.slope)
  return tilt === undefined
    ? undefined
    : -op.depth.canonical / Math.tan((tilt.angle * Math.PI) / 180)
}

/** The least and greatest of `dir · p` over a box; `dir` is along a face axis. */
const boundsRange = (
  { min, max }: { readonly min: Vec2; readonly max: Vec2 },
  dir: Vec2,
): [number, number] =>
  contourRange(
    [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2],
    { kind: 'rectangle', length: max[0] - min[0], width: max[1] - min[1], cornerRadius: 0 },
    dir,
  )

/**
 * DF572: the angle (whole degrees, 1 … `NEW_SLOPE_ANGLE`) a new plane hinged at `hinge` gets
 * when the user turns the operation's floor Sloped: the floor then falls by about half the
 * material left under its shallowest point across its region, so the first try fits a thin
 * stock. `NEW_SLOPE_ANGLE` when the region or `on` is not known here.
 */
export function fittingSlopeAngle(
  op: Sloping,
  table: SurfaceTable,
  stock: Stock,
  hinge: PlaneHinge,
): number {
  const on = table.get(op.on).unwrapOr(undefined as unknown as SurfaceEntry)
  if (on === undefined) return NEW_SLOPE_ANGLE
  const face = faceOf(on, stock)
  const range = slopeRange(op, hinge, face)
  if (range === undefined) return NEW_SLOPE_ANGLE
  // the floor's fall across the region at 45° is its span from the hinge (clipped to the face)
  const span = slopeFloor(hinge, 45, face, 0, 0, range).deepest
  if (!(span > 1e-9)) return NEW_SLOPE_ANGLE
  const room = (materialUnder(op, on, stock) - Math.max(0, op.depth.canonical)) / 2
  const angle = Math.floor((Math.atan(Math.max(0, room) / span) * 180) / Math.PI)
  return Math.max(1, Math.min(NEW_SLOPE_ANGLE, angle))
}

/**
 * DF890 (PP3): the stock edge of the operation's face its region lies nearest (face frame:
 * `uMin` left … `vMax` back, as a plane's hinge), the edge a new plane of its sloped floor falls
 * toward; undefined when two edges are as near (a centred region, a whole-face facing) or the
 * region or `on` is not known here: the new plane keeps the default hinge.
 * Doc: docs/plans/proposal-plane-placement.md#a-new-slopes-plane-falls-toward-its-edge
 */
export function nearestEdge(
  op: Sloping,
  table: SurfaceTable,
  stock: Stock,
): PlaneHinge | undefined {
  const on = table.get(op.on).unwrapOr(undefined as unknown as SurfaceEntry)
  if (on === undefined) return undefined
  const face = faceOf(on, stock)
  const u = slopeRange(op, 'uMin', face)
  const v = slopeRange(op, 'vMin', face)
  if (u === undefined || v === undefined) return undefined
  const gaps: [PlaneHinge, number][] = [
    ['uMin', u[0]],
    ['uMax', face.length - u[1]],
    ['vMin', v[0]],
    ['vMax', face.width - v[1]],
  ]
  const least = Math.min(...gaps.map((g) => g[1]))
  const at = gaps.filter((g) => g[1] - least < 1e-6)
  return at.length === 1 ? at[0]![0] : undefined
}
