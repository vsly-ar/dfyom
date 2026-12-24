/**
 * A tool's shape for the 3D view (hardening DF614): the half-section of the tool as it hangs below
 * the collet nut, flutes by type, shank up to the stickout, an optional collet nut stub. Heights
 * are measured up from the tool tip (height 0), so whatever draws it puts its origin at the tip.
 * Doc: docs/conventions/ui.md#tool-shape-df614-df615
 *
 * Pure and headless; mm and degrees.
 */
import type { Option } from '../../shared/result'
import type { Quantity } from '../quantity/quantity'
import { taperHeights, type Tool } from './tool'
import type { ToolType } from './tool.dto'

/** A point of a half-section: radius from the axis, height above the tip (mm). */
export type ProfilePoint = readonly [r: number, z: number]

/** The plain sizes the shape needs (mm, degrees); the optional ones as the library has them. */
export interface ToolShapeInput {
  readonly type: ToolType
  /** DC. */
  readonly diameter: number
  /** RE, bull nose only (flat 0 and ball DC/2 are the type's); a corner rounding mill's R. */
  readonly cornerRadius?: number
  /** LCF. */
  readonly fluteLength: number
  /** OAL: caps the stickout. */
  readonly overallLength?: number
  /** Absent: DC. */
  readonly shankDiameter?: number
  /** Length below the collet nut; absent: the flute length. */
  readonly stickout?: number
  /** SIG, drill only. */
  readonly pointAngle?: number
  /** Included angle, chamfer mill only. */
  readonly angle?: number
  /** Chamfer mill (0 or absent: pointed), tapered ball end mill (the ball Ø). */
  readonly tipDiameter?: number
  /** Per side, tapered ball end mill only. */
  readonly taperAngle?: number
  /** The collet nut: a stub above the stickout; absent: none drawn. */
  readonly nut?: { readonly diameter: number; readonly length: number }
}

export interface ToolShape {
  /** Equal for equal shapes (a cache key). */
  readonly key: string
  /** The cutting part: from the axis at the tip up to its top at the outer radius. */
  readonly flutes: readonly ProfilePoint[]
  /** From the flutes' top up to the stickout, closed on the axis; empty when the flutes reach it. */
  readonly shank: readonly ProfilePoint[]
  /** The collet nut stub from the stickout up, closed on the axis; absent without a nut. */
  readonly nut?: readonly ProfilePoint[]
  /** Tip to the nut face (the stickout as drawn). */
  readonly length: number
  /** The largest radius of the tool (not the nut). */
  readonly radius: number
  /** DC / 2: the cutting radius (the run scene's projection ring, DF672). */
  readonly cuttingRadius: number
  /** The shank's radius as the library has it; absent: unknown (no shank Ø given). */
  readonly shankRadius?: number
}

/** Arc points per quarter turn. */
const ARC_STEPS = 12
/** Smallest drawn size (mm): a zero or missing size never collapses the shape. */
const MIN = 0.05
const rad = (deg: number): number => (deg * Math.PI) / 180

/** Points of an arc about (cr, cz) of radius `r` from angle `a0` to `a1` (radians, 0 = +r). */
function arc(cr: number, cz: number, r: number, a0: number, a1: number): ProfilePoint[] {
  const n = Math.max(2, Math.ceil((Math.abs(a1 - a0) / (Math.PI / 2)) * ARC_STEPS))
  return Array.from({ length: n + 1 }, (_, i): ProfilePoint => {
    const a = a0 + ((a1 - a0) * i) / n
    return [cr + r * Math.cos(a), cz + r * Math.sin(a)]
  })
}

/** The cutting end by type: from (0, 0) up to the point where it reaches the radius R. */
function cuttingEnd(t: ToolShapeInput, R: number): ProfilePoint[] {
  switch (t.type) {
    // a brush at rest: its bristles as one block, the ferrule and shank above
    case 'brush':
    case 'flatEndMill':
      return [
        [0, 0],
        [R, 0],
      ]
    case 'bullNoseEndMill': {
      const re = Math.min(Math.max(t.cornerRadius ?? 0, 0), R)
      if (re <= 0)
        return [
          [0, 0],
          [R, 0],
        ]
      return [[0, 0], ...arc(R - re, re, re, -Math.PI / 2, 0)]
    }
    case 'ballEndMill':
      return arc(0, R, R, -Math.PI / 2, 0)
    case 'drill': {
      const half = rad(Math.min(Math.max(t.pointAngle ?? 118, 1), 179) / 2)
      return [
        [0, 0],
        [R, R / Math.tan(half)],
      ]
    }
    case 'chamferMill': {
      const half = rad(Math.min(Math.max(t.angle ?? 90, 1), 179) / 2)
      const rt = Math.min(Math.max((t.tipDiameter ?? 0) / 2, 0), R)
      const cone: ProfilePoint = [R, (R - rt) / Math.tan(half)]
      return rt > 0 ? [[0, 0], [rt, 0], cone] : [[0, 0], cone]
    }
    case 'cornerRoundingMill': {
      // EB6: the pilot's flat, the concave quarter round up to its top, the shoulder out to DC
      const rt = Math.min(Math.max((t.tipDiameter ?? 0) / 2, 0), R)
      const r = Math.min(Math.max(t.cornerRadius ?? MIN, MIN), Math.max(R - rt, MIN))
      const round = arc(rt + r, 0, r, Math.PI, Math.PI / 2)
      const top = round[round.length - 1]!
      return [[0, 0], ...round, ...(top[0] < R ? [[R, top[1]] as ProfilePoint] : [])]
    }
    case 'taperedBallEndMill': {
      const tip = Math.min(Math.max(t.tipDiameter ?? MIN, MIN), 2 * R)
      const theta = Math.min(Math.max(t.taperAngle ?? 1, 0.1), 89)
      const h = taperHeights(tip, theta, 2 * R)
      const r = tip / 2
      // the ball from the tip up to where the cone meets it, tangent
      const ball = arc(0, r, r, -Math.PI / 2, -rad(theta))
      return h.tangentRadius >= R ? ball : [...ball, [R, h.largeEnd]]
    }
  }
}

/** The profile up to height `top` (the part above cut off, the cut point added). */
function clip(points: readonly ProfilePoint[], top: number): ProfilePoint[] {
  const out: ProfilePoint[] = []
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!
    if (p[1] <= top) {
      out.push(p)
      continue
    }
    const q = points[i - 1]
    if (q !== undefined && q[1] < top) {
      const f = (top - q[1]) / (p[1] - q[1])
      out.push([q[0] + (p[0] - q[0]) * f, top])
    }
    break
  }
  return out
}

/** The tool's shape (`ToolShape`) from its sizes; sizes out of range are clamped, never refused. */
export function toolShape(t: ToolShapeInput): ToolShape {
  const R = Math.max(t.diameter / 2, MIN)
  const rs = Math.max((t.shankDiameter ?? t.diameter) / 2, MIN)
  const end = cuttingEnd(t, R)
  const endTop = end[end.length - 1]![1]
  const fluteTop = Math.max(t.fluteLength, endTop, MIN)
  const wanted = t.stickout ?? t.fluteLength
  const length = Math.max(
    t.overallLength !== undefined ? Math.min(wanted, t.overallLength) : wanted,
    MIN,
  )
  const fullFlutes: ProfilePoint[] = fluteTop > endTop ? [...end, [R, fluteTop]] : end
  const flutes = clip(fullFlutes, length)
  const shank: ProfilePoint[] = []
  if (length > fluteTop) {
    shank.push([R, fluteTop])
    // a 45° neck up to a wider shank; a step in to a narrower one
    if (rs > R)
      shank.push(
        ...clip(
          [
            [R, fluteTop],
            [rs, fluteTop + (rs - R)],
          ],
          length,
        ).slice(1),
      )
    else if (rs < R) shank.push([rs, fluteTop])
    const last = shank[shank.length - 1]!
    if (last[1] < length) shank.push([last[0], length])
    shank.push([0, length])
  } else {
    // the flutes reach the nut: closed on the axis there
    const last = flutes[flutes.length - 1]!
    flutes.push([0, last[1]])
  }
  const neck = shank.length > 0 ? shank[shank.length - 2]![0] : flutes[flutes.length - 2]![0]
  let nut: ProfilePoint[] | undefined
  if (t.nut !== undefined && t.nut.diameter > 0 && t.nut.length > 0) {
    const rn = Math.max(t.nut.diameter / 2, neck)
    const c = Math.min(t.nut.length * 0.2, rn * 0.15)
    nut = [
      [neck, length],
      [rn - c, length],
      [rn, length + c],
      [rn, length + t.nut.length],
      [0, length + t.nut.length],
    ]
  }
  const key = JSON.stringify([
    t.type,
    t.diameter,
    t.cornerRadius,
    t.fluteLength,
    t.overallLength,
    t.shankDiameter,
    t.stickout,
    t.pointAngle,
    t.angle,
    t.tipDiameter,
    t.taperAngle,
    t.nut?.diameter,
    t.nut?.length,
  ])
  return {
    key,
    flutes,
    shank,
    ...(nut === undefined ? {} : { nut }),
    length,
    radius: Math.max(R, length > fluteTop ? rs : 0),
    cuttingRadius: R,
    ...(t.shankDiameter !== undefined && t.shankDiameter > 0
      ? { shankRadius: t.shankDiameter / 2 }
      : {}),
  }
}

/** A library tool's shape at a stickout (mm), with its collet nut when the holder is known. */
export function toolShapeOf(
  tool: Tool,
  stickout: number,
  nut?: { readonly diameter: number; readonly length: number },
): ToolShape {
  const mm = (o: Option<Quantity>): number | undefined =>
    o.mapOr<number | undefined>(undefined, (q) => q.canonical)
  const opt = (k: keyof ToolShapeInput, v: number | undefined) =>
    v === undefined ? {} : { [k]: v }
  return toolShape({
    type: tool.type,
    diameter: tool.diameter.canonical,
    fluteLength: tool.fluteLength.canonical,
    overallLength: tool.overallLength.canonical,
    stickout,
    ...(tool.type === 'bullNoseEndMill'
      ? { cornerRadius: tool.effectiveCornerRadius.toNumber() }
      : tool.type === 'cornerRoundingMill'
        ? opt('cornerRadius', mm(tool.cornerRadius))
        : {}),
    ...opt('shankDiameter', mm(tool.shankDiameter)),
    ...opt('pointAngle', mm(tool.pointAngle)),
    ...opt('angle', mm(tool.angle)),
    ...opt('tipDiameter', mm(tool.tipDiameter)),
    ...opt('taperAngle', mm(tool.taperAngle)),
    ...(nut === undefined ? {} : { nut }),
  })
}
