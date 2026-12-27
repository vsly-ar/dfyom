/**
 * The seam to toolpath generation (tasks 2.9/2.10): everything a generator needs for one plan
 * operation, resolved from the plan's own snapshot and copies, plus the input hash the toolpath
 * cache keys on. Doc: docs/modes/plan-v0.1.md#toolpath-generation-job (seam: "Implementation
 * (task 2.13)" in the same doc).
 *
 * `plan.toolpath.generate` (a `job`, src/core/toolpath/generate.ts) calls `planOperationInputs`
 * on the document it started with, maps each input with `toGeneratorInputs` and runs the
 * generators through the `WorkerPort` (docs/architecture/workers.md#toolpath-cache).
 */
import { clearingTool, coverWalls } from './cover-findings'
import { floorFinishOf, type FloorFinish } from './floor-finish'
import { isCoverPattern } from './passes/cover'
import { flooredPlanOperation } from './passes/floor-tool'
import type { Region } from '../geometry/2d/model'
import type { ToolpathTool } from '../toolpath/model'
import type { AppError } from '../../shared/errors/app-error'
import { fail, Ok, type AppResult, type Option } from '../../shared/result'
import {
  isStockEdgeId,
  roughingIdOf,
  roughingOwnerId,
  type Operation,
  type Part,
  type PartFrame,
} from '../design/operation'
import { reliefsOf } from '../design/relief-tools'
import { roughingSkin } from '../design/roughing'
import type { OperationKind, PartDTO } from '../design/part.dto'
import type { Direction } from '../geometry/face'
import type { Region2dPort } from '../geometry/2d/port'
import { keepUnlessTrapped } from '../geometry/2d/traps'
import type { Machine } from '../library/machine'
import type { SnapshotDTO } from '../library/snapshot'
import type { Stock } from '../library/stock'
import type { Tool } from '../library/tool'
import type { ProjectDoc } from '../project/document'
import { Quantity } from '../quantity/quantity'
import { recutAsCut } from './as-cut'
import { cutTest } from './cut'
import {
  evaluateOperation,
  planFindings,
  recommendedOf,
  type DecorSpec,
  type OperationEvaluation,
} from './evaluate'
import { stickoutSpare, toolStickout } from './stickout'
import { namedPlanMessages } from './labels'
import type { PassFeeds, ResolvedFeeds } from './feeds'
import type { PlanDTO, PlanOperationDTO, SetupDTO, SetupRotation } from './plan.dto'
import { setupDirection, setupRotation } from './setups'
import { surfacePlane } from './order'
import type { TiltGeometry } from '../geometry/plane'
import { CLAMPS_STATED } from '../toolpath/cache'
import type { TiltTruth } from '../toolpath/tilt'
import type { SlopeTruth } from '../toolpath/slope-truth'
import { setupTilt } from './setup-frame'
import { isLaserMark } from './aids'
import { keepsDerived } from './kept-plan'
import { cutterBefore } from './line-tools'
import { loadPlan, operationFrames, setupOf, type LoadedPlan } from './plan'
import { keepOutFrames, plannedCopies } from './planned-copies'
import {
  planEarlierCuts,
  planGeometry,
  planMaterialBands,
  planProfilesAfter,
  planRecesses,
  planTipRooms,
  planTabLifts,
  planThroughDepths,
  wallSlot,
  withoutCuts,
} from './through'
import type { MaterialBand, MaterialCover, TabLift } from '../geometry/through-depth'
import { airTrimFlag } from './flags'
import { hashJson } from './snapshot'
import { setupZero } from './alignment'
import { isLoopChamfer, type Vec2 } from '../geometry/model'
import { uncovered, type CutStretches } from '../geometry/cut-stretches'
import { coneOf, type ChamferRecesses, type ResolvedStrategy } from './strategy'
import type { TipRooms } from './tip-room'
import { wallsBeside } from '../geometry/edge-walls'
import type { LabelledPart, PartEdge } from '../geometry/part-edges'
import { cutAsCircle, edgesCutBefore } from './cut-edges'
import { edgeRunsOf, loopBevelsOf, partMeshOf, runsKey, type EdgeRuns } from './edge-runs'
import type { KeepOut } from '../toolpath/keep-out'
import type { EarlierCuts } from '../toolpath/requests/waste'
import { setupWorkholding } from './workholding/setup'
import { SINGLE_KINDS } from '../toolpath/inputs'
import {
  aidFootprint,
  aidGeometry,
  isAid,
  setupMap,
  setupToFace,
  stockSizeOf,
  type AidGeometry,
} from './aids'
import type { AidCapsule } from '../toolpath/widen-slot'
import type { TileClip } from '../toolpath/tile-clip'
import { standingHoles } from './pin-holes'
import { tileClipOf, tileDeferred } from './tiling'
import { bevelTerraces, settingsOf } from './passes/persisted'
import { planSizeAdjustment } from './fits'
import type { Rational } from '../quantity/rational'

/** One plan operation, ready for a generator. Lengths in mm, feeds in mm/min, speed in rpm. */
export interface PlanOperationInput {
  readonly planId: string
  readonly planOperationId: string
  readonly kind: OperationKind
  /** The design-snapshot operations it machines (drillings may share one). */
  readonly operations: readonly Operation[]
  readonly part: Part
  readonly stock: Stock
  readonly setup: {
    readonly id: string
    /** The part direction up to the spindle; generators get its face frame (task C3). */
    readonly direction: Direction
    /** Quarter turn about machine +Z; turns the toolpaths and moves the work zero (task C3). */
    readonly rotation: SetupRotation
    /**
     * The work zero in the setup frame (mm; alignment phase 1): the toolpaths are shifted by it.
     * Absent = the front-left corner of the up face (byte-identical toolpaths).
     */
    readonly zero?: Vec2
    readonly workOffset: 'G54'
    /**
     * Where the stock sits on the travel (DF198, setup frame mm from the travel's min ends); a
     * facing clipped to the work area follows it (DF256). Absent = not placed. In the hash
     * through the setup record.
     */
    readonly placement?: { readonly x?: number | undefined; readonly y?: number | undefined }
    /** Above Z0 (a tilted setup's: above the stock's highest point, SM-10c). */
    readonly clearanceHeight: number
    readonly retractHeight: number
    /**
     * Stock model SM-10c: a tilted setup's frame (`tiltGeometry`: the plane's frame at the corner
     * of the stock's footprint, Z0 on the plane); generators get it as their face frame. Absent =
     * an axis setup. Doc: docs/architecture/stock-model.md#sm-10c-implemented
     */
    readonly tilt?: TiltGeometry
  }
  /**
   * SM-10c: on a tilted setup, how deep a whole-plane facing earlier in the plan faced the plane
   * (mm): no material is left above w = −planeFaced, so a later operation starts there at the
   * latest. Absent = none.
   */
  readonly planeFaced?: number
  /**
   * SM-10h: on a tilted setup, the truth before the operation (the earlier setups and the setup's
   * earlier operations, `tiltTruth`), set by `ensureToolpath` before the request is built: no operation starts above its material. Not in
   * the hash: the chained `inputHash` covers the earlier operations. Absent = the stock box.
   */
  readonly tiltTruth?: TiltTruth
  /**
   * DF280 slice 2: on an axis setup, the truth before a pocket or facing that is sloped or follows
   * a sloped operation on its face (`readsSlopeTruth`), set by `ensureToolpath` as `tiltTruth`:
   * its clearing and slope finish skip what earlier operations cut. Not in the hash (the chained
   * `inputHash` covers the earlier operations). Absent = the claims.
   */
  readonly slopeTruth?: SlopeTruth
  /** The tool copy and its id in the plan's snapshots (`Toolpath.tool`). */
  readonly tool: Tool
  readonly toolSnapshotId: string
  readonly stickout: number
  /** Minimum stickout (mm, DF130, `OperationEvaluation.stickoutNeeded`); not in the hash. */
  readonly stickoutNeeded?: number
  /** The recommended stickout (mm) when another one is set; not in the hash. */
  readonly recommendedStickout?: number
  /** Every applicable field resolved (unresolved ones fail with `plan.check` first). */
  readonly feeds: ResolvedFeeds
  /**
   * Each derived pass's own feeds (PW3, `OperationEvaluation.passFeeds`): what the passes'
   * generators read. Doc: docs/plans/proposal-plan-workbench.md#per-pass-feeds
   */
  readonly passFeeds: readonly PassFeeds[]
  readonly strategy: ResolvedStrategy
  /**
   * FR1: the size adjustment its pockets and profiles are cut with (exact mm, wanted − measured;
   * a roughing operation's its owner's, `planSizeAdjustment`); absent = 0. With the written limits
   * it gives the cut size (docs/modes/fits.md#model). In the hash through the chain.
   */
  readonly sizeAdjustment?: Rational
  /**
   * PW14: a decorative operation's (`<op>_<type>`) pass and resolved params (its seed included);
   * absent on every other operation. In the hash through its settings.
   */
  readonly decor?: DecorSpec
  readonly machine: Option<Machine>
  /**
   * Through profiles (DF50) and through holes (DF61) over material an earlier setup of the plan
   * cleared from the opposite face: the material each cuts (mm) by design operation id
   * (`planThroughDepths`). Absent or not listed = the stock extent.
   */
  readonly throughDepths?: ReadonlyMap<string, number>
  /**
   * DF953: how far the bottom at a tabbed profile's tabs lies above the level its slot is cut to
   * (mm) by design operation id (`planTabLifts`); a skinned one's, its skin's lift (DF964). Absent
   * or not listed = 0.
   */
  readonly tabLifts?: ReadonlyMap<string, TabLift>
  /**
   * A chamfer's: the walls around it as this plan's order leaves them (`planRecesses`, DF709);
   * one not listed has none. Absent = the design's order.
   */
  readonly recesses?: ChamferRecesses
  /**
   * DF886: a chamfer's: what the cuts before it in this plan's order leave its tip below the bevel
   * (`planTipRooms`); one not listed has none. Absent = none (no tip offset).
   */
  readonly tipRooms?: TipRooms
  /**
   * RE6: a chamfer's or fillet's: the edges each of its design operations breaks, from the
   * evaluation of the plan's part (`edgeRunsOf`). In its own hash, not the chain. Absent = the part
   * was not evaluated. Doc: docs/modes/edge-chamfers.md#edges-in-the-plan
   */
  readonly edges?: EdgeRuns
  /**
   * RE7: with `edges`: the hash without them, as before 0.6.70, and whether the toolpath of that
   * hash cut the same bevel. Doc: docs/modes/run-operations.md#a-chamfer-cut-by-an-earlier-version
   */
  readonly older?: { readonly inputHash: string; readonly same: boolean }
  /**
   * DF1344: where a wall stands nearer to an edge than the bevel is wide: how much deeper than its
   * usual ring the V-bit may go for its stickout (`drop`, mm), and the setup's workholding, which it
   * keeps off there; absent = no such wall. With `edges` in the hash.
   * Doc: docs/modes/edge-chamfers.md#up-to-the-wall
   */
  readonly atWall?: { readonly drop: number; readonly keepOut?: KeepOut }
  /** RE7: with `edges`: the finished part from the same evaluation (its design is in the hash). */
  readonly partMesh?: LabelledPart
  /**
   * The material earlier cuts of the plan left over the region of a facing, pocket or profile
   * (DF61, `planMaterialBands`): its toolpath skips the passes that lie wholly in air. Absent =
   * the raw stock from the cut's start level to its floor. A pocket's carries its partial
   * coverage too (`MaterialCover.partial`).
   */
  readonly material?: MaterialCover
  /**
   * A drilling's material bands by design operation id (DF61 follow-up): a hole whose whole disc
   * earlier cuts cleared below its `on` level starts its cycle on the material. Absent or not
   * listed = from its `on` level. A recut chamfer's (DF135 C4 follow-up): its as-cut bevel's
   * depth as the top.
   */
  readonly materials?: ReadonlyMap<string, MaterialBand>
  /** DF1167: per recut chamfer in `materials` cut along its edges: the stretches the run cut. */
  readonly cutBefore?: ReadonlyMap<string, CutStretches>
  /**
   * The setup's workholding as zones a facing or pocket keeps out of (WH-D, footprints in the
   * WCS); absent for other kinds and setups without obstacles.
   * Doc: docs/modes/workholding.md#keep-out-in-toolpaths
   */
  readonly keepOut?: KeepOut
  /**
   * Stock and part PF6: in a plan of several parts (whose `part` has no frame), the frame of the
   * part this operation belongs to: where its sides open into the waste (PF3). Absent = `part`'s.
   * Doc: docs/plans/proposal-stock-and-part.md#implementation-pf6
   */
  readonly partFrame?: PartFrame
  /**
   * PF6 (DF917): the frames of the other parts on the shared stock (planned with it or left
   * out): a facing's or pocket's reach into the waste keeps out of them. Absent = none.
   */
  readonly otherFrames?: readonly PartFrame[]
  /**
   * DF970: what runs cut before in another version (DF135 C4), for where the part's tabs and skins
   * end (`frameWaste`); absent = nothing. In the hash by the recut units.
   */
  readonly earlierCuts?: EarlierCuts
  /**
   * DF998: a framed part's facing: the profiles the plan cuts after it (`planProfilesAfter`), over
   * whose tabs and skins it may run past the frame. In its own hash. Absent = none.
   */
  readonly cutAfter?: readonly string[]
  /**
   * AC7b: an adaptive through outside roughing profile (`widens`): the setup's alignment aids as
   * capsules in the face frame, which its widened slot keeps out of (with `keepOut`, its setup's
   * workholding). Absent for every other operation (their hashes unchanged).
   * Doc: docs/plans/proposal-adaptive-clearing.md#ac7b-implementation-notes
   */
  readonly widenAids?: readonly AidCapsule[]
  /**
   * An alignment aid's geometry in the face frame (S14): a registration hole's centre and Ø (a
   * through drilling), a witness mark's line or spot at its V-bit depth. Absent for every other.
   * Doc: docs/modes/alignment.md#implementation-slice-2
   */
  readonly aid?: AidGeometry
  /**
   * A pocket machined after its roughing pocket (DF108 patterns, DF122 pockets): the roughing's
   * tool radius, corner radius and stock to leave, so the pocket cuts only the rest. Absent
   * without an earlier roughing.
   * Doc: docs/modes/roughing.md#rest-by-the-operation
   */
  readonly restAfter?: RoughingReach
  /**
   * DF122: a roughing pocket's floor margin (mm, > 0): it stops this much above its floor.
   * Absent = 0 (to the floor). Doc: docs/modes/roughing.md#stock-to-leave-wall-and-floor
   */
  readonly roughingFloor?: number
  /** DF280: the stock a sloped floor's clearing leaves on the slope (normal, mm). */
  readonly slopeLeave?: number
  /**
   * DF1455: the radius (mm) of the slope pass's tool, on a sloped facing of a framed part: how far
   * past the frame that tool cuts, so its clearing takes the waste there.
   */
  readonly slopeReach?: number
  /** FP1: what a facing leaves for its floor pass of another tool (floor-finish.ts). */
  readonly floorFinish?: FloorFinish
  /** FP1: that pass's own operation (`<op>_floor`): the floor level alone. */
  readonly floorOnly?: true
  /** FP6: what stands beside a facing whose floor pass is a covering pattern (cover-findings.ts). */
  readonly coverWalls?: Region
  /** FP6: with `floorOnly`: the tool that cleared the facing. */
  readonly clearing?: Pick<ToolpathTool, 'diameter' | 'cornerRadius'>
  /**
   * A clone group (hardening DF146) of a kind cut one operation at a time (facing, pocket,
   * profile, Line): each instance's own `material`, `restAfter` and `roughingFloor` by design
   * operation id (the fields above are the first instance's). Absent for one operation.
   * Doc: docs/modes/features.md#implementation-df146
   */
  readonly instances?: ReadonlyMap<string, InstanceInput>
  /**
   * DF147 SL4: a one-sided chamfer along a through Line: the Ø of the tool that cuts the Line's
   * slot in this plan (its wall is half of it from the line); absent = the design's cutter.
   * Doc: docs/modes/engraved-patterns.md#one-sided-chamfer-along-a-line
   */
  readonly edgeSlot?: number
  /**
   * DF601: a loop chamfer's bevel roughing (edge-chamfers.md § Roughing a wide bevel): on the
   * roughing operation (`role` rough) its terraces' stepdown, stepover and stock to leave; on the
   * chamfer after it (`finish`) the same with the roughing tool's Ø. Absent otherwise.
   */
  readonly bevelRough?: BevelRoughInput
  /**
   * Tiling: the tile's owned range and reach in its WCS (absent = not tiled, or an aid); the
   * toolpath is clipped to it (docs/modes/tiling.md#ownership-and-clipping).
   */
  readonly tileClip?: TileClip
  /** SE-c: cut tile by tile (`toGeneratorInputs` sets it): no side passes, whose returns a clip cuts. */
  readonly tiled?: true
  /**
   * Already cut (DF135, its design operations are marked in Design, docs/modes/cut-state.md):
   * generated (later operations and the links read its removal) but left out of the program.
   * Not in the hash.
   */
  readonly cut?: true
  /** The operation before it in the machining order (where the tool starts); none for the first. */
  readonly previousPlanOperationId?: string
  /**
   * Hash of every input, chained over the machining order (position and every earlier
   * operation, since an operation starts where the previous one ended), plus the plan's part,
   * plan operation, used copies, setup): a changed
   * input marks a cached toolpath stale.
   */
  readonly inputHash: string
  /**
   * SM-13 (hardening DF419): the generator's own key, the chained hash without what only the
   * air-cut trim reads (`truthKey`). Equal to `inputHash` for an operation the trim never
   * touches; a facing's, pocket's or profile's `inputHash` adds the truth key, so a trim is never served
   * from the cache after the truth it was proven on changed, while its generation stays cached.
   */
  readonly generationHash: string
}

/**
 * SM-13 (hardening DF419): what the air-cut trim reads from the truth before an operation beyond
 * the earlier operations' toolpaths (the chain): the as-cut stamps' source (the recut units'
 * as-cut runs, C4) and whether the trim is on. A cut mark without a changed geometry changes
 * nothing the trim reads (the planned cut is the cut), so it keeps every toolpath (DF135). Doc:
 * docs/architecture/stock-model.md#air-cut-trimming-sm-13
 */
export function truthKey(part: PartDTO): string {
  return hashJson({ stamps: recutAsCut(part), airTrim: airTrimFlag.on })
}

/** The operation kinds the air-cut trim may change (SM-13): their hash adds the truth key. */
const trimmedKind = (kind: OperationKind): boolean =>
  kind === 'facing' || kind === 'pocket' || kind === 'profile'

/**
 * AC7b: an adaptive through `outside` roughing profile, whose slot widens into the offcut (its
 * input then carries its setup's workholding and aids).
 * Doc: docs/plans/proposal-adaptive-clearing.md#ac7b-implementation-notes
 */
export function widens(e: Pick<OperationEvaluation, 'kind' | 'ops' | 'strategy'>): boolean {
  return (
    e.kind === 'profile' &&
    e.strategy.kind === 'profile' &&
    e.strategy.clearing === 'adaptive' &&
    e.ops.some(
      (o) =>
        o.kind === 'profile' && o.roughing === true && o.side === 'outside' && o.depth.isNone(),
    )
  )
}

/**
 * AC7b: the alignment aids of `setup` (its plan operations') as capsules in its face frame, and
 * the registration holes of earlier setups it aligns on: dowels stand there (DF812).
 */
function setupAidCapsules(plan: LoadedPlan, setup: SetupDTO): AidCapsule[] {
  const stock = stockSizeOf(plan)
  const pins = standingHoles(plan, setup).map((h): AidCapsule => {
    const at = setupToFace(setup, stock, setupMap(h.setup, setup, stock)(h.aid.center))
    return { id: h.op.id, a: at, b: at, r: h.aid.diameter / 2 }
  })
  const own = setup.operations.flatMap((o): AidCapsule[] => {
    if (o.aid === undefined) return []
    const f = aidFootprint(o.aid)
    return [
      {
        id: o.id,
        a: setupToFace(setup, stock, f.a),
        b: setupToFace(setup, stock, f.b),
        r: f.r,
      },
    ]
  })
  return [...own, ...pins]
}

/** One clone instance's own inputs (DF146, `PlanOperationInput.instances`). */
export interface InstanceInput {
  readonly material?: MaterialCover
  readonly restAfter?: RoughingReach
  readonly roughingFloor?: number
}

/**
 * DF1132: a stock's flatness picks where Z is touched off, never a toolpath
 * (docs/architecture/library.md#flatness-df1132).
 */
function withoutFlatness(s: SnapshotDTO): SnapshotDTO {
  if (s.kind !== 'stock' || s.values.shape !== 'block') return s
  if (s.values.flatness === undefined) return s
  const { flatness: _, ...values } = s.values
  return { ...s, values }
}

/**
 * What a roughing pocket cleared, by its tool and stock to leave (DF122, mm): the generator's
 * `RestAfter` with the floor margin, which becomes `floorDepth` once the pocket's depth is known.
 */
export interface RoughingReach {
  readonly radius: number
  readonly cornerRadius: number
  readonly wall: number
  readonly floor: number
}

type PlanFinding = ReturnType<typeof planFindings>[number]

/** DF1455: `slopeReach` of a sloped facing's clearing; nothing for any other operation. */
function slopeReachOf(plan: LoadedPlan, op: PlanOperationDTO): { readonly slopeReach?: number } {
  if (settingsOf(plan.dto, op).slopeLeave === undefined) return {}
  const id = op.designOperationIds[0] ?? ''
  const design = plan.part.operations.find((o) => o.id === id)
  if (design?.kind !== 'facing' || operationFrames(plan, id).frame === undefined) return {}
  const finish = plan.operations.find((o) => o.id === `${op.id}_slope`)
  const tool = finish?.tool === undefined ? undefined : plan.tools.get(finish.tool)
  return tool === undefined ? {} : { slopeReach: tool.diameter.canonical / 2 }
}

/**
 * Whether an error finding refuses the `wanted` operations: its own operation, else every
 * operation of its setup (`params.setupId`), else every operation (DF305, as the per-setup export
 * check `setupExportBlocked`).
 */
function refuses(plan: LoadedPlan, f: PlanFinding, wanted: (id: string) => boolean): boolean {
  if (f.planOperationId !== undefined) return wanted(f.planOperationId)
  const setupId = f.params['setupId']
  if (setupId === undefined) return true
  const setup = plan.setups.find((s) => s.id === setupId)
  return setup === undefined || setup.operations.some((o) => wanted(o.id))
}

/** D4: error findings as one failure that names the operation ("Pocket 1 (op3): no tool assigned"). */
function findingsError(
  plan: LoadedPlan,
  findings: readonly PlanFinding[],
  where: string,
): AppResult<never> {
  const errors = namedPlanMessages(plan.dto, findings)
  const first = errors[0]!
  return fail(first.code === 'plan.order' ? 'plan.order' : 'plan.check', first.message, {
    issues: errors.map((f) => ({
      path: [f.planOperationId ?? plan.dto.id, ...(f.field === undefined ? [] : [f.field])],
      rule: f.rule,
      message: f.message,
      params: f.params,
    })),
    where,
    data: { planId: plan.dto.id },
  })
}

/**
 * DF305: the listed plan operations (all by default) split by their error findings as
 * `planOperationInputs` refuses them: `ready` have none, `skipped` carry their own failure.
 * Doc: docs/modes/plan-v0.1.md#toolpath-generation-job
 */
export function planErrorSplit(
  doc: ProjectDoc,
  planId: string,
  planOperationIds?: readonly string[],
  port?: Region2dPort,
): AppResult<{ ready: string[]; skipped: { planOperationId: string; error: AppError }[] }> {
  const where = 'planErrorSplit'
  const loaded = loadPlan(doc, planId, where)
  if (loaded.isErr()) return loaded
  const plan = loaded.unwrap()
  const errors = planFindings(plan, undefined, port).filter((f) => f.severity === 'error')
  const ready: string[] = []
  const skipped: { planOperationId: string; error: AppError }[] = []
  // every plan operation, tile copies (DF184) included, as `planOperationInputs` by default
  const ops = plan.setups.flatMap((s) => s.operations)
  for (const id of planOperationIds ?? ops.map((o) => o.id)) {
    // a tile copy is refused with tile 1's operation
    const of = ops.find((o) => o.id === id)?.tileOf
    const own = errors.filter((f) => refuses(plan, f, (o) => o === id || o === of))
    if (own.length === 0) ready.push(id)
    else skipped.push({ planOperationId: id, error: findingsError(plan, own, where).unwrapErr() })
  }
  return Ok({ ready, skipped })
}

/** A setup's workholding as zones a toolpath keeps out of; undefined without items. */
const zonesOf = (h: ReturnType<typeof setupWorkholding>): KeepOut | undefined =>
  h.prisms.length === 0
    ? undefined
    : {
        zones: h.prisms.map((p) => ({ itemId: p.itemId, footprint: p.footprint, zMax: p.zMax })),
        margin: h.margin,
      }

/** DF1344: whether a wall stands beside `runs` nearer than bevel `id` is wide. */
function wallNearer(
  plan: LoadedPlan,
  id: string,
  runs: readonly PartEdge[],
  port: Region2dPort | undefined,
): boolean {
  if (!runs.some((r) => r.beside !== undefined)) return false
  const g = planGeometry(plan, port).get(id)
  if (g?.kind !== 'chamfer' || !isLoopChamfer(g) || g.radius !== undefined) return false
  return wallsBeside(runs, g.width) !== undefined
}

/**
 * Inputs of the listed plan operations (all by default), in machining order. Error findings of
 * the plan (`plan.check`, `plan.order`) for those operations (or their setups, or the whole plan)
 * fail with their code; with the 2D port these include the part's shape checks (`tabOutside`, …),
 * as `plan.warning.list` shows them.
 */
export function planOperationInputs(
  doc: ProjectDoc,
  planId: string,
  planOperationIds?: readonly string[],
  port?: Region2dPort,
  /**
   * DF691: earlier plan operations that are not known to be cut: the inputs are those of the plan
   * without their cuts (the material bands, a roughing's rest, a faced plane); through depths stay
   * (they only end a cut sooner). Their hashes are their own.
   */
  absent: ReadonlySet<string> = new Set(),
): AppResult<PlanOperationInput[]> {
  const loaded = loadPlan(doc, planId, INPUTS)
  if (loaded.isErr()) return loaded
  const plan = loaded.unwrap()
  const compute = (ids: readonly string[] | undefined) =>
    computeInputs(doc.plans[planId], plan, ids, port, absent)
  if (absent.size > 0 || !keepsDerived(plan)) return compute(planOperationIds)
  // DF1212: once per committed plan, evaluation of its part and state of the trim: every toolpath
  // query and the pending changes ask for them after each edit
  const mesh = partMeshOf(doc.plans[planId])
  const one = (ids: readonly string[] | undefined) => {
    const sub = JSON.stringify([ids ?? null, airTrimFlag.on])
    const known = keptInputs.get(plan)?.get(port)?.get(sub)
    if (known !== undefined && known.mesh === mesh) return known.inputs
    return keepUnlessTrapped(
      port,
      () => compute(ids),
      (inputs) => {
        let byPort = keptInputs.get(plan)
        if (byPort === undefined) keptInputs.set(plan, (byPort = new Map()))
        let bySub = byPort.get(port)
        if (bySub === undefined) byPort.set(port, (bySub = new Map()))
        bySub.set(sub, { mesh, inputs })
      },
    )
  }
  const all = one(undefined)
  // without an error finding the listed ones are those of the whole plan; with one, only an error
  // of the listed operations refuses them
  if (all.isErr()) return planOperationIds === undefined ? all : one(planOperationIds)
  return Ok(
    all
      .unwrap()
      .filter(
        (i) => planOperationIds === undefined || planOperationIds.includes(i.planOperationId),
      ),
  )
}

const INPUTS = 'planOperationInputs'

const keptInputs = new WeakMap<
  LoadedPlan,
  Map<
    Region2dPort | undefined,
    Map<
      string,
      {
        /** The evaluated part the inputs were made with (its edges and mesh, edge-runs.ts). */
        readonly mesh: ReturnType<typeof partMeshOf>
        readonly inputs: AppResult<PlanOperationInput[]>
      }
    >
  >
>()

function computeInputs(
  dto: PlanDTO | undefined,
  plan: LoadedPlan,
  planOperationIds: readonly string[] | undefined,
  port: Region2dPort | undefined,
  absent: ReadonlySet<string>,
): AppResult<PlanOperationInput[]> {
  const asked = (id: string) => planOperationIds === undefined || planOperationIds.includes(id)
  // tiling (DF184): a tile copy is tile 1's operation in its own setup (docs/modes/tiling.md#model)
  const copies = new Map<string, { op: PlanOperationDTO; setup: SetupDTO }[]>()
  for (const s of plan.setups)
    for (const o of s.operations)
      if (o.tileOf !== undefined && asked(o.id))
        copies.set(o.tileOf, [...(copies.get(o.tileOf) ?? []), { op: o, setup: s }])
  const wanted = (id: string) => asked(id) || copies.has(id)
  // DF234 LZ4: a laser mark has no inputs, and its errors stop the export, never a milled toolpath
  const lasers = new Set(
    plan.setups.flatMap((s) => s.operations.filter(isLaserMark).map((o) => o.id)),
  )
  const errors = planFindings(plan, undefined, port).filter(
    (f) =>
      f.severity === 'error' && !lasers.has(f.planOperationId ?? '') && refuses(plan, f, wanted),
  )
  if (errors.length > 0) return findingsError(plan, errors, INPUTS)
  // another tile's copy of an operation says nothing about the cut in this one's tile
  const notCut = new Set(
    plan.setups
      .filter((s) => s.tile === undefined || s.operations.some((o) => asked(o.id)))
      .flatMap((s) => s.operations.flatMap((o) => (absent.has(o.id) ? o.designOperationIds : []))),
  )
  const before = notCut.size === 0 ? plan : withoutCuts(plan, notCut)
  const absentKey = absent.size === 0 ? undefined : [...absent].sort()
  const length = (dto: Parameters<typeof Quantity.fromDTO>[0]) =>
    Quantity.fromDTO(dto).mapOr(0, (q) => q.canonical)
  const out: PlanOperationInput[] = []
  const setupInput = (own: SetupDTO) => {
    const zero = setupZero(plan, own, port)
    const moved = zero[0] !== 0 || zero[1] !== 0
    // the clearance height follows the workholding unless the user set it (WH-C)
    const holding = setupWorkholding(own, plan)
    // SM-10c: a tilted setup's frame; its clearance counts from the stock's highest point
    const tilt = setupTilt(own, plan)
    const setup = {
      id: own.id,
      direction: setupDirection(own),
      rotation: setupRotation(own),
      ...(moved ? { zero } : {}),
      workOffset: own.workOffset,
      ...(own.placement === undefined ? {} : { placement: own.placement }),
      clearanceHeight: holding.clearance + (tilt?.top ?? 0),
      retractHeight: length(own.retractHeight),
      ...(tilt === undefined ? {} : { tilt }),
    }
    return { zero, moved, holding, setup }
  }
  const setupHash = (own: SetupDTO, s: ReturnType<typeof setupInput>) => ({
    ...own,
    operations: undefined,
    // PW4: an operation's own passes enter through its settings (planOperation), so editing one
    // operation's pass keeps the others' hashes
    passes: undefined,
    alignment: undefined,
    zero: s.moved ? s.zero : undefined,
    workholding: undefined,
    retraction: undefined,
    clampHeight: undefined,
    moduleOff: undefined,
    zeroTool: undefined,
    workholdingMargin: undefined,
    clearanceHeightSet: undefined,
    ...(s.holding.clearanceFrom === undefined ? {} : { clearance: s.holding.clearance }),
  })
  // Chained over the machining order: an operation starts where the previous one ended, so its
  // hash covers its position and everything before it. The whole part (`on` surfaces and
  // formulas depend on other operations) enters by its hash, taken once: hashing it per plan
  // operation made every export quadratic in operations (hardening P4).
  // DF135: the already-cut list only leaves operations out of the program, so their toolpaths
  // (and every later one) stay cached when it changes
  // C4: except the as-cut operations of recut units (their removal shapes the toolpaths; only
  // when there are any, so every other plan keeps its hashes)
  const recut = recutAsCut(plan.dto.design.part)
  // PF6: the frames of the parts planned together and of those left out (only when there are any,
  // so every other plan keeps its hashes)
  const beside = plannedCopies(plan, port)
  const frames =
    plan.dto.design.parts === undefined && plan.dto.design.others === undefined
      ? undefined
      : {
          parts: plan.dto.design.parts?.map((p) => p.taken.frame ?? null),
          others: plan.dto.design.others,
          // DF1451: only when a planned part has copies, as above
          ...(beside.every((c) => c.length === 0) ? {} : { copies: beside }),
        }
  // DF971: cut operations in a setup after work still to be cut: skins there count them as gone
  const isCut = cutTest(plan.dto.design.part)
  const firstUncut = plan.setups.findIndex((s) => s.operations.some((o) => !isCut(o)))
  const cutLater = plan.setups.flatMap((s, i) =>
    firstUncut < 0 || i <= firstUncut
      ? []
      : s.operations.filter(isCut).flatMap((o) => o.designOperationIds),
  )
  const part = hashJson({
    ...plan.dto.design.part,
    alreadyCut: undefined,
    alreadyCutMarks: undefined,
    ...(Object.keys(recut).length === 0 ? {} : { recut }),
    ...(frames === undefined ? {} : { frames }),
    ...(cutLater.length === 0 ? {} : { cutLater }),
  })
  // a relief's size comes from the tool of its own operation, whose other readers (a chamfer, a
  // pocket beside it) hash only their own: it joins every operation's key
  const reliefs = plan.part.operations.flatMap((o) => {
    const r = reliefsOf(o)
    return r === undefined ? [] : [[o.id, r.toolRadius ?? null]]
  })
  // SM-13 (DF419): a facing's, pocket's or profile's served key adds what its trim reads from the truth
  const truth = truthKey(plan.dto.design.part)
  const edgeRuns = edgeRunsOf(dto)
  const partMesh = partMeshOf(dto)
  const loopBevels = loopBevelsOf(dto)
  let chain = ''
  let previous: string | undefined
  // SM-10c: per user plane, the deepest whole-plane facing so far in machining order
  const faced = new Map<string, number>()
  const byId = new Map(plan.part.operations.map((o) => [o.id, o]))
  plan.operations.forEach((op, index) => {
    const own = setupOf(plan, op.id)
    const { zero, moved, holding, setup } = setupInput(own)
    const planeFaced = own.plane === undefined ? undefined : faced.get(own.plane)
    if (own.plane !== undefined)
      for (const id of op.designOperationIds) {
        const o = byId.get(id)
        if (notCut.has(id)) continue
        if (o?.kind === 'facing' && surfacePlane(o.on, byId, plan.part.planes) === own.plane)
          faced.set(own.plane, Math.max(faced.get(own.plane) ?? 0, o.depth.canonical))
      }
    // FR1: a roughing operation's comes from its owner's walls pass, outside its own settings
    const sizeAdjustment = planSizeAdjustment(plan, op)
    const used = plan.dto.snapshots
      .filter(
        (s) => s.id === op.tool || s.id === plan.dto.design.part.stock || s.id === plan.dto.machine,
      )
      .map(withoutFlatness)
    // DF950: a bevel roughing's terraces follow the V-bit cut after it
    const finish =
      settingsOf(plan.dto, op).bevelRough?.role === 'rough' ? bevelFinisher(plan, op) : undefined
    // DF1243: a slope's stepdown, stepover and order also follow the feeds of the finish after it
    const slopeCut =
      settingsOf(plan.dto, op).slopeLeave === undefined
        ? undefined
        : evaluateOperation(
            plan,
            op,
            undefined,
            undefined,
            undefined,
            port,
          ).feedsInput.mapOr<object>({}, (f) => ({
            ...f.slopePair,
            seconds: undefined,
            before: undefined,
          }))
    // FP1: what the facing leaves follows the floor pass after it
    const floorFinish = floorFinishOf(plan, op, port)
    chain = hashJson({
      previous: chain,
      index,
      part,
      ...(reliefs.length === 0 ? {} : { reliefs }),
      // the Z reference (DF69) moves only the exported program, never the toolpath
      // the drawing's dimension layout (PW9) is not a toolpath input
      planOperation: { ...op, zRef: undefined, drawing: undefined, stickout: undefined },
      // DF945: the stickout it runs with, set or recommended: the feeds read it, and it follows the
      // tool's other operations and the clamps (docs/modes/plan-v0.1.md#stickout-in-the-plan-df945)
      stickout:
        op.tool === undefined
          ? undefined
          : toolStickout(plan, op.tool, port).mapOr<number | undefined>(
              undefined,
              (s) => s.stickout,
            ),
      settings: settingsOf(plan.dto, op),
      snapshots: used,
      // the links (DF64) change only the exported program, never the toolpaths;
      // S5: the resolved zero, not the points (docs/modes/alignment.md#implementation-slice-1);
      // workholding enters through the clearance height and region operations' own hash only, so
      // moving a clamp regenerates facings and pockets, not every operation (WH-D)
      setup: setupHash(own, { zero, moved, holding, setup }),
      // strategy defaults depend on the unit system (e.g. overshoot 1 mm vs 0.04")
      units: plan.units,
      ...(sizeAdjustment === undefined ? {} : { sizeAdjustment: sizeAdjustment.toString() }),
      ...(finish === undefined
        ? {}
        : { bevelFinish: { ...coneOf(finish.tool), tipOffset: finish.tipOffset } }),
      ...(slopeCut === undefined ? {} : { slopeCut }),
      ...(floorFinish === undefined ? {} : { floorFinish }),
    })
    const previousPlanOperationId = previous
    previous = op.id
    if (!wanted(op.id)) return
    // DF709: a chamfer keeps off the walls that cuts not known to be made would have taken
    const chamfers = op.designOperationIds.some((id) => byId.get(id)?.kind === 'chamfer')
    const e = evaluateOperation(chamfers ? before : plan, op, undefined, undefined, undefined, port)
    const ownRuns =
      !chamfers || edgeRuns === undefined
        ? []
        : e.ops.flatMap((o) => {
            const runs = edgeRuns.get(o.id)
            return runs === undefined ? [] : [[o.id, runs] as const]
          })
    // DF1167: what the mark of a chamfer cut again says of its edges
    const marks = ownRuns.flatMap(([id]) => {
      const known = edgesCutBefore(plan.dto.design.part, id)
      return known === undefined ? [] : [[id, known] as const]
    })
    const drop =
      own.plane === undefined && ownRuns.some(([id, runs]) => wallNearer(plan, id, runs, port))
        ? stickoutSpare(plan, op, port)
        : undefined
    const atWallIn = (h: ReturnType<typeof setupInput>['holding']) => {
      const keepOut = zonesOf(h)
      return drop === undefined
        ? {}
        : { atWall: { drop, ...(keepOut === undefined ? {} : { keepOut }) } }
    }
    // DF1318: the tool of a recut Line's groove (`asCutTops`), when the mark names another one than
    // the design's: no other part of the hash has the mark
    const grooves = e.ops.flatMap((o) => {
      const by = o.kind === 'line' ? cutterBefore(plan.dto.design.part, o.id) : undefined
      const own = by === undefined ? undefined : planGeometry(plan, port).get(o.id)
      return own?.kind !== 'line' || JSON.stringify(own.cutter) === JSON.stringify(by)
        ? []
        : [[o.id, by] as const]
    })
    const served = (plain: string, clamped: boolean, atWall: ReturnType<typeof atWallIn>) => {
      const before = grooves.length === 0 ? plain : hashJson({ key: plain, grooves })
      const withAbsent = (key: string) =>
        absentKey === undefined ? key : hashJson({ key, absent: absentKey })
      const key =
        ownRuns.length === 0
          ? before
          : hashJson({
              key: before,
              edges: ownRuns.map(([id, runs]) => [id, runsKey(runs)]),
              ...(marks.length === 0 ? {} : { cutBefore: marks }),
              ...atWall,
            })
      const generationHash = withAbsent(key)
      const inputHash = trimmedKind(e.kind) ? hashJson({ generationHash, truth }) : generationHash
      // DF1157: outside the hash: it changes no cut, and no toolpath unless setups are trusted
      const mark = clamped ? CLAMPS_STATED : ''
      const older = {
        inputHash: withAbsent(before),
        same: drop === undefined && e.ops.every((o) => loopBevels?.has(o.id) === true),
      }
      return {
        generationHash: generationHash + mark,
        inputHash: inputHash + mark,
        ...(ownRuns.length === 0 ? {} : { older }),
      }
    }
    // SM-10c: the axis analyses (through depths, material bands) leave a plane's operations out
    const tilted = setup.tilt !== undefined
    const through = tilted ? new Map<string, number>() : planThroughDepths(plan, port)
    const throughDepths = new Map<string, number>()
    const tabLifts = new Map<string, TabLift>()
    for (const o of e.ops) {
      // DF122 R4: a through roughing profile stops above the material its owner cuts through
      const d = through.get(o.kind === 'profile' && o.roughing === true ? o.roughingOf! : o.id)
      if (d !== undefined) throughDepths.set(o.id, d)
      const lift = tilted ? undefined : planTabLifts(plan, port).get(o.id)
      if (lift !== undefined) tabLifts.set(o.id, lift)
    }
    // facings, pockets, profiles and Lines machine one design operation each (a recut Line's
    // material top: DF135 C4 follow-up)
    const material =
      !tilted &&
      (e.kind === 'facing' || e.kind === 'pocket' || e.kind === 'profile' || e.kind === 'line')
        ? planMaterialBands(before, port).get(e.ops[0]?.id ?? '')
        : undefined
    const materials = new Map<string, MaterialBand>()
    const cutBefore = new Map<string, CutStretches>()
    // per hole, and per chamfer (a recut chamfer's bevel already cut: DF135 C4 follow-up)
    if (!tilted && (e.kind === 'drilling' || e.kind === 'chamfer'))
      for (const o of e.ops) {
        const m = planMaterialBands(before, port).get(o.id)
        if (m === undefined) continue
        // DF1167: the old bevel stands only on the edges the mark says the run cut
        const known = o.kind === 'chamfer' ? edgesCutBefore(plan.dto.design.part, o.id) : undefined
        if (known !== undefined) {
          const runs = edgeRuns?.get(o.id)?.map((r) => r.points)
          if (runs === undefined ? known !== null && known.whole !== true : known === null) continue
          if (runs !== undefined && known !== null) {
            const circle = cutAsCircle(
              { operations: e.ops, strategy: e.strategy },
              o.id,
              plan.part.operations,
            )
            if (circle && uncovered(runs, known).some((r) => r.length > 0)) continue
            if (!circle) cutBefore.set(o.id, known)
          }
        }
        materials.set(o.id, m)
      }
    // AC7b: an adaptive through outside roughing profile widens its slot into the offcut, kept
    // out of the workholding and the aids
    const widening = !tilted && widens(e)
    // EB3b: a stock outline's bevel lifts over the workholding
    const stockEdge =
      e.kind === 'chamfer' && e.ops.some((o) => o.kind === 'chamfer' && isStockEdgeId(o.edgeOf))
    const keepOutOf = (h: typeof holding): KeepOut | undefined =>
      e.kind === 'facing' ||
      e.kind === 'pocket' ||
      e.kind === 'surfaceFinish' ||
      widening ||
      stockEdge
        ? zonesOf(h)
        : undefined
    const keepOut = keepOutOf(holding)
    const widenAids = widening ? setupAidCapsules(plan, own) : undefined
    // no error findings: tool, stickout and feeds are present
    const toolSnapshotId = op.tool!
    const aid =
      op.aid === undefined
        ? undefined
        : aidGeometry(
            plan,
            own,
            op.aid,
            e.strategy.kind === 'chamfer' ? e.strategy.cutDepth : undefined,
          )
    const rests = e.kind === 'pocket' || e.kind === 'profile'
    const restAfter = rests ? roughingBefore(plan, e.ops[0], index, notCut, port) : undefined
    // DF122: a roughing pocket or profile (R4) leaves its margins: the wall as its finishing
    // allowance
    const leave = rests ? roughingLeave(plan, e.ops[0], port) : undefined
    const strategy =
      leave !== undefined && (e.strategy.kind === 'pocket' || e.strategy.kind === 'profile')
        ? { ...e.strategy, finishAllowance: leave.wall }
        : e.strategy
    // DF146: a clone group cut one operation at a time keeps each instance's own material and
    // roughing rest (the fields above are the first's)
    const instances =
      e.ops.length > 1 && SINGLE_KINDS.has(e.kind)
        ? new Map(
            e.ops.map((o): [string, InstanceInput] => {
              const band = planMaterialBands(before, port).get(o.id)
              const after = rests ? roughingBefore(plan, o, index, notCut, port) : undefined
              const floor = rests ? roughingLeave(plan, o, port)?.floor : undefined
              return [
                o.id,
                {
                  ...(band === undefined ? {} : { material: band }),
                  ...(after === undefined ? {} : { restAfter: after }),
                  ...(floor === undefined || floor <= 0 ? {} : { roughingFloor: floor }),
                },
              ]
            }),
          )
        : undefined
    const edgeSlot = e.kind === 'chamfer' ? wallSlot(plan, e.ops[0]) : undefined
    const bevelRough = e.kind === 'chamfer' ? bevelRoughOf(plan, op, port) : undefined
    // PF6: its part's frame in a plan of several parts, the other parts' frames as keep-outs
    // (DF1451: and their copies)
    const framed =
      frames === undefined ? undefined : keepOutFrames(plan, op.designOperationIds[0] ?? '', port)
    // DF998: what a facing over the part frame may lift; later setups, so not in the chain
    const after =
      e.kind === 'facing' &&
      !tilted &&
      operationFrames(plan, e.ops[0]?.id ?? '').frame !== undefined
        ? planProfilesAfter(plan, e.ops[0]?.id ?? '', port)
        : []
    const cutAfter = after.length === 0 ? undefined : after
    // FP6: from the operations before it, which are in the chain
    const covers =
      e.strategy.kind === 'facing' &&
      (isCoverPattern(e.strategy.floorPattern) || floorFinish?.cover !== undefined)
    const stands =
      covers && !tilted && port !== undefined
        ? coverWalls(before, e.ops[0]?.id ?? '', port)?.mapOr<Region | undefined>(
            undefined,
            (r) => r,
          )
        : undefined
    const clearing = stands === undefined ? undefined : clearingTool(plan, op)
    const input: PlanOperationInput = {
      planId: plan.dto.id,
      planOperationId: op.id,
      kind: e.kind,
      operations: e.ops,
      part: plan.part,
      stock: plan.stock,
      setup,
      tool: e.tool.unwrap(),
      toolSnapshotId,
      stickout: e.stickout.unwrap(),
      ...recommendedOf(e.stickoutPlan),
      ...e.stickoutNeeded.mapOr<{ stickoutNeeded?: number }>({}, (stickoutNeeded) => ({
        stickoutNeeded,
      })),
      feeds: e.feeds.unwrap(),
      passFeeds: e.passFeeds,
      strategy,
      ...(sizeAdjustment === undefined ? {} : { sizeAdjustment }),
      ...(e.decor === undefined ? {} : { decor: e.decor }),
      // DF280: what the slope pass asks the clearing to leave on a sloped floor
      ...(settingsOf(plan.dto, op).slopeLeave === undefined
        ? {}
        : { slopeLeave: settingsOf(plan.dto, op).slopeLeave }),
      ...slopeReachOf(plan, op),
      ...(floorFinish === undefined ? {} : { floorFinish }),
      ...(flooredPlanOperation(op.id) === undefined ? {} : { floorOnly: true as const }),
      ...(stands === undefined ? {} : { coverWalls: stands }),
      ...(stands === undefined || clearing === undefined ? {} : { clearing }),
      machine: plan.machine,
      ...(throughDepths.size === 0 ? {} : { throughDepths }),
      ...(tabLifts.size === 0 ? {} : { tabLifts }),
      ...(chamfers && op.aid === undefined ? { recesses: planRecesses(before, port) } : {}),
      ...(chamfers && op.aid === undefined ? { tipRooms: planTipRooms(before, port) } : {}),
      ...(ownRuns.length === 0 ? {} : { edges: new Map(ownRuns) }),
      ...(ownRuns.length === 0 || partMesh === undefined ? {} : { partMesh }),
      ...atWallIn(holding),
      ...(material === undefined ? {} : { material }),
      ...(materials.size === 0 ? {} : { materials }),
      ...(cutBefore.size === 0 ? {} : { cutBefore }),
      ...(previousPlanOperationId === undefined ? {} : { previousPlanOperationId }),
      ...(planeFaced === undefined ? {} : { planeFaced }),
      ...(isCut(op) ? { cut: true as const } : {}),
      ...(keepOut === undefined ? {} : { keepOut }),
      ...(plan.parts === undefined || framed?.frame === undefined
        ? {}
        : { partFrame: framed.frame }),
      ...(framed === undefined || framed.others.length === 0 ? {} : { otherFrames: framed.others }),
      ...(Object.keys(recut).length === 0 ? {} : { earlierCuts: planEarlierCuts(plan, port) }),
      ...(cutAfter === undefined ? {} : { cutAfter }),
      ...(widenAids === undefined || widenAids.length === 0 ? {} : { widenAids }),
      ...(aid === undefined ? {} : { aid }),
      ...(restAfter === undefined ? {} : { restAfter }),
      ...(leave === undefined || leave.floor <= 0 ? {} : { roughingFloor: leave.floor }),
      ...(instances === undefined ? {} : { instances }),
      ...(edgeSlot === undefined ? {} : { edgeSlot }),
      ...(bevelRough === undefined ? {} : { bevelRough }),
      // tiling (DF184): an aid belongs whole to the tile that cuts it
      ...(own.tile === undefined || isAid(op)
        ? {}
        : { tileClip: tileClipOf(own.tile, zero, tileDeferred(own, op.id)) }),
      // the keep-out joins this operation's hash, not the chain (later operations keep theirs)
      ...served(
        cutAfter !== undefined
          ? hashJson({ chain, keepOut, cutAfter })
          : widenAids !== undefined && widenAids.length > 0
            ? hashJson({ chain, keepOut, widenAids })
            : keepOut === undefined
              ? chain
              : hashJson({ chain, keepOut }),
        clampsStated(own, holding),
        atWallIn(holding),
      ),
    }
    if (asked(op.id)) out.push(input)
    // its tile copies: the same work in their setups, clipped to their tiles (DF184)
    for (const c of copies.get(op.id) ?? []) {
      const si = setupInput(c.setup)
      const k = keepOutOf(si.holding)
      const before = c.setup.operations[c.setup.operations.findIndex((o) => o.id === c.op.id) - 1]
      const {
        keepOut: _k,
        widenAids: _w,
        previousPlanOperationId: _p,
        tileClip: _t,
        ...rest
      } = input
      const hash = hashJson({ chain, copy: c.op.id, setup: setupHash(c.setup, si) })
      out.push({
        ...rest,
        planOperationId: c.op.id,
        setup: si.setup,
        ...(before === undefined ? {} : { previousPlanOperationId: before.id }),
        ...(k === undefined ? {} : { keepOut: k }),
        ...atWallIn(si.holding),
        ...(c.setup.tile === undefined
          ? {}
          : { tileClip: tileClipOf(c.setup.tile, si.zero, tileDeferred(c.setup, c.op.id)) }),
        ...served(
          k === undefined ? hash : hashJson({ hash, keepOut: k }),
          clampsStated(c.setup, si.holding),
          atWallIn(si.holding),
        ),
      })
    }
  })
  if (copies.size > 0) {
    // machining order: setups in order, each in its order
    const order = new Map(plan.setups.flatMap((x) => x.operations).map((o, i) => [o.id, i]))
    out.sort((a, b) => order.get(a.planOperationId)! - order.get(b.planOperationId)!)
  }
  return Ok(out)
}

/** DF1157: a clamp height above 0 stated without modelled workholding (`CLAMPS_STATED`). */
const clampsStated = (setup: SetupDTO, holding: { readonly prisms: readonly unknown[] }): boolean =>
  holding.prisms.length === 0 &&
  setup.clampHeight !== undefined &&
  Quantity.fromDTO(setup.clampHeight).mapOr(true, (q) => q.canonical > 0)

/**
 * What the roughing pocket of pocket `op` cleared (DF108 a pattern's, DF122 a pocket's own), by
 * its tool and stock to leave, when a plan operation before `index` machines it; undefined
 * otherwise (no roughing, or the pocket moved before it: it then clears everything itself).
 */
function roughingBefore(
  plan: LoadedPlan,
  op: Operation | undefined,
  index: number,
  notCut: ReadonlySet<string>,
  port: Region2dPort | undefined,
): RoughingReach | undefined {
  const id = op === undefined ? undefined : roughingIdOf(op)
  if (id === undefined || notCut.has(id)) return undefined
  const at = plan.operations.findIndex((p) => p.designOperationIds.includes(id))
  if (at < 0 || at >= index) return undefined
  const e = evaluateOperation(plan, plan.operations[at]!, undefined, undefined, undefined, port)
  const leave = roughingLeave(plan, e.ops[0], port)
  if (e.tool.isNone() || leave === undefined) return undefined
  const tool = e.tool.unwrap()
  return {
    radius: tool.diameter.canonical / 2,
    cornerRadius:
      tool.type === 'bullNoseEndMill' ? tool.cornerRadius.mapOr(0, (q) => q.canonical) : 0,
    ...leave,
  }
}

/**
 * DF122: a roughing pocket's or profile's (R4) stock to leave (mm): its `leave` margins, the wall
 * by default its owner's resolved finishing allowance (the owner's finishing ring or pass then
 * takes it), the floor 0, a through profile's its skin (`roughingSkin`); undefined when `op` is no
 * roughing operation.
 * Doc: docs/modes/roughing.md#stock-to-leave-wall-and-floor, docs/modes/roughing.md#implementation-r4
 */
export function roughingLeave(
  plan: LoadedPlan,
  op: Operation | undefined,
  port?: Region2dPort,
): { wall: number; floor: number } | undefined {
  if ((op?.kind !== 'pocket' && op?.kind !== 'profile') || op.roughing !== true) return undefined
  const floor =
    op.kind === 'profile'
      ? // DF953: the owner's tabs end higher over a bottom an earlier setup cut up
        roughingSkin(
          op,
          plan.units,
          planTabLifts(plan, port).get(roughingOwnerId(op) ?? '')?.lift ?? 0,
        )
      : (op.leave?.floor?.canonical ?? 0)
  if (op.leave?.wall !== undefined) return { wall: op.leave.wall.canonical, floor }
  const ownerId = roughingOwnerId(op)
  const owner = plan.operations.find(
    (p) => ownerId !== undefined && p.designOperationIds.includes(ownerId),
  )
  const own = plan.operations.find((p) => p.designOperationIds.includes(op.id))
  const s =
    (owner ?? own) === undefined
      ? undefined
      : evaluateOperation(plan, (owner ?? own)!, undefined, undefined, undefined, port).strategy
  return { wall: s?.kind === 'pocket' || s?.kind === 'profile' ? s.finishAllowance : 0, floor }
}

/**
 * DF147 SL4: the Ø of the tool of the plan operation that cuts the Line a one-sided chamfer
 * bevels; undefined for any other operation (a profile `on`: its slot width) or an unresolved tool.
 */
/** DF601: a bevel roughing's terraces as the generator reads them (mm). */
export interface BevelRoughInput {
  readonly role: 'rough' | 'finish'
  readonly stepdown: number
  readonly stepover: number
  readonly leave: number
  /** The roughing tool's Ø. */
  readonly diameter: number
  /**
   * DF950: the V-bit that cuts the bevel after it and the tip offset it asks for (mm): the
   * terraces get floors where its cone's widest part passes. Absent for another finishing tool.
   */
  readonly finish?: { readonly tool: Tool; readonly tipOffset: number }
}

/**
 * DF601: the bevel roughing of `op`'s chamfer: the roughing operation's (`<op>_rough`) tool and
 * resolved stepdown and stepover (without entered ones `bevelTerraces`, DF959), the stock its pass
 * leaves, and the V-bit after it (DF950).
 */
function bevelRoughOf(
  plan: LoadedPlan,
  op: PlanOperationDTO,
  port: Region2dPort | undefined,
): BevelRoughInput | undefined {
  const own = settingsOf(plan.dto, op).bevelRough
  if (own === undefined) return undefined
  const roughId = own.role === 'rough' ? op.id : `${op.id}_rough`
  const rough = plan.operations.find((p) => p.id === roughId)
  if (rough === undefined) return undefined
  const e = evaluateOperation(plan, rough, undefined, undefined, undefined, port)
  if (e.tool.isNone()) return undefined
  const d = e.tool.unwrap().diameter.canonical
  const fillet = e.ops.some((o) => o.kind === 'chamfer' && o.radius !== undefined)
  const defaults = bevelTerraces(d, fillet)
  // the feeds resolve them too (`FeedsInput.terraces`); the default stands in without feeds
  const field = (f: 'stepdown' | 'stepover') =>
    e.feeds.andThen((r) => r.fields[f]).mapOr(defaults[f], (v) => v.value)
  const finish = bevelFinisher(plan, op)
  return {
    role: own.role,
    stepdown: field('stepdown'),
    stepover: field('stepover'),
    leave: own.leave,
    diameter: d,
    ...(finish === undefined ? {} : { finish }),
  }
}

/** DF950: the V-bit of the chamfer a bevel roughing (or the chamfer itself) belongs to. */
function bevelFinisher(
  plan: LoadedPlan,
  op: PlanOperationDTO,
): { readonly tool: Tool; readonly tipOffset: number } | undefined {
  const own = settingsOf(plan.dto, op).bevelRough
  if (own === undefined) return undefined
  const id = own.role === 'rough' ? op.id.slice(0, -'_rough'.length) : op.id
  const after = plan.operations.find((p) => p.id === id)
  if (after === undefined) return undefined
  const e = evaluateOperation(plan, after)
  if (e.tool.isNone() || e.tool.unwrap().type !== 'chamferMill') return undefined
  const s = e.strategy
  return {
    tool: e.tool.unwrap(),
    tipOffset: s.kind === 'chamfer' ? (s.tipOffsetAsked ?? 0) : 0,
  }
}

export { setupFrameOf, setupTilt } from './setup-frame'
