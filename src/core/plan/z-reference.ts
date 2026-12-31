/**
 * Z reference surface and touch-off spot per tool run (hardening DF69): for every tool run of
 * every setup the eligible surfaces (flat, facing up, existing when the tool starts, with a flat
 * patch for a spot), the default rule (the up face, else the last facing floor, else the largest
 * patch with a warning, else an error; an uneven stock's faced floor first, DF1132), a stored choice
 * (`zRef` on the run's first operation) and
 * the `plan.zRef` findings. Derived on every call (memoized per loaded plan), never stored.
 * Doc: docs/modes/z-reference.md
 */
import { floorFinishOf } from './floor-finish'
import { flooredPlanOperation } from './passes/floor-tool'
import { decoratedPlanOperation } from './passes/roughing'
import { DIRECTIONS, localStock, STOCK_FACE, type Direction } from '../geometry/face'
import type { Region2dPort } from '../geometry/2d/port'
import { keepable, keepUnlessTrapped, portMemo, trapCount } from '../geometry/2d/traps'
import { finish, type Stepped } from '../workers/steps'
import {
  chainBounds,
  line,
  regionArea,
  regionLoops,
  signedArea,
  type Region,
} from '../geometry/2d/model'
import { translateRegion } from '../geometry/2d/place'
import { cutOffPieces, type CutOffPiece } from '../geometry/cut-off'
import { keptSide } from './workholding/held'
import {
  clearOfHolding,
  plateLies,
  spotHit,
  spotHolding,
  spotKeepOut,
  type KeepOut,
  type SpotHolding,
} from './workholding/spot-clearance'
import {
  bridgedPatch,
  erodedPatch,
  filledPatch,
  FlatPatches,
  standing,
  patchPolygons,
  solidShare,
  spotFits,
  spotInArea,
  touchOffSpot,
  type FlatSurface,
  type GrooveBands,
  type PatchPolygon,
  type SpotFrame,
  type TouchSpot,
} from '../geometry/flat-patch'
import { grooveBand } from '../geometry/groove-band'
import type { OperationGeometry, Vec2 } from '../geometry/model'
import type { TiltGeometry } from '../geometry/plane'
import { rawOff, type RawOff } from '../library/stock'
import type { Tool } from '../library/tool'
import { DIRECTION_LABEL } from '../geometry/face'
import { toolpathTool } from '../toolpath/inputs'
import { cutterOf } from '../toolpath/line'
import { frameWcs, setupWcs, toWcs, fromWcs, type SetupWcs } from '../toolpath/wcs'
import { clipRange, type ClipMode } from '../toolpath/tile-clip'
import { setupZero } from './alignment'
import type { PlanWarning } from './checks'
import { keptAnswers, keptByContent } from './kept-by-content'
import { keptDifference } from './kept-difference'
import { planOperationLabel } from './labels'
import { partGeometry } from './part-geometry'
import type { LoadedPlan } from './plan'
import type { PlanOperationDTO, SetupDTO } from './plan.dto'
import { setupDirection, setupRotation } from './setups'
import { setupTilt } from './setup-frame'
import { spoilByPlan } from './spoiled'
import { toolRuns } from './tool-runs'
import { asCutRemovals, asCutUnplaced, designIdOf, isAsCutId } from './as-cut'
import { alreadyCutOperations } from '../design/already-cut'
import { cutTest } from './cut'
import { tileClipOf, tileDeferred } from './tiling'
import { machiningSections, sectionOperations, wholeOperations } from './passes/sections'
import type { TileDTO } from './tiling.dto'
import { withoutHolding } from './unheld'
import { takenByText, zeroCutAway } from './zero-cut-away'

/** Touch-off clearance past the tool or plate (mm). */
export const SPOT_MARGIN = 1
/**
 * Hardening DF670: the touch plate's size (mm) the bridging assumes when the machine names none
 * (`probePlateSize` unset): a small plate, so only cuts up to half of it (12.5 mm: M5/M6 holes,
 * their counterbores) are bridged. Doc: docs/modes/z-reference.md#bridged-touch-off-df670
 */
export const BRIDGE_PLATE_DEFAULT = 25
/** DF670: the share of the plate's footprint that must rest on material at a bridged spot. */
export const BRIDGE_SOLID = 0.5
/** Spot grid: 1 mm, or 0.05 in for inch programs (mm). */
const GRID_MM = 1
const GRID_IN = 1.27

/** One eligible surface of a tool run, with its default spot. */
export interface ZRefCandidate {
  /** Surface id: the setup's stock face or `<design operation id>.floor`. */
  readonly surface: string
  /** "Top face", "Facing 1 floor". */
  readonly label: string
  /** z in the setup frame (mm, ≤ 0): the program shifts the run's Z by −level. */
  readonly level: number
  /** Default touch-off spot, setup WCS (mm). */
  readonly at: Vec2
  /** Flat patch area (mm²). */
  readonly area: number
  /** The patch fits the tool but not the touch plate (`probePlateSize`). */
  readonly small: boolean
  /** The setup's up face (stock face of its direction). */
  readonly top: boolean
  /**
   * DF670: the spot's plate lies across cuts smaller than half of it (holes, counterbores): no
   * spot clear of every cut has room for the plate.
   */
  readonly bridged: boolean
  /**
   * DF1592: the workholding leaves no place on the surface for the tool: `at` is where the spot
   * would be without it, never one to name to the operator or to move to.
   */
  readonly blocked?: true
}

/**
 * DF670: an upward surface of the run that exists, eligible or not, for the user to choose and
 * confirm (`zRef.manual`) when no surface qualifies; listed only for a run with a Z reference error
 * or a confirmed choice.
 */
export interface ZRefPickable {
  readonly surface: string
  readonly label: string
  readonly level: number
  /** A suggested spot: the candidate's, else the point farthest from the cuts (setup WCS, mm). */
  readonly at: Vec2
  readonly area: number
  readonly top: boolean
  /** A candidate of the rules (no confirmation needed). */
  readonly eligible: boolean
  /** The surface's flat patch (setup WCS): a spot outside it lies over a cut. */
  readonly patch: readonly PatchPolygon[]
}

/** How the run's reference was found. */
export type ZRefRule = 'top' | 'facing' | 'largest' | 'chosen'

export interface ZRef extends ZRefCandidate {
  /** Stored by the user (surface or spot). */
  readonly chosen: boolean
  readonly rule: ZRefRule
  /** DF670: confirmed by the user although the rules reject it (`zRef.manual`). */
  readonly manual: boolean
}

/** Why a chosen surface is no Z reference of the run (DF1573): its name and the finding's rule. */
export interface ZRefUnusable {
  readonly label: string
  readonly rule: 'notLevel' | 'missing' | 'notFlat' | 'notYetCut' | 'cutAway'
}

export interface ToolRunZRef {
  readonly setupId: string
  /** The run's first plan operation (where a choice is stored). */
  readonly planOperationId: string
  /** Index of the run in its setup. */
  readonly run: number
  /** Tool number in the setup's program (by first use), 0 without a tool. */
  readonly toolNumber: number
  /** The reference; undefined when none applies (`onPlane`, else an error finding says why). */
  readonly zRef: ZRef | undefined
  /**
   * DF1562: a tilted setup with no level surface to touch off on: Z0 is on the plane, `below` the
   * highest point the stock has left (mm; absent: not known).
   */
  readonly onPlane?: { readonly below?: number } | undefined
  /** DF1573: the chosen surface cannot be used (its finding says why); then there is no `zRef`. */
  readonly unusable?: ZRefUnusable | undefined
  /** Every eligible surface, the up face first, then in machining order. */
  readonly candidates: readonly ZRefCandidate[]
  readonly findings: readonly PlanWarning[]
  /**
   * DF1692: the reference is a floor of this plan: the plan operation that cuts it, last before the
   * run, and whether its spot is clear of every cut of the whole plan, later setups' too.
   */
  readonly floor?: { readonly planOperationId: string; readonly clear: boolean } | undefined
  /** The reference drawn in the viewport (undefined without a reference). */
  readonly outline?: ZRefOutline | undefined
  /**
   * DF670: surfaces to choose and confirm; empty unless the run has a Z reference error or a
   * confirmed choice.
   */
  readonly pickable: readonly ZRefPickable[]
}

/**
 * The run's reference for the viewport (DF69): its flat patch and the area the touch-off spot may
 * lie in (the patch eroded by the clearance radius), in the setup WCS.
 * Doc: docs/modes/z-reference.md#implementation-notes-df69
 */
export interface ZRefOutline {
  readonly patch: readonly PatchPolygon[]
  readonly spotArea: readonly PatchPolygon[]
  /** Clearance radius around the spot (mm): room for the tool or the plate. */
  readonly clearance: number
  /** The spot grid (mm): 1, or 1.27 on inch machines. */
  readonly grid: number
}

// per plan and port; DF631: never a value made through a 2D-library trap
const memo = portMemo<LoadedPlan, PlanReferences>()
const sectionMemo = portMemo<LoadedPlan, PlanReferences>()

/** DF1260: the references without the workholding, whose part of them is `heldReferences`. */
function references(plan: LoadedPlan, port: Region2dPort): PlanReferences {
  const view = withoutHolding(plan)
  return memo(view, port, () => compute(view, port))
}

/** Those of `references` and `setupFaces`, computed step by step and kept for them (DF1260). */
export function* referenceSteps(plan: LoadedPlan, port: Region2dPort): Stepped<void> {
  const view = withoutHolding(plan)
  const whole = view.setups.every((s) => wholeOperations(s, machiningSections(s)))
  for (const [into, bySection] of [
    [memo, false],
    [sectionMemo, true],
  ] as const) {
    if ((bySection && whole) || into.has(view, port)) continue
    const before = trapCount(port)
    const made = yield* computeSteps(view, port, bySection)
    if (keepable(port, before)) into(view, port, () => made)
  }
}

/** Runs beside so many arrangements of the workholding are kept per plan without it. */
const KEPT_HOLDINGS = 16

const heldMemo = portMemo<LoadedPlan, readonly ToolRunZRef[]>()

/**
 * DF1592: the runs of `found` beside the workholding of `plan`. A run none of whose spots an item
 * covers is the same record; only the others look for spots again. So a clamp moved on a large plan
 * costs a distance per spot. Kept by the plan, and by the text of the workholding (undo).
 */
function heldReferences(
  plan: LoadedPlan,
  port: Region2dPort,
  found: PlanReferences,
): readonly ToolRunZRef[] {
  if (plan.setups.every((s) => (s.workholding ?? []).length === 0)) return found.runs
  return heldMemo(plan, port, () => {
    const holdings = runHoldings(plan, port, found)
    const compute = () => {
      const runs = found.runs.map((run, i) => {
        const [input, holding] = [found.inputs[i], holdings[i]]
        if (input === undefined || holding === undefined || !coversSpot(input, run, holding))
          return run
        return finish(runReference({ ...input, holding }))
      })
      return runs.every((run, i) => run === found.runs[i]) ? found.runs : runs
    }
    if (!keptAnswers.on) return compute()
    const key = JSON.stringify(holdings)
    const known = found.held.get(key)
    if (known !== undefined) return known
    return keepUnlessTrapped(port, compute, (runs) => {
      for (const oldest of found.held.keys()) {
        if (found.held.size < KEPT_HOLDINGS) break
        found.held.delete(oldest)
      }
      found.held.set(key, runs)
    })
  })
}

const holdingMemo = portMemo<LoadedPlan, readonly (SpotHolding | undefined)[]>()

/** What the tool of each run of `found` must stay clear of in `plan`. */
const runHoldings = (plan: LoadedPlan, port: Region2dPort, found: PlanReferences) =>
  holdingMemo(plan, port, () => {
    const setups = new Map(plan.setups.map((s) => [s.id, s]))
    return found.inputs.map((r) => {
      const setup = r === undefined ? undefined : setups.get(r.setupId)
      return r === undefined || setup === undefined
        ? undefined
        : spotHolding(plan, setup, r.zero, r.op.tool, port)
    })
  })

/**
 * DF1598: where the workholding is in the way of each tool run's touch-off on its reference's level,
 * by the run's first plan operation; a run with nothing in the way is left out.
 */
export function zRefKeepOuts(
  plan: LoadedPlan,
  port?: Region2dPort,
): ReadonlyMap<string, readonly KeepOut[]> {
  const out = new Map<string, readonly KeepOut[]>()
  if (port === undefined || plan.setups.every((s) => (s.workholding ?? []).length === 0)) return out
  const found = references(plan, port)
  const holdings = runHoldings(plan, port, found)
  for (const [i, run] of heldReferences(plan, port, found).entries()) {
    const holding = holdings[i]
    if (holding === undefined || run.zRef === undefined) continue
    const keepOut = spotKeepOut(holding, run.zRef.level)
    if (keepOut.length > 0) out.set(run.planOperationId, keepOut)
  }
  return out
}

/** Whether an item is in the way of a spot of `run`: its reference's or a candidate's. */
function coversSpot(input: RunInput, run: ToolRunZRef, h: SpotHolding): boolean {
  const { zRef } = run
  return (
    (zRef !== undefined && spotHit(h, zRef.at, zRef.level) !== undefined) ||
    run.candidates.some((c) => !spotClear(input, c, h)) ||
    run.pickable.some((p) => spotHit(h, p.at, p.level) !== undefined)
  )
}

/** Whether the default spot `c` stands clear of the workholding, its touch plate too. */
const spotClear = (
  { plate, bridge }: TouchOffRoom,
  c: Pick<ZRefCandidate, 'at' | 'level' | 'small' | 'bridged'>,
  h: SpotHolding,
): boolean =>
  spotHit(h, c.at, c.level) === undefined &&
  (c.small || plateLies(h, c.at, c.level, plateRadius(c.bridged ? bridge : plate)))

/** What a plate `size` across keeps free round the spot (mm); 0 without one. */
const plateRadius = (size: number): number => (size > 0 ? size / 2 + SPOT_MARGIN : 0)

interface PlanReferences {
  /** Without the workholding (`heldReferences`). */
  readonly runs: readonly ToolRunZRef[]
  /** What each of `runs` was found from; undefined for one that is no run (`inert`). */
  readonly inputs: readonly (RunInput | undefined)[]
  /** DF1592: the runs beside a workholding, by its text; the oldest first. */
  readonly held: Map<string, readonly ToolRunZRef[]>
  /** DF978: the faces of each setup while it is machined. */
  readonly faces: ReadonlyMap<string, SetupFaces>
  /** DF952: the setups whose work zero an earlier setup cut away (`zeroCutAway`). */
  readonly zeros: readonly PlanWarning[]
}

/**
 * The Z reference of every tool run of the plan, in machining order. Needs the 2D port (flat
 * patches are region booleans): without it, or when the part's geometry does not evaluate, none.
 */
export function planZReferences(plan: LoadedPlan, port?: Region2dPort): readonly ToolRunZRef[] {
  if (port === undefined) return []
  return heldReferences(plan, port, references(plan, port))
}

/**
 * DF952: the `plan.alignment` warnings `zeroCutAway`. They come from here, not from
 * `alignmentFindings`: the stock's sides at a setup's start are the patches of the Z references.
 * Doc: docs/modes/alignment.md#validity-already-cut-and-reachable
 */
export function zeroCutAwayFindings(plan: LoadedPlan, port?: Region2dPort): readonly PlanWarning[] {
  return port === undefined ? [] : references(plan, port).zeros
}

/** A facing of a setup's face and whether its floor is flat (hardening DF978). */
export interface FacingCut {
  /** Its floor's surface id. */
  readonly surface: string
  readonly label: string
  readonly flat: boolean
}

/**
 * DF978: the upward surfaces of a setup as its program cuts them, for the touch-off places of
 * `touch-off.ts`: in machining order, one step per section (`machiningSections`).
 */
export interface SetupFaces {
  /** The base face; in a tilted setup only the floors on its own plane are listed (DF1562). */
  readonly direction: Direction
  readonly wcs: SetupWcs | undefined
  readonly frame: SpotFrame
  readonly grid: number
  readonly plate: number
  readonly bridge: number
  /** The plan operation of each step. */
  readonly operations: readonly PlanOperationDTO[]
  /** The surfaces left before step `k`; one more entry after the last step. */
  readonly surfaces: readonly (readonly FlatSurface[])[]
  /** The facings of this face done before step `k` (earlier setups' too), as `surfaces`. */
  readonly facings: readonly (readonly FacingCut[])[]
}

/**
 * DF978: the faces of setup `setupId` step by step; undefined when the geometry is not known. The
 * references themselves take the operations in their list order; an operation whose passes are
 * apart is cut in several steps here.
 */
export function setupFaces(
  plan: LoadedPlan,
  setupId: string,
  port?: Region2dPort,
): SetupFaces | undefined {
  if (port === undefined) return undefined
  const view = withoutHolding(plan)
  const whole = view.setups.every((s) => wholeOperations(s, machiningSections(s)))
  const found = whole
    ? references(plan, port)
    : sectionMemo(view, port, () => compute(view, port, true))
  return found.faces.get(setupId)
}

/** The `plan.zRef` findings of every tool run, plus `inert` for stored choices off a run start. */
export function zRefFindings(plan: LoadedPlan, port?: Region2dPort): PlanWarning[] {
  return planZReferences(plan, port).flatMap((r) => r.findings)
}

/** The Z references of one setup's tool runs, by the run's first plan operation id. */
export function setupZReferences(
  plan: LoadedPlan,
  setupId: string,
  port?: Region2dPort,
): ReadonlyMap<string, ToolRunZRef> {
  return new Map(
    planZReferences(plan, port)
      .filter((r) => r.setupId === setupId)
      .map((r) => [r.planOperationId, r]),
  )
}

/** Whether `surface` names a surface the part could have (stock face or an operation's floor). */
export function knownSurfaceId(plan: LoadedPlan, surface: string): boolean {
  if (Object.values(STOCK_FACE).includes(surface)) return true
  const m = /^(.+)\.floor$/.exec(surface)
  return m !== null && plan.part.operations.some((o) => o.id === designIdOf(m[1]!))
}

/**
 * Hardening DF195: the surface id as stored. A floor named by the plan operation that cuts it
 * (`planOp-13.floor`, the id `plan_get` lists) is that operation's design floor (`facing1.floor`):
 * the design id is what tile copies and rebuilds keep. Unchanged when it is no plan operation
 * that machines exactly one design operation with a floor (facing, pocket, profile).
 * Doc: docs/modes/z-reference.md#agent-api-compact
 */
export function storedSurfaceId(plan: LoadedPlan, surface: string): string {
  if (knownSurfaceId(plan, surface)) return surface
  const m = /^(.+)\.floor$/.exec(surface)
  // tile copies included: each has its own id (docs/modes/tiling.md#model)
  const op =
    m === null ? undefined : plan.setups.flatMap((s) => s.operations).find((o) => o.id === m[1])
  const ids = op?.designOperationIds ?? []
  const floors = ids.filter((id) =>
    plan.part.operations.some(
      (o) => o.id === id && (o.kind === 'facing' || o.kind === 'pocket' || o.kind === 'profile'),
    ),
  )
  return floors.length === 1 && ids.length === 1 ? `${floors[0]!}.floor` : surface
}

/** `bySection` (DF978): the operations as the program cuts them, one whose passes are apart in steps. */
function compute(plan: LoadedPlan, port: Region2dPort, bySection = false): PlanReferences {
  return finish(computeSteps(plan, port, bySection))
}

/** `compute`, giving way before every operation it cuts and every run it finds a place for. */
function* computeSteps(
  plan: LoadedPlan,
  port: Region2dPort,
  bySection: boolean,
): Stepped<PlanReferences> {
  const input = partGeometry(plan, port)
  if (input === undefined)
    return { runs: [], inputs: [], held: new Map(), zeros: [], faces: new Map() }
  const { operations, stock } = input
  const byId = new Map<string, OperationGeometry>(operations.map((g) => [g.id, g]))
  // all six faces: a setup's zero stands on the sides of the face it has up (DF952)
  const patches = new FlatPatches(stock, port, DIRECTIONS, keptDifference(port), keptBands)
  const grid = plan.machine.mapOr(GRID_MM, (m) => (m.programUnits === 'in' ? GRID_IN : GRID_MM))
  const plate = plan.machine.mapOr(0, (m) => m.probePlateSize.mapOr(0, (q) => q.canonical))
  // DF670: a plate (Z or corner plate, the default probe) lies across small cuts; a bit or a 3D
  // probe's tip touching the surface itself does not
  const plateKind = plan.machine.mapOr(true, (m) =>
    m.probe.mapOr(true, (p) => p.kind === 'zPlate' || p.kind === 'xyzPlate'),
  )
  const bridge = plateKind ? (plate > 0 ? plate : BRIDGE_PLATE_DEFAULT) : 0
  // the plan operation that cut each floor, and its machining index
  const cutBy = new Map<string, { op: PlanOperationDTO; index: number; flat: boolean }>()
  // the index of the setup's first operation
  let base = 0
  // DF135: a cut operation has run before (docs/modes/cut-state.md#setups-and-work-zero)
  let afterCut = false
  const isCut = cutTest(plan.dto.design.part)
  // DF135 C4, DF1334: what a run cut of the recut units is gone before the plan starts, whatever
  // comes before them in it; a floor it left is a surface only when its height is certain
  // (docs/modes/z-reference.md#the-floor-a-run-left-df1334)
  const removals = asCutRemovals(plan, port)
  // the operations cut as they are, that stay so: gone too, wherever the plan has them
  const stay = [...alreadyCutOperations(plan.dto.design.part)].map((id) => byId.get(id))
  // an offcut that is gone is no floor, and which side it was is not known
  const loose = [...stay, ...removals.map((r) => r.geometry)].some(
    (g) => g === undefined || (g.kind === 'line' && g.through === true),
  )
  const known = !loose && !asCutUnplaced(plan, removals)
  const asCutFloors = new Map<string, 'facing' | 'other'>()
  for (const { geometry, floor } of removals) {
    patches.apply(geometry, known && floor !== undefined)
    if (known && floor !== undefined) asCutFloors.set(geometry.id, floor)
    afterCut = true
  }
  if (asCutFloors.size > 0) for (const g of stay) if (g !== undefined) patches.lowerFloors(g)
  // DF1620: cut already, though the plan has it after what is still to cut (a finishing pass of
  // its own tool, marked before what it finishes is cut, has taken nothing yet)
  const finishing = (id: string) =>
    decoratedPlanOperation(id) !== undefined || flooredPlanOperation(id) !== undefined
  let uncut = false
  for (const op of plan.setups.flatMap((s) => s.operations))
    if (!isCut(op)) uncut = true
    else if (uncut && !finishing(op.id))
      for (const id of op.designOperationIds) {
        const g = byId.get(id)
        if (g !== undefined) patches.spoilWith(cutWith(g, plan, op))
      }
  // DF151: cut-offs so far whose kept side no one-sided chamfer names
  const cutOffs: CutOffSoFar[] = []
  const out: ToolRunZRef[] = []
  const inputs: (RunInput | undefined)[] = []
  // DF1607: a run's spot is chosen once its own cuts are known, DF1692: and all later ones
  let waiting: { readonly from: RunInput; readonly at: number; readonly run: number }[] = []
  const placing: { readonly from: RunInput; readonly at: number; last(): RunInput['last'] }[] = []
  const zeros: PlanWarning[] = []
  const faces = new Map<string, SetupFaces>()
  const facings: (FacingCut & {
    readonly direction: Direction
    readonly plane: string | undefined
  })[] = []
  for (const setup of plan.setups) {
    const direction = setupDirection(setup)
    const zero = setupZero(plan, setup, port)
    // DF1562: what lies level in the setup: a tilted one has its own plane's floors only, taken
    // from the plane's frame into the setup's (its origin is the footprint's corner)
    const tilt = setupTilt(setup, plan)
    const wcs =
      tilt === undefined
        ? setupWcs(direction, setupRotation(setup), stock, zero)
        : frameWcs([tilt.stock.length, tilt.stock.width], setupRotation(setup), zero)
    const level = (): readonly FlatSurface[] =>
      setup.plane === undefined
        ? patches.of(direction)
        : tilt === undefined
          ? []
          : patches
              .of(direction, setup.plane)
              .map((s) => onSurface(s, (r) => translateRegion(r, [-tilt.shift[0], -tilt.shift[1]])))
    const frame = spotFrame(wcs)
    // IM10: a tile touches off where it cuts: in the range it owns, inside its reach
    // (docs/modes/z-reference.md#default-rule, docs/modes/tiling.md#ownership-and-clipping)
    const band = setup.tile === undefined ? undefined : tileBand(setup.tile, zero, frame, 'point')
    // TG #559: a tile cuts only its clipped range: clearing its owned range and seam, paths and
    // holes up to the lead past it (holes go whole by their centre: the lead covers the usual
    // ones); the patches see what each tile (and the tiles before it) actually cut
    const tile = setup.tile
    const clearBand = tile === undefined ? undefined : tileBand(tile, zero, frame, 'clear')
    const numbers = new Map<string, number>()
    const steps = bySection ? sectionOperations(setup) : setup.operations
    const runs = toolRuns(steps, isCut)
    const surfacesAt: (readonly FlatSurface[])[] = []
    const facingsAt: (readonly FacingCut[])[] = []
    const snapshot = () => {
      surfacesAt.push(inBand(port, level(), band))
      facingsAt.push(facings.filter((f) => f.direction === direction && f.plane === setup.plane))
    }
    const starts = new Map(runs.map((r, i) => [r.start, i]))
    // DF952: what took the whole up face before this setup
    let faceTakenBy: readonly string[] | undefined
    for (const [i, op] of steps.entries()) {
      yield
      const index = base + (bySection ? setup.operations.indexOf(op) : i)
      const again =
        flooredPlanOperation(op.id) !== undefined || (bySection && steps.indexOf(op) < i)
      const more = bySection && steps.lastIndexOf(op) > i
      if (i === 0) {
        if (setup.plane === undefined && patches.of(direction).every((s) => s.owner !== undefined))
          faceTakenBy = patches.stockFace(direction)?.takenBy
        // a setup whose operations are all cut already is not zeroed again (DF135)
        if (!setup.operations.every(isCut)) {
          const f = zeroCutAway(plan, setup, stock, patches, port)
          if (f !== undefined) zeros.push(f)
        }
      }
      snapshot()
      const run = starts.get(i)
      if (run !== undefined) {
        const tool = op.tool === undefined ? undefined : plan.tools.get(op.tool)
        let toolNumber = 0
        if (op.tool !== undefined) {
          toolNumber = numbers.get(op.tool) ?? numbers.size + 1
          numbers.set(op.tool, toolNumber)
        }
        const from: RunInput = {
          plan,
          port,
          setupId: setup.id,
          direction,
          op,
          run,
          toolNumber,
          toolRadius: tool === undefined ? 0 : tool.diameter.canonical / 2,
          flatEnd: flatEnd(tool),
          plate,
          bridge,
          grid,
          wcs,
          frame,
          surfaces: inBand(port, level(), band),
          planeId: setup.plane,
          below: tilt === undefined ? undefined : heightLeft(patches, tilt),
          setupName: setup.name,
          uneven: unevenFace(plan, setup) !== undefined,
          faceTakenBy,
          // as it is now: a later step adds to it
          cutBy: new Map(cutBy),
          zero: zero ?? [0, 0],
          asCutFloors,
          index,
          byId,
          afterCut,
          cutOffs: cutOffs.filter((c) => {
            const g = byId.get(c.line)
            return (g?.direction ?? '+z') === direction && g?.plane?.id === setup.plane
          }),
        }
        waiting.push({ from, at: out.length, run })
        inputs.push(from)
        out.push(PENDING)
      } else if (op.zRef !== undefined) {
        inputs.push(undefined)
        out.push({
          setupId: setup.id,
          planOperationId: op.id,
          run: -1,
          toolNumber: 0,
          zRef: undefined,
          candidates: [],
          pickable: [],
          findings: [
            {
              code: 'plan.zRef',
              severity: 'info',
              message:
                'the stored Z reference is ignored: this operation no longer starts a tool run',
              planOperationId: op.id,
              field: 'zRef',
              rule: 'inert',
              params: { setupId: setup.id },
            },
          ],
        })
      }
      const tool = op.tool === undefined ? undefined : plan.tools.get(op.tool)
      const flatTool = tool?.type === 'flatEndMill'
      // DF1620: a decorative pass cuts into the floor its operation has left: no floor of its own
      const beside = spoilByPlan(patches, plan, setup, op, tool, byId, stock, port)
      for (const id of op.designOperationIds) {
        const g = byId.get(id)
        if (g === undefined || beside) continue
        // cut from its first step on, its floor there after its last
        const flat = flatTool && !more && (g.kind !== 'profile' || g.depth !== undefined)
        // DF224: a deferred operation's paths stop a tool radius short of the seam past the
        // later boundary (docs/modes/tiling.md#material-past-the-boundary-df224)
        const within =
          tile === undefined || (g.direction ?? '+z') !== direction
            ? undefined
            : g.kind === 'facing' || g.kind === 'pocket'
              ? clearBand
              : tileBand(tile, zero, frame, 'path', {
                  deferred: tileDeferred(setup, op.id),
                  radius: tool === undefined ? 0 : tool.diameter.canonical / 2,
                })
        // FP1: a facing leaves a floor pass of another tool its allowance: its floor stands higher
        const leave = g.kind === 'facing' ? (floorFinishOf(plan, op, port)?.leave ?? 0) : 0
        patches.apply(
          leave > 0 && g.kind === 'facing'
            ? { ...g, depth: g.depth - leave }
            : cutWith(g, plan, op),
          flat,
          within,
        )
        cutBy.set(id, { op, index, flat })
        if (again) continue
        if (g.kind === 'facing')
          facings.push({
            surface: `${id}.floor`,
            label: surfaceLabel(plan, { owner: id, direction }),
            flat: flatTool && g.slope === undefined,
            direction: g.direction ?? '+z',
            plane: g.plane?.id,
          })
        // DF151: a cut-off frees its offcut: no later touch-off spot on it
        if (g.kind === 'line' && g.through === true && (g.direction ?? '+z') === direction) {
          const face = localStock(direction, stock)
          const pieces = cutOffPieces(g, face)
          if (pieces === undefined) continue
          // (on a plane the pieces are in its frame: no side is freed, the spot is to be checked)
          const kept = g.plane === undefined ? keptSide(plan, id) : undefined
          if (kept === undefined) cutOffs.push({ line: id, op, pieces })
          else
            for (const p of pieces)
              if (p.side !== kept) patches.free(direction, polygonRegion(p.polygon))
        }
      }
      if (isCut(op)) afterCut = true
    }
    snapshot()
    // marked already cut: off the stock whatever its place in the order (as `touchOffPlaces`)
    const lastCut = steps.findLastIndex((o) => isCut(o))
    for (const { from, at, run } of waiting) {
      const end = (runs[run + 1]?.start ?? steps.length) - 1
      const left = surfacesAt[Math.max(end, lastCut) + 1]?.find(
        (s) => s.id === STOCK_FACE[direction],
      )
      placing.push({
        from: left === undefined ? from : { ...from, left },
        at,
        last: () => inBand(port, level(), band),
      })
    }
    waiting = []
    base += setup.operations.length
    faces.set(setup.id, {
      direction,
      wcs,
      frame,
      grid,
      plate,
      bridge,
      operations: steps,
      surfaces: surfacesAt,
      facings: facingsAt,
    })
  }
  for (const { from, at, last } of placing) {
    const input = { ...from, last: last() }
    inputs[at] = input
    out[at] = yield* runReference(input)
  }
  return { runs: out, inputs, held: new Map(), zeros, faces }
}

/**
 * DF1562: how far a tilted setup's plane lies below the stock's highest point as the cuts so far
 * left it (mm); undefined when nothing known stands above the plane. Too small rather than too
 * large: Z0 taken from it is then too high, never too deep.
 */
function heightLeft(patches: FlatPatches, tilt: TiltGeometry): number | undefined {
  const h = patches.highest(tilt.frame)
  return h === undefined || h < 0 ? undefined : Math.min(tilt.top, h)
}

/** Holds a run's place in the list until its setup's cuts are known (`computeSteps`). */
const PENDING: ToolRunZRef = {
  setupId: '',
  planOperationId: '',
  run: -1,
  toolNumber: 0,
  zRef: undefined,
  candidates: [],
  pickable: [],
  findings: [],
}

interface RunInput {
  readonly plan: LoadedPlan
  readonly port: Region2dPort
  readonly setupId: string
  readonly direction: Direction
  readonly op: PlanOperationDTO
  readonly run: number
  readonly toolNumber: number
  readonly toolRadius: number
  readonly flatEnd: boolean
  readonly plate: number
  /** DF670: the plate size bridging assumes (mm); 0: no bridging (bit or 3D probe). */
  readonly bridge: number
  readonly grid: number
  readonly wcs: SetupWcs | undefined
  readonly frame: SpotFrame
  readonly surfaces: readonly FlatSurface[]
  /** DF1562: the plane a tilted setup has level. */
  readonly planeId: string | undefined
  /** How far the plane lies below the stock's highest point (tilted setup, mm). */
  readonly below: number | undefined
  readonly setupName: string
  /** The up face is an uneven raw one (DF1132). */
  readonly uneven: boolean
  /** The operations that cut the whole up face away before the setup (DF952). */
  readonly faceTakenBy: readonly string[] | undefined
  readonly cutBy: ReadonlyMap<string, { op: PlanOperationDTO; index: number; flat: boolean }>
  /** The floors a run left of recut units, by hidden id (DF1334). */
  readonly asCutFloors: ReadonlyMap<string, 'facing' | 'other'>
  readonly index: number
  readonly byId: ReadonlyMap<string, OperationGeometry>
  /** An already-cut operation comes before the run (DF135). */
  readonly afterCut: boolean
  /** Cut-offs of this direction before the run with no side named kept (DF151). */
  readonly cutOffs: readonly CutOffSoFar[]
  /** DF1607: what the run itself leaves of the up face; absent: nothing, or not known. */
  readonly left?: FlatSurface
  /** DF1692: the setup's surfaces once the whole plan is cut. */
  readonly last?: readonly FlatSurface[] | undefined
  /** The work zero in the setup frame. */
  readonly zero: Vec2
  /** DF1592: the workholding the spots must be clear of; absent: none counts. */
  readonly holding?: SpotHolding
}

/** A through Line that cut the stock in two, neither side named the part (DF151). */
interface CutOffSoFar {
  readonly line: string
  readonly op: PlanOperationDTO
  readonly pieces: readonly CutOffPiece[]
}

/**
 * A tile's range on its axis within its reach as a face-frame band: `point` its owned range (where
 * it touches off), `clear` and `path` what its clearing and paths cut (`clipRange`; a deferred
 * operation's paths with its tool radius, DF224).
 */
function tileBand(
  tile: TileDTO,
  zero: Vec2,
  frame: SpotFrame,
  mode: ClipMode,
  path: { deferred: boolean; radius: number } = { deferred: false, radius: 0 },
): Region {
  const clip = tileClipOf(tile, zero, path.deferred)
  const [lo, hi] = clipRange(clip, mode, path.radius)
  const far = 1e5
  const wcs: Vec2[] =
    clip.axis === 0
      ? [
          [lo, -far],
          [hi, -far],
          [hi, far],
          [lo, far],
        ]
      : [
          [-far, lo],
          [far, lo],
          [far, hi],
          [-far, hi],
        ]
  const poly = wcs.map((p) => frame.fromWcs(p))
  const ccw = signedArea({ elements: poly.map((p, i) => line(p, poly[(i + 1) % 4]!)) }) > 0
  return polygonRegion(ccw ? poly : poly.reverse())
}

/** The surfaces' flat patches cut to a tile's band (unchanged without one). */
function inBand(
  port: Region2dPort,
  surfaces: readonly FlatSurface[],
  band: Region | undefined,
): readonly FlatSurface[] {
  if (band === undefined) return surfaces
  return surfaces.map((s) =>
    onSurface(s, (r) => port.intersect(r, band).mapOr<Region>({ pieces: [] }, (x) => x)),
  )
}

/** `s` with `change` made to its patch and to the surface as it stands (DF1620). */
const onSurface = (s: FlatSurface, change: (r: Region) => Region): FlatSurface => ({
  ...{ ...s, patch: change(s.patch) },
  ...(s.spoiled === undefined ? {} : { spoiled: { ...s.spoiled, whole: change(s.spoiled.whole) } }),
})

/** DF1620: a Line with the plan's tool, which makes its grooves (a plan's geometry has a default). */
function cutWith(g: OperationGeometry, plan: LoadedPlan, op: PlanOperationDTO): OperationGeometry {
  const tool = op.tool === undefined ? undefined : plan.tools.get(op.tool)
  if (g.kind !== 'line' || tool === undefined) return g
  const cutter = cutterOf(toolpathTool(tool, op.tool!))
  return cutter === undefined ? g : { ...g, cutter }
}

const areasKept = keptByContent<Region | undefined>({ entries: 256, chars: 16 * 2 ** 20 })

/** DF1620: `erodedPatch` for the area drawn, kept: a pattern's takes 0.1 s. */
const keptArea = (port: Region2dPort, patch: Region, clearance: number): Region | undefined =>
  areasKept(JSON.stringify([patch, clearance]), () => erodedPatch(port, patch, clearance), port)

const bandsKept = keptByContent<Region>({ entries: 256, chars: 16 * 2 ** 20 })

/** DF1620: `grooveBand`, kept: an edit elsewhere draws no pattern's grooves again. */
const keptBands: GrooveBands = (op, z, port) => {
  const { paths, depth, levels, blend, within, cutter, onZ, through } = op
  const key = JSON.stringify([paths, depth, levels, blend, within, cutter, onZ, through, z])
  return bandsKept(key, () => grooveBand(op, z, port), port)
}

/** A counter-clockwise polygon as a one-piece region. */
function polygonRegion(poly: readonly Vec2[]): Region {
  const elements = poly.map((p, i) => line(p, poly[(i + 1) % poly.length]!))
  return { pieces: [{ outer: { elements }, holes: [] }] }
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

function surfaceLabel(plan: LoadedPlan, s: { owner: string | undefined; direction: Direction }) {
  if (s.owner === undefined) return `${capital(DIRECTION_LABEL[s.direction])} face`
  const label = `${planOperationLabel(plan.dto.design.part, [designIdOf(s.owner)])} floor`
  return isAsCutId(s.owner) ? `${label} as last cut` : label
}

/** "the top face" / "Facing 1 floor": a label as program and messages write it. */
export function zRefText(z: Pick<ZRefCandidate, 'label' | 'top'>): string {
  return z.top ? `the ${z.label.toLowerCase()}` : z.label
}

/** The maps between a setup's face frame and its WCS (undefined: they are the same). */
const spotFrame = (wcs: SetupWcs | undefined): SpotFrame =>
  wcs === undefined
    ? { toWcs: (p) => p, fromWcs: (p) => p }
    : { toWcs: (p) => toWcs(p, wcs), fromWcs: (p) => fromWcs(p, wcs) }

/**
 * Who touches off and where the grid lies: the tool's radius, the plate, the bridging plate and the
 * spot grid (mm), and the setup's WCS. Plain data: a spot is kept by it (`surfaceSpot`).
 */
export interface TouchOffRoom {
  readonly toolRadius: number
  /** DF1620: the tool's flat end lies across a narrow groove, as a plate does. */
  readonly flatEnd?: boolean
  readonly plate: number
  readonly bridge: number
  readonly grid: number
  readonly wcs: SetupWcs | undefined
}

export const flatEnd = (tool: Tool | undefined): boolean => tool?.type === 'flatEndMill'

/** Clearance around a spot that the tool alone needs (mm). */
export const toolClearance = (toolRadius: number): number => toolRadius + SPOT_MARGIN

interface SurfaceSpot {
  readonly spot: TouchSpot
  readonly small: boolean
  readonly area?: Region
}

/** Spots kept (DF1257): those of a large plan and its last edits; 16 MB of keys at most. */
const keptSpots = keptByContent<SurfaceSpot | undefined>({ entries: 1024, chars: 16 * 2 ** 20 })

/** Spot searches made so far (tests count them). */
export const spotSearches = (): number => keptSpots.computed()

/**
 * The default spot of a flat patch: with room for the plate, else with the plate across small cuts
 * (`area`: where it may lie, DF670), else with room for the tool only (`small`). Kept by the patch
 * and the room: a feed rate or a name changes neither (docs/architecture/commands.md#kept-by-content).
 */
export function surfaceSpot(
  port: Region2dPort,
  surface: SpotSurface,
  { toolRadius, flatEnd: flat, plate, bridge, grid, wcs }: TouchOffRoom,
): SurfaceSpot | undefined {
  // the caller's object may hold more: the search gets what the key holds
  const room: TouchOffRoom = { toolRadius, flatEnd: flat === true, plate, bridge, grid, wcs }
  const searched = searchedOf(surface, room)
  return keptSpots(
    JSON.stringify([searched, room]),
    () => searchSpot(port, searched, room, spotFrame(wcs)),
    port,
  )
}

/** What a spot is looked for on. */
export type SpotSurface = Pick<FlatSurface, 'patch' | 'spoiled'>

/** A patch, and the surface a plate lies on across its grooves (absent: across none). */
interface Searched {
  readonly patch: Region
  readonly across: Region | undefined
  /** The same for the tool's own flat end. */
  readonly toolAcross: Region | undefined
}

/** DF1620: with the surface without its grooves, where all of them are narrow beside what lies on it. */
function searchedOf({ patch, spoiled }: SpotSurface, room: TouchOffRoom): Searched {
  const across = (size: number) =>
    spoiled !== undefined && spoiled.widest <= size / 2 ? spoiled.whole : undefined
  return {
    patch,
    across: across(room.bridge),
    toolAcross: room.flatEnd === true ? across(2 * room.toolRadius) : undefined,
  }
}

/**
 * DF1592: `surfaceSpot` clear of the workholding: the same spot when no item is in its way, else the
 * best one of what the items leave; undefined when they leave none.
 * Doc: docs/modes/z-reference.md#clear-of-the-workholding-df1592
 */
export function freeSpot(
  port: Region2dPort,
  surface: SpotSurface & Pick<FlatSurface, 'level'>,
  room: TouchOffRoom,
  holding: SpotHolding | undefined,
): SurfaceSpot | undefined {
  const { level } = surface
  const usual = surfaceSpot(port, surface, room)
  if (holding === undefined || usual === undefined) return usual
  const { spot, small, area } = usual
  if (
    spotClear(room, { at: spot.at, level, small, bridged: !small && area !== undefined }, holding)
  )
    return usual
  const frame = spotFrame(room.wcs)
  const found = searchSpot(port, searchedOf(surface, room), room, frame, (a, plate) =>
    clearOfHolding(port, a, holding, level, plateRadius(plate), frame),
  )
  // the search's regions are as exact as the 2D library's offsets: the check has the last word
  return found === undefined || spotHit(holding, found.spot.at, level) !== undefined
    ? undefined
    : found
}

/**
 * DF1607: the spot on the up face as the run leaves it: a run stopped and started again goes to the
 * program's spot once more, so its own cuts must not have taken it. `usual` while it stays uncut,
 * and when what is left has no place as good (room for the plate).
 * Doc: docs/modes/z-reference.md#the-place-on-the-stock-top-df978
 */
function lastingSpot(r: RunInput, s: FlatSurface, usual: SurfaceSpot): SurfaceSpot {
  const { port, left } = r
  if (left === undefined || Math.abs(regionArea(s.patch) - regionArea(left.patch)) < 1e-6)
    return usual
  if (spotFits(port, left.patch, toolClearance(r.toolRadius), usual.spot.at, r.frame)) return usual
  const found = freeSpot(port, left, r, r.holding)
  return found === undefined ||
    found.small !== usual.small ||
    (found.area === undefined) !== (usual.area === undefined)
    ? usual
    : { ...found, ...(usual.area === undefined ? {} : { area: usual.area }) }
}

/** DF1692: floor `s` as the whole plan leaves it; undefined: gone, or cut deeper. */
const lastFloor = (r: RunInput, s: FlatSurface): FlatSurface | undefined =>
  r.last?.find((x) => x.id === s.id && Math.abs(x.level - s.level) < 1e-6)

type SpotKind = Pick<ZRefCandidate, 'small' | 'bridged'>

/**
 * DF1692: whether a spot of floor `s` is clear of every cut of the whole plan: the piece may have
 * some of them already. A plate that lies across cuts does so only when no more are to come.
 */
function clearOfAll(r: RunInput, s: FlatSurface, kind: SpotKind, at: Vec2): boolean {
  const last = lastFloor(r, s)
  if (last === undefined) return false
  const bare = toolClearance(r.toolRadius)
  const fits = (clearance: number) => spotFits(r.port, last.patch, clearance, at, r.frame)
  if (kind.bridged) return sameArea(s, last) && r.port.contains(last.patch, r.frame.fromWcs(at))
  return fits(kind.small ? bare : Math.max(bare, r.plate / 2 + SPOT_MARGIN))
}

const sameArea = (a: FlatSurface, b: FlatSurface): boolean =>
  Math.abs(regionArea(a.patch) - regionArea(b.patch)) < 1e-6

/**
 * DF1692: the spot on a floor clear of every cut of the whole plan; `usual` when it is, and when no
 * other place is as good.
 * Doc: docs/modes/z-reference.md#a-floor-clear-of-the-whole-plan-df1692
 */
function clearSpot(r: RunInput, s: FlatSurface, usual: SurfaceSpot): SurfaceSpot {
  const kind = (x: SurfaceSpot): SpotKind => ({
    small: x.small,
    bridged: !x.small && x.area !== undefined,
  })
  const last = lastFloor(r, s)
  if (last === undefined || sameArea(s, last) || clearOfAll(r, s, kind(usual), usual.spot.at))
    return usual
  const found = freeSpot(r.port, last, r, r.holding)
  return found !== undefined &&
    found.small === usual.small &&
    found.area === undefined &&
    clearOfAll(r, s, kind(found), found.spot.at)
    ? found
    : usual
}

/** A spot area less what holds a tool, or a plate `plate` across (0: none), off it. */
type Trim = (area: Region, plate: number) => Region | undefined

const untrimmed: Trim = (area) => area

function searchSpot(
  port: Region2dPort,
  { patch, across, toolAcross }: Searched,
  r: TouchOffRoom,
  frame: SpotFrame,
  trim: Trim = untrimmed,
): SurfaceSpot | undefined {
  const bare = toolClearance(r.toolRadius)
  const full = Math.max(bare, r.plate / 2 + SPOT_MARGIN)
  const spotWith = (clearance: number, plate: number): TouchSpot | undefined => {
    if (trim === untrimmed) return touchOffSpot(port, patch, clearance, r.grid, frame)
    const eroded = erodedPatch(port, patch, clearance)
    const area = eroded === undefined ? undefined : trim(eroded, plate)
    return area === undefined ? undefined : spotInArea(port, area, clearance, r.grid, frame)
  }
  const clear = spotWith(full, r.plate)
  if (clear !== undefined) return { spot: clear, small: false }
  if (r.bridge > 0) {
    const b = bridgedSpot(port, { patch, across }, r.bridge, SPOT_MARGIN, r.grid, frame, trim)
    if (b !== undefined) return { spot: b.spot, small: false, area: b.area }
  }
  const spot = full > bare ? spotWith(bare, 0) : undefined
  if (spot !== undefined) return { spot, small: true }
  // DF1620: at last by hand, with the tool's flat end across a groove narrow beside it
  if (toolAcross === undefined) return undefined
  const size = 2 * r.toolRadius
  const on = { patch, across: toolAcross }
  const b = bridgedSpot(port, on, size, SPOT_MARGIN, r.grid, frame, trim)
  return b === undefined ? undefined : { spot: b.spot, small: true, area: b.area }
}

/**
 * DF1132: how much the raw face a setup has up may be off, on an uneven stock; undefined for a side
 * (the flatness is the top's and the bottom's) and a tilted setup (its Z0 is on the plane).
 * Doc: docs/modes/z-reference.md#an-uneven-stock-df1132
 */
export function unevenFace(plan: Pick<LoadedPlan, 'stock'>, setup: SetupDTO): RawOff | undefined {
  const direction = setupDirection(setup)
  if (setup.plane !== undefined || (direction !== '+z' && direction !== '-z')) return undefined
  return rawOff(plan.stock)
}

/** Gives way before every surface it looks for a spot on (`computeSteps`). */
function* runReference(r: RunInput): Stepped<ToolRunZRef> {
  const { plan, port, frame } = r
  const full = Math.max(r.toolRadius, r.plate / 2) + SPOT_MARGIN
  const bare = r.toolRadius + SPOT_MARGIN
  const top = STOCK_FACE[r.direction]
  const candidates: ZRefCandidate[] = []
  const patchOf = new Map<string, FlatSurface>()
  // DF670: where a bridged spot may lie, per surface
  const bridgedArea = new Map<string, Region>()
  // DF1592: the surfaces with a spot, but for the workholding
  const covered: ZRefCandidate[] = []
  for (const s of r.surfaces) {
    yield
    const free = freeSpot(port, s, r, r.holding)
    const found =
      (free === undefined
        ? undefined
        : s.id === top
          ? lastingSpot(r, s, free)
          : clearSpot(r, s, free)) ??
      (r.holding === undefined ? undefined : surfaceSpot(port, s, r))
    if (found === undefined) continue
    const { spot, small, area } = found
    if (area !== undefined) bridgedArea.set(s.id, area)
    patchOf.set(s.id, s)
    const into = free === undefined ? covered : candidates
    into.push({
      surface: s.id,
      label: surfaceLabel(plan, s),
      level: s.level,
      at: spot.at,
      area: regionArea(s.patch),
      small,
      top: s.id === top,
      bridged: !small && area !== undefined,
      ...(free === undefined ? { blocked: true as const } : {}),
    })
  }
  // nowhere to go: the surface the rules give without the workholding, and no spot on it
  if (candidates.length === 0) candidates.push(...covered)
  const all = [...candidates, ...covered.filter((c) => !candidates.includes(c))]
  // whether a WCS point lies in candidate `c`'s spot area
  const fitsCandidate = (c: ZRefCandidate, at: Vec2): boolean => {
    const s = patchOf.get(c.surface)
    if (s === undefined) return false
    const area = bridgedArea.get(c.surface)
    if (area !== undefined) return port.contains(area, frame.fromWcs(at))
    return (
      spotFits(port, s.patch, c.small ? bare : full, at, frame) ||
      (!c.small && spotFits(port, s.patch, bare, at, frame))
    )
  }
  const findings: PlanWarning[] = []
  const base = {
    code: 'plan.zRef' as const,
    planOperationId: r.op.id,
    field: 'zRef',
  }
  const toolName = r.toolNumber > 0 ? `tool ${r.toolNumber}` : 'the tool'
  const candidateParams = (): Record<string, string> => {
    const list = candidates
      .slice(0, 5)
      .map((c) => `${c.surface} ${c.at[0]},${c.at[1]}`)
      .join('; ')
    return list === '' ? {} : { candidates: list }
  }
  const finding = (
    severity: PlanWarning['severity'],
    rule: string,
    message: string,
    params: Record<string, string | number> = {},
    fix?: ZRefCandidate,
    code?: PlanWarning['code'],
  ) =>
    findings.push({
      ...base,
      ...(code === undefined ? {} : { code }),
      severity,
      rule,
      message,
      params: {
        setupId: r.setupId,
        ...params,
        ...(fix === undefined
          ? {}
          : { fixSurface: fix.surface, fixAt: `${fix.at[0]},${fix.at[1]}` }),
        ...candidateParams(),
      },
    })

  // the default rule (docs/modes/z-reference.md#default-rule)
  const stored = r.op.zRef
  const defaultOf = (pool: readonly ZRefCandidate[]): ZRef | undefined => {
    const up = pool.find((c) => c.top)
    // the latest facing with a floor to touch off on; a region facing's only when asked (DF145)
    const facingFloor = (region: boolean): ZRefCandidate | undefined => {
      let facing: ZRefCandidate | undefined
      // what the last run left comes before every facing of the plan
      let latest = -1
      if (!region)
        facing = pool.find((c) => {
          const owner = patchOf.get(c.surface)?.owner
          return owner !== undefined && r.asCutFloors.get(owner) === 'facing'
        })
      for (const c of pool) {
        const owner = patchOf.get(c.surface)?.owner
        // the design's operation: PF3's frame facing is a region facing in the workpiece
        // (`frameFacing`) but a whole-face facing of the part
        const g = owner === undefined ? undefined : plan.part.operations.find((o) => o.id === owner)
        const at = owner === undefined ? undefined : r.cutBy.get(owner)
        // DF280: never a sloped facing's
        if (
          g?.kind === 'facing' &&
          (g.region !== undefined) === region &&
          g.slope === undefined &&
          at !== undefined &&
          at.index > latest
        ) {
          latest = at.index
          facing = c
        }
      }
      return facing
    }
    const asDefault = (c: ZRefCandidate | undefined, rule: ZRefRule): ZRef | undefined =>
      c === undefined ? undefined : { ...c, chosen: false, rule, manual: false }
    const usual =
      asDefault(up, 'top') ??
      asDefault(facingFloor(false), 'facing') ??
      asDefault([...pool].sort((a, b) => b.area - a.area)[0], 'largest')
    // DF1132: an uneven raw top gives way to a faced floor the touch plate lies on as well
    const plateFits = (c: ZRefCandidate | undefined) =>
      c === undefined || (c.small && up?.small !== true) ? undefined : c
    const faced =
      r.uneven && up !== undefined
        ? asDefault(plateFits(facingFloor(false)) ?? plateFits(facingFloor(true)), 'facing')
        : undefined
    // a spot stored without a surface is on the surface it was moved on
    const spotOnTop =
      faced !== undefined &&
      usual !== undefined &&
      stored !== undefined &&
      stored.surface === undefined &&
      (stored.at === undefined
        ? stored.manual === true
        : !fitsCandidate(faced, stored.at) &&
          (stored.manual === true || fitsCandidate(usual, stored.at)))
    return spotOnTop ? usual : (faced ?? usual)
  }
  // a spot stored without a surface is judged where it is, also on a covered surface (DF1592)
  const byDefault = defaultOf(
    stored !== undefined && stored.surface === undefined ? all : candidates,
  )
  // what a finding offers instead: with a spot to go to
  const free = defaultOf(candidates)
  const remedy = free?.blocked === true ? undefined : free

  let zRef: ZRef | undefined = byDefault
  // DF670: a surface the user confirmed: any upward surface that exists, the spot anywhere on it;
  // what the rules would refuse is a warning, not an error
  const confirmedId = stored?.manual === true ? (stored.surface ?? byDefault?.surface) : undefined
  const confirmed =
    confirmedId === undefined ? undefined : r.surfaces.find((s) => s.id === confirmedId)
  let manualArea: Region | undefined
  let unusable: ZRefUnusable | undefined
  if (confirmed !== undefined) {
    const c = all.find((x) => x.surface === confirmed.id)
    const at: Vec2 = stored?.at ?? c?.at ?? suggestedSpot(port, confirmed, r.grid, frame)
    zRef = {
      surface: confirmed.id,
      label: surfaceLabel(plan, confirmed),
      level: confirmed.level,
      at: [at[0], at[1]],
      area: regionArea(confirmed.patch),
      small: c?.small ?? false,
      top: confirmed.id === top,
      bridged: c?.bridged ?? false,
      chosen: true,
      rule: 'chosen',
      manual: true,
    }
    if (c === undefined || !fitsCandidate(c, at)) {
      manualArea = filledPatch(standing(confirmed))
      const over = !port.contains(confirmed.patch, frame.fromWcs(at))
      finding(
        'warning',
        'manual',
        over
          ? `${capital(toolName)} touches off at X${at[0]} Y${at[1]} over a cut in ${zRefText(zRef)}, as you chose: the touch plate must lie across the cut, flat on the material around it`
          : `${capital(toolName)} touches off at X${at[0]} Y${at[1]} on ${zRefText(zRef)}, as you chose, close to cuts: check the touch plate lies flat`,
        { surface: confirmed.id, over: over ? 1 : 0 },
      )
    }
  } else if (stored?.surface !== undefined) {
    const c = all.find((x) => x.surface === stored.surface)
    if (c !== undefined) zRef = { ...c, chosen: true, rule: 'chosen', manual: false }
    else {
      zRef = undefined
      const why = unavailable(r, stored.surface)
      unusable = { label: why.label, rule: why.rule }
      // DF135: the surface was there when the plan was cut but cut operations removed it
      // (`plan.zRefGone`, docs/modes/cut-state.md#setups-and-work-zero)
      const gone = why.rule === 'cutAway' && r.afterCut
      finding(
        'error',
        gone ? 'zRefGone' : why.rule,
        gone
          ? `${why.message}: the operations already cut removed it; touch off on a surface that still exists`
          : why.message,
        { surface: stored.surface },
        remedy,
        gone ? 'plan.zRefGone' : undefined,
      )
    }
  }
  if (zRef !== undefined && confirmed === undefined && stored?.at !== undefined) {
    const fits = fitsCandidate(zRef, stored.at)
    const { blocked: _, ...on } = zRef
    zRef = { ...on, at: [stored.at[0], stored.at[1]], chosen: true, rule: 'chosen' }
    if (!fits)
      finding(
        'error',
        'spotNotFlat',
        `the touch-off spot X${stored.at[0]} Y${stored.at[1]} is not on a flat part of ${zRefText(zRef)} with room for ${toolName}`,
        { surface: zRef.surface },
        remedy,
      )
  }
  // DF1592: the user's own spot stays where it is and says so; a default one has nowhere to go
  if (zRef !== undefined && r.holding !== undefined) {
    const item =
      stored?.at === undefined && zRef.blocked !== true && !zRef.manual
        ? undefined
        : spotHit(r.holding, zRef.at, zRef.level)
    if (stored?.at !== undefined && item !== undefined)
      finding(
        'error',
        'spotBlocked',
        `${capital(toolName)} cannot touch off at X${zRef.at[0]} Y${zRef.at[1]}: ${item} is in the way (margin ${r.holding.margin} mm)`,
        { surface: zRef.surface, item },
        remedy,
      )
    else if (zRef.blocked === true || item !== undefined) {
      zRef = { ...zRef, blocked: true }
      finding(
        'warning',
        'noFreeSpot',
        `No place on ${zRefText(zRef)} is clear of the workholding for ${toolName} to touch off Z: move an item, or choose another surface`,
        { surface: zRef.surface },
      )
    }
  }
  // DF1562: nothing in a tilted setup is level but what its own plane's cuts left
  const onPlane =
    r.planeId !== undefined && zRef === undefined && stored === undefined
      ? { ...(r.below === undefined ? {} : { below: r.below }) }
      : undefined
  if (onPlane !== undefined) {
    // the first tool's zero is the setup's own (the program's header)
    if (r.run > 0)
      finding(
        'info',
        'onPlane',
        `no level surface is left for ${toolName} to touch off Z on: Z0 is on the plane ${planeName(r)}`,
      )
  } else if (r.planeId !== undefined && zRef === undefined && stored?.surface === undefined)
    finding(
      'error',
      'notLevel',
      `the touch-off spot chosen for ${toolName} is on no surface that is level in this setup (tilted to the plane ${planeName(r)}): choose the default`,
    )
  else if (zRef === undefined && stored?.surface === undefined)
    finding(
      'error',
      'none',
      r.surfaces.length === 0 && r.faceTakenBy?.some(isAsCutId) === true
        ? `nothing is left for ${toolName} to touch off Z on: the last run cut the ${DIRECTION_LABEL[r.direction]} face away (${takenByText(plan, r.faceTakenBy.filter(isAsCutId))}), and how high it left it is not known for certain`
        : r.surfaces.length === 0 && r.faceTakenBy !== undefined && r.faceTakenBy.length > 0
          ? `nothing is left for ${toolName} to touch off Z on: ${takenByText(plan, r.faceTakenBy)} cut the ${DIRECTION_LABEL[r.direction]} face away in an earlier setup; machine ${r.setupName} before it`
          : r.surfaces.length === 0 && cutOnPlanes(r).length > 0
            ? `no level surface is left for ${toolName} to touch off Z on after ${takenByText(plan, cutOnPlanes(r))} on a tilted plane: machine ${r.setupName} before it`
            : `no flat, upward surface is left for ${toolName} to touch off Z on: choose one`,
    )
  if (zRef !== undefined && !zRef.chosen && zRef.rule === 'largest')
    finding(
      'warning',
      'chosen',
      `${capital(toolName)} touches off on ${zRefText(zRef)}; check it`,
      { surface: zRef.surface },
    )
  // DF151: after a cut-off with no side named the part, the default spot may be on the offcut
  const cutOff = r.cutOffs.at(-1)
  if (zRef !== undefined && zRef.blocked !== true && !zRef.chosen && cutOff !== undefined)
    finding(
      'warning',
      'cutOff',
      `${capital(toolName)} touches off at X${zRef.at[0]} Y${zRef.at[1]} after ${planOperationLabel(plan.dto.design.part, cutOff.op.designOperationIds)} has cut the stock in two, and no side is named the part: the spot may be on the loose offcut. Name the part's side (a one-sided chamfer on the Line) or choose a spot on the part`,
      { surface: zRef.surface, line: cutOff.line },
    )
  // DF670: the plate lies across cuts at a spot DFYOM found (a confirmed one has its own warning)
  if (zRef?.bridged === true && zRef.blocked !== true && manualArea === undefined)
    finding(
      'info',
      'bridged',
      `${capital(toolName)} touches off on ${zRefText(zRef)} with the touch plate across cuts: check it lies flat on the material around them`,
      { surface: zRef.surface },
    )
  if (zRef?.small === true && zRef.blocked !== true && manualArea === undefined)
    finding(
      'info',
      'small',
      `${zRefText(zRef)} has room for ${toolName} but not for the touch plate: touch off by hand (paper or feeler), or choose another surface`,
      { surface: zRef.surface },
    )
  const owner = surfaceOwner(r, zRef)
  const cutter = owner === undefined ? undefined : r.cutBy.get(owner)
  const floor =
    zRef === undefined || cutter === undefined
      ? undefined
      : {
          planOperationId: cutter.op.id,
          clear:
            zRef.blocked !== true &&
            r.surfaces.some((s) => s.id === zRef.surface && clearOfAll(r, s, zRef, zRef.at)),
        }
  let outline: ZRefOutline | undefined
  const drawn =
    zRef === undefined
      ? undefined
      : (patchOf.get(zRef.surface) ?? (confirmed?.id === zRef.surface ? confirmed : undefined))
  if (zRef !== undefined && drawn !== undefined) {
    const clearance = zRef.small || zRef.bridged || manualArea !== undefined ? bare : full
    const area =
      manualArea ?? bridgedArea.get(zRef.surface) ?? keptArea(port, drawn.patch, clearance)
    outline = {
      patch: patchPolygons(drawn.patch, frame),
      spotArea: area === undefined ? [] : patchPolygons(area, frame),
      clearance,
      grid: r.grid,
    }
  }
  // DF670: the surfaces to choose and confirm, when the run needs them
  const needed = confirmed !== undefined || findings.some((f) => f.severity === 'error')
  const pickable: ZRefPickable[] = !needed
    ? []
    : r.surfaces.map((s) => {
        const c = all.find((x) => x.surface === s.id)
        return {
          surface: s.id,
          label: surfaceLabel(plan, s),
          level: s.level,
          at: c?.at ?? suggestedSpot(port, s, r.grid, frame),
          area: regionArea(s.patch),
          top: s.id === top,
          eligible: c !== undefined,
          patch: patchPolygons(s.patch, frame),
        }
      })
  return {
    setupId: r.setupId,
    planOperationId: r.op.id,
    run: r.run,
    toolNumber: r.toolNumber,
    zRef,
    ...(floor === undefined ? {} : { floor }),
    ...(unusable === undefined ? {} : { unusable }),
    ...(onPlane === undefined ? {} : { onPlane }),
    candidates,
    findings,
    outline,
    pickable,
  }
}

/** The design operation whose floor the reference is on; undefined: the up face, or none. */
const surfaceOwner = (r: RunInput, zRef: ZRef | undefined): string | undefined =>
  zRef === undefined || zRef.top ? undefined : r.surfaces.find((s) => s.id === zRef.surface)?.owner

/**
 * DF670: the bridged spot of a patch whose cuts leave no spot clear of them with room for the
 * plate: the plate (`plate` across) lies on the patch with its holes up to half the plate filled,
 * the spot keeps `clear` from every cut, and at least `BRIDGE_SOLID` of the plate rests on
 * material. Undefined when there is no such spot.
 * Doc: docs/modes/z-reference.md#bridged-touch-off-df670
 */
function bridgedSpot(
  port: Region2dPort,
  { patch, across }: Pick<Searched, 'patch' | 'across'>,
  plate: number,
  clear: number,
  grid: number,
  frame: SpotFrame,
  trim: Trim,
): { spot: TouchSpot; area: Region } | undefined {
  const filled = bridgedPatch(across ?? patch, plate / 2) ?? across
  if (filled === undefined) return undefined
  const room = erodedPatch(port, filled, plate / 2 + SPOT_MARGIN)
  const away = erodedPatch(port, patch, clear)
  if (room === undefined || away === undefined) return undefined
  const both = port.intersect(room, away).mapOr<Region | undefined>(undefined, (x) => x)
  const area = both === undefined ? undefined : trim(both, plate)
  if (area === undefined || area.pieces.length === 0 || regionArea(area) <= 0) return undefined
  const spot = spotInArea(port, area, clear, grid, frame)
  if (spot === undefined) return undefined
  if (solidShare(port, patch, spot.at, plate / 2, frame) < BRIDGE_SOLID) return undefined
  return { spot, area }
}

/** DF670: a spot on a patch for the user to start from: farthest from its cuts, on the grid. */
function suggestedSpot(
  port: Region2dPort,
  surface: FlatSurface,
  grid: number,
  frame: SpotFrame,
): Vec2 {
  const patch = regionArea(surface.patch) > 0 ? surface.patch : standing(surface)
  const spot = spotInArea(port, patch, 0, grid, frame)
  if (spot !== undefined) return spot.at
  const b = chainBounds(regionLoops(patch).flatMap((l) => l.elements))
  if (b === undefined) return [0, 0]
  const c = frame.toWcs([(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2])
  return [Math.round(c[0] / grid) * grid + 0, Math.round(c[1] / grid) * grid + 0]
}

/** DF1562: the operations on user planes that ran before the run; none in a tilted setup. */
const cutOnPlanes = (r: RunInput): readonly string[] =>
  r.planeId !== undefined
    ? []
    : [...r.cutBy.keys()].filter((id) => r.byId.get(id)?.plane !== undefined)

/** The name of the setup's plane, or of plane `id`. */
const planeName = (r: RunInput, id = r.planeId): string =>
  r.plan.part.planes?.find((p) => p.id === id)?.name ?? id ?? ''

const noRoom = (label: string): string =>
  `${label} has no place clear of the cuts in it with room for the tool`

/**
 * Why a stored surface is not eligible for the run: `notLevel` (DF1562), `missing`, `notFlat`,
 * `notYetCut`, `cutAway`.
 */
function unavailable(
  r: RunInput,
  surface: string,
): { rule: ZRefUnusable['rule']; label: string; message: string } {
  const stockFace = Object.entries(STOCK_FACE).find(([, id]) => id === surface)
  if (stockFace !== undefined) {
    const label = `${capital(DIRECTION_LABEL[stockFace[0] as Direction])} face`
    if (r.planeId !== undefined)
      return {
        rule: 'notLevel',
        label,
        message: `the ${DIRECTION_LABEL[stockFace[0] as Direction]} face is not level in this setup, which is tilted to the plane ${planeName(r)}: Z0 would be off by its slope`,
      }
    if (stockFace[0] !== r.direction)
      return { rule: 'notFlat', label, message: `${surface} does not face up in this setup` }
    if (r.surfaces.some((s) => s.id === surface && s.spoiled !== undefined))
      return { rule: 'notFlat', label, message: noRoom(label) }
    return {
      rule: 'cutAway',
      label,
      message: `${surface} is cut away before this tool starts (no flat patch left for a touch-off spot)`,
    }
  }
  const m = /^(.+)\.floor$/.exec(surface)
  const owner = m?.[1]
  if (owner !== undefined && isAsCutId(owner)) {
    const label = surfaceLabel(r.plan, { owner, direction: r.direction })
    return r.asCutFloors.has(owner)
      ? { rule: 'cutAway', label, message: `${label} is cut away before this tool starts` }
      : { rule: 'missing', label, message: `${label} is not there, or its height is not known` }
  }
  const g = owner === undefined ? undefined : r.byId.get(owner)
  if (owner === undefined || g === undefined)
    return {
      rule: 'missing',
      label: surface,
      message: `the Z reference surface ${surface} no longer exists`,
    }
  const label = `${planOperationLabel(r.plan.dto.design.part, [owner])} floor`
  // DF1562: a floor is level only in the setup of its own plane
  if (g.plane?.id !== r.planeId)
    return {
      rule: 'notLevel',
      label,
      message: `${label} is not level in this setup${
        g.plane === undefined
          ? `, which is tilted to the plane ${planeName(r)}`
          : `: it lies on the plane ${planeName(r, g.plane.id)}`
      }: Z0 would be off by its slope`,
    }
  // DF280: a sloped floor is not flat
  const kindOk =
    ((g.kind === 'facing' || g.kind === 'pocket') && g.slope === undefined) ||
    (g.kind === 'profile' && g.depth !== undefined)
  if (!kindOk || (g.direction ?? '+z') !== r.direction)
    return {
      rule: 'notFlat',
      label,
      message: `${label} is not a flat surface facing up in this setup`,
    }
  const cut = r.cutBy.get(owner)
  // DF1620: it stands, with grooves or a finish all over it
  if (cut?.flat === true && r.surfaces.some((s) => s.id === surface && s.spoiled !== undefined))
    return { rule: 'notFlat', label, message: noRoom(label) }
  if (cut === undefined)
    return {
      rule: 'notYetCut',
      label,
      message: `${label} is cut after this tool starts: it does not exist yet`,
    }
  if (!cut.flat)
    return { rule: 'notFlat', label, message: `${label} is not cut flat (no flat end mill)` }
  return {
    rule: 'cutAway',
    label,
    message: `${label} is cut away before this tool starts (no flat patch left for a touch-off spot)`,
  }
}
