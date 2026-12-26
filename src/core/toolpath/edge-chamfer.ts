/**
 * Edge chamfer (E1, E2, E4a): a chamfer along a general edge, the top edge of a pocket of any
 * shape or of an inside profile (E1), or of an outside profile (E2), every loop (islands
 * included) or the chosen ones (E4a). The path is the edge moved into the air by the tip radius
 * (the 2D port: the air shrunk, or the part grown), at tip Z = face − width / tan(α / 2), so the
 * cone reaches `width` into the material at the face; one loop each, one `finish` pass. A bevel
 * wider than the tool's cutting edge is cut in levels stepping down and out (E4a,
 * `edgeChamferPasses`); `cornerLift` climbs the V-bit up the mitre of sharp inside corners (E4a).
 * On a split piece (`edge.within`, E2) the loops are clipped to the piece's cell grown by the
 * tool's radius at the face: open runs along the source's real edges only. Circular chamfers
 * keep `generateChamfer` (chamfer.ts). E4b: a ring inside the material is entered by a plunge
 * on its level's air ring and a feed across at depth (no plunge into material); a bottom
 * chamfer's tabs (`edge.tabs`) are skipped within the tab gap, giving open runs between them.
 * Doc: docs/modes/edge-chamfers.md#toolpath-plan, docs/modes/edge-chamfers.md#implementation-e1,
 * docs/modes/edge-chamfers.md#implementation-e2, docs/modes/edge-chamfers.md#implementation-e4a,
 * docs/modes/edge-chamfers.md#implementation-e4b
 */
import type { AppError } from '../../shared/errors/app-error'
import { Err, Ok, type AppResult } from '../../shared/result'
import {
  CHAMFER_ANGLE_TOLERANCE,
  edgeProfile,
  loopChamferDepth,
  loopChamferTabGap,
  profileBottom,
  profileReach,
  type LoopChamferGeometry,
  type Vec2,
  type Vec3,
} from '../geometry/model'
import {
  choosesEveryLoop,
  loopChamferAxis,
  loopChamferEdgeLoops,
  loopChamferLiftCorners,
  loopChamferRegion,
  nearChosenLoop,
  type EdgeLoop,
  type LiftCorner,
} from '../geometry/outline'
import { regionArea, regionLoops, type Region } from '../geometry/2d/model'
import { cutStretches, overlap, uncovered, type CutStretches } from '../geometry/cut-stretches'
import { EdgeTopIndex, type EdgeTop } from '../geometry/edge-top'
import { closestOnChains, elementClosest, regionContains } from '../geometry/2d/measure'
import {
  sidePoint,
  stockChains,
  stockEdgeLeft,
  stockFaceSize,
  stockSide,
} from '../geometry/stock-edge'
import type { ChamferWall } from '../geometry/wall-chamfer'
import type { Region2dPort } from '../geometry/2d/port'
import { RAMP_STEPS } from '../geometry/chamfer-solids'
import { loopSideEnds, nearestSideEnd, SIDE_RAMP, type SideEnd } from '../geometry/loop-sides'
import { noSteps, type Steps } from '../workers/steps'
import {
  bevelsAtWalls,
  lengthAtWalls,
  withWalls,
  type AtWall,
  type WallStretch,
} from './bevel-at-wall'
import { climbs } from '../geometry/bevel-heights'
import { commonIssues, InputIssues, toolpath } from './common'
import type {
  CutDirection,
  DrillCuttingParams,
  GeneratorInput,
  Move,
  Pass,
  PassKind,
  Toolpath,
} from './model'
import {
  bevelLevels,
  flankLayer,
  flankSteps,
  contourHit,
  flankPositions,
  fluteAboveCone,
  levelDepths,
  ringStep,
  recessDrop,
  recessShift,
  runOutOf,
  terraceFloors,
  tipWithin,
  type Cone,
  type FlankRoughing,
  type RecessedBevel,
} from '../geometry/chamfer-recess'
import {
  FILLET_SCALLOP,
  filletBallStands,
  filletHit,
  filletLift,
  type FilletTool,
} from '../geometry/fillet-tool'
import {
  flat,
  MoveBuilder,
  segLength,
  segPoint,
  segReverse,
  segSlice,
  type Seg,
  type Seg3,
} from './path'
import {
  EdgeReach,
  LEAST_STRETCH,
  stretchOf,
  type ChamferEdges,
  type ReachSpots,
  type ReachTool,
  type TipStand,
} from './edge-reach'
import { cuttingHeight } from './material-check'
import { LevelRoom } from './level-room'
import { TOOL_FIT_TOLERANCE } from './pocket'
import { moveEnd } from './stats'
import {
  aboveFloor,
  grooveEdge,
  grooveRun,
  pastEnds,
  rampDown,
  type GrooveRun,
} from './groove-runs'
import { loopRing, ringFrom, ringStart, segClosest } from './region-rings'
import { maxOf, minOf, pushAll } from '../../shared/long-arrays'
import { slotLevels, type SlotLimit } from './slot-levels'

/** A loop chamfer as the generator reads it: its geometry input without the face direction. */
export type EdgeChamferOperation = Omit<LoopChamferGeometry, 'direction'>

/**
 * Climb runs each loop with the air on its left (counter-clockwise in a pocket, clockwise round
 * an outside edge); one ring.
 */
export interface EdgeChamferStrategy {
  readonly direction: CutDirection
  /**
   * DF601: this input roughs the bevel with a flat end mill in Z levels (terraces), leaving
   * `leave` on it for the V-bit; absent = the V-bit's own cut.
   */
  readonly rough?: BevelRough
  /**
   * DF601: a flat end mill roughed the bevel before this V-bit cut (`rough` with that tool's Ø):
   * the V-bit drops the inner rings whose cone meets none of what the roughing left.
   */
  readonly roughed?: BevelRough & { readonly diameter: number }
  /**
   * EB3b, a stock outline only: the setup's workholding zones (WH-D keep-out, face frame, each
   * grown by the margin) the bevel lifts over: no stretch of a run whose tool (Ø DC) reaches
   * into one is cut, so the edge stays sharp there (`dfm.edgeBreakHeld`).
   */
  readonly keepOut?: readonly StockKeepOut[]
  /**
   * EB6, a fillet cut by a ball end mill: the target scallop between its constant-Z rings, normal
   * to the round (mm); absent = `FILLET_SCALLOP`.
   */
  readonly scallop?: number
  /**
   * DF886: a V-bit's tip this far below the bevel's bottom (mm, ≥ 0), as the plan clamped it
   * (`tipOffsetOf`): the ring on the edge runs deeper and further into the air, the cone's side
   * cuts the same bevel. Absent = 0 (the point on the bevel's bottom edge).
   */
  readonly tipOffset?: number
  /** DF1338: a groove's chamfer whose groove is still solid: what bounds each pass. */
  readonly slot?: SlotLimit
  /** DF1344: what bounds the V-bit where it cuts the bevel up to a wall; absent: it does not. */
  readonly atWall?: AtWall
}

export { FILLET_SCALLOP }

/** EB6: a corner rounding end mill's radius matches the fillet's within this (mm). */
export const ROUND_RADIUS_TOLERANCE = 0.02

/** EB6: one-ring toolpath of a corner rounding end mill: its pilot's edge on the wall, R deep. */
export const filletRoundingPasses = (radius: number, tipDiameter: number): EdgeChamferRing[][] => [
  [{ offset: tipDiameter / 2, depth: radius, bevel: true }],
]

/**
 * EB6: a fillet's constant-Z rings for a ball end mill of radius `rb` (proposal-edge-finishes.md
 * § Toolpaths and tools): where the ball stands on the round by its scallop (`filletBallStands`).
 * Rings deeper than `floor` (a blind edge's depth below the face) are left out: the ball would cut
 * the floor. Every ring touches the round (a `finish` ring).
 */
export const filletBallPasses = (
  R: number,
  rb: number,
  scallop: number,
  floor = Infinity,
): EdgeChamferRing[][] =>
  filletBallStands(R, rb, scallop)
    .filter((s) => s.depth <= floor + 1e-9)
    .map((s) => [{ ...s, bevel: true }])

/** EB3b: one workholding item's keep-out zone a stock bevel lifts over (face frame). */
export interface StockKeepOut {
  readonly itemId: string
  readonly region: Region
}

/**
 * DF601: a bevel's roughing with a flat end mill: Z levels at most `stepdown` apart, rings at
 * most `stepover` apart from the air out to the bevel, `leave` left on the bevel (normal to it).
 * Doc: docs/modes/edge-chamfers.md#roughing-a-wide-bevel-df601
 */
export interface BevelRough {
  readonly stepdown: number
  readonly stepover: number
  readonly leave: number
  /**
   * DF950: depths below the face that get a terrace floor of their own, shallow first
   * (`terraceFloors`): the V-bit's widest part then passes only the leave.
   */
  readonly floors?: readonly number[]
}

export type EdgeChamferInput = GeneratorInput<
  EdgeChamferOperation,
  EdgeChamferStrategy,
  DrillCuttingParams
> & {
  /**
   * RE7: the edges it breaks and the part around them, from the evaluation of the plan's part. With
   * them every ring takes its height from the edge beside it, and what the tool does not reach
   * without entering the part stays sharp (`EdgeReach`). Absent (no evaluation): the heights and
   * walls of the operation. Doc: docs/modes/edge-chamfers.md#stretches
   */
  readonly edges?: ChamferEdges
  /**
   * DF1299: the groove whose kept side it bevels, on its face; the rings run along its wall and
   * ramp down at `rampAngle`°. `operation.edge` is that wall. Only with `edges`.
   * Doc: docs/modes/edge-chamfers.md#grooves-along-their-edges
   */
  readonly groove?: {
    readonly wall: ChamferWall
    readonly face: { readonly length: number; readonly width: number }
    readonly rampAngle: number
  }
  /**
   * DF1167: with `edges` and a recut chamfer's `material`: the stretches the run cut. The old bevel
   * is counted as gone there only. Doc: docs/modes/cut-state.md#which-edges-a-run-cut-df1167
   */
  readonly cutBefore?: CutStretches
}

/** The tip Z of an edge chamfer: the bevel's depth below its face. */
export const edgeChamferTipZ = (op: EdgeChamferOperation): number => op.onZ - loopChamferDepth(op)

/**
 * The tool axis loops: the edge moved into the air by `offset` (negative: into the material), in
 * the face frame, each with the air on its left (the climb sense).
 */
export function edgeChamferRings(
  op: EdgeChamferOperation,
  offset: number,
  port: Region2dPort,
): AppResult<Seg[][]> {
  return loopChamferAxis(op, port, offset).map((p) =>
    regionLoops(p).map((l) => loopRing(l, op.edge.side === 'outside')),
  )
}

/** The final ring's loops: the edge moved into the air by the tip radius. */
export const edgeChamferLoops = (
  op: EdgeChamferOperation,
  tipDiameter: number,
  port: Region2dPort,
): AppResult<Seg[][]> => edgeChamferRings(op, tipDiameter / 2, port)

/** One ring of an edge chamfer (E4a): its axis offset into the air and its tip depth. */
export interface EdgeChamferRing {
  /** Offset of the tool axis from the edge into the air (mm); negative = into the material. */
  readonly offset: number
  /** Tip depth below the face (mm). */
  readonly depth: number
  /** The ring whose cone touches the bevel (a `finish` pass; the corner lifts run on it). */
  readonly bevel: boolean
  /** DF886: how much of `depth` is the tip offset below the bevel (mm); absent = none. */
  readonly drop?: number
}

/**
 * The rings of an edge chamfer by level (E4a, edge-chamfers.md § Implementation (E4a)): one
 * level of one ring (the E1 ring) when the cutting edge c = (DC − dt) / 2 covers the width; else
 * n levels of tip depth k·h/n, Δ = c/t − cusp apart, each from the edge's ring (dt/2 in the air)
 * out into the material in steps ≤ c to the ring touching the bevel. Empty without a cutting edge.
 * Beside a wall the one ring moves into the hole, deeper (DF429), and the levels go where their
 * cone keeps off it (DF680, `levelDepths`). DF886: `tipOffset` (as `tipOffsetOf` gives it, mm
 * below the bevel) moves the ring on the edge (the one ring, or the last level's) that much deeper
 * and `tipOffset`·tan(α/2) further into the air: the same bevel, cut by the cone's side. DF950:
 * with a tip offset the levels are the cone's side alone where `flankPositions` finds them
 * (`flankPasses`): bottom first, no level's point on material still there.
 */
export function edgeChamferPasses(
  op: RecessedBevel,
  tool: Cone,
  tipOffset = 0,
  roughed?: FlankRoughing,
): EdgeChamferRing[][] {
  const dt = tool.tipDiameter ?? 0
  const r0 = dt / 2
  const c = (tool.diameter - dt) / 2
  const h = loopChamferDepth(op)
  if (!(c > 0)) return []
  const n = bevelLevels(op, tool)
  // DF886: the tip offset as a shift along the bevel's line
  const tipShift = tipOffset > 0 ? tipOffset * Math.tan((op.angle * Math.PI) / 360) : 0
  if (n === 1) {
    const walls = recessShift(op, tool) ?? 0
    const shift = Math.max(walls, tipShift)
    const drop = recessDrop(op, shift)
    return [
      [
        {
          offset: r0 + shift,
          depth: h + drop,
          bevel: true,
          ...(tipShift > walls ? { drop } : {}),
        },
      ],
    ]
  }
  const flank = flankPasses(op, tool, tipOffset, roughed)
  if (flank !== undefined) return flank
  const levels: EdgeChamferRing[][] = []
  // refused by the checks before (rule `recess`) when no levels keep off the walls
  const depths = levelDepths(op, tool) ?? []
  const apart = ringStep(
    op,
    tool,
    maxOf(depths.map((l, i) => l.depth - (depths[i - 1]?.depth ?? 0))),
  )
  for (const level of depths) {
    const z = level.depth
    // the bevel ring's axis: width − z·t − dt/2 into the material
    const bevel = r0 - level.out
    const m = Math.max(0, Math.ceil((r0 - bevel) / apart - 1e-9))
    const rings: EdgeChamferRing[] = []
    for (let j = 0; j <= m; j++)
      rings.push({
        offset: m === 0 ? bevel : r0 - ((r0 - bevel) * j) / m,
        depth: z,
        bevel: level.bevel && j === m,
      })
    levels.push(rings)
  }
  // DF886: the last level is the ring on the edge (the bevel's bottom): it moves along the bevel
  const last = levels.at(-1)
  if (
    tipShift > 0 &&
    last?.length === 1 &&
    last[0]!.bevel &&
    Math.abs(last[0]!.offset - r0) < 1e-9
  ) {
    const drop = recessDrop(op, tipShift)
    last[0] = { offset: r0 + tipShift, depth: last[0]!.depth + drop, bevel: true, drop }
  }
  return levels
}

/**
 * DF950: the rings that cut a bevel in levels with the cone's side alone (`flankPositions`): one
 * ring per wall position, deepest first. Without a roughing the metal is taken in layers along the
 * flank, each at most p²·t of it, what the feeds charge a usual level of p = h / n: to the deepest
 * down the same ring in the air beside the edge, to the others across from the one before, at
 * their depth (`rough`, their points in air). Undefined: the usual levels.
 * Doc: docs/modes/edge-chamfers.md#the-point-off-the-metal-df950
 */
function flankPasses(
  op: RecessedBevel,
  tool: Cone,
  tipOffset: number,
  roughed: FlankRoughing | undefined,
): EdgeChamferRing[][] | undefined {
  const at = flankPositions(op, tool, tipOffset, roughed)
  if (at === undefined) return undefined
  const t = Math.tan((op.angle * Math.PI) / 360)
  const r0 = (tool.tipDiameter ?? 0) / 2
  const h = op.width / t
  const deepest = at.depths[0]!
  const offset = r0 + (deepest - h) * t
  const layer = flankLayer(op, tool)
  const layersOf = (area: number, across: number) =>
    roughed === undefined ? flankSteps(area, layer, across) : 1
  // down the ring in the air: the flank reaches h·√(i / n) below the face at the edge
  const n = layersOf((h * h * t) / 2, 0)
  const cone = (tool.diameter / 2 - r0) / t
  const down = Array.from({ length: n }, (_, i) => deepest - h + h * Math.sqrt((i + 1) / n))
  const out: EdgeChamferRing[][] = down.flatMap((depth, i) => {
    const before = down[i - 1] ?? 0
    // with the cone full a layer goes on across the flank only so far
    const m = depth > cone && i > 0 ? layersOf(0, (depth - before) * t) : 1
    return Array.from({ length: m }, (_, j) => [
      i === n - 1 && j === m - 1
        ? { offset, depth: deepest, bevel: true, drop: deepest - h }
        : { offset, depth: before + ((depth - before) * (j + 1)) / m, bevel: false },
    ])
  })
  // up the bevel: what stands beside the body of the position before, from the face to the bevel
  for (let k = 1; k < at.depths.length; k++) {
    const depth = at.depths[k]!
    const across = (at.depths[k - 1]! - depth) * t
    const m = layersOf((across * (at.tops[k - 1]! + at.tops[k]!)) / 2, across)
    const wall = r0 - (op.width - depth * t)
    out.push(
      Array.from({ length: m }, (_, j) => ({
        offset: wall + (across * (m - 1 - j)) / m,
        depth,
        bevel: j === m - 1,
      })),
    )
  }
  return out
}

/** DF601: a terrace narrower than this (mm, into the material) is not cut. */
const LEAST_TERRACE = 0.01

/**
 * DF601: the rings of a bevel's roughing with a flat end mill of radius `R`, by level, in the
 * convention of `edgeChamferPasses` (axis offset into the air, depth of the tool's flat bottom).
 * With t = tan(α/2), h = width / t and the horizontal leave L = leave / cos(α/2), the n levels
 * split the depth b = h − L / t (below it the bevel lies within the leave of the edge) into n + 1
 * equal steps ≤ `stepdown` (a terrace at b itself reaches nothing; at least one level, at b / 2,
 * when b is within one stepdown); at depth z the tool reaches c = width − z·t − L into the material, which keeps it L off
 * the bevel at every depth above (the bevel only moves out going up). EB6: a fillet's round the
 * same way through `profileReach` / `profileBottom` (its tool corner kept `leave` off the round). Each level runs rings from
 * the air out, their material side c·j/m (j = 1…m, m = ⌈c / stepover⌉) into the material, so each
 * ring engages at most a stepover; the last touches the terrace's edge. A level whose reach is
 * under `LEAST_TERRACE` is left out. DF950: `floors` each get a level, the steps between them equal.
 * Doc: docs/modes/edge-chamfers.md#roughing-a-wide-bevel-df601
 */
export function bevelRoughPasses(
  op: { readonly width: number; readonly angle: number; readonly radius?: number | undefined },
  R: number,
  rough: BevelRough,
): EdgeChamferRing[][] {
  // EB6: the profile's reach (a bevel's, or a fillet's round), its offset by the leave
  const profile = edgeProfile(op)
  const leave = Math.max(0, rough.leave)
  const bottom = profileBottom(profile, leave)
  if (!(bottom > 0) || !(rough.stepdown > 0) || !(rough.stepover > 0) || !(R > 0)) return []
  const levels: EdgeChamferRing[][] = []
  for (const z of terraceDepths(bottom, rough)) {
    const c = profileReach(profile, z, leave)
    if (c < LEAST_TERRACE) continue
    const m = Math.max(1, Math.ceil(c / Math.min(rough.stepover, 2 * R) - 1e-9))
    const rings: EdgeChamferRing[] = []
    for (let j = 1; j <= m; j++) rings.push({ offset: R - (c * j) / m, depth: z, bevel: j === m })
    levels.push(rings)
  }
  return levels
}

/**
 * The depths of a roughing's terraces above `bottom`, where one reaches nothing: steps of at most
 * the stepdown, equal between the face, the `floors` asked and `bottom`; at least one.
 */
function terraceDepths(bottom: number, rough: BevelRough): number[] {
  const stops = [...(rough.floors ?? []).filter((z) => z > 0 && z < bottom - 1e-9), bottom]
  const out: number[] = []
  let from = 0
  for (const to of stops) {
    const n = Math.ceil((to - from) / rough.stepdown - 1e-9)
    for (let k = 1; k <= n; k++) out.push(from + ((to - from) * k) / n)
    from = to
  }
  out.pop()
  return out.length > 0 ? out : [bottom / 2]
}

/** The material a disc of radius `rho` reaches round the axis ring `offset` into the air. */
function swept(
  op: EdgeChamferOperation,
  port: Region2dPort,
  offset: number,
  rho: number,
): AppResult<Region> {
  const edge = loopChamferRegion(op)
  return loopChamferAxis(op, port, offset).andThen((axis) =>
    port.offset(axis, -rho).andThen((outer) =>
      port.offset(axis, rho).andThen((inner) =>
        port.difference(outer, inner).andThen((band) =>
          // inside: the edge region is the air; outside: it is the part
          op.edge.side === 'inside' ? port.difference(band, edge) : port.intersect(band, edge),
        ),
      ),
    ),
  )
}

/** Area below which what a ring's cone meets counts as nothing (mm²). */
const NOTHING = 1e-3

/** DF601: whether a bevel's roughing runs along its whole edge, so regions tell what it left. */
const roughedWhole = (op: EdgeChamferOperation): boolean =>
  choosesEveryLoop(op) &&
  op.edge.within === undefined &&
  (op.edge.tabs ?? []).length === 0 &&
  // EB3b: a stock outline's single sides or cut stretches; EB3c: its clipped corners
  op.edge.stock?.sides === undefined &&
  op.edge.stock?.cuts === undefined &&
  op.edge.stock?.clips === undefined

/** What each roughing level and those below it cleared of the bevel, by level (from the deepest up). */
function clearedAt(
  op: EdgeChamferOperation,
  rough: readonly EdgeChamferRing[][],
  R: number,
  port: Region2dPort,
): AppResult<Region[]> {
  const below: Region[] = new Array<Region>(rough.length)
  let acc: Region = { pieces: [] }
  for (let k = rough.length - 1; k >= 0; k--) {
    for (const ring of rough[k]!) {
      const u = swept(op, port, ring.offset, R).andThen((s) => port.union(acc, s))
      if (u.isErr()) return Err(u.unwrapErr())
      acc = u.unwrap()
    }
    below[k] = acc
  }
  return Ok(below)
}

/**
 * DF950: what the roughing left for `flankPositions`: its leave where its terraces cleared, along
 * the whole edge, all that stands above the positions' cones; undefined when they did not (no
 * terrace at a floor asked, stretches not roughed, places its end mill does not fit).
 */
function flankRoughing(
  op: EdgeChamferOperation,
  tool: Cone,
  tipOffset: number,
  roughed: BevelRough & { readonly diameter: number },
  port: Region2dPort,
): AppResult<FlankRoughing | undefined> {
  const left = { leave: roughed.leave }
  const at = flankPositions(op, tool, tipOffset, left)
  if (at === undefined || !roughedWhole(op)) return Ok(undefined)
  const floors = terraceFloors(op, at, roughed.leave)
  const R = roughed.diameter / 2
  const rough = bevelRoughPasses(op, R, roughed)
  const isAt = (f: number) => rough.some((l) => Math.abs(l[0]!.depth - f) < 1e-3)
  if (!floors.every(isAt)) return Ok(undefined)
  const cleared = clearedAt(op, rough, R, port)
  if (cleared.isErr()) return Err(cleared.unwrapErr())
  const lowest = floors.at(-1) ?? 0
  for (const [k, level] of rough.entries()) {
    if (level[0]!.depth > lowest + 1e-3) continue
    // the level's last ring touches the terrace's wall
    const missed = swept(op, port, 0, R - level.at(-1)!.offset).andThen((band) =>
      port.difference(band, cleared.unwrap()[k]!),
    )
    if (missed.isErr()) return Err(missed.unwrapErr())
    if (regionArea(missed.unwrap()) > NOTHING) return Ok(undefined)
  }
  return Ok(left)
}

/**
 * DF601: the V-bit's rings less its inner (`rough`) rings whose cone meets nothing a flat-end-mill
 * roughing (`roughed`, `bevelRoughPasses`) left of the bevel: at the face and just below each
 * roughing level, the material left to cut is the bevel's band less every deeper roughing level's
 * swept rings; a ring is kept when its cone at one of those depths meets it. Dropping a ring that
 * cuts nothing changes nothing the others cut, so the E4a level rules still hold and the rings
 * kept cover everything left. Bevel rings are always kept. A chamfer of chosen loops, on a split
 * piece or between tabs keeps every ring (its roughing skips stretches the regions here count).
 * Doc: docs/modes/edge-chamfers.md#roughing-a-wide-bevel-df601
 */
export function withoutRoughed(
  levels: EdgeChamferRing[][],
  op: EdgeChamferOperation,
  roughed: BevelRough & { readonly diameter: number },
  tool: { readonly tipDiameter?: number | undefined; readonly angle?: number | undefined },
  port: Region2dPort,
): AppResult<EdgeChamferRing[][]> {
  // EB6: a fillet's rings all touch the round (or it is one ring): nothing to drop
  if (op.radius !== undefined || !roughedWhole(op)) return Ok(levels)
  const R = roughed.diameter / 2
  const rough = bevelRoughPasses(op, R, roughed)
  if (rough.length === 0) return Ok(levels)
  const t = Math.tan((op.angle * Math.PI) / 360)
  const tt = Math.tan(((tool.angle ?? op.angle) * Math.PI) / 360)
  const r0 = (tool.tipDiameter ?? 0) / 2
  const cleared = clearedAt(op, rough, R, port)
  if (cleared.isErr()) return Err(cleared.unwrapErr())
  const below = cleared.unwrap()
  // the depths looked at, each with what is left there: the face and just below each level
  const checks: { readonly depth: number; readonly left: Region }[] = []
  const tops = [0, ...rough.map((l) => l[0]!.depth)]
  for (let i = 0; i < tops.length; i++) {
    const depth = tops[i]!
    const done = below[i]
    const left = swept(op, port, 0, op.width - depth * t).andThen((bevel) =>
      done === undefined ? Ok(bevel) : port.difference(bevel, done),
    )
    if (left.isErr()) return Err(left.unwrapErr())
    if (regionArea(left.unwrap()) > NOTHING) checks.push({ depth, left: left.unwrap() })
  }
  const out: EdgeChamferRing[][] = []
  for (const rings of levels) {
    const kept: EdgeChamferRing[] = []
    for (const ring of rings) {
      let meets = ring.bevel
      for (const c of checks) {
        if (meets) break
        if (c.depth >= ring.depth - 1e-9) continue
        const hit = swept(op, port, ring.offset, r0 + (ring.depth - c.depth) * tt).andThen((r) =>
          port.intersect(r, c.left),
        )
        if (hit.isErr()) return Err(hit.unwrapErr())
        meets = regionArea(hit.unwrap()) > NOTHING
      }
      if (meets) kept.push(ring)
    }
    if (kept.length > 0) out.push(kept)
  }
  return Ok(out)
}

/**
 * The rings of `levels` less the rough rings whose cone lies wholly in a recut chamfer's as-cut
 * bevel (DF135 C4 follow-up): `top` is the old bevel's depth below `onZ` (same edge and angle, its
 * width w₁ = depth · tan(α/2)). A ring at offset o and tip depth z lies in it when its cone's reach
 * at the face, z · tan(α_tool/2) + dt/2 − o, is at most w₁ and, at the tip, dt/2 − o ≤ (d₁ − z) ·
 * tan(α/2). Bevel rings are always kept (they reach the new width); levels left empty go.
 * Doc: docs/modes/cut-state.md#edge-operations-engravings-and-through-holes-c4-follow-up
 */
export function withoutAsCut(
  levels: EdgeChamferRing[][],
  op: { readonly onZ: number; readonly angle: number },
  top: number | undefined,
  tipDiameter: number,
  toolAngle: number | undefined,
): EdgeChamferRing[][] {
  if (top === undefined || !(top < op.onZ)) return levels
  const d1 = op.onZ - top
  const t = Math.tan((op.angle * Math.PI) / 360)
  const tt = Math.tan(((toolAngle ?? op.angle) * Math.PI) / 360)
  const w1 = d1 * t
  const inside = (r: EdgeChamferRing) =>
    r.depth * tt + tipDiameter / 2 - r.offset <= w1 + 1e-9 &&
    tipDiameter / 2 - r.offset <= (d1 - r.depth) * t + 1e-9
  return levels
    .map((rings) => rings.filter((r) => r.bevel || !inside(r)))
    .filter((rings) => rings.length > 0)
}

/**
 * DF1123: a roughing's terrace rings (`all`, a flat end mill of diameter `diameter`) less those that
 * lie wholly in a recut chamfer's as-cut bevel, as `withoutAsCut`, the terraces' last rings too:
 * the old bevel is lower there already. When all do (widened by less than the roughing leaves), the
 * lowest level stays, as every recut keeps a pass.
 * Doc: docs/modes/cut-state.md#edge-operations-engravings-and-through-holes-c4-follow-up
 */
export function terracesBesideAsCut(
  all: EdgeChamferRing[][],
  op: { readonly onZ: number; readonly angle: number },
  top: number | undefined,
  diameter: number,
): EdgeChamferRing[][] {
  const rings = all.map((level) => level.map((r) => ({ ...r, bevel: false })))
  // a flat bottom reaches as far at the face as at its depth: no cone
  const kept = withoutAsCut(rings, op, top, diameter, 0)
  if (kept.length === 0) return all.slice(-1)
  return kept.map((level) => level.map((r, i) => ({ ...r, bevel: i === level.length - 1 })))
}

/** One run as cut: its items at tip Z, and where a ring in the material is entered (E4b). */
interface Group {
  readonly items: Item[]
  readonly kind: PassKind
  readonly z: number
  /** A whole loop: it ends where it starts. */
  readonly closed: boolean
  /** Its ring's offset into the air (mm). */
  readonly offset: number
  readonly entry?: Vec2
  /** EB3d: a ramp in from the face before the items, and one out after them (Z along each). */
  readonly pre?: readonly Seg3[]
  readonly post?: readonly Seg3[]
  /** RE7: the line of edges beside it. */
  readonly line?: number
}

/**
 * DF950: whether `next` starts beside where `before` ended (`here`), so the tool stays down: two
 * whole loops one ring apart, the way over to the air at the depth just cut across cleared rings.
 */
function besideRing(before: Group, next: Group, here: Vec2, start: Vec2, tip: number): boolean {
  const near = (p: Vec2, across: number) => dist(p, here) <= 1.5 * Math.abs(across) + 0.01
  if (
    !before.closed ||
    !next.closed ||
    before.line !== next.line ||
    next.pre !== undefined ||
    before.post !== undefined
  )
    return false
  if (next.z < before.z - 1e-9 && next.entry !== undefined)
    return near(next.entry, tip / 2 - before.offset)
  return near(start, next.offset - before.offset)
}

/** The point of `rings` nearest `p`; undefined without rings. */
function nearestOn(rings: readonly (readonly Seg[])[], p: Vec2): Vec2 | undefined {
  let best: Vec2 | undefined
  let d = Infinity
  for (const r of rings)
    for (const s of r) {
      const q = segPoint(s, segClosest(s, p))
      const e = dist(q, p)
      if (e < d) {
        d = e
        best = q
      }
    }
  return best
}

/** A run of the tool axis: a whole loop, or an open stretch of one. */
interface Run {
  readonly segs: Seg[]
  readonly closed: boolean
  /**
   * EB3d: a ramp in before `segs` and out after them (in the run's direction), and whether it
   * starts or ends in the air (a run-out past a convex corner).
   */
  readonly pre?: readonly Seg3[]
  readonly post?: readonly Seg3[]
  readonly airIn?: boolean
  readonly airOut?: boolean
  /** RE7: the line of edges beside it (`EdgeReach.heightAt`). */
  readonly line?: number
}

/** What the rings of a bevel cut and leave (`met`: the body of one meets metal, DF1396). */
interface RingsMade {
  readonly groups: Group[][]
  readonly did: readonly Did[]
  readonly unlifted: readonly Vec2[]
  readonly leftOut: Vec2[][]
  readonly lost: number
  readonly noRoom: readonly (readonly Vec2[])[]
  readonly met: boolean
  /** What the rings left, where they were made with the body clear: in the order of `groups`. */
  readonly room?: LevelRoom
}

/** A run as cut (`group`), or why not: a wall in its way (`unreached`), else it cuts nothing. */
interface Made {
  readonly segs: readonly Seg[]
  readonly group?: Group
  readonly unreached?: true
}

/** A lift at a corner (E4a): from the ring's point along the bisector to `crease`, up to `top`. */
interface Lift {
  readonly crease: Vec2
  readonly top: Vec2
}

type Item = { readonly seg: Seg } | { readonly lift: Lift }

export function generateEdgeChamfer(
  input: EdgeChamferInput,
  port: Region2dPort,
  steps: Steps = noSteps,
): AppResult<Toolpath> {
  const { tool, cutting, heights, operation: op, strategy: st } = input
  const issues = commonIssues(input)
  issues.positive('operation.width', op.width)
  if (!(op.angle > 0 && op.angle < 180))
    issues.rule('invariant', 'operation.angle', 'range', 'angle must be in (0°, 180°)', {
      angle: op.angle,
    })
  if (st.tipOffset !== undefined && !(st.tipOffset >= 0))
    issues.rule('invariant', 'strategy.tipOffset', 'range', 'tipOffset must be ≥ 0', {
      tipOffset: st.tipOffset,
    })
  // DF601: a flat end mill's terraces; its "tip" is its whole flat bottom. EB6: a fillet's ball
  // end mill fits the air whole (its ring there is a ball radius into the air)
  const rough = st.rough
  const fillet = op.radius
  const ball = fillet !== undefined && rough === undefined && tool.type === 'ballEndMill'
  const tip = rough !== undefined || ball ? tool.diameter : (tool.tipDiameter ?? 0)
  if (rough !== undefined) {
    if (tool.type !== 'flatEndMill')
      issues.rule('check', 'tool.type', 'toolType', 'a bevel is roughed with a flat end mill')
    for (const k of ['stepdown', 'stepover'] as const)
      issues.positive(`strategy.rough.${k}`, rough[k])
  } else if (fillet !== undefined) {
    if (!ball && tool.type !== 'cornerRoundingMill')
      issues.rule(
        'check',
        'tool.type',
        'toolType',
        'a fillet needs a corner rounding end mill or a ball end mill',
      )
    else if (!ball && !(Math.abs((tool.roundRadius ?? 0) - fillet) <= ROUND_RADIUS_TOLERANCE))
      issues.rule(
        'check',
        'tool.roundRadius',
        'radius',
        'the tool radius differs from the fillet',
        {
          roundRadius: tool.roundRadius ?? 0,
          radius: fillet,
        },
      )
    if (st.scallop !== undefined) issues.positive('strategy.scallop', st.scallop)
  } else if (tool.type !== 'chamferMill' || tool.angle === undefined)
    issues.rule('check', 'tool.type', 'toolType', 'a chamfer needs a chamfer mill')
  else {
    if (Math.abs(tool.angle - op.angle) > CHAMFER_ANGLE_TOLERANCE)
      issues.rule('check', 'tool.angle', 'angle', 'the tool angle differs from the chamfer angle', {
        angle: tool.angle,
        chamfer: op.angle,
      })
    // E4a: any cutting edge does (several levels when it is shorter than the bevel)
    if (!(tool.diameter - tip > 2 * TOOL_FIT_TOLERANCE))
      issues.rule('check', 'tool.diameter', 'slant', 'the tool has no cutting edge', {
        cuttingEdge: Math.max(0, (tool.diameter - tip) / 2),
      })
  }
  // DF429, DF679: never cut a wall around the edge (a roughing's terraces stay within the bevel)
  const cone = {
    diameter: tool.diameter,
    tipDiameter: ball ? 0 : tip,
    ...(tool.angle === undefined ? {} : { angle: tool.angle }),
    fluteLength: tool.fluteLength,
  }
  const filletTool = filletToolOf(input)
  // RE7: with the part around it no wall refuses the tool: the stretch beside it stays sharp
  const around = input.edges
  const hit =
    rough !== undefined || around !== undefined
      ? undefined
      : fillet !== undefined
        ? filletHit(op.recess, fillet, filletTool, st.scallop)
        : recessShift(op, cone) === undefined
          ? contourHit(op, cone)
          : undefined
  if (hit !== undefined)
    issues.rule('check', 'tool.diameter', 'recess', 'the tool would cut the recess wall', {
      coneReach: hit.reach,
      clearance: hit.clearance,
    })
  // RE8: only the part shows how far the V-bit must keep off a sloped face: it is evaluated first
  if (fillet === undefined && around === undefined && op.recess?.slope !== undefined)
    issues.rule(
      'check',
      'operation.edge',
      'slope',
      'the part around the sloped edge is not evaluated yet',
    )
  // DF678: a slotted through hole's tip stays in the board
  if (rough === undefined && fillet === undefined && !tipWithin(op, loopChamferDepth(op)))
    issues.rule('check', 'operation.width', 'through', 'the chamfer is deeper than the board', {
      depth: loopChamferDepth(op),
      limit: op.tipLimit,
    })
  const { groove } = input
  // DF1299: without the part around it a groove is cut along its Line (`wallChamferRings`)
  if (groove !== undefined && around === undefined)
    issues.rule('check', 'operation.edge', 'edges', "the groove's edges are not evaluated yet")
  const loops = groove === undefined ? edgeChamferLoops(op, tip, port) : Ok([])
  if (loops.isErr()) return Err(loops.unwrapErr())
  // air narrower than the tip everywhere: nothing of the edge is reached
  if (groove === undefined && loops.unwrap().filter((r) => r.length > 0).length === 0)
    issues.rule('check', 'tool.tipDiameter', 'tip', "the tip does not fit the edge's opening", {
      tipDiameter: tip,
    })
  const ok = issues.result('generateEdgeChamfer', input.planOperationId)
  if (ok.isErr()) return Err(ok.unwrapErr())

  if (groove !== undefined) {
    const above = aboveFloor({ ...op, wall: groove.wall })
    if (above.isErr()) return Err(above.unwrapErr())
  }
  const made = ringsOf(input, op, st.tipOffset ?? 0, st.roughed, port)
  if (made.isErr()) return Err(made.unwrapErr())
  let { all, levels, bySide } = made.unwrap()
  const edges = loopChamferEdgeLoops(op)
  const every = choosesEveryLoop(op)
  const corners = op.cornerLift === true && rough === undefined ? loopChamferLiftCorners(op) : []
  const w = op.edge.within
  // on a split piece: the stretches within the cell grown by the tool's radius at the face
  const grown = tip / 2 + op.width
  const box: [Vec2, Vec2] | undefined =
    w === undefined
      ? undefined
      : [
          [w.min[0] - grown, w.min[1] - grown],
          [w.max[0] + grown, w.max[1] + grown],
        ]
  const keep = every ? undefined : (p: Vec2) => nearChosenLoop(edges, p)
  // E4b, a bottom chamfer: lift over the through profile's tabs (the stretches whose nearest edge
  // point lies within the tab's gap), so the tabs holding the part stay whole
  const tabs = op.edge.tabs ?? []
  const skip =
    tabs.length === 0
      ? undefined
      : (p: Vec2) => {
          const q = closestOnChains(
            edges.map((e) => e.loop),
            p,
          )?.point
          return (
            q !== undefined && tabs.some((t) => dist(q, t.at) < loopChamferTabGap(t, op.width, tip))
          )
        }
  // where a ring inside the material is entered: the nearest point of its level's first ring,
  // in the air beside the edge (E4b: never a plunge into material)
  const airRings = loops.unwrap().filter((r) => r.length > 0)
  // EB3b: a stock outline's runs (open past unpicked corners, by `stockRuns`) lift over the
  // workholding: the stretches whose tool reaches a keep-out zone are not cut
  const stock = op.edge.stock !== undefined
  const runOut = stockRunOut(tool.diameter, op.width)
  const held = stock ? heldSkip(st.keepOut ?? [], tool.diameter / 2, port) : Ok(undefined)
  if (held.isErr()) return Err(held.unwrapErr())
  // RE7: tabs, clamps and other pieces' stretches are left on purpose
  const heldAt = held.unwrap()
  const spots: { -readonly [K in keyof ReachSpots]: ReachSpots[K] } = {
    left: (p) => skip?.(p) === true || heldAt?.(p) === true || !keepIn(p, box),
    // beside a tab the design ends the bevel square, half-way along the cone's own end
    ...(tabs.length === 0
      ? {}
      : {
          slack: (p) =>
            tabs.some((t) => dist(p, t.at) < loopChamferTabGap(t, op.width, tip) + 2 * op.width)
              ? loopChamferDepth(op) / 2
              : 0,
        }),
  }
  if (groove !== undefined) {
    // DF1299: the groove's round ends are not bevelled: past the ends of its rings as they are
    // without the walls around (a ring moved off a wall ends sooner, which is said)
    const { recess: _around, ...open } = op
    const own = ringsOf(input, open, 0, undefined, port)
    if (own.isErr()) return Err(own.unwrapErr())
    const past: ((p: Vec2) => boolean)[] = []
    for (const ring of own.unwrap().all.flat()) {
      const run = grooveRunOf(input, ring)
      if (run.isErr()) return Err(run.unwrapErr())
      const one = run.unwrap()
      if (one !== undefined) past.push(pastEnds(one))
    }
    spots.left = (p) => past.some((f) => f(p))
  }
  let reach: EdgeReach | undefined
  let partly: Rings['partly']
  if (around !== undefined) {
    const best = reachingRings(input, around, made.unwrap(), port, spots)
    if (best.isErr()) return Err(best.unwrapErr())
    ;({ all, levels, bySide, reach, partly } = best.unwrap())
  }
  const face = stock ? stockFaceSize(op) : undefined
  // EB3d: single sides of a cut loop: open runs along the chosen sides, each end shaped by its
  // corner (run out, stop, ramp out)
  const sideEnds = op.edge.sides !== undefined ? loopSideEnds(op) : undefined
  const inAir = (p: Vec2) =>
    face !== undefined &&
    (p[0] < -1e-9 || p[1] < -1e-9 || p[0] > face.length + 1e-9 || p[1] > face.width + 1e-9)

  // RE7: the highest edge may lie above the operation's face
  const highest = reach === undefined || reach.top < op.onZ + SAME_LEVEL ? op.onZ : reach.top
  const retract = highest + heights.retractHeight
  const at = (p: Vec2, z: number): Vec3 => [p[0], p[1], z]
  /** One ring as cut, from over its start (`stay`: from where the ring before ended); its end. */
  const cutRing = (
    b: MoveBuilder,
    ring: Group,
    stay?: { readonly at: Vec2; readonly z: number },
  ): Vec2 => {
    const start = itemsStart(ring.items)
    // down in the air beside the edge (the edge's operation cut it), one loop, out; a ring in
    // the material steps in from the air at its depth (E4b: the cut beside it is cleared).
    // EB3d: a ramp in starts at the face and runs down along the edge to the run
    const first = ring.pre?.[0]
    const from = first === undefined ? start : segPoint(first.seg, 0)
    const down = ring.entry ?? from
    if (stay !== undefined) {
      // over to the air at the depth just cut, then down; or up out of the cut first
      if (ring.z < stay.z) b.line(at(down, stay.z), cutting.feedRate, 'link')
      else b.line(at(stay.at, ring.z), cutting.plungeRate, 'link')
    } else {
      b.rapid(at(down, heights.clearanceHeight), 'traverse')
      b.rapid(at(down, retract), 'approach')
    }
    if (stay === undefined || ring.z < stay.z)
      b.line(at(down, first?.z0 ?? ring.z), cutting.plungeRate, 'plunge')
    if (ring.entry !== undefined && first !== undefined)
      b.line(at(from, first.z0), cutting.feedRate, 'leadIn')
    for (const s of ring.pre ?? []) b.seg(s, cutting.feedRate, 'cut')
    if (ring.entry !== undefined || stay !== undefined)
      b.line(at(start, ring.z), cutting.feedRate, 'leadIn')
    let p = start
    for (const it of ring.items) {
      if ('seg' in it) {
        for (const s of flat([it.seg], ring.z)) b.seg(s, cutting.feedRate, 'cut')
        p = segPoint(it.seg, 1)
        continue
      }
      // the corner lift: along the bisector to the crease, up it to the face, back (all `cut`)
      b.line(at(it.lift.crease, ring.z), cutting.feedRate, 'cut')
      b.line(at(it.lift.top, op.onZ), cutting.feedRate, 'cut')
      b.line(at(it.lift.crease, ring.z), cutting.feedRate, 'cut')
      b.line(at(p, ring.z), cutting.feedRate, 'cut')
    }
    // EB3d: a ramp out along the edge up to the face
    for (const s of ring.post ?? []) {
      b.seg(s, cutting.feedRate, 'cut')
      p = segPoint(s.seg, 1)
    }
    return p
  }
  const b = new MoveBuilder()
  let kind: PassKind | undefined
  let here: Vec2 = [0, 0]
  const fades = rough === undefined && fillet === undefined
  // DF1341: in levels the rings on the way go on past the end of a stretch too: the shank of the
  // level below passes there
  const inLevels = levels.length > 1 && !bySide
  // DF1396: whether there is room for the V-bit's body: beside what the levels above a ring left, and
  // (DF1418) beside a higher side of the edge or a face that climbs, with one level too. Asked where
  // this V-bit runs every ring its bevel needs
  const asksBody =
    around !== undefined &&
    reach !== undefined &&
    fades &&
    !bySide &&
    groove === undefined &&
    // after an end mill: only where the V-bit still runs every ring, so no metal is taken for gone
    (st.roughed === undefined || all.flat().length === levels.flat().length)
  // DF1418: rings that need no level above them only keep the shank clear: their listed flutes cut
  const flutes = fluteAboveCone(cone, op.angle)
  const climbing = around?.faces.some((f) => climbs(f.gradient)) === true
  const bodyMay = inLevels && !climbing && (reach?.sharp ?? 0) > 0 ? undefined : flutes
  // the material check's own question, of levels whose stretches end beside material; a recut's rings
  // and roughed ones stay as they are for it
  const asksRoom =
    asksBody &&
    inLevels &&
    (reach?.sharp ?? 0) > 0 &&
    input.material === undefined &&
    st.roughed === undefined
  // DF1412: a recut's old bevel is gone but near the ends, where all its rings run again
  const oldDepth = op.onZ - (input.material?.top ?? op.onZ)
  const gone = (p: Vec2, d: number): number =>
    oldDepth > 0 && partly?.near(p) !== true
      ? Math.max(0, oldDepth - d / Math.tan((op.angle * Math.PI) / 360))
      : 0
  const newRoom = (clear: boolean) =>
    new LevelRoom(
      tool,
      around!,
      { width: op.width, depth: loopChamferDepth(op) },
      (p) => (clear ? reach!.faceBeside(p) : reach!.beside(p)),
      clear,
      gone,
    )
  let fine: LevelRoom | undefined
  /** The bevel's metal before its first ring; `clear`: read finely, made once. */
  const roomFor = (clear: boolean): LevelRoom =>
    clear ? (fine ??= newRoom(true)).copy() : newRoom(false)
  /** A ring's fed moves at the heights of its edge. */
  const movesOf = (ring: Group): Move[] => {
    const own = new MoveBuilder()
    own.pass(ring.kind)
    cutRing(own, ring)
    return besideEdges(
      own.build(),
      reach!,
      [{ from: 0, line: ring.line }],
      op.onZ,
    )[0]!.moves.slice()
  }
  /**
   * The rings of every level; `clear`: each ends where the ones before it leave the V-bit's whole
   * body room, undefined when one cannot; `drop`: that one is left out instead.
   */
  const ringsMade = (clear: boolean, drop = false): AppResult<RingsMade | undefined> => {
    // per level the rings from the edge out to the bevel; each ring's loops nearest-neighbour
    const groups: Group[][] = []
    // RE7: what no way in from the air reaches (mm)
    let lost = 0
    // DF1167: what each ring really cut, and the corners left without their lift
    const did: Did[] = []
    const unlifted: Vec2[] = []
    // DF1407: where it stays sharp beside what `reach` tells
    const leftOut: Vec2[][] = []
    // DF1396: the places of rings that found no room
    const noRoom: Vec2[][] = []
    const room = (clear ? asksBody : asksRoom) ? roomFor(clear) : undefined
    let met = false
    // where the ring asked before ends: rings are asked in the order they run
    let end: Vec2 = [0, 0]
    for (const ring of levels.flat()) {
      const wallRun = grooveRunOf(input, ring)
      if (wallRun.isErr()) return Err(wallRun.unwrapErr())
      const rings =
        stock || groove !== undefined
          ? Ok([])
          : ring.offset === tip / 2
            ? loops
            : edgeChamferRings(op, ring.offset, port)
      if (rings.isErr()) return Err(rings.unwrapErr())
      const z = op.onZ - ring.depth
      const lifts = (ring.bevel ? corners : [])
        .map((c) => liftAt(c, ring, op.width, tip / 2))
        .filter((l) => {
          // RE7: a corner whose lift would touch a wall stays round, the rest of the edge is cut
          const free = reach?.liftClear(l.lift.crease, l.lift.top, ring.depth) !== false
          if (!free) {
            lost += dist(l.lift.crease, l.lift.top)
            unlifted.push(l.lift.top)
            leftOut.push([l.lift.top])
          }
          return free
        })
      const group: Group[] = []
      const whole: Run[] =
        groove !== undefined
          ? [wallRun.unwrap() ?? []].flat()
          : stock
            ? stockRuns(op, ring.offset, runOut, held.unwrap())
            : sideEnds !== undefined
              ? rings
                  .unwrap()
                  .filter((x) => x.length > 0)
                  .flatMap((r) =>
                    rough !== undefined
                      ? roughSideRuns(
                          r,
                          (p) => keepIn(p, box) && keep!(p),
                          edges,
                          sideEnds,
                          tip / 2,
                          ring.offset,
                          skip,
                        )
                      : sideRuns(r, (p) => keepIn(p, box) && keep!(p), sideEnds, {
                          offset: ring.offset,
                          runOut,
                          z,
                          // DF886: the ramp rises the bevel's depth (the tip ends its offset below the face)
                          depth: ring.bevel ? ring.depth - (ring.drop ?? 0) : 0,
                        }),
                  )
              : rings
                  .unwrap()
                  .filter((x) => x.length > 0)
                  .flatMap((r) => runsOf(r, box, keep, skip))
      const runs =
        reach === undefined
          ? whole
          : whole
              .flatMap((r) => {
                // a ring inside starts its run-out so far before the corner
                const clear = tool.diameter / 2 + Math.max(0, tip / 2 - ring.offset)
                const short = shortRunOuts(reach, r, ring.depth, clear)
                const airEnds = [r.airIn === true, r.airOut === true] as const
                const fade = fades && (ring.bevel || inLevels)
                return reachedRuns(reach, short, ring, fade, op.onZ, airEnds)
              })
              .flatMap((r) => (partly?.rings.has(ring) === true ? runsWhere(r, partly.near) : [r]))
      const cutNow: Seg[] = []
      const loopsOf = stock ? 0 : rings.unwrap().filter((x) => x.length > 0).length
      const groupOf = (run: Run): AppResult<Made> => {
        const climb = st.direction === 'climb'
        const segs = climb ? run.segs : [...run.segs].reverse().map(segReverse)
        const rampIn = climb ? run.pre : run.post === undefined ? undefined : reverse3(run.post)
        const post = climb ? run.post : run.pre === undefined ? undefined : reverse3(run.pre)
        const way = run.closed ? startAtLongest(segs) : segs
        const items = withLifts(way, lifts)
        let pre =
          groove === undefined || run.airIn === true
            ? rampIn
            : grooveEntry(way, rampIn, z, op.onZ, groove.rampAngle)
        // DF1341: a way in that starts below the face in the material steps in from the air
        let preEntry: Vec2 | undefined
        const deep = pre?.[0]
        const inside = groove === undefined && ring.offset < tip / 2 - 1e-9 && run.airIn !== true
        if (inLevels && inside && deep !== undefined && deep.z0 < op.onZ - 1e-6) {
          const from = segPoint(deep.seg, 0)
          preEntry = nearestOn(airRings, from)
          const depth = op.onZ - deep.z0
          if (preEntry !== undefined && reach?.clear(preEntry, from, depth, run.line!) === false)
            pre = preEntry = undefined
        }
        // EB3b: a stock run starting past a corner starts in the air: no step in. EB3d: nor does a
        // run-out past a convex corner or a ramp in from the face
        const airStart =
          inAir(itemsStart(items)) || (climb ? run.airIn : run.airOut) === true || pre !== undefined
        const entry =
          ring.offset < tip / 2 - 1e-9 && !airStart
            ? nearestOn(airRings, itemsStart(items))
            : preEntry
        // RE7: the way in from the air may not enter the part either
        if (entry !== undefined && entry !== preEntry && reach !== undefined) {
          const start = itemsStart(items)
          if (!reach.clear(entry, start, ring.depth, run.line!)) {
            return Ok(ring.bevel ? { segs, unreached: true } : { segs })
          }
        }
        // DF1123: single sides: where the end mill has no air beside it, the V-bit cuts alone
        if (
          rough !== undefined &&
          (sideEnds !== undefined || (reach !== undefined && reach.sharp >= LEAST_SHARP)) &&
          !steppedInto(entry, items, tip, ring)
        )
          return Ok({ segs })
        // DF601: a terrace ring steps in from the air beside its own stretch of the edge; air
        // only far off (another loop, a narrow neck) would drag the end mill through material
        if (rough !== undefined && !airStart && !steppedInto(entry, items, tip, ring)) {
          const refused = noRoughAir(input, tool.diameter)
          if (refused.isErr()) return Err(refused.unwrapErr())
        }
        const group: Group = {
          items,
          kind: rough !== undefined ? 'rough' : ring.bevel ? 'finish' : 'rough',
          z,
          closed: run.closed,
          offset: ring.offset,
          ...(entry === undefined ? {} : { entry }),
          ...(pre === undefined ? {} : { pre }),
          ...(post === undefined ? {} : { post }),
          ...(run.line === undefined ? {} : { line: run.line }),
        }
        return Ok({ segs, group })
      }
      const wholes: { readonly run: Run; readonly made: Made }[] = []
      for (const run of runs) {
        const made = groupOf(run)
        if (made.isErr()) return Err(made.unwrapErr())
        wholes.push({ run, made: made.unwrap() })
      }
      const waiting = [...wholes]
      const cut = new Map<Run, Made>()
      while (waiting.length > 0) {
        const next = room === undefined ? 0 : nearestStart(waiting, end)
        const { run, made } = waiting.splice(next, 1)[0]!
        let one = made
        if (
          room !== undefined &&
          !met &&
          one.group !== undefined &&
          !room.cut(movesOf(one.group), clear ? bodyMay : undefined)
        ) {
          if (!clear) met = true
          else {
            let shorter: Made | undefined
            for (const spare of SPARES) {
              const short = shortened(
                room,
                reach!,
                run,
                ring,
                op.onZ,
                airRings,
                st.direction,
                tip,
                spare,
                bodyMay,
              )
              if (short === undefined && !drop) return Ok(undefined)
              if (short?.run === undefined) break
              const next = groupOf(short.run)
              if (next.isErr()) return Err(next.unwrapErr())
              const now = next.unwrap()
              if (now.group !== undefined && !room.cut(movesOf(now.group), bodyMay)) continue
              noRoom.push(...short.left)
              shorter = now
              break
            }
            if (shorter === undefined) {
              // DF1418: a loop with no room anywhere is not left half cut: the check refuses it
              if (run.closed) return Ok(undefined)
              noRoom.push(placesOf(run.segs))
              continue
            }
            one = shorter
          }
        }
        cut.set(run, one)
        if (room !== undefined && one.group !== undefined) end = groupEnd(one.group)
      }
      for (const one of clear ? cut.values() : wholes.flatMap(({ run }) => cut.get(run) ?? [])) {
        const { segs } = one
        if (one.unreached === true) {
          lost += segsLen(segs)
          leftOut.push([segPoint(segs[0]!, 0), segPoint(segs.at(-1)!, 1)])
        }
        if (one.group === undefined) continue
        cutNow.push(...segs)
        group.push(one.group)
      }
      // DF1299: a groove too short for this ring
      if (groove !== undefined && ring.bevel && whole.length === 0) lost = reach?.length ?? 0
      groups.push(group)
      did.push({
        segs: cutNow,
        whole: loopsOf > 0 && group.length === loopsOf && group.every((g) => g.closed),
        ...(partly?.rings.has(ring) === true ? { only: partly.near } : {}),
      })
    }
    return Ok({
      groups,
      did,
      unlifted,
      leftOut,
      lost,
      noRoom,
      met,
      ...(clear && room !== undefined ? { room } : {}),
    })
  }
  const asMade = ringsMade(false)
  if (asMade.isErr()) return Err(asMade.unwrapErr())
  let ringsNow = asMade.unwrap()!
  // DF1412: above its cone the V-bit cuts with its listed flutes only. Where metal could stand higher
  // beside a tip this deep, the rings are asked with the whole body
  const outreached = (depth: number) =>
    asksBody &&
    (depth + spanZ(around) - cuttingHeight(tool) > flutes + 1e-9 ||
      // DF1418: uphill the face stands higher than the edge
      climbing)
  const look = (): { readonly room: LevelRoom; readonly rubs: boolean } => {
    const room = roomFor(true)
    const all = asRun(ringsNow.groups)
    return { room, rubs: !all.every((g) => room.cut(movesOf(g), flutes)) }
  }
  let left: LevelRoom | undefined
  if (!ringsNow.met && outreached(maxOf(levels.flat().map((r) => r.depth)))) {
    const { room, rubs } = look()
    if (!rubs) left = room
    else {
      const again = ringsMade(true, true)
      if (again.isErr()) return Err(again.unwrapErr())
      ringsNow = again.unwrap() ?? ringsNow
    }
  }
  if (ringsNow.met) {
    // DF1396: the material check would refuse these: all are made again with the body clear. Where
    // that cannot be they stay as they are, for the check to refuse
    const again = ringsMade(true)
    if (again.isErr()) return Err(again.unwrapErr())
    ringsNow = again.unwrap() ?? ringsNow
  }
  const { groups, did, unlifted, leftOut, lost, noRoom } = ringsNow
  left ??= ringsNow.room
  // DF1396: rings made with the body clear run in the order asked: each needs the room the ones before
  // it made
  const inOrder = new Set(ringsNow.room === undefined ? [] : groups)
  if (noRoom.length > 0) reach!.leaveSharp(noRoom)
  // DF1344: straight stretches beside a wall nearer than the bevel is wide, from further in the hole
  const besideWalls =
    reach !== undefined &&
    around !== undefined &&
    st.atWall !== undefined &&
    fades &&
    !stock &&
    groove === undefined
      ? bevelsAtWalls(around, reach, op, cone, st.atWall, (p) => spots.left?.(p) === true)
      : []
  // DF1396, DF1412: only where the listed flutes reach all that stands there
  if (left === undefined && outreached(maxOf([0, ...besideWalls.flatMap((w) => w.depths)])))
    left = look().room
  const roomThere = left
  const atWalls =
    roomThere === undefined
      ? besideWalls
      : withRoom(besideWalls, (w) =>
          roomThere.copy().cut(
            w.depths.flatMap((d) => movesOf(wallGroup(w, op.onZ - d, st.direction))),
            flutes,
          ),
        )
  for (let k = 0; k < maxOf([0, ...atWalls.map((w) => w.depths.length)]); k++)
    groups.push(
      atWalls.flatMap((w): Group[] =>
        k >= w.depths.length ? [] : [wallGroup(w, op.onZ - w.depths[k]!, st.direction)],
      ),
    )
  const total = groups.reduce((s, g) => s + g.length, 0)
  if (rough !== undefined && sideEnds !== undefined && reach === undefined && total === 0) {
    const refused = noRoughAir(input, tool.diameter)
    if (refused.isErr()) return Err(refused.unwrapErr())
  }
  const single = all.length === 1 && all[0]!.length === 1
  let done = 0
  // DF950: terraces and the cone-side levels of one loop stay down between their rings
  const staysDown =
    groove === undefined &&
    (rough !== undefined || bySide) &&
    atWalls.length === 0 &&
    groups.every((g) => g.length <= 1)
  let before: Group | undefined
  // RE7: the line of edges beside the moves from the `from`th on
  const beside: { readonly from: number; readonly line: number | undefined }[] = []
  for (const group of groups) {
    // patterns P3: hundreds of cells take a grid of the start points (no golden has that many)
    const index =
      group.length > NEAREST_GRID_MIN && !inOrder.has(group)
        ? new NearestStarts(group.map((r) => itemsStart(r.items)))
        : undefined
    const left = index === undefined ? group : []
    for (let n = 0, count = group.length; n < count; n++) {
      const step = steps.step({ done, total, label: `loop ${done + 1}/${total}` })
      if (step.isErr()) return Err(step.unwrapErr())
      // loops in nearest-neighbour order of their start points
      let ring: Group
      if (index !== undefined) ring = group[index.take(here)]!
      else {
        ring = left.splice(inOrder.has(group) ? 0 : nearestOf(left.map(startOf), here), 1)[0]!
      }
      // one `finish` pass for the one-ring chamfer (E1); rough and finish rings by kind (E4a)
      const k = single ? 'finish' : ring.kind
      const start = itemsStart(ring.items)
      const stay = staysDown && before !== undefined && besideRing(before, ring, here, start, tip)
      if (before !== undefined && !stay) b.rapid(at(here, heights.clearanceHeight), 'retract')
      if (k !== kind) b.pass((kind = k))
      if (reach !== undefined) beside.push({ from: b.count, line: ring.line })
      here = cutRing(b, ring, stay ? { at: here, z: before!.z } : undefined)
      before = ring
      done++
    }
  }
  // straight up where a run ends (a closed ring ends at its start)
  if (before !== undefined) b.rapid(at(here, heights.clearanceHeight), 'retract')
  if (reach !== undefined) {
    const tp = toolpath(input, besideEdges(b.build(), reach, beside, op.onZ))
    const length = Math.min(reach.length, Math.max(0, reach.sharp - lengthAtWalls(atWalls)) + lost)
    const steep = reach.steep >= LEAST_STRETCH ? { steep: reach.steep } : {}
    const into = deepestInWaste(tp, reach)
    return Ok({
      ...tp,
      ...(rough === undefined && length >= LEAST_STRETCH
        ? {
            sharp: [
              {
                operation: op.id,
                length,
                of: reach.length,
                ...steep,
                places: reach.sharpPlaces(leftOut),
              },
            ],
          }
        : {}),
      ...(into > INTO_WASTE ? { intoOffcut: into } : {}),
      ...(rough === undefined && fillet === undefined
        ? cutEdgesOf(op, reach, did, unlifted, atWalls)
        : {}),
    })
  }
  // DF668: an edge that is not level: every fed move follows the edge's height beside it
  const top = op.edge.top
  const passes = b.build()
  // DF714: a fillet on a sloped face: the tool lifted off everything but what the round takes
  const slope = fillet === undefined ? undefined : op.recess?.slope
  const lift =
    slope === undefined ? undefined : filletLift(slope, fillet!, filletTool, rough?.leave ?? 0)
  const least = lift === undefined ? undefined : (p: Vec2) => lift(p)?.z
  return Ok(
    toolpath(
      input,
      top === undefined && least === undefined ? passes : drapePasses(passes, top, op.onZ, least),
    ),
  )
}

/** DF1299: the way of `ring` along the input's groove; undefined: no groove, or nothing is left. */
function grooveRunOf(
  input: EdgeChamferInput,
  ring: EdgeChamferRing,
): AppResult<GrooveRun | undefined> {
  const { groove, operation: op, tool } = input
  if (groove === undefined) return Ok(undefined)
  return grooveRun({ id: op.id, angle: op.angle, wall: groove.wall }, ring, tool, groove.face)
}

/**
 * DF1299: the way in along a stretch of a groove that may still be solid: from the face down along
 * the stretch, then up and down its fade (`fade`) where that does not start at the face.
 */
function grooveEntry(
  way: readonly Seg[],
  fade: readonly Seg3[] | undefined,
  z: number,
  onZ: number,
  angle: number,
): readonly Seg3[] {
  if (fade !== undefined && fade[0]!.z0 >= onZ - 1e-6) return fade
  return [
    ...rampDown(way, z, onZ, angle),
    ...(fade === undefined ? [] : [...reverse3(fade), ...fade]),
  ]
}

/** DF1167: what a ring cut: all of its loops, or some stretches (`only`: it cut nothing but air elsewhere). */
interface Did {
  readonly segs: readonly Seg[]
  readonly whole: boolean
  readonly only?: (p: Vec2) => boolean
}

/** DF1167: a place was cut when the tool's axis passed this near (mm). */
const PASSED = 0.03

/** DF1344: one level of a stretch at a wall: down and up clear of the wall, across at its depth. */
function wallGroup(w: WallStretch, z: number, direction: CutDirection): Group {
  const climb = direction === 'climb'
  const seg = climb ? w.way : segReverse(w.way)
  const [entry, out] = climb ? [w.from, w.to] : [w.to, w.from]
  return {
    items: [{ seg }],
    kind: 'finish',
    z,
    closed: false,
    offset: 0,
    entry,
    post: flat([{ kind: 'line', from: segPoint(seg, 1), to: out }], z),
    line: w.line,
  }
}

/** DF1167: the stretches of `op`'s edges its bevel was cut on; absent when there are none. */
function cutEdgesOf(
  op: EdgeChamferOperation,
  reach: EdgeReach,
  did: readonly Did[],
  unlifted: readonly Vec2[],
  atWalls: readonly WallStretch[],
): Pick<Toolpath, 'cutEdges'> {
  const usual = reach.cutAlong(
    (k, p) => {
      const ring = did[k]
      if (ring === undefined) return false
      return (
        ring.whole ||
        ring.only?.(p) === false ||
        ring.segs.some((s) => dist(segPoint(s, segClosest(s, p)), p) <= PASSED)
      )
    },
    // the metal in a corner without its lift reaches a bevel's width along both edges
    (q) => unlifted.some((c) => dist(c, q) <= 2 * op.width),
  )
  const runs = atWalls.length === 0 ? usual : withWalls(usual, atWalls)
  return runs.some((r) => r.length > 0) ? { cutEdges: [{ operation: op.id, runs }] } : {}
}

/** DF1167: the stretches of `run` where `near` holds. */
function runsWhere(run: Run, near: (p: Vec2) => boolean): Run[] {
  const parts = run.closed
    ? runsOf(run.segs, undefined, undefined, (p) => !near(p))
    : openRuns(run.segs, (p) => !near(p))
  const { segs: _all, closed: _closed, pre, post, airIn, airOut, ...rest } = run
  const first = near(segPoint(run.segs[0]!, 0))
  const last = near(segPoint(run.segs.at(-1)!, 1))
  return parts.map((r, i) => ({
    ...rest,
    ...r,
    ...(airIn === true && first && i === 0 ? { airIn } : {}),
    ...(airOut === true && last && i === parts.length - 1 ? { airOut } : {}),
    // DF1341: the shank of the level below passes where the run goes on
    ...(pre !== undefined && first && i === 0 ? { pre } : {}),
    ...(post !== undefined && last && i === parts.length - 1 ? { post } : {}),
  }))
}

/** RE7: two edges are at one height within this (mm). */
const SAME_LEVEL = 1e-3
/** RE7: rings that leave this much less sharp are better (mm); less than `LEAST_STRETCH` is not said. */
const LEAST_SHARP = 0.5

/** The rings of an edge chamfer as cut: `all` of its bevel or roughing, `levels` without those that cut nothing. */
interface Rings {
  readonly all: EdgeChamferRing[][]
  readonly levels: EdgeChamferRing[][]
  /** DF950: cut with the cone's side alone. */
  readonly bySide: boolean
  /** DF1167: rings inside a recut chamfer's old bevel, cut only where `near` metal still stands. */
  readonly partly?: {
    readonly rings: ReadonlySet<EdgeChamferRing>
    readonly near: (p: Vec2) => boolean
  }
}

/** The rings of `op`, the input's operation (RE7: or it without the walls around). */
function ringsOf(
  input: EdgeChamferInput,
  op: EdgeChamferOperation,
  tipOffset: number,
  roughed: EdgeChamferStrategy['roughed'],
  port: Region2dPort,
  cone = coneOfInput(input),
): AppResult<Rings> {
  const { tool, strategy: st } = input
  const { rough } = st
  const fillet = op.radius
  const ball = fillet !== undefined && rough === undefined && tool.type === 'ballEndMill'
  const tip = rough !== undefined || ball ? tool.diameter : (tool.tipDiameter ?? 0)
  // DF950: the V-bit's levels cut with the cone's side alone, where they can
  const left =
    rough === undefined && fillet === undefined && roughed !== undefined
      ? flankRoughing(op, cone, tipOffset, roughed, port)
      : Ok(undefined)
  if (left.isErr()) return Err(left.unwrapErr())
  const bySide =
    rough === undefined &&
    fillet === undefined &&
    flankPositions(op, cone, tipOffset, left.unwrap()) !== undefined
  const inSlot = (rings: EdgeChamferRing[][]) =>
    st.slot === undefined
      ? rings
      : slotLevels(rings, { ...coneOfInput(input), angle: tool.angle ?? op.angle }, st.slot)
  const all =
    rough !== undefined
      ? bevelRoughPasses(op, tool.diameter / 2, rough)
      : fillet !== undefined
        ? ball
          ? filletBallPasses(fillet, tool.diameter / 2, st.scallop ?? FILLET_SCALLOP, op.edge.depth)
          : filletRoundingPasses(fillet, tip)
        : inSlot(edgeChamferPasses(op, cone, tipOffset, left.unwrap()))
  // DF135 C4 follow-up: a recut chamfer drops the rough rings that lie in its as-cut bevel
  const asCut =
    fillet !== undefined
      ? all
      : rough !== undefined
        ? terracesBesideAsCut(all, op, input.material?.top, tip)
        : withoutAsCut(all, op, input.material?.top, tip, tool.angle)
  // DF601: after a flat-end-mill roughing, the V-bit's rings that meet nothing it left go
  return (
    rough === undefined && roughed !== undefined
      ? withoutRoughed(asCut, op, roughed, { tipDiameter: tip, angle: tool.angle }, port)
      : Ok(asCut)
  ).map((levels) => ({ all, levels, bySide }))
}

/** The input's V-bit as the bevel's rules read it. */
const coneOfInput = ({ tool }: EdgeChamferInput): Cone => ({
  diameter: tool.diameter,
  tipDiameter: tool.tipDiameter ?? 0,
  ...(tool.angle === undefined ? {} : { angle: tool.angle }),
  fluteLength: tool.fluteLength,
})

/** The input's tool as a fillet's rules read it. */
const filletToolOf = (input: EdgeChamferInput): FilletTool => {
  const { tool, strategy } = input
  const ball = strategy.rough === undefined && tool.type === 'ballEndMill'
  return {
    ...coneOfInput(input),
    tipDiameter: strategy.rough !== undefined ? tool.diameter : ball ? 0 : (tool.tipDiameter ?? 0),
    shape: ball ? 'ball' : strategy.rough !== undefined ? 'flat' : 'rounding',
  }
}

/** RE8: a cone that reaches `by` times less far from its tip. */
const shrunk = (c: Cone, by: number): Cone => {
  const tip = c.tipDiameter ?? 0
  return {
    ...c,
    diameter: tip + (c.diameter - tip) / by,
    ...(c.fluteLength === undefined ? {} : { fluteLength: c.fluteLength / by }),
  }
}

/**
 * RE7: the rings that leave least of the edges sharp: the ones the walls around ask for (`made`),
 * else with the point on the bevel's bottom, else as if there were no walls.
 */
function reachingRings(
  input: EdgeChamferInput,
  around: ChamferEdges,
  made: Rings,
  port: Region2dPort,
  spots: ReachSpots,
): AppResult<Rings & { readonly reach: EdgeReach }> {
  const best = ringsReaching(input, around, made, port, spots)
  const { material, cutBefore, ...inFull } = input
  if (best.isErr() || material === undefined || input.operation.radius !== undefined) return best
  // DF1167: the old bevel counts only where the run cut the edge
  const standing = (reach: EdgeReach) => {
    const open = uncovered(around.runs, cutBefore)
    const level = reach.stretches(true)
    return reach.stretches().map((r, i) => (level[i]!.length === 0 ? [...r] : overlap(r, open[i]!)))
  }
  // DF1341: at the end of a stretch the old bevel's levels stopped elsewhere, and the shank of the
  // deeper ones needs their room
  const roomAt = ({ levels, bySide, reach }: Rings & { readonly reach: EdgeReach }): Vec2[] =>
    input.strategy.rough === undefined && !bySide && levels.length > 1 ? reach.ends() : []
  const all = best.unwrap()
  if (standing(all.reach).every((r) => r.length === 0) && roomAt(all).length === 0) return best
  const { operation: op, tool, strategy: st } = input
  return ringsOf(inFull, op, st.tipOffset ?? 0, st.roughed, port).andThen((all) =>
    ringsReaching(inFull, around, all, port, spots).map((full) => {
      // an end mill's terraces are cut in full: the V-bit after them counts on it
      if (st.rough !== undefined) return full
      const rings = full.levels.flat()
      const kept = withoutAsCut(full.levels, op, material.top, tool.tipDiameter ?? 0, tool.angle)
      const needed = new Set(kept.flat())
      const metal = new EdgeTopIndex({
        chains: cutStretches(around.runs, standing(full.reach)).runs,
      })
      const far = tool.diameter / 2 + op.width
      const ends = roomAt(full)
      return {
        ...full,
        partly: {
          rings: new Set(rings.filter((x) => !needed.has(x))),
          near: (p: Vec2) =>
            (metal.place(p)?.d ?? Infinity) <= far ||
            ends.some((q) => dist(p, q) <= op.width + LEAST_STRETCH),
        },
      }
    }),
  )
}

/** `reachingRings` with what of the old bevel the input counts as gone. */
function ringsReaching(
  input: EdgeChamferInput,
  around: ChamferEdges,
  made: Rings,
  port: Region2dPort,
  spots: ReachSpots,
): AppResult<Rings & { readonly reach: EdgeReach }> {
  const { tool, operation, strategy: st } = input
  const roughR = st.rough !== undefined
  const fillet = operation.radius
  const asked = st.tipOffset ?? 0
  const level = coneOfInput(input)
  const tanHalf = Math.tan((operation.angle * Math.PI) / 360)
  const shape = { width: operation.width, cot: 1 / tanHalf }
  // RE8: along an edge that climbs the cone reaches less far across the bevel
  const wider =
    roughR || fillet !== undefined
      ? 1
      : stretchOf(around, shape, tool.diameter / 2, asked * tanHalf)
  const cone = wider > 1 + 1e-6 ? shrunk(level, wider) : level
  const span = (cone.diameter - (cone.tipDiameter ?? 0)) / 2 - operation.width
  const offset = cone === level || span < 0 ? asked : Math.min(asked, span / tanHalf)
  const { recess: _walls, ...open } = operation
  // without room beside the walls their rule has no rings
  const walled = roughR || fillet !== undefined || recessShift(operation, cone) !== undefined
  const first = { op: walled ? operation : open, offset }
  const others =
    roughR || fillet !== undefined
      ? []
      : [
          ...(offset > 0 ? [{ op: first.op, offset: 0 }] : []),
          ...(walled && operation.recess !== undefined
            ? [{ op: open, offset }, ...(offset > 0 ? [{ op: open, offset: 0 }] : [])]
            : []),
        ]
  const tries = [first, ...others].map((x) => ({ ...x, cone }))
  // RE8: the levels a slope asks for can meet a wall where the one ring of a level edge does not
  if (cone !== level && !roughR)
    tries.push(...[first, ...others].map((x) => ({ ...x, cone: level })))
  // where the end mill before did not reach, the V-bit cuts everything
  let roughed = st.roughed
  if (roughed !== undefined && fillet === undefined) {
    const D = roughed.diameter
    const mill = { tip: D / 2, radius: D / 2, rise: 1, fluteLength: Infinity }
    const reach = reachOf(
      input,
      around,
      mill,
      bevelRoughPasses(operation, D / 2, roughed),
      port,
      spots,
    )
    if (reach.isErr()) return Err(reach.unwrapErr())
    if (reach.unwrap().sharp >= LEAST_SHARP) roughed = undefined
  }
  const t = Math.tan(((tool.angle ?? 90) * Math.PI) / 360)
  const profile = {
    tip: (roughR ? tool.diameter : cone.tipDiameter!) / 2,
    radius: tool.diameter / 2,
    rise: roughR ? 1 : 1 / t,
    fluteLength: tool.fluteLength,
    ...(fillet === undefined
      ? {}
      : {
          fillet: { tool: filletToolOf(input), radius: fillet, leave: st.rough?.leave ?? 0 },
        }),
  }
  let best: (Rings & { readonly reach: EdgeReach }) | undefined
  let refused: AppError | undefined
  for (const [i, x] of tries.entries()) {
    const rings =
      i === 0 && walled && roughed === st.roughed && x.cone === level
        ? Ok(made)
        : ringsOf(input, x.op, x.offset, roughed, port, x.cone)
    if (rings.isErr()) return Err(rings.unwrapErr())
    if (rings.unwrap().levels.length === 0) continue
    const { levels, bySide } = rings.unwrap()
    const inLevels = !roughR && fillet === undefined && !bySide && levels.length > 1
    const reach = reachOf(
      input,
      around,
      inLevels ? { ...profile, inLevels } : profile,
      levels,
      port,
      spots,
    )
    if (reach.isErr()) {
      // DF1299: moved off a wall the cone may reach the groove's other one: only that try is out
      refused ??= reach.unwrapErr()
      if (input.groove === undefined) break
      continue
    }
    if (best === undefined || reach.unwrap().sharp < best.reach.sharp - LEAST_SHARP)
      best = { ...rings.unwrap(), reach: reach.unwrap() }
    if (best.reach.sharp < LEAST_SHARP) break
  }
  if (refused !== undefined && (best === undefined || input.groove === undefined))
    return Err(refused)
  if (best !== undefined) return Ok(best)
  return reachOf(input, around, profile, [], port, spots).map((reach) => ({ ...made, reach }))
}

/** What `levels` reach of the edges with a tool of `profile` (its cone rises `rise` per mm). */
function reachOf(
  input: EdgeChamferInput,
  around: ChamferEdges,
  profile: ReachTool,
  levels: readonly (readonly EdgeChamferRing[])[],
  port: Region2dPort,
  spots?: ReachSpots,
): AppResult<EdgeReach> {
  const { operation: op, groove } = input
  const known = new Map<string, Seg[][]>()
  const stands: TipStand[] = []
  for (const ring of levels.flat()) {
    // a groove's path ends as far from its round ends as the cone is wide at that depth
    const key = `${ring.offset} ${groove === undefined ? '' : ring.depth}`
    let rings = known.get(key)
    if (rings === undefined) {
      const made =
        groove !== undefined
          ? grooveRunOf(input, ring).map((r) => (r === undefined ? [] : [r.segs]))
          : op.edge.stock === undefined
            ? edgeChamferRings(op, ring.offset, port)
            : Ok(stockRuns(op, ring.offset, 0).map((r) => r.segs))
      if (made.isErr()) return Err(made.unwrapErr())
      known.set(key, (rings = made.unwrap()))
    }
    const reach =
      profile.fillet?.tool.shape === 'ball'
        ? Math.sqrt(
            Math.max(0, profile.radius ** 2 - Math.max(0, profile.radius - ring.depth) ** 2),
          )
        : profile.fillet !== undefined
          ? profile.radius
          : Math.min(profile.radius, profile.tip + ring.depth / profile.rise)
    stands.push({ offset: ring.offset, depth: ring.depth, rings, reach })
  }
  const loops =
    groove === undefined
      ? loopChamferEdgeLoops(op).map((l) => l.loop)
      : [{ elements: grooveEdge(groove.wall) }]
  const shape = { width: op.width, cot: 1 / Math.tan((op.angle * Math.PI) / 360) }
  return Ok(new EdgeReach(around, loops, shape, profile, stands, spots))
}

/** RE8: a tool this deep in an offcut is said (mm); less only breaks the offcut's own edge. */
const INTO_WASTE = 0.5

/** RE8: the deepest a toolpath's fed moves go into an offcut (mm). */
function deepestInWaste(tp: Toolpath, reach: EdgeReach): number {
  let worst = 0
  let at: Vec3 = [0, 0, 0]
  for (const m of tp.passes.flatMap((p) => p.moves)) {
    if (m.kind === 'line' || m.kind === 'arc')
      for (const p of chordsOf(at, m)) worst = Math.max(worst, reach.intoWaste([p[0], p[1]], p[2]))
    at = moveEnd(m)
  }
  return worst
}

/**
 * RE8: `run` with its run-outs past convex corners ended before the tool goes into an offcut: the
 * bevel is whole at the corner itself. One still `clear` mm long ends in the air (DF1343).
 */
function shortRunOuts(reach: EdgeReach, run: Run, depth: number, clear: number): Run {
  const segs = [...run.segs]
  let [airIn, airOut] = [run.airIn === true, run.airOut === true]
  const cut = (way: Seg): Seg | undefined => {
    const l = reach.runOut(way, depth)
    const all = segLength(way)
    return l >= all ? way : l < 1e-6 ? undefined : segSlice(way, 0, l / all)
  }
  if (airIn) {
    const way = segReverse(segs[0]!)
    const left = cut(way)
    if (left !== way) {
      airIn = left !== undefined && segLength(left) >= clear
      segs.splice(0, 1, ...(left === undefined ? [] : [segReverse(left)]))
    }
  }
  if (airOut) {
    const way = segs.at(-1)!
    const left = cut(way)
    if (left !== way) {
      airOut = left !== undefined && segLength(left) >= clear
      segs.splice(-1, 1, ...(left === undefined ? [] : [left]))
    }
  }
  const { airIn: _in, airOut: _out, ...rest } = run
  return { ...rest, segs, ...(airIn ? { airIn } : {}), ...(airOut ? { airOut } : {}) }
}

/**
 * RE7: the stretches of `run` that are cut, with their own ramps where it goes on sharp (`fades`; a
 * fillet's round ends where its tool stops).
 */
function reachedRuns(
  reach: EdgeReach,
  run: Run,
  ring: EdgeChamferRing,
  fades: boolean,
  onZ: number,
  airEnds: readonly [boolean, boolean],
): Run[] {
  return reach
    .split(run.segs, run.closed, ring.depth, fades, onZ, airEnds)
    .map(({ segs, closed, line, whole, pre, post }): Run => {
      const kept = (ramp: readonly Seg3[] | undefined) =>
        ramp !== undefined && reach.rampClear(ramp, onZ, line, ring.depth / (2 * RAMP_STEPS))
          ? ramp
          : undefined
      const [before, after] = [whole[0] ? kept(run.pre) : pre, whole[1] ? kept(run.post) : post]
      return {
        segs,
        closed,
        line,
        ...(before === undefined ? {} : { pre: before }),
        ...(after === undefined ? {} : { post: after }),
        ...(whole[0] && run.airIn === true ? { airIn: true } : {}),
        ...(whole[1] && run.airOut === true ? { airOut: true } : {}),
      }
    })
}

/** How much higher one place of the edges is than another (mm). */
const spanZ = ({ runs }: ChamferEdges): number => {
  const zs = runs.flat().map((p) => p[2])
  return maxOf(zs) - minOf(zs)
}

const startOf = (g: Group): Vec2 => itemsStart(g.items)
/** Which of `starts` is nearest `here`, the first of equal ones. */
function nearestOf(starts: readonly Vec2[], here: Vec2): number {
  let best = 0
  starts.forEach((p, i) => {
    if (dist(p, here) < dist(starts[best]!, here) - 1e-12) best = i
  })
  return best
}

/** The ring that runs next from `here`; one that cuts nothing at once. */
function nearestStart(all: readonly { readonly made: Made }[], here: Vec2): number {
  const none = all.findIndex((x) => x.made.group === undefined)
  return none >= 0
    ? none
    : nearestOf(
        all.map((x) => startOf(x.made.group!)),
        here,
      )
}

/** The rings of every group in the order they run. */
function asRun(groups: readonly (readonly Group[])[]): Group[] {
  let end: Vec2 = [0, 0]
  return groups.flatMap((group) => {
    const left = [...group]
    return group.map(() => {
      const next = left.splice(nearestOf(left.map(startOf), end), 1)[0]!
      end = groupEnd(next)
      return next
    })
  })
}

/** Where a ring as cut ends. */
function groupEnd(g: Group): Vec2 {
  const last = g.post?.at(-1)
  if (last !== undefined) return segPoint(last.seg, 1)
  const seg = g.items.findLast((x) => 'seg' in x)
  return seg === undefined ? startOf(g) : segPoint(seg.seg, 1)
}

/** The stretches at walls whose way has room; those cut by one way share its start. */
function withRoom(
  all: readonly WallStretch[],
  clear: (w: WallStretch) => boolean,
): readonly WallStretch[] {
  const ways = new Set(all.filter((w) => w.depths.length > 0 && clear(w)).map((w) => w.from))
  return all.filter((w) => ways.has(w.from))
}

/**
 * How much sooner than its places ask a ring ends (mm), the first that has room: its ramps and its
 * way in are read a little lower as moves than as places along it.
 */
const SPARES = [0, 0.2, 0.5, 1, 2]

/** Places along `segs`, a tenth of a millimetre apart. */
const placesOf = (segs: readonly Seg[]): Vec2[] =>
  segs.flatMap((s) => {
    const n = Math.max(1, Math.ceil(segLength(s) / 0.1))
    return Array.from({ length: n + 1 }, (_, i) => segPoint(s, i / n))
  })

/** DF1418: a whole loop as a stretch that starts and ends where the V-bit's body has no room. */
function opened(
  room: LevelRoom,
  reach: EdgeReach,
  run: Run,
  line: number,
  z: number,
  onZ: number,
  flutes: number | undefined,
): Run {
  const places = run.segs.flatMap((s, k) => {
    const n = Math.max(1, Math.ceil(segLength(s) / 0.1))
    return Array.from({ length: n }, (_, i) => ({ k, u: i / n, p: segPoint(s, i / n) }))
  })
  const at = room.blockedAt(
    places.map(({ p }): Vec3 => [p[0], p[1], z + reach.heightAt(p, line) - onZ]),
    flutes,
  )
  const { k, u } = places[Math.max(0, at)]!
  const s = run.segs[k]!
  const segs = [
    ...(u < 1 ? [segSlice(s, u, 1)] : []),
    ...run.segs.slice(k + 1),
    ...run.segs.slice(0, k),
    ...(u > 0 ? [segSlice(s, 0, u)] : []),
  ]
  return { ...run, segs, closed: false }
}

/**
 * DF1396: `run` as far as the levels above cleared the way of the V-bit's body, and the places along
 * it that are lost (`run` undefined: all of it). A whole loop is opened where it has no room (DF1418).
 */
function shortened(
  room: LevelRoom,
  reach: EdgeReach,
  whole: Run,
  ring: EdgeChamferRing,
  onZ: number,
  airRings: readonly (readonly Seg[])[],
  direction: CutDirection,
  tip: number,
  spare: number,
  flutes: number | undefined,
): { readonly run: Run | undefined; readonly left: Vec2[][] } | undefined {
  const { line } = whole
  if (line === undefined) return undefined
  const run = whole.closed ? opened(room, reach, whole, line, onZ - ring.depth, onZ, flutes) : whole
  const inside = ring.offset < tip / 2 - 1e-9
  const { way, left } = room.fit(
    { pre: run.pre ?? [], core: flat(run.segs, onZ - ring.depth), post: run.post ?? [] },
    (p) => reach.heightAt(p, line) - onZ,
    (p) => (inside ? nearestOn(airRings, p) : undefined),
    direction !== 'climb',
    spare,
    flutes,
  )
  if (way === undefined) return { run: undefined, left }
  const { pre: _pre, post: _post, airIn, airOut, ...rest } = run
  const ends = (i: 0 | 1) => {
    const [a, b] = [run.segs, way.core.map((x) => x.seg)].map((x) => segPoint(x.at(-i)!, i))
    return dist(a!, b!) < 1e-6
  }
  return {
    run: {
      ...rest,
      segs: way.core.map((x) => x.seg),
      ...(way.pre.length === 0 ? {} : { pre: way.pre }),
      ...(way.post.length === 0 ? {} : { post: way.post }),
      ...(airIn === true && ends(0) ? { airIn } : {}),
      ...(airOut === true && ends(1) ? { airOut } : {}),
    },
    left,
  }
}

/**
 * RE7: passes built beside an edge at `onZ` moved to the height of the edges beside each move
 * (`beside`: the line of edges from its `from`th move on). Moves beside level edges stay whole.
 */
function besideEdges(
  passes: readonly Pass[],
  reach: EdgeReach,
  beside: readonly { readonly from: number; readonly line: number | undefined }[],
  onZ: number,
): Pass[] {
  let n = 0
  let k = -1
  let at: Vec3 = [0, 0, 0]
  // where the moves made last ended
  let low: Vec3 = at
  return passes.map((pass) => {
    const moves: Move[] = []
    for (const m of pass.moves) {
      low = moves.length === 0 ? low : moveEnd(moves.at(-1)!)
      while (k + 1 < beside.length && beside[k + 1]!.from <= n) k++
      n++
      const from = at
      if (m.kind === 'drill') {
        moves.push(m)
        continue
      }
      at = m.to
      const line = beside[k]?.line
      if (m.kind === 'rapid' || m.kind === 'dwell' || line === undefined) {
        moves.push(m)
        continue
      }
      const over = (p: Vec2): number => reach.heightAt(p, line) - onZ
      const places = () =>
        [from, ...chordsOf(from, m)].map((p): Vec3 => [p[0], p[1], p[2] + over([p[0], p[1]])])
      if (reach.sloped(line) || reach.lifts(places)) {
        const sag = pass.kind === 'rough' ? ROUGH_SAG : SLOPE_SAG
        pushAll(
          moves,
          slopedMoves(from, low, m, sag, (p, z) => reach.held(p, z + over(p))),
        )
        continue
      }
      const chords = chordsOf(from, m)
      const ups = [from, ...chords].map((p) => over([p[0], p[1]]))
      const [lo, hi] = [minOf(ups), maxOf(ups)]
      if (hi - lo <= SAME_LEVEL) {
        const up = Math.abs(ups.at(-1)!) <= SAME_LEVEL ? 0 : ups.at(-1)!
        moves.push(up === 0 ? m : { ...m, to: [m.to[0], m.to[1], m.to[2] + up] })
        continue
      }
      chords.forEach((p, i) =>
        moves.push({
          kind: 'line',
          to: [p[0], p[1], p[2] + ups[i + 1]!],
          feed: m.feed,
          role: m.role,
          ...(m.engagement === undefined ? {} : { engagement: m.engagement }),
        }),
      )
    }
    low = moves.length === 0 ? low : moveEnd(moves.at(-1)!)
    return { ...pass, moves }
  })
}

/** RE8: beside a slope the path is read this often, and straight stretches keep within this (mm). */
const SLOPE_STEP = 0.2
const SLOPE_SAG = 0.003
/** RE8: a roughing ring may stay this much higher (mm). */
const ROUGH_SAG = 0.05

/**
 * RE8: a fed move of a level ring beside a slope, its tip at `height` of every place: straight moves
 * within `sag` of it, never lower. Where two edges meet at one place their heights differ: the
 * tool goes straight up or down there (`low`: where the move before ended).
 */
function slopedMoves(
  from: Vec3,
  low: Vec3,
  m: Extract<Move, { kind: 'line' | 'arc' }>,
  sag: number,
  height: (p: Vec2, z: number) => number,
): Move[] {
  const way = chordsOf(from, m, SLOPE_STEP)
  const line = (to: Vec3): Move => ({
    kind: 'line',
    to,
    feed: m.feed,
    role: m.role,
    ...(m.engagement === undefined ? {} : { engagement: m.engagement }),
  })
  const length = Math.hypot(m.to[0] - from[0], m.to[1] - from[1])
  // straight up or down
  if (m.kind === 'line' && length < 1e-9)
    return [line([m.to[0], m.to[1], height([m.to[0], m.to[1]], m.to[2])])]
  const all = [from, ...way]
  // a hair inside the move at its ends: at a corner the height of its own edge
  const inside = (p: Vec3, q: Vec3): Vec2 => {
    const l = Math.hypot(q[0] - p[0], q[1] - p[1])
    const u = l < 1e-9 ? 0 : Math.min(0.5, 1e-6 / l)
    return [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u]
  }
  const pts = all.map((p, i): Vec3 => {
    const at =
      i === 0
        ? inside(p, all[1]!)
        : i === all.length - 1
          ? inside(p, all[i - 1]!)
          : ([p[0], p[1]] as const)
    return [p[0], p[1], height(at, p[2])]
  })
  const out: Move[] = Math.abs(pts[0]![2] - low[2]) > SAME_LEVEL ? [line(pts[0]!)] : []
  let k = 0
  while (k + 1 < pts.length) {
    let to = k + 1
    while (to + 1 < pts.length && straight(pts, k, to + 1, sag)) to++
    out.push(line(pts[to]!))
    k = to
  }
  return out
}

/** Whether the places between `i` and `j` lie on the straight way, and it nowhere lower. */
function straight(pts: readonly Vec3[], i: number, j: number, sag: number): boolean {
  const [a, b] = [pts[i]!, pts[j]!]
  const v: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const l2 = v[0] * v[0] + v[1] * v[1]
  if (l2 < 1e-18) return false
  for (let k = i + 1; k < j; k++) {
    const p = pts[k]!
    const u = ((p[0] - a[0]) * v[0] + (p[1] - a[1]) * v[1]) / l2
    const off = Math.hypot(a[0] + u * v[0] - p[0], a[1] + u * v[1] - p[1])
    const over = a[2] + u * v[2] - p[2]
    if (off > 1e-6 || over > sag || over < -SLOPE_SAG / 3) return false
  }
  return true
}

/** Points along a fed move from `from`: at most `DRAPE_STEP` apart, an arc within 0.005 mm. */
function chordsOf(
  from: Vec3,
  m: Extract<Move, { kind: 'line' | 'arc' }>,
  step = DRAPE_STEP,
): Vec3[] {
  const pts: Vec3[] = []
  if (m.kind === 'line') {
    const n = Math.max(1, Math.ceil(Math.hypot(m.to[0] - from[0], m.to[1] - from[1]) / step))
    for (let i = 1; i <= n; i++) {
      const t = i / n
      pts.push([
        from[0] + (m.to[0] - from[0]) * t,
        from[1] + (m.to[1] - from[1]) * t,
        from[2] + (m.to[2] - from[2]) * t,
      ])
    }
    return pts
  }
  const c = m.center
  const r = Math.hypot(from[0] - c[0], from[1] - c[1])
  const a0 = Math.atan2(from[1] - c[1], from[0] - c[0])
  let sweep = Math.atan2(m.to[1] - c[1], m.to[0] - c[0]) - a0
  if (m.cw) while (sweep > 0) sweep -= 2 * Math.PI
  else while (sweep < 0) sweep += 2 * Math.PI
  // chords within 0.005 mm of the arc, no longer than the step
  const chord = r > 0.005 ? 2 * Math.acos(1 - 0.005 / r) : Math.PI
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / Math.min(chord, r > 0 ? step / r : Math.PI)))
  for (let i = 1; i <= n; i++) {
    const t = i / n
    const a = a0 + sweep * t
    pts.push(
      i === n
        ? m.to
        : [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a), from[2] + (m.to[2] - from[2]) * t],
    )
  }
  return pts
}

/** Longest fed move of a draped pass (mm): the edge's height is read this often along it. */
export const DRAPE_STEP = 0.5

/**
 * DF668: the passes of a bevel built at its edge's highest point (`onZ`) moved down to the edge's
 * height beside each point: every fed move (plunge, cut, lead-in, lift) split into moves of at most
 * `DRAPE_STEP` (an arc into chords within 0.005 mm), each end lowered by height − `onZ`. Rapids stay
 * (they run above `onZ`). `least` (DF714): the lowest the tip may stand at a place. An edge without a
 * `top` is level at `onZ`.
 */
export function drapePasses(
  passes: readonly Pass[],
  top: EdgeTop | undefined,
  onZ: number,
  least?: (p: Vec2) => number | undefined,
): Pass[] {
  const index = top === undefined ? undefined : new EdgeTopIndex(top)
  const heightOf = (x: number, y: number, z: number) =>
    Math.max(z + ((index?.at([x, y]) ?? onZ) - onZ), least?.([x, y]) ?? -Infinity)
  let at: Vec3 = [0, 0, 0]
  return passes.map((pass) => {
    const moves: Move[] = []
    for (const m of pass.moves) {
      if (m.kind === 'rapid' || m.kind === 'dwell' || m.kind === 'drill') {
        moves.push(m)
        if (m.kind === 'rapid') at = m.to
        continue
      }
      const from = at
      const pts = chordsOf(from, m)
      const add = (to: Vec3) =>
        moves.push({
          kind: 'line',
          to,
          feed: m.feed,
          role: m.role,
          ...(m.engagement === undefined ? {} : { engagement: m.engagement }),
        })
      let last = from
      let low: Vec3 = [from[0], from[1], heightOf(...from)]
      for (const p of pts) {
        const to: Vec3 = [p[0], p[1], heightOf(...p)]
        // DF714: between two points the tip stands no lower than it may either
        if (least !== undefined) climb(last, p, low, to, heightOf, add)
        add(to)
        last = p
        low = to
      }
      at = m.to
    }
    return { ...pass, moves }
  })
}

/** DF714: how far below its least height the tip may pass between two points (mm), and the splits. */
const LIFT_SAG = 0.005
const LIFT_SPLITS = 5

/**
 * The points a lifted move from `a` to `b` (draped: `low`, `to`) needs between its ends, so that it
 * stays at `heightOf` within `LIFT_SAG` where that is higher than the straight way.
 */
function climb(
  a: Vec3,
  b: Vec3,
  low: Vec3,
  to: Vec3,
  heightOf: (x: number, y: number, z: number) => number,
  add: (p: Vec3) => void,
  splits = LIFT_SPLITS,
): void {
  if (splits === 0 || Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-3) return
  const mid: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
  const at: Vec3 = [mid[0], mid[1], heightOf(...mid)]
  if (at[2] <= (low[2] + to[2]) / 2 + LIFT_SAG) return
  climb(a, mid, low, at, heightOf, add, splits - 1)
  add(at)
  climb(mid, b, at, to, heightOf, add, splits - 1)
}

const dist = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1])

/** Loops of one ring level above this many are ordered through `NearestStarts` (patterns P3). */
const NEAREST_GRID_MIN = 64

/**
 * Nearest-neighbour order over many start points (patterns P3: a chamfer round hundreds of
 * cells): a bucket grid of the points, searched ring by ring outwards from the tool until no
 * nearer point can be left. `take` returns the nearest point not taken yet (ties: the lower
 * index) and takes it.
 */
export class NearestStarts {
  private readonly size: number
  private readonly lo: Vec2
  private readonly hi: Vec2
  private readonly cells = new Map<string, number[]>()
  private readonly taken: Uint8Array

  constructor(private readonly points: readonly Vec2[]) {
    this.taken = new Uint8Array(points.length)
    let lo: Vec2 = [Infinity, Infinity]
    let hi: Vec2 = [-Infinity, -Infinity]
    for (const p of points) {
      lo = [Math.min(lo[0], p[0]), Math.min(lo[1], p[1])]
      hi = [Math.max(hi[0], p[0]), Math.max(hi[1], p[1])]
    }
    this.lo = lo
    this.hi = hi
    const area = Math.max(hi[0] - lo[0], 1e-6) * Math.max(hi[1] - lo[1], 1e-6)
    this.size = Math.max(Math.sqrt(area / Math.max(points.length, 1)), 1e-3)
    points.forEach((p, i) => {
      const k = this.key(this.cell(p[0]), this.cell(p[1]))
      const list = this.cells.get(k)
      if (list === undefined) this.cells.set(k, [i])
      else list.push(i)
    })
  }

  private cell(x: number): number {
    return Math.floor(x / this.size)
  }

  private key(i: number, j: number): string {
    return `${i},${j}`
  }

  take(from: Vec2): number {
    const ci = this.cell(from[0])
    const cj = this.cell(from[1])
    // the farthest ring that can hold a point: the grid's corners from the tool's cell
    const reach = Math.max(
      Math.abs(this.cell(this.lo[0]) - ci),
      Math.abs(this.cell(this.hi[0]) - ci),
      Math.abs(this.cell(this.lo[1]) - cj),
      Math.abs(this.cell(this.hi[1]) - cj),
    )
    let best = -1
    let bd = Infinity
    for (let k = 0; k <= reach; k++) {
      // every point in ring k is at least (k − 1) cells away
      if (best >= 0 && (k - 1) * this.size > bd) break
      for (let i = ci - k; i <= ci + k; i++)
        for (let j = cj - k; j <= cj + k; j++) {
          if (Math.max(Math.abs(i - ci), Math.abs(j - cj)) !== k) continue
          for (const n of this.cells.get(this.key(i, j)) ?? []) {
            if (this.taken[n] === 1) continue
            const d = dist(this.points[n]!, from)
            if (d < bd || (d === bd && n < best)) {
              bd = d
              best = n
            }
          }
        }
    }
    if (best >= 0) this.taken[best] = 1
    return best
  }
}
const along = (p: Vec2, d: Vec2, k: number): Vec2 => [p[0] + d[0] * k, p[1] + d[1] * k]

/** The first point of a ring's items (a lift never comes first). */
function itemsStart(items: readonly Item[]): Vec2 {
  for (const it of items) if ('seg' in it) return ringStart([it.seg])
  return [0, 0]
}

/**
 * Where a ring meets a lift corner and where the lift goes (E4a): the ring passes the bisector
 * at the sharp vertex offset/sinHalf on the air side (offset ≥ 0) or at its corner arc's middle
 * |offset| into the material; the crease at the ring's depth is (w − dt/2 − z·t) / sinHalf along
 * it, the face (w − dt/2) / sinHalf.
 */
function liftAt(
  c: LiftCorner,
  ring: EdgeChamferRing,
  width: number,
  r0: number,
): { readonly on: Vec2; readonly lift: Lift } {
  const on =
    ring.offset >= 0
      ? along(c.v, c.bisector, -ring.offset / c.sinHalf)
      : along(c.v, c.bisector, -ring.offset)
  // the bevel ring's axis is width − z·t − dt/2 into the material: z·t from its offset
  const zt = width - r0 + ring.offset
  return {
    on,
    lift: {
      crease: along(c.v, c.bisector, (width - r0 - zt) / c.sinHalf),
      top: along(c.v, c.bisector, (width - r0) / c.sinHalf),
    },
  }
}

/** Distance within which a lift corner's point is on a ring (mm). */
const ON_RING = 1e-5

/** The ring's segments with each lift inserted where the ring passes its corner (E4a). */
function withLifts(
  segs: readonly Seg[],
  lifts: readonly { readonly on: Vec2; readonly lift: Lift }[],
): Item[] {
  let items: Item[] = segs.map((seg) => ({ seg }))
  for (const l of lifts) {
    const i = items.findIndex(
      (it) => 'seg' in it && dist(segPoint(it.seg, segClosest(it.seg, l.on)), l.on) < ON_RING,
    )
    if (i < 0) continue
    const s = (items[i] as { seg: Seg }).seg
    const u = segClosest(s, l.on)
    const parts: Item[] =
      u * segLength(s) < ON_RING
        ? i === 0
          ? // at the ring's start: lifted at its end, where the tool comes back
            [{ seg: s }]
          : [{ lift: l.lift }, { seg: s }]
        : (1 - u) * segLength(s) < ON_RING
          ? [{ seg: s }, { lift: l.lift }]
          : [{ seg: segSlice(s, 0, u) }, { lift: l.lift }, { seg: segSlice(s, u, 1) }]
    items = [...items.slice(0, i), ...parts, ...items.slice(i + 1)]
    if (i === 0 && u * segLength(s) < ON_RING) items.push({ lift: l.lift })
  }
  return items
}

const TAU = 2 * Math.PI

/** Fractions u ∈ (0, 1) where `s` crosses the vertical (axis 0) or horizontal (axis 1) line at c. */
function crossings(s: Seg, axis: 0 | 1, c: number): number[] {
  if (s.kind === 'line') {
    const d = s.to[axis] - s.from[axis]
    if (Math.abs(d) < 1e-12) return []
    const u = (c - s.from[axis]) / d
    return u > 0 && u < 1 ? [u] : []
  }
  const k = (c - s.center[axis]) / s.radius
  if (Math.abs(k) > 1) return []
  const base = axis === 0 ? Math.acos(k) : Math.asin(k)
  const angles = axis === 0 ? [base, -base] : [base, Math.PI - base]
  const out: number[] = []
  for (const a of angles) {
    const rel =
      s.sweep >= 0 ? (((a - s.start) % TAU) + TAU) % TAU : (((s.start - a) % TAU) + TAU) % TAU
    const u = rel / Math.abs(s.sweep)
    if (u > 0 && u < 1) out.push(u)
  }
  return out
}

/**
 * The stretches of `ring` inside the box [lo, hi] (E2, a split piece's cell grown by the tool's
 * reach), in ring order: the whole ring when it lies inside, else open runs from where it enters
 * the box to where it leaves.
 */
export function clipRing(ring: readonly Seg[], lo: Vec2, hi: Vec2): Run[] {
  return runsOf(ring, [lo, hi])
}

/** Sample spacing along a segment when looking for where `skip` changes (mm, E4b). */
const SKIP_SAMPLE = 0.25

/**
 * Fractions u ∈ (0, 1) where `skip` changes along `s` (E4b tabs): sampled every `SKIP_SAMPLE`,
 * each change bisected to 1e-9 of the segment.
 */
function skipChanges(s: Seg, skip: (p: Vec2) => boolean): number[] {
  const n = Math.max(2, Math.ceil(segLength(s) / SKIP_SAMPLE))
  const out: number[] = []
  let prev = skip(segPoint(s, 0))
  for (let k = 1; k <= n; k++) {
    const u = k / n
    const cur = skip(segPoint(s, u))
    if (cur !== prev) {
      let a = (k - 1) / n
      let b = u
      while (b - a > 1e-9) {
        const m = (a + b) / 2
        if (skip(segPoint(s, m)) === prev) a = m
        else b = m
      }
      out.push((a + b) / 2)
    }
    prev = cur
  }
  return out
}

/**
 * The stretches of `ring` to cut: within `box` (a split piece, E2) and beside a chosen loop
 * (`keep`, E4a), in ring order; the whole ring when nothing is dropped.
 */
function runsOf(
  ring: readonly Seg[],
  box?: [Vec2, Vec2],
  keep?: (p: Vec2) => boolean,
  skip?: (p: Vec2) => boolean,
): Run[] {
  if (box === undefined && keep === undefined && skip === undefined)
    return [{ segs: [...ring], closed: true }]
  const inside = (p: Vec2) =>
    box === undefined ||
    (p[0] >= box[0][0] - 1e-9 &&
      p[0] <= box[1][0] + 1e-9 &&
      p[1] >= box[0][1] - 1e-9 &&
      p[1] <= box[1][1] + 1e-9)
  const pieces: { seg: Seg; keep: boolean }[] = []
  for (const s of ring) {
    const us = [
      0,
      ...(box === undefined
        ? []
        : [
            ...crossings(s, 0, box[0][0]),
            ...crossings(s, 0, box[1][0]),
            ...crossings(s, 1, box[0][1]),
            ...crossings(s, 1, box[1][1]),
          ]),
      ...(skip === undefined ? [] : skipChanges(s, skip)),
      1,
    ].sort((a, b) => a - b)
    for (let i = 0; i + 1 < us.length; i++) {
      if (us[i + 1]! - us[i]! < 1e-9) continue
      const piece = us.length === 2 ? s : segSlice(s, us[i]!, us[i + 1]!)
      const mid = segPoint(piece, 0.5)
      pieces.push({
        seg: piece,
        keep:
          inside(mid) && (keep === undefined || keep(mid)) && (skip === undefined || !skip(mid)),
      })
    }
  }
  if (pieces.every((p) => p.keep)) return [{ segs: [...ring], closed: true }]
  // start after a dropped piece, so no run wraps round the ring's start
  const first = pieces.findIndex((p) => !p.keep)
  const ordered = [...pieces.slice(first), ...pieces.slice(0, first)]
  const runs: Run[] = []
  let cur: Seg[] = []
  for (const p of ordered) {
    if (p.keep) cur.push(p.seg)
    else if (cur.length > 0) {
      runs.push({ segs: cur, closed: false })
      cur = []
    }
  }
  if (cur.length > 0) runs.push({ segs: cur, closed: false })
  return runs
}

/** EB3b: a stock outline's edge length one workholding item keeps sharp (mm). */
export interface StockHeld {
  readonly itemId: string
  readonly length: number
  /** DF1407: the ends of each stretch it keeps (x, y, x, y; the stock's face). */
  readonly places: readonly (readonly number[])[]
}

/**
 * EB3b (`dfm.edgeBreakHeld`): per keep-out zone, the length of the chosen, surviving outline
 * whose bevel ring (the axis `tip / 2` into the air) the tool of Ø `diameter` cannot run along
 * without reaching the zone: the edge stays sharp there. Sampled every 0.25 mm. Items that hold
 * nothing are left out.
 */
export function stockHeld(
  op: Pick<EdgeChamferOperation, 'edge'>,
  zones: readonly StockKeepOut[],
  tool: { readonly diameter: number; readonly tipDiameter?: number | undefined },
  port: Region2dPort,
): AppResult<StockHeld[]> {
  const { length: L, width: W } = stockFaceSize(op)
  const left = stockEdgeLeft(op)
  const out: StockHeld[] = []
  for (const z of zones) {
    const g = port.offset(z.region, -tool.diameter / 2)
    if (g.isErr()) return Err(g.unwrapErr())
    let length = 0
    const places: number[][] = []
    for (const x of left) {
      const side = stockSide(L, W, x.side)
      const n = Math.max(1, Math.ceil((x.to - x.from) / 0.25))
      const step = (x.to - x.from) / n
      const edgeAt = (k: number) => sidePoint(side, x.from + k * step, 0)
      let from: number | undefined
      for (let k = 0; k <= n; k++) {
        const p = sidePoint(side, x.from + (k + 0.5) * step, (tool.tipDiameter ?? 0) / 2)
        if (k < n && regionContains(g.unwrap(), p)) {
          length += step
          from ??= k
        } else if (from !== undefined) {
          places.push([...edgeAt(from), ...edgeAt(k)])
          from = undefined
        }
      }
    }
    if (length > 1e-6) out.push({ itemId: z.itemId, length, places })
  }
  return Ok(out)
}

/** EB3b: how far a stock outline's run continues past an unpicked corner (mm): DC/2 + width + 1. */
export const stockRunOut = runOutOf

/** EB3b: whether the tool (radius `r`) at an axis point reaches a keep-out zone. */
function heldSkip(
  zones: readonly StockKeepOut[],
  r: number,
  port: Region2dPort,
): AppResult<((p: Vec2) => boolean) | undefined> {
  if (zones.length === 0) return Ok(undefined)
  const grown: Region[] = []
  for (const z of zones) {
    // a negative offset grows a region
    const g = port.offset(z.region, -r)
    if (g.isErr()) return Err(g.unwrapErr())
    grown.push(g.unwrap())
  }
  return Ok((p: Vec2) => grown.some((g) => regionContains(g, p)))
}

/**
 * EB3b: the tool axis runs of a stock outline's ring `o` into the air (negative: into the
 * material), in the climb sense (air on the left: clockwise round the face): the chains of
 * `stockChains` (runs open past unpicked corners, joined round picked ones; EB3c across clipped
 * corners), reversed. The four whole sides are one closed ring. `held` (the workholding, axis
 * points) splits the runs.
 */
export function stockRuns(
  op: Pick<EdgeChamferOperation, 'edge'>,
  o: number,
  runOut: number,
  held?: (p: Vec2) => boolean,
): Run[] {
  const out: Run[] = []
  for (const chain of stockChains(op, o, runOut)) {
    // climb: air on the left
    const climb = [...chain.segs].reverse().map(segReverse)
    if (held === undefined) out.push({ segs: climb, closed: chain.closed })
    else if (chain.closed) pushAll(out, runsOf(climb, undefined, undefined, held))
    else pushAll(out, openRuns(climb, held))
  }
  return out
}

/** DF601: whether a terrace ring is entered from the air beside its own stretch of the edge. */
const steppedInto = (
  entry: Vec2 | undefined,
  items: Parameters<typeof itemsStart>[0],
  tip: number,
  ring: EdgeChamferRing,
): boolean =>
  entry !== undefined && dist(entry, itemsStart(items)) <= 1.5 * (tip / 2 - ring.offset) + 0.01

/** DF601: the roughing's end mill does not fit the air beside the edge (`roughAir`). */
function noRoughAir(input: EdgeChamferInput, diameter: number): AppResult<void> {
  const air = new InputIssues()
  air.rule(
    'check',
    'tool.diameter',
    'roughAir',
    "the roughing tool does not fit the air beside the bevel's edge",
    { diameter },
  )
  return air.result('generateEdgeChamfer', input.planOperationId)
}

/** The stretches of the open run `segs` where `skip` is false (EB3b: lifted over workholding). */
function openRuns(segs: readonly Seg[], skip: (p: Vec2) => boolean): Run[] {
  const runs: Run[] = []
  let cur: Seg[] = []
  for (const s of segs) {
    const us = [0, ...skipChanges(s, skip), 1]
    for (let i = 0; i + 1 < us.length; i++) {
      if (us[i + 1]! - us[i]! < 1e-9) continue
      const piece = us.length === 2 ? s : segSlice(s, us[i]!, us[i + 1]!)
      if (!skip(segPoint(piece, 0.5))) cur.push(piece)
      else if (cur.length > 0) {
        runs.push({ segs: cur, closed: false })
        cur = []
      }
    }
  }
  if (cur.length > 0) runs.push({ segs: cur, closed: false })
  return runs
}

/**
 * The ring from the middle of its longest line, else its longest arc (the pocket finishing
 * pass's rule, plan-v0.3.md § Implementation (T1)): the plunge stays off the corners.
 */
function startAtLongest(ring: readonly Seg[]): Seg[] {
  let li = 0
  ring.forEach((s, i) => {
    const better =
      (s.kind === 'line') !== (ring[li]!.kind === 'line')
        ? s.kind === 'line'
        : segLength(s) > segLength(ring[li]!) + 1e-9
    if (better) li = i
  })
  return ringFrom(ring, li, 0.5)
}

/** EB3d: pieces with their Z the other way round (a ramp run backwards). */
const reverse3 = (segs: readonly Seg3[]): Seg3[] =>
  [...segs].reverse().map((x) => ({ seg: segReverse(x.seg), z0: x.z1, z1: x.z0 }))

/** Whether `p` lies in the box (a split piece's cell grown by the reach); true without one. */
const keepIn = (p: Vec2, box: [Vec2, Vec2] | undefined): boolean =>
  box === undefined ||
  (p[0] >= box[0][0] - 1e-9 &&
    p[0] <= box[1][0] + 1e-9 &&
    p[1] >= box[0][1] - 1e-9 &&
    p[1] <= box[1][1] + 1e-9)

/** The unit direction of `s` at fraction `u`, in its own direction. */
function segTangent(s: Seg, u: number): Vec2 {
  if (s.kind === 'line') {
    const d: Vec2 = [s.to[0] - s.from[0], s.to[1] - s.from[1]]
    const l = Math.hypot(d[0], d[1])
    return l > 0 ? [d[0] / l, d[1] / l] : [1, 0]
  }
  const a = s.start + s.sweep * u
  const k = s.sweep >= 0 ? 1 : -1
  return [-Math.sin(a) * k, Math.cos(a) * k]
}

/** The first `length` mm of the open chain `segs` (all of it when shorter). */
function walkOpen(segs: readonly Seg[], length: number): Seg[] {
  const out: Seg[] = []
  let left = length
  for (const s of segs) {
    const l = segLength(s)
    if (left <= l + 1e-9) {
      if (left > 1e-9) out.push(segSlice(s, 0, Math.min(1, left / l)))
      return out
    }
    out.push(s)
    left -= l
  }
  return out
}

/** EB3d: what shapes a run's ends: its ring's offset, the run-out, its Z and depth to ramp. */
interface SideRunShape {
  readonly offset: number
  readonly runOut: number
  /** The ring's tip Z. */
  readonly z: number
  /** The rise of a ramp out (the ring's tip depth below the face); 0: no ramp (a rough ring). */
  readonly depth: number
}

/**
 * EB3d: the runs of ring `ring` (the air on its left) along the chosen sides of a cut loop
 * (`keep`), each end shaped by the side end it lies at (`loop-sides.ts`): past a convex corner a
 * straight run-out of `runOut` into the air along the ring's direction there; at a concave corner
 * the run stops where the ring meets it (the cone mitres into the neighbour); at a tangent one a
 * ramp along the ring on into the neighbour, rising `depth` over `SIDE_RAMP`·depth (at most half
 * the stretch left sharp before the next run) up to the face. An end at no side end (a split
 * piece's cell) just stops. A ring kept whole is one closed run.
 */
export function sideRuns(
  ring: readonly Seg[],
  keep: (p: Vec2) => boolean,
  ends: readonly SideEnd[],
  shape: SideRunShape,
): Run[] {
  const pieces: { seg: Seg; keep: boolean }[] = []
  const drop = (p: Vec2) => !keep(p)
  for (const s of ring) {
    const us = [0, ...skipChanges(s, drop), 1]
    for (let i = 0; i + 1 < us.length; i++) {
      if (us[i + 1]! - us[i]! < 1e-9) continue
      const piece = us.length === 2 ? s : segSlice(s, us[i]!, us[i + 1]!)
      pieces.push({ seg: piece, keep: keep(segPoint(piece, 0.5)) })
    }
  }
  if (pieces.every((p) => p.keep)) return [{ segs: [...ring], closed: true }]
  if (!pieces.some((p) => p.keep)) return []
  // groups of kept and dropped pieces from a dropped one, so no run wraps round the ring's start
  const first = pieces.findIndex((p) => !p.keep)
  const groups: { keep: boolean; segs: Seg[] }[] = []
  for (const p of [...pieces.slice(first), ...pieces.slice(0, first)]) {
    const last = groups.at(-1)
    if (last !== undefined && last.keep === p.keep) last.segs.push(p.seg)
    else groups.push({ keep: p.keep, segs: [p.seg] })
  }
  // the ring's end and start pieces are one stretch (a sliver dropped at its start included)
  const tail = groups.at(-1)!
  if (groups.length > 1 && tail.keep === groups[0]!.keep) {
    groups[0]!.segs = [...tail.segs, ...groups[0]!.segs]
    groups.pop()
  }
  // how far a run's end may lie from its side end (a sharp concave corner's bisector point)
  const near = 5 * Math.abs(shape.offset) + 0.01
  const endAt = (p: Vec2): SideEnd | undefined => {
    const e = nearestSideEnd(ends, p)
    return e !== undefined && Math.hypot(e.v[0] - p[0], e.v[1] - p[1]) <= near ? e : undefined
  }
  const rise = shape.depth
  const out: Run[] = []
  groups.forEach((g, i) => {
    if (!g.keep) return
    const before = groups[(i + groups.length - 1) % groups.length]!.segs
    const after = groups[(i + 1) % groups.length]!.segs
    const segs = [...g.segs]
    const a = segPoint(segs[0]!, 0)
    const b = segPoint(segs.at(-1)!, 1)
    const startEnd = endAt(a)
    const finishEnd = endAt(b)
    let pre: Seg3[] | undefined
    let post: Seg3[] | undefined
    let airIn = false
    let airOut = false
    if (startEnd?.kind === 'convex') {
      const d = segTangent(segs[0]!, 0)
      segs.unshift({ kind: 'line', from: along(a, d, -shape.runOut), to: a })
      airIn = true
    } else if (startEnd?.kind === 'tangent' && rise > 0) {
      // back along the stretch before, then run forward down it
      const back = [...before].reverse().map(segReverse)
      const len = Math.min(SIDE_RAMP * rise, segsLen(before) / 2)
      const walked = walkOpen(back, len)
      if (walked.length > 0) pre = reverse3(rampUp(walked, shape.z, len / SIDE_RAMP))
    }
    if (finishEnd?.kind === 'convex') {
      const d = segTangent(segs.at(-1)!, 1)
      segs.push({ kind: 'line', from: b, to: along(b, d, shape.runOut) })
      airOut = true
    } else if (finishEnd?.kind === 'tangent' && rise > 0) {
      const len = Math.min(SIDE_RAMP * rise, segsLen(after) / 2)
      const walked = walkOpen(after, len)
      if (walked.length > 0) post = rampUp(walked, shape.z, len / SIDE_RAMP)
    }
    out.push({
      segs,
      closed: false,
      ...(pre === undefined ? {} : { pre }),
      ...(post === undefined ? {} : { post }),
      ...(airIn ? { airIn } : {}),
      ...(airOut ? { airOut } : {}),
    })
  })
  return out
}

/** A roughing's stretch along single sides shorter than this is left to the V-bit (mm). */
const LEAST_ROUGH_RUN = 0.5

/**
 * DF1123: the runs of a terrace ring along the chosen sides, `offset` into the air, with an end mill
 * of radius `R`. Its flat bottom would cut what stays beside the sides, where the V-bit ramps out or
 * mitres: a run stops where the end mill touches an edge that is not chosen (or a tab, `skip`), and
 * the V-bit cuts the rest. Past a convex corner it goes on just until the end mill stands clear of
 * the corner, in what the edge's operation cut there.
 * Doc: docs/modes/edge-chamfers.md#roughing-single-sides-df1123
 */
export function roughSideRuns(
  ring: readonly Seg[],
  keep: (p: Vec2) => boolean,
  edges: readonly EdgeLoop[],
  ends: readonly SideEnd[],
  R: number,
  offset: number,
  skip?: (p: Vec2) => boolean,
): Run[] {
  // from the corner on: the axis R from it, or where the axis is in the material a full radius past
  const runOut = offset >= 0 ? Math.sqrt(Math.max(0, R * R - offset * offset)) : R - offset
  const others = edges.flatMap(({ loop, chosen, elements }, l) =>
    loop.elements.flatMap((e, i) =>
      (elements === undefined ? chosen : elements[i] === true) ? [] : [{ e, l, i }],
    ),
  )
  return sideRuns(ring, keep, ends, { offset, runOut, z: 0, depth: 0 }).flatMap((run) => {
    // the side past a convex corner lies behind the end mill
    const passed = [
      ...(run.airIn === true ? [segPoint(run.segs[0]!, 1)] : []),
      ...(run.airOut === true ? [segPoint(run.segs.at(-1)!, 0)] : []),
    ].flatMap((p) => nearestSideEnd(ends, p)?.next ?? [])
    const near = others.filter((o) => !passed.some((n) => n.loop === o.l && n.element === o.i))
    const blocked = (p: Vec2) =>
      skip?.(p) === true || near.some(({ e }) => dist(elementClosest(e, p), p) < R - 1e-6)
    if (run.closed) return [run]
    return openRuns(run.segs, blocked).filter((r) => segsLen(r.segs) >= LEAST_ROUGH_RUN)
  })
}

const segsLen = (segs: readonly Seg[]): number => segs.reduce((t, x) => t + segLength(x), 0)

/** `segs` rising linearly by `rise` over their length from `z`. */
function rampUp(segs: readonly Seg[], z: number, rise: number): Seg3[] {
  const total = segsLen(segs)
  let acc = 0
  return segs.map((seg) => {
    const z0 = z + (rise * acc) / total
    acc += segLength(seg)
    return { seg, z0, z1: z + (rise * acc) / total }
  })
}
