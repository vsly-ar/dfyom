/**
 * Toolpath contract and generator inputs (task 2.10).
 * Doc: docs/modes/plan-v0.1.md#toolpath-data-model and #toolpath-generators-task-210
 *
 * Toolpaths are derived data: plain float64 mm in the setup's WCS (Z0 = stock top), feeds in
 * mm/min, spindle speed in rpm. Nothing here is a quantity or a model class.
 */
import type {
  AnalyticOperation,
  CircleChamferGeometry,
  OperationGeometry,
  StockGeometry,
  Vec2,
  Vec3,
} from '../geometry/model'
import type { Region } from '../geometry/2d/model'
import type { Along } from '../geometry/cut-stretches'
import type { MaterialBand } from '../geometry/through-depth'
import type { PlannerSettings } from './motion-time'

export type { Vec2, Vec3 }

export type DrillCycle = 'simple' | 'peck' | 'chipBreak'

/**
 * What a move is for (DF225 R1), set where the move is made and kept by every transform; metadata
 * only (the gCode does not change). Doc: docs/modes/plan-v0.1.md#move-roles,
 * docs/decisions/0024-move-roles-in-the-neutral-layers.md
 */
export type MoveRole =
  /** Engages material as planned: levels, rings, contours, rows, tab lifts and drops, a bore's bottom circle. */
  | 'cut'
  /** Fed straight down into material or to depth. */
  | 'plunge'
  /** Fed down while moving in XY: straight or zigzag ramp, helix, tile re-entry ramp. */
  | 'ramp'
  /** Fed onto the wall from cleared material or air. */
  | 'leadIn'
  /** Fed off the wall. */
  | 'leadOut'
  /** Fed between passes at or near depth, through cleared material (ring links, row steps). */
  | 'link'
  /** Down through air to where the entry starts (rapid, or fed through air). */
  | 'approach'
  /** Up out of the cut (rapid or fed). */
  | 'retract'
  /** Sideways at a safe level (retract plane, clearance, a link level). */
  | 'traverse'
  /** A drill cycle; its expanded moves keep `drill`. */
  | 'drill'

export const MOVE_ROLES: readonly MoveRole[] = [
  'cut',
  'plunge',
  'ramp',
  'leadIn',
  'leadOut',
  'link',
  'approach',
  'retract',
  'traverse',
  'drill',
]

export type MoveRoleClass = 'cutting' | 'entry' | 'nonCutting'

/** The three classes of MQ2: what the checks and colours group by. */
export const ROLE_CLASS: Readonly<Record<MoveRole, MoveRoleClass>> = {
  cut: 'cutting',
  drill: 'cutting',
  plunge: 'entry',
  ramp: 'entry',
  leadIn: 'entry',
  leadOut: 'entry',
  link: 'entry',
  approach: 'nonCutting',
  retract: 'nonCutting',
  traverse: 'nonCutting',
}

/** A rapid is travel, or part of an expanded drill cycle (`expandDrill`). */
export type RapidRole = Extract<MoveRole, 'approach' | 'retract' | 'traverse' | 'drill'>
/** A fed move can be anything but a traverse (sideways travel is rapid). */
export type FeedRole = Exclude<MoveRole, 'traverse'>

export interface RapidMove {
  readonly kind: 'rapid'
  readonly to: Vec3
  readonly role: RapidRole
}

export interface LineMove {
  readonly kind: 'line'
  readonly to: Vec3
  readonly feed: number
  readonly role: FeedRole
  /**
   * AC6: the engagement angle (degrees, the generator's raster probe) measured along an adaptive
   * pass's cutting move; absent elsewhere. Compared with its pass's `engagement.limit`.
   * Doc: docs/plans/proposal-adaptive-clearing.md#ac6-implementation-notes
   */
  readonly engagement?: number
}

/** XY-plane arc from the previous position; a Z change makes it a helix. Sweeps at most 180°. */
export interface ArcMove {
  readonly kind: 'arc'
  readonly to: Vec3
  readonly center: Vec2
  readonly cw: boolean
  readonly feed: number
  readonly role: FeedRole
  /** AC6: as `LineMove.engagement`. */
  readonly engagement?: number
}

/**
 * A drilling cycle, kept semantic; starts and ends at `[at, retract]`. The export expands it
 * (`expandDrill`); GRBL 1.1 has no canned cycles.
 */
export interface DrillMove {
  readonly kind: 'drill'
  readonly at: Vec2
  /** Z of the hole's top (the `on` surface). */
  readonly top: number
  /** Z of the drill tip at full depth. */
  readonly bottom: number
  readonly cycle: DrillCycle
  /** Peck depth (`peck`, `chipBreak`): the first peck with a `decrement`. */
  readonly peck?: number
  /**
   * PW6 peck schedule: each peck this much shorter than the one before, never shorter than
   * `minPeck` (both absent: equal pecks).
   */
  readonly decrement?: number
  readonly minPeck?: number
  /** Retract distance after each peck (`chipBreak`). */
  readonly back?: number
  readonly retract: number
  readonly feed: number
}

/**
 * DF1359: the tool waits `seconds` where the move before it ended (`to` is that point: no length).
 * It belongs to that plunge: nothing merges, drops or parts them. Posted as `G4`.
 * Doc: docs/modes/surface-finish.md#the-dwell-move
 */
export interface DwellMove {
  readonly kind: 'dwell'
  readonly to: Vec3
  readonly seconds: number
  readonly role: Extract<MoveRole, 'plunge'>
}

export type Move = RapidMove | LineMove | ArcMove | DrillMove | DwellMove

/**
 * `floor`: a floor finishing pass (PW6), cut after its operation's rough and finish passes.
 * `through`: the levels of a through profile cut after its walls, at final size and the roughing's
 * feeds (DF1213, docs/modes/plan-v0.1.md#walls-before-the-cut-through-df1213).
 */
export type PassKind = 'rough' | 'finish' | 'through' | 'floor' | 'drill'

export interface Pass {
  readonly kind: PassKind
  readonly moves: readonly Move[]
  /**
   * The design operation it cuts, in a joined toolpath (one input per hole or chamfer): the
   * export writes clone position comments from it (plan-v0.4.md P-E). Absent elsewhere.
   */
  readonly operationId?: string
  /**
   * The plan pass that cut it (Plan workbench PW2: `rough`, `walls`, `drill`…), set on the host
   * (`tagPasses`); absent on toolpaths generated outside `ensureToolpath`.
   */
  readonly passId?: string
  /**
   * The pass's own spindle speed (rpm, PW6) where it differs from the toolpath's: the export
   * writes `M3 S…` before it (and its spin-up wait). Absent = the toolpath's `spindleSpeed`.
   */
  readonly spindleSpeed?: number
  /**
   * AC6: an adaptive pass's engagement (degrees, the generator's raster probe): its limit (the
   * optimal load's angle) and the largest and 95th percentile (by length) over its measured cutting
   * moves. Absent on passes without measured moves.
   * Doc: docs/plans/proposal-adaptive-clearing.md#ac6-implementation-notes
   */
  readonly engagement?: PassEngagement
}

/** AC6: a pass's measured engagement against its limit (degrees). */
export interface PassEngagement {
  readonly limit: number
  readonly max: number
  readonly p95: number
}

export interface ToolpathStats {
  /** Length of all feed moves incl. expanded drill cycles (mm). */
  readonly cutLength: number
  /** Length of all rapid moves incl. expanded drill cycles (mm). */
  readonly rapidLength: number
  /**
   * Feed and rapid time (s, docs/modes/plan-v0.1.md#time-estimate): GRBL's planner with the
   * machine's acceleration (DF220 A7), else at the feeds and max rates without acceleration.
   */
  readonly estimatedSeconds: number
  /**
   * Length and time per role class (DF225 U2, `ROLE_CLASS`): the lengths add up to
   * `cutLength + rapidLength`, the times to `estimatedSeconds`.
   */
  readonly byClass: ClassStats
  /**
   * Hardening DF1043: seconds the moves would wait for their lines over GRBL's default serial link
   * (115200 baud, 128-byte RX buffer), on top of `estimatedSeconds`; set when the planner model
   * timed the moves (docs/architecture/grbl.md#serial-throughput-df1043).
   */
  readonly starvedSeconds?: number
}

/** Length (mm) and time (s) of the moves of one role class. */
export interface ClassAmount {
  readonly length: number
  readonly seconds: number
}

/** Length and time per role class (DF225 U2): docs/modes/plan-v0.1.md#time-and-length-by-class. */
export type ClassStats = Readonly<Record<MoveRoleClass, ClassAmount>>

/**
 * The toolpath of one plan operation. The tool is at clearance height before the first move
 * (a horizontal rapid at clearance) and after the last one.
 */
export interface Toolpath {
  readonly planOperationId: string
  /** Tool snapshot id. */
  readonly tool: string
  /** rpm; 0: off, which only a brush may be (docs/modes/surface-finish.md#the-spindle-stays-off). */
  readonly spindleSpeed: number
  readonly passes: readonly Pass[]
  readonly stats: ToolpathStats
  /**
   * AC1: the pieces of an adaptive pass that kept offset rings, and why (absent: none, or not
   * adaptive). Doc: docs/plans/proposal-adaptive-clearing.md#ac1-implementation-notes
   */
  readonly adaptiveFallbacks?: readonly AdaptiveFallback[]
  /**
   * DF1161: with `adaptiveFallbacks`, no piece of the pocket or profile (of one of a clone
   * group's) was cut adaptively.
   * Doc: docs/plans/proposal-adaptive-clearing.md#partly-cleared-pockets-df1161
   */
  readonly adaptiveUnused?: true
  /**
   * SM-13: what air-cut trimming re-linked (absent: nothing). Set after generation by
   * `trimAir` (`src/core/stock/air-trim.ts`). Doc: docs/architecture/stock-model.md#air-cut-trimming-sm-13
   */
  readonly trimmed?: AirTrim
  /**
   * DF904: a slope finish's step layers (how many ran before its finishing rows; absent: none).
   * Doc: docs/modes/sloped-floor.md#taking-the-steps-df904
   */
  readonly slopeLayers?: number
  /**
   * DF1374: the z of the surface a decorative pass cut to a tile decorates: its strokes may all be
   * re-entered by a ramp, so that no approach ends on it (what its relief starts from).
   */
  readonly decorated?: number
  /**
   * RE7: the chamfers whose edges the tool does not reach whole, with the length that stays sharp
   * and their whole length (mm). Absent: every edge is cut. Doc: docs/modes/edge-chamfers.md#stretches
   */
  readonly sharp?: readonly SharpEdge[]
  /**
   * RE8: how deep a chamfer's tool goes into an offcut beside the edge (mm); absent: it hardly touches
   * one. Doc: docs/modes/edge-chamfers.md#offcuts-beside-the-edge
   */
  readonly intoOffcut?: number
  /** DF1167: which stretches of its chamfers' edges it cuts; absent: not known. */
  readonly cutEdges?: readonly CutEdges[]
}

/**
 * DF1167: per edge run of a chamfer the stretches its bevel was cut on, from where to where along it
 * in plan view (mm). Doc: docs/modes/cut-state.md#which-edges-a-run-cut-df1167
 */
export interface CutEdges {
  /** Its design operation. */
  readonly operation: string
  readonly runs: readonly (readonly Along[])[]
}

/** RE7: how much of a chamfer's edges stays sharp (mm). */
export interface SharpEdge {
  /** Its design operation. */
  readonly operation: string
  readonly length: number
  readonly of: number
  /** RE8: how much of `length` climbs too steeply for the V-bit (mm). */
  readonly steep?: number
  /**
   * DF1407: where: the ends of each sharp stretch (x, y, x, y) or a corner (x, y), from the lowest
   * X and Y of the edges, so that a moved shape keeps them.
   */
  readonly places: readonly (readonly number[])[]
}

/** SM-13: what a trim did to a toolpath. */
export interface AirTrim {
  /** The time it saves (s, the toolpath's estimate before less after). */
  readonly seconds: number
  /** The fed length that became links (mm). */
  readonly length: number
  /** The spans re-linked. */
  readonly spans: number
}

/**
 * Why a piece of an adaptive pass is cleared by offset rings: `narrow`, its tool-centre region
 * has no inscribed circle of the tool radius (a slot under 2 D, a neck; the patent note in
 * `region-adaptive.ts`); `boundary`, its boundary loop would read over `LOOP_MAX_DEG`;
 * `stalled` (SM-8b), a seeded level's passes ran out of starts with material left inside the
 * tool-centre region (`STALL_AREA`), so the whole pass is the offset rest.
 * Doc: docs/architecture/stock-model.md#adaptive-seeding-sm-8
 */
export type AdaptiveFallback = 'narrow' | 'boundary' | 'stalled'

// ---------------------------------------------------------------- generator inputs

export type ToolpathToolType =
  | 'flatEndMill'
  | 'bullNoseEndMill'
  | 'ballEndMill'
  | 'drill'
  | 'chamferMill'
  | 'taperedBallEndMill'
  | 'cornerRoundingMill'
  | 'brush'

/** The plan's tool copy, reduced to float64 mm (and degrees for `pointAngle`). */
export interface ToolpathTool {
  /** Snapshot id, copied into `Toolpath.tool`. */
  readonly id: string
  readonly type: ToolpathToolType
  readonly diameter: number
  /** Effective corner radius: 0 flat, RE bull nose, D/2 ball, the ball's radius of a tapered ball. */
  readonly cornerRadius: number
  readonly fluteLength: number
  /** Drill only (SIG, degrees). */
  readonly pointAngle?: number
  /** Chamfer mill only: included angle (degrees) and tip diameter (0 = pointed). */
  readonly angle?: number
  /** Chamfer mill (0 = pointed), tapered ball end mill (the ball Ø), corner rounding (pilot). */
  readonly tipDiameter?: number
  /** Tapered ball end mill only: angle per side, degrees (docs/modes/tapered-ball-nose.md). */
  readonly taperAngle?: number
  /**
   * Corner rounding end mill only (EB6): the concave radius it forms (its `tipDiameter` the
   * pilot below it). Doc: docs/plans/proposal-edge-finishes.md#toolpaths-and-tools
   */
  readonly roundRadius?: number
}

/** Resolved feeds and speeds (override → preset → calculator → strategy fallback). */
export interface CuttingParams {
  /** rpm */
  readonly spindleSpeed: number
  /** mm/min; also ramps and helices. */
  readonly feedRate: number
  /** mm/min; straight plunges and drilling. */
  readonly plungeRate: number
  /** mm per level. */
  readonly stepdown: number
  /** mm between neighbouring passes. */
  readonly stepover: number
  /**
   * DF1178: `stepdown` is rated for rows no wider than `stepover`; the deepest the first row, a
   * slot, may cut at once (mm). A facing whose rows are not all bounded cuts at it alone.
   * Doc: docs/plans/proposal-optimal-paths.md#narrow-facing-rows-df1178
   */
  readonly firstRowStepdown?: number
  /**
   * DF1153: a slope cut by side passes in layers of up to `stepdown`, each from its deepest level
   * up in steps of this height (mm, below `stepdown`); absent: whole levels from the top.
   * Doc: docs/plans/proposal-optimal-paths.md#the-other-two-orders-op4
   */
  readonly stepUp?: number
  /**
   * mm/min of the finishing passes (DF74: radial chip thinning at the allowance); absent =
   * `feedRate`. Doc: docs/architecture/feeds-speeds.md#finishing-pass-feed-hardening-df74
   */
  readonly finishFeedRate?: number
  /**
   * AC3: the pass is rated as adaptive clearing (`feedRate` thinned by F3 at the optimal load
   * `stepover`, `stepdown` the equal-force depth). Its entry (helix, ramp) runs at the slot feed,
   * and a pass the generator clears by offset rings (a fallback piece, open sides, rest) at all
   * the slot values (`offsetCutting`). Absent: not adaptive.
   * Doc: docs/plans/proposal-adaptive-clearing.md#ac3-implementation-notes
   */
  readonly adaptive?: AdaptiveCutting
  /**
   * DF165: feed by engagement: the engagement (degrees) `feedRate` was rated at (`rated`: the
   * cutting and floor passes) and, for a profile's finishing passes, `finishFeedRate`
   * (`finishRated`; absent: they keep their feed). Absent: the rule is off (an entered or locked
   * feed, adaptive, no calculator or preset feed).
   * Doc: docs/architecture/feeds-speeds.md#feed-by-engagement-hardening-df165
   */
  readonly engagementFeed?: EngagementFeedRating
}

/** DF165: the engagements (degrees) a pass's feeds were rated at. */
export interface EngagementFeedRating {
  readonly rated: number
  readonly finishRated?: number
}

/** AC3: an adaptive pass's slot values and its per-move feed's cap (mm/min, mm). */
export interface AdaptiveCutting {
  readonly slotFeedRate: number
  readonly slotPlungeRate: number
  readonly slotStepdown: number
  /** The stepover offset rings would take in its place (the strategy's, at the load). */
  readonly slotStepover: number
  /** The machine's X/Y feed limit: no per-move feed above it. */
  readonly maxFeed?: number
}

/** Drilling uses no stepdown or stepover (the peck depth and helix pitch are its strategy's). */
/** FR2: a helical bore's lap feeds at `finishFeedRate` (its walls pass's) when set. */
export type DrillCuttingParams = Pick<
  CuttingParams,
  'spindleSpeed' | 'feedRate' | 'plungeRate' | 'finishFeedRate'
>

/** The setup's safe heights (mm): clearance up from the stock top, retract up from `on`. */
export interface SafeHeights {
  readonly clearanceHeight: number
  readonly retractHeight: number
}

export type CutDirection = 'climb' | 'conventional'

export interface FacingStrategy {
  readonly pattern: 'zigzag' | 'oneWay'
  /** The face frame's axis the rows run along (the request turns the user's machine axis, DF671). */
  readonly axis: 'x' | 'y'
  /** Tool edge past the stock edge (mm). */
  readonly overshoot: number
  readonly direction: CutDirection
  /** PW6: the input is a floor pass (its passes are `floor`, not `rough`). */
  readonly floorPass?: true
  /**
   * DF256: the tool centre's bounds in the face frame (mm) where the facing is clipped to the
   * work area: `u` along the face's X, `v` along its Y; an absent axis is not clipped
   * (`facingClip`, docs/modes/plan-v0.1.md#overshoot-clipped-to-the-work-area-df256).
   */
  readonly window?: FacingWindow
  /**
   * DF1003: where the tool centre can go at all (face frame, mm; `facingWindow` on X and Y with
   * the plan's machine): a One way row starts and ends beside the stock only within it (and the
   * `window`); absent: no limit. Doc: docs/modes/plan-v0.1.md#one-way-rows-enter-beside-the-stock-df1003
   */
  readonly reach?: FacingWindow
}

/**
 * FP1: the pattern a facing's floor pass covers the face with (docs/modes/covering-finish.md): all
 * regions in the face frame, for the tool's centre.
 */
export type FacingCover = CoverArea & (CrosshatchCover | RingsCover | OutlineRingsCover)

interface CoverArea {
  /** Where the strokes run: the face grown by half a stepover. */
  readonly area: Region
  /**
   * Where the tool may go down and cross at the pattern's Z: over the area and in the open beside
   * the stock, off everything else; absent: not known (it then ramps in over the face).
   */
  readonly free?: Region
  /** FP6: a contour along what stands follows the pattern (cover-walls.ts); absent: nothing does. */
  readonly walls?: CoverWalls
  /** FP6: the clearing's own level, where the floor pass's larger tool does not reach. */
  readonly rest?: true
}

export interface CoverWalls {
  /** Where the tool's centre may be at all: the contour runs on its edge. */
  readonly centres: Region
  /** What stands: the contour runs only where the tool touches it; absent: all along the edge. */
  readonly stands?: Region
  /** Workholding is among it: the tool crosses it at the clearance height. */
  readonly held?: true
  /** A pocket's floor: its own levels cleared every place in `centres` down to the leave. */
  readonly cleared?: true
}

export interface CrosshatchCover {
  readonly pattern: 'crosshatch'
  /** The rows' direction of each set (degrees from the face's X). */
  readonly angles: readonly number[]
  readonly oneWay?: true
}

/** FP2: closed circles about `centre`, inside out; clockwise where the facing cuts conventional. */
export interface RingsCover {
  readonly pattern: 'rings'
  readonly centre: Vec2
  readonly cw?: true
}

/** FP3: circles that morph into the outline of `face`, inside out. */
export interface OutlineRingsCover {
  readonly pattern: 'outlineRings'
  readonly face: Region
  /** How long the rings stay round (0.5–4). */
  readonly morph: number
  readonly cw?: true
}

/** DF256: tool-centre bounds `[min, max]` per face-frame axis (mm). */
export interface FacingWindow {
  readonly u?: readonly [number, number]
  readonly v?: readonly [number, number]
}

export type PocketEntry = 'helix' | 'ramp' | 'plunge'

export interface PocketStrategy {
  readonly entry: PocketEntry
  readonly helixDiameter: number
  /** Degrees; also the helix pitch angle. */
  readonly rampAngle: number
  /** Radial, walls only; 0 = no finishing pass. */
  readonly finishAllowance: number
  readonly finishStepdown: number
  readonly direction: CutDirection
  /**
   * DF220 A1: corner radius of the roughing rings (mm; absent: 0.5 · tool radius, 0 = sharp),
   * capped per ring (`corner-rounding.ts`). Doc: docs/modes/plan-v0.3.md#rounded-roughing-rings-df220-a1
   */
  readonly cornerRadius?: number
  /** PW6: the walls pass repeats its last finishing level once (a spring pass). */
  readonly springPass?: true
  /**
   * PW13: the walls pass's own direction (absent: `direction`), its leads (absent: tangent arcs,
   * else straight, else none; `line`: straight only; `none`: down on the wall ring) and its lead
   * arc radius (absent: R). Doc: docs/plans/proposal-plan-workbench.md#implementation-pw13
   */
  readonly finishDirection?: CutDirection
  readonly lead?: 'line' | 'none'
  readonly leadRadius?: number
  /**
   * PW13: the entry helix's slope (degrees; absent: `rampAngle`) and the order over separate
   * regions (`region`: each down to its floor before the next; absent: level by level).
   */
  readonly helixAngle?: number
  readonly order?: 'region'
  /** PW6: the input is a floor pass (region pockets: its passes are `floor`, not `rough`). */
  readonly floorPass?: true
  /**
   * AC1: adaptive clearing (engagement held at the stepover as the optimal load) instead of
   * offset rings; absent: offset clearing. Region pockets only (`region-adaptive.ts`).
   * Doc: docs/plans/proposal-adaptive-clearing.md#ac1-implementation-notes
   */
  readonly clearing?: 'adaptive'
  /**
   * AC4b: with adaptive clearing, passes cut both ways: a pass that ends with material on its
   * other side is followed by a conventional return at half the optimal load instead of a link
   * back; absent: one way (climb or conventional, `direction`).
   * Doc: docs/plans/proposal-adaptive-clearing.md#ac4b-implementation-notes
   */
  readonly bothWays?: true
}

export type DrillingStrategy = { readonly breakthrough: number } & (
  | { readonly cycle: 'simple' }
  | ({ readonly cycle: 'peck'; readonly peckDepth: number } & PeckSchedule)
  | ({
      readonly cycle: 'chipBreak'
      readonly peckDepth: number
      readonly chipBreakBack: number
    } & PeckSchedule)
  | {
      readonly cycle: 'helix'
      /** Max descent per turn (mm). */
      readonly helixPitch: number
      /** Max helix slope (degrees; default as the pocket's `rampAngle`, 3°). */
      readonly rampAngle: number
      readonly direction: CutDirection
      /**
       * FR2: the lap of a helical bore's walls pass (docs/modes/fits.md#bores-fr2): the helix
       * leaves `allowance` on the wall, then the lap descends at most `stepdown` per turn at the
       * wall. Absent: one helix at the wall, as before.
       */
      readonly finish?: { readonly allowance: number; readonly stepdown: number }
    }
)

/** PW6: each peck `peckDecrement` shorter than the one before, down to `minPeck` (both or none). */
export interface PeckSchedule {
  readonly peckDecrement?: number
  readonly minPeck?: number
}

/**
 * Chamfer (v0.4 T1): `plunge` at the centre (DC ≥ D) or `contour` on one ring at the chamfer
 * depth; `entry` is resolved by the plan (`auto` = P-C). `stepped` (F7): terraces by a flat end
 * mill, for an operation with a `stepdown`. Doc: docs/modes/plan-v0.4.md#chamfer-toolpath,
 * docs/modes/plan-v0.4.md#stepped-chamfer-f7
 */
export interface ChamferStrategy {
  readonly entry: 'plunge' | 'contour' | 'stepped'
  /** Steepest ramp along the ring (contour, stepped; degrees). */
  readonly rampAngle: number
  /** Ring direction (contour); not settable, always `climb`. */
  readonly direction: CutDirection
  /**
   * DF886, contour only: the tip this far below the countersink (mm, ≥ 0) as the plan clamped it
   * (`tipOffsetOf`), the ring that much·tan(α/2) smaller; absent = 0.
   */
  readonly tipOffset?: number
}

export interface ProfileStrategy {
  readonly entry: 'ramp' | 'plunge'
  /** Degrees. */
  readonly rampAngle: number
  /** Below the stock bottom (mm). */
  readonly breakthrough: number
  readonly finishAllowance: number
  /** Depth per finishing level (DF76); absent = one level at full depth. */
  readonly finishStepdown?: number
  readonly direction: CutDirection
  /** DF220 A1: corner radius of the rough passes, as `PocketStrategy.cornerRadius`. */
  readonly cornerRadius?: number
  /** PW6: the walls pass repeats its last finishing level once (a spring pass). */
  readonly springPass?: true
  /**
   * PW13: the walls pass's own direction (absent: `direction`), its leads (absent: tangent arcs,
   * else straight, else none; `line`: straight only; `none`: down on the wall ring) and its lead
   * arc radius (absent: R; a region profile's input always has one). Doc: docs/plans/proposal-plan-workbench.md#implementation-pw13
   */
  readonly finishDirection?: CutDirection
  readonly lead?: 'line' | 'none'
  readonly leadRadius?: number
  /**
   * AC7: the slot (the clearing band of a roughing profile, a slot wider than the tool) cleared
   * adaptively, as a pocket's (`PocketStrategy.clearing`); absent: the offset slot passes. Region
   * profiles only (`region-profile.ts`). Doc: docs/plans/proposal-adaptive-clearing.md#ac7-implementation-notes
   */
  readonly clearing?: 'adaptive'
  /** AC4b/AC7: with adaptive clearing, passes cut both ways (`PocketStrategy.bothWays`). */
  readonly bothWays?: true
}

/** Max feed rate per axis (mm/min), from the machine copy; rapids run at it. */
export type AxisRates = Vec3

/** Everything one generator needs; `operation` comes from the plan's design snapshot. */
export interface GeneratorInput<Op, Strategy, Cutting = CuttingParams> {
  readonly planOperationId: string
  readonly tool: ToolpathTool
  readonly cutting: Cutting
  readonly heights: SafeHeights
  readonly stock: StockGeometry
  readonly operation: Op
  readonly strategy: Strategy
  /**
   * The material earlier cuts left over the operation's region (DF61, z in the face frame):
   * milling generators start their levels at `top` and skip the levels wholly below `bottom`
   * (`cutLevels`). Absent = from the start level to the floor.
   */
  readonly material?: MaterialBand
  /** Without a machine copy rapids are not timed (`estimatedSeconds` covers feed moves only). */
  readonly maxFeedRate?: AxisRates
  /**
   * The machine copy's planner settings (DF220 A7, `machinePlanner`): with them and
   * `maxFeedRate` the stats time moves with GRBL's planner; absent = no acceleration.
   */
  readonly planner?: PlannerSettings
  /**
   * DF1157: a trusted setup: what is not modelled is not there, so outside the stock and above its
   * bottom the tool travels at rapid. Doc: docs/modes/safe-links.md#nothing-but-the-setup-df1157
   */
  readonly trustSetup?: true
  /**
   * DF1158: in a trusted setup whose workholding is known here (facing, pocket): where the holder
   * could meet it, as boxes in the setup's frame (as `KeepOut`: turned, not shifted by a moved
   * zero); an entry beside the stock goes down 1 mm clear of it elsewhere. Absent: such entries
   * stay fed.
   */
  readonly trustBeside?: readonly (readonly [Vec2, Vec2])[]
}

export type FacingOperation = Extract<OperationGeometry, { kind: 'facing' }>
/** v0.1 contours only; general shapes go through generateRegionPocket (`regionPocket`). */
export type PocketOperation = AnalyticOperation<'pocket'>
export type DrillingOperation = Extract<OperationGeometry, { kind: 'drilling' }>
/** v0.1 contours, `outside` / `inside` only; general loops go through generateRegionProfile. */
export type ProfileOperation = AnalyticOperation<'profile'>

/** A circular chamfer (v0.4); general edges go through generateEdgeChamfer (`edgeChamfer`, E1). */
export type ChamferOperation = CircleChamferGeometry

export type FacingInput = GeneratorInput<FacingOperation, FacingStrategy> & {
  /**
   * DF220 A2: the machine's usable travel (the travel, within the marked work area less its
   * margin) along the face frame's X and Y (mm): a zigzag's semicircle U-turns must keep the rows'
   * span inside it, else the rows step straight. Absent (no machine copy): no limit.
   * Doc: docs/modes/plan-v0.1.md#leads-links-and-u-turns-df220-a2
   */
  readonly travel?: Vec2
  /**
   * PF3: a framed part's frame on the face (face frame, mm): a region facing's sides on it are
   * open into the waste (its overshoot runs past them, as past the stock edge); absent = the
   * stock face. Doc: docs/plans/proposal-stock-and-part.md#implementation-pf3
   */
  readonly part?: { readonly at: Vec2; readonly length: number; readonly width: number }
  /**
   * DF998: on a framed part, but its sides stay closed: no rows off the stock past the waste
   * beside it (`reaching`, keep-out.ts).
   */
  readonly framedClosed?: boolean
  /** FP1: the floor pass is a covering pattern over the face, not rows (`generateCover`). */
  readonly cover?: FacingCover
}
export type PocketInput = GeneratorInput<PocketOperation, PocketStrategy>
export type DrillingInput = GeneratorInput<DrillingOperation, DrillingStrategy, DrillCuttingParams>
export type ProfileInput = GeneratorInput<ProfileOperation, ProfileStrategy>
/** Plunge and contour use no stepdown or stepover (one pass at the chamfer depth). */
export type ChamferInput = GeneratorInput<ChamferOperation, ChamferStrategy, DrillCuttingParams>
