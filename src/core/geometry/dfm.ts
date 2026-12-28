/**
 * Parameter and tool DFM checks: synchronous, pure and total, run by the design commands on
 * every change (the geometry checks run in the evaluation, `checks.ts`).
 * Doc: docs/modes/design.md#dfm-checks (rules per operation in its DFM-warnings columns),
 * docs/architecture/geometry.md#evaluation-checks, docs/modes/design-v0.2.md#dfm-access-checks
 *
 * Inputs are the resolved float64 mm of `PartGeometryInput` plus the tool library reduced to
 * the fields the rules need. With an empty library only the geometric rules run. Each operation
 * is checked in its face frame: the stock face rectangle of its direction and the stock extent
 * along its normal stand in for the stock's length × width and thickness (`localStock`).
 *
 * v0.3 shapes (K4, docs/modes/design-v0.3.md#dfm-checks-for-shapes): general shapes (named,
 * rotated, `on`) read their resolved loops through `ShapeMeasure` (shape-measure.ts, the 2D port
 * in `region2d`); without a port their region rules are skipped.
 *
 * DFM in waste (D4, docs/modes/design-llm-first.md#dfm-in-waste): corners, rest material and the
 * corner fit rule skip what lies only in the face's offcut or frame (`waste.ts`); an operation
 * whose whole removal lies there gets no corner, width, rest or reach findings (`WASTE_SILENT`).
 */
import { slopeZ } from './slope'
import { lineOfProfile, withToolSlot } from './line-profile'
import type { ToolType } from '../library/tool.dto'
import type { Region2dPort } from './2d/port'
import { chainBounds, regionLoops, type Bounds2 } from './2d/model'
import { closestOnChains, regionContains } from './2d/measure'
import {
  adjacentStockFaces,
  DIRECTION,
  DIRECTION_LABEL,
  DIRECTIONS,
  faceFrame,
  localStock,
  oppositeDirection,
  type Direction,
} from './face'
import {
  chamferDepth,
  isLoopChamfer,
  isWallChamfer,
  loopChamferDepth,
  loopChamferTabGap,
  skinHeight,
  tabHeight,
  type CircleChamferGeometry,
  type LoopChamferGeometry,
  CHORD_TOLERANCE,
  EPSILON,
  type DfmSuggestion,
  type DfmWarning,
  type DfmWarningCode,
  type OperationGeometry,
  type PartGeometryInput,
  type StockGeometry,
  type Shape as OperationShape,
  type Vec2,
  applyPlacement,
  unapplyPlacement,
  isAnalyticOperation,
  outlinesPart,
  type AnalyticOperation,
  type ProfileSkin,
} from './model'
import { inradius, slotCoversOpening } from './operations'
import { neighbourFindings } from './outline-neighbours'
import { bandLeft } from './band-left'
import { planeLocal } from './plane'
import { reliefTakes } from './relief'
import { thinReliefs } from './relief-checks'
import { rectangleCorners, rectangleWallCorner, type FaceRect } from './open-sides'
import { pocketRegion, profileChain, profileOutlines, regionPocket } from './outline'
import { SHAPE_CHORD_BUDGET, shapeChords } from './shape-solids'
import { fittingTabs, slotCovers, tabGaps } from './tab-gaps'
import { resolveProfileTabs } from './tab-hold'
import { defaultBeforeStaying, skinsGone, skinTopDepth } from './through-depth'
import { FIT_SLACK, shapeMeasure, wallCorners, type ShapeMeasure } from './shape-measure'
import {
  chamferIncomplete,
  chamferMeets,
  chamferMeetsBetween,
  narrowestMeet,
  type MeetOp,
} from './chamfer-findings'
import {
  elementPoint,
  isLevelDepth,
  lineChains,
  lineDeepestPoint,
  lineMaxDepth,
  lineMinDepth,
  cutterEdgeHeight,
} from './line'
import { LINE_MERGE_WALL, lineMerges } from './line-merge'
import type { RestPiece } from './2d/rest-material'
import type { Uncut } from './2d/uncut'
import {
  boresHole,
  chamferFit,
  FLUTE_MARGIN,
  flutesFit,
  reachDepth,
  toolFit,
  wallDepth,
} from './tool-fit'
import { holeRegion } from './through-depth'
import { finishChecks } from './finish-checks'
import { markChecks } from './mark-checks'
import { faceWaste, type FaceWaste } from './waste'

/** A library tool as the DFM rules see it (mm). */
export interface DfmTool {
  readonly type: ToolType
  readonly diameter: number
  /**
   * Bull-nose corner radius (RE); flat = 0 and ball = diameter / 2 are derived; a corner rounding
   * end mill's concave radius (EB6).
   */
  readonly cornerRadius?: number
  /** Chamfer mill only: included angle, degrees. */
  readonly angle?: number
  /** Chamfer mill: tip diameter (0 = pointed); tapered ball end mill: the ball Ø; corner rounding: its pilot. */
  readonly tipDiameter?: number
  /** Tapered ball end mill only: the angle per side, degrees (docs/modes/tapered-ball-nose.md). */
  readonly taperAngle?: number
  /** How deep it reaches: its default stickout, else its flute length (`dfm.reach`). */
  readonly reach?: number
  /** Flute length LCF (specific tools only): the wall depth it cuts (fit rule `flutes`, DF89). */
  readonly fluteLength?: number
  /** Shank Ø when the library knows it: narrower than the cutter, it clears the wall (DF89). */
  readonly shankDiameter?: number
}

/** Flat, bull-nose or ball end mill (not a drill, not a chamfer mill). */
export const isEndMill = (t: Pick<DfmTool, 'type'>): boolean =>
  t.type === 'flatEndMill' || t.type === 'bullNoseEndMill' || t.type === 'ballEndMill'

/** The operation's own tool (its design tool field, docs/modes/design-v0.2.md#dfm-with-the-tool). */
export interface OperationTool {
  /** A generalized tool has no `reach` (no lengths). */
  readonly tool: DfmTool
  readonly generalized: boolean
  readonly locked: boolean
  /** "6 mm flat end mill" or the library tool's name, for messages. */
  readonly label: string
}

export interface ParameterCheckOptions {
  /** The whole tool library, not a chosen machine. */
  readonly tools: readonly DfmTool[]
  /** Picks the thresholds that differ per unit system (facing: 3 mm / 1/8″). */
  readonly unitSystem: 'metric' | 'inch'
  /** Each operation's tool by operation id; absent = none chosen yet (no own-tool rules). */
  readonly operationTools?: Readonly<Record<string, OperationTool>>
  /** The 2D port for general shapes (v0.3); absent = their region rules are skipped. */
  readonly region2d?: Region2dPort
  /**
   * DF911: the part frame's rectangle for each pocket (by operation id) whose sides and corners
   * open on it into the waste (`pocketSides`, design/open-faces.ts); absent = the stock face.
   * Doc: docs/plans/proposal-stock-and-part.md#open-sides-in-design-df911
   */
  readonly pocketSides?: ReadonlyMap<string, FaceRect>
}

/** A tool matches a nominal size within this (mm): a drill's diameter, a bull-nose radius. */
export const TOOL_MATCH_TOLERANCE = 0.01

const FACING_DEEP = { metric: 3, inch: 25.4 / 8 } as const
const POCKET_DEPTH_RATIO = 4
const HOLE_DEPTH_RATIO = 5
/** Smallest tab thickness and width (mm): 1 mm / 1/32″. */
const TAB_MIN = { metric: 1, inch: 25.4 / 32 } as const
/** Tabs taller than this (mm, 5 mm / 3/16″) and than half the material are `dfm.tabsTall` (DF90). */
const TAB_TALL = { metric: 5, inch: (25.4 * 3) / 16 } as const
/** Fit rules after which rest material is not reported (the tool cannot make the cut at all). */
const NO_REST_RULES: ReadonlySet<string> = new Set(['type', 'width'])
/** Inside corners of a shape reported one by one; the rest go into one count warning. */
const CORNERS_LISTED = 10

type Op<K extends OperationGeometry['kind']> = Extract<OperationGeometry, { kind: K }>

/** Formats mm for messages (≤ 3 decimals, no trailing zeros). */
const mm = (v: number): string => `${Number(v.toFixed(3))} mm`
const atLeast = (value: number): DfmSuggestion => ({ relation: 'atLeast', value })
const atMost = (value: number): DfmSuggestion => ({ relation: 'atMost', value })

function warning(
  code: DfmWarningCode,
  op: OperationGeometry,
  parameter: string,
  message: string,
  params: DfmWarning['params'],
  extra: { severity?: DfmWarning['severity']; suggestion?: DfmSuggestion } = {},
): DfmWarning {
  return {
    code,
    severity: extra.severity ?? 'warning',
    message: `${op.id}: ${message}`,
    operation: op.id,
    parameter,
    params,
    ...(extra.suggestion !== undefined && { suggestion: extra.suggestion }),
  }
}

/** Library facts the rules need. */
interface Library {
  readonly empty: boolean
  /** Smallest end-mill diameter (flat, bull-nose, ball); undefined without end mills. */
  readonly minEndMill: number | undefined
  readonly tools: readonly DfmTool[]
}

function library(tools: readonly DfmTool[]): Library {
  const endMills = tools.filter(isEndMill).map((t) => t.diameter)
  return {
    empty: tools.length === 0,
    minEndMill: endMills.length === 0 ? undefined : Math.min(...endMills),
    tools,
  }
}

/**
 * Findings that do not fire for an operation whose whole removal lies in waste (D4): its inside
 * corners, its width against the tools, rest material and reach. `dfm.toolUnfit` only for the
 * geometric rules in `WASTE_SILENT_RULES` (a wrong tool type still is one).
 */
const WASTE_SILENT: ReadonlySet<DfmWarningCode> = new Set<DfmWarningCode>([
  'dfm.cornerSharp',
  'dfm.cornerTooSmall',
  'dfm.pocketNoToolFits',
  'dfm.pocketDeepNarrow',
  'dfm.restMaterial',
  'dfm.reach',
  'dfm.toolUnfit',
])
const WASTE_SILENT_RULES: ReadonlySet<string> = new Set([
  'cornerRadius',
  'width',
  'reach',
  'flutes',
])
const wasteSilent = (w: DfmWarning): boolean =>
  WASTE_SILENT.has(w.code) &&
  (w.code !== 'dfm.toolUnfit' || WASTE_SILENT_RULES.has(String(w.params['rule'])))

/** Whether the operation's removal lies wholly in waste (pockets and drillings; D4). */
function whollyInWaste(
  op: OperationGeometry,
  waste: FaceWaste,
  stock: StockGeometry,
  port: Region2dPort | undefined,
): boolean {
  if (op.kind === 'pocket') return waste.holds(pocketRegion(op).region)
  if (op.kind !== 'drilling' || port === undefined) return false
  const hole = holeRegion(op, stock, port)
  return hole !== undefined && waste.holds(hole)
}

/**
 * FR6: the warnings of a profile of several outlines checked one outline at a time
 * (`profileOutlines`), one of each code and parameter (the first outline's that has it); any other
 * operation's as `check` gives them.
 */
function perOutline(
  op: OperationGeometry,
  check: (op: OperationGeometry) => DfmWarning[],
): DfmWarning[] {
  const views = op.kind === 'profile' ? profileOutlines(op) : [op]
  if (views.length === 1) return check(op)
  const seen = new Set<string>()
  return views.flatMap(check).filter((w) => {
    const key = `${w.code}\0${w.operation ?? ''}\0${w.parameter ?? ''}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Every parameter and tool warning of the part, in operation order. */
export function parameterChecks(
  input: PartGeometryInput,
  options: ParameterCheckOptions,
): DfmWarning[] {
  const lib = library(options.tools)
  const notInLibrary = new Set<string>()
  const tools = options.operationTools ?? {}
  // the waste of each face, built on first use (D4)
  const wastes = new Map<Direction, FaceWaste | undefined>()
  const wasteOf = (d: Direction): FaceWaste | undefined => {
    if (!wastes.has(d)) wastes.set(d, faceWaste(input.operations, d, input.stock, options.region2d))
    return wastes.get(d)
  }
  const perOperation = input.operations.flatMap((whole) => perOutline(whole, checkOne))
  return [
    ...perOperation,
    ...skinRoom(input, options.region2d, perOperation),
    ...setups(input),
    ...neighbourWarnings(input),
  ]

  function checkOne(op: OperationGeometry): DfmWarning[] {
    // SM-10b: on a user plane, checked in the plane's frame against its section of the stock
    // (no waste: through profiles stand on axis faces)
    if (op.plane !== undefined) {
      const local = planeLocal({ ...op, plane: op.plane }, input.stock)
      return [
        ...operationChecks(local.op, local.stock, undefined, local.stock),
        ...reliefRules(local.op, sameFace(op, input), local.stock),
      ].map((w) => shifted(w, local.shift))
    }
    const found = [
      ...operationChecks(op),
      ...reliefRules(op, sameFace(op, input), localStock(directionOf(op), input.stock)),
    ]
    const waste = wasteOf(directionOf(op))
    if (waste === undefined || !found.some(wasteSilent)) return found
    return whollyInWaste(op, waste, input.stock, options.region2d)
      ? found.filter((w) => !wasteSilent(w))
      : found
  }

  function operationChecks(
    op: OperationGeometry,
    stock = localStock(directionOf(op), input.stock),
    waste = wasteOf(directionOf(op)),
    // DF911: a pocket that opens into the waste has its open sides on the part frame
    sides: FaceRect = options.pocketSides?.get(op.id) ?? stock,
  ): DfmWarning[] {
    const own = Object.hasOwn(tools, op.id) ? tools[op.id] : undefined
    // general shapes only: v0.1 contours keep their analytic rules
    const measure =
      options.region2d !== undefined && (op.kind === 'pocket' || op.kind === 'profile')
        ? isAnalyticOperation(op) && op.relief === undefined
          ? undefined
          : shapeMeasure(options.region2d, op, sides, stock)
        : undefined
    const tool = [
      ...(own === undefined
        ? []
        : ownTool(op, own, stock, lib, options, notInLibrary, measure, waste, sides)),
      ...roughingNoGain(op, own, tools),
    ]
    // `dfm.shapeHeavy`: a general shape's chords over the evaluation budget (G1, D29)
    // DF108: a pattern's roughing pocket leaves rest on purpose; the pattern's pocket reports the
    // shape's corners, width and size
    // DF122 R4: a roughing profile likewise (its owner reports corners, slot and tabs)
    const roughing = (op.kind === 'pocket' || op.kind === 'profile') && op.roughing === true
    const heavy =
      (op.kind === 'pocket' || op.kind === 'profile') && !isAnalyticOperation(op) && !roughing
        ? shapeHeavy(op)
        : []
    switch (op.kind) {
      case 'facing':
        return [...facing(op, options.unitSystem), ...regionOutside(op, stock), ...tool]
      case 'pocket':
        return [
          ...(roughing
            ? []
            : isAnalyticOperation(op)
              ? pocket(op, sides, lib, waste)
              : shapePocket(op, stock, lib, measure, waste, sides)),
          ...reach(op, stock, lib, own, options.unitSystem, measure),
          ...heavy,
          ...tool,
        ]
      case 'drilling':
        return [
          ...drilling(op, stock, lib),
          ...reach(op, stock, lib, own, options.unitSystem),
          ...tool,
        ]
      case 'chamfer':
        return [
          ...chamfer(op, input.operations, stock, input.stock, lib, options.region2d, own),
          ...reach(op, stock, lib, own, options.unitSystem),
          ...tool,
        ]
      case 'line':
        return [...lineChecks(op, own), ...tool]
      case 'mark':
        // DF234 LZ7: no tool; where it lies (docs/modes/design-mark.md#checks-dfm)
        return markChecks(op, input.operations, input.stock, options.region2d)
      case 'surfaceFinish':
        // DF1359: no tool in Design; where it lies (docs/modes/surface-finish.md#checks)
        return finishChecks(op, input.operations, input.stock, options.region2d)
      case 'profile':
        return [
          // FR6: an outline of several (`perOutline`) is no operation of the input
          ...(roughing
            ? []
            : isAnalyticOperation(op)
              ? profile(op, stock, lib, options.unitSystem, waste)
              : options.region2d === undefined
                ? []
                : shapeProfile(op, stock, lib, options.unitSystem, measure, waste)),
          ...(own === undefined
            ? []
            : tabsMerge(withToolSlot(op, own.tool.diameter), own, stock, options)),
          // DF1198 LC4: a tabbed Line: grooves of its own that run together
          ...(op.line === true ? lineMergeFindings(op, lineOfProfile(op, stock)) : []),
          ...(options.region2d === undefined || !input.operations.includes(op)
            ? []
            : profileBandLeft(op, input, options.region2d, waste)),
          ...reach(op, stock, lib, own, options.unitSystem),
          ...heavy,
          ...tool,
        ]
    }
  }
}

/** A Line shallower than this is a hairline a stock height error erases (mm). */
export const LINE_SHALLOW = 0.05

/**
 * A Line's findings (engraved-patterns.md § DFM): `dfm.lineTooDeep` when its deepest point is
 * beyond the cutter's cutting length (a V-bit's edge height (DC − dt) / 2 / tan(α/2) or a tapered
 * ball's h_D, at most its flute length when known; an end mill's flute length; the marker at the deepest place), `dfm.lineShallow` (info) under 0.05 mm,
 * `dfm.lineMerge` (E4) where two grooves leave a wall under 0.3 mm (markers at up to 10 places).
 */
function lineChecks(op: Op<'line'>, own: OperationTool | undefined): DfmWarning[] {
  const out: DfmWarning[] = lineMergeFindings(op, op)
  const deepest = lineMaxDepth(op)
  // a V-bit or tapered ball cuts to its cone's height or its flute length, whichever is shorter:
  // a sharp engraving bit's cone (15°, Ø3.175: 12 mm) is often longer than its flutes (DF123),
  // a tapered ball's flutes often end first (docs/modes/tapered-ball-nose.md#line-operation)
  const flutes = own?.tool.fluteLength
  const edge = cutterEdgeHeight(op.cutter)
  const shaped = own?.tool.type === 'chamferMill' || own?.tool.type === 'taperedBallEndMill'
  const cuts =
    edge === undefined ? flutes : flutes === undefined || !shaped ? edge : Math.min(edge, flutes)
  if (cuts !== undefined && deepest > cuts + EPSILON) {
    const at = deepestPoint(op)
    out.push(
      warning(
        'dfm.lineTooDeep',
        op,
        'depth',
        `the line is ${mm(deepest)} deep, the tool cuts ${mm(cuts)} deep`,
        { depth: deepest, cuts, ...(at !== undefined && { at }) },
      ),
    )
  }
  const shallowest = lineMinDepth(op)
  if (shallowest < LINE_SHALLOW - EPSILON)
    out.push(
      warning(
        'dfm.lineShallow',
        op,
        'depth',
        `the line is ${mm(shallowest)} deep at its shallowest: a stock height error erases it`,
        { depth: shallowest, minimum: LINE_SHALLOW },
        { severity: 'info' },
      ),
    )
  return out
}

/** `dfm.lineMerge` (E4) of `op`, whose lines are `line`'s. */
function lineMergeFindings(op: OperationGeometry, line: Op<'line'>): DfmWarning[] {
  const merges = lineMerges(line)
  if (merges.length === 0) return []
  const thin = merges[0]!
  const wall = Math.round(thin.wall * 1000) / 1000
  return [
    warning(
      'dfm.lineMerge',
      op,
      'depth',
      wall > 0
        ? `two grooves leave a ${mm(wall)} wall between them (under ${mm(LINE_MERGE_WALL)}): it breaks away`
        : `two grooves overlap: the wall between them is gone`,
      {
        wall,
        limit: LINE_MERGE_WALL,
        count: merges.length,
        at: [thin.at[0], thin.at[1]],
        points: merges.flatMap((m) => [m.at[0], m.at[1]]),
      },
    ),
  ]
}

/** `[u, v]` of a Line's deepest place (its first line's end at the deeper depth). */
function deepestPoint(op: Op<'line'>): number[] | undefined {
  if (isLevelDepth(op.depth)) return lineDeepestPoint(op)
  const l = lineChains(op).lines[0]
  if (l === undefined) return undefined
  const atEnd = op.depth.end > op.depth.start
  const e = atEnd ? l.elements.at(-1)! : l.elements[0]!
  const p = elementPoint(e, atEnd ? 1 : 0)
  return [p[0], p[1]]
}

/**
 * `dfm.shapeHeavy` (info): the shape's chords at the chord tolerance exceed what one evaluation
 * builds within its budget (≈ 3 000 chords per 50 ms), so the part updates more slowly
 * (docs/architecture/shapes.md#implementation-g1, #decisions-d29).
 */
function shapeHeavy(op: Op<'pocket'> | Op<'profile'>): DfmWarning[] {
  const chords = shapeChords(op)
  if (chords <= SHAPE_CHORD_BUDGET) return []
  return [
    warning(
      'dfm.shapeHeavy',
      op,
      'shape',
      `the shape has ${chords} segments after flattening, so the part updates more slowly`,
      { chords, budget: SHAPE_CHORD_BUDGET },
      { severity: 'info' },
    ),
  ]
}

/** The library tools of a generalized tool's type and size (RE for a bull nose) within 0.01 mm. */
function matching(t: DfmTool, lib: Library): DfmTool[] {
  const near = (a: number | undefined, b: number | undefined) =>
    Math.abs((a ?? 0) - (b ?? 0)) <= TOOL_MATCH_TOLERANCE
  return lib.tools.filter(
    (l) =>
      l.type === t.type &&
      near(l.diameter, t.diameter) &&
      (t.type !== 'bullNoseEndMill' || near(l.cornerRadius, t.cornerRadius)),
  )
}

/**
 * DF1596: a library drill or end mill makes this hole, so the next Apply takes it in place of the
 * generalized tool chosen before the library had it.
 */
const boredByLibrary = (
  op: OperationGeometry,
  stock: StockGeometry,
  lib: Library,
  units: 'metric' | 'inch',
) => op.kind === 'drilling' && lib.tools.some((t) => toolFit(t, op, stock, units) === undefined)

/**
 * Rules against the operation's own tool: `dfm.toolUnfit` (the failed fit rule) and, for a
 * generalized tool, `dfm.toolNotInLibrary` (with an empty library once per distinct tool; not for
 * an unlocked hole another library tool makes).
 */
function ownTool(
  op: OperationGeometry,
  own: OperationTool,
  stock: StockGeometry,
  lib: Library,
  options: ParameterCheckOptions,
  notInLibrary: Set<string>,
  measure: ShapeMeasure | undefined,
  waste: FaceWaste | undefined,
  sides: FaceRect,
): DfmWarning[] {
  const out: DfmWarning[] = []
  const unfit = toolFit(own.tool, op, stock, options.unitSystem, measure, waste, sides)
  if (unfit !== undefined)
    out.push(
      warning(
        'dfm.toolUnfit',
        op,
        'tool',
        `the ${own.label} does not fit: ${unfit.detail}` +
          (own.locked ? ' – unlock or pick another tool' : ''),
        { ...unfit.values, rule: unfit.rule, locked: own.locked, tool: own.label },
        unfit.need === undefined ? {} : { suggestion: unfit.need },
      ),
    )
  // rest material needs a tool of the right type that enters the region (corners are their rule's)
  const roughing = (op.kind === 'pocket' || op.kind === 'profile') && op.roughing === true
  if (measure !== undefined && !roughing && (unfit === undefined || !NO_REST_RULES.has(unfit.rule)))
    out.push(...restMaterial(op, own, measure, waste))
  if (
    own.generalized &&
    matching(own.tool, lib).length === 0 &&
    (own.locked || !boredByLibrary(op, stock, lib, options.unitSystem))
  ) {
    const t = own.tool
    const key = `${t.type}:${t.diameter}:${t.cornerRadius ?? ''}`
    if (!lib.empty || !notInLibrary.has(key)) {
      notInLibrary.add(key)
      out.push(
        warning(
          'dfm.toolNotInLibrary',
          op,
          'tool',
          `Plan needs a ${own.label}; add one to the library`,
          { tool: own.label, type: t.type, diameter: t.diameter },
          { severity: 'info' },
        ),
      )
    }
  }
  return out
}

const directionOf = (op: OperationGeometry): Direction => op.direction ?? '+z'

/** A warning's markers (`at`, `points`: u, v pairs) moved by `by` (SM-10b: back to the plane frame). */
function shifted(w: DfmWarning, by: Vec2): DfmWarning {
  const { at, points } = w.params
  if (at === undefined && points === undefined) return w
  const move = (xs: readonly number[]) => xs.map((x, i) => x + by[i % 2]!)
  return {
    ...w,
    params: {
      ...w.params,
      ...(Array.isArray(at) && { at: move(at as number[]) }),
      ...(Array.isArray(points) && { points: move(points as number[]) }),
    },
  }
}

/**
 * DF122 `dfm.roughingNoGain`: a roughing pocket's tool not larger than its owner's skips
 * nothing (the owner still cuts everything). Both tools must be known.
 * Doc: docs/modes/roughing.md#tool-automatic-or-the-users-choice
 */
function roughingNoGain(
  op: OperationGeometry,
  own: OperationTool | undefined,
  tools: Readonly<Record<string, OperationTool>>,
): DfmWarning[] {
  if (
    (op.kind !== 'pocket' && op.kind !== 'profile') ||
    op.roughing !== true ||
    op.roughingOf === undefined
  )
    return []
  const of = Object.hasOwn(tools, op.roughingOf) ? tools[op.roughingOf] : undefined
  if (own === undefined || of === undefined) return []
  if (own.tool.diameter > of.tool.diameter + TOOL_MATCH_TOLERANCE) return []
  return [
    warning(
      'dfm.roughingNoGain',
      op,
      'tool',
      `the roughing tool (${own.label}) is not larger than the ${op.kind}'s (${of.label}): the ${op.kind} still cuts everything`,
      {
        tool: own.label,
        toolDiameter: own.tool.diameter,
        ownerTool: of.label,
        ownerDiameter: of.tool.diameter,
        ownerId: op.roughingOf,
      },
    ),
  ]
}

/**
 * `dfm.setups` (info): the part uses more than one approach direction. Attached to the first
 * operation of the second direction (the one that adds a setup), parameter `on`.
 */
function setups(input: PartGeometryInput): DfmWarning[] {
  const directions: string[] = []
  let first: OperationGeometry | undefined
  // SM-10b: a user plane is a setup of its own (named by its id)
  for (const op of input.operations) {
    const d = op.plane?.id ?? directionOf(op)
    if (directions.includes(d)) continue
    directions.push(d)
    if (directions.length === 2) first = op
  }
  if (first === undefined) return []
  const names = directions.map((d) => (d in DIRECTION_LABEL ? DIRECTION_LABEL[d as Direction] : d))
  return [
    warning(
      'dfm.setups',
      first,
      'on',
      `the part needs ${directions.length} setups (${names.join(', ')})`,
      { count: directions.length, directions: names },
      { severity: 'info' },
    ),
  ]
}

/** Library tools that could make the operation (type and size; the fit table without reach). */
function candidates(
  op: Op<'pocket'> | Op<'drilling'> | Op<'profile'> | Op<'chamfer'>,
  lib: Library,
  measure?: ShapeMeasure,
): DfmTool[] {
  const endMill = (t: DfmTool) => t.type === 'flatEndMill' || t.type === 'bullNoseEndMill'
  switch (op.kind) {
    case 'pocket':
      return lib.tools.filter(
        (t) =>
          endMill(t) &&
          (measure === undefined
            ? t.diameter <= narrowest(op) + TOOL_MATCH_TOLERANCE
            : measure.fits(t.diameter / 2 - FIT_SLACK)),
      )
    case 'drilling':
      return lib.tools.filter((t) =>
        t.type === 'drill'
          ? Math.abs(t.diameter - op.diameter) <= TOOL_MATCH_TOLERANCE
          : op.bottom.kind !== 'drillPoint' &&
            t.type === 'flatEndMill' &&
            t.diameter > op.diameter / 2 &&
            t.diameter < op.diameter - TOOL_MATCH_TOLERANCE,
      )
    case 'profile':
      return lib.tools.filter(
        (t) => t.type === 'flatEndMill' && t.diameter <= op.slotWidth + TOOL_MATCH_TOLERANCE,
      )
    case 'chamfer':
      return lib.tools.filter((t) => chamferFit(t, op) === undefined)
  }
}

/**
 * `dfm.reach` (warning): the depth from the stock's outer face of the operation's direction to
 * its deepest point exceeds the reach of the operation's tool: a specific tool's own reach
 * (`stickout`, else `fluteLength`), for a generalized one the longest of the matching library
 * tools (none matching, since DF89: of the library tools that could make it). Without a tool yet
 * (before the first Apply) the longest reach of the library tools that could make it.
 * Since DF89 also when the stickout reaches but no tool of that pool cuts a pocket's, profile's or
 * hole's walls that deep with its flutes (`flutesFit`; params `fluteLength` + `margin`): a
 * specific tool's own flutes are `dfm.toolUnfit` (rule `flutes`) instead.
 */
function reach(
  op: Op<'pocket'> | Op<'drilling'> | Op<'profile'> | Op<'chamfer'>,
  stock: StockGeometry,
  lib: Library,
  own: OperationTool | undefined,
  unitSystem: 'metric' | 'inch',
  measure?: ShapeMeasure,
): DfmWarning[] {
  const matched = own?.generalized === true ? matching(own.tool, lib) : []
  const fromLibrary = own === undefined || (own.generalized && matched.length === 0)
  const pool = fromLibrary ? candidates(op, lib, measure) : own.generalized ? matched : [own.tool]
  const reaches = pool.flatMap((t) => (t.reach === undefined ? [] : [t.reach]))
  if (reaches.length === 0) return []
  const longest = Math.max(...reaches)
  const [depth, parameter] = reachDepth(op, stock)
  const specific = !fromLibrary && !own.generalized
  const none = fromLibrary ? 'no tool in the library' : `no ${own.label} in the library`
  if (depth > longest + EPSILON)
    return [
      warning(
        'dfm.reach',
        op,
        parameter,
        `${specific ? `the ${own.label} does not reach` : `${none} reaches`} ${mm(depth)} deep from the stock face (${specific ? '' : 'longest '}reach ` +
          `${mm(longest)})`,
        { depth, reach: longest },
      ),
    ]
  // DF89: the walls need the flutes (a specific tool: dfm.toolUnfit, rule `flutes`)
  if (specific || op.kind === 'chamfer') return []
  const wall = wallDepth(op, stock, unitSystem)
  const reaching = pool.filter((t) => t.reach === undefined || t.reach + EPSILON >= wall)
  if (reaching.length === 0 || reaching.some((t) => flutesFit(t, wall) === undefined)) return []
  const flutes = Math.max(...reaching.map((t) => t.fluteLength ?? 0))
  return [
    warning(
      'dfm.reach',
      op,
      parameter,
      `${none} cuts walls ${mm(wall)} deep with its flutes (longest flute length ` +
        `${mm(flutes)}, less ${mm(FLUTE_MARGIN)}; no shank narrower than the cutter)`,
      { depth: wall, reach: longest, fluteLength: flutes, margin: FLUTE_MARGIN },
    ),
  ]
}

/** DF145: `dfm.shapeOutsideFace` when a facing's region lies wholly outside the stock face. */
function regionOutside(op: Op<'facing'>, stock: StockGeometry): DfmWarning[] {
  if (op.region === undefined) return []
  const r = pocketRegion(regionPocket(op, op.region)).region
  const b = chainBounds(r.pieces.flatMap((p) => p.outer.elements))
  const off =
    b === undefined ||
    b.max[0] <= EPSILON ||
    b.max[1] <= EPSILON ||
    b.min[0] >= stock.length - EPSILON ||
    b.min[1] >= stock.width - EPSILON
  if (!off) return []
  return [
    warning(
      'dfm.shapeOutsideFace',
      op,
      'region',
      'the region lies outside the stock face: the facing cuts nothing',
      { wholly: true },
    ),
  ]
}

function facing(op: Op<'facing'>, unitSystem: 'metric' | 'inch'): DfmWarning[] {
  const limit = FACING_DEEP[unitSystem]
  if (op.depth <= limit + EPSILON) return []
  return [
    warning(
      'dfm.facingDeep',
      op,
      'depth',
      `facing depth ${mm(op.depth)} removes a lot of material – check the stock thickness`,
      { depth: op.depth, limit },
      { severity: 'info', suggestion: atMost(limit) },
    ),
  ]
}

/**
 * Narrowest size of a v0.1 contour (twice its inradius: the circle's diameter, the rectangle's
 * shorter side); a general shape (named, rotated, `on`) has no analytic width: Infinity here, its
 * width comes from `ShapeMeasure`.
 */
const narrowest = (op: Op<'pocket'> | Op<'profile'>): number =>
  isAnalyticOperation(op) ? 2 * inradius(op.shape.contour) : Infinity

/**
 * DF1196: whether the outline has a wall at `p` (face frame): not before the line where a sloped
 * floor runs out in its surface.
 */
const isWalled = (op: Op<'pocket'> | Op<'profile'>, p: readonly number[]): boolean =>
  op.kind !== 'pocket' ||
  op.slope === undefined ||
  slopeZ(op.slope, [p[0]!, p[1]!]) <= op.onZ + EPSILON

/**
 * Inside corners (pocket, inside profile): r = 0 always warns; r below the smallest tool radius.
 * With `stock` (a pocket's local stock) corners on or beyond the stock edge are open and do not
 * count (DF61 follow-up): a pocket without a wall corner gets no corner warning. Corners whose
 * leftover lies wholly in `waste` do not count either (D4).
 */
function corners(
  op: Op<'pocket'> | Op<'profile'>,
  lib: Library,
  stock: FaceRect | undefined,
  waste: FaceWaste | undefined,
): DfmWarning[] {
  const c = op.shape.contour
  if (c.kind !== 'rectangle') return []
  const min = lib.minEndMill === undefined ? undefined : lib.minEndMill / 2
  // corners that take a relief are cut, also while no tool gives it its size
  const taken = reliefTakes(op).map((p) => atFace(p, op.shape.center))
  const onPart = (p: readonly [number, number]) =>
    !(waste?.covers(p, min ?? 0) ?? false) &&
    isWalled(op, p) &&
    !taken.some((t) => Math.hypot(t[0]! - p[0], t[1]! - p[1]) < EPSILON)
  if (stock !== undefined && !rectangleWallCorner(op.shape.center, c, stock, onPart)) return []
  if (stock === undefined && !rectangleCorners(op.shape.center, c).some(onPart)) return []
  const suggestion = min === undefined ? undefined : atLeast(min)
  if (c.cornerRadius <= EPSILON)
    return [
      warning(
        'dfm.cornerSharp',
        op,
        'shape.cornerRadius',
        'a sharp inside corner cannot be cut by a round tool' +
          (min === undefined ? '' : ` – use cornerRadius ≥ ${mm(min)}`),
        { cornerRadius: c.cornerRadius },
        suggestion === undefined ? {} : { suggestion },
      ),
    ]
  if (min !== undefined && c.cornerRadius < min - TOOL_MATCH_TOLERANCE)
    return [
      warning(
        'dfm.cornerTooSmall',
        op,
        'shape.cornerRadius',
        `no tool can make this corner: the smallest end mill has radius ${mm(min)} – ` +
          `use cornerRadius ≥ ${mm(min)}`,
        { cornerRadius: c.cornerRadius, toolRadius: min },
        { suggestion: atLeast(min) },
      ),
    ]
  return []
}

function pocket(
  op: AnalyticOperation<'pocket'>,
  sides: FaceRect,
  lib: Library,
  waste: FaceWaste | undefined,
): DfmWarning[] {
  const out: DfmWarning[] = []
  const size = narrowest(op)
  if (lib.minEndMill !== undefined && size < lib.minEndMill - TOOL_MATCH_TOLERANCE)
    out.push(
      warning(
        'dfm.pocketNoToolFits',
        op,
        'shape',
        `no tool fits: the pocket is ${mm(size)} at its narrowest, the smallest end mill ` +
          `${mm(lib.minEndMill)}`,
        { narrowest: size, toolDiameter: lib.minEndMill },
        { suggestion: atLeast(lib.minEndMill) },
      ),
    )
  const deepest = POCKET_DEPTH_RATIO * size
  if (op.depth > deepest + EPSILON)
    out.push(
      warning(
        'dfm.pocketDeepNarrow',
        op,
        'depth',
        `deep, narrow pocket (depth ${mm(op.depth)} > ${POCKET_DEPTH_RATIO} × ${mm(size)}) – ` +
          'needs a long tool',
        { depth: op.depth, narrowest: size },
        { suggestion: atMost(deepest) },
      ),
    )
  out.push(...corners(op, lib, sides, waste), ...floorRadiusRule(op, lib))
  return out
}

/** `dfm.floorRadiusNoTool`: no bull nose with RE = `floorRadius` and no ball small enough. */
function floorRadiusRule(op: Op<'pocket'>, lib: Library): DfmWarning[] {
  const out: DfmWarning[] = []
  const f = op.floorRadius
  if (f > EPSILON && !lib.empty) {
    const bullNose = lib.tools.some(
      (t) =>
        t.type === 'bullNoseEndMill' &&
        t.cornerRadius !== undefined &&
        Math.abs(t.cornerRadius - f) <= TOOL_MATCH_TOLERANCE,
    )
    const balls = lib.tools.filter((t) => t.type === 'ballEndMill').map((t) => t.diameter / 2)
    const ball = balls.some((r) => r <= f + TOOL_MATCH_TOLERANCE)
    if (!bullNose && !ball) {
      const smallestBall = balls.length === 0 ? undefined : Math.min(...balls)
      out.push(
        warning(
          'dfm.floorRadiusNoTool',
          op,
          'floorRadius',
          `no bull-nose end mill with corner radius ${mm(f)} and no ball end mill with radius ≤ ` +
            `${mm(f)} in the library` +
            (smallestBall === undefined ? '' : ` – use floorRadius ≥ ${mm(smallestBall)}`),
          { floorRadius: f },
          smallestBall === undefined ? {} : { suggestion: atLeast(smallestBall) },
        ),
      )
    }
  }
  return out
}

function drilling(op: Op<'drilling'>, stock: StockGeometry, lib: Library): DfmWarning[] {
  const out: DfmWarning[] = []
  const r = op.diameter / 2
  const [x, y] = op.center
  if (
    x - r < -EPSILON ||
    y - r < -EPSILON ||
    x + r > stock.length + EPSILON ||
    y + r > stock.width + EPSILON
  )
    out.push(
      warning('dfm.holeOutsideStock', op, 'center', `the hole lies (partly) outside the stock`, {
        x,
        y,
        diameter: op.diameter,
      }),
    )
  if (!lib.empty) {
    const drill = lib.tools.some(
      (t) => t.type === 'drill' && Math.abs(t.diameter - op.diameter) <= TOOL_MATCH_TOLERANCE,
    )
    // helical boring makes through holes and flat bottoms, never a drill point (DF1613: by the rule
    // the tool itself is judged by, so a hole no tool makes is never passed over)
    const boring = (t: DfmTool): boolean =>
      t.type === 'flatEndMill' && boresHole(t.diameter, op.diameter)
    const bore = op.bottom.kind !== 'drillPoint' && lib.tools.some(boring)
    const no = [
      ...(op.bottom.kind === 'flat' ? [] : [`no drill of Ø${mm(op.diameter)}`]),
      ...(op.bottom.kind === 'drillPoint'
        ? []
        : [`no flat end mill over Ø${mm(op.diameter / 2)} and under Ø${mm(op.diameter)}`]),
    ]
    if (!drill && !bore)
      out.push(
        warning('dfm.holeNoTool', op, 'diameter', `${no.join(' and ')} in the library`, {
          diameter: op.diameter,
          bottom: op.bottom.kind,
        }),
      )
  }
  // through holes: the material below `on` along the normal (less what an earlier setup
  // cleared under the hole, DF61)
  const depth =
    op.bottom.kind === 'through' ? op.onZ + (op.throughDepth ?? stock.thickness) : op.bottom.depth
  const deepest = HOLE_DEPTH_RATIO * op.diameter
  if (depth > deepest + EPSILON)
    out.push(
      warning(
        'dfm.holeDeep',
        op,
        'depth',
        `hole depth ${mm(depth)} > ${HOLE_DEPTH_RATIO} × Ø${mm(op.diameter)} – needs pecking or ` +
          'a long drill',
        { depth, diameter: op.diameter },
        { severity: 'info', suggestion: atMost(deepest) },
      ),
    )
  return out
}

/**
 * Chamfer rules (design-v0.4.md § Chamfer operation, DFM): `dfm.chamferTooDeep` when the cone
 * reaches the edge operation's bottom (a blind hole's or pocket's depth below the face; a through
 * hole's or inside circle profile's material below the face); `dfm.chamferNoTool` when no library tool fits it (angle within
 * 0.5°, tip smaller than the edge, covers it or its cutting edge spans the slant; as
 * `dfm.holeNoTool`, only with a library).
 */
function chamfer(
  op: Op<'chamfer'>,
  all: readonly OperationGeometry[],
  stock: StockGeometry,
  partStock: StockGeometry,
  lib: Library,
  port?: Region2dPort,
  own?: OperationTool,
): DfmWarning[] {
  const out: DfmWarning[] = []
  // DF147 SL4: a one-sided chamfer along a through Line: the library check only (its slot is
  // through; the slot's other wall is the tool fit's `otherWall`)
  if (isWallChamfer(op)) {
    if (!lib.empty && candidates(op, lib).length === 0)
      out.push(
        warning(
          'dfm.chamferNoTool',
          op,
          'angle',
          `no chamfer mill of ${op.angle}° in the library has a cutting edge for a ${mm(op.width)} bevel`,
          { angle: op.angle, width: op.width },
        ),
      )
    return out
  }
  const edge = all.find((o) => o.id === op.edgeOf)
  const through =
    (edge?.kind === 'drilling' && edge.bottom.kind === 'through') ||
    (edge?.kind === 'profile' && outlinesPart(edge))
  // DF1271: an edge cut from the far side: its wall goes up to the edge operation's own face
  const far =
    edge !== undefined &&
    oppositeDirection(edge.direction ?? '+z') === (op.direction ?? '+z') &&
    edge.plane === undefined &&
    'onZ' in edge
  const edgeDepth = far
    ? op.onZ + stock.thickness + edge.onZ
    : edge?.kind === 'pocket'
      ? edge.depth
      : edge?.kind === 'drilling'
        ? edge.bottom.kind === 'through'
          ? edge.onZ + stock.thickness
          : edge.bottom.depth
        : edge?.kind === 'profile'
          ? (edge.depth ??
            (edge.skin === undefined
              ? op.onZ + stock.thickness
              : skinTopDepth(edge.skin, edge.throughDepth)))
          : undefined
  const loop = isLoopChamfer(op)
  const depth = loop ? loopChamferDepth(op) : chamferDepth(op)
  const tan = Math.tan(((op.angle / 2) * Math.PI) / 180)
  // the widest chamfer that stays above each limit (D45: sized by width); the smallest wins
  const limits: { width: number; edgeDepth: number; edgeOf: string; floor: boolean }[] = []
  // DF183: a general edge's bevel may end on the edge's floor (its solid stops there, the tip
  // only touches it); a circular cone runs on into the hole, so it must stay above the floor
  if (
    edgeDepth !== undefined &&
    (loop ? depth > edgeDepth + EPSILON : depth >= edgeDepth - EPSILON)
  )
    limits.push({ width: edgeDepth * tan, edgeDepth, edgeOf: op.edgeOf, floor: false })
  // B4: a through edge can still end in a thin floor left by a cut from the opposite face
  // (circular edges; a general edge's floors below are not checked yet, edge-chamfers.md E1)
  if (through && !loop)
    for (const f of floorsUnder(op, all, partStock)) {
      const outside = Math.max(0, f.radius - op.edgeDiameter / 2)
      if (
        (op.diameter / 2 - Math.max(f.radius, op.edgeDiameter / 2)) / tan >=
        f.thickness - EPSILON
      )
        limits.push({
          width: Math.max(0, f.thickness * tan + outside),
          edgeDepth: f.thickness,
          edgeOf: f.id,
          floor: true,
        })
    }
  const limit = limits.reduce<(typeof limits)[number] | undefined>(
    (a, b) => (a === undefined || b.width < a.width ? b : a),
    undefined,
  )
  // EB6: a fillet's findings under its own codes, on its radius (proposal-edge-finishes.md § DFM)
  const fillet = isLoopChamfer(op) ? op.radius : undefined
  if (limit !== undefined && fillet !== undefined)
    out.push(
      warning(
        'dfm.filletTooDeep',
        op,
        'radius',
        `the fillet is ${mm(depth)} deep, ${op.edgeOf} only ${mm(limit.edgeDepth)}`,
        { depth, edgeDepth: limit.edgeDepth, edgeOf: limit.edgeOf },
        { suggestion: atMost(limit.width) },
      ),
    )
  else if (limit !== undefined)
    out.push(
      warning(
        'dfm.chamferTooDeep',
        op,
        'width',
        limit.floor
          ? `the chamfer is ${mm(depth)} deep, through the ${mm(limit.edgeDepth)} floor above ${limit.edgeOf}`
          : `the chamfer is ${mm(depth)} deep, ${op.edgeOf} only ${mm(limit.edgeDepth)}`,
        {
          depth,
          edgeDepth: limit.edgeDepth,
          edgeOf: limit.edgeOf,
          ...(limit.floor && { floor: 1 }),
        },
        { suggestion: atMost(limit.width) },
      ),
    )
  if (loop) out.push(...chamferTabFindings(op, own))
  if (loop && port !== undefined) out.push(...loopChamferFindings(op, all, port, own))
  if (fillet !== undefined) {
    // EB6: no library tool cuts it. DF642: a warning, as Plan's (it fits library tools only, so
    // the generalized ball end mill Design shows cuts nothing there)
    if (!lib.empty && candidates(op, lib).length === 0) {
      out.push(
        warning(
          'dfm.filletNoTool',
          op,
          'radius',
          `no corner rounding end mill of R${mm(fillet)} or ball end mill in the library`,
          { radius: fillet },
        ),
      )
    }
  } else if (!lib.empty && candidates(op, lib).length === 0 && loop) {
    const reason = chamferNoToolReason(op, lib)
    out.push(
      warning(
        'dfm.chamferNoTool',
        op,
        'angle',
        `no chamfer mill of ${op.angle}° in the library has a cutting edge for a ${mm(op.width)} bevel` +
          (reason === 'angle' ? '' : ` (${reason})`),
        { angle: op.angle, width: op.width, reason },
      ),
    )
  } else if (!lib.empty && !loop && candidates(op, lib).length === 0) {
    const reason = op.stepdown === undefined ? chamferNoToolReason(op, lib) : undefined
    out.push(
      warning(
        'dfm.chamferNoTool',
        op,
        op.stepdown === undefined ? 'angle' : 'stepdown',
        op.stepdown === undefined
          ? `no chamfer mill of ${op.angle}° in the library fits Ø${mm(op.edgeDiameter)} → Ø${mm(op.diameter)}` +
              (reason === 'angle' ? '' : ` (${reason})`)
          : `no flat end mill in the library is smaller than Ø${mm(op.edgeDiameter)} (stepped)`,
        {
          angle: op.angle,
          diameter: op.diameter,
          edgeDiameter: op.edgeDiameter,
          // F7: a stepped chamfer needs a flat end mill smaller than the edge
          ...(op.stepdown !== undefined && { stepped: 1 }),
          ...(reason !== undefined && { reason }),
        },
      ),
    )
  }
  return out
}

/**
 * Why no library chamfer mill fits a chamfer (DF142, plan-v0.4.md § Chamfers wider than the
 * cutting edge): `angle` when none has its angle; else the first failed rule of those that do,
 * preferring `through` (deeper than the board, DF678), `recess` (the cone would cut a recess's wall, DF429),
 * `bore` (the edge leaves its core), then `shank`, `tip`, `slant`.
 */
function chamferNoToolReason(op: Op<'chamfer'>, lib: Library): string {
  const rules = new Set(lib.tools.map((t) => chamferFit(t, op)?.rule))
  return (
    (['through', 'recess', 'bore', 'shank', 'tip', 'slant'] as const).find((r) => rules.has(r)) ??
    'angle'
  )
}

/**
 * `dfm.chamferTabs` (info, E4b): a bottom chamfer lifts over its through profile's tabs, which
 * hold the part; the stretches across them stay sharp.
 */
function chamferTabFindings(op: LoopChamferGeometry, own: OperationTool | undefined): DfmWarning[] {
  const out: DfmWarning[] = []
  const tip = own?.tool.type === 'chamferMill' ? (own.tool.tipDiameter ?? 0) : 0
  const tabs = op.edge.tabs ?? []
  if (tabs.length > 0) {
    const gap = 2 * loopChamferTabGap(tabs[0]!, op.width, tip)
    out.push(
      warning(
        'dfm.chamferTabs',
        op,
        'edgeOf',
        `the bevel stops ${mm(gap)} short across each of ${op.edgeOf}'s ${tabs.length} tabs: ` +
          'finish those stretches by hand when the tabs are removed',
        {
          count: tabs.length,
          gap,
          edgeOf: op.edgeOf,
          at: tabs[0]!.at,
          points: tabs.flatMap((t) => [t.at[0], t.at[1]]),
        },
        { severity: 'info' },
      ),
    )
  }
  return out
}

/**
 * Edge chamfer findings (edge-chamfers.md § DFM findings, E3): `dfm.chamferMeets` (parameter
 * `width`, suggests the widest bevel that keeps the wall's top; DF183: also against every other
 * loop chamfer on the same face, `with` naming it; E4a: `oneSided` when the bevel crosses a wall
 * to an unchosen loop) and `dfm.chamferIncomplete` for the operation's own chamfer mill with a tip
 * (parameter `tool`), markers at `at` / `points`.
 */
function loopChamferFindings(
  op: LoopChamferGeometry,
  all: readonly OperationGeometry[],
  port: Region2dPort,
  own: OperationTool | undefined,
): DfmWarning[] {
  const out: DfmWarning[] = []
  // patterns P3: between a pattern's cells it is the pattern's finding (patternWeb)
  const others = all.filter(
    (o): o is LoopChamferGeometry & MeetOp =>
      o.kind === 'chamfer' && isLoopChamfer(o) && o.id !== op.id,
  )
  const meet =
    op.edge.pattern === true
      ? undefined
      : narrowestMeet([
          chamferMeets(op, port),
          ...others.map((o) => chamferMeetsBetween(op, o, port)),
        ])
  // EB6: a fillet's own codes and wording, on its radius
  const fillet = op.radius !== undefined
  if (meet !== undefined)
    out.push(
      warning(
        fillet ? 'dfm.filletMeets' : 'dfm.chamferMeets',
        op,
        fillet ? 'radius' : 'width',
        meet.oneSided === true
          ? `the bevel crosses the ${mm(meet.wall)} wall near ${point(meet.at)} to a loop it leaves sharp: the wall loses its top`
          : `the bevels ${meet.with === undefined ? '' : `of ${op.id} and ${meet.with} `}meet at the ${mm(meet.wall)} wall near ${point(meet.at)}: its top becomes a ridge`,
        {
          at: meet.at,
          points: meet.points,
          wall: meet.wall,
          width: op.width,
          max: meet.max,
          ...(meet.with !== undefined && { with: meet.with }),
          ...(meet.oneSided === true && { oneSided: 1 }),
        },
        { suggestion: atMost(meet.max) },
      ),
    )
  // EB6: a corner rounding end mill's pilot, a ball end mill's whole Ø
  const tip =
    own?.tool.type === 'chamferMill' || (fillet && own?.tool.type === 'cornerRoundingMill')
      ? (own.tool.tipDiameter ?? 0)
      : fillet && own?.tool.type === 'ballEndMill'
        ? own.tool.diameter
        : 0
  const miss = own === undefined ? undefined : chamferIncomplete(op, port, tip)
  if (miss !== undefined && own !== undefined)
    out.push(
      warning(
        fillet ? 'dfm.filletIncomplete' : 'dfm.chamferIncomplete',
        op,
        'tool',
        `the ${mm(tip)} tip of the ${own.label} does not reach ${mm(miss.length)} of ${op.edgeOf}'s ` +
          `edge near ${point(miss.at)} (the air there is narrower than the tip)`,
        {
          at: miss.at,
          points: miss.points,
          length: miss.length,
          tipDiameter: tip,
          tool: own.label,
          edgeOf: op.edgeOf,
        },
      ),
    )
  return out
}

/**
 * The floors under a chamfer (hardening B4, design-v0.4.md § Implementation C2, DFM): pockets and
 * blind drillings cut from the face opposite the chamfer's, with the material left between the
 * chamfer's face and the cut's bottom (`thickness`, ≤ 0 when the cut reaches the face) and the
 * cut's nearest distance to the chamfer's axis (`radius`, 0 when it lies under the axis). Cuts
 * farther than the chamfer's outer radius are left out.
 */
function floorsUnder(
  op: CircleChamferGeometry,
  all: readonly OperationGeometry[],
  stock: StockGeometry,
): { id: string; thickness: number; radius: number }[] {
  const dir = directionOf(op)
  const n = DIRECTION[dir].n
  const opposite = DIRECTIONS.find((d) => DIRECTION[d].n.every((c, i) => c === -n[i]!))!
  const axis = applyPlacement(faceFrame(dir, stock), [op.center[0], op.center[1], op.onZ])
  const [u, v, w] = unapplyPlacement(faceFrame(opposite, stock), axis)
  const out: { id: string; thickness: number; radius: number }[] = []
  for (const o of all) {
    if (directionOf(o) !== opposite) continue
    let bottom: number
    let radius: number
    if (o.kind === 'drilling' && o.bottom.kind !== 'through') {
      bottom = o.onZ - o.bottom.depth
      radius = Math.max(0, Math.hypot(u - o.center[0], v - o.center[1]) - o.diameter / 2)
    } else if (o.kind === 'pocket') {
      bottom = o.onZ - o.depth
      radius = distanceToShape(o.shape, [u, v])
    } else continue
    if (radius >= op.diameter / 2 - EPSILON) continue
    out.push({ id: o.id, thickness: bottom - w, radius })
  }
  return out
}

/** Distance from `p` to the area of a placed shape (0 inside), face frame. */
function distanceToShape(shape: OperationShape, p: Vec2): number {
  const c = shape.contour
  const [cx, cy] = shape.center
  if (c.kind === 'circle') return Math.max(0, Math.hypot(p[0] - cx, p[1] - cy) - c.radius)
  if (c.kind === 'rectangle') {
    const r = Math.min(c.cornerRadius, c.length / 2, c.width / 2)
    const dx = Math.max(0, Math.abs(p[0] - cx) - (c.length / 2 - r))
    const dy = Math.max(0, Math.abs(p[1] - cy) - (c.width / 2 - r))
    return Math.max(0, Math.hypot(dx, dy) - r)
  }
  if (c.kind !== 'region') return Infinity
  const local: Vec2 = [p[0] - cx, p[1] - cy]
  if (regionContains(c.region, local)) return 0
  return closestOnChains(regionLoops(c.region), local)?.distance ?? Infinity
}

/**
 * Stock faces around the face rectangle by surface id, with the profile shape's distance to each
 * (the stock margin), in the face frame (`stock` is the local stock; on the top face the sides
 * front, right, back, left).
 */
function margins(op: AnalyticOperation<'profile'>, stock: StockGeometry): [string, number][] {
  const c = op.shape.contour
  const [hx, hy] = c.kind === 'circle' ? [c.radius, c.radius] : [c.length / 2, c.width / 2]
  const [x, y] = op.shape.center
  return boxMargins(op, { min: [x - hx, y - hy], max: [x + hx, y + hy] }, stock)
}

/**
 * The stock margin on each side of a box in the face frame: [surface id of the adjacent stock
 * face, distance from the box to the face rectangle's edge] (negative: the box crosses it).
 */
function boxMargins(op: OperationGeometry, b: Bounds2, stock: StockGeometry): [string, number][] {
  const [vMin, uMax, vMax, uMin] = adjacentStockFaces(directionOf(op))
  return [
    [vMin, b.min[1]],
    [uMax, stock.length - b.max[0]],
    [vMax, stock.width - b.max[1]],
    [uMin, b.min[0]],
  ]
}

/** A box of the shape's frame moved to the face frame by the shape's centre. */
const placed = (b: Bounds2, center: readonly [number, number]): Bounds2 => ({
  min: [b.min[0] + center[0], b.min[1] + center[1]],
  max: [b.max[0] + center[0], b.max[1] + center[1]],
})

function profile(
  op: AnalyticOperation<'profile'>,
  stock: StockGeometry,
  lib: Library,
  unitSystem: 'metric' | 'inch',
  waste: FaceWaste | undefined,
): DfmWarning[] {
  const out: DfmWarning[] = []
  const covers = slotCoversOpening(op)
  if (op.side === 'outside') out.push(...slotStock(op, margins(op, stock)))
  else out.push(...corners(op, lib, undefined, waste))
  out.push(...slotTool(op, lib))
  out.push(
    ...withoutTabsNone(
      out,
      tabRules(op, op.tabs.count, covers, () => narrowest(op), unitSystem, stock.thickness),
    ),
  )
  if (!covers && op.tabs.count > 0) out.push(...tabHold(op, stock, out))
  return out
}

/**
 * DF545: `tabs` without `dfm.tabsNone` when `before` has `dfm.slotLeavesStock`: no frame is left
 * for tabs to hold on to, so "No tabs" would suggest tabs that hold nothing.
 */
function withoutTabsNone(before: readonly DfmWarning[], tabs: DfmWarning[]): DfmWarning[] {
  return before.some((w) => w.code === 'dfm.slotLeavesStock')
    ? tabs.filter((w) => w.code !== 'dfm.tabsNone')
    : tabs
}

/** `dfm.slotLeavesStock` / `dfm.slotOpensStock` of an outside profile from its stock margins. */
function slotStock(op: Op<'profile'>, all: readonly [string, number][]): DfmWarning[] {
  const out: DfmWarning[] = []
  const short = all.filter(([, m]) => m < op.slotWidth - EPSILON)
  const margin = Math.min(...all.map(([, m]) => m))
  const sides = short.map(([s]) => s)
  if (short.length === all.length)
    // the frame falls apart: nothing is left for the tabs to hold on to. DF545: without tabs it
    // is a plan for the setup's hold (tape, vacuum, glue or screws from below), so info
    out.push(
      op.tabs.count === 0
        ? warning(
            'dfm.slotLeavesStock',
            op,
            'shape',
            `the slot cuts the stock away on every side (stock margin ${mm(margin)} < slot ` +
              `width ${mm(op.slotWidth)}); hold the part from below`,
            { margin, slotWidth: op.slotWidth, sides, tabs: 0 },
            { severity: 'info' },
          )
        : warning(
            'dfm.slotLeavesStock',
            op,
            'shape',
            `the slot leaves the stock on every side (stock margin ${mm(margin)} < slot width ` +
              `${mm(op.slotWidth)}), so the tabs hold nothing`,
            { margin, slotWidth: op.slotWidth, sides },
          ),
    )
  else if (short.length > 0)
    out.push(
      warning(
        'dfm.slotOpensStock',
        op,
        'shape',
        `the slot runs out of the stock at ${sides.join(', ')} (stock margin ${mm(margin)} < ` +
          `slot width ${mm(op.slotWidth)}); the frame still holds the tabs on the other sides`,
        { margin, slotWidth: op.slotWidth, sides },
        { severity: 'info' },
      ),
    )
  return out
}

/** Tab widths offered when fewer tabs do not help, widest first (mm). */
const TAB_WIDTHS = {
  metric: Array.from({ length: 37 }, (_, i) => 20 - i / 2),
  inch: Array.from({ length: 23 }, (_, i) => ((24 - i) * 25.4) / 32),
} as const

/** The tab widths a profile may be given instead of its own, widest first (mm). */
export const tabWidths = (unitSystem: 'metric' | 'inch'): readonly number[] =>
  TAB_WIDTHS[unitSystem]

/**
 * `dfm.tabsMerge` (DF811): the operation's tool does not reach full depth between two neighbouring
 * tabs; the suggestion is fewer tabs, else narrower ones (none for entered positions).
 */
function tabsMerge(
  op: Op<'profile'>,
  own: OperationTool,
  stock: StockGeometry,
  options: ParameterCheckOptions,
): DfmWarning[] {
  const { diameter } = own.tool
  if (!isEndMill(own.tool) || diameter > op.slotWidth + TOOL_MATCH_TOLERANCE) return []
  const { count, merged } = tabGaps(op, stock, diameter / 2)
  if (merged === 0 || slotCovers(op, options.region2d)) return []
  const entered = op.tabs.positions !== undefined
  const fits = entered
    ? undefined
    : fittingTabs(op, stock, diameter / 2, tabWidths(options.unitSystem))
  const fewer = fits !== undefined && fits.width === op.tabs.width
  const narrow =
    entered || fewer
      ? undefined
      : fittingTabs(op, stock, diameter / 2, tabWidths(options.unitSystem), { count: true })
  return [
    warning(
      'dfm.tabsMerge',
      op,
      entered ? 'tabs.positions' : fewer || narrow === undefined ? 'tabs.count' : 'tabs.width',
      `the ${mm(diameter)} tool does not reach full depth in ${merged} of ${count} gaps between ` +
        `tabs, so the piece is not cut free there`,
      { merged, count, toolDiameter: diameter },
      fewer
        ? { suggestion: atMost(fits.count) }
        : narrow === undefined
          ? {}
          : { suggestion: atMost(narrow.width) },
    ),
  ]
}

/** `dfm.slotNoTool`: the slot is narrower than the smallest end mill (a Line's is the tool's). */
function slotTool(op: Op<'profile'>, lib: Library): DfmWarning[] {
  const out: DfmWarning[] = []
  if (
    op.line !== true &&
    lib.minEndMill !== undefined &&
    op.slotWidth < lib.minEndMill - TOOL_MATCH_TOLERANCE
  )
    out.push(
      warning(
        'dfm.slotNoTool',
        op,
        'slotWidth',
        `slot width ${mm(op.slotWidth)} is smaller than the smallest end mill ` +
          `(${mm(lib.minEndMill)})`,
        { slotWidth: op.slotWidth, toolDiameter: lib.minEndMill },
        { suggestion: atLeast(lib.minEndMill) },
      ),
    )
  return out
}

/**
 * Tab rules of a through cut of a closed loop with `count` tabs (`tabs.positions` count as
 * theirs): `dfm.tabsUnused` when the slot covers the whole opening, `dfm.tabsNone`, `dfm.tabsThin`,
 * `dfm.tabsThick` (DF50), `dfm.tabsTall` (DF90). `stockThickness`: the stock extent along the
 * profile's normal (the material when no earlier setup cleared any under the slot).
 */
function tabRules(
  op: Op<'profile'>,
  count: number,
  covers: boolean,
  width: () => number,
  unitSystem: 'metric' | 'inch',
  stockThickness: number,
): DfmWarning[] {
  const out: DfmWarning[] = []
  if (covers && count > 0)
    out.push(
      warning(
        'dfm.tabsUnused',
        op,
        'tabs.count',
        `the slot covers the whole opening, so it is cut out completely and the ` +
          `${count} tabs are not built`,
        { slotWidth: op.slotWidth, narrowest: width() },
        { severity: 'info', suggestion: atMost(0) },
      ),
    )
  if (!covers && count === 0)
    out.push(
      warning(
        'dfm.tabsNone',
        op,
        'tabs.count',
        'no tabs: the piece comes loose at the last pass',
        { count: 0 },
        { suggestion: atLeast(1) },
      ),
    )
  if (!covers && count > 0) {
    // connectivity is topological: a hair-thin tab still "holds" in the evaluation
    const limit = TAB_MIN[unitSystem]
    for (const [parameter, value] of [
      ['tabs.thickness', op.tabs.thickness],
      ['tabs.width', op.tabs.width],
    ] as const)
      if (value < limit - EPSILON)
        out.push(
          warning(
            'dfm.tabsThin',
            op,
            parameter,
            `${parameter} ${mm(value)} is too small to hold the piece – use at least ${mm(limit)}`,
            { [parameter.slice(5)]: value, limit },
            { suggestion: atLeast(limit) },
          ),
        )
    // DF50: tabs stand on the material an earlier setup left under the slot; at or above its
    // top they leave nothing to cut (the stock extent itself is a validation error)
    const material = op.throughDepth
    if (material !== undefined && op.tabs.thickness >= material - EPSILON)
      out.push(
        warning(
          'dfm.tabsThick',
          op,
          'tabs.thickness',
          `tabs.thickness ${mm(op.tabs.thickness)} reaches the stock face: an earlier setup ` +
            `leaves only ${mm(material)} of material under the slot`,
          { thickness: op.tabs.thickness, material },
          { suggestion: atMost(material) },
        ),
      )
    // DF90: tabs stand on the slot's bottom; past half the material they hold most of the wall
    // (often a thickness meant from another level, e.g. a floor of an earlier setup)
    const cut = material ?? stockThickness
    // DF953: the tabs' full height, from the slot's bottom (another setup may cut the
    // part's bottom up)
    const height = tabHeight(op)
    const lift = height - op.tabs.thickness
    const tall = height > cut / 2 + EPSILON && height > TAB_TALL[unitSystem]
    if (tall && !(material !== undefined && op.tabs.thickness >= material - EPSILON))
      out.push(
        warning(
          'dfm.tabsTall',
          op,
          'tabs.thickness',
          lift > EPSILON
            ? `tabs of ${mm(op.tabs.thickness)} end ${mm(height)} above the slot's bottom, over ` +
                `half the ${mm(cut)} of material it cuts (another setup cuts the bottom ` +
                `${mm(lift)} up at them)`
            : `tabs.thickness ${mm(op.tabs.thickness)} is over half the ${mm(cut)} of material the ` +
                `slot cuts (tabs stand on the slot's bottom, not on a face)`,
          {
            thickness: op.tabs.thickness,
            material: cut,
            ...(lift > EPSILON ? { lift } : {}),
          },
          cut / 2 - lift > 0 ? { suggestion: atMost(cut / 2 - lift) } : {},
        ),
      )
  }
  return out
}

/** Below this a skin may break where the stock or the spoilboard is low (mm). */
const SKIN_MIN = { metric: 0.2, inch: 0.2032 } as const
/** Above this a skin is hard to cut by hand (mm). */
export const SKIN_BY_HAND_MAX = { metric: 1, inch: 1.016 } as const

/**
 * An onion skin's rules (docs/modes/onion-skin.md#checks-and-findings): `dfm.skinThin`, and
 * `dfm.skinThick` for a skin freed by hand or one an earlier setup left no material above.
 */
function skinRules(
  op: Op<'profile'>,
  skin: ProfileSkin,
  unitSystem: 'metric' | 'inch',
): DfmWarning[] {
  const t = skin.thickness
  const least = SKIN_MIN[unitSystem]
  const most = SKIN_BY_HAND_MAX[unitSystem]
  const material = op.throughDepth ?? skin.extent
  if (t >= material - EPSILON) return [skinReachesFace(op, skin, material)]
  if (t < least - EPSILON)
    return [
      warning(
        'dfm.skinThin',
        op,
        'skin.thickness',
        `a ${mm(t)} skin may break where the stock or the spoilboard is low: use at least ${mm(least)}`,
        { thickness: t, limit: least },
        { suggestion: atLeast(least) },
      ),
    ]
  // DF964: thicker than set where the bottom is lower than an earlier setup cut it elsewhere
  const height = skinHeight(skin)
  const lift = height - t
  if (!skin.pass && height > most + EPSILON)
    return [
      warning(
        'dfm.skinThick',
        op,
        'skin.thickness',
        lift > EPSILON
          ? `a ${mm(t)} skin is ${mm(height)} thick where an earlier setup did not cut the bottom ` +
              `up, hard to cut by hand: use a skin pass`
          : `a ${mm(t)} skin is hard to cut by hand: use at most ${mm(most)}, or a skin pass`,
        { thickness: t, limit: most, ...(lift > EPSILON ? { lift } : {}) },
        most - lift >= least ? { suggestion: atMost(most - lift) } : {},
      ),
    ]
  return []
}

/**
 * DF964: `dfm.skinThick` for a skin with no room over a part of its slot or at the part's wall only
 * (`skinRules` sees the whole slot's; one cut away whole is `dfm.retainedRemoved`).
 */
function skinRoom(
  input: PartGeometryInput,
  port: Region2dPort | undefined,
  found: readonly DfmWarning[],
): DfmWarning[] {
  if (!input.operations.some((o) => o.kind === 'profile' && o.skin !== undefined)) return []
  const gone = skinsGone(input.operations, input.stock, port, defaultBeforeStaying)
  return input.operations.flatMap((op) => {
    const left = gone.get(op.id)
    if (op.kind !== 'profile' || op.skin === undefined || left === undefined || left === 0)
      return []
    if (found.some((w) => w.code === 'dfm.skinThick' && w.operation === op.id)) return []
    return [skinReachesFace(op, op.skin, left)]
  })
}

const skinReachesFace = (op: Op<'profile'>, skin: ProfileSkin, material: number): DfmWarning =>
  warning(
    'dfm.skinThick',
    op,
    'skin.thickness',
    `the ${mm(skin.thickness)} skin reaches the stock face: an earlier setup leaves only ` +
      `${mm(material)} of material under the slot`,
    { thickness: skin.thickness, material },
    { suggestion: atMost(material) },
  )

/** The operations on `op`'s face or user plane, in that frame. */
function sameFace(op: OperationGeometry, input: PartGeometryInput): readonly OperationGeometry[] {
  if ((op.kind !== 'pocket' && op.kind !== 'profile') || op.relief === undefined) return []
  if (op.plane === undefined)
    return input.operations.filter(
      (o) => o.plane === undefined && directionOf(o) === directionOf(op),
    )
  return input.operations.flatMap((o) =>
    o.plane?.id === op.plane!.id ? [planeLocal({ ...o, plane: o.plane! }, input.stock).op] : [],
  )
}

/**
 * Corner reliefs (docs/modes/corner-reliefs.md#checks-dfm): `dfm.reliefNoTool`,
 * `dfm.reliefGone` (picked corners the shape no longer has), `dfm.reliefUnneeded` and
 * `dfm.reliefBreaks` (a wall thinner than the cutter's radius beside a relief).
 */
function reliefRules(
  op: OperationGeometry,
  others: readonly OperationGeometry[],
  stock: StockGeometry,
): DfmWarning[] {
  if ((op.kind !== 'pocket' && op.kind !== 'profile') || op.relief === undefined) return []
  if (op.roughing === true) return []
  const { relief } = op
  const out: DfmWarning[] = []
  const gone = relief.missing ?? []
  if (gone.length > 0)
    out.push(
      warning(
        'dfm.reliefGone',
        op,
        'reliefs.corners',
        `${gone.length} of the ${relief.picked!.length} picked corners ${gone.length === 1 ? 'is' : 'are'} ` +
          'no longer a sharp inside corner of the shape: pick the corners again',
        { corners: [...gone], count: gone.length, picked: relief.picked!.length },
      ),
    )
  if (relief.toolRadius === undefined)
    return [
      ...out,
      warning(
        'dfm.reliefNoTool',
        op,
        'reliefs',
        'no tool chosen: the corner reliefs take their size from the tool, so none are cut',
        {},
      ),
    ]
  if (relief.corners.length === 0 && relief.unjoined === undefined && gone.length === 0)
    out.push(
      warning(
        'dfm.reliefUnneeded',
        op,
        'reliefs',
        'no corner takes a relief: the shape has no sharp inside corner, or none is picked',
        {},
        { severity: 'info' },
      ),
    )
  const thin = thinReliefs(op, others, stock)
  const worst = thin.reduce<(typeof thin)[number] | undefined>(
    (m, t) => (m === undefined || t.wall < m.wall ? t : m),
    undefined,
  )
  if (worst !== undefined) {
    const at = atFace(worst.corner.at, op.shape.center)
    const beside = { outline: 'another wall of the shape', stock: 'the stock edge' }[worst.to]
    out.push(
      warning(
        'dfm.reliefBreaks',
        op,
        'reliefs',
        worst.wall > 0
          ? `the corner relief at ${point(at)} leaves a ${mm(worst.wall)} wall to ${beside ?? worst.to}`
          : `the corner relief at ${point(at)} breaks through to ${beside ?? worst.to}`,
        {
          wall: worst.wall,
          limit: relief.toolRadius,
          to: worst.to,
          count: thin.length,
          left: relief.unjoined?.length ?? 0,
          at,
          points: thin.flatMap((t) => atFace(t.corner.at, op.shape.center)),
        },
      ),
    )
  }
  return out
}

// ── v0.3 shapes (K4): docs/modes/design-v0.3.md#dfm-checks-for-shapes ──────────────────────

/** `[u, v]` in the face frame of a point of the shape's frame. */
const atFace = (p: readonly [number, number], center: readonly [number, number]): number[] => [
  p[0] + center[0],
  p[1] + center[1],
]
const point = (p: readonly number[]): string => `(${mm(p[0]!)}, ${mm(p[1]!)})`

/**
 * `dfm.shapeOutsideFace`: a general pocket's placed shape reaches outside the face rectangle of
 * its direction (v0.1 rectangles and circles keep v0.2's behaviour: an open-sided pocket is a
 * way to cut a rebate), from the placed loops' exact bounds. Since DF53 `info` (an open-sided
 * pocket) while the shape's box overlaps the face; a warning only when it lies wholly outside.
 */
function outsideFace(op: Op<'pocket'>, stock: StockGeometry, bounds: Bounds2): DfmWarning[] {
  const box = placed(bounds, op.shape.center)
  const all = boxMargins(op, box, stock)
  const sides = all.filter(([, m]) => m < -EPSILON).map(([s]) => s)
  if (sides.length === 0) return []
  const by = -Math.min(...all.map(([, m]) => m))
  const off =
    box.max[0] <= EPSILON ||
    box.max[1] <= EPSILON ||
    box.min[0] >= stock.length - EPSILON ||
    box.min[1] >= stock.width - EPSILON
  return [
    off
      ? warning(
          'dfm.shapeOutsideFace',
          op,
          'center',
          `the shape lies outside the stock face (${mm(by)} beyond ${sides.join(', ')}): ` +
            'the pocket cuts nothing',
          { sides, by, wholly: true },
        )
      : warning(
          'dfm.shapeOutsideFace',
          op,
          'center',
          `the shape reaches ${mm(by)} outside the stock face at ${sides.join(', ')}: an ` +
            'open-sided pocket',
          { sides, by },
          { severity: 'info' },
        ),
  ]
}

/**
 * `dfm.cornerSharp` / `dfm.cornerTooSmall` for every inside corner of the cut (a sharp vertex, or
 * an arc of the cut's sense below the smallest end mill's radius), one per corner up to
 * `CORNERS_LISTED`, then one count warning holding the other markers (`points`, flat u, v pairs).
 */
function shapeCorners(
  op: Op<'pocket'> | Op<'profile'>,
  m: ShapeMeasure,
  lib: Library,
  stock: FaceRect,
  waste: FaceWaste | undefined,
): DfmWarning[] {
  const min = lib.minEndMill === undefined ? undefined : lib.minEndMill / 2
  // corners whose leftover lies beyond the stock are open (DF53): only air is left there; in
  // the offcut or frame only waste (D4)
  const bad = wallCorners(m, op.shape.center, stock, min ?? 0, waste).filter(
    (c) =>
      (c.radius <= EPSILON || (min !== undefined && c.radius < min - TOOL_MATCH_TOLERANCE)) &&
      isWalled(op, atFace(c.at, op.shape.center)),
  )
  const suggestion = min === undefined ? {} : { suggestion: atLeast(min) }
  const round = min === undefined ? '' : ` – round it to ≥ ${mm(min)}`
  const out = bad.slice(0, CORNERS_LISTED).map((c) => {
    const at = atFace(c.at, op.shape.center)
    return c.radius <= EPSILON
      ? warning(
          'dfm.cornerSharp',
          op,
          'shape',
          `a sharp inside corner at ${point(at)} cannot be cut by a round tool${round}`,
          { cornerRadius: 0, at },
          suggestion,
        )
      : warning(
          'dfm.cornerTooSmall',
          op,
          'shape',
          `no tool can make the ${mm(c.radius)} corner at ${point(at)}: the smallest end mill ` +
            `has radius ${mm(min!)}${round}`,
          { cornerRadius: c.radius, toolRadius: min!, at },
          suggestion,
        )
  })
  const more = bad.slice(CORNERS_LISTED)
  if (more.length > 0) {
    const sharp = more.some((c) => c.radius <= EPSILON)
    out.push(
      warning(
        sharp ? 'dfm.cornerSharp' : 'dfm.cornerTooSmall',
        op,
        'shape',
        `${more.length} more inside corners are too sharp for the smallest tool${round}`,
        {
          more: more.length,
          cornerRadius: Math.min(...more.map((c) => c.radius)),
          ...(min !== undefined && { toolRadius: min }),
          at: atFace(more[0]!.at, op.shape.center),
          points: more.flatMap((c) => atFace(c.at, op.shape.center)),
        },
        suggestion,
      ),
    )
  }
  return out
}

/**
 * Region rules of a general pocket (`m` from the 2D port): `dfm.shapeOutsideFace`,
 * `dfm.pocketNoToolFits` and `dfm.pocketDeepNarrow` from the region's width, the inside corners
 * and `dfm.floorRadiusNoTool`.
 */
function shapePocket(
  op: Op<'pocket'>,
  stock: StockGeometry,
  lib: Library,
  m: ShapeMeasure | undefined,
  waste: FaceWaste | undefined,
  sides: FaceRect,
): DfmWarning[] {
  if (m === undefined) return []
  // EB3c: an edge break's corner pocket is open into the air by design
  // (and a pattern's cells run past the stock edge, FT4)
  const out =
    op.stockCorner === undefined && op.runsOut !== true ? outsideFace(op, stock, m.bounds) : []
  if (lib.minEndMill !== undefined && !m.fits(lib.minEndMill / 2 - FIT_SLACK)) {
    const size = m.narrowest()
    out.push(
      warning(
        'dfm.pocketNoToolFits',
        op,
        'shape',
        `no tool fits: the pocket is ${mm(size)} at its narrowest, the smallest end mill ` +
          `${mm(lib.minEndMill)}`,
        { narrowest: size, toolDiameter: lib.minEndMill },
        { suggestion: atLeast(lib.minEndMill) },
      ),
    )
  }
  // narrowest < depth / ratio ⇔ the region eroded by depth / (2 ratio) is empty
  if (op.depth > EPSILON && !m.fits((op.depth - EPSILON) / (2 * POCKET_DEPTH_RATIO))) {
    const size = m.narrowest()
    out.push(
      warning(
        'dfm.pocketDeepNarrow',
        op,
        'depth',
        `deep, narrow pocket (depth ${mm(op.depth)} > ${POCKET_DEPTH_RATIO} × ${mm(size)}) – ` +
          'needs a long tool',
        { depth: op.depth, narrowest: size },
        { suggestion: atMost(POCKET_DEPTH_RATIO * size) },
      ),
    )
  }
  // every letter has sharp corners that take the tool's radius: no finding says so per corner
  if (op.letters !== true && op.cells !== true) out.push(...shapeCorners(op, m, lib, sides, waste))
  out.push(...floorRadiusRule(op, lib))
  return out
}

/**
 * `dfm.tabsRelocated` / `dfm.tabsNoHold` (v0.4 TB1): counted tabs moved off sides where the slot
 * leaves no stock beyond the cut or only loose scrap (DF1285), `dfm.tabsOne` (DF1213), tabs that hold nothing (none when `dfm.slotLeavesStock` in
 * `before` already says so for the whole loop).
 * Doc: docs/modes/design-v0.4.md#tabs-relocate-off-free-sides-tb1
 */
function tabHold(
  op: Op<'profile'>,
  stock: StockGeometry,
  before: readonly DfmWarning[],
): DfmWarning[] {
  const r = resolveProfileTabs(op, stock)
  const out: DfmWarning[] = []
  const entered = op.tabs.positions !== undefined
  const count = r.centres.length
  if (r.moved.length > 0)
    out.push(
      warning(
        'dfm.tabsRelocated',
        op,
        'tabs.count',
        `${r.moved.length} of ${count} tabs moved from where they would hold nothing`,
        { moved: r.moved.length, count, positions: [...r.centres] },
        { severity: 'info' },
      ),
    )
  const leaves = before.some((w) => w.code === 'dfm.slotLeavesStock')
  const held = count - r.unheld.length
  // DF1213: an inside profile's piece is waste, and the passes after it run away from it
  if (held === 1 && op.side !== 'inside')
    out.push(
      warning(
        'dfm.tabsOne',
        op,
        entered ? 'tabs.positions' : 'tabs.count',
        'one tab alone holds the part: it can turn about it as the last level frees it',
        { count },
        !entered && count === 1 ? { suggestion: atLeast(2) } : {},
      ),
    )
  if (r.unheld.length === 0 || (leaves && !r.anyHeld)) return out
  out.push(
    entered
      ? warning(
          'dfm.tabsNoHold',
          op,
          'tabs.positions',
          `${r.unheld.length} of ${count} tabs hold nothing: beyond the slot there is no stock, ` +
            `or only scrap that comes loose`,
          { held, count, indices: [...r.unheld] },
        )
      : warning(
          'dfm.tabsNoHold',
          op,
          'tabs.count',
          `only ${held} of ${count} tabs fit where the stock beyond the slot stays joined to a ` +
            `whole stock side; the others hold nothing`,
          { held, count },
          held > 0 ? { suggestion: atMost(held) } : {},
        ),
  )
  return out
}

/**
 * Rules of a general profile (a named or rotated loop, an `on` groove): stock margins of an
 * outside slot from the loop's exact bounds (its offset by `slotWidth` reaches exactly
 * `slotWidth` beyond them on each side), inside corners (`inside`: the loop's corners,
 * `outside`: its concave notches; `on` has none), `dfm.slotNoTool` and the tab rules of a
 * through cut of a closed loop.
 */
function shapeProfile(
  op: Op<'profile'>,
  stock: StockGeometry,
  lib: Library,
  unitSystem: 'metric' | 'inch',
  m: ShapeMeasure | undefined,
  waste: FaceWaste | undefined,
): DfmWarning[] {
  const out: DfmWarning[] = []
  if (m !== undefined) {
    // a step (blind, DF53) running off the stock is a rebate, and has no tabs to hold
    if (op.side === 'outside' && outlinesPart(op))
      out.push(...slotStock(op, boxMargins(op, placed(m.bounds, op.shape.center), stock)))
    out.push(...shapeCorners(op, m, lib, stock, waste))
  }
  out.push(...slotTool(op, lib))
  const { closed } = profileChain(op)
  if (op.skin !== undefined) out.push(...skinRules(op, op.skin, unitSystem))
  else if (closed && op.depth === undefined) {
    // the slot covers the opening when the loop's interior eroded by the slot is empty
    const covers =
      m !== undefined && op.side === 'inside' && !m.fits(op.slotWidth + CHORD_TOLERANCE)
    const count = op.tabs.positions?.length ?? op.tabs.count
    out.push(
      ...withoutTabsNone(
        out,
        tabRules(op, count, covers, () => m?.narrowest() ?? Infinity, unitSystem, stock.thickness),
      ),
    )
    if (!covers && count > 0) out.push(...tabHold(op, stock, out))
  }
  return out
}

/**
 * `dfm.restMaterial`: the operation's own tool leaves material away from the corners (necks
 * narrower than the tool between two parts of the region, narrow notches of an outside loop).
 * One warning per operation: the total area, the largest piece's marker at `at`, every marker in
 * `points` (flat u, v pairs). Pieces within the tool radius of waste only are left out (D4).
 */
function restMaterial(
  op: OperationGeometry,
  own: OperationTool,
  m: ShapeMeasure,
  waste: FaceWaste | undefined,
): DfmWarning[] {
  if (op.kind !== 'pocket' && op.kind !== 'profile') return []
  const r = own.tool.diameter / 2 - FIT_SLACK
  const center = op.shape.center
  if (op.kind === 'pocket' && op.cells === true) return cellsUncut(op, own, m.uncut(r), r, waste)
  const pieces = m
    .rest(r)
    .filter((p) => !(waste?.covers([p.at[0] + center[0], p.at[1] + center[1]], r) ?? false))
  if (pieces.length === 0) return []
  const area = pieces.reduce((s, p) => s + p.area, 0)
  const at = atFace(pieces[0]!.at, op.shape.center)
  return [
    warning(
      'dfm.restMaterial',
      op,
      'tool',
      `the ${own.label} leaves ${Number(area.toFixed(1))} mm² uncut near ${point(at)} ` +
        `(${pieces.length === 1 ? 'a neck' : `${pieces.length} places`} narrower than the tool)`,
      {
        area,
        at,
        pieces: pieces.length,
        points: pieces.flatMap((p) => atFace(p.at, op.shape.center)),
        tool: own.label,
      },
    ),
  ]
}

/** Markers kept of the places a tool leaves uncut, the largest (a drawing can have thousands). */
const UNCUT_MARKERS_MAX = 200

/**
 * DF1365: what the tool cannot reach in a pattern's cells of a named shape, corners included: one
 * `dfm.restMaterial` with the area and its share; a warning with a marker per place when whole
 * parts of the shape stay, info when only corners keep the tool's radius.
 * Doc: docs/modes/patterns.md#custom-shapes-df1365
 */
function cellsUncut(
  op: Op<'pocket'>,
  own: OperationTool,
  u: Uncut,
  r: number,
  waste: FaceWaste | undefined,
): DfmWarning[] {
  if (u.unknown === true)
    return [
      warning(
        'dfm.restMaterial',
        op,
        'tool',
        `what the ${own.label} leaves uncut could not be measured: the cells are too detailed`,
        { unknown: true, tool: own.label },
      ),
    ]
  const center = op.shape.center
  const inWaste = (p: RestPiece) =>
    waste?.covers([p.at[0] + center[0], p.at[1] + center[1]], r) ?? false
  const places = u.places.filter((p) => !inWaste(p))
  const area = u.area - u.places.filter(inWaste).reduce((s, p) => s + p.area, 0)
  if (area <= EPSILON) return []
  const share = area / u.total
  const what =
    places.length === 0
      ? 'in the corners'
      : places.length === 1
        ? 'at a part narrower than the tool'
        : `at ${places.length} parts narrower than the tool`
  return [
    warning(
      'dfm.restMaterial',
      op,
      'tool',
      `the ${own.label} leaves ${Number(area.toFixed(area < 10 ? 2 : 1))} mm² of the cells ` +
        `(${Number((share * 100).toFixed(1))} %) uncut ${what}`,
      {
        area,
        share,
        pieces: places.length,
        ...(places.length === 0
          ? {}
          : {
              at: atFace(places[0]!.at, center),
              points: places.slice(0, UNCUT_MARKERS_MAX).flatMap((p) => atFace(p.at, center)),
            }),
        tool: own.label,
      },
      places.length === 0 ? { severity: 'info' } : {},
    ),
  ]
}

/**
 * DF814 (FR9) `dfm.profileBandLeft`: a step leaves stock outside its slot that nothing removes
 * (band-left.ts): one warning with the pieces' count, areas and the tallest height, a marker per
 * piece in `points`, and the slot width that clears them all as the suggestion.
 * Doc: docs/modes/design-v0.3.md#steps-blind-side-profiles-df53
 */
function profileBandLeft(
  op: Op<'profile'>,
  input: PartGeometryInput,
  port: Region2dPort,
  waste: FaceWaste | undefined,
): DfmWarning[] {
  const pieces = bandLeft(op, input.operations, input.stock, port, waste)
  if (pieces.length === 0) return []
  const areas = pieces.map((p) => p.area)
  const largest = Math.max(...areas)
  const area = areas.reduce((a, b) => a + b, 0)
  const height = Math.max(...pieces.map((p) => p.height))
  const widen = Math.max(...pieces.map((p) => p.reach))
  const sq = (v: number) => `${Number(v.toFixed(1))} mm²`
  const size =
    pieces.length === 1
      ? sq(area)
      : largest - Math.min(...areas) < 0.05
        ? `${sq(largest)} each`
        : `up to ${sq(largest)}, ${sq(area)} in all`
  const where = pieces.length === 1 ? `near ${point(pieces[0]!.at)}` : `in ${pieces.length} places`
  return [
    warning(
      'dfm.profileBandLeft',
      op,
      'slotWidth',
      `stock stays outside the slot ${where} (${size}, ${mm(height)} high); ` +
        `widen the slot to ${mm(widen)} or clear it with a pocket`,
      {
        pieces: pieces.length,
        area,
        largest,
        height,
        at: pieces[0]!.at,
        points: pieces.flatMap((p) => p.at),
        slotWidth: op.slotWidth,
        widen,
      },
      { suggestion: atLeast(widen) },
    ),
  ]
}

/**
 * FR5 (DF871): outlines side by side (outline-neighbours.ts) as findings on the outline whose
 * slot is to blame, naming the other (`params.by`): `dfm.slotIntoOutline`, `dfm.slotCutsTabs`,
 * `dfm.slotWebThin`. Plan stops the first two (`plan.neighbourSlot`).
 * Doc: docs/modes/features.md#outlines-side-by-side-fr5
 */
function neighbourWarnings(input: PartGeometryInput): DfmWarning[] {
  return neighbourFindings(input.operations, input.stock).flatMap((f): DfmWarning[] => {
    const op = input.operations.find((o) => o.id === f.cutter)
    if (op === undefined) return []
    switch (f.kind) {
      case 'into':
        return [
          warning(
            'dfm.slotIntoOutline',
            op,
            'shape.center',
            `its slot cuts into the outline of ${f.other}: move them apart`,
            { by: f.other },
          ),
        ]
      case 'tabs':
        return [
          warning(
            'dfm.slotCutsTabs',
            op,
            'shape.center',
            `its slot cuts off ${f.cut} of the ${f.count} tabs of ${f.other}, which may come loose: move them apart or line their tabs up`,
            { by: f.other, cut: f.cut, count: f.count },
          ),
        ]
      case 'web':
        return [
          warning(
            'dfm.slotWebThin',
            op,
            'shape.center',
            `only ${mm(f.web)} of stock stays between its slot and the slot of ${f.other} (at least ${mm(f.limit)}): it may break and take the tabs with it`,
            { by: f.other, web: f.web, limit: f.limit },
          ),
        ]
    }
  })
}
