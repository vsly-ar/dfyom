/**
 * Pocket of a region (task T1): offset clearing by a ring tree (rings from the inside out per
 * branch, steps ≤ min(stepover, flat radius)), straight feed links inside the parent ring's region
 * else retract, helix/ramp/plunge entry per leaf, and one finishing ring per loop with tangent
 * lead-in and lead-out arcs. Every offset comes from the 2D port; arcs stay exact (G2/G3).
 * Doc: docs/modes/plan-v0.3.md#pocket-offset-clearing-of-a-region (spike: spikes/clearing/,
 * docs/research/s4-offset-clearing.md)
 *
 * General shapes reach it as `regionPocket` requests (K3's `pocketRegion`, the T1 wiring in
 * inputs.ts); v0.1 rectangle/circle pockets keep `generatePocket` (plan-v0.3.md#wiring-t1-t2).
 */
import { EPSILON, type Vec2, type Vec3 } from '../geometry/model'
import {
  chainBounds,
  regionArea,
  regionLoops,
  type Bounds2,
  type Region,
  type RegionPiece,
} from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { faceRectangle } from '../geometry/open-sides'
import { isRegion2dTrap } from '../geometry/2d/traps'
import type { AppError } from '../../shared/errors/app-error'
import { Err, Ok, type AppResult } from '../../shared/result'
import { insideArcFeed } from '../feeds-speeds/formulas'
import { noSteps, type Steps } from '../workers/steps'
import {
  commonIssues,
  cutLevels,
  cutTop,
  offsetCutting,
  passSteps,
  springLevels,
  toolpath,
} from './common'
import type {
  AdaptiveFallback,
  FacingCover,
  GeneratorInput,
  Pass,
  PocketStrategy,
  Toolpath,
  ToolpathTool,
} from './model'
import {
  flat,
  MoveBuilder,
  segLength,
  segPoint,
  segsLength,
  segSlice,
  slope,
  stayDownRamp,
  walkRing,
  type Seg,
} from './path'
import { clipLine, flattenRegion } from './decor-geometry'
import { helixPlunges } from './drilling'
import { TOOL_FIT_TOLERANCE } from './pocket'
import { toolRoom } from '../geometry/2d/tool-room'
import { blendLink, LEAD_FRACTIONS, leadOptions, tangentAt, tangentEnd, type Pose } from './leads'
import { LINK_RADIAL_MARGIN } from './links'
import {
  deepestPoint,
  linkInside,
  pathInside,
  loopRing,
  regionDistance,
  ringClosest,
  ringFrom,
  ringStart,
  ringTree,
  walkTree,
  type RingNode,
} from './region-rings'
import {
  MIN_CORNER_RADIUS,
  ringCornerRadius,
  roundCorners,
  type RoundLimit,
} from './corner-rounding'
import { clipRing, restArea, restLinkClear, type RestArea, type Run } from './region-rest'
import { segsBounds } from './span'
import type { SlotFinish, SlotPass } from '../geometry/slots'
import { engagedPieces, pieceFeed } from './wall-engagement'
import { helixTurns } from './entry-geometry'
import {
  airAround,
  entryEnd,
  entrySwept,
  entryHeading,
  openPad,
  PAD_SHARE,
  padRegion,
  type OpenEntry,
  type OpenEntryFrame,
} from './region-open-entry'
import {
  adaptivePlans,
  engagementFeedFactor,
  LINK_LIFT,
  LINK_LIFT_MIN,
  MIN_CUTTING_RADIUS,
  passSegDegrees,
  pathLength,
  type AdaptivePieces,
  type AdaptivePlan,
} from './region-adaptive'
import { pushAll } from '../../shared/long-arrays'

/** A pocket of any region, placed in the setup's work plane (WCS XY, mm). */
export interface RegionPocketOperation {
  /** Normalised (`Region2dPort.normalise` or another port result): pieces with islands. */
  readonly region: Region
  /** Z of the surface the pocket starts on. */
  readonly onZ: number
  readonly depth: number
  /**
   * A roughing pocket (DF108, DF122): roughing levels only, leaving `finishAllowance` (its wall
   * margin) on the walls; no finishing ring. Pieces its tool does not fit get no rings.
   */
  readonly roughing?: true | undefined
  /**
   * Rest machining after a roughing pocket of the same region (DF108, DF122): that pocket's tool
   * radius, corner radius, wall margin and floor depth. At levels at or above its floor, ring-tree
   * nodes whose tool-centre region lies where the roughing cleared (`restInside`) are skipped
   * with their children and the rest of each ring is clipped to what the roughing left (R3,
   * `restItems`); below it every node is cut whole.
   */
  readonly restAfter?: RestAfter | undefined
  /**
   * H1 slot rule (geometry/slots.ts): slots as wide as the tool, taken out of `region` and cut
   * once per level along their centre lines, after the region's rings of that level. DF164: a
   * narrow slot (`finish` set) then gets one finishing loop along both walls.
   * Doc: docs/modes/pattern-presets.md#implementation-h1, docs/modes/plan-v0.3.md#narrow-slots-df164
   */
  readonly slots?: readonly SlotPass[] | undefined
  /**
   * Stock model SM-8 (adaptive seeding, AC5): with adaptive clearing after a roughing or an
   * as-cut pocket (`restAfter`), the area each roughing level finds cleared before the pass, read
   * from the truth's region stack (`src/core/stock/adaptive-seed.ts`). The adaptive pieces start
   * from it instead of the rest regions assumed from the roughing tool (P3).
   * Doc: docs/architecture/stock-model.md#adaptive-seeding-sm-8
   */
  readonly seed?: AdaptiveSeed | undefined
  /**
   * DF1161: an adaptive pocket that earlier operations cut part of: `claim` is cleared down to
   * `floorDepth` below `onZ` (the bands' partial cover). The whole region is cleared from the
   * `seed` the truth gives (the claim counts where it confirms it); without a seed, adaptively as
   * if nothing were gone.
   * Doc: docs/plans/proposal-adaptive-clearing.md#partly-cleared-pockets-df1161
   */
  readonly partly?: { readonly claim: Region; readonly floorDepth: number } | undefined
  /**
   * Stock and part PF7: an adaptive pocket opened into the waste at its part frame (PF3): the
   * frame and the stock face (face frame); DF931: open at the stock's edge, the frame is the
   * stock face (every pad in the air). Each piece is entered from outside the stock or from
   * the waste (`openEntry`), the level seeded with what the entry swept, the air past the stock
   * and `seed` (the truth's cleared area) when read. Absent: as before (closed pockets only).
   * Doc: docs/plans/proposal-stock-and-part.md#implementation-pf7
   */
  readonly entryFrom?: OpenEntryFrame | undefined
  /**
   * DF933: where the workholding beside an adaptive pocket that is seeded or entered from outside
   * stands, with its margin (face frame): never taken as air to link or enter through. Absent:
   * none stands there.
   * Doc: docs/plans/proposal-adaptive-clearing.md#workholding-and-open-recuts-df933
   */
  readonly held?: Region | undefined
  /**
   * DF1370: where the tool on the retract plane is not clear of workholding (`overKeepOut`): a
   * link across it goes at the clearance height. Absent: none reaches that plane.
   * Doc: docs/modes/workholding.md#keep-out-in-toolpaths
   */
  readonly overHeld?: Region | undefined
  /**
   * DF280 slice 2: the truth before the operation holds no material in the region (every level
   * already cut by earlier operations): nothing is cut, the input yields no pass.
   * Doc: docs/modes/sloped-floor.md#implementation-notes-df280-slice-2
   */
  readonly air?: true | undefined
  /**
   * DF280 slice 2: the tool-centre positions whose tool reaches material the truth before the
   * operation holds; the finishing ring is cut only in its runs through it (`keptRuns`). Absent:
   * whole rings, as before.
   */
  readonly finishKeep?: Region | undefined
  /**
   * DF280 slice 3: the highest material the truth before the operation holds over the walls'
   * region (an upper bound): with `finishKeep`, the partial runs enter from just above it and
   * cross between runs there when the straight link stays in the finishing ring's region.
   * Absent: from the retract plane, as before.
   */
  readonly finishKeepTop?: number | undefined
  /**
   * DF1152: with `afterSide`, what `finishKeep` is where the side passes did not cut the level
   * whole: the walls and the steps the rings do not come to. `afterSide` (`side-clearing.ts`)
   * settles which; the generator reads `finishKeep` alone.
   * Doc: docs/modes/sloped-floor.md#walls-only-at-walls-df1152
   */
  readonly finishKeepRest?: Region | undefined
  /**
   * DF995: the rest of a partly cleared pocket, whose pieces lie on both sides of what an earlier
   * operation cleared. `claim`: that region (the bands' partial cover), cleared down to this
   * operation's floor. `cleared`: the part of it the stock before the operation confirms
   * (`src/core/stock/adaptive-seed.ts`); absent: not read, nothing is proven. The levels cross it
   * at depth where the tool fits, else each piece is cut down to the floor before the next.
   * Doc: docs/modes/plan-v0.3.md#across-an-earlier-cut-df995
   */
  readonly across?: AcrossCut | undefined
  /**
   * SE-e: the rest of a partly cleared pocket in one piece beside what an earlier cut cleared
   * down to this input's floor (`claim`, the bands' partial cover; `cleared`, what the stock
   * before the operation confirms of it, read as `across`): each leaf is entered from there, fed
   * down in the cleared column, then along a straight at the level. Absent, or nothing confirmed:
   * as before.
   * Doc: docs/plans/proposal-side-entry.md#se-e-implementation-notes
   */
  readonly beside?: AcrossCut | undefined
  /**
   * DF1110, DF1152: the level itself, where `region` reaches the walls' allowance past its step so the
   * clearing cuts the step: what is roughed at the wall (too narrow for the allowance) stays in it.
   */
  readonly within?: Region | undefined
  /**
   * SE-c: a sloped floor's level open at the stock's edge (with `roughing`): cleared by side
   * passes from there (`side-clearing.ts`); a piece they cannot cut whole is cleared as this
   * input says without it. Absent: as before.
   * Doc: docs/plans/proposal-side-entry.md#se-c-implementation-notes
   */
  readonly side?: SideClearing | undefined
  /**
   * SE-c: the walls' ring after the input before it, a level cleared by side passes. When they
   * cut it whole, the ring is cut only in its runs whose tool reaches what they leave (the
   * clearing's `keep`, as `finishKeep`): not through what they cut. Absent: as before.
   * Doc: docs/plans/proposal-side-entry.md#se-c-implementation-notes
   */
  readonly afterSide?: true | undefined
  /**
   * SE-d (DF932): a pocket open at the stock's edge cut by offset rings: each leaf is entered
   * from past the edge where a straight at the level reaches its rings from there (the tool fed
   * down in the air beside the stock, then into the cut), else by its helix, ramp or plunge.
   * Absent: as before.
   * Doc: docs/plans/proposal-side-entry.md#se-d-implementation-notes
   */
  readonly fromEdge?: true | undefined
  /**
   * DF1070: the roughing's tool-centre region itself (the pieces of an adaptive pass it cuts by
   * offset rings), in place of the one `region` gives; with `roughing` (no finishing ring). Set
   * only by `generateRegionPocket` for its own fallback run. Absent: from `region`, as before.
   * Doc: docs/plans/proposal-adaptive-clearing.md#per-piece-fallback-df1070-df1071
   */
  readonly centres?: Region | undefined
}

/** DF995: the gap an earlier cut left between the pieces of a pocket's rest (face frame). */
export interface AcrossCut {
  readonly claim: Region
  readonly cleared?: Region | undefined
}

/** SE-c: what a level cleared by side passes needs besides the region to clear. */
export interface SideClearing {
  /** The level's whole region: what of the stock face lies outside it stands. */
  readonly region: Region
  /** Where material stands above the level (an upper bound); absent: everywhere. */
  readonly present?: Region | undefined
  /** Workholding with its margin: never entered nor crossed at the level. */
  readonly blocked?: Region | undefined
  /** DF1163: how far from its axis the stated holder can meet it (mm, `holderReach`). */
  readonly reach?: number | undefined
  /** No walls pass follows: what the clearing leaves in the corners stays. */
  readonly last?: true | undefined
  /**
   * SE-d: the walls' input after this one cuts the same region, which this input would cut
   * without `roughing` and `side`: where no side pass is cut, it is generated so, walls
   * included, and the walls' input is left out (`SideClearingResult.walls`).
   */
  readonly alone?: true | undefined
  /** DF1110: the level opens into an earlier cut: side passes whatever its width. */
  readonly beside?: true | undefined
  /** DF1153: this operation cut the material's edge, so the first pass takes the whole load. */
  readonly known?: true | undefined
}

/**
 * SM-8: per roughing level of the pass (`regionPocketLevels`), the region cleared from the stock
 * face down to it before the pass (face frame, quantised to 1 µm): the value the pass reads from
 * the truth, so its hash is the pass's region-of-interest hash.
 */
export interface AdaptiveSeed {
  readonly levels: readonly { readonly z: number; readonly cleared: Region }[]
}

/**
 * SM-8: the roughing levels of a region pocket input (the ones `generateRegionPocket` cuts):
 * where a seed is read.
 */
export function regionPocketLevels(input: RegionPocketInput): number[] {
  const op = input.operation
  return cutLevels(op.onZ, op.onZ - op.depth, input.cutting.stepdown, input.material)
}

/** SM-8: whether `input` is cut adaptively from a seed (adaptive clearing after a rest). */
export function seededAdaptive(input: RegionPocketInput): boolean {
  return (
    input.strategy.clearing === 'adaptive' &&
    (input.operation.restAfter !== undefined || input.operation.partly !== undefined) &&
    input.operation.seed !== undefined
  )
}

/**
 * Above the level just cut, a slot, and every entry whose column that level already cleared, is
 * entered by a rapid down to this height over it (mm).
 * Doc: docs/modes/plan-v0.3.md#low-entries-and-links-df136
 */
export const SLOT_CLEARANCE = 0.5

/**
 * What an earlier roughing pocket of the same region cleared, by its tool (DF108) and margins
 * (DF122): `wall` left on the walls, down to `floorDepth` below `onZ`.
 * Doc: docs/modes/roughing.md#rest-by-the-operation
 */
export type RestAfter = RoughingRest | ClearedRest

/** A roughing pocket of the same region: its tool radius, corner radius and wall margin. */
export interface RoughingRest {
  readonly radius: number
  readonly cornerRadius: number
  readonly wall: number
  readonly floorDepth: number
}

/**
 * DF246 follow-up: the region an earlier cut cleared itself, down to `floorDepth` (a recut
 * pocket's as-cut part, its rework margin above the old floor): above it only the rings that
 * reach the added material are cut, clipped as after a roughing.
 * Doc: docs/modes/cut-state.md#rework-margin-df246
 */
export interface ClearedRest {
  readonly cleared: Region
  readonly floorDepth: number
}

/**
 * Air tolerance of rest machining (mm, DF122 R3): a tool position counts as roughed when its disc
 * lies within this of what the roughing cleared, so a ring that only grazes the roughed edge (the
 * owner's ring at the wall margin) is skipped. The coverage oracle's tolerance.
 */
export const REST_TOLERANCE = 0.01
/** A node left over by less than this (mm²) counts as wholly in the roughed area. */
const REST_AREA = 1e-6

export type RegionPocketInput = GeneratorInput<RegionPocketOperation, PocketStrategy> & {
  /** FP6: this level is a covering pattern (`generateCover`), not rings. */
  readonly cover?: FacingCover
}

/**
 * Ring spacing of offset clearing: min(stepover, flat radius). With steps ≤ the radius every
 * point between a ring and its child lies within reach of the ring's sweep, for any region
 * (S4); larger stepovers are clamped (T-G) and the plan shows the effective value (T-H).
 */
export function clearingStep(tool: ToolpathTool, stepover: number): number {
  return Math.min(stepover, tool.diameter / 2 - tool.cornerRadius)
}

/** Whether `clearingStep` clamps the requested stepover (the T-H info note). */
export function stepoverClamped(tool: ToolpathTool, stepover: number): boolean {
  return clearingStep(tool, stepover) < stepover - EPSILON
}

/**
 * Smallest entry helix radius, as a share of the tool diameter (DF220 A5): a leaf whose inscribed
 * circle leaves less ramps along its ring instead.
 */
export const MIN_HELIX_SHARE = 0.1

interface Leaf {
  /**
   * Helix centre and radius (DF220 A5: `helixDiameter` / 2, or smaller to fit the leaf), and the
   * loop/point where the ring starts after it; undefined: no helix.
   */
  readonly helix?: {
    readonly center: Vec2
    readonly radius: number
    /** Where the helix starts and ends on its circle (rad). */
    readonly angle: number
    readonly loop: number
    readonly from: Vec2
  }
  /**
   * DF220 A5: the leaf's outer ring with its corners rounded, for the ramp entry to walk (the
   * flat lap at the level is the ring itself); undefined: the ramp walks the ring.
   */
  readonly rampRing?: Seg[]
}

/** Unit tangent at the start of a piece (`leads.ts`). */
export { tangentAt }

/** AC3: a pocket strategy cut by offset rings (`clearing` dropped). */
function withoutClearing(st: PocketStrategy): PocketStrategy {
  const { clearing: _clearing, bothWays: _bothWays, ...rest } = st
  return rest
}

/** Rapids across above the work (lifts to the retract plane or higher) in the roughing passes. */
const crossingLifts = (tp: Toolpath): number =>
  tp.passes.reduce(
    (n, p) =>
      p.kind === 'rough'
        ? n + p.moves.filter((m) => m.kind === 'rapid' && m.role === 'traverse').length
        : n,
    0,
  )

/**
 * `steps.step()` while building the ring tree and before every roughing and finishing level.
 *
 * DF995: the rest on both sides of an earlier cut (`across`) is cut level by level across the gap
 * where that lifts no more often than one side after the other, else one side after the other.
 */
export function generateRegionPocket(
  input: RegionPocketInput,
  port: Region2dPort,
  steps: Steps = noSteps,
): AppResult<Toolpath> {
  const across = input.operation.across
  if (across === undefined || input.strategy.order === 'region')
    return cutRegionPocket(input, port, steps)
  const aside = cutRegionPocket(
    { ...input, strategy: { ...input.strategy, order: 'region' } },
    port,
    steps,
  )
  if (aside.isErr() || across.cleared === undefined || across.cleared.pieces.length === 0)
    return aside
  return cutRegionPocket(input, port, steps).map((over) =>
    crossingLifts(over) <= crossingLifts(aside.unwrap()) ? over : aside.unwrap(),
  )
}

function cutRegionPocket(
  input: RegionPocketInput,
  port: Region2dPort,
  steps: Steps,
): AppResult<Toolpath> {
  const { tool, cutting, heights, operation: op, strategy: st } = input
  const where = 'generateRegionPocket'
  // AC3: feeds rated as adaptive clearing, but this pass is cut by offset rings (open sides,
  // rest, a partly cleared region: no `clearing`): at the slot values
  // SM-8: a seeded rest is cut adaptively
  const seeded = seededAdaptive(input)
  if (
    cutting.adaptive !== undefined &&
    (st.clearing !== 'adaptive' || (op.restAfter !== undefined && !seeded))
  )
    return generateRegionPocket(
      { ...input, cutting: offsetCutting(cutting), strategy: withoutClearing(st) },
      port,
      steps,
    )
  const issues = commonIssues(input)
  issues.positive('operation.depth', op.depth)
  issues.nonNegative('strategy.finishAllowance', st.finishAllowance)
  issues.positive('strategy.finishStepdown', st.finishStepdown)
  issues.positive('strategy.helixDiameter', st.helixDiameter)
  if (!(st.rampAngle >= 0.5 && st.rampAngle <= 30))
    issues.rule('invariant', 'strategy.rampAngle', 'range', 'rampAngle must be 0.5°–30°', {
      rampAngle: st.rampAngle,
    })
  if (cutting.stepover > 0.9 * tool.diameter + EPSILON)
    issues.rule(
      'invariant',
      'cutting.stepover',
      'atMost',
      'stepover must be ≤ 0.9 × tool diameter',
      { stepover: cutting.stepover, max: 0.9 * tool.diameter },
    )
  let slots = op.slots ?? []
  if (op.region.pieces.length === 0 && slots.length === 0 && op.centres === undefined)
    issues.rule('invariant', 'operation.region', 'empty', 'the region is empty')
  const R = tool.diameter / 2
  const flatRadius = R - tool.cornerRadius
  if (tool.diameter > 0 && flatRadius <= EPSILON)
    issues.rule('check', 'tool', 'noFlat', 'the tool has no flat bottom to clear a floor', {
      cornerRadius: tool.cornerRadius,
    })

  // the wall's tool-centre region; a tool up to TOOL_FIT_TOLERANCE wider than a piece is accepted
  // there (v0.1), piece by piece (DF1399)
  let wall: Region = { pieces: [] }
  if (issues.invariant.length === 0 && op.region.pieces.length > 0 && op.centres === undefined) {
    const room = toolRoom(port, op.region, R, TOOL_FIT_TOLERANCE)
    if (room.isErr()) return Err(room.unwrapErr())
    wall = room.unwrap().centres
    if (wall.pieces.length === 0)
      issues.rule('check', 'tool.diameter', 'toolTooLarge', 'the tool is wider than the pocket', {
        diameter: tool.diameter,
      })
  }
  const ok = issues.result(where, input.planOperationId)
  if (ok.isErr()) return Err(ok.unwrapErr())

  // roughing roots: each wall piece shrunk by the finishing allowance; a piece too narrow for it
  // is roughed at the wall itself (no finishing ring there, as v0.1 clamps the allowance)
  const a = st.finishAllowance
  const rootPieces: Region['pieces'][number][] = []
  const finishPieces: Region['pieces'][number][] = []
  // DF220 A1: how far each root's ring may be rounded: shrunk by the allowance (a finishing ring
  // follows), else at the wall itself (it defines the wall)
  const rootFinished: boolean[] = []
  const pushRoots = (pieces: readonly RegionPiece[], finished: boolean) => {
    pushAll(rootPieces, pieces)
    for (const _ of pieces) rootFinished.push(finished)
  }
  // DF1070: a fallback run's tool-centre region is given
  if (op.centres !== undefined) pushRoots(op.centres.pieces, false)
  // DF1110: the positions at the wall that stay in the level itself
  const own =
    op.within === undefined
      ? undefined
      : toolRoom(port, op.within, R, TOOL_FIT_TOLERANCE).map((r) => r.centres)
  if (own?.isErr()) return Err(own.unwrapErr())
  const atWall = (pieces: readonly RegionPiece[]): AppResult<readonly RegionPiece[]> =>
    own === undefined || pieces.length === 0
      ? Ok(pieces)
      : port.intersect({ pieces: [...pieces] }, own.unwrap()).map((x) => x.pieces)
  for (const piece of wall.pieces) {
    if (a <= EPSILON) {
      pushRoots([piece], false)
      continue
    }
    const r = port.offset({ pieces: [piece] }, a)
    if (r.isErr()) return Err(r.unwrapErr())
    const got = r.unwrap().pieces
    if (got.length === 0) {
      const at = atWall([piece])
      if (at.isErr()) return Err(at.unwrapErr())
      pushRoots(at.unwrap(), false)
      continue
    }
    pushRoots(got, true)
    finishPieces.push(piece)
    // DF144: a neck or arm of the piece narrower than 2a (a slot narrower than D + 2a off a wider
    // part) vanishes from the shrunk piece; the finishing ring would cut it alone, as deep as
    // finishStepdown and as wide as the tool (a full-depth slot through uncut stock). Its tool
    // positions farther than `narrowReach` from the roughing roots are roughed at the wall itself.
    const left = narrowLeft(port, piece, got, narrowReach(a, flatRadius), a).andThen(atWall)
    if (left.isErr()) return Err(left.unwrapErr())
    pushRoots(left.unwrap(), false)
  }
  const sharpRoots: Region = { pieces: rootPieces }
  const step = clearingStep(tool, cutting.stepover)
  const treeR = ringTree(port, sharpRoots, R + a, step, steps)
  if (treeR.isErr()) return Err(treeR.unwrapErr())
  // DF220 A1: rounded roughing rings; a root keeps its corners where it defines the wall, and in
  // a roughing pocket (its rest or finishing operation takes them, as `roughCleared` assumes)
  const target = ringCornerRadius(st.cornerRadius, tool.diameter)
  const roundedR = roundTree(port, treeR.unwrap(), target, step, flatRadius, (i) =>
    op.roughing !== true && rootFinished[i] === true
      ? { kind: 'leftover', allowance: a }
      : undefined,
  )
  if (roundedR.isErr()) return Err(roundedR.unwrapErr())
  const fullTree = roundedR.unwrap()
  // the roughing's tool-centre region as cut (its roots, rounded)
  const roots: Region = { pieces: fullTree.map((n) => n.piece) }
  let tree: readonly RingNode[] = fullTree
  let restInsideRegion: Region | undefined
  // SM-8: a seeded rest cuts the whole tree from its seed (no rest regions assumed, P3)
  if (op.restAfter !== undefined && !seeded) {
    const inside = restInside(port, op.region, op.restAfter, R)
    if (inside.isErr()) return Err(inside.unwrapErr())
    restInsideRegion = inside.unwrap()
    const pruned = pruneCleared(port, tree, restInsideRegion)
    if (pruned.isErr()) return Err(pruned.unwrapErr())
    tree = pruned.unwrap()
  }

  const cw = st.direction === 'conventional'
  const ringsOf = new Map<RingNode, Seg[][]>()
  const rings = (n: RingNode): Seg[][] => {
    let r = ringsOf.get(n)
    if (r === undefined) {
      r = [n.piece.outer, ...n.piece.holes].map((l) => loopRing(l, cw)).filter((x) => x.length > 0)
      ringsOf.set(n, r)
    }
    return r
  }

  // entries per leaf, computed once for every level. DF220 A5: a leaf too small for the helix
  // gets the largest one its room allows (≥ MIN_HELIX_SHARE · D), else ramps along its ring
  // rounded (an opening of the leaf's region: the lap at the level still cuts the ring itself)
  const helixRadius = Math.min(st.helixDiameter, tool.diameter) / 2
  const minHelixRadius = MIN_HELIX_SHARE * tool.diameter
  const order = ['helix', 'ramp', 'plunge'] as const
  const allowed = order.slice(order.indexOf(st.entry))
  const leafMap = (roots: readonly RingNode[]): AppResult<Map<RingNode, Leaf>> => {
    const leaves = new Map<RingNode, Leaf>()
    for (const root of roots) {
      const stack: RingNode[] = [root]
      while (stack.length > 0) {
        const n = stack.pop()!
        pushAll(stack, n.children)
        if (n.children.length > 0) continue
        if (!allowed.includes('ramp')) {
          leaves.set(n, {}) // plunge
          continue
        }
        let helix: Leaf['helix']
        const deep = deepestPoint(port, n.region, step)
        if (deep.isErr()) return Err(deep.unwrapErr())
        if (allowed.includes('helix')) {
          const c = deep.unwrap().point
          const room = port.distance(regionLoops(root.region), c)?.distance ?? 0
          const radius = Math.min(helixRadius, room)
          if (port.contains(root.region, c) && radius >= minHelixRadius - 1e-9) {
            // the ring starts at its closest point to the centre: that link stays in the bore
            const near = rings(n)
              .map((ring, loop) => ({ loop, p: ringClosest(ring, c) }))
              .filter((x) => x.p !== undefined)
              .sort((x, y) => x.p!.distance - y.p!.distance)[0]
            if (near !== undefined) {
              const from = near.p!.point
              // the full helix starts at its front point; a smaller one (A5) at its point towards
              // the ring's start, which lies within it (the ring is inside the root region), so
              // the link to the ring is radial and inside the bore, or nothing at all
              const dx = from[0] - c[0]
              const dy = from[1] - c[1]
              const angle =
                radius < helixRadius - 1e-9 && Math.hypot(dx, dy) > 1e-9
                  ? Math.atan2(dy, dx)
                  : -Math.PI / 2
              helix = { center: c, radius, angle, loop: near.loop, from }
            }
          }
        }
        if (helix !== undefined) {
          leaves.set(n, { helix })
          continue
        }
        // no coverage cap: the ramp only walks inside the ring, whose lap follows at the level;
        // below the leaf's inscribed radius, so a narrow leaf's ends round instead of vanishing
        const r = Math.min(target, 0.9 * deep.unwrap().radius)
        const rounded = roundCorners(port, n.region, r, { kind: 'free' })
        if (rounded.isErr()) return Err(rounded.unwrapErr())
        const { region, radius } = rounded.unwrap()
        const rampRing = radius > 0 ? loopRing(region.pieces[0]!.outer, cw) : []
        leaves.set(n, rampRing.length === 0 ? {} : { rampRing })
      }
    }
    return Ok(leaves)
  }
  const treeLeaves = leafMap(tree)
  if (treeLeaves.isErr()) return Err(treeLeaves.unwrapErr())

  // AC1 adaptive clearing (docs/plans/proposal-adaptive-clearing.md, AC1 notes): one level's
  // plan per root piece, the same at every level of a closed pocket; a piece the tool's disc
  // cannot turn in (`ADAPTIVE_NARROW`) or whose boundary loop would exceed the limit keeps its
  // offset rings. Not in rest machining (offset clearing there, AC5); H1 slots keep their own
  // centre-line cuts.
  const adaptive = new Map<RingNode, { plan: AdaptivePlan; passes: Seg[][] }>()
  const fallbacks: AdaptiveFallback[] = []
  // DF1070: the passes of the offset roughing of the pieces adaptive does not cut, cut first
  let before: readonly Pass[] = []
  // SM-8: a seeded rest's plans per roughing level (one per distinct seed)
  let seededPlans: Map<RingNode, { plan: AdaptivePlan; passes: Seg[][] }>[] | undefined
  // PF7: the entries of a pocket opened into the waste, per piece (`entryFrom`)
  let openEntries: Map<RingNode, OpenEntry> | undefined
  const adaptiveOptions = {
    radius: R,
    optimalLoad: step,
    climb: !cw,
    ...(st.bothWays === true ? { bothWays: true as const } : {}),
    helixRadius: Math.min(st.helixDiameter, tool.diameter) / 2,
    steps,
  }
  /**
   * DF1075: the plans per roughing level of the pieces adaptive cuts at every level (the levels
   * are seeded, so each has its own), and the pieces it does not, for an offset run of their own.
   * DF1071: of a piece whose boundary loop fails, the part where the tool turns stays adaptive.
   */
  const cutPieces = (
    plansOf: (
      nodes: readonly RingNode[],
      cleared: Region | undefined,
      opened: boolean,
    ) => AppResult<AdaptivePieces>,
    openOf: (n: RingNode, share: number) => AppResult<Opened | undefined>,
  ): AppResult<{ readonly nodes: readonly RingNode[]; readonly rest: readonly RegionPiece[] }> => {
    // one plan per distinct seed: the levels of a straight-walled pocket share it
    const seeds = regionPocketLevels(input).map(
      (z) => op.seed?.levels.find((l) => Math.abs(l.z - z) <= 1e-6)?.cleared,
    )
    const keys = seeds.map((c) => (c === undefined ? '' : JSON.stringify(c)))
    const planned = (
      nodes: readonly RingNode[],
      opened = false,
    ): AppResult<{
      byKey: Map<string, ReadonlyMap<RingNode, { plan: AdaptivePlan; passes: Seg[][] }>>
      failed: Map<RingNode, AdaptiveFallback>
    }> => {
      const byKey = new Map<
        string,
        ReadonlyMap<RingNode, { plan: AdaptivePlan; passes: Seg[][] }>
      >()
      const failed = new Map<RingNode, AdaptiveFallback>()
      for (const [k, key] of keys.entries()) {
        const left = nodes.filter((n) => !failed.has(n))
        if (byKey.has(key) || left.length === 0) continue
        const got = plansOf(left, seeds[k], opened)
        if (got.isErr()) return Err(got.unwrapErr())
        byKey.set(key, got.unwrap().plans)
        for (const x of got.unwrap().fallbacks) failed.set(x.node, x.reason)
      }
      return Ok({ byKey, failed })
    }
    const first = planned(tree)
    if (first.isErr()) return Err(first.unwrapErr())
    const { byKey, failed } = first.unwrap()
    const nodes: RingNode[] = []
    const rest: RegionPiece[] = []
    const all = [byKey]
    for (const n of tree) {
      const reason = failed.get(n)
      if (reason === undefined) {
        nodes.push(n)
        continue
      }
      fallbacks.push(reason)
      if (reason === 'boundary') {
        const split = splitPiece(
          (share) => openOf(n, share),
          (main) => planned(main, true),
        )
        if (split.isErr()) return Err(split.unwrapErr())
        const o = split.unwrap()
        if (o !== undefined) {
          all.push(o.planned.byKey)
          pushAll(nodes, o.main)
          pushAll(rest, o.rest)
          continue
        }
      }
      rest.push(n.piece)
    }
    seededPlans = keys.map((key) => {
      const level = new Map<RingNode, { plan: AdaptivePlan; passes: Seg[][] }>()
      for (const m of all)
        for (const [n, plan] of m.get(key) ?? []) if (nodes.includes(n)) level.set(n, plan)
      return level
    })
    return Ok({ nodes, rest })
  }
  /**
   * DF1075: what adaptive does not cut (`rest`, and H1's slots) as a run of its own, first; with
   * no adaptive piece the whole pass is that run (returned).
   */
  const cutRestFirst = (
    pieces: { readonly nodes: readonly RingNode[]; readonly rest: readonly RegionPiece[] },
    other: RegionPocketInput,
  ): AppResult<Toolpath | undefined> => {
    if (pieces.rest.length === 0 && (slots.length === 0 || cutting.adaptive === undefined))
      return Ok(undefined)
    if (pieces.nodes.length === 0)
      return generateRegionPocket(other, port, steps).map((tp) =>
        fallbacks.length > 0 && other.strategy.clearing !== 'adaptive'
          ? { ...tp, adaptiveFallbacks: fallbacks, adaptiveUnused: true as const }
          : tp,
      )
    const { slots: _slots, finishKeep: _keep, ...operation } = other.operation
    const off = cutRegionPocket(
      {
        ...other,
        // each piece down to its floor before the next (PW13): fallback pieces lie apart
        strategy: { ...other.strategy, order: 'region' },
        operation: {
          ...operation,
          roughing: true,
          centres: { pieces: pieces.rest },
          ...(slots.length === 0 ? {} : { slots }),
        },
      },
      port,
      steps,
    )
    if (off.isErr()) return Err(off.unwrapErr())
    before = off.unwrap().passes
    slots = []
    tree = pieces.nodes
    return Ok(undefined)
  }
  /** DF933: a seed without what the workholding stands on. */
  const freeOf = (seed: Region): AppResult<Region> =>
    op.held === undefined || seed.pieces.length === 0 ? Ok(seed) : port.difference(seed, op.held)
  const offsetInput = (operation: RegionPocketOperation): RegionPocketInput => ({
    ...input,
    operation,
    cutting: cutting.adaptive === undefined ? cutting : offsetCutting(cutting),
    strategy: withoutClearing(st),
  })
  if (seeded && op.entryFrom === undefined) {
    const got = cutPieces(
      (nodes, cleared, opened) =>
        freeOf(cleared ?? { pieces: [] }).andThen((seed) =>
          adaptivePlans(port, nodes, {
            ...adaptiveOptions,
            ...(opened ? { anyCorner: true } : {}),
            ...(seed.pieces.length === 0 ? {} : { seed }),
          }),
        ),
      (n, share) => openedPiece(port, n, share * tool.diameter),
    )
    if (got.isErr()) return Err(got.unwrapErr())
    // the pieces adaptive cannot cut: the offset rest (P3); DF1161: of a partly cleared pocket an
    // unseeded try before the rings, which falls back per piece (DF1070)
    const { seed: _seed, partly, ...plain } = op
    const whole = cutRestFirst(
      got.unwrap(),
      partly === undefined ? offsetInput(plain) : { ...input, operation: plain },
    )
    if (whole.isErr()) return Err(whole.unwrapErr())
    const tp = whole.unwrap()
    if (tp !== undefined) return Ok(tp)
  } else if (
    st.clearing === 'adaptive' &&
    // DF933: an open recut's added part, seeded too
    (op.restAfter === undefined || seeded) &&
    op.entryFrom !== undefined
  ) {
    // PF7: open into the waste: each piece entered from outside the stock or from the waste, its
    // levels seeded with the entry's sweep, the air past the stock and the truth's cleared area
    const from = op.entryFrom
    openEntries = new Map()
    const swept = new Map<RingNode, Region>()
    // the field's piece: the root and its pad in the waste (the entry's line in it)
    const fieldOf = new Map<RingNode, RingNode>()
    const openings = openEntries
    for (const n of tree) {
      fieldOf.set(n, n)
      const got = openPad(
        port,
        { pieces: [n.piece] },
        {
          ...from,
          radius: R,
          allowance: a,
          climb: !cw,
          plunge: !allowed.includes('ramp'),
          held: op.held,
        },
      )
      if (got === undefined) continue
      const padR = padRegion(port, got.pad)
      if (padR.isErr()) return Err(padR.unwrapErr())
      const grown = port.union(op.region, padR.unwrap()).andThen((u) => port.offset(u, R + a))
      if (grown.isErr()) return Err(grown.unwrapErr())
      const e = got.entry
      const field = grown.unwrap().pieces.find((p) => port.contains({ pieces: [p] }, e.b))
      // the pad joins this root alone (else the root keeps its helix)
      const first = (q: RegionPiece) => q.outer.elements[0]!.a
      const one = (q: RegionPiece) =>
        field !== undefined && port.contains({ pieces: [field] }, first(q))
      if (field === undefined || !one(n.piece) || tree.some((m) => m !== n && one(m.piece)))
        continue
      fieldOf.set(n, { piece: field, region: { pieces: [field] }, offset: n.offset, children: [] })
      const sw = entrySwept(port, e, R)
      if (sw.isErr()) return Err(sw.unwrapErr())
      openings.set(n, e)
      swept.set(n, sw.unwrap())
    }
    const airR = airAround(
      port,
      tree.map((n) => n.piece),
      from.stock,
      2 * R + 1,
    )
    if (airR.isErr()) return Err(airR.unwrapErr())
    const air = airR.unwrap()
    const join = (a: Region, b: Region | undefined): AppResult<Region> =>
      b === undefined || b.pieces.length === 0
        ? Ok(a)
        : a.pieces.length === 0
          ? Ok(b)
          : port.union(a, b)
    const got = cutPieces(
      (nodes, cleared) => {
        const plans: AdaptivePieces['plans'] = new Map()
        const failed: { node: RingNode; reason: AdaptiveFallback }[] = []
        for (const n of nodes) {
          const seedR = join(air, cleared)
            .andThen(freeOf)
            .andThen((r) => join(r, swept.get(n)))
          if (seedR.isErr()) return Err(seedR.unwrapErr())
          const seed = seedR.unwrap()
          const e = openings.get(n)
          const one = adaptivePlans(port, [fieldOf.get(n)!], {
            ...adaptiveOptions,
            ...(seed.pieces.length === 0 ? {} : { seed }),
            ...(e === undefined ? {} : { from: entryEnd(e), fromHeading: entryHeading(e) }),
            anyCorner: true,
          })
          if (one.isErr()) return Err(one.unwrapErr())
          for (const [, plan] of one.unwrap().plans) plans.set(n, plan)
          for (const x of one.unwrap().fallbacks) failed.push({ node: n, reason: x.reason })
        }
        return Ok({ plans, fallbacks: failed })
      },
      // the piece opened with its pad; cut off is only what lies in the piece itself, so the pad's
      // own corners in the waste, where the entry stands, stay
      (n, share) => {
        const field = fieldOf.get(n)!
        const e = openings.get(n)
        return openedPiece(port, field, share * tool.diameter).andThen(
          (o): AppResult<Opened | undefined> => {
            if (o === undefined) return Ok(undefined)
            const off = port.intersect({ pieces: [...o.rest] }, n.region)
            const kept = off.andThen((r) => port.difference(field.region, r))
            if (off.isErr() || kept.isErr()) return Err((off.isErr() ? off : kept).unwrapErr())
            const rest = off.unwrap().pieces.filter((p) => areaOf(p) > OPENING_DEBRIS)
            const main = kept
              .unwrap()
              .pieces.filter((p) => areaOf(p) > OPENING_DEBRIS)
              .map((piece) => ({ ...field, piece, region: { pieces: [piece] } }))
            for (const m of main) {
              fieldOf.set(m, m)
              if (e === undefined || !port.contains(m.region, e.b)) continue
              openings.set(m, e)
              swept.set(m, swept.get(n)!)
            }
            const entered = e === undefined || main.some((m) => openings.has(m))
            return Ok(entered && rest.length > 0 ? { main, rest } : undefined)
          },
        )
      },
    )
    if (got.isErr()) return Err(got.unwrapErr())
    // the pieces adaptive cannot cut: the open pocket's offset rings, as before; SE-e: entered
    // from the pad in the waste (`fromEdge` with a part frame)
    const { seed: _seed, entryFrom: _from, partly: _partly, ...plain } = op
    const keep = op.fromEdge === true && !sameRect(from.frame, from.stock)
    const whole = cutRestFirst(
      got.unwrap(),
      offsetInput(keep ? { ...plain, entryFrom: from } : plain),
    )
    if (whole.isErr()) return Err(whole.unwrapErr())
    const tp = whole.unwrap()
    if (tp !== undefined) return Ok(tp)
  } else if (st.clearing === 'adaptive' && op.restAfter === undefined) {
    const got = adaptivePlans(port, tree, adaptiveOptions)
    if (got.isErr()) return Err(got.unwrapErr())
    for (const [n, plan] of got.unwrap().plans) adaptive.set(n, plan)
    // DF1071: a piece whose boundary loop fails (a sharp corner: a corner relief's lobe) keeps its
    // part where the tool turns adaptive; the rest of it falls back
    const split = new Map<RingNode, readonly RingNode[]>()
    const offsetPieces: RegionPiece[] = []
    for (const x of got.unwrap().fallbacks) {
      fallbacks.push(x.reason)
      if (x.reason === 'boundary' && cutting.adaptive !== undefined) {
        const opened = splitPiece(
          (share) => openedPiece(port, x.node, share * tool.diameter),
          (main) =>
            adaptivePlans(port, main, { ...adaptiveOptions, anyCorner: true }).map((r) => ({
              plans: r.plans,
              failed: new Map(r.fallbacks.map((f) => [f.node, f.reason])),
            })),
        )
        if (opened.isErr()) return Err(opened.unwrapErr())
        const o = opened.unwrap()
        if (o !== undefined) {
          for (const n of o.main) adaptive.set(n, o.planned.plans.get(n)!)
          split.set(x.node, o.main)
          pushAll(offsetPieces, o.rest)
          continue
        }
      }
      offsetPieces.push(x.node.piece)
    }
    // AC3: feeds rated as adaptive (deep, thinned) cannot cut a piece by offset rings. DF1070:
    // the pieces adaptive cuts stay adaptive; the others (and H1's slots) are cut first as an
    // offset roughing at the slot values (the offset pocket's rating), level by level at its
    // stepdown; with no adaptive piece the whole pass is that offset pocket
    if (cutting.adaptive !== undefined && (fallbacks.length > 0 || slots.length > 0)) {
      const plain = { ...input, cutting: offsetCutting(cutting), strategy: withoutClearing(st) }
      if (adaptive.size === 0) {
        const off = generateRegionPocket(plain, port, steps)
        return off.map((tp) =>
          fallbacks.length > 0
            ? { ...tp, adaptiveFallbacks: fallbacks, adaptiveUnused: true as const }
            : tp,
        )
      }
      tree = tree.flatMap((n) => split.get(n) ?? (adaptive.has(n) ? [n] : []))
      const off = cutRegionPocket(
        {
          ...plain,
          // each piece down to its floor before the next (PW13): fallback pieces lie apart
          strategy: { ...plain.strategy, order: 'region' },
          operation: {
            region: op.region,
            onZ: op.onZ,
            depth: op.depth,
            roughing: true,
            centres: { pieces: offsetPieces },
            ...(slots.length === 0 ? {} : { slots }),
          },
        },
        port,
        steps,
      )
      if (off.isErr()) return Err(off.unwrapErr())
      before = off.unwrap().passes
      slots = []
    }
  }
  // DF122: the whole tree's leaves, for levels below the roughing's floor (on first use)
  let fullLeaves: Map<RingNode, Leaf> | undefined
  let leaves = treeLeaves.unwrap()

  const floor = op.onZ - op.depth
  const retract = op.onZ + heights.retractHeight
  const tan = Math.tan((st.rampAngle * Math.PI) / 180)
  // PW13: the entry helix's own slope
  const helixTan = Math.tan(((st.helixAngle ?? st.rampAngle) * Math.PI) / 180)
  const feed = cutting.feedRate
  // DF166: an entry helix of radius r bores a hole of 2r + D; its centre feed keeps the planned
  // chip at that wall (F13)
  const helixFeed = (r: number) =>
    insideArcFeed(feed, cutting.plungeRate, 2 * r + tool.diameter, tool.diameter)
  // DF220 A3: the material lies outside the rings (right of the travel for climb: the region
  // lies left of its loops), so their arcs, the leads and the slots' loops feed at the
  // concave-arc feed; links and the helix (already F13) do not
  const b = new MoveBuilder({ diameter: tool.diameter, floor: cutting.plungeRate })
  const materialLeft = cw
  const at = (p: Vec2, z: number): Vec3 => [p[0], p[1], z]
  const xy = (): Vec2 | undefined => {
    const p = b.position
    return p === undefined ? undefined : [p[0], p[1]]
  }
  // DF136 low entries (docs/modes/plan-v0.3.md#low-entries-and-links-df136): at a level whose levels above cut the same paths, every entry point lies
  // on a path those levels cut (a ring, a helix circle, a run) or in the roughed air, so its
  // column is clear down to the level above: the tool rapids to `entryZ` there and plunges,
  // ramps or helixes only the last SLOT_CLEARANCE. `linkZ`: a blocked link whose straight corridor
  // (the tool's disc + the safe-links radial margin) lies in what the levels above cleared
  // crosses at the level above + the retract height (+ the corner radius: a bull nose's scallops)
  // instead of on the retract plane. Undefined: from the retract plane, as before.
  let entryZ: number | undefined
  let linkZ: number | undefined
  // the roots shrunk by the radial margin: tool positions whose disc + margin lies in the sweep of
  // the rings (every point of the roots is within reach of a ring, `clearingStep`)
  let lowArea: { region: Region; rings: Seg[][] } | undefined
  // DF630: a 2D-library trap in a helper that answers a boolean or a point (`lowLink`, `airOf`):
  // the generation fails with it at the end (a trap must not change the toolpath)
  let trap: AppError | undefined
  const lowLink = (p: Vec2, q: Vec2): boolean => {
    if (lowArea === undefined) {
      // an offset error only keeps every link on the retract plane (the safe side); a trap fails
      const none: Region = { pieces: [] }
      const off = port.offset(roots, LINK_RADIAL_MARGIN)
      if (off.isErr() && isRegion2dTrap(off.unwrapErr())) trap ??= off.unwrapErr()
      const region = off.unwrapOr(none)
      lowArea = { region, rings: regionLoops(region).map((l) => loopRing(l)) }
    }
    if (lowArea.region.pieces.length === 0) return false
    return (
      port.contains(lowArea.region, p) &&
      port.contains(lowArea.region, q) &&
      linkInside(port, lowArea.region, lowArea.rings, p, q)
    )
  }
  /**
   * Up to the retract plane (if below it) and over to `p` on it; with `low`, a link from below
   * `linkZ` whose corridor the levels above cleared crosses at `linkZ` instead.
   */
  const overHeld = op.overHeld === undefined ? undefined : flattenRegion(op.overHeld)
  /** DF1370: whether a rapid on the retract plane straight from `a` to `c` meets workholding. */
  const meetsHeld = (a: Vec2, c: Vec2): boolean => {
    const l = Math.hypot(c[0] - a[0], c[1] - a[1])
    if (overHeld === undefined || l < EPSILON) return false
    return clipLine(overHeld, a, [(c[0] - a[0]) / l, (c[1] - a[1]) / l]).some(
      ([t0, t1]) => t0 < l && t1 > 0,
    )
  }
  const goTo = (p: Vec2, low = false) => {
    const pos = b.position
    if (pos === undefined) {
      b.rapid(at(p, heights.clearanceHeight), 'traverse')
      b.rapid(at(p, retract), 'approach')
      return
    }
    const from: Vec2 = [pos[0], pos[1]]
    const z =
      low && linkZ !== undefined && pos[2] <= linkZ + 1e-9 && lowLink(from, p)
        ? linkZ
        : meetsHeld(from, p)
          ? heights.clearanceHeight
          : // DF224: a pocket on a floor (`on` below the stock top) crosses between its pieces
            // over the stock top: the retract plane over its floor runs through the walls
            // between them (the lace on a grid's floor rapided through the grid's wall at Z −1)
            retract < heights.retractHeight - 1e-9 && !lowLink(from, p)
            ? heights.retractHeight
            : retract
    if (pos[2] < z) b.rapid([pos[0], pos[1], z], 'retract')
    b.rapid(at(p, z), pos[2] > z + 1e-9 ? 'approach' : 'traverse')
    // and down over its own piece to the retract plane, where the entries start
    if (z > retract) b.rapid(at(p, retract), 'approach')
  }
  // DF164: the level above's Z while a roughing level is cut (undefined: none cut yet)
  let levelTop: number | undefined
  // DF241: the Z of the roughing level being cut
  let levelZ: number | undefined
  // DF241 stay-down between levels (plan-v0.3.md#stay-down-between-levels-df241): at a level
  // whose levels above cut the same whole ring tree (no rest clipping), every tool position in
  // the roots has its disc in what the level above cleared (every point of the roots lies within
  // reach of a ring, `clearingStep`, and a disc reaching past the roots lies within R of the
  // outermost ring, which swept it). A straight move in the roots at that level cuts nothing.
  let stayDownLevel = false
  // AC2: the level's adaptive pieces enter from where the level above ended (`cutAdaptive`)
  let adaptiveDown = false
  let rootRings: Seg[][] | undefined
  // DF995: the tool positions whose disc lies in what the rings and the confirmed earlier cut
  // clear together. From a level's top down to the level a straight way in it meets only material
  // the level cuts anyway (the first level's too: above its top everything is gone).
  let gap: { region: Region; rings: Seg[][] } | undefined
  const crossed = op.across?.cleared
  if (
    crossed !== undefined &&
    crossed.pieces.length > 0 &&
    tree.length > 1 &&
    op.restAfter === undefined &&
    slots.length === 0 &&
    st.clearing !== 'adaptive'
  ) {
    const region = port
      .offset(roots, -R)
      .andThen((swept) => port.union(swept, crossed))
      .andThen((clear) => port.offset(clear, R - REST_TOLERANCE))
    if (region.isErr()) return Err(region.unwrapErr())
    gap = {
      region: region.unwrap(),
      rings: regionLoops(region.unwrap()).map((l) => loopRing(l)),
    }
  }
  const stayClear = (p: Vec2, q: Vec2): boolean => {
    if (stayDownLevel) {
      rootRings ??= regionLoops(roots).map((l) => loopRing(l))
      if (linkInside(port, roots, rootRings, p, q)) return true
    }
    return gap !== undefined && linkInside(port, gap.region, gap.rings, p, q)
  }
  /** The tool stands between the level being cut (`levelZ`) and the level above. */
  const onLevel = (): boolean => {
    const pos = b.position
    return (
      pos !== undefined &&
      levelTop !== undefined &&
      levelZ !== undefined &&
      pos[2] <= levelTop + 1e-9 &&
      pos[2] >= levelZ - 1e-9
    )
  }
  /** Straight up to the level above (its column was cut on the way down). */
  const liftToTop = () => {
    const pos = b.position!
    if (pos[2] < levelTop! - 1e-9) b.rapid([pos[0], pos[1], levelTop!], 'retract')
  }
  /**
   * `goTo(p)` for an entry at the current level, then a rapid down to `entryZ` if set. DF164: a
   * tool already standing at `p` on the level above (where the last level ended) stays there:
   * its column is clear down to it, and the entry continues from there. DF241: from within the
   * level, a feed link at the level above where the straight way lies in what it cleared.
   */
  const approach = (p: Vec2) => {
    const pos = b.position
    if (
      pos !== undefined &&
      levelTop !== undefined &&
      Math.abs(pos[2] - levelTop) <= 1e-9 &&
      Math.hypot(pos[0] - p[0], pos[1] - p[1]) <= 1e-9
    )
      return
    if (pos !== undefined && onLevel() && stayClear([pos[0], pos[1]], p)) {
      liftToTop()
      b.line(at(p, levelTop!), feed, 'link')
      return
    }
    goTo(p, true)
    if (entryZ !== undefined && b.position![2] > entryZ + 1e-9) b.rapid(at(p, entryZ), 'approach')
  }
  // DF220 A2: where and heading which way the last ring cut ended (a blended link leaves there)
  let ringEnd: Pose | undefined
  const cutRing = (ring: readonly Seg[], z: number, f = feed) => {
    for (const s of flat(ring, z)) b.seg(s, f, 'cut', materialLeft)
    const last = ring.at(-1)
    ringEnd = last === undefined ? undefined : { at: segPoint(last, 1), t: tangentEnd(last) }
  }
  /** The pose the tool left its last ring with, if it still stands there at level z. */
  const heading = (z: number): Pose | undefined => {
    const pos = b.position
    if (ringEnd === undefined || pos === undefined || Math.abs(pos[2] - z) > 1e-9) return undefined
    return Math.hypot(pos[0] - ringEnd.at[0], pos[1] - ringEnd.at[1]) <= 1e-9 ? ringEnd : undefined
  }

  // over the material earlier cuts left (DF61): no passes wholly in air
  const roughZ = cutLevels(op.onZ, floor, cutting.stepdown, input.material)
  const finishing = finishPieces.length > 0 && op.roughing !== true
  // DF164: the narrow slots' finishing loops
  const slotFinishes = slots.flatMap((sl) => (sl.finish === undefined ? [] : [sl]))
  const finishZ =
    finishing || slotFinishes.length > 0
      ? springLevels(cutLevels(op.onZ, floor, st.finishStepdown, input.material), st.springPass)
      : []
  const pass = passSteps(steps, roughZ.length + finishZ.length)

  // SE-d (DF932): per leaf, the way in from past the stock's edge (`fromEdge`), found once
  const edges = new Map<RingNode, EdgeEntry | undefined>()
  let edgeRoom: { region: Region; rings: Seg[][] } | undefined
  // SE-e (DF1066): open into the waste at a part frame: each root's pad (PF7's `openPad`) and the
  // room a straight from its line may run in (the region and the pad's slot, past the stock's edge)
  const wasteFrame =
    op.entryFrom !== undefined && !sameRect(op.entryFrom.frame, op.entryFrom.stock)
      ? op.entryFrom
      : undefined
  let rootOf: Map<RingNode, RingNode> | undefined
  let besideRoom: BesideRoom | undefined
  const pads = new Map<RingNode, WastePad | undefined>()
  const padOf = (root: RingNode): WastePad | undefined => {
    if (pads.has(root)) return pads.get(root)
    const got = openPad(
      port,
      { pieces: [root.piece] },
      {
        ...wasteFrame!,
        radius: R,
        allowance: a,
        climb: !cw,
        plunge: !allowed.includes('ramp'),
        held: op.held,
      },
    )
    const room =
      got === undefined
        ? undefined
        : padRegion(port, got.pad)
            .map((slot): WastePad['room'] | undefined =>
              edgeRoomOf(port, op.region, input.stock, R + a, slot),
            )
            .unwrapOr(undefined)
    const pad = got === undefined || room === undefined ? undefined : { entry: got.entry, room }
    pads.set(root, pad)
    return pad
  }
  const edgeOf = (n: RingNode): EdgeEntry | undefined => {
    const beside = op.beside?.cleared !== undefined && op.beside.cleared.pieces.length > 0
    if ((op.fromEdge !== true && !beside) || st.clearing === 'adaptive') return undefined
    if (edges.has(n)) return edges.get(n)
    let got: EdgeEntry | undefined
    if (wasteFrame !== undefined) {
      if (rootOf === undefined) {
        rootOf = new Map()
        for (const root of fullTree) for (const m of walkTree([root])) rootOf.set(m, root)
      }
      const root = rootOf.get(n)
      const pad = root === undefined ? undefined : padOf(root)
      // only where the pad lies past the stock's edge: a ramp in the waste is in the metal too,
      // and took longer than the leaf's own entry (SE-e notes)
      got =
        pad === undefined || !pad.entry.outside
          ? undefined
          : edgeEntry(port, pad.room, rings(n), input.stock, R, PAD_SHARE * tool.diameter + a)
    } else if (op.fromEdge === true) {
      edgeRoom ??= edgeRoomOf(port, op.region, input.stock, R + a)
      got = edgeEntry(port, edgeRoom, rings(n), input.stock, R, PAD_SHARE * tool.diameter + a)
    } else {
      besideRoom ??= besideRoomOf(port, op.region, op.beside!.cleared!, R + a)
      got = besideRoom === undefined ? undefined : clearedEntry(port, besideRoom, rings(n))
    }
    edges.set(n, got)
    return got
  }
  // SE-d, SE-e: the way back to a leaf's entry at the level above is cleared: at the machine's
  // X/Y maximum, as AC2's stay-down links (never slower than the cutting feed)
  const edgeLinkFeed =
    input.maxFeedRate === undefined
      ? feed
      : Math.max(feed, Math.min(input.maxFeedRate[0], input.maxFeedRate[1]))
  // TP1, DF1445 (docs/modes/plan-v0.1.md#a-bore-barely-wider-than-its-tool-tp1): a piece whose tool
  // centre has less than R/4 of room in every direction leaves the chips no way out: each of its
  // levels is entered from the retract plane
  const boxRoom = (box: Bounds2) => Math.max(box.max[0] - box.min[0], box.max[1] - box.min[1])
  const tight = (op.centres ?? wall).pieces.flatMap((p) => {
    const box = chainBounds(p.outer.elements)
    return box !== undefined && helixPlunges(tool.diameter + boxRoom(box), tool.diameter)
      ? [box]
      : []
  })
  const isTight = (n: RingNode): boolean => {
    if (tight.length === 0) return false
    const box = chainBounds(n.region.pieces.flatMap((p) => p.outer.elements))
    return (
      box !== undefined &&
      tight.some(
        (t) =>
          box.min[0] >= t.min[0] - TOOL_FIT_TOLERANCE &&
          box.min[1] >= t.min[1] - TOOL_FIT_TOLERANCE &&
          box.max[0] <= t.max[0] + TOOL_FIT_TOLERANCE &&
          box.max[1] <= t.max[1] + TOOL_FIT_TOLERANCE,
      )
    )
  }
  const liftOut = () => {
    const pos = b.position
    if (pos !== undefined && pos[2] < retract) b.rapid([pos[0], pos[1], retract], 'retract')
  }
  /** Enter a leaf at level z from `top`; returns the loop index and the started ring. */
  const enter = (n: RingNode, z: number, top: number): { loop: number; ring: Seg[] } => {
    const leaf = leaves.get(n)!
    const all = rings(n)
    // SE-d (DF932): from past the stock's edge, fed down in the air, along a straight at the level
    const edge = edgeOf(n)
    if (edge !== undefined) {
      // SE-d (DF932), SE-e (DF1066): fed down at `pad` (in the air past the stock's edge, or in
      // what an earlier cut cleared), then the straight at the level into the leaf's ring. From
      // the level above, the tool comes back to the pad at that level's height, by the leaf's
      // ring point and the straight (both cut there), at the link feed, not over the retract plane
      const pos = b.position
      const here: Vec2 | undefined = pos === undefined ? undefined : [pos[0], pos[1]]
      if (here !== undefined && stayDownLevel && onLevel() && stayClear(here, edge.to)) {
        liftToTop()
        b.line(at(edge.to, top), edgeLinkFeed, 'link')
        b.line(at(edge.pad, top), edgeLinkFeed, 'link')
      } else approach(edge.pad)
      b.line(at(edge.pad, z), cutting.plungeRate, 'plunge')
      b.line(at(edge.to, z), feed, 'cut')
      return { loop: edge.loop, ring: ringFrom(all[edge.loop]!, edge.index, edge.u) }
    }
    if (isTight(n)) liftOut()
    // DF241 stay-down: from inside the level (or the level above), up to the level above if
    // needed, then a ramp in one leg along a straight way to a point of the leaf's rings (the
    // nearest, else the next nearest of their segments' ends and middles) when that way is at
    // least D and the ramp length long and lies in what the level above cleared; the slot it
    // cuts at z lies in the roots, cut at this level anyway (no helix bore needed: the rings
    // cover the leaf, as after a ramp along its outer ring)
    const pos = b.position
    if (pos !== undefined && onLevel() && allowed.includes('ramp')) {
      const here: Vec2 = [pos[0], pos[1]]
      const targets: { loop: number; index: number; u: number; point: Vec2; d: number }[] = []
      for (const [loop, ring] of all.entries()) {
        const p = ringClosest(ring, here)
        if (p !== undefined) targets.push({ loop, index: p.index, u: p.u, point: p.point, d: 0 })
        for (const [index, sg] of ring.entries())
          for (const u of [0, 0.5]) targets.push({ loop, index, u, point: segPoint(sg, u), d: 0 })
      }
      for (const t of targets) t.d = Math.hypot(t.point[0] - here[0], t.point[1] - here[1])
      targets.sort((x, y) => x.d - y.d)
      let tried = 0
      for (const t of targets) {
        if (t.d < Math.max(tool.diameter, (top - z) / tan) - EPSILON) continue
        if (++tried > STAY_DOWN_TRIES) break
        const ramp = stayDownRamp(here, t.point, top, z, tan, tool.diameter)
        if (ramp === undefined || !stayClear(here, t.point)) continue
        liftToTop()
        for (const sg of ramp) b.seg(sg, feed, 'ramp')
        return { loop: t.loop, ring: ringFrom(all[t.loop]!, t.index, t.u) }
      }
    }
    if (leaf.helix !== undefined) {
      const { center: c, radius, angle, loop, from } = leaf.helix
      const start: Vec2 = [c[0] + radius * Math.cos(angle), c[1] + radius * Math.sin(angle)]
      const circle: Seg = {
        kind: 'arc',
        center: c,
        radius,
        start: angle,
        sweep: cw ? -2 * Math.PI : 2 * Math.PI,
      }
      const turns = helixTurns(top - z, radius, helixTan)
      const f = helixFeed(radius)
      approach(start)
      b.line(at(start, top), cutting.plungeRate, 'approach')
      for (const s of slope(Array<Seg>(turns).fill(circle), top, z)) b.seg(s, f, 'ramp')
      for (const s of flat([circle], z)) b.seg(s, f, 'cut') // flatten the helix floor
      const p = ringClosest(all[loop]!, from)!
      const ring = ringFrom(all[loop]!, p.index, p.u)
      b.line(at(ringStart(ring), z), feed, 'link')
      return { loop, ring }
    }
    // ramp along (or plunge onto) the leaf's outer ring (DF220 A5: the ramp along it rounded),
    // from its point nearest the tool
    const here = xy()
    const outer = all[0]!
    const rounded =
      allowed.includes('ramp') &&
      leaf.rampRing !== undefined &&
      segsLength(leaf.rampRing) >= tool.diameter - EPSILON
        ? leaf.rampRing
        : undefined
    const path = rounded ?? outer
    const p = here === undefined ? undefined : ringClosest(path, here)
    const ring = p === undefined ? path : ringFrom(path, p.index, p.u)
    const s0 = ringStart(ring)
    approach(s0)
    if (allowed.includes('ramp') && segsLength(ring) >= tool.diameter - EPSILON) {
      b.line(at(s0, top), cutting.plungeRate, 'approach')
      const { walked, lap } = walkRing(ring, (top - z) / tan)
      for (const s of slope(walked, top, z)) b.seg(s, feed, 'ramp', materialLeft)
      if (rounded === undefined) return { loop: 0, ring: lap }
      // over to the ring itself (it meets the rounded one between the corners) and its lap from
      // there: the straight move stays inside the ring (its nearest point to a point inside)
      const last = walked.at(-1)
      const end = last === undefined ? s0 : segPoint(last, 1)
      const q = ringClosest(outer, end)!
      b.line(at(q.point, z), feed, 'cut')
      return { loop: 0, ring: ringFrom(outer, q.index, q.u) }
    }
    b.line(at(s0, z), cutting.plungeRate, 'plunge')
    return { loop: 0, ring }
  }

  /** Cut a node's rings at z, the entered one first, then nearest-first with links. */
  const cutNode = (n: RingNode, z: number, first?: { loop: number; ring: Seg[] }) => {
    const all = rings(n)
    const todo = all.map((ring, loop) => ({ ring, loop }))
    // tool at the level: a straight feed link is possible
    let down = b.position !== undefined && Math.abs(b.position[2] - z) <= 1e-9
    if (first !== undefined) {
      todo.splice(
        todo.findIndex((t) => t.loop === first.loop),
        1,
      )
      cutRing(first.ring, z)
      down = true
    }
    while (todo.length > 0) {
      const here = xy()!
      const cands = todo
        .map((t, i) => ({ i, p: ringClosest(t.ring, here)! }))
        .sort((x, y) => x.p.distance - y.p.distance)
      const safe = down
        ? cands.find((c) => linkInside(port, n.region, all, here, c.p.point))
        : undefined
      const pick = safe ?? cands[0]!
      const t = todo.splice(pick.i, 1)[0]!
      let ring = ringFrom(t.ring, pick.p.index, pick.p.u)
      const s0 = ringStart(ring)
      if (safe !== undefined) {
        // DF220 A2: arc–line–arc inside the node's region where it fits, else straight
        const from = heading(z)
        const blend =
          from === undefined
            ? undefined
            : blendLink(from, ring, (segs) => pathInside(port, n.region, all, segs))
        if (blend === undefined) b.line(at(s0, z), feed, 'link')
        else {
          for (const s of flat(blend.link, z)) b.seg(s, feed, 'link')
          ring = blend.ring
        }
      } else {
        // blocked link (or first ring of the level): retract, rapid, plunge (T-I)
        approach(s0)
        b.line(at(s0, z), cutting.plungeRate, 'plunge')
      }
      cutRing(ring, z)
      down = true
    }
  }

  // AC2: stay-down links at the machine's XY maximum (ACQ4), never slower than the cutting feed
  const linkFeed =
    input.maxFeedRate === undefined
      ? feed
      : Math.max(feed, Math.min(input.maxFeedRate[0], input.maxFeedRate[1]))
  /**
   * AC2 stay-down link (docs/plans/proposal-adaptive-clearing.md#ac2-implementation-notes): fed
   * at `linkFeed` along `path` (from the tool's position) to `end` at level `z`, `LINK_LIFT` off
   * the floor where the link is long enough: rising no faster than the plunge rate, falling no
   * steeper than the ramp angle; a short link lifts less, a very short one stays on the floor.
   */
  const stayLink = (path: readonly Vec2[], z: number, end: Vec2) => {
    const pts: Vec2[] = [xy()!, ...path.slice(1, -1), end]
    const L = pathLength(pts)
    if (L <= 1e-9) return
    // horizontal mm per mm of rise and of fall
    const rise = Math.max(1, linkFeed / cutting.plungeRate) * 1.001
    const fall = tan > 0 ? 1.001 / tan : Infinity
    const h = Math.min(LINK_LIFT, L / (rise + fall))
    if (!(h > LINK_LIFT_MIN)) {
      for (const p of pts.slice(1)) b.line(at(p, z), linkFeed, 'link')
      return
    }
    const up = h * rise
    const down = L - h * fall
    const zAt = (s: number) =>
      s <= up ? z + (h * s) / up : s >= down ? z + (h * (L - s)) / (L - down) : z + h
    let s0 = 0
    for (let k = 1; k < pts.length; k++) {
      const p = pts[k - 1]!
      const q = pts[k]!
      const len = Math.hypot(q[0] - p[0], q[1] - p[1])
      for (const s of [up, down])
        if (s > s0 + 1e-9 && s < s0 + len - 1e-9) {
          const t = (s - s0) / len
          b.line([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, zAt(s)], linkFeed, 'link')
        }
      s0 += len
      b.line(at(q, k === pts.length - 1 ? z : zAt(s0)), linkFeed, 'link')
    }
  }

  /**
   * AC1: one level of an adaptive piece: the helix (as a leaf's), the passes and the boundary
   * loop. AC2: each reached by a stay-down link through what the level cleared, else over the
   * top; a level below the first enters from where the level above ended, by a stay-down link
   * through it to the helix (no lift).
   */
  const ad = cutting.adaptive
  const cutAdaptive = (
    a: { plan: AdaptivePlan; passes: Seg[][] },
    z: number,
    top: number,
    entry?: OpenEntry,
  ) => {
    // PF7: the entry its seed holds swept, before anything of the level (none: nothing to cut)
    if (entry !== undefined && (a.plan.cuts.length > 0 || a.plan.helix !== undefined))
      cutEntry(entry, z, top)
    if (a.plan.helix !== undefined) cutHelix(a.plan.helix, a.plan.toNextLevel, z, top)
    cutPlan(a, z, top)
  }
  /**
   * PF7: a level's entry from outside the stock (a plunge in the air at the line's end) or from
   * the waste (a ramp at the ramp angle along its line, back and forth, then once along it at the
   * level, so the slot's floor is flat: back from where the ramp ended to the start, a link over
   * that floor and on to the end, DF934; with the entry Plunge, a plunge and a cut along it). At
   * the slot feed when the pass is rated as adaptive (a ramp's slot is a full-width cut, as the
   * helix bore).
   */
  const cutEntry = (e: OpenEntry, z: number, top: number) => {
    const { a: from, b: to } = e
    const f = ad === undefined ? feed : ad.slotFeedRate
    if (e.outside) {
      approach(to)
      b.line(at(to, z), cutting.plungeRate, 'plunge')
      return
    }
    if (e.kind === 'plunge') {
      approach(from)
      b.line(at(from, z), cutting.plungeRate, 'plunge')
      b.line(at(to, z), f, 'cut')
      return
    }
    approach(from)
    if (b.position![2] > top + 1e-9) b.line(at(from, top), cutting.plungeRate, 'approach')
    const len = Math.hypot(to[0] - from[0], to[1] - from[1])
    const u: Vec2 = [(to[0] - from[0]) / len, (to[1] - from[1]) / len]
    const ramp = (top - z) / tan
    let walked = 0
    let pos = 0
    let forward = true
    while (walked < ramp - 1e-9) {
      const d = Math.min(ramp - walked, forward ? len - pos : pos)
      pos += forward ? d : -d
      walked += d
      const zz = top - (top - z) * (walked / ramp)
      b.line([from[0] + u[0] * pos, from[1] + u[1] * pos, zz], f, 'ramp')
      if (walked < ramp - 1e-9) forward = !forward
    }
    // the floor flattened back to the line's start, then (DF934) back over that cleared floor to
    // where the ramp ended as a stay-down link at the link feed, and on to its end
    const ended: Vec2 = [from[0] + u[0] * pos, from[1] + u[1] * pos]
    if (pos > 1e-9) {
      b.line(at(from, z), f, 'cut')
      stayLink([], z, ended)
    }
    if (len - pos > 1e-9) b.line(at(to, z), f, 'cut')
  }
  /** AC1: an adaptive piece's helix bore at level z from `top` (AC2: stay-down from above). */
  const cutHelix = (
    helix: NonNullable<AdaptivePlan['helix']>,
    toNext: AdaptivePlan['toNextLevel'],
    z: number,
    top: number,
  ) => {
    const { center: c, radius, angle } = helix
    const start: Vec2 = [c[0] + radius * Math.cos(angle), c[1] + radius * Math.sin(angle)]
    const circle: Seg = {
      kind: 'arc',
      center: c,
      radius,
      start: angle,
      sweep: cw ? -2 * Math.PI : 2 * Math.PI,
    }
    const turns = helixTurns(top - z, radius, helixTan)
    // AC3: the helix bore is a slot: at the slot feed when the pass is rated as adaptive
    const f =
      ad === undefined
        ? helixFeed(radius)
        : insideArcFeed(
            ad.slotFeedRate,
            cutting.plungeRate,
            2 * radius + tool.diameter,
            tool.diameter,
          )
    const pos0 = b.position
    if (
      adaptiveDown &&
      pos0 !== undefined &&
      toNext !== undefined &&
      Math.abs(pos0[2] - top) <= 1e-9 &&
      Math.hypot(pos0[0] - toNext[0]![0], pos0[1] - toNext[0]![1]) <= 1e-6
    )
      stayLink(toNext, top, start)
    else {
      approach(start)
      if (b.position![2] > top + 1e-9) b.line(at(start, top), cutting.plungeRate, 'approach')
    }
    for (const s of slope(Array<Seg>(turns).fill(circle), top, z)) b.seg(s, f, 'ramp')
    for (const s of flat([circle], z)) b.seg(s, f, 'cut')
  }
  /** AC1: an adaptive piece's passes and boundary loop at level z (SM-8: a seeded one's too). */
  const cutPlan = (a: { plan: AdaptivePlan; passes: Seg[][] }, z: number, top: number) => {
    let k = 0
    let free = false
    for (const cut of a.plan.cuts) {
      const segs = cut.kind === 'pass' ? a.passes[k++]! : cut.ring
      // AC3: each move's feed from its measured engagement (rated at the limit); AC6: recorded
      // on the moves either way (the drawing's engagement overlay, the pass's summary)
      const measured = cut.kind === 'pass' ? passSegDegrees(cut.points, cut.deg, segs) : cut.segDeg
      const degs = ad === undefined ? undefined : measured
      const moveFeed = (j: number): number => {
        if (degs === undefined) return feed
        const kf = engagementFeedFactor(degs[j] ?? 0, a.plan.probeLimitDeg)
        return Math.min(feed * kf, Math.max(feed, ad?.maxFeed ?? Infinity))
      }
      if (segs.length === 0) continue
      const s0 = segPoint(segs[0]!, 0)
      const pos = b.position
      if (cut.link.kind === 'stay' && pos !== undefined && Math.abs(pos[2] - z) <= 1e-9)
        stayLink(cut.link.path, z, s0)
      else {
        // a pass that ends touching material lifts to the level's top at the plunge rate
        if (pos !== undefined && !free && pos[2] < top - 1e-9)
          b.line([pos[0], pos[1], top], cutting.plungeRate, 'link')
        approach(s0)
        b.line(at(s0, z), cutting.plungeRate, 'plunge')
      }
      // AC4: a pass whose feed comes from its measured engagement keeps it on concave arcs too
      // (the raster's angle already holds the arc's larger engagement); not slowed again by A3
      // AC4b: a both-ways return has the material on its other side
      const side =
        cut.kind === 'pass' && degs !== undefined
          ? undefined
          : cut.kind === 'pass' && cut.conventional === true
            ? !materialLeft
            : materialLeft
      b.engagementLimit(a.plan.probeLimitDeg)
      flat(segs, z).forEach((s, j) => b.seg(s, moveFeed(j), 'cut', side, measured[j]))
      free = cut.free
      ringEnd = undefined
    }
  }

  // the node nearest the tool, ties to the earlier one; nodes whose box is farther than the best
  // distance found are not measured (patterns P1: hundreds of cells, S8 finding 6)
  const boxes = new Map<RingNode, Bounds2 | undefined>()
  const boxOf = (n: RingNode) => {
    if (!boxes.has(n)) boxes.set(n, chainBounds(n.region.pieces.flatMap((p) => p.outer.elements)))
    return boxes.get(n)
  }
  const nearestFirst = (nodes: readonly RingNode[]): RingNode | undefined => {
    const here = xy()
    if (here === undefined) return nodes[0]
    const i = nearestIndex(
      nodes.length,
      (k) => boxDistance(boxOf(nodes[k]!), here),
      (k) => regionDistance(port, nodes[k]!.region, here),
    )
    return i < 0 ? undefined : nodes[i]
  }

  /** Post-order: children nearest-first (each from its innermost ring out), then the node. */
  const visit = (n: RingNode, z: number, top: number) => {
    if (n.children.length === 0) {
      cutNode(n, z, enter(n, z, top))
      return
    }
    const left = [...n.children]
    while (left.length > 0) {
      const c = nearestFirst(left)!
      left.splice(left.indexOf(c), 1)
      visit(c, z, top)
    }
    cutNode(n, z)
  }

  // DF122 R3: the kept rings clipped to the rest, cut per rest component from the inside out
  let clipped: RestItems | undefined
  if (restInsideRegion !== undefined && restInsideRegion.pieces.length > 0) {
    const got = restItems(port, tree, fullTree, roots, restInsideRegion, rings, R, steps)
    if (got.isErr()) return Err(got.unwrapErr())
    clipped = got.unwrap()
  }

  // an air point of a node whose inner rings the roughing made unnecessary (on first use)
  const airPoints = new Map<RingNode, Vec2 | undefined>()
  const airOf = (n: RingNode): Vec2 | undefined => {
    if (!airPoints.has(n)) {
      let p: Vec2 | undefined
      if (clipped !== undefined && clipped.hadChildren(n)) {
        const deep = deepestPoint(port, n.region, step)
        if (deep.isErr() && isRegion2dTrap(deep.unwrapErr())) trap ??= deep.unwrapErr()
        if (deep.isOk() && port.contains(clipped.area.region, deep.unwrap().point))
          p = deep.unwrap().point
      }
      airPoints.set(n, p)
    }
    return airPoints.get(n)
  }

  /** One rest level: each component's items innermost first, linked through air or cut rings. */
  const cutRestLevel = (ri: RestItems, z: number, top: number): AppResult<void> => {
    const left = ri.components.map((c) => [...c])
    let done = 0
    let down = false
    while (left.some((c) => c.length > 0)) {
      const here = xy()
      // the component whose first (innermost) item starts nearest
      let ci = -1
      let best = Infinity
      for (const [k, c] of left.entries()) {
        if (c.length === 0) continue
        const d = here === undefined ? 0 : itemDistance(c[0]!, here)
        if (d < best) {
          best = d
          ci = k
        }
      }
      const comp = left[ci]!
      while (comp.length > 0) {
        if (++done % PIECES_PER_STEP === 0) {
          const g = steps.step()
          if (g.isErr()) return Err(g.unwrapErr())
        }
        // innermost offset first, nearest first within it
        const pos = xy()
        const o = comp[0]!.node.offset
        let k = 0
        if (pos !== undefined)
          for (let i = 1; i < comp.length && comp[i]!.node.offset === o; i++)
            if (itemDistance(comp[i]!, pos) < itemDistance(comp[k]!, pos)) k = i
        const item = comp.splice(k, 1)[0]!
        const cut = [ri.componentAreas[item.component]!, ri.levelArea(item.node.offset)]
        const clear = (p: Vec2) =>
          down && pos !== undefined && restLinkClear(port, ri.area, cut, pos, p)
        if (item.run !== undefined) {
          // a run starts where the ring leaves the roughed area: a link or a plunge into air
          const s0 = ringStart(item.run.segs)
          if (clear(s0)) b.line(at(s0, z), feed, 'link')
          else {
            approach(s0)
            b.line(at(s0, z), cutting.plungeRate, 'plunge')
          }
          cutRing(item.run.segs, z)
          down = true
          continue
        }
        const ring = item.ring!
        const p = pos === undefined ? undefined : ringClosest(ring, pos)
        const from = p === undefined ? ring : ringFrom(ring, p.index, p.u)
        const s0 = ringStart(from)
        if (p !== undefined && clear(s0)) {
          b.line(at(s0, z), feed, 'link')
          cutRing(from, z)
        } else if (item.leaf) {
          // a leaf the roughing never touched: the pocket's own entry (helix, ramp or plunge),
          // then its other rings linked as without roughing
          for (let i = comp.length - 1; i >= 0; i--)
            if (comp[i]!.node === item.node) comp.splice(i, 1)
          cutNode(item.node, z, enter(item.node, z, top))
        } else {
          // the roughing cleared its inside: plunge there in air and feed onto the ring
          const air = airOf(item.node)
          const q = air === undefined ? undefined : ringClosest(ring, air)
          if (air !== undefined && q !== undefined) {
            approach(air)
            b.line(at(air, z), cutting.plungeRate, 'plunge')
            const r = ringFrom(ring, q.index, q.u)
            b.line(at(ringStart(r), z), feed, 'leadIn')
            cutRing(r, z)
          } else {
            approach(s0)
            b.line(at(s0, z), cutting.plungeRate, 'plunge')
            cutRing(from, z)
          }
        }
        down = true
      }
    }
    return Ok(undefined)
  }

  /**
   * H1 slot rule: each slot once at level z along its centre line, from the end nearest the
   * tool. Entered by a rapid down to `SLOT_CLEARANCE` over the level above (the slot is cleared
   * there), then at an open end straight down at the plunge rate (the tool centre is past the
   * stock edge), at a closed end by a ramp along the centre line (back and forth when short).
   * DF164: a slot starting where the tool stands (the last level ended there) is entered from
   * there, with no lift.
   */
  const cutSlots = (z: number, top: number): AppResult<void> => {
    const left = [...slots]
    let done = 0
    while (left.length > 0) {
      if (++done % PIECES_PER_STEP === 0) {
        const g = steps.step()
        if (g.isErr()) return Err(g.unwrapErr())
      }
      const here = xy()
      const d = (p: Vec2) => (here === undefined ? 0 : Math.hypot(p[0] - here[0], p[1] - here[1]))
      let pick = 0
      let fromA = true
      let best = Infinity
      for (const [i, sl] of left.entries())
        for (const [isA, p] of [
          [true, sl.a],
          [false, sl.b],
        ] as const)
          if (d(p) < best - 1e-9) {
            best = d(p)
            pick = i
            fromA = isA
          }
      const sl = left.splice(pick, 1)[0]!
      const [from, to, open] = fromA ? [sl.a, sl.b, sl.openA] : [sl.b, sl.a, sl.openB]
      const slotLen = Math.hypot(sl.b[0] - sl.a[0], sl.b[1] - sl.a[1])
      if (!sl.openA && !sl.openB && helixPlunges(tool.diameter + slotLen, tool.diameter)) liftOut()
      if (here === undefined || best > 1e-9) goTo(from)
      const above = Math.min(retract, top + SLOT_CLEARANCE)
      const pz = b.position![2]
      if (pz > above + 1e-9) b.rapid(at(from, above), 'approach')
      if (open || !allowed.includes('ramp') || slotLen < tool.diameter - EPSILON || top - z <= 0)
        b.line(at(from, z), cutting.plungeRate, 'plunge')
      else {
        if (b.position![2] > top + 1e-9) b.line(at(from, top), cutting.plungeRate, 'approach')
        // ramp along the centre line at rampAngle, turning at the ends, then back to the start
        const ramp = (top - z) / tan
        const u: Vec2 = [(to[0] - from[0]) / slotLen, (to[1] - from[1]) / slotLen]
        let walked = 0
        let pos = 0
        let forward = true
        while (walked < ramp - 1e-9) {
          const step = Math.min(ramp - walked, forward ? slotLen - pos : pos)
          pos += forward ? step : -step
          walked += step
          const zz = top - (top - z) * (walked / ramp)
          b.line([from[0] + u[0] * pos, from[1] + u[1] * pos, zz], feed, 'ramp')
          if (walked < ramp - 1e-9) forward = !forward
        }
        if (pos > 1e-9) b.line(at(from, z), feed, 'cut')
      }
      b.line(at(to, z), feed, 'cut')
    }
    return Ok(undefined)
  }

  let top = cutTop(op.onZ, floor, input.material)
  // DF122: below the roughing's floor (its floor margin) the roughing cleared nothing
  const rest = op.restAfter
  const levelTree = (z: number): readonly RingNode[] =>
    rest === undefined || seededPlans !== undefined || z >= op.onZ - rest.floorDepth - 1e-9
      ? tree
      : fullTree
  // DF136 low entries: the paths of the first level cut, the same at every level after it while
  // the tree and the clipping stay the same (they change once, below the roughing's floor)
  let firstMode: string | undefined
  // PW13 (docs/plans/proposal-plan-workbench.md#implementation-pw13): by region, each root (a
  // separate region) down to its floor before the next, nearest first, its levels as a pocket of
  // its own (the first from the retract plane, the rest low); only where every level cuts the
  // whole tree (no rest, no clipping, no slots, no seeded plans). Else level by level (`group`
  // undefined: every root at each level).
  const byRegion =
    st.order === 'region' &&
    rest === undefined &&
    clipped === undefined &&
    slots.length === 0 &&
    seededPlans === undefined &&
    tree.length > 1
  const remaining = byRegion ? [...tree] : undefined
  const top0 = top
  for (;;) {
    const group = remaining === undefined ? undefined : nearestFirst(remaining)
    if (group !== undefined) {
      remaining!.splice(remaining!.indexOf(group), 1)
      top = top0
      firstMode = undefined
    }
    // DF108: rest machining may leave no ring to cut (the roughing cleared every node)
    for (const [k, z] of roughZ.entries()) {
      const whole = levelTree(z)
      const nodes = group === undefined ? whole : [group]
      if (nodes.length === 0 && slots.length === 0) continue
      const mode = whole !== tree ? 'full' : clipped !== undefined ? 'clipped' : 'tree'
      const same = firstMode === mode
      firstMode ??= mode
      // DF246: over a recut's as-cut air (`airDown`) the first level's entries rapid down too
      const air = same || (k === 0 && input.material?.airDown === true)
      entryZ = air && top + SLOT_CLEARANCE < retract ? top + SLOT_CLEARANCE : undefined
      const lz = top + heights.retractHeight + tool.cornerRadius
      linkZ = same && rest === undefined && lz < retract - 1e-9 ? lz : undefined
      // an adaptive piece's own stay-down between levels (AC2) replaces DF241's for the whole pocket
      stayDownLevel =
        same &&
        rest === undefined &&
        clipped === undefined &&
        whole === tree &&
        adaptive.size === 0 &&
        openEntries === undefined
      adaptiveDown = same && rest === undefined && clipped === undefined && whole === tree
      if (whole === tree) leaves = treeLeaves.unwrap()
      else {
        if (fullLeaves === undefined) {
          const got = leafMap(fullTree)
          if (got.isErr()) return Err(got.unwrapErr())
          fullLeaves = got.unwrap()
        }
        leaves = fullLeaves
      }
      const s = pass(k)
      if (s.isErr()) return Err(s.unwrapErr())
      b.pass(st.floorPass === true ? 'floor' : 'rough')
      levelTop = top
      levelZ = z
      if (clipped !== undefined && whole === tree && nodes.length > 0) {
        if (clipped.components.length === 0) {
          if (slots.length === 0) continue
        } else {
          if (fullLeaves === undefined) {
            const got = leafMap(fullTree)
            if (got.isErr()) return Err(got.unwrapErr())
            fullLeaves = got.unwrap()
          }
          leaves = fullLeaves
          const r = cutRestLevel(clipped, z, top)
          if (r.isErr()) return Err(r.unwrapErr())
        }
      } else {
        const left = [...nodes]
        let visited = 0
        while (left.length > 0) {
          // an abort point per group of pieces within a level (patterns P1: a level of 2 000 cells)
          if (++visited % PIECES_PER_STEP === 0) {
            const g = steps.step()
            if (g.isErr()) return Err(g.unwrapErr())
          }
          const r = nearestFirst(left)!
          left.splice(left.indexOf(r), 1)
          const a = (seededPlans?.[k] ?? adaptive).get(r)
          if (a !== undefined) cutAdaptive(a, z, top, openEntries?.get(r))
          else visit(r, z, top)
        }
      }
      // H1: the slots of this level, nearest end first (zigzag across the block)
      if (slots.length > 0) {
        const r = cutSlots(z, top)
        if (r.isErr()) return Err(r.unwrapErr())
      }
      // DF164: no lift at the level's end; the next level's entry (or the finishing) lifts only
      // when it starts elsewhere, by a low link where the levels above cleared the way
      top = z
    }
    if (remaining === undefined || remaining.length === 0) break
  }
  entryZ = undefined
  linkZ = undefined
  levelTop = undefined
  levelZ = undefined
  stayDownLevel = false

  // DF74: the finishing feed keeps the chip load at the allowance's radial engagement
  const finishFeed = cutting.finishFeedRate ?? feed
  // PW13: the walls pass's own direction (absent: the clearing's) and lead options
  const fcw = st.finishDirection === undefined ? cw : st.finishDirection === 'conventional'
  const finishLeft = fcw
  const leads = leadOptions(st, R, a)
  if (finishing) {
    b.pass('finish')
    const finishRegion: Region = { pieces: finishPieces }
    const loops = regionLoops(finishRegion)
      .map((l) => loopRing(l, fcw))
      .filter((r) => r.length > 0)
    // DF280 slice 3: every ring of the walls (the low links between partial runs stay inside)
    let finishRings: Seg[][] | undefined
    const ringBoxes = new Map<readonly Seg[], Bounds2>()
    const ringBoxOf = (r: readonly Seg[]) => {
      let bx = ringBoxes.get(r)
      if (bx === undefined) ringBoxes.set(r, (bx = segsBounds(r)!))
      return bx
    }
    // DF241: the roughing's loops with their boxes; a ring's gap looks only at those near it
    const rootLoops = regionLoops(roots).map((l) => ({ l, box: chainBounds(l.elements) }))
    const reach = 2 * R + a
    const gapNear = (box: Bounds2) => {
      const near = rootLoops
        .filter(
          (x) =>
            x.box !== undefined &&
            x.box.min[0] <= box.max[0] + reach &&
            x.box.max[0] >= box.min[0] - reach &&
            x.box.min[1] <= box.max[1] + reach &&
            x.box.max[1] >= box.min[1] - reach,
        )
        .map((x) => x.l)
      return (p: Vec2) =>
        near.length === 0 ? a : Math.min(reach, port.distance(near, p)?.distance ?? reach)
    }
    let finished = 0
    while (loops.length > 0) {
      if (++finished % PIECES_PER_STEP === 0) {
        const g = steps.step()
        if (g.isErr()) return Err(g.unwrapErr())
      }
      // DF122: after a roughing that left no rest the finishing pass is the first cut
      const here = xy()
      const bi = Math.max(
        0,
        here === undefined
          ? 0
          : nearestIndex(
              loops.length,
              (i) => boxDistance(ringBoxOf(loops[i]!), here),
              (i) => ringClosest(loops[i]!, here)!.distance,
            ),
      )
      const ring0 = loops.splice(bi, 1)[0]!
      const lead = finishLead(port, ring0, wall, roots, R, a, fcw, leads.radius, leads.straight)
      // DF241: slower where the ring's engagement rises above the wall's (inside corners, the
      // corner material the rounded last roughing ring leaves), keeping the wall's chip; the gap
      // to the roughing's tool-centre region from its loops near the ring
      const pieces = engagedPieces(lead.ring, {
        radius: R,
        allowance: a,
        gap: gapNear(ringBoxOf(lead.ring)),
        materialLeft: finishLeft,
      })
      // DF280 slice 2: only the runs of the ring whose tool reaches material left before the
      // operation; each run from its start, no leads (a whole ring keeps its own). Slice 3: the
      // runs clipped to the material (from the last tool position short of it, in air, to the
      // first one past it), short gaps between runs cut through when that feeds less air than
      // the plunge it saves, the entries from just above the material (`finishKeepTop`)
      const keep = op.finishKeep
      if (keep !== undefined) {
        const lowZ =
          op.finishKeepTop === undefined
            ? retract
            : // above every finishing level too (the truth's top may lie below the first)
              Math.min(
                retract,
                Math.max(op.finishKeepTop, finishZ[0] ?? -Infinity) +
                  SLOT_CLEARANCE +
                  tool.cornerRadius,
              )
        const meanZ = finishZ.reduce((t, z) => t + z, 0) / Math.max(1, finishZ.length)
        const runs = keptRuns(port, keep, pieces, Math.max(0, lowZ - meanZ))
        if (runs.length === 0) continue
        if (runs.length > 1 || runs[0]!.whole !== true) {
          finishRings ??= regionLoops(finishRegion).map((l) => loopRing(l))
          for (const { pieces: run } of runs) {
            const start = segPoint(run[0]!.seg, 0)
            for (const [k, z] of finishZ.entries()) {
              const s = pass(roughZ.length + k)
              if (s.isErr()) return Err(s.unwrapErr())
              const pos = b.position
              if (
                pos !== undefined &&
                lowZ < retract &&
                pos[2] <= lowZ + 1e-9 &&
                linkInside(port, finishRegion, finishRings, [pos[0], pos[1]], start)
              ) {
                // over the runs' material, inside the walls' tool-centre region
                if (pos[2] < lowZ) b.rapid([pos[0], pos[1], lowZ], 'retract')
                b.rapid(at(start, lowZ), 'traverse')
              } else {
                goTo(start)
                if (lowZ < retract) b.rapid(at(start, lowZ), 'approach')
              }
              b.line(at(start, z), cutting.plungeRate, 'plunge')
              for (const p of run) {
                const f = pieceFeed(p, finishFeed, cutting.plungeRate, tool.diameter, finishLeft)
                for (const sg of flat([p.seg], z)) b.seg(sg, f, 'cut')
              }
              const end = b.position!
              b.rapid([end[0], end[1], lowZ], 'retract')
            }
          }
          continue
        }
      }
      goTo(lead.start)
      // DF136: a lead start in the roots is cleared down to the floor by every roughing level
      // (its disc lies in their sweep; + the corner radius for a bull nose's scallops)
      const low = finishZ[0]! + SLOT_CLEARANCE + tool.cornerRadius
      if (rest === undefined && low < retract - 1e-9 && port.contains(roots, lead.start))
        b.rapid(at(lead.start, low), 'approach')
      for (const [k, z] of finishZ.entries()) {
        const s = pass(roughZ.length + k)
        if (s.isErr()) return Err(s.unwrapErr())
        b.line(at(lead.start, z), cutting.plungeRate, 'plunge')
        for (const sg of flat(lead.leadIn, z)) b.seg(sg, finishFeed, 'leadIn', finishLeft)
        for (const p of pieces) {
          const f = pieceFeed(p, finishFeed, cutting.plungeRate, tool.diameter, finishLeft)
          for (const sg of flat([p.seg], z)) b.seg(sg, f, 'cut')
        }
        for (const sg of flat(lead.leadOut, z)) b.seg(sg, finishFeed, 'leadOut', finishLeft)
        if (k < finishZ.length - 1) b.line(at(lead.start, z), finishFeed, 'link')
      }
      const pos = b.position!
      b.rapid([pos[0], pos[1], retract], 'retract')
    }
  }
  if (slotFinishes.length > 0 && finishZ.length > 0) {
    // DF164: each narrow slot's loop along both walls, from the end nearest the tool
    if (!finishing) b.pass('finish')
    const left = [...slotFinishes]
    let finished = 0
    while (left.length > 0) {
      if (++finished % PIECES_PER_STEP === 0) {
        const g = steps.step()
        if (g.isErr()) return Err(g.unwrapErr())
      }
      const here = xy()
      const d = (p: Vec2) => (here === undefined ? 0 : Math.hypot(p[0] - here[0], p[1] - here[1]))
      let pick = 0
      let fromA = true
      let best = Infinity
      for (const [i, sl] of left.entries())
        for (const [isA, p] of [
          [true, sl.a],
          [false, sl.b],
        ] as const)
          if (d(p) < best - 1e-9) {
            best = d(p)
            pick = i
            fromA = isA
          }
      const sl = left.splice(pick, 1)[0]!
      const loop = slotFinishLoop(sl, sl.finish!, fromA, fcw)
      goTo(loop.start)
      // the centre line's column is cleared down to the floor by every roughing level
      const low = finishZ[0]! + SLOT_CLEARANCE + tool.cornerRadius
      if (rest === undefined && low < retract - 1e-9) b.rapid(at(loop.start, low), 'approach')
      const last = loop.segs.length - 1
      for (const [k, z] of finishZ.entries()) {
        const s = pass(roughZ.length + k)
        if (s.isErr()) return Err(s.unwrapErr())
        b.line(at(loop.start, z), cutting.plungeRate, 'plunge')
        // out from the centre line to the wall, the loop, back to the centre line
        for (const [i, sg] of flat(loop.segs, z).entries())
          b.seg(sg, finishFeed, i === 0 ? 'leadIn' : i === last ? 'leadOut' : 'cut', finishLeft)
      }
      const pos = b.position!
      b.rapid([pos[0], pos[1], retract], 'retract')
    }
  }
  if (trap !== undefined) return Err(trap)
  const end = b.position
  if (end !== undefined) b.rapid([end[0], end[1], heights.clearanceHeight], 'retract')
  const tp = toolpath(input, [...before, ...b.build()])
  return Ok(fallbacks.length > 0 ? { ...tp, adaptiveFallbacks: fallbacks } : tp)
}

/**
 * DF1071: the radii (shares of D) of the disc an adaptive piece's part must hold everywhere when
 * its boundary loop fails (`openedPiece`), tried in order: the passes' minimum cutting radius
 * (ACQ6), then larger ones. A corner relief's lobe is narrower and falls back alone. DF1322: in
 * reliefs of 1.2–1.3 R the loop round the smallest opening still reads up to 118°, or that opening
 * cuts nothing off; the next leaves lobes small enough for a quick entry, the last always did.
 * Doc: docs/plans/proposal-adaptive-clearing.md#reliefs-larger-than-the-tool-df1322
 */
export const ADAPTIVE_OPENINGS = [MIN_CUTTING_RADIUS, 0.15, 0.25] as const

/**
 * DF1322: the first opening (`ADAPTIVE_OPENINGS`) of a piece whose main parts adaptive cuts, as
 * `plan` measures them (their loops' readings, not the sharpest corner: an opening's tips are arcs
 * of just its radius). A relief's lobe the opening cut off and that is too narrow itself goes to
 * the rest. Undefined: none, the piece falls back whole.
 */
function splitPiece<P extends { readonly failed: ReadonlyMap<RingNode, AdaptiveFallback> }>(
  open: (share: number) => AppResult<Opened | undefined>,
  plan: (main: readonly RingNode[]) => AppResult<P>,
): AppResult<(Opened & { readonly planned: P }) | undefined> {
  for (const share of ADAPTIVE_OPENINGS) {
    const opened = open(share)
    if (opened.isErr()) return Err(opened.unwrapErr())
    const o = opened.unwrap()
    if (o === undefined) continue
    const got = plan(o.main)
    if (got.isErr()) return Err(got.unwrapErr())
    const planned = got.unwrap()
    const { failed } = planned
    if (failed.size === o.main.length || [...failed.values()].some((r) => r !== 'narrow')) continue
    return Ok({
      main: o.main.filter((n) => !failed.has(n)),
      rest: [...o.rest, ...[...failed.keys()].map((n) => n.piece)],
      planned,
    })
  }
  return Ok(undefined)
}

/** DF1071: a root piece split into what adaptive may cut and the rest (`openedPiece`). */
interface Opened {
  readonly main: readonly RingNode[]
  readonly rest: readonly RegionPiece[]
}

/**
 * DF1071: a root piece `n` split into its opening by `rho` (the points of discs of radius `rho`
 * that fit in it, `offset` by `rho` then by −`rho`: its spikes and slivers cut off, its convex
 * corners rounded to `rho`), the
 * pieces adaptive may cut (`main`), and the rest of it (`rest`), cut by offset rings. Undefined
 * when nothing is cut off or nothing is left.
 * Doc: docs/plans/proposal-adaptive-clearing.md#per-piece-fallback-df1070-df1071
 */
export function openedPiece(
  port: Region2dPort,
  n: RingNode,
  rho: number,
): AppResult<Opened | undefined> {
  const opened = port
    .offset(n.region, rho)
    .andThen((r) => (r.pieces.length === 0 ? Ok(r) : port.offset(r, -rho)))
    .andThen((r) => (r.pieces.length === 0 ? Ok(r) : port.intersect(r, n.region)))
  if (opened.isErr()) return Err(opened.unwrapErr())
  const main = opened.unwrap()
  if (main.pieces.length === 0) return Ok(undefined)
  // along the edge both share they differ by the library's rounding: a film there joined to a real
  // corner is a ribbon round the pocket no ring offset can take (0.04 µm wide, 100 mm long)
  const restR = port
    .offset(main, -OPENING_FILM)
    .orElse((e) => (isRegion2dTrap(e) ? Err(e) : Ok(main)))
    .andThen((covered) => port.difference(n.region, covered))
  if (restR.isErr()) return Err(restR.unwrapErr())
  const rest = restR.unwrap().pieces.filter((p) => areaOf(p) > OPENING_DEBRIS)
  if (rest.length === 0) return Ok(undefined)
  return Ok({
    main: main.pieces.map((piece) => ({
      piece,
      region: { pieces: [piece] },
      offset: n.offset,
      children: [],
    })),
    rest,
  })
}

/** DF1071: a rest piece of an opening smaller than this (mm²) is the 2D library's debris. */
const OPENING_DEBRIS = 1e-6
/** What an opening leaves nearer to it than this (mm) is no rest: far below any tolerance. */
const OPENING_FILM = 1e-3
const areaOf = (p: RegionPiece): number => regionArea({ pieces: [p] })

/**
 * A narrow slot's finishing loop (DF164) from its end `a` (`fromA`) or `b`: a straight lead from
 * the centre line out to the wall line, the loop round the slot's tool-centre region (counter-
 * clockwise for climb, clockwise for conventional: the walls are inside walls), and back to the
 * centre line. A closed round end turns on an arc about the point `offset` inside the line's end.
 */
export function slotFinishLoop(
  sl: SlotPass,
  f: SlotFinish,
  fromA: boolean,
  cw: boolean,
): { start: Vec2; segs: Seg[] } {
  const [p, q] = fromA ? [sl.a, sl.b] : [sl.b, sl.a]
  const [roundP, roundQ] = fromA ? [f.roundA, f.roundB] : [f.roundB, f.roundA]
  const L = Math.hypot(q[0] - p[0], q[1] - p[1])
  const u: Vec2 = [(q[0] - p[0]) / L, (q[1] - p[1]) / L]
  const h = f.offset
  const cp: Vec2 = roundP ? [p[0] + u[0] * h, p[1] + u[1] * h] : p
  const cq: Vec2 = roundQ ? [q[0] - u[0] * h, q[1] - u[1] * h] : q
  // the first wall line: right of the travel for climb (the slot's inside on the left)
  const sgn = cw ? 1 : -1
  const n: Vec2 = [-u[1] * sgn, u[0] * sgn]
  const off = (c: Vec2, k: number): Vec2 => [c[0] + n[0] * h * k, c[1] + n[1] * h * k]
  const ln = (from: Vec2, to: Vec2): Seg => ({ kind: 'line', from, to })
  const turn = (c: Vec2, round: boolean, k: number): Seg =>
    round
      ? {
          kind: 'arc',
          center: c,
          radius: h,
          start: Math.atan2(n[1] * k, n[0] * k),
          sweep: cw ? -Math.PI : Math.PI,
        }
      : ln(off(c, k), off(c, -k))
  return {
    start: cp,
    segs: [
      ln(cp, off(cp, 1)),
      ln(off(cp, 1), off(cq, 1)),
      turn(cq, roundQ, 1),
      ln(off(cq, -1), off(cp, -1)),
      turn(cp, roundP, -1),
      ln(off(cp, 1), cp),
    ],
  }
}

/**
 * How far (× the finishing allowance) a wall tool position may lie from the roughing roots before
 * it is roughed at the wall (DF144). 4: the tip of a corner of 29° or more stays within reach (it
 * lies a / sin(θ/2) from the shrunk corner), a neck or arm narrower than 2a does not.
 * Doc: docs/modes/plan-v0.3.md#narrow-parts-roughed-at-the-wall-df144
 */
export const NARROW_REACH = 4

/**
 * `NARROW_REACH` × the allowance, at most the flat radius (DF144): the roughing tools on either
 * side of the gap (the roots and the parts roughed at the wall) then meet over it.
 */
export function narrowReach(allowance: number, flatRadius: number): number {
  return Math.min(NARROW_REACH * allowance, flatRadius)
}

/**
 * The parts of a wall piece (tool-centre region) farther than `reach` from its pieces shrunk by
 * the allowance (`shrunk`): the narrow necks and arms the roughing would never visit (DF144).
 * Parts whose box diagonal is at most `minLength` (the allowance: offset slivers, the very tip
 * of a corner sharper than 29°) are left to the finishing ring, which cuts them at most
 * `reach` + `minLength` past the roughing.
 */
export function narrowLeft(
  port: Region2dPort,
  piece: RegionPiece,
  shrunk: readonly RegionPiece[],
  reach: number,
  minLength: number,
): AppResult<RegionPiece[]> {
  return port
    .offset({ pieces: [...shrunk] }, -reach)
    .andThen((near) => port.difference({ pieces: [piece] }, near))
    .map((left) =>
      left.pieces.filter((p) => {
        const b = chainBounds(p.outer.elements)
        return b !== undefined && Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1]) > minLength
      }),
    )
}

/**
 * The tool-centre positions (radius `R`) whose disc lies wholly in what a roughing pocket of
 * `region` cleared (DF108): the region shrunk by the roughing tool's radius + allowance (its
 * tool-centre region, as `generateRegionPocket` roughs it) grown back by its flat radius, then
 * shrunk by `R` − `REST_TOLERANCE` (DF122 R3; DF108 kept 0.01 mm more instead). Pieces the roughing tool does not fit add nothing.
 */
export function restInside(
  port: Region2dPort,
  region: Region,
  rough: RestAfter,
  R: number,
): AppResult<Region> {
  return roughCleared(port, region, rough).andThen((cleared) =>
    cleared.pieces.length === 0 ? Ok(cleared) : port.offset(cleared, R - REST_TOLERANCE),
  )
}

/**
 * What a roughing pocket of `region` cleared at its floor (DF108, DF122): the region shrunk by
 * the roughing tool's radius + wall margin (its tool-centre region) grown back by its flat
 * radius; a `ClearedRest`'s own region (DF246 follow-up). Shared by `restInside` and the Plan
 * viewport's rest shading (rest-shading.ts).
 */
export function roughCleared(
  port: Region2dPort,
  region: Region,
  rough: RestAfter,
): AppResult<Region> {
  // DF246 follow-up: the as-cut region is what the earlier cut cleared
  if ('cleared' in rough) return Ok(rough.cleared)
  return port
    .offset(region, rough.radius + rough.wall)
    .andThen((centres) =>
      centres.pieces.length === 0
        ? Ok(centres)
        : port.offset(centres, -(rough.radius - rough.cornerRadius)),
    )
}

/**
 * The ring tree with every node's region rounded (DF220 A1, `roundCorners`): an inner node
 * within the coverage cap of its parent `step` outside it (`reach`: the flat radius), a root by
 * `rootLimit` (its index; undefined: kept sharp, it defines the wall). Children and offsets stay.
 */
export function roundTree(
  port: Region2dPort,
  tree: readonly RingNode[],
  target: number,
  step: number,
  reach: number,
  rootLimit: (index: number) => RoundLimit | undefined,
): AppResult<RingNode[]> {
  if (!(target >= MIN_CORNER_RADIUS)) return Ok([...tree])
  const inner: RoundLimit = { kind: 'coverage', step, reach }
  const round = (n: RingNode, limit: RoundLimit | undefined): AppResult<RingNode> => {
    const children: RingNode[] = []
    for (const c of n.children) {
      const got = round(c, inner)
      if (got.isErr()) return got
      children.push(got.unwrap())
    }
    if (limit === undefined) return Ok({ ...n, children })
    const r = roundCorners(port, n.region, target, limit)
    if (r.isErr()) return Err(r.unwrapErr())
    const { region, radius } = r.unwrap()
    if (radius === 0) return Ok({ ...n, children })
    return Ok({ piece: region.pieces[0]!, region, offset: n.offset, children })
  }
  const out: RingNode[] = []
  for (const [i, n] of tree.entries()) {
    const got = round(n, rootLimit(i))
    if (got.isErr()) return Err(got.unwrapErr())
    out.push(got.unwrap())
  }
  return Ok(out)
}

/**
 * The ring tree without the nodes whose tool-centre region lies in `inside` (DF108): their rings
 * would cut only air the roughing cleared, and so would their children's (each lies in its
 * parent). A node is one piece, so it lies in at most one piece of `inside`: the pieces whose box
 * holds the node's box are tried.
 */
export function pruneCleared(
  port: Region2dPort,
  tree: readonly RingNode[],
  inside: Region,
): AppResult<RingNode[]> {
  const boxes = inside.pieces.map((p) => chainBounds(p.outer.elements))
  const holds = (b: Bounds2 | undefined, n: Bounds2 | undefined) =>
    b !== undefined &&
    n !== undefined &&
    b.min[0] <= n.min[0] + BOX_SLACK &&
    b.min[1] <= n.min[1] + BOX_SLACK &&
    b.max[0] >= n.max[0] - BOX_SLACK &&
    b.max[1] >= n.max[1] - BOX_SLACK
  const covered = (n: RingNode): AppResult<boolean> => {
    const box = chainBounds(n.piece.outer.elements)
    for (const [i, piece] of inside.pieces.entries()) {
      if (!holds(boxes[i], box)) continue
      const left = port.difference(n.region, { pieces: [piece] })
      if (left.isErr()) return Err(left.unwrapErr())
      if (regionArea(left.unwrap()) < REST_AREA) return Ok(true)
    }
    return Ok(false)
  }
  const prune = (n: RingNode): AppResult<RingNode | undefined> => {
    const c = covered(n)
    if (c.isErr()) return Err(c.unwrapErr())
    if (c.unwrap()) return Ok(undefined)
    const children: RingNode[] = []
    for (const child of n.children) {
      const k = prune(child)
      if (k.isErr()) return Err(k.unwrapErr())
      if (k.unwrap() !== undefined) children.push(k.unwrap()!)
    }
    return Ok(children.length === n.children.length ? n : { ...n, children })
  }
  const out: RingNode[] = []
  for (const root of tree) {
    const k = prune(root)
    if (k.isErr()) return Err(k.unwrapErr())
    if (k.unwrap() !== undefined) out.push(k.unwrap()!)
  }
  return Ok(out)
}

/** One piece of rest work at a level (DF122 R3): a clipped run or a whole ring of a kept node. */
export interface RestItem {
  readonly node: RingNode
  readonly loop: number
  /** A run of the ring (it starts where the ring leaves the roughed area). */
  readonly run?: Run
  /** The whole ring (nothing of it roughed). */
  readonly ring?: readonly Seg[]
  /** A leaf of the whole tree with every ring whole: entered as without roughing. */
  readonly leaf: boolean
  /** Index of its rest component. */
  readonly component: number
}

/** The rest work of every level at or above the roughing's floor (DF122 R3). */
export interface RestItems {
  /** The roughed tool-centre region (`restInside`). */
  readonly area: RestArea
  /** Items per rest component (a piece of roots − area), innermost offset first. */
  readonly components: readonly (readonly RestItem[])[]
  readonly componentAreas: readonly RestArea[]
  /** The tool-centre region at offset ≥ `offset` (the whole tree's nodes at that offset). */
  readonly levelArea: (offset: number) => RestArea
  /** Whether the node had inner rings before pruning. */
  readonly hadChildren: (n: RingNode) => boolean
}

/** Distance from `p` to where an item starts (a run's start, a ring's closest point). */
function itemDistance(item: RestItem, p: Vec2): number {
  if (item.run !== undefined) {
    const s = ringStart(item.run.segs)
    return Math.hypot(s[0] - p[0], s[1] - p[1])
  }
  return ringClosest(item.ring!, p)?.distance ?? Infinity
}

/**
 * The rest items of the pruned `tree` (DF122 R3): every ring clipped to where the roughing left
 * material (`clipRing`, short roughed gaps bridged up to the tool radius), grouped by the piece of
 * `roots` − `inside` each lies in, innermost offset first. `steps.step()` per node.
 */
export function restItems(
  port: Region2dPort,
  tree: readonly RingNode[],
  fullTree: readonly RingNode[],
  roots: Region,
  inside: Region,
  rings: (n: RingNode) => Seg[][],
  R: number,
  steps: Steps = noSteps,
): AppResult<RestItems> {
  const area = restArea(inside)
  const restR = port.difference(roots, inside)
  if (restR.isErr()) return Err(restR.unwrapErr())
  const comps = restR.unwrap().pieces.map((piece) => restArea({ pieces: [piece] }))
  const fullOf = new Map<RegionPiece, RingNode>()
  const byOffset = new Map<number, RegionPiece[]>()
  for (const n of walkTree(fullTree)) {
    fullOf.set(n.piece, n)
    const at = byOffset.get(n.offset)
    if (at === undefined) byOffset.set(n.offset, [n.piece])
    else at.push(n.piece)
  }
  const componentOf = (p: Vec2): number => {
    let best = 0
    let bd = Infinity
    for (const [i, c] of comps.entries()) {
      const b = c.pieces[0]!.box
      if (b !== undefined && boxDistance(b, p) > bd) continue
      const d = regionDistance(port, c.region, p)
      if (d === 0) return i
      if (d < bd) {
        bd = d
        best = i
      }
    }
    return best
  }
  const groups: RestItem[][] = comps.map(() => [])
  for (const n of walkTree(tree)) {
    const s = steps.step()
    if (s.isErr()) return Err(s.unwrapErr())
    const all = rings(n)
    const cuts = all.map((ring) => clipRing(port, ring, area, R))
    const whole = cuts.every((c) => c.kind === 'whole')
    const leaf = whole && (fullOf.get(n.piece)?.children.length ?? 0) === 0
    for (const [loop, c] of cuts.entries()) {
      if (comps.length === 0) break
      if (c.kind === 'whole') {
        const ring = all[loop]!
        const component = componentOf(segPoint(ring[0]!, 0.5))
        groups[component]!.push({ node: n, loop, ring, leaf, component })
      } else
        for (const run of c.runs) {
          const component = componentOf(run.probe)
          groups[component]!.push({ node: n, loop, run, leaf: false, component })
        }
    }
  }
  const levelAreas = new Map<number, RestArea>()
  const kept = groups.map((g, i) => ({ g, i })).filter((x) => x.g.length > 0)
  return Ok({
    area,
    components: kept.map(({ g }) => [...g].sort((a, b) => b.node.offset - a.node.offset)),
    componentAreas: comps,
    levelArea: (offset) => {
      let a = levelAreas.get(offset)
      if (a === undefined) {
        a = restArea({ pieces: byOffset.get(offset) ?? [] })
        levelAreas.set(offset, a)
      }
      return a
    },
    hadChildren: (n) => (fullOf.get(n.piece)?.children.length ?? 0) > 0,
  })
}

/** Pieces (ring tree roots, finishing loops) cut between two abort points within a level. */
const PIECES_PER_STEP = 64
/** DF241: ring points a stay-down ramp tries, nearest first, before the entry lifts. */
const STAY_DOWN_TRIES = 24
/** Slack of the box lower bounds (mm): float noise only. */
const BOX_SLACK = 1e-9

/** Distance from `p` to a box (0 inside; 0 without a box: no bound). */
function boxDistance(b: Bounds2 | undefined, p: Vec2): number {
  if (b === undefined) return 0
  const dx = Math.max(b.min[0] - p[0], 0, p[0] - b.max[0])
  const dy = Math.max(b.min[1] - p[1], 0, p[1] - b.max[1])
  return Math.hypot(dx, dy)
}

/** Sampling step along a finishing ring's pieces (mm, DF280 slice 2's `keptRuns`). */
const KEEP_STEP = 0.5

/**
 * DF280 slice 2 (`RegionPocketOperation.finishKeep`): a finishing ring's pieces in runs of
 * consecutive ones with a tool position (sampled every `KEEP_STEP`) in `keep`; the runs through
 * the ring's start joined (the ring is closed). Empty: the ring only touches air. Slice 3: a gap
 * of air pieces between two runs no longer than `bridge` (mm) joins them (cut through, one entry
 * less), and each run's first and last piece are cut short to the material: from the last sample
 * before its first one in `keep` to the first sample after its last one (those samples' tool
 * reaches no material: the entry and the exit are in air). `whole`: every piece is kept and none
 * cut short (the ring is cut whole, with its leads).
 */
export function keptRuns<P extends { readonly seg: Seg }>(
  port: Region2dPort,
  keep: Region,
  pieces: readonly P[],
  bridge = 0,
): { readonly pieces: P[]; readonly whole?: true }[] {
  const samples = pieces.map((p) => {
    const n = Math.max(1, Math.ceil(segLength(p.seg) / KEEP_STEP))
    const f: boolean[] = []
    for (let k = 0; k <= n; k++) f.push(port.contains(keep, segPoint(p.seg, k / n)))
    return f
  })
  const on = samples.map((f) => f.includes(true))
  const n = pieces.length
  if (!on.includes(true)) return []
  if (on.every(Boolean)) return [{ pieces: [...pieces], whole: true }]
  // the gaps of air pieces between runs (around the ring), bridged when short
  if (bridge > 0) {
    const first = on.indexOf(true)
    const joined = [...on]
    let i = (first + 1) % n
    for (let seen = 1; seen < n;) {
      if (on[i]) {
        i = (i + 1) % n
        seen++
        continue
      }
      let j = i
      let len = 0
      let count = 0
      while (!on[j]) {
        len += segLength(pieces[j]!.seg)
        j = (j + 1) % n
        count++
      }
      if (len <= bridge) for (let k = 0; k < count; k++) joined[(i + k) % n] = true
      seen += count
      i = j
    }
    // every gap short: the whole ring
    if (joined.every(Boolean)) return [{ pieces: [...pieces], whole: true }]
    for (let k = 0; k < n; k++) on[k] = joined[k]!
  }
  const runs: number[][] = []
  let cur: number[] | undefined
  for (let i = 0; i < n; i++) {
    if (!on[i]) {
      cur = undefined
      continue
    }
    if (cur === undefined) runs.push((cur = []))
    cur.push(i)
  }
  if (runs.length > 1 && on[0] === true && on[n - 1] === true)
    runs[0] = [...runs.pop()!, ...runs[0]!]
  return runs.map((run) => {
    const out = run.map((i) => pieces[i]!)
    const cut = (at: number, from: boolean) => {
      const f = samples[run[at]!]!
      const m = f.length - 1
      const u0 = from ? Math.max(0, f.indexOf(true) - 1) / m : 0
      const u1 = from ? 1 : Math.min(m, f.lastIndexOf(true) + 1) / m
      return { u0, u1 }
    }
    const a = cut(0, true)
    const z = cut(run.length - 1, false)
    if (run.length === 1) {
      const p = out[0]!
      out[0] = a.u0 > 0 || z.u1 < 1 ? { ...p, seg: segSlice(p.seg, a.u0, z.u1) } : p
    } else {
      const p = out[0]!
      if (a.u0 > 0) out[0] = { ...p, seg: segSlice(p.seg, a.u0, 1) }
      const q = out.at(-1)!
      if (z.u1 < 1) out[out.length - 1] = { ...q, seg: segSlice(q.seg, 0, z.u1) }
    }
    return { pieces: out }
  })
}

/**
 * The index of the smallest `exact(i)` among `n` candidates, ties to the smallest index (as a
 * scan with a strict `<`), measuring only candidates whose lower bound `bound(i)` ≤ `exact(i)`
 * does not rule them out: the one with the smallest bound first, then the others in order.
 * −1 when every distance is infinite.
 */
export function nearestIndex(
  n: number,
  bound: (i: number) => number,
  exact: (i: number) => number,
): number {
  if (n === 0) return -1
  const lb = new Float64Array(n)
  let seed = 0
  for (let i = 0; i < n; i++) {
    lb[i] = bound(i)
    if (lb[i]! < lb[seed]!) seed = i
  }
  let best = -1
  let bd = Infinity
  const d0 = exact(seed)
  if (d0 < Infinity) {
    best = seed
    bd = d0
  }
  for (let i = 0; i < n; i++) {
    if (i === seed || lb[i]! > bd + BOX_SLACK) continue
    const d = exact(i)
    if (d < bd || (d === bd && d < Infinity && i < best)) {
      bd = d
      best = i
    }
  }
  return best
}

interface Lead {
  readonly start: Vec2
  readonly leadIn: Seg[]
  readonly ring: Seg[]
  readonly leadOut: Seg[]
}

/**
 * The finishing ring of one loop from the middle of its longest piece, with quarter-circle lead
 * arcs on the cleared side (T-D): radius R, R/2 or R/4, the first whose circle lies inside the
 * wall's tool-centre region and whose ends lie in the roughed region. Else straight leads from
 * the roughed ring (v0.1), or none when that point is not roughed either.
 */
export function finishLead(
  port: Region2dPort,
  ring0: readonly Seg[],
  wall: Region,
  roughed: Region,
  R: number,
  allowance: number,
  cw: boolean,
  // PW13: the walls pass's lead options (`leadOptions`); absent: arcs of R, straight of the allowance
  radius = R,
  straight = allowance,
): Lead {
  let li = 0
  ring0.forEach((s, i) => {
    const better =
      (s.kind === 'line') !== (ring0[li]!.kind === 'line')
        ? s.kind === 'line'
        : segLength(s) > segLength(ring0[li]!)
    if (better) li = i
  })
  const ring = ringFrom(ring0, li, 0.5)
  const P = ringStart(ring)
  const t = tangentAt(ring[0]!)
  // the cleared side: left of the direction of travel for climb (the region lies left of its
  // loops), right for conventional
  const side = cw ? -1 : 1
  const n: Vec2 = [-t[1] * side, t[0] * side]
  const wallLoops = regionLoops(wall)
  for (const f of radius > EPSILON ? LEAD_FRACTIONS : []) {
    const r = radius * f
    const c: Vec2 = [P[0] + r * n[0], P[1] + r * n[1]]
    const S: Vec2 = [c[0] - r * t[0], c[1] - r * t[1]]
    const E: Vec2 = [c[0] + r * t[0], c[1] + r * t[1]]
    const room = port.distance(wallLoops, c)?.distance ?? 0
    if (
      port.contains(wall, c) &&
      room >= r - 1e-9 &&
      port.contains(roughed, S) &&
      port.contains(roughed, E)
    ) {
      const sweep = (side * Math.PI) / 2
      const a0 = Math.atan2(S[1] - c[1], S[0] - c[0])
      const a1 = Math.atan2(P[1] - c[1], P[0] - c[0])
      return {
        start: S,
        leadIn: [{ kind: 'arc', center: c, radius: r, start: a0, sweep }],
        ring,
        leadOut: [{ kind: 'arc', center: c, radius: r, start: a1, sweep }],
      }
    }
  }
  const L: Vec2 = [P[0] + straight * n[0], P[1] + straight * n[1]]
  if (straight > EPSILON && port.contains(roughed, L))
    return {
      start: L,
      leadIn: [{ kind: 'line', from: L, to: P }],
      ring,
      leadOut: [{ kind: 'line', from: P, to: L }],
    }
  return { start: P, leadIn: [], ring, leadOut: [] }
}

/** SE-d (DF932): a leaf's way in from past the stock's edge. */
interface EdgeEntry {
  /** Where the tool goes down, its disc past the stock's edge (face frame). */
  readonly pad: Vec2
  /** The point of the leaf's ring the straight from `pad` reaches, and where it lies on it. */
  readonly to: Vec2
  readonly loop: number
  readonly index: number
  readonly u: number
}

/** The farthest the room past the stock's edge reaches out (mm), any tool. */
const EDGE_ROOM = 1000

/**
 * SE-d: the tool-centre positions whose tool, `inset` (R + the allowance) round its centre, lies in
 * the pocket's open region or past the stock's edge: a straight there at the level cuts only what
 * the level clears, or air. Empty on a port failure (no way in from the edge).
 */
function edgeRoomOf(
  port: Region2dPort,
  region: Region,
  stock: { readonly length: number; readonly width: number },
  inset: number,
  slot?: Region,
): { region: Region; rings: Seg[][] } {
  const face = faceRectangle(stock)
  const big = faceRectangle({
    length: stock.length + 2 * EDGE_ROOM,
    width: stock.width + 2 * EDGE_ROOM,
    at: [-EDGE_ROOM, -EDGE_ROOM],
  })
  const room = port
    .difference(big, face)
    .andThen((air) => port.union(air, region))
    .andThen((free) => (slot === undefined ? Ok(free) : port.union(free, slot)))
    .andThen((free) => port.offset(free, inset))
    .unwrapOr({ pieces: [] })
  return { region: room, rings: regionLoops(room).map((l) => loopRing(l)) }
}

/**
 * SE-d: the shortest straight from past a side of the stock (the tool's disc `pad` past it, its
 * centre on the side's normal through the ring's point) to a point of `rings` (their pieces' ends
 * and middles) that lies in `room`; undefined where none does.
 */
function edgeEntry(
  port: Region2dPort,
  room: { region: Region; rings: Seg[][] },
  rings: readonly Seg[][],
  stock: { readonly length: number; readonly width: number },
  R: number,
  pad: number,
): EdgeEntry | undefined {
  if (room.region.pieces.length === 0) return undefined
  const out = R + pad
  let best: (EdgeEntry & { d: number }) | undefined
  for (const [loop, ring] of rings.entries())
    for (const [index, sg] of ring.entries())
      for (const u of [0, 0.5]) {
        const to = segPoint(sg, u)
        const pads: Vec2[] = [
          [-out, to[1]],
          [stock.length + out, to[1]],
          [to[0], -out],
          [to[0], stock.width + out],
        ]
        for (const p of pads) {
          const d = Math.hypot(p[0] - to[0], p[1] - to[1])
          if (best !== undefined && d >= best.d) continue
          if (!linkInside(port, room.region, room.rings, p, to)) continue
          best = { pad: p, to, loop, index, u, d }
        }
      }
  if (best === undefined) return undefined
  const { d: _d, ...entry } = best
  return entry
}

/** SE-e: a root's pad in the waste and the room a straight from its line may run in. */
interface WastePad {
  readonly entry: OpenEntry
  readonly room: { region: Region; rings: Seg[][] }
}

const sameRect = (
  r: { readonly length: number; readonly width: number; readonly at?: Vec2 | undefined },
  s: { readonly length: number; readonly width: number; readonly at?: Vec2 | undefined },
): boolean =>
  Math.abs(r.length - s.length) <= 1e-9 &&
  Math.abs(r.width - s.width) <= 1e-9 &&
  Math.abs((r.at?.[0] ?? 0) - (s.at?.[0] ?? 0)) <= 1e-9 &&
  Math.abs((r.at?.[1] ?? 0) - (s.at?.[1] ?? 0)) <= 1e-9

/** SE-e: where a leaf beside an earlier cut may be entered from, and the straight may run. */
interface BesideRoom {
  /** Tool centres whose disc, the allowance round it, lies in what the earlier cut cleared. */
  readonly down: Region
  readonly downRings: Seg[][]
  /** Tool centres whose disc, the allowance round it, lies in the region or that cleared area. */
  readonly room: { region: Region; rings: Seg[][] }
}

/** SE-e: the room of a rest beside an earlier cut (`inset`: R + the allowance); undefined: none. */
function besideRoomOf(
  port: Region2dPort,
  region: Region,
  cleared: Region,
  inset: number,
): BesideRoom | undefined {
  const none: Region = { pieces: [] }
  const down = port.offset(cleared, inset).unwrapOr(none)
  if (down.pieces.length === 0) return undefined
  const room = port
    .union(region, cleared)
    .andThen((u) => port.offset(u, inset))
    .unwrapOr(none)
  if (room.pieces.length === 0) return undefined
  return {
    down,
    downRings: regionLoops(down).map((l) => loopRing(l)),
    room: { region: room, rings: regionLoops(room).map((l) => loopRing(l)) },
  }
}

/** How far inside the cleared area's tool-centre region the descent point lies (mm). */
const DOWN_INSIDE = 0.01

/**
 * SE-e: a leaf's way in from an earlier cut beside it: for each point of `rings` (their pieces'
 * ends and middles), the nearest tool position in the cleared area (`down`, a hair inside it);
 * the shortest straight from there that lies in the room. Undefined where none does.
 */
function clearedEntry(
  port: Region2dPort,
  room: BesideRoom,
  rings: readonly Seg[][],
): EdgeEntry | undefined {
  let best: (EdgeEntry & { d: number }) | undefined
  for (const [loop, ring] of rings.entries())
    for (const [index, sg] of ring.entries())
      for (const v of [0, 0.5]) {
        const to = segPoint(sg, v)
        const near = room.downRings
          .map((r) => ringClosest(r, to))
          .filter((x) => x !== undefined)
          .sort((x, y) => x!.distance - y!.distance)[0]
        if (near === undefined) continue
        let p: Vec2 = near.point
        if (!port.contains(room.down, to)) {
          // a hair inside: towards the ring's point is outward, so step away from it
          const L = Math.hypot(to[0] - p[0], to[1] - p[1])
          if (L > 1e-9)
            p = [
              p[0] - ((to[0] - p[0]) / L) * DOWN_INSIDE,
              p[1] - ((to[1] - p[1]) / L) * DOWN_INSIDE,
            ]
          if (!port.contains(room.down, p)) continue
        } else p = to
        const d = Math.hypot(p[0] - to[0], p[1] - to[1])
        if (best !== undefined && d >= best.d) continue
        if (d > 1e-9 && !linkInside(port, room.room.region, room.room.rings, p, to)) continue
        best = { pad: p, to, loop, index, u: v, d }
      }
  if (best === undefined) return undefined
  const { d: _d, ...got } = best
  return got
}
