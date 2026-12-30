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
import type { CircleChamferGeometry, LoopChamferGeometry, Vec2 } from './model'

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
  /** DF714, DF1129: of an edge break whose edge lies on a sloped face: the part beside it. */
  readonly slope?: readonly FilletRay[]
  /**
   * DF1168: a round mouth whose tool follows the part's real edges, so no wall refuses a tool. Absent
   * for a hole's own countersink, on a user plane and for every other shape.
   */
  readonly followed?: true
}

/**
 * DF714: the finished part along one line from an edge break's edge straight into the material, as far as
 * one face goes (`fillet-rays.ts`; mm, the chamfer's face frame).
 */
export interface FilletRay {
  /** The place on the edge, and the way into the material (unit). */
  readonly at: Vec2
  readonly into: Vec2
  /** The height of the round's or bevel's top at `at`, and how much of it a ramp there makes. */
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
  /** The cutting edge's listed length (mm, DF950); absent = none known above the cone. */
  readonly fluteLength?: number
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

/**
 * The most metal (mm², across the edge) one pass of a bevel takes: p²·tan(α/2) with p = h / n, the
 * depth of one usual level, which its feeds are made for.
 */
export function flankLayer(
  op: { readonly width: number; readonly angle: number },
  tool: Cone,
): number {
  const t = tanHalf(op.angle)
  return (op.width / t / bevelLevels(op, tool)) ** 2 * t
}

/** DF1344, DF1343: with the cone full a pass goes at most this far across the flank (mm). */
const ACROSS = 0.5

/**
 * The passes `area` (mm²) takes at `layer` each (`flankLayer`), going `across` mm over the flank with
 * the cone full.
 */
export const flankSteps = (area: number, layer: number, across = 0): number =>
  Math.max(1, Math.ceil(area / layer - 1e-9), Math.ceil(across / ACROSS - 1e-9))

/**
 * Where on a square corner's mitre the cusp between two rings stands, as a share of their distance:
 * as far off the outer ring's sides as off the inner ring's corner, 2 − √2 (0.5 on a straight side).
 */
const MITRE_CUSP = 2 - Math.SQRT2
/** DF1343: the cusps of a level keep this share of the cutting edge free below the next one's body. */
const CUSP_ROOM = 0.15

/**
 * How far apart (mm) the rings of one level may lie, `p` mm (across: p·tan(α/2)) above the next: at
 * most the cutting edge c; at most p·tan(α/2), so that no ring takes more than `flankLayer`; and so that their cusps stay `CUSP_ROOM` below the top of the next level's
 * cone, on the mitre of a square corner too.
 * Doc: docs/modes/edge-chamfers.md#implementation-e4a
 */
export function ringStep(op: { readonly angle: number }, tool: Cone, p: number): number {
  const c = edgeSpan(tool)
  const across = p * tanHalf(op.angle)
  const room = c * (1 - CUSP_ROOM) - across
  return Math.min(c, across, (room + (tool.tipDiameter ?? 0) / 2) / MITRE_CUSP)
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

// ── a bevel cut by the cone's side only (DF950) ─────────────────────────────────────────────

/** DF950: a tip offset smaller than this (mm) leaves the point on the bevel's bottom edge. */
const LEAST_TIP_AIR = 0.05
/** DF950: two neighbouring wall positions are at most this share of the cone's height apart. */
const FLANK_STEP = 0.75
/** DF950: the last position's widest part stands this share of the cone's height over the face. */
const RIM_OVER = 0.1

/** DF950: what a flat end mill's terraces left for the V-bit. */
export interface FlankRoughing {
  /** The stock left on the bevel, normal to it (mm). */
  readonly leave: number
}

/** DF950: where the V-bit stands on a bevel wider than its cutting edge (`flankPositions`). */
export interface FlankPositions {
  /** Tip depths below the face, deepest first; each flank lies on the bevel. */
  readonly depths: readonly number[]
  /** The depth each position's flank starts at (its cone's widest part), 0 at the last. */
  readonly tops: readonly number[]
}

/** How far the flutes go on above the cone (mm): the listed edge less the cone's slant. */
export const fluteAboveCone = (tool: Cone, angle: number): number => {
  const slant = edgeSpan(tool) / Math.sin(((tool.angle ?? angle) * Math.PI) / 360)
  return Math.max(0, (tool.fluteLength ?? 0) - slant)
}

/**
 * DF950: the wall positions that cut a bevel wider than the cutting edge with the cone's side
 * alone: the deepest first, its point `tipOffset` below the bevel in the air beside the edge, then
 * up the bevel, the last with the cone's widest part just over the face (under a wall, at most half
 * of what it leaves, `coneRise`), so that an error in Z leaves no lip at the rim; each position's
 * point then lies on bevel the one before finished. Above its cone every position but the last
 * passes stock: all the bevel above its flank without `roughed`, else no higher than the leave
 * (terraces at `terraceFloors` cleared the rest). Undefined, so the levels of `levelDepths` stay, when one ring
 * cuts the bevel, without a tip offset, when the flutes do not reach that stock (the body would
 * rub), or when a position would meet a wall.
 * Doc: docs/modes/edge-chamfers.md#the-point-off-the-metal-df950
 */
export function flankPositions(
  op: RecessedBevel,
  tool: Cone,
  tipOffset: number,
  roughed?: FlankRoughing,
): FlankPositions | undefined {
  if (!(tipOffset >= LEAST_TIP_AIR) || bevelLevels(op, tool) < 2) return undefined
  const t = tanHalf(op.angle)
  const cone = edgeSpan(tool) / t
  const rise = coneRise(op)
  if (rise === undefined) return undefined
  const deepest = op.width / t + tipOffset
  const last = cone - Math.min(RIM_OVER * cone, rise / 2)
  const n = Math.ceil((deepest - last) / (FLANK_STEP * cone) - 1e-9)
  const depths = Array.from({ length: n + 1 }, (_, i) => deepest - ((deepest - last) * i) / n)
  const tops = depths.map((d) => Math.max(0, d - cone))
  const stock = roughed === undefined ? tops[0]! : Math.min(tops[0]!, leaveDepth(op, roughed.leave))
  if (stock > fluteAboveCone(tool, op.angle) + 1e-9) return undefined
  const tip = (tool.tipDiameter ?? 0) / 2
  const stands = depths.map((depth) => ({ offset: tip - (op.width - depth * t), depth }))
  // the rings on the edge the others are entered from
  for (const depth of depths.slice(1)) stands.push({ offset: tip, depth })
  const hit = wallHit(
    wallsOf(op.recess),
    stands,
    coneHalfWidth(tool, op.angle),
    runOutOf(tool.diameter, op.width),
  )
  return hit === undefined && mitreHit(op, coneHalfWidth(tool, op.angle)) === undefined
    ? { depths, tops }
    : undefined
}

/** The stock `leave` (normal to the bevel) measured along the depth (mm): leave / sin(α/2). */
const leaveDepth = (op: { readonly angle: number }, leave: number): number =>
  Math.max(0, leave) / Math.sin((op.angle * Math.PI) / 360)

/**
 * DF950: the depths a roughing must have a terrace floor at, so that above each flank position's
 * cone only the leave stands (`flankPositions`): its top less the leave's depth; shallow first.
 */
export const terraceFloors = (
  op: { readonly angle: number },
  positions: FlankPositions,
  leave: number,
): number[] =>
  positions.tops
    .map((z) => z - leaveDepth(op, leave))
    .filter((z) => z > TOL)
    .sort((a, b) => a - b)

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

/**
 * DF1168: a round mouth as a general edge: the same bevel along a circle, for the generator that
 * follows real edges.
 */
export function roundAsLoop(op: CircleChamferGeometry): LoopChamferGeometry {
  const {
    center,
    edgeDiameter,
    diameter,
    stepdown: _s,
    edgeCore: _c,
    edge: _e,
    wall: _w,
    ...rest
  } = op
  return {
    ...rest,
    width: (diameter - edgeDiameter) / 2,
    edge: {
      shape: { center, contour: { kind: 'circle', radius: edgeDiameter / 2 } },
      side: 'inside',
    },
  }
}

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

// ── the tip below the bevel (DF886) ─────────────────────────────────────────────────────────

/**
 * DF886: what an edge leaves a chamfer's point below the bevel (`planTipRooms`): absent = nothing
 * known, so no tip offset.
 */
export interface TipRoom {
  /** How deep below the chamfer's face the air earlier cuts left under the edge reaches (mm). */
  readonly air: number
  /** The air ends at a blind cut's floor, which the point stays above (`TIP_FLOOR_GAP`). */
  readonly floor?: true
  /**
   * The smallest radius the air turns round at the chamfered loops (a pocket's corner, a hole's
   * radius; 0: a sharp corner); absent = none (an outside edge's convex corners only).
   */
  readonly corner?: number
  /**
   * The width of the air beside the edge where something stays across it (a profile's slot, mm);
   * absent = open.
   */
  readonly slot?: number
  /** A bottom chamfer between tabs (E4b): keeps half the tab clearance. */
  readonly tabs?: true
  /**
   * An inside edge: the largest radius a disc can have and still reach every place of the air
   * (its opening radius: half the narrowest width across, or the smallest corner it turns round,
   * mm). 0 when not known.
   */
  readonly narrow?: number
  /**
   * The air faces an edge this chamfer leaves sharp (chosen loops, E4a): across a narrow place
   * the cone's far side meets a plain wall at the face, not a bevel.
   */
  readonly facing?: true
}

/** Why a chamfer's tip offset is smaller than asked (DF886). */
export type TipOffsetLimit = 'air' | 'edge' | 'corner' | 'narrow' | 'slot' | 'tabs' | 'walls'

/** A chamfer's tip offset as used (mm below the bevel's bottom), and why it is smaller. */
export interface TipOffset {
  readonly offset: number
  readonly limit?: TipOffsetLimit
}

/**
 * A pointed tip stays this far above a floor an earlier cut finished (mm): zeroed on it or a little
 * deeper, as real machines are, it would draw a line there.
 * Doc: docs/modes/edge-chamfers.md#a-pointed-tip-over-a-finished-floor-df1683
 */
export const TIP_FLOOR_GAP = 0.2

/**
 * DF1683: the gap a pointed tip keeps over a finished floor that lies `under` (mm) the lowest tip
 * its own cut needs: `TIP_FLOOR_GAP`, or half of `under` where that is less, so the cut itself
 * never gets shallower.
 */
export const tipFloorGap = (under: number): number =>
  Math.min(TIP_FLOOR_GAP, Math.max(0, under) / 2)

/** What the tabs leave a bottom chamfer's cone: half the 1 mm tab clearance (mm, E4b). */
const TAB_KEEP = 0.5

/**
 * DF886: the tip offset a contoured bevel runs with: `wanted` (mm below the bevel's bottom), no
 * more than the air under the edge (less a gap over a blind floor; the through limit, DF678), the cutting edge (one ring:
 * (DC − dt) / 2 ≥ width + o·t; in levels the last ring's edge still reaches the level above), the
 * air's corners (dt/2 + o·t ≤ R − 0.1 mm), the air's narrowest width (the cone's far side
 * reaches 2·o·t farther), a slot's width (the cone's far side reaches no farther
 * than before), the tabs and the walls around (`wallHit`); never less than a recess's own drop
 * (DF429). The ring moves o·t further into the air and o deeper: the cone's flank on the bevel is
 * the same line. 0 without a room or a cutting edge.
 * Doc: docs/modes/edge-chamfers.md#tip-offset-df886
 */
export function tipOffsetOf(
  op: RecessedBevel,
  tool: Cone,
  wanted: number,
  room: TipRoom | undefined,
): TipOffset {
  const n = bevelLevels(op, tool)
  const base = n === 1 ? recessShift(op, tool) : 0
  if (n === 0 || base === undefined || !(wanted > 0)) return { offset: 0 }
  const t = tanHalf(op.angle)
  const h = op.width / t
  const r0 = (tool.tipDiameter ?? 0) / 2
  const c = edgeSpan(tool)
  const levels = n === 1 ? undefined : levelDepths(op, tool)
  if (n > 1 && levels === undefined) return { offset: 0 }
  const above = levels === undefined ? 0 : (levels[levels.length - 2]?.depth ?? 0)
  const under = Math.min(room?.air ?? 0, op.tipLimit ?? Infinity) - h
  const limits: [TipOffsetLimit, number][] = [
    ['air', room?.floor === true ? under - tipFloorGap(under) : under],
    ['edge', c / t - (h - above)],
  ]
  if (room?.corner !== undefined) limits.push(['corner', (room.corner - LEAST_RING - r0) / t])
  // across a narrow place the cone's far side moves 2·o·t too: where both sides are bevelled
  // they run parallel, so dt + 2·o·t must fit across the air; against a plain wall the face's
  // dt + w + 2·o·t (the reach before was dt + w)
  if (room?.narrow !== undefined)
    limits.push([
      'narrow',
      Math.max(0, room.narrow - LEAST_RING - r0 - (room.facing === true ? op.width / 2 : 0)) / t,
    ])
  if (room?.slot !== undefined)
    limits.push(['slot', Math.max(0, (room.slot - 2 * r0 - op.width) / 2) / t])
  if (room?.tabs === true) limits.push(['tabs', TAB_KEEP / t])
  let offset = wanted
  let limit: TipOffsetLimit | undefined
  for (const [why, most] of limits)
    if (most < offset - 1e-9) {
      offset = Math.max(0, most)
      limit = why
    }
  // DF429: a ring the walls move deeper keeps that drop
  const least = base / t
  if (offset <= least + 1e-9) return { offset: least, ...(limit === undefined ? {} : { limit }) }
  // DF429, DF679: the ring keeps off the walls around (only nearer ones across the air can come)
  if (op.recess !== undefined) {
    const cone = coneHalfWidth(tool, op.angle)
    const runOut = runOutOf(tool.diameter, op.width)
    const hits = (o: number) =>
      wallHit(wallsOf(op.recess), [{ offset: r0 + o * t, depth: h + o }], cone, runOut) !==
      undefined
    if (hits(offset)) {
      let lo = least
      let hi = offset
      for (let i = 0; i < 20; i++) {
        const mid = (lo + hi) / 2
        if (hits(mid)) hi = mid
        else lo = mid
      }
      return { offset: lo, limit: 'walls' }
    }
  }
  return { offset, ...(limit === undefined ? {} : { limit }) }
}
