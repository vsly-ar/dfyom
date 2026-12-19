// The coordinate tool's frames (hardening DF616–DF618): a point picked in a view, read in the
// frame the mode works in. The 3D view's scene is the part frame, or (DF306, DF560) the part posed
// in a setup's frame; Design reads the part frame, Plan and Run the setup's work coordinates (its
// WCS, origin at the work zero), Run also the machine coordinates once the controller's work
// offset is known. Pins are kept in the part frame, so one pin reads right in every mode. Pure.
// Doc: docs/conventions/ui.md#coordinates-df616df619
import { applyPlacement, unapplyPlacement, type Placement, type Vec3 } from './model'

/** Which frame a point's main reading is in: the part's (Design) or the setup's WCS. */
export type CoordinateFrameKind = 'part' | 'work'

/** What a view knows of its frames. */
export interface CoordinateContext {
  readonly frame: CoordinateFrameKind
  /**
   * The scene's pose (`RunScene.pose`, part frame): the scene draws the part in this frame, so a
   * scene point is `unapplyPlacement(pose, part)`. Absent: the scene is the part frame.
   */
  readonly pose?: Placement | null | undefined
  /** The setup's WCS in the part frame (`RunScene.frame`); absent with `work`: identity. */
  readonly wcs?: Placement | null | undefined
  /**
   * Run (DF69): Z0 set on a surface this far below the setup's stock top (the host's `zeroLevel`):
   * the controller's work Z is the setup frame's Z minus it. Absent: 0.
   */
  readonly zeroLevel?: number | undefined
  /**
   * Run: the controller's work coordinate offset, `MPos − WPos` (mm), while connected; absent:
   * machine coordinates unknown.
   */
  readonly machineOffset?: Vec3 | null | undefined
  /**
   * Design with a part frame (stock and part PF2): part zero in the scene (the frame's front-left
   * top corner, stock coordinates); absent: the scene's origin.
   */
  readonly partZero?: Vec3 | null | undefined
}

/** A point's reading: its main frame and, when known, machine coordinates. */
export interface PointCoordinates {
  readonly frame: CoordinateFrameKind
  /** In `frame` (mm). */
  readonly at: Vec3
  /** Machine coordinates (G53, mm); absent when the work offset is unknown. */
  readonly machine?: Vec3
}

/** A scene point in the part frame (undoes the pose). */
export function sceneToPart(p: Vec3, pose?: Placement | null): Vec3 {
  return pose ? applyPlacement(pose, p) : [p[0], p[1], p[2]]
}

/** A part-frame point where the (posed) scene draws it. */
export function partToScene(p: Vec3, pose?: Placement | null): Vec3 {
  return pose ? unapplyPlacement(pose, p) : [p[0], p[1], p[2]]
}

/** A part-frame point read in the context's frames. */
export function pointCoordinates(part: Vec3, ctx: CoordinateContext): PointCoordinates {
  if (ctx.frame === 'part') {
    const z = ctx.partZero
    return {
      frame: 'part',
      at: clean(z ? [part[0] - z[0], part[1] - z[1], part[2] - z[2]] : part),
    }
  }
  const s = ctx.wcs ? unapplyPlacement(ctx.wcs, part) : part
  const at: Vec3 = [s[0], s[1], s[2] - (ctx.zeroLevel ?? 0)]
  const o = ctx.machineOffset
  return {
    frame: 'work',
    at: clean(at),
    ...(o ? { machine: clean([at[0] + o[0], at[1] + o[1], at[2] + o[2]]) } : {}),
  }
}

/** No float dust or negative zero: values within 1e-9 of a 1e-6 step are snapped to it. */
function clean(p: Vec3): Vec3 {
  const c = (v: number) => {
    const r = Math.round(v * 1e6) / 1e6
    const x = Math.abs(v - r) < 1e-9 ? r : v
    return x === 0 ? 0 : x
  }
  return [c(p[0]), c(p[1]), c(p[2])]
}
