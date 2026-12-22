/**
 * Sloped floors (hardening DF280): a pocket's or facing's floor parallel to a user plane, in the
 * operation's face frame. The plane gives the tilt and the direction the floor falls (away from
 * its hinge edge); the operation's depth is read at the floor's shallowest point in its region.
 * Doc: docs/modes/sloped-floor.md#model
 *
 * Pure float64 helpers, headless.
 */
import type { Element, Region } from './2d/model'
import { oppositeEdge, type PlaneHinge } from './plane'
import type { Contour, Vec2 } from './model'

/**
 * DF572 (SF8, breakout): how far below the stock bottom a sloped floor's cut goes where its plane
 * runs out through the bottom (mm): the through cuts' default breakthrough. The clearing's levels
 * and the slope finish's tool tip stop there.
 * Doc: docs/modes/sloped-floor.md#model
 */
export const SLOPE_BREAKOUT = 0.5

/** A sloped floor in the face frame: z = z0 + gradient · (u, v). */
export interface SlopeFloor {
  readonly gradient: Vec2
  readonly z0: number
  /** DF1196: it starts above the operation's surface and runs out in it (a negative depth). */
  readonly runsOut?: true
}

/** The face axes a mirrored Clones instance's slope is mirrored in (both: a half turn). */
export type SlopeFlip = 'u' | 'v' | 'uv'

/**
 * Sides of a face (its stock edges, as a plane's hinge) seen from an instance mirrored in `flip`:
 * the opposite ones along its axes. Its own inverse.
 * Doc: docs/modes/clones-mirror.md#slopes-and-the-flip-switch-df1194
 */
export const flippedSide = (side: PlaneHinge, flip: SlopeFlip | undefined): PlaneHinge =>
  flip?.includes(side.charAt(0)) === true ? oppositeEdge(side) : side

/** The face's size seen from its direction (u along `length`, v along `width`). */
export interface FaceSize {
  readonly length: number
  readonly width: number
}

/**
 * The distance from the hinge edge into the face as `dir · (u, v) + c`: uMin u, uMax L − u,
 * vMin v, vMax W − v.
 */
export function hingeDistance(
  hinge: PlaneHinge,
  face: FaceSize,
): { readonly dir: Vec2; readonly c: number } {
  switch (hinge) {
    case 'uMin':
      return { dir: [1, 0], c: 0 }
    case 'uMax':
      return { dir: [-1, 0], c: face.length }
    case 'vMin':
      return { dir: [0, 1], c: 0 }
    case 'vMax':
      return { dir: [0, -1], c: face.width }
  }
}

/** The face's extent across the hinge (the largest distance from it). */
export const hingeAcross = (hinge: PlaneHinge, face: FaceSize): number =>
  hinge === 'uMin' || hinge === 'uMax' ? face.length : face.width

/** The least and greatest of `dir · p` over the elements' points (arcs exact). */
function elementsRange(elements: readonly Element[], dir: Vec2, out: [number, number]): void {
  const dot = (p: Vec2) => p[0] * dir[0] + p[1] * dir[1]
  const take = (x: number) => {
    out[0] = Math.min(out[0], x)
    out[1] = Math.max(out[1], x)
  }
  for (const e of elements) {
    take(dot(e.a))
    take(dot(e.b))
    if (e.kind !== 'arc') continue
    const r = Math.hypot(e.a[0] - e.centre[0], e.a[1] - e.centre[1])
    const a0 = Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0])
    const a1 = Math.atan2(e.b[1] - e.centre[1], e.b[0] - e.centre[0])
    const full = e.a[0] === e.b[0] && e.a[1] === e.b[1]
    // the arc's sweep from a0, counter-clockwise (a clockwise arc is the same set from b)
    const from = e.ccw ? a0 : a1
    let sweep = e.ccw ? a1 - a0 : a0 - a1
    while (sweep <= 0) sweep += 2 * Math.PI
    for (const sign of [1, -1]) {
      const at = Math.atan2(sign * dir[1], sign * dir[0])
      let t = at - from
      while (t < 0) t += 2 * Math.PI
      if (full || t <= sweep) take(dot(e.centre) + sign * r)
    }
  }
}

/** The least and greatest of `dir · p` over a region's outer loops. */
export function regionRange(region: Region, dir: Vec2): [number, number] {
  const out: [number, number] = [Infinity, -Infinity]
  for (const piece of region.pieces) elementsRange(piece.outer.elements, dir, out)
  return out
}

/** The least and greatest of `dir · p` over a placed contour (centre + contour). */
export function contourRange(center: Vec2, contour: Contour, dir: Vec2): [number, number] {
  const c = center[0] * dir[0] + center[1] * dir[1]
  switch (contour.kind) {
    case 'rectangle': {
      const h = (Math.abs(dir[0]) * contour.length + Math.abs(dir[1]) * contour.width) / 2
      return [c - h, c + h]
    }
    case 'circle':
      return [c - contour.radius, c + contour.radius]
    case 'region': {
      const [lo, hi] = regionRange(contour.region, dir)
      return [c + lo, c + hi]
    }
    case 'path': {
      const out: [number, number] = [Infinity, -Infinity]
      elementsRange(contour.path.elements, dir, out)
      return [c + out[0], c + out[1]]
    }
  }
}

/**
 * The sloped floor of an operation whose region spans `range` of `dir · p` (the hinge distance's
 * linear part): the distance is clipped to the face (0 … its extent across the hinge), the floor
 * is `depth` below `onZ` at the least distance and falls at `angle` (degrees) beyond it.
 */
export function slopeFloor(
  hinge: PlaneHinge,
  angle: number,
  face: FaceSize,
  onZ: number,
  depth: number,
  range: readonly [number, number],
): SlopeFloor & { readonly deepest: number } {
  const { dir, c } = hingeDistance(hinge, face)
  const across = hingeAcross(hinge, face)
  const clip = (d: number) => Math.min(across, Math.max(0, d))
  const d0 = clip(range[0] + c)
  const d1 = clip(range[1] + c)
  const g = Math.tan((angle * Math.PI) / 180)
  // z = onZ − depth − g (dir · p + c − d0)
  return {
    gradient: [-g * dir[0], -g * dir[1]],
    z0: onZ - depth - g * (c - d0),
    deepest: depth + g * (d1 - d0),
  }
}

/** The floor's z at (u, v). */
export const slopeZ = (s: SlopeFloor, p: Vec2): number =>
  s.z0 + s.gradient[0] * p[0] + s.gradient[1] * p[1]

/** The floor's slope (rise per mm, ≥ 0) and its unit uphill direction in the face frame. */
export function slopeUphill(s: SlopeFloor): { readonly g: number; readonly up: Vec2 } {
  const g = Math.hypot(s.gradient[0], s.gradient[1])
  return { g, up: g === 0 ? [0, 1] : [s.gradient[0] / g, s.gradient[1] / g] }
}
