/**
 * A chamfer at the bottom of a recess (hardening DF429): the chamfer mill's cone goes on widening
 * above the chamfer's rim, up to DC, so on the floor of a recess it can reach the recess wall.
 * Here: how far the tool reaches, and how far the one ring of a contour moves into the hole (its
 * tip deeper, the cone staying on the chamfer's) to keep off the wall. Pure, headless; the fit
 * rule (`recess`, tool-fit.ts), the plan's depths and both chamfer generators read it.
 * Doc: docs/modes/hole-slots-and-round-corners.md#keeping-the-cone-off-the-recess-wall-df429
 */

/** The recess around a chamfer, as `design/chamfer-recess.ts` finds it (mm). */
export interface ChamferRecess {
  /** Least distance from the chamfer's edge out to the recess wall. */
  readonly clearance: number
  /** The wall's height above the chamfer's face; absent = up through all the stock above it. */
  readonly height?: number
  /**
   * How far the edge can move into its hole and stay whole: the hole's radius, a slot's corner
   * radius. Absent = not at all (sharp corners, a core left in the hole).
   */
  readonly room?: number
  /** The hole's depth below the chamfer's face; absent = through. */
  readonly bore?: number
}

/** What the rules below read of a chamfer: its width at the face and its included angle (°). */
export interface RecessedBevel {
  readonly width: number
  readonly angle: number
  readonly recess?: ChamferRecess
  readonly tipLimit?: number
}

/** DF678: a tip `depth` below the chamfer's face keeps to a through hole's limit (none: always). */
export const tipWithin = (op: { readonly tipLimit?: number }, depth: number): boolean =>
  depth <= (op.tipLimit ?? Infinity) + 1e-9

interface Cone {
  readonly diameter: number
  readonly tipDiameter?: number
  /** Included angle (°); absent = the chamfer's. */
  readonly angle?: number
}

/** Sizes compare within this (mm), as every fit rule. */
const TOL = 0.01
/** The moved ring keeps at least this radius (mm): below it there is no ring to cut. */
const LEAST_RING = 0.1

const tanHalf = (angle: number): number => Math.tan((angle * Math.PI) / 360)

/**
 * The number of levels a bevel is cut in (E4a, DF142): 1 when the cutting edge c = (DC − dt) / 2
 * covers the width, else ⌈h / Δ⌉ with Δ = c / t − cusp; 0 without a cutting edge.
 */
export function bevelLevels(
  op: { readonly width: number; readonly angle: number },
  tool: Cone,
): number {
  const dt = tool.tipDiameter ?? 0
  const c = (tool.diameter - dt) / 2
  if (!(c > 0)) return 0
  if (op.width <= c + TOL) return 1
  const t = tanHalf(op.angle)
  const cusp = Math.max(0, c - dt) / (2 * t)
  return Math.ceil(op.width / t / (c / t - cusp) - 1e-9)
}

/**
 * How far beyond the chamfer's edge the tool reaches below the recess's top when it is contoured
 * as it would be without a recess: the cone `height` above the face, at most DC / 2 from the axis.
 * In levels the first one reaches farthest (its bevel ring is the outermost).
 */
export function contourReach(op: RecessedBevel, tool: Cone): number {
  const c = (tool.diameter - (tool.tipDiameter ?? 0)) / 2
  const t = tanHalf(op.angle)
  const z = op.width / t / Math.max(1, bevelLevels(op, tool))
  // the ring's axis (less the tip radius) beyond the edge, and its cone's reach from there
  const ring = op.width - z * t
  return ring + Math.min(c, (z + (op.recess?.height ?? Infinity)) * tanHalf(tool.angle ?? op.angle))
}

/**
 * How far (mm) the one contour ring moves into the hole, off its usual place (the tip on the
 * edge), so the tool keeps off the recess wall; its tip goes `recessDrop` deeper, so the cone still
 * lies on the chamfer's. 0 without a recess or when the usual ring clears it. Undefined when no
 * ring does: the hole has no room, its bottom is in the way, or the bevel needs levels.
 */
export function recessShift(op: RecessedBevel, tool: Cone): number | undefined {
  const r = op.recess
  if (r === undefined || contourReach(op, tool) <= r.clearance + TOL) return 0
  if (bevelLevels(op, tool) !== 1) return undefined
  const tip = (tool.tipDiameter ?? 0) / 2
  const shift = tool.diameter / 2 - tip - r.clearance
  if (tip + shift > (r.room ?? 0) - LEAST_RING) return undefined
  const depth = op.width / tanHalf(op.angle) + recessDrop(op, shift)
  return depth <= (r.bore ?? Infinity) + 1e-9 && tipWithin(op, depth) ? shift : undefined
}

/** How much deeper the tip goes for a ring moved by `shift` (mm). */
export const recessDrop = (op: { readonly angle: number }, shift: number): number =>
  shift / tanHalf(op.angle)

/** A round chamfer as a bevel with its recess. */
export const roundBevel = (c: {
  readonly edgeDiameter: number
  readonly diameter: number
  readonly angle: number
  readonly recess?: ChamferRecess
  readonly tipLimit?: number
}): RecessedBevel => ({
  width: (c.diameter - c.edgeDiameter) / 2,
  angle: c.angle,
  ...(c.recess === undefined ? {} : { recess: c.recess }),
  ...(c.tipLimit === undefined ? {} : { tipLimit: c.tipLimit }),
})

/** How far beyond the edge a tool plunged at the centre of a round chamfer reaches (mm). */
export function plungeReach(
  c: {
    readonly edgeDiameter: number
    readonly diameter: number
    readonly angle: number
    readonly recess?: ChamferRecess
  },
  tool: Cone,
): number {
  const cone = c.diameter / 2 + (c.recess?.height ?? Infinity) * tanHalf(tool.angle ?? c.angle)
  return Math.min(tool.diameter / 2, cone) - c.edgeDiameter / 2
}

/** Whether a tool plunged at the centre keeps off the recess wall (true without a recess). */
export const plungeClears = (c: Parameters<typeof plungeReach>[0], tool: Cone): boolean =>
  c.recess === undefined || plungeReach(c, tool) <= c.recess.clearance + TOL
