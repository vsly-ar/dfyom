/**
 * The walls around a chamfer (hardening DF429, DF679): a chamfer mill's cone goes on widening above
 * the chamfer's rim, up to DC, so on the floor of a recess or a pocket it can reach a wall. Here:
 * where a tool meets a wall, how high the cone may widen, how far the one ring of a contour moves
 * into the hole (its tip deeper, the cone staying on the chamfer's) and how deep the first level of
 * a bevel cut in levels goes (DF680) to keep off it. Pure, headless; the fit rule (`recess`,
 * tool-fit.ts), the plan's depths and both chamfer generators read it.
 * Doc: docs/modes/hole-slots-and-round-corners.md#keeping-the-cone-off-the-recess-wall-df429,
 * docs/modes/hole-slots-and-round-corners.md#the-walls-around-a-chamfer-df679
 */
import { SIDE_RAMP } from './loop-sides'
import type { Vec2 } from './model'

/**
 * One wall around a chamfer (mm). A wall farther out that reaches higher is a wall of its own
 * (DF679): the tool keeps off every one.
 */
export interface RecessWall {
  /** Least distance from the chamfer's edge out to the wall. */
  readonly clearance: number
  /** The wall's height above the chamfer's face; absent = up through all the stock above it. */
  readonly height?: number
  /** Its floor fillet: the radius, and the foot's height above the chamfer's face. */
  readonly fillet?: { readonly radius: number; readonly from: number }
  /** An outside edge's wall on the far side of the air beside it (the other side of a slot). */
  readonly across?: true
  /** DF709: a wall ahead of the place where a run along single sides or a groove ends. */
  readonly ahead?: AheadWall
  /**
   * DF709: the wall stands beside a ramp past a rounded corner: only a tool that still goes up
   * there meets it, its tip that much higher.
   */
  readonly ramp?: RampPlace
}

/**
 * DF709: a place on a ramp: how far along the edge it is (mm), and how far the edge has turned
 * towards the air by then (radians): an axis that far inside the turns has a shorter way.
 */
export interface RampPlace {
  readonly along: number
  readonly turn: number
  /** On a rounded corner: its radius. An axis farther into the air never comes beside it (DF714). */
  readonly room?: number
}

/**
 * DF709: a wall seen from the end of an open run (mm): how far ahead it begins, and from where to
 * where it lies across the run, counted from the edge into the material (negative: over the air).
 */
export interface AheadWall {
  readonly along: number
  readonly from: number
  readonly to: number
  /** The tool runs on past the end (a convex corner), by `runOutOf`. */
  readonly runOut?: true
  /**
   * DF714: the run ends at an inside corner: an axis farther into the air than the corner's radius
   * `room` (0: sharp) stops short of the end by `short` for every mm more.
   */
  readonly corner?: { readonly room: number; readonly short: number }
}

/** How far a run goes on straight past a convex corner (mm): DC / 2 + width + 1. */
export const runOutOf = (diameter: number, width: number): number => diameter / 2 + width + 1

/** The walls around a chamfer, as `chamfer-walls.ts` finds them: the nearest one (mm). */
export interface ChamferRecess extends RecessWall {
  /** The others: farther out and higher, or with a floor fillet of their own. */
  readonly more?: readonly RecessWall[]
  /** Of a corner lift (E4a): the walls around the mitres' ends, their clearance from there. */
  readonly mitre?: readonly RecessWall[]
  /**
   * How far the edge can move into its hole and stay whole: the hole's radius, a slot's corner
   * radius. Absent = not at all (sharp corners, a core left in the hole).
   */
  readonly room?: number
  /** The hole's depth below the chamfer's face; absent = through. */
  readonly bore?: number
  /** DF714: of a fillet whose edge lies on a sloped face: the face and the round beside it. */
  readonly slope?: readonly FilletRay[]
}

/**
 * DF714: the finished part along one line from a fillet's edge straight into the material, as far as
 * one face goes (`fillet-rays.ts`; mm, the chamfer's face frame).
 */
export interface FilletRay {
  /** The place on the edge, and the way into the material (unit). */
  readonly at: Vec2
  readonly into: Vec2
  /** The height of the round's top at `at`, and how much of it a ramp there makes. */
  readonly edge: number
  readonly up: number
  /** How far into the air `at` is the edge's nearest point: an axis farther out stands elsewhere. */
  readonly room: number
  /** Where along the ray the face lies, its height at the ray's start and its rise along it. */
  readonly from: number
  readonly to: number
  readonly face: number
  readonly rise: number
  /** The face's slope (mm per mm), whichever way it goes. */
  readonly steep: number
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

export interface Cone {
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

/** Half of what the cutting edge spans across: (DC − dt) / 2 (mm). */
const edgeSpan = (tool: Cone): number => (tool.diameter - (tool.tipDiameter ?? 0)) / 2

/** The most one level of a bevel may go below the one before (E4a): Δ = c / t − cusp (mm). */
export function levelStep(op: { readonly angle: number }, tool: Cone): number {
  const c = edgeSpan(tool)
  const t = tanHalf(op.angle)
  return c / t - Math.max(0, c - (tool.tipDiameter ?? 0)) / (2 * t)
}

/**
 * The number of levels a bevel is cut in (E4a, DF142): 1 when the cutting edge c = (DC − dt) / 2
 * covers the width, else ⌈h / Δ⌉ with Δ = c / t − cusp; 0 without a cutting edge.
 */
export function bevelLevels(
  op: { readonly width: number; readonly angle: number },
  tool: Cone,
): number {
  const c = edgeSpan(tool)
  if (!(c > 0)) return 0
  if (op.width <= c + TOL) return 1
  return Math.ceil(op.width / tanHalf(op.angle) / levelStep(op, tool) - 1e-9)
}

// ── where a tool meets a wall ────────────────────────────────────────────────────────────────

/** Where a tool stands at a chamfer: its axis' offset from the edge into the air, its tip depth. */
export interface ToolStand {
  readonly offset: number
  readonly depth: number
}

/** A tool's radius (mm) `h` above its tip. */
export type HalfWidth = (h: number) => number

/** A chamfer mill's radius: the cone over its tip, then the body, DC / 2. */
function coneHalfWidth(tool: Cone, angle: number): HalfWidth {
  const t = tanHalf(tool.angle ?? angle)
  const tip = (tool.tipDiameter ?? 0) / 2
  return (h) => Math.min(tool.diameter / 2, tip + h * t)
}

/** Whether the tool passes the wall along the edge itself, not at or past an end of its run. */
const isBeside = (w: RecessWall): boolean => w.ahead === undefined && w.ramp === undefined

export const wallsOf = (r: ChamferRecess | undefined): readonly RecessWall[] =>
  r === undefined ? [] : [r, ...(r.more ?? [])]

/** Steps a floor fillet is read in. */
const FILLET_STEPS = 32

interface WallPoint {
  readonly y: number
  readonly clearance: number
  /** 1: beyond the edge from the axis; −1: across the air, which the axis' offset brings nearer. */
  readonly side: 1 | -1
  readonly ahead?: AheadWall
  readonly ramp?: RampPlace
}

/**
 * The points of a wall a tool can meet first, as heights above the chamfer's face with the wall's
 * clearance there: its top (a tool only widens upwards), and its floor fillet from the foot up.
 */
function wallPoints(w: RecessWall): WallPoint[] {
  const top = w.height ?? Infinity
  const side = w.across === true ? -1 : 1
  const ramp = w.ramp === undefined ? {} : { ramp: w.ramp }
  // `inset`: how far the fillet comes out of the wall
  const at = (y: number, inset: number): WallPoint => ({
    y,
    clearance: w.clearance - inset,
    side,
    ...ramp,
    ...(w.ahead === undefined
      ? {}
      : {
          ahead: {
            ...w.ahead,
            along: w.ahead.along - inset,
            from: w.ahead.from - inset,
            to: w.ahead.to + inset,
          },
        }),
  })
  const out: WallPoint[] = [at(top, 0)]
  if (w.fillet !== undefined) {
    const { radius: r, from } = w.fillet
    // from the chamfer's face up: a foot below it starts within the round
    const foot = Math.min(r, Math.max(0, -from))
    for (let i = 0; i <= FILLET_STEPS; i++) {
      const up = foot + ((r - foot) * i) / FILLET_STEPS
      if (from + up <= top)
        out.push(at(from + up, r - Math.sqrt(Math.max(0, r * r - (r - up) ** 2))))
    }
  }
  return out
}

/** A wall a tool goes into: how far beyond the chamfer's edge the tool and the wall are there. */
export interface WallHit {
  readonly reach: number
  readonly clearance: number
}

/**
 * The wall a tool standing at `stands` goes deepest into (by more than 0.01 mm); undefined when it
 * keeps off every wall. Going round the edge the axis passes the wall's nearest point straight
 * across the edge, so the tool meets the wall exactly when its radius there, less the axis' offset
 * into the air, is more than the clearance. Where a run ends it passes nothing: a wall ahead is as
 * far as it lies from the axis' last place, `runOut` past the end at a convex corner.
 */
export function wallHit(
  walls: readonly RecessWall[],
  stands: readonly ToolStand[],
  halfWidth: HalfWidth,
  runOut: number,
): WallHit | undefined {
  let into = TOL
  let worst: WallHit | undefined
  for (const { y, clearance, side, ahead, ramp } of walls.flatMap(wallPoints))
    for (const s of stands) {
      if (s.offset > (ramp?.room ?? Infinity) + TOL) continue
      const up = ramp === undefined ? 0 : Math.max(0, ramp.along - s.offset * ramp.turn)
      const depth = s.depth - up / SIDE_RAMP
      if (ramp !== undefined && depth <= 0) continue
      const h = halfWidth(depth + y)
      const hit =
        ahead === undefined
          ? { reach: h - side * s.offset, clearance }
          : { reach: h, clearance: aheadDistance(ahead, s.offset, runOut) }
      if (hit.reach - hit.clearance <= into) continue
      into = hit.reach - hit.clearance
      worst = hit
    }
  return worst
}

/**
 * How far a wall ahead is from an axis `offset` into the air, at the end of its run. A ring within
 * the material (a level's, `offset` < 0) goes on that much past an inside corner; one in the air
 * stops short of it. Before a run-out such a ring ends no later than the edge does.
 */
function aheadDistance(w: AheadWall, offset: number, runOut: number): number {
  const short = w.corner === undefined ? 0 : w.corner.short * Math.max(0, offset - w.corner.room)
  const past = w.runOut === true ? runOut : Math.max(0, -offset)
  const along = Math.max(0, w.along - past) + short
  return Math.hypot(along, Math.max(0, w.from + offset, -offset - w.to))
}

// ── a contoured bevel ────────────────────────────────────────────────────────────────────────

/**
 * The wall a chamfer mill would go into contouring the bevel as it does without walls: the one
 * ring, or the first level's bevel ring (it reaches farthest); else the one a corner lift's end
 * would, the tip at the face on the mitre.
 */
export function contourHit(op: RecessedBevel, tool: Cone): WallHit | undefined {
  const t = tanHalf(op.angle)
  const tip = (tool.tipDiameter ?? 0) / 2
  const z = op.width / t / Math.max(1, bevelLevels(op, tool))
  const cone = coneHalfWidth(tool, op.angle)
  const stands = [
    { offset: tip - (op.width - z * t), depth: z },
    { offset: tip, depth: op.width / t },
  ]
  const runOut = runOutOf(tool.diameter, op.width)
  return wallHit(wallsOf(op.recess), stands, cone, runOut) ?? mitreHit(op, cone)
}

/**
 * How high above the chamfer's face a cone lying on the chamfer's may go on widening before it
 * meets a wall (mm): the tool's widest part may stand no higher while it touches the bevel.
 * Infinity when the cone passes every wall; undefined when the chamfer's rim itself does not.
 */
export function coneRise(op: RecessedBevel): number | undefined {
  if (op.recess === undefined) return Infinity
  const t = tanHalf(op.angle)
  let rise = Infinity
  for (const { y, clearance, side } of wallsOf(op.recess).filter(isBeside).flatMap(wallPoints)) {
    // a wall across the air is not the cone's on the chamfer: the ring's place decides there
    if (side < 0 || op.width + y * t <= clearance + TOL) continue
    // the cone is as wide as the wall is far `free` above the face, below the point
    const free = (clearance - op.width) / t
    if (free < -TOL / t) return undefined
    rise = Math.min(rise, Math.max(0, free))
  }
  return rise
}

/**
 * How far (mm) the one contour ring moves into the hole, off its usual place (the tip on the
 * edge), so the tool keeps off the walls; its tip goes `recessDrop` deeper, so the cone still lies
 * on the chamfer's. 0 without walls, when the usual ring clears them, and for a bevel cut in
 * levels (`levelDepths` places those). Undefined when no ring does: the hole has no room, its
 * bottom is in the way, or the chamfer's rim itself meets a wall.
 */
export function recessShift(op: RecessedBevel, tool: Cone): number | undefined {
  const r = op.recess
  if (r === undefined || contourHit(op, tool) === undefined) return 0
  if (bevelLevels(op, tool) !== 1) return levelDepths(op, tool) === undefined ? undefined : 0
  const rise = coneRise(op)
  // a corner lift ends at the mitre's end: its cone cannot be moved
  if (rise === undefined || r.mitre !== undefined) return undefined
  if (wallsOf(r).some((w) => w.across === true || !isBeside(w))) return undefined
  const shift = edgeSpan(tool) - op.width - rise * tanHalf(op.angle)
  if ((tool.tipDiameter ?? 0) / 2 + shift > (r.room ?? 0) - LEAST_RING) return undefined
  const depth = op.width / tanHalf(op.angle) + recessDrop(op, shift)
  return depth <= (r.bore ?? Infinity) + 1e-9 && tipWithin(op, depth) ? shift : undefined
}

/** One level of a bevel cut in levels: its tip depth, and whether its last ring cuts the bevel. */
export interface BevelLevel {
  readonly depth: number
  readonly bevel: boolean
  /** How far into the material the level's rings go from the edge's ring (mm). */
  readonly out: number
}

/**
 * The levels of a bevel wider than the cutting edge (E4a, DF142): equal ones when they keep off
 * the walls; else (DF680) the first on the bevel has the cone's widest part, c / t − z above the
 * face, midway between the rim and the height where it would meet a wall (`coneRise`), with levels
 * above it that only clear its way and levels below it down to the bevel's depth, all at steps of
 * at most `levelStep`. Undefined when no levels keep off the walls.
 * Doc: docs/modes/hole-slots-and-round-corners.md#a-bevel-in-levels-beside-a-wall-df680
 */
export function levelDepths(op: RecessedBevel, tool: Cone): BevelLevel[] | undefined {
  const t = tanHalf(op.angle)
  const h = op.width / t
  const at = (depth: number): BevelLevel => ({ depth, bevel: true, out: op.width - depth * t })
  if (contourHit(op, tool) === undefined) {
    const n = bevelLevels(op, tool)
    return Array.from({ length: n }, (_, i) => at((h * (i + 1)) / n))
  }
  const rise = coneRise(op)
  if (rise === undefined || !Number.isFinite(rise)) return undefined
  const step = levelStep(op, tool)
  const first = at(edgeSpan(tool) / t - rise / 2)
  const clear = Math.ceil(first.depth / step - 1e-9)
  const rest = Math.ceil((h - first.depth) / step - 1e-9)
  const levels = [
    ...Array.from({ length: clear - 1 }, (_, i) => ({
      ...first,
      depth: (first.depth * (i + 1)) / clear,
      bevel: false,
    })),
    first,
    ...Array.from({ length: rest }, (_, i) =>
      at(i === rest - 1 ? h : first.depth + ((h - first.depth) * (i + 1)) / rest),
    ),
  ]
  const tip = (tool.tipDiameter ?? 0) / 2
  const cone = coneHalfWidth(tool, op.angle)
  const stands = levels.flatMap(({ depth, out }) => [
    { offset: tip - out, depth },
    { offset: tip, depth },
  ])
  const runOut = runOutOf(tool.diameter, op.width)
  return (wallHit(wallsOf(op.recess), stands, cone, runOut) ?? mitreHit(op, cone)) === undefined
    ? levels
    : undefined
}

/** The wall the end of a corner lift would go into, the tip at the face on the mitre. */
const mitreHit = (op: RecessedBevel, cone: HalfWidth): WallHit | undefined =>
  wallHit(op.recess?.mitre ?? [], [{ offset: 0, depth: 0 }], cone, 0)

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

/** The wall a tool plunged at the centre of a round chamfer would go into; undefined: none. */
export const plungeHit = (
  c: {
    readonly edgeDiameter: number
    readonly diameter: number
    readonly angle: number
    readonly recess?: ChamferRecess
  },
  tool: Cone,
): WallHit | undefined =>
  wallHit(
    wallsOf(c.recess),
    [
      {
        offset: c.edgeDiameter / 2,
        depth: (c.diameter - (tool.tipDiameter ?? 0)) / 2 / tanHalf(c.angle),
      },
    ],
    coneHalfWidth(tool, c.angle),
    0,
  )
