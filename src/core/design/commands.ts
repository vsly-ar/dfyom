/**
 * Design commands and queries (v0.1): parts, facing, pocket, drilling, profile with tabs.
 * Doc: docs/modes/design.md#commands-and-queries-v01, docs/modes/design.md#implementation-task-25
 *
 * All commands are `document` commands (one gesture = one undo step). Quantities arrive as
 * entered and are parsed here against the design reference resolver; every edit then checks the
 * whole part: own constraints, references (`design.referenced`), recalculation of dependants,
 * constraints of the others. Every command on a part returns the part's DFM parameter and tool
 * warnings with its result (docs/modes/design.md#dfm-warnings-task-28-wiring); a warning never
 * fails a command.
 */
import type { Draft } from 'immer'
import { z } from 'zod'
import { type AppError, type Issue, issueSummary } from '../../shared/errors/app-error'
import {
  collect,
  Err,
  fail,
  None,
  Ok,
  Some,
  type AppResult,
  type Option,
} from '../../shared/result'
import { defineCommand, defineQuery, type AnyCommand, type QueryDef } from '../commands/define'
import { setElsewhere } from '../commands/args'
import { listedAs } from '../commands/json-schema'
import type { ListedArgs } from '../commands/define'
import type { PendingChange } from '../commands/apply'
import { freshId, type CommandContext } from '../commands/context'
import type { ReferenceResolver } from '../expression/evaluate'
import { quantityFromSource } from '../expression/quantity'
import { ItemIdSchema, NAME_MAX } from '../library/item'
import { valuesFromDTO, type ItemValuesDTO } from '../library/library-item'
import {
  deepEqual,
  ownSnapshot,
  SnapshotDtoSchema,
  takeSnapshot,
  type SnapshotDTO,
} from '../library/snapshot'
import { refuseUnlessExperimental } from '../library/experimental'
import { StockInputDtoSchema, stockFromInput, type StockInputDTO } from '../library/stock.dto'
import { valuesFromInput, valuesInputFromDTO, valuesInputSchema } from '../library/values-input'
import type { Stock } from '../library/stock'
import type { ProjectDoc, UnitSystem } from '../project/document'
import { Quantity } from '../quantity/quantity'
import { Rational } from '../quantity/rational'
import { nextIdNumber } from './last-ids'
import { loadEnabledPart, loadPart, unknownPart, type LoadedPart } from './load'
import {
  CENTRE_ANCHOR,
  DEFAULTS,
  defaultTabThickness,
  fieldContext,
  generalToleranceToDTO,
  ID_PREFIX,
  KIND_LABEL,
  bottomEdgeFace,
  BAND_EDGES,
  type FacingRegion,
  isBottomChamfer,
  isCutLine,
  isInlinePath,
  operationToDTO,
  frameFromDTO,
  isGeneralShape,
  namedIds,
  patternCells,
  recordOf,
  shapeRotation,
  shapesOf,
  type Anchor,
  type FeatureOwner,
  type FieldKind,
  type GeneralTolerance,
  type Line,
  type Mark,
  type SurfaceFinish,
  type LineDepth,
  type LineTabs,
  type LinePath,
  type Point,
  type Operation,
  type Part,
  type PartFrame,
  type ProfileSkin,
  type Shape,
} from './operation'
import { planesFromDTO } from './plane'
import { carryReferences } from './reference-follow'
import { frameBox, partFaceShift } from './workpiece'
import { checkDisabledList, disabledState, dropDisabledWarnings, unitOfOperation } from './disabled'
import { changedNotes, listedNotes, NotesArg, NotesDtoSchema } from './notes'
import { checkCutList, cutMarksFor, withoutEarlierRuns } from './already-cut'
import { baseOf, isFrozenRecord } from './frozen-memo'
import { keepUnlessTrapped } from '../geometry/2d/traps'
import { VariableTable } from './variables'
import {
  AnchorDtoSchema,
  DesignToolDtoSchema,
  DRILL_BOTTOMS,
  OperationDtoSchema,
  type OperationDTO,
  OperationIdSchema,
  DerivedFromDtoSchema,
  PartDtoSchema,
  PartFrameDtoSchema,
  type PartDTO,
  type PartFrameDTO,
  PartIdSchema,
  PROFILE_SIDES,
  LINE_PATHS_MAX,
  MARK_SHAPES_MAX,
  SurfaceIdSchema,
  type OperationKind,
  UserPlaneDtoSchema,
} from './part.dto'
import { checkReferences, recalculate, recalculateFrame, STOCK_TOP, SurfaceTable } from './surfaces'
import { checkOperations, operationIssues } from './validate'
import { knownIssues, withoutKnown } from './known-issues'
import {
  ConstructionSchema,
  EvaluationErrorSchema,
  EvaluationStatusSchema,
  partEvaluate,
  warningsWithEvaluation,
} from './evaluation'
import { currentModelMatch, designModelFindings } from './model-match'
import { misplacedWarnings } from './clones/misplaced'
import { partsOnWorkpiece } from './shared-stock'
import { DfmWarningSchema, libraryTools, partWarnings } from './warnings'
import { derivedPartError } from './split/derived'
import { splitWarnings } from './split/findings'
import { isOldFramed, oldSplitIssue } from './split/source'
import { dropUnusedToolSnapshot, ToolArg, toolFromArg, type ToolArgs } from './tool-args'
import { designToolToDTO, type DesignTool } from './tool'
import { SPOT_ANGLE, spotDiameter } from './spot'
import {
  defaultSlotWidth,
  dfmTool,
  lengthSourceUp,
  lineCutter,
  resolveDesignTool,
} from './tool-choice'
import { cutEdgeLoops, toGeometryInput } from './geometry-input'
import { parameterChecks, tabWidths } from '../geometry/dfm'
import { localStock } from '../geometry/face'
import { FEWEST_TABS, fittingTabs, slotCovers } from '../geometry/tab-gaps'
import { withTabHolds } from '../geometry/tab-scrap'
import { oppositeEdge, PLANE_HINGES, PLANE_ID_PATTERN } from '../geometry/plane'
import { Tool } from '../library/tool'
import { isExpression, reanchor, shapeCentre, shiftLiteral, type Extents } from './anchor'
import type { Region2dPort } from '../geometry/2d/port'
import { anchorInShape, exactExtents, placeShape, shapeFacts } from './placement'
import { requirePort, shapeFromDTO as namedShapeFromDTO, type NamedShape } from './shape'
import { ROUND_DESCRIPTION, SHAPE_ID_PATTERN } from './shape.dto'

import { designChangeTargets } from './shape-users'
import { featureOwnedError, nestingFeature, spanUnits, type LoadedFeature } from './feature'
import { mapFeatureIssues, settleFeatures } from './feature-sync'
import { dropRemovedTargets, followEdgeBreaks } from './edge-break-follow'
import { derivedLength } from './hole'
import { placedOperation, PlacedSchema } from './placed'
import { insideCorners, RELIEF_KINDS, RELIEF_WALLS } from '../geometry/relief'
import type { Reliefs } from './reliefs'
import { plannedCutter } from '../plan/line-tools'
import { plannedDiameter } from '../plan/relief-tools'
import type { PlanDTO } from '../plan/plan.dto'
import { loadPlan } from '../plan/plan'
import { finishedFlat } from '../run/finished-floors'
import { runPlanHash } from '../run/plan-hash'
import type { CutStretches } from '../geometry/cut-stretches'
import { idsByPart, partPlanView, planPartIds, plansPart } from '../plan/plan-parts'
import { Machine } from '../library/machine'
import type { Library } from '../library/library'
import { slotWidthByTime } from './slot-time'
import { AdjustedSchema, ROUND, settleRound, type Adjusted, type RoundPrev } from './round'
import { QuantityArg } from '../quantity/reply'

/** The largest placement scale (as the record schema's, part.dto.ts). */
const SCALE_MAX = 1000

// ── arg schemas ───────────────────────────────────────────────────────────────────────────

/** A quantity as entered: literal or formula (the primer explains both once, size budget). */
export const Src = QuantityArg
// PointArg, RotationArg, ShapeArg, AnchorArg, ToleranceArg and StockFaceArg have no description:
// the primer's operation-args line says it once (llm-api.md#schemas, tools/list budget).
export const PointArg = z.tuple([Src, Src])
const RotationArg = Src.optional()
const ShapeArg = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('rectangle'),
    center: PointArg,
    length: Src.describe('Size along u'),
    width: Src.describe('Size along v'),
    cornerRadius: Src.optional().describe(ROUND_DESCRIPTION),
    round: z.boolean().optional(),
    rotation: RotationArg,
  }),
  z.object({ kind: z.literal('circle'), center: PointArg, diameter: Src }),
  z.object({
    kind: z.literal('named'),
    shapeId: z.string().regex(SHAPE_ID_PATTERN),
    center: PointArg,
    rotation: RotationArg,
    mirror: z.literal(true).optional(),
    // D2 (design-llm-first.md § Placement scale): ≤ 0 is the model's `positive` rule
    scale: z.number().optional().describe('About the anchor; default 1'),
  }),
])
const [RectangleShapeArg, CircleShapeArg, NamedShapeArg] = ShapeArg.options
/** DF1364: a mark's shape may be several named ones (docs/modes/design-mark.md#several-shapes-df1364). */
const MarkShapeArg = z.discriminatedUnion('kind', [
  RectangleShapeArg,
  CircleShapeArg,
  NamedShapeArg.extend({
    center: PointArg.optional().describe(
      'Update: without it the shapes that stay keep their place on the face',
    ),
    moreShapeIds: z
      .array(z.string().regex(SHAPE_ID_PATTERN))
      .max(MARK_SHAPES_MAX - 1)
      .optional()
      .describe('Shapes drawn with shapeId, at their places to each other; center is of all'),
  }),
])
export const AnchorArg = AnchorDtoSchema
export const ToleranceArg = z.object({
  length: Src.nullable().optional(),
  angle: Src.nullable().optional(),
})
// No description: the primer says once that ids come from results and names are labels (llm-api.md#schemas).
export const NameArg = z.string().min(1).max(NAME_MAX)
// No description: the primer's operation-args line says what it takes (a stock face, an earlier
// floor or tab top) and its default (the last top facing floor); llm-api.md#schemas, headroom 6.
// SurfaceIdSchema's bounds without its description.
export const OnArg = z.string().min(1).max(128)
const StockFaceArg = SurfaceIdSchema.describe('A stock face')
export const PartArg = { partId: PartIdSchema }
const OpArg = { partId: PartIdSchema, operationId: OperationIdSchema }
const TabsArg = z.object({
  count: Src.optional().describe('Whole number ≥ 0; default 4'),
  width: Src.optional().describe('Default 6 mm / 1/4"'),
  thickness: Src.optional().describe(
    'Up from slot bottom (opposite stock face, or what an earlier setup left); default 2 mm / 1/16"',
  ),
  positions: z
    .array(Src)
    .nullable()
    .optional()
    .describe(
      'Along loop, counter-clockwise from lowest v, then lowest u; replace count; null clears',
    ),
})
// docs/modes/onion-skin.md#model
const SkinArg = z.object({
  thickness: Src.optional(),
  pass: z.boolean().optional(),
  pause: z.boolean().optional(),
})

// docs/modes/corner-reliefs.md#agent-api
const CornerArg = z.number().int().nonnegative()
export const ReliefsArg = z.strictObject({
  kind: z.enum(RELIEF_KINDS).optional(),
  corners: z.union([z.literal('all'), z.array(CornerArg)]).optional(),
  tboneWall: z.enum(RELIEF_WALLS).optional(),
  cornerWalls: z
    .array(z.strictObject({ corner: CornerArg, wall: z.enum(RELIEF_WALLS) }))
    .optional(),
  clearance: Src.optional(),
})
/** `reliefs` in tools/list: in words on the pocket's add, by its name alone on every other tool. */
export const RELIEFS_LISTED = {
  add: z
    .unknown()
    .describe(
      '{kind: dogbone|tbone, corners: all|[i], tboneWall: longer|shorter|a|b, clearance}; null = off',
    ),
  other: z.unknown(),
}
/** Corner reliefs from their arg (null: off; absent: `prev`); a value not given keeps the old. */
export function reliefsOfArg(
  a: z.output<typeof ReliefsArg> | null | undefined,
  prev: Reliefs | undefined,
  f: Fields,
): { reliefs?: Reliefs } {
  if (a === null || (a === undefined && prev === undefined)) return {}
  if (a === undefined) return { reliefs: prev! }
  const corners =
    a.corners === undefined
      ? prev?.corners
      : a.corners === 'all'
        ? undefined
        : [...new Set(a.corners)].sort((x, y) => x - y)
  const walls = a.cornerWalls ?? prev?.cornerWalls ?? []
  return {
    reliefs: {
      kind: a.kind ?? prev?.kind ?? 'dogbone',
      ...(corners === undefined ? {} : { corners }),
      tboneWall: a.tboneWall ?? prev?.tboneWall ?? 'longer',
      ...(walls.length === 0 ? {} : { cornerWalls: walls }),
      clearance: f.pick(
        'reliefs.clearance',
        'length',
        a.clearance,
        prev?.clearance,
        'reliefClearance',
      ),
      ...(prev?.toolRadius === undefined ? {} : { toolRadius: prev.toolRadius }),
      ...(prev?.radiusOf === undefined ? {} : { radiusOf: prev.radiusOf }),
    },
  }
}

// DF145: the part of the face (docs/modes/design.md#facing-region-hardening-df145)
const FacingRegionArg = z.union([
  z.object({ band: z.object({ edge: z.enum(BAND_EDGES), width: Src }) }),
  z.object({ shape: ShapeArg, anchor: AnchorArg.optional() }),
])
// DF280: a sloped floor (docs/modes/sloped-floor.md#model)
const SlopeArg = z.string().nullable().optional().describe('Sloped floor: plane id')
/** A sloped floor's plane from its arg (null: flat; absent: `prev`). */
const slopeOf = (a: string | null | undefined, prev: string | undefined) => {
  const v = a === null ? undefined : (a ?? prev)
  return v === undefined ? {} : { slope: v }
}
const facingParams = {
  on: StockFaceArg.optional(),
  depth: Src.optional().describe('Default 0.5 mm / 1/64"'),
  region: FacingRegionArg.nullable()
    .optional()
    .describe('band: width from that stock edge; shape: as a pocket; absent/null = whole face'),
  slope: SlopeArg,
}
const pocketParams = {
  on: OnArg.optional(),
  shape: ShapeArg,
  anchor: AnchorArg.optional(),
  depth: Src,
  floorRadius: Src.optional().describe('Floor fillet radius; default 0'),
  // DF116: user-settable through (docs/modes/design.md#pocket)
  through: z.boolean().optional().describe('Cut through; depth kept, unused'),
  slope: SlopeArg,
  reliefs: ReliefsArg.nullable().optional(),
}
/** DF234 LZ7: a mark (docs/modes/design-mark.md#agent-api). */
const markParams = {
  on: OnArg.optional(),
  shape: MarkShapeArg,
  anchor: AnchorArg.optional(),
  fill: z.boolean().optional().describe('Fill the area with lines; default: trace the outline'),
}
/** DF1359: a surface finish (docs/modes/surface-finish.md#agent-api). */
const surfaceFinishParams = {
  on: OnArg.optional(),
  shape: ShapeArg.nullable().optional().describe('Absent/null = whole face'),
  anchor: AnchorArg.optional(),
  finish: z
    .object({ kind: z.enum(['perlage', 'brushed']).optional(), angle: Src.optional() })
    .optional()
    .describe('Default perlage; angle: brushed, its grain from the face X, default 0°'),
}
const drillingParams = {
  on: OnArg.optional(),
  center: PointArg,
  diameter: Src,
  bottom: z.enum(DRILL_BOTTOMS).optional().describe('Default through'),
  depth: Src.optional().describe('To full diameter; spot: or diameter'),
  pointAngle: Src.optional().describe('Default 118°'),
}
const profileParams = {
  on: StockFaceArg.optional(),
  shape: ShapeArg,
  anchor: AnchorArg.optional(),
  side: z.enum(PROFILE_SIDES).optional().describe('Default outside; on: centred on line'),
  slotWidth: Src.optional().describe(
    'Default 6 mm / 1/4" (through outside: fastest library flat end mill up to 1/4"), else narrowest wider library flat end mill fitting',
  ),
  depth: Src.nullable()
    .optional()
    .describe(
      'Blind depth below on: groove (side on) or step/rebate (outside/inside); null = through',
    ),
  tabs: TabsArg.optional(),
  skin: SkinArg.nullable()
    .optional()
    .describe(
      'Onion skin instead of tabs (through only), default 0.3 mm; pass (default): cut it last in the setup, after a pause (default); null = tabs',
    ),
  reliefs: ReliefsArg.nullable().optional(),
}

/** A Line's paths and depth (engraved-patterns.md § Agent API, budget ≈ 1.4 K with update). */
const LinePathArg = z.union([
  z.object({
    shapeId: z.string().regex(SHAPE_ID_PATTERN),
    center: PointArg,
    rotation: RotationArg,
    mirror: z.literal(true).optional(),
    scale: z.number().positive().optional(),
  }),
  // DF147 SL2: one inline element on `on` instead of a shape (engraved-patterns.md § Simple Line)
  z.object({ segment: z.object({ start: PointArg, end: PointArg }) }),
  z.object({ arc: z.object({ start: PointArg, through: PointArg, end: PointArg }) }),
])
/** A Line's depth as entered (also the engraved pattern's, engraved-patterns.md E3). */
export const LineDepthArg = z
  .union([Src, z.object({ start: Src, end: Src }), z.object({ min: Src, max: Src })])
  .describe(
    "Default 0.5 mm; {start, end}: linear along each line; {min, max}: by shape levels; 'through': cut through (flat end mill)",
  )
const lineParams = {
  on: SurfaceIdSchema.describe('Default as a pocket'),
  paths: z
    .array(LinePathArg)
    .min(1)
    .max(LINE_PATHS_MAX)
    .describe(
      'Placed as a named shape; each loop or open path is a line. Or one segment/arc alone',
    ),
  depth: LineDepthArg,
  // DF1198 (engraved-patterns.md § Line for cutting)
  cut: z.boolean().describe('true: a slot, flat end mill; else engraved'),
  blend: Src.describe('±, at level steps; default 1 mm'),
  // DF1198 LC4; evenly spaced, so no `positions`
  tabs: z
    .strictObject({
      count: Src.optional(),
      width: Src.optional(),
      thickness: Src.optional(),
    })
    .nullable(),
}
/** Listed short: a Line's tabs are a profile's less `positions` (tools/list budget). */
const LINE_TABS_LISTED = z
  .looseObject({})
  .describe('Through, closed: {count, width, thickness} per loop; null = none')

/** The chamfer's args; edge breaks list the same (edge-break-commands.ts, tools/list once). */
export const chamferParams = {
  edgeOf: OperationIdSchema.describe('Earlier drilling, pocket, profile or Line'),
  on: SurfaceIdSchema.describe(
    "Default the edge's face; opposite stock face: a through profile's bottom edge (flip); one-sided Line chamfer: a top facing's floor (default: the band holding its kept side)",
  ),
  width: Src.describe('At the face (1.5 × 45°: 1.5); default 0.5 mm'),
  depth: Src.describe('Instead of width'),
  angle: Src.describe('Default 90°'),
  loops: z
    .array(z.number().int().nonnegative())
    .min(1)
    .nullable()
    .describe('Loop indices (0 = outline, then islands); null = all'),
  cornerLift: z.boolean().describe('Lift the V-bit into sharp inside corners'),
  edgeSide: z
    .enum(['left', 'right'])
    .nullable()
    .describe(
      'Groove (Line, on-profile; required): side kept, of its path start→end (loop: left = inside)',
    ),
}

/** Any operation's shape args; only a mark's schema takes `moreShapeIds`. */
type ShapeArgs = z.output<typeof ShapeArg> & {
  readonly moreShapeIds?: readonly string[] | undefined
}
type MarkShapeArgs = z.output<typeof MarkShapeArg>
const hasCentre = (a: ShapeArgs | MarkShapeArgs): a is ShapeArgs => a.center !== undefined

/**
 * Where an edit's named shapes come from: the part's shape DTOs (the draft's, so a shape command
 * sees its own edit) and the 2D port that places them (`services.region2d`).
 */
export interface ShapeEnv {
  readonly dto: Pick<PartDTO, 'shapes' | 'planes'>
  readonly port?: Region2dPort
  /**
   * The part's features after the edit, where the caller has them: edge breaks follow their
   * targets before the whole-part check (`settle`, edge-break-follow.ts). Absent: none follow.
   */
  readonly features?: readonly LoadedFeature[]
  /** FR7: the project variables a recalculation reads (`LoadedPart.variables`). */
  readonly variables: VariableTable
}

export const shapeEnv = (loaded: LoadedPart, port: Region2dPort | undefined): ShapeEnv => ({
  variables: loaded.variables,
  dto: loaded.dto,
  ...(port === undefined ? {} : { port }),
  features: loaded.features,
})
export type ToleranceArgs = z.output<typeof ToleranceArg>

// ── field parsing ─────────────────────────────────────────────────────────────────────────

const toPath = (path: string) => path.split('.').map((s) => (/^\d+$/.test(s) ? Number(s) : s))

/**
 * Parses the sources of one operation against its resolver, collecting every error. Values it
 * returns are only meaningful once `done()` is Ok.
 */
export class Fields {
  private readonly results: AppResult<unknown>[] = []
  /** Values the apply rule changed (DF120 Round), for the command's `adjusted` result. */
  readonly adjusted: Adjusted[] = []
  constructor(
    readonly units: UnitSystem,
    private readonly resolver: ReferenceResolver,
    private readonly env: ShapeEnv = { dto: {}, variables: VariableTable.EMPTY },
  ) {}

  /**
   * EB3d: the element counts of a pocket's or profile's edge loops (`cutEdgeLoops`, the side ids
   * of single sides); undefined for another edge or a shape that does not resolve here.
   */
  cutLoopCounts(edge: Operation): readonly number[] | undefined {
    const loops = shapesOf([edge], this.env.dto).andThen((shapes) =>
      cutEdgeLoops(edge, shapes, this.env.port),
    )
    return loops.isOk() ? loops.unwrap()?.map((l) => l.elements.length) : undefined
  }

  /**
   * A rectangle's corner radius and Round flag by the DF120 apply rule (round.ts `settleRound`):
   * `radius` is the arg (`"round"` = Round on), `round` the explicit flag; a change is recorded
   * in `adjusted`. Without a given radius it is `prev`'s, else the default. `"round"` wins over
   * `round: false` (as for shape items).
   */
  roundCorner(
    path: string,
    size: { length: Quantity; width: Quantity },
    radius: string | undefined,
    round: boolean | undefined,
    prev: RoundPrev | undefined,
    def: () => Quantity,
  ): { cornerRadius: Quantity; round?: true } {
    const given = radius !== undefined && radius !== ROUND
    const cornerRadius = given ? this.q(path, 'length', radius) : (prev?.cornerRadius ?? def())
    // a size or radius that did not parse is reported instead
    if (
      this.results.some((r) => r.isErr()) ||
      size.length === undefined ||
      size.width === undefined
    )
      return { cornerRadius }
    const r = settleRound(
      {
        ...size,
        cornerRadius,
        radiusGiven: given,
        round: radius === ROUND ? true : round,
        units: this.units,
        path,
      },
      prev,
    )
    if (r.adjusted !== undefined) this.adjusted.push(r.adjusted)
    return { cornerRadius: r.cornerRadius, ...(r.round ? { round: true as const } : {}) }
  }

  /** A Fields on the same resolver whose results are not this one's (a look-ahead parse). */
  scratch(): Fields {
    return new Fields(this.units, this.resolver, this.env)
  }

  q(path: string, kind: FieldKind, source: string): Quantity {
    const r = quantityFromSource(source, fieldContext(kind, this.units), this.resolver).mapErr(
      (e) => e.prefixIssues(...toPath(path)),
    )
    this.results.push(r)
    return r.unwrapOr(undefined as unknown as Quantity)
  }

  /** `source` if given, else `prev` (a required parameter: always given on add). */
  val(
    path: string,
    kind: FieldKind,
    source: string | undefined,
    prev: Quantity | undefined,
  ): Quantity {
    return source !== undefined ? this.q(path, kind, source) : prev!
  }

  /** `val` of a parameter an add may leave out only where another one gives it. */
  required(
    path: string,
    kind: FieldKind,
    source: string | undefined,
    prev: Quantity | undefined,
  ): Quantity {
    if (source === undefined && prev === undefined) this.refuse(path, 'required', 'is required')
    return this.val(path, kind, source, prev)
  }

  /** `source` if given, else `prev`, else the design.md default. */
  pick(
    path: string,
    kind: FieldKind,
    source: string | undefined,
    prev: Quantity | undefined,
    def: keyof typeof DEFAULTS,
  ): Quantity {
    if (source !== undefined) return this.q(path, kind, source)
    return prev ?? this.q(path, kind, DEFAULTS[def][this.units])
  }

  /**
   * The shape from its args; `center` gives the point `anchor` names. `prev` (an update) keeps
   * a Round rectangle Round (DF120).
   */
  shape(a: ShapeArgs, anchor: Anchor, prev?: Shape): Shape {
    const center = [
      this.q('shape.center.0', 'length', a.center[0]),
      this.q('shape.center.1', 'length', a.center[1]),
    ] as const
    if (a.kind === 'circle')
      return {
        kind: 'circle',
        center,
        anchor,
        diameter: this.q('shape.diameter', 'length', a.diameter),
      }
    const rotation: Option<Quantity> =
      a.rotation === undefined ? None : Some(this.q('shape.rotation', 'angle', a.rotation))
    if (a.kind === 'named') {
      const known = new Set((this.env.dto.shapes ?? []).map((s) => s.id))
      // the same shape twice is drawn once
      const more = [...new Set(a.moreShapeIds)].filter((id) => id !== a.shapeId)
      for (const id of [a.shapeId, ...more])
        if (!known.has(id))
          this.results.push(
            fail('input.malformed', `shape ${id} does not exist in the part`, {
              issues: [
                {
                  path: id === a.shapeId ? ['shape', 'shapeId'] : ['shape', 'moreShapeIds'],
                  rule: 'unknownShape',
                  message: "no such shape; design_shape_list lists the part's shapes",
                },
              ],
            }),
          )
      return {
        kind: 'named',
        center,
        anchor,
        shapeId: a.shapeId,
        ...(more.length === 0 ? {} : { moreShapeIds: more }),
        rotation,
        mirror: a.mirror === true,
        // 1 is not stored, so an unscaled record stays byte-identical
        ...(a.scale === undefined || a.scale === 1 ? {} : { scale: this.scale(a.scale) }),
      }
    }
    const length = this.q('shape.length', 'length', a.length)
    const width = this.q('shape.width', 'length', a.width)
    const before: RoundPrev | undefined =
      prev?.kind === 'rectangle'
        ? {
            length: prev.length,
            width: prev.width,
            cornerRadius: prev.cornerRadius,
            round: prev.round === true,
          }
        : undefined
    // a shape arg without a radius takes the default, as before Round; only Round follows prev
    const corner = this.roundCorner(
      'shape.cornerRadius',
      { length, width },
      a.cornerRadius,
      a.round,
      a.cornerRadius === undefined && before?.round !== true ? undefined : before,
      () => this.q('shape.cornerRadius', 'length', DEFAULTS.cornerRadius[this.units]),
    )
    return { kind: 'rectangle', center, anchor, length, width, ...corner, rotation }
  }

  /**
   * A Line's `paths[i]`: a named shape placed by its centre (engraved-patterns.md E1), or (DF147
   * SL2) an inline segment or three-point arc in the face frame.
   */
  linePath(a: z.output<typeof LinePathArg>, i: number): LinePath {
    const pt = (key: string, p: readonly [string, string]): Point => [
      this.q(`paths.${i}.${key}.0`, 'length', p[0]),
      this.q(`paths.${i}.${key}.1`, 'length', p[1]),
    ]
    if ('segment' in a)
      return {
        kind: 'segment',
        start: pt('segment.start', a.segment.start),
        end: pt('segment.end', a.segment.end),
      }
    if ('arc' in a)
      return {
        kind: 'arc',
        start: pt('arc.start', a.arc.start),
        through: pt('arc.through', a.arc.through),
        end: pt('arc.end', a.arc.end),
      }
    if (!(this.env.dto.shapes ?? []).some((s) => s.id === a.shapeId))
      this.results.push(
        fail('input.malformed', `shape ${a.shapeId} does not exist in the part`, {
          issues: [
            {
              path: ['paths', i, 'shapeId'],
              rule: 'unknownShape',
              message: "no such shape; design_shape_list lists the part's shapes",
            },
          ],
        }),
      )
    return {
      kind: 'named',
      center: [
        this.q(`paths.${i}.center.0`, 'length', a.center[0]),
        this.q(`paths.${i}.center.1`, 'length', a.center[1]),
      ],
      anchor: CENTRE_ANCHOR,
      shapeId: a.shapeId,
      rotation:
        a.rotation === undefined ? None : Some(this.q(`paths.${i}.rotation`, 'angle', a.rotation)),
      mirror: a.mirror === true,
      ...(a.scale === undefined ? {} : { scale: a.scale }),
    }
  }

  /**
   * A named placement's `scale` (D2): 0 < scale ≤ 1000, as a Line path's (`model.invariant` at
   * `shape.scale`, rules `positive` and `max`; the value is kept, the command fails).
   */
  private scale(k: number): number {
    if (!(k > 0)) this.issue('shape.scale', 'positive', 'must be greater than 0')
    else if (k > SCALE_MAX) this.issue('shape.scale', 'max', `must be ${SCALE_MAX} or less`)
    return k
  }

  /**
   * Kept tab positions when the placement's `scale` changes (D2): distances along the loop scale
   * with it, so the tabs stay where they were on the shape (design-llm-first.md § Placement scale).
   */
  rescaledTabs(
    positions: Option<readonly Quantity[]>,
    prev: Shape | undefined,
    shape: Shape,
  ): Option<readonly Quantity[]> {
    const k = (s: Shape | undefined) => (s?.kind === 'named' ? (s.scale ?? 1) : 1)
    const ratio = k(shape) / k(prev)
    if (positions.isNone() || prev === undefined || ratio === 1) return positions
    return Some(
      positions.unwrap().map((p, i) => {
        const mm = p.canonical * ratio
        const source =
          this.units === 'inch' ? `${+(mm / 25.4).toFixed(5)}"` : `${+mm.toFixed(4)} mm`
        return this.q(`tabs.positions.${i}`, 'length', source)
      }),
    )
  }

  /** `source` if given (null: None), else `prev`, else None. */
  opt(
    path: string,
    kind: FieldKind,
    source: string | null | undefined,
    prev: Option<Quantity> | undefined,
  ): Option<Quantity> {
    if (source === null) return None
    if (source !== undefined) return Some(this.q(path, kind, source))
    return prev ?? None
  }

  /** The placed box of a general shape as exact extents (re-anchoring, anchor.ts). */
  private extents(shape: Shape): AppResult<Extents | undefined> {
    if (!isGeneralShape(shape)) return Ok(undefined)
    const where = 'placedShape'
    return requirePort(this.env.port, where).andThen((port) =>
      this.shapesFor(shape)
        .andThen((shapes) => placeShape(port, shape, shapes))
        .map((p) => exactExtents(p.size)),
    )
  }

  /**
   * The named shape `shape` places, loaded with the shapes it refers to (an offset item's source,
   * a pattern's cell: without them it does not resolve); absent for other kinds.
   */
  private shapesFor(shape: Shape): AppResult<Part['shapes']> {
    if (shape.kind !== 'named') return Ok(undefined)
    const byId = new Map(this.env.dto.shapes?.map((s) => [s.id, s]))
    const out = new Map<string, NamedShape>()
    for (const id of namedIds(shape)) {
      const dto = byId.get(id)
      if (dto === undefined)
        return fail('input.malformed', `shape ${id} does not exist in the part`, {
          issues: [
            {
              path: ['shape', 'shapeId'],
              rule: 'unknownShape',
              message: "no such shape; design_shape_list lists the part's shapes",
            },
          ],
        })
      const n = namedShapeFromDTO(dto)
      if (n.isErr()) return n
      out.set(id, n.unwrap())
    }
    return patternCells(out, this.env.dto).map(() => out)
  }

  /**
   * The shape of an operation: on add (no `prev`) `center` gives `anchor` (default centre); on
   * update a new shape keeps the previous anchor, then a given `anchor` re-anchors it without
   * moving the feature (design-v0.2.md#placement-anchors).
   */
  placedShape(
    a: ShapeArgs | MarkShapeArgs | undefined,
    anchor: Anchor | undefined,
    prev: Shape | undefined,
  ): Shape {
    const shape =
      a === undefined
        ? prev!
        : hasCentre(a)
          ? this.shape(a, prev?.anchor ?? anchor ?? CENTRE_ANCHOR, prev)
          : this.keptInPlace(a, prev)
    if (prev === undefined) return shape
    if (anchor === undefined) return shape
    // a shape arg that failed to parse has holes: its own errors are reported instead
    if (this.results.some((r) => r.isErr())) return shape
    const r = this.extents(shape).andThen((extents) => reanchor(shape, anchor, extents))
    this.results.push(r)
    return r.unwrapOr(shape)
  }

  /**
   * DF1364: a mark's shapes changed without a `center`: the box they share may change, the shapes
   * that stay do not move. A coordinate that is a formula keeps its value.
   * Doc: docs/modes/design-mark.md#several-shapes-df1364
   */
  private keptInPlace(a: MarkShapeArgs, prev: Shape | undefined): Shape {
    if (prev?.kind !== 'named') {
      this.results.push(
        fail('input.malformed', 'the shape needs a center', {
          issues: [
            {
              path: ['shape', 'center'],
              rule: 'required',
              message: 'may be left out only when a mark that has named shapes changes them',
            },
          ],
        }),
      )
      return prev as Shape
    }
    const center: [string, string] = [prev.center[0].source, prev.center[1].source]
    const next = this.shape({ ...a, center } as ShapeArgs, prev.anchor, prev)
    // its own errors are reported instead
    if (this.results.some((r) => r.isErr())) return next
    const at = (shape: Shape) =>
      requirePort(this.env.port, 'placedShape').andThen((port) =>
        this.shapesFor(shape).andThen((shapes) => anchorInShape(port, shape, shapes)),
      )
    const moved = at(prev).andThen((from) =>
      at(next).andThen((to) =>
        collect(
          ([0, 1] as const).map((i) => {
            const um = Math.round((to[i] - from[i]) * 1000)
            const c = next.center[i]
            return um === 0 || isExpression(c)
              ? Ok(c)
              : Rational.create(BigInt(um), 1000n).andThen((d) => shiftLiteral(c, d))
          }),
        ),
      ),
    )
    this.results.push(moved)
    return moved.mapOr(next, ([u, v]) => ({ ...next, center: [u!, v!] }))
  }

  tolerance(a: ToleranceArgs | undefined, prev: GeneralTolerance): GeneralTolerance {
    const one = (kind: 'length' | 'angle', prevValue: Option<Quantity>): Option<Quantity> => {
      const src = a?.[kind]
      if (src === undefined) return prevValue
      if (src === null) return None
      const path = ['generalTolerance', kind]
      const r = Quantity.parse(src, fieldContext(kind, this.units))
        .mapErr((e) => e.prefixIssues(...path))
        .andThen((v) =>
          v.exact.compare(Rational.ZERO) >= 0 && v.tolerance.isNone()
            ? Ok(v)
            : fail('model.invariant', 'general tolerance must be a deviation ≥ 0', {
                issues: [
                  { path, rule: 'nonNegative', message: 'must be a ± deviation ≥ 0, e.g. 0.1 mm' },
                ],
              }),
        )
      this.results.push(r)
      return r.isOk() ? Some(r.unwrap()) : None
    }
    return { length: one('length', prev.length), angle: one('angle', prev.angle) }
  }

  /**
   * A value that is missing or not allowed with the other args (`model.invariant` at `path`,
   * e.g. rule `required`); like a failed parse, the returned value is unusable and `done()` fails.
   */
  issue(path: string, rule: string, message: string): Quantity {
    this.results.push(
      fail('model.invariant', `${path} ${message}`, {
        issues: [{ path: toPath(path), rule, message }],
      }),
    )
    return undefined as unknown as Quantity
  }

  /** An arg rule the schema does not say (`input.malformed` at `path`, e.g. `oneOf`). */
  refuse(path: string, rule: string, message: string): void {
    this.results.push(
      fail('input.malformed', message, { issues: [{ path: toPath(path), rule, message }] }),
    )
  }

  done(): AppResult<void> {
    return collect(this.results).map(() => undefined)
  }
}

// ── warnings ──────────────────────────────────────────────────────────────────────────────

/** EBQ4: edge break targets a removal dropped (output only; the UI's toast). */
export const DroppedSchema = z
  .array(z.object({ featureId: z.string(), edgeOf: z.string(), message: z.string() }))
  .describe("Edge break targets dropped with the removed operations (their edges' chamfers go)")

export const Warnings = z
  .array(DfmWarningSchema)
  .describe('DFM parameter and tool warnings of the part after the command; they never block')

/**
 * `value` plus the part's warnings against the current tool library. Without a library service
 * only the geometric rules run, so an edit never fails because of the checks; a mapper error is
 * a bug (`internal.unexpected`).
 */
export function withWarnings<R extends object>(
  value: R,
  loaded: LoadedPart,
  operations: readonly Operation[],
  ctx: CommandContext,
  where: string,
  /** The part's features after the command (a feature command changed them). */
  features: readonly LoadedFeature[] = loaded.features,
) {
  const library = ctx.services.library
  const tools = library === undefined ? [] : libraryTools(library)
  return (
    shapesOf(operations, loaded.dto)
      .andThen((shapes) =>
        partWarnings(
          { ...loaded.part, operations, ...(shapes.size === 0 ? {} : { shapes }) },
          loaded.stock,
          loaded.units,
          tools,
          loaded.snapshots,
          ctx.services.region2d,
          features,
          loaded.dto.shapes,
          loaded.neighbours,
        ),
      )
      // DF106: a disabled item has no warnings (the dto is the draft's, after the command)
      .map((warnings) => ({
        ...value,
        warnings: dropDisabledWarnings(warnings, baseOf(loaded.dto)),
      }))
      .mapErr((e) => e.withContext(where))
  )
}

/**
 * `placed` (hardening A3) added to an operation add/update result: where operation `id` landed
 * after the edit (docs/architecture/llm-api.md#a3-frames-in-the-primer-placed-bounds).
 */
function withPlaced<R extends object>(
  result: AppResult<R>,
  loaded: LoadedPart,
  operations: readonly Operation[],
  id: string,
  port: Region2dPort | undefined,
): AppResult<R> {
  return result.map((value) => {
    const shapes = shapesOf(operations, loaded.dto)
    if (shapes.isErr()) return value
    const part = {
      ...loaded.part,
      operations,
      ...(shapes.unwrap().size === 0 ? {} : { shapes: shapes.unwrap() }),
    }
    const placed = placedOperation(part, loaded.stock, id, port)
    return placed === undefined ? value : { ...value, placed }
  })
}

// ── part editing ──────────────────────────────────────────────────────────────────────────

export const NO_TOLERANCE: GeneralTolerance = { length: None, angle: None }

export function load(
  draft: Draft<ProjectDoc>,
  partId: string,
  where: string,
): AppResult<LoadedPart> {
  return loadPart(draft as ProjectDoc, partId, where)
}

export function invalid(issues: Issue[], where: string): AppResult<never> {
  return fail('model.invariant', issueSummary(issues), { issues, where })
}

/**
 * Whole-part check after an edit of `edited`: its constraints, references of all operations,
 * recalculation of its dependants (`recalc`), constraints of the others. Named shapes are loaded
 * from `env` and placed for their checks (validate.ts `ShapeFacts`). Issues other operations
 * already had in `before` (the operations before the edit) don't refuse it (known-issues.ts).
 */
export function settle(
  edit: readonly Operation[],
  stock: Stock,
  edited: string | undefined,
  recalc: boolean,
  where: string,
  env: ShapeEnv = { dto: {}, variables: VariableTable.EMPTY },
  before?: readonly Operation[],
): AppResult<readonly Operation[]> {
  // edge breaks follow the edit first, so a target turned ineligible is no refusal (EB1)
  const followed = followEdgeBreaks(edit, env.features ?? [], env.dto.shapes ?? [], stock, env.port)
  if (followed.isErr()) return Err(followed.unwrapErr().withContext(where))
  const ops = followed.unwrap()
  const loadedShapes = shapesOf(ops, env.dto)
  if (loadedShapes.isErr()) return Err(loadedShapes.unwrapErr().withContext(where))
  const shapes = loadedShapes.unwrap()
  const facts = shapeFacts(ops, shapes, env.port)
  if (facts.isErr()) return Err(facts.unwrapErr().withContext(where))
  // SM-10b: the part's user planes are face targets
  const loadedPlanes = planesFromDTO(env.dto.planes)
  if (loadedPlanes.isErr()) return Err(loadedPlanes.unwrapErr().withContext(where))
  const planes = loadedPlanes.unwrap()
  if (edited !== undefined) {
    const own = operationIssues(
      ops,
      ops.findIndex((o) => o.id === edited),
      stock,
      SurfaceTable.build(ops, stock, shapes, planes),
      facts.unwrap(),
    )
    if (own.length > 0) return invalid(own, where)
  }
  const refs = checkReferences(ops, stock, planes)
  if (refs.isErr()) return Err(refs.unwrapErr().withContext(where))
  const next =
    recalc && edited !== undefined
      ? recalculate(ops, stock, edited, env.variables, planes)
      : Ok([...ops])
  if (next.isErr()) return Err(next.unwrapErr().withContext(where))
  const checked = checkOperations(next.unwrap(), stock, edited, facts.unwrap(), shapes, planes)
  return withoutKnown(checked, () => (before ? knownIssues(before, stock, env) : []))
    .map(() => next.unwrap())
    .mapErr((e) => e.withContext(where))
}

/** Writes operations whose DTO changed (and appended ones) to the draft. */
export function writeOperations(
  draft: Draft<ProjectDoc>,
  partId: string,
  ops: readonly Operation[],
) {
  const list = draft.parts[partId]!.operations
  writeOperationList(list, ops)
  // a removed operation shortens the list
  if (list.length > ops.length) list.splice(ops.length)
}

/**
 * Writes operations whose DTO changed (and appended ones) to a DTO list (a draft's part or a
 * plan's design snapshot); the list must not be longer than `ops`.
 */
export function writeOperationList(list: OperationDTO[], ops: readonly Operation[]): void {
  // an operation loaded from the record it would write back is unchanged (P5: no conversion and
  // comparison for every operation of the part)
  const records = baseOf(list)
  ops.forEach((op, i) => {
    if (i < records.length && recordOf(op) === records[i]) return
    const dto = operationToDTO(op)
    if (i >= list.length) list.push(dto)
    else if (!deepEqual(list[i], dto)) list[i] = dto
  })
}

/** Writes the records of the features in `changed` (recalculated, feature-sync.ts). */
export function writeFeatures(
  draft: Draft<ProjectDoc>,
  partId: string,
  features: readonly LoadedFeature[],
  changed: readonly string[],
): void {
  const records = draft.parts[partId]!.features
  if (records === undefined) return
  for (const id of changed) {
    const l = features.find((f) => f.feature.id === id)
    const i = records.findIndex((f) => f.id === id)
    if (l !== undefined && i >= 0) records[i] = l.spec.toDTO(l.feature)
  }
}

/** A centre in the part's top face frame, and the way from there to the stock's (mm). */
export interface FaceCentre {
  readonly stock: Stock
  readonly center: readonly [number, number]
  readonly shift: readonly [number, number]
}

/**
 * design.md: the last top facing's floor, else `stock.top`: a whole-face facing's, or (hardening
 * DF154) a region facing's whose region holds the feature's centre `at` (top face frame, mm). A
 * region's floor is never the default of a feature placed elsewhere (DF145).
 */
export function defaultOn(ops: readonly Operation[], at?: FaceCentre): string {
  const facing = ops.findLast(
    (o) =>
      o.kind === 'facing' &&
      o.on === STOCK_TOP &&
      (o.region === undefined || (at !== undefined && regionHolds(o.region, at))),
  )
  return facing === undefined ? STOCK_TOP : `${facing.id}.floor`
}

/** Whether a facing region holds a point of the top face (a general shape: never, decided DF154). */
function regionHolds(
  region: NonNullable<Extract<Operation, { kind: 'facing' }>['region']>,
  at: FaceCentre,
): boolean {
  const [u, v] = at.center
  if (!Number.isFinite(u) || !Number.isFinite(v)) return false
  if (region.kind === 'band') {
    const w = region.width.canonical
    const L = at.stock.length.canonical
    const W = at.stock.width.canonical
    // a band lies along the stock's edge, a shape in the part (DF1594)
    const [x, y] = [u + at.shift[0], v + at.shift[1]]
    switch (region.edge) {
      case 'front':
        return y < w
      case 'back':
        return y > W - w
      case 'left':
        return x < w
      case 'right':
        return x > L - w
    }
  }
  const s = region.shape
  if ((s.kind !== 'rectangle' && s.kind !== 'circle') || shapeRotation(s) !== 0) return false
  const [cx, cy] = shapeCentre(s)
  if (s.kind === 'circle') return Math.hypot(u - cx, v - cy) < s.diameter.canonical / 2
  return Math.abs(u - cx) < s.length.canonical / 2 && Math.abs(v - cy) < s.width.canonical / 2
}

const frameOf = (frame: PartFrame | undefined) => (frame === undefined ? {} : { frame })

/** The `at` of `defaultOn` from a parsed centre (undefined when a coordinate did not parse). */
export function centreAt(
  stock: Stock | undefined,
  center: readonly [Quantity | undefined, Quantity | undefined] | undefined,
  frame: PartFrame | undefined,
): FaceCentre | undefined {
  const u = center?.[0]?.canonical
  const v = center?.[1]?.canonical
  return stock === undefined || u === undefined || v === undefined
    ? undefined
    : { stock, center: [u, v], shift: partFaceShift({ part: frameOf(frame), stock }, '+z') }
}

export function findOperation(
  part: Part,
  operationId: string,
  kind: OperationKind | undefined,
  where: string,
): AppResult<number> {
  const index = part.operations.findIndex((o) => o.id === operationId)
  const issue = (rule: string, message: string) =>
    fail('input.malformed', `${operationId}: ${message}`, {
      issues: [{ path: ['operationId'], rule, message }],
      where,
    })
  if (index < 0) return issue('unknownOperation', 'no such operation in the part')
  if (kind !== undefined && part.operations[index]!.kind !== kind)
    return issue('operationKind', `is a ${part.operations[index]!.kind}, not a ${kind}`)
  return Ok(index)
}

/**
 * `design.featureOwned` when the operation at `index` is owned by a feature (A4, A5): its geometry,
 * order and life go through the feature.
 */
export function refuseOwned(
  loaded: LoadedPart,
  index: number,
  where: string,
  /** Also refuse an operation another feature nests (a Clones source, F5): its order and life go through that feature. */
  nested = false,
): AppResult<void> {
  const op = loaded.part.operations[index]!
  if (nested && op.owner.isNone()) {
    const outer = nestingFeature(loaded.part.operations, loaded.features, op.id)
    if (outer !== undefined)
      return fail(
        'design.featureOwned',
        `${op.id} is nested in ${outer.feature.name} (${outer.feature.id}); change that feature instead`,
        {
          issues: [
            {
              path: ['operationId'],
              rule: 'featureNested',
              message: `nested in ${outer.feature.name}`,
              params: { featureId: outer.feature.id },
            },
          ],
          data: { operationId: op.id, featureId: outer.feature.id },
          where,
        },
      )
  }
  if (op.owner.isNone()) return Ok(undefined)
  const owner = op.owner.unwrap()
  const name = loaded.dto.features?.find((f) => f.id === owner.featureId)?.name ?? owner.featureId
  return featureOwnedError(op.id, owner, name, where)
}

/** The operation is owned by a read-only kind (Clones instances): not even name or tool edits. */
export function readOnlyOwned(loaded: LoadedPart, operationId: string): boolean {
  const op = loaded.part.operations.find((o) => o.id === operationId)
  if (op === undefined || op.owner.isNone()) return false
  const featureId = op.owner.unwrap().featureId
  return loaded.features.find((l) => l.feature.id === featureId)?.spec.readOnly === true
}

/** Args an owned operation still takes on `design.<kind>.update` (A4: kept per operation). */
const OWNED_EDITABLE: ReadonlySet<string> = new Set([
  'partId',
  'operationId',
  'name',
  'generalTolerance',
])

/** What a spot's sizes need of its V-bit: the included angle (°) and the flat tip's Ø (mm). */
interface VBit {
  readonly angle: number
  readonly tip: number
}

/**
 * DF1294: the operation's own V-bit, else the library's of the angle nearest `angle` (default 90°;
 * the widest of them), else a pointed one of that angle.
 */
function vBitFor(
  tool: Option<DesignTool>,
  snapshots: ProjectDoc['snapshots'] | undefined,
  library: CommandContext['services']['library'],
): BuildContext['vBit'] {
  return (angle = SPOT_ANGLE) => {
    const own = tool.andThen((t) => resolveDesignTool(t, snapshots ?? {}))
    const tools = own.mapOr(false, (t) => t.type === 'chamferMill')
      ? [own.unwrap()]
      : (library?.list('tool').items ?? [])
          .flatMap((i) => (i.values instanceof Tool ? [dfmTool(i.values)] : []))
          .filter((t) => t.type === 'chamferMill' && t.angle !== undefined)
          .sort(
            (a, b) =>
              Math.abs(a.angle! - angle) - Math.abs(b.angle! - angle) || b.diameter - a.diameter,
          )
    const t = tools[0]
    return t === undefined
      ? { angle, tip: 0 }
      : { angle: t.angle ?? angle, tip: t.tipDiameter ?? 0 }
  }
}

interface BuildContext {
  readonly f: Fields
  readonly id: string
  readonly name: string
  readonly ops: readonly Operation[]
  /** The part's stock (on add: the default `on` under a centre, DF154). */
  readonly stock?: Stock
  /** The part's frame in it. */
  readonly frame?: PartFrame
  /** The document's snapshots (DF155: a Line's design cutter for a one-sided chamfer's `on`). */
  readonly snapshots?: ProjectDoc['snapshots']
  /** DF1294: the V-bit a spot follows, `vBitFor`. */
  readonly vBit: (angle?: number) => VBit
}

/** One operation kind: its parameter args and how args (plus the previous version) build it. */
interface KindSpec<P extends z.ZodRawShape, O extends Operation> {
  readonly kind: O['kind']
  readonly params: P
  /** Parameters required on add (all are optional on update). */
  readonly required: readonly (keyof P & string)[]
  /** Sketches of args in `design.<kind>.update`'s listing ("As design.<kind>.add …"). */
  readonly updateListed?: ListedArgs
  /** Sketches of args in `design.<kind>.add`'s listing (DF145: the facing's region). */
  readonly addListed?: ListedArgs
  /**
   * `design.<kind>.add` and `.update` left out of tools/list (still tools, `CommandMeta.listed`):
   * EB1, the chamfer's, replaced by `design.edgeBreak.add` / `.update`.
   */
  readonly unlisted?: true
  /** The tool field is not a parameter: add and update set it (design-v0.2.md § Operation tool). */
  build(
    args: Partial<z.output<z.ZodObject<P>>>,
    prev: O | undefined,
    c: BuildContext,
  ): Omit<O, 'tool' | 'toolLocked' | 'owner'>
}

type Args<P extends z.ZodRawShape> = Partial<z.output<z.ZodObject<P>>>

const facingSpec: KindSpec<typeof facingParams, Extract<Operation, { kind: 'facing' }>> = {
  kind: 'facing',
  params: facingParams,
  required: [],
  // the full schema repeats the pocket's shape (≈ 2.7 K of tools/list): sketched instead
  addListed: {
    region: z
      .looseObject({})
      .nullable()
      .describe(
        'As design.pocket.add shape, as {shape,anchor}; or {band:{edge:front|back|left|right,width}}: width from that stock edge; absent/null = whole face',
      ),
  },
  updateListed: { region: listedAs('object', 'design.facing.add region') },
  build: (a, prev, { f, id, name }) => {
    const region = facingRegion(f, a.region, prev?.region)
    return {
      kind: 'facing',
      id,
      name,
      generalTolerance: prev?.generalTolerance ?? NO_TOLERANCE,
      on: a.on ?? prev?.on ?? STOCK_TOP,
      depth: f.pick('depth', 'length', a.depth, prev?.depth, 'facingDepth'),
      ...(region === undefined ? {} : { region }),
      ...slopeOf(a.slope, prev?.slope),
    }
  },
}

/**
 * DF145: a facing's region from its arg (null: the whole face; absent: `prev`). A shape keeps the
 * pocket's arg paths (`shape.*`; a facing has no other shape), re-anchored as a pocket's.
 */
function facingRegion(
  f: Fields,
  a: z.output<typeof FacingRegionArg> | null | undefined,
  prev: FacingRegion | undefined,
): FacingRegion | undefined {
  if (a === null) return undefined
  if (a === undefined) return prev
  if ('band' in a)
    return {
      kind: 'band',
      edge: a.band.edge,
      width: f.q('region.band.width', 'length', a.band.width),
    }
  const before = prev?.kind === 'shape' ? prev.shape : undefined
  return { kind: 'shape', shape: f.placedShape(a.shape, a.anchor, before) }
}

/** The update tools' `anchor` in tools/list: listed in full on the add tools. */
const ANCHOR_LISTED = listedAs('object', 'design.pocket.add anchor')

const pocketSpec: KindSpec<typeof pocketParams, Extract<Operation, { kind: 'pocket' }>> = {
  kind: 'pocket',
  params: pocketParams,
  required: ['shape', 'depth'],
  addListed: { reliefs: RELIEFS_LISTED.add },
  updateListed: {
    shape: listedAs('object', 'design.pocket.add shape'),
    anchor: ANCHOR_LISTED,
    reliefs: RELIEFS_LISTED.other,
  },
  build: (a, prev, { f, id, name, ops }) => {
    return {
      kind: 'pocket',
      id,
      name,
      generalTolerance: prev?.generalTolerance ?? NO_TOLERANCE,
      on: a.on ?? prev?.on ?? defaultOn(ops),
      shape: f.placedShape(a.shape, a.anchor, prev?.shape),
      depth: f.val('depth', 'length', a.depth, prev?.depth),
      floorRadius: f.pick('floorRadius', 'length', a.floorRadius, prev?.floorRadius, 'floorRadius'),
      // DF116: through (P4's through pocket, settable on any pocket)
      ...((a.through ?? prev?.through) === true ? { through: true } : {}),
      ...slopeOf(a.slope, prev?.slope),
      // DF1194: a detached piece's mirrored slope stays so until another one is chosen
      ...(a.slope === undefined && prev?.slopeFlip !== undefined
        ? { slopeFlip: prev.slopeFlip }
        : {}),
      ...reliefsOfArg(a.reliefs, prev?.reliefs, f),
    }
  },
}

const drillingSpec: KindSpec<typeof drillingParams, Extract<Operation, { kind: 'drilling' }>> = {
  kind: 'drilling',
  params: drillingParams,
  required: ['center'],
  build: (a, prev, { f, id, name, ops, stock, frame, vBit }) => {
    const bottom = a.bottom ?? prev?.bottom ?? 'through'
    const spot = bottom === 'spot'
    // a bottom that does not use depth / pointAngle drops them; drillPoint defaults to 118°
    const depth: Option<Quantity> =
      a.depth !== undefined
        ? spot
          ? None
          : Some(f.q('depth', 'length', a.depth))
        : bottom === 'through' || spot
          ? None
          : (prev?.depth ?? None)
    const pointAngle: Option<Quantity> =
      a.pointAngle !== undefined
        ? Some(f.q('pointAngle', 'angle', a.pointAngle))
        : spot
          ? prev?.bottom === 'spot'
            ? prev.pointAngle
            : Some(f.q('pointAngle', 'angle', `${vBit().angle}°`))
          : bottom !== 'drillPoint'
            ? None
            : prev !== undefined && prev.bottom === 'drillPoint' && prev.pointAngle.isSome()
              ? prev.pointAngle
              : Some(f.q('pointAngle', 'angle', DEFAULTS.pointAngle[f.units]))
    const center: Point =
      a.center !== undefined
        ? [f.q('center.0', 'length', a.center[0]), f.q('center.1', 'length', a.center[1])]
        : prev!.center
    return {
      kind: 'drilling',
      id,
      name,
      generalTolerance: prev?.generalTolerance ?? NO_TOLERANCE,
      // DF154: on a region facing's floor when it lies under the hole
      on: a.on ?? prev?.on ?? defaultOn(ops, centreAt(stock, center, frame)),
      center,
      diameter: spot
        ? spotSize(a, prev?.diameter, f, pointAngle, vBit)
        : f.required('diameter', 'length', a.diameter, prev?.diameter),
      bottom,
      depth,
      pointAngle,
    }
  },
}

/**
 * DF1294: a spot's diameter at the surface: as given, or from the `depth` its tip goes to, which is
 * converted once with the operation's V-bit. Doc: docs/modes/design.md#spot-df1294
 */
function spotSize(
  a: { readonly diameter?: string | undefined; readonly depth?: string | undefined },
  prev: Quantity | undefined,
  f: Fields,
  pointAngle: Option<Quantity>,
  vBit: BuildContext['vBit'],
): Quantity {
  if (a.depth === undefined) return f.required('diameter', 'length', a.diameter, prev)
  const refuse = (rule: string, message: string) => {
    f.refuse('depth', rule, message)
    return prev as Quantity
  }
  if (a.diameter !== undefined) return refuse('oneOf', 'give the diameter or the depth, not both')
  if (Quantity.parse(a.depth, fieldContext('length', f.units)).isErr()) {
    // an expression that does not parse at all says so itself
    f.q('depth', 'length', a.depth)
    return refuse('spotDepthFormula', 'write the formula in the diameter: a spot stores that one')
  }
  const depth = f.q('depth', 'length', a.depth)
  // an angle that did not parse is reported instead
  if (pointAngle.mapOr(true, (q) => q === undefined)) return prev as Quantity
  if (!(depth.canonical > 0)) return refuse('positive', 'must be > 0')
  const angle = pointAngle.unwrap().canonical
  const d = spotDiameter(depth.canonical, angle, vBit(angle).tip)
  return f.q(
    'diameter',
    'length',
    f.units === 'inch' ? `${+(d / 25.4).toFixed(5)}"` : `${+d.toFixed(4)} mm`,
  )
}

/** A profile's onion skin from its arg (null: tabs again; absent: `prev`). */
function skinOf(
  a: z.output<typeof SkinArg> | null | undefined,
  prev: ProfileSkin | undefined,
  f: Fields,
): { skin?: ProfileSkin } {
  if (a === null || (a === undefined && prev === undefined)) return {}
  return {
    skin: {
      thickness: f.pick('skin.thickness', 'length', a?.thickness, prev?.thickness, 'skinThickness'),
      pass: a?.pass ?? prev?.pass ?? true,
      pause: a?.pause ?? prev?.pause ?? true,
    },
  }
}

/** A default tab thickness (mm) as a field reads it: 1.3 mm, 5/128". */
const tabSource = (mm: number, units: UnitSystem): string => {
  const n = (mm / 25.4) * 128
  return units === 'inch' && Math.abs(n - Math.round(n)) < 1e-6
    ? `${Math.round(n)}/128"`
    : `${mm} mm`
}

/** A tab thickness as given, else the previous one, else the default its stock allows (UXD-02). */
function tabThickness(
  f: Fields,
  given: string | undefined,
  prev: Quantity | undefined,
  on: string,
  ops: readonly Operation[],
  stock: Stock | undefined,
): Quantity {
  if (given === undefined && prev === undefined && stock !== undefined) {
    const table = SurfaceTable.build(ops, stock)
    const face = table.before(ops.length).find((e) => e.id === on)
    if (face !== undefined) {
      const mm = defaultTabThickness(f.units, table.extentOf(face).toNumber())
      const source = mm * 16 === 25.4 || mm === 2 ? undefined : tabSource(mm, f.units)
      return f.pick('tabs.thickness', 'length', source, undefined, 'tabThickness')
    }
  }
  return f.pick('tabs.thickness', 'length', given, prev, 'tabThickness')
}

const profileSpec: KindSpec<typeof profileParams, Extract<Operation, { kind: 'profile' }>> = {
  kind: 'profile',
  params: profileParams,
  required: ['shape'],
  // the same shape union as the pocket's (≈ 0.8 K of tools/list): sketched
  addListed: {
    shape: listedAs('object', 'design.pocket.add shape'),
    reliefs: RELIEFS_LISTED.other,
  },
  updateListed: {
    shape: listedAs('object', 'design.pocket.add shape'),
    anchor: ANCHOR_LISTED,
    reliefs: RELIEFS_LISTED.other,
  },
  build: (a, prev, { f, id, name, ops, stock }) => {
    const shape = f.placedShape(a.shape, a.anchor, prev?.shape)
    const side = a.side ?? prev?.side ?? 'outside'
    const on = a.on ?? prev?.on ?? STOCK_TOP
    // DF407: a new profile on a user plane cuts no tabs (a through one holds none there,
    // stock-model.md#features-on-a-plane-df405df408)
    const noTabs = prev === undefined && a.tabs?.count === undefined && PLANE_ID_PATTERN.test(on)
    return {
      kind: 'profile',
      id,
      name,
      generalTolerance: prev?.generalTolerance ?? NO_TOLERANCE,
      on,
      shape,
      side,
      slotWidth: f.pick('slotWidth', 'length', a.slotWidth, prev?.slotWidth, 'slotWidth'),
      depth: f.opt('depth', 'length', a.depth, prev?.depth),
      tabs: {
        count: noTabs
          ? f.q('tabs.count', 'scalar', '0')
          : f.pick('tabs.count', 'scalar', a.tabs?.count, prev?.tabs.count, 'tabCount'),
        width: f.pick('tabs.width', 'length', a.tabs?.width, prev?.tabs.width, 'tabWidth'),
        thickness: tabThickness(f, a.tabs?.thickness, prev?.tabs.thickness, on, ops, stock),
        positions:
          a.tabs?.positions === undefined
            ? f.rescaledTabs(prev?.tabs.positions ?? None, prev?.shape, shape)
            : a.tabs.positions === null
              ? None
              : Some(a.tabs.positions.map((p, i) => f.q(`tabs.positions.${i}`, 'length', p))),
      },
      ...skinOf(a.skin, prev?.skin, f),
      ...reliefsOfArg(a.reliefs, prev?.reliefs, f),
    }
  },
}

/**
 * v0.4 chamfer (design-v0.4.md § Chamfer operation): `on` is not an argument, it is the edge's
 * face. Sized by its width at the face (D45; default 0.5 mm, 1/64" in inch projects), or by its
 * depth instead, turned into the width through the angle; a new edge keeps the width.
 */
const chamferSpec: KindSpec<typeof chamferParams, Extract<Operation, { kind: 'chamfer' }>> = {
  kind: 'chamfer',
  params: chamferParams,
  required: ['edgeOf'],
  // EB1: agents use edge breaks (design.edgeBreak.*); the plain tools stay callable, unlisted
  unlisted: true,
  build: (a, prev, { f, id, name, ops, stock, frame, snapshots }) => {
    const edgeOf = a.edgeOf ?? prev!.edgeOf
    const index = ops.findIndex((o) => o.id === id)
    const before = index < 0 ? ops : ops.slice(0, index)
    const edge = before.find((o) => o.id === edgeOf)
    const edgeSide: Option<'left' | 'right'> =
      a.edgeSide === undefined
        ? (prev?.edgeSide ?? None)
        : a.edgeSide === null
          ? None
          : Some(a.edgeSide)
    const angle = f.pick('angle', 'angle', a.angle, prev?.angle, 'chamferAngle')
    const width = (): Quantity => {
      if (a.width !== undefined && a.depth !== undefined)
        return f.issue('depth', 'notWithWidth', 'give width or depth, not both')
      if (a.depth !== undefined) {
        // a plan copy's update shares the profile's nullable `depth`: a chamfer always has one
        if (typeof a.depth !== 'string') return f.issue('depth', 'required', 'must be a length')
        const depth = f.q('depth', 'length', a.depth)
        if (depth === undefined || angle === undefined) return depth
        return chamferWidthOfDepth(depth, angle, f.units)
      }
      return f.pick('width', 'length', a.width, prev?.width, 'chamferWidth')
    }
    return {
      kind: 'chamfer',
      id,
      name,
      generalTolerance: prev?.generalTolerance ?? NO_TOLERANCE,
      on: chamferOnOf(a.on, edge, prev, ops, {
        side: edgeSide,
        before,
        ...(stock === undefined ? {} : { stock }),
        ...frameOf(frame),
        ...(snapshots === undefined ? {} : { snapshots }),
      }),
      edgeOf,
      width: width(),
      angle,
      // stepped only through the hole feature in v0.4 (F7): no arg, kept as it is
      stepdown: prev?.stepdown ?? None,
      sourceEdge: prev?.sourceEdge ?? None,
      // E4a: null = every loop again
      loops:
        a.loops === undefined
          ? (prev?.loops ?? None)
          : a.loops === null
            ? None
            : Some([...new Set(a.loops)].sort((x, y) => x - y)),
      cornerLift: a.cornerLift ?? prev?.cornerLift ?? false,
      // DF147 SL4: null = none
      edgeSide,
      // EB3b: a stock outline's sides come only from an edge break (its owned chamfer)
      sides: prev?.sides ?? None,
      sideCount: prev?.sideCount ?? None,
    }
  },
}

/**
 * A chamfer's `on`: the given face (a through profile's opposite stock face for its bottom edge,
 * edge-chamfers.md E4b; a one-sided chamfer's kept-side facing floor, DF155; anything else is
 * refused by rule `chamferOn`), else the edge's face, or its bottom face when the chamfer was a
 * bottom chamfer before the edit (a new edge keeps the side). DF155: a one-sided chamfer of a
 * straight top-face Line stands on the floor of a facing region that holds its kept side at the
 * wall (`keptSideFloor`); an edit that keeps the edge and the side keeps its `on`.
 */
function chamferOnOf(
  on: string | undefined,
  edge: Operation | undefined,
  prev: Extract<Operation, { kind: 'chamfer' }> | undefined,
  ops: readonly Operation[],
  kept: {
    readonly side: Option<'left' | 'right'>
    readonly before: readonly Operation[]
    readonly stock?: Stock
    readonly frame?: PartFrame
    readonly snapshots?: ProjectDoc['snapshots']
  },
): string {
  if (on !== undefined) return on
  if (edge === undefined) return prev?.on ?? STOCK_TOP
  const wasBottom =
    prev !== undefined &&
    isBottomChamfer(
      prev,
      ops.find((o) => o.id === prev.edgeOf),
      ops,
    )
  if (wasBottom) return bottomEdgeFace(edge, ops) ?? edge.on
  if (kept.side.isNone()) return edge.on
  const side = kept.side.unwrap()
  if (
    prev !== undefined &&
    prev.edgeOf === edge.id &&
    prev.edgeSide.isSome() &&
    prev.edgeSide.unwrap() === side
  )
    return prev.on
  return (
    (kept.stock === undefined
      ? undefined
      : keptSideFloor(edge, side, kept.before, { ...kept, stock: kept.stock }, kept.snapshots)) ??
    edge.on
  )
}

/**
 * DF155: the floor of the last top facing region that holds the kept side (`side`) of a straight
 * top-face Line at its wall: probed at the segment's middle, 1 mm past the wall (half the Line's
 * design cutter from its centreline); undefined for anything else (an arc, a named path, a Line on
 * another face, no such facing).
 * Doc: docs/modes/engraved-patterns.md#one-sided-chamfer-along-a-line
 */
export function keptSideFloor(
  edge: Operation,
  side: 'left' | 'right',
  before: readonly Operation[],
  { stock, frame }: { readonly stock: Stock; readonly frame?: PartFrame },
  snapshots?: ProjectDoc['snapshots'],
): string | undefined {
  if (edge.kind !== 'line' || edge.on !== STOCK_TOP || edge.paths.length !== 1) return undefined
  const p = edge.paths[0]!
  if (!isInlinePath(p) || p.kind !== 'segment') return undefined
  const a = [p.start[0].canonical, p.start[1].canonical]
  const b = [p.end[0].canonical, p.end[1].canonical]
  const len = Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!)
  if (!(len > 0)) return undefined
  const d = [(b[0]! - a[0]!) / len, (b[1]! - a[1]!) / len]
  // left of start → end: the direction turned counter-clockwise
  const n = side === 'left' ? [-d[1]!, d[0]!] : [d[1]!, -d[0]!]
  const reach = lineCutter(edge, snapshots, true).diameter / 2 + 1
  const center: [number, number] = [
    (a[0]! + b[0]!) / 2 + n[0]! * reach,
    (a[1]! + b[1]!) / 2 + n[1]! * reach,
  ]
  const shift = partFaceShift({ part: frameOf(frame), stock }, '+z')
  const facing = before.findLast(
    (o) =>
      o.kind === 'facing' &&
      o.on === STOCK_TOP &&
      o.region !== undefined &&
      regionHolds(o.region, { stock, center, shift }),
  )
  return facing === undefined ? undefined : `${facing.id}.floor`
}

/** Micrometres per mm: a width from a depth is kept to 1 µm (tan is irrational but at 90°). */
const MICRONS = 1_000_000

/** The width of a chamfer `depth` deep at `angle`: depth × tan(angle / 2), to 1 µm. */
export function chamferWidthOfDepth(depth: Quantity, angle: Quantity, units: UnitSystem): Quantity {
  const tan = Math.tan(((angle.canonical / 2) * Math.PI) / 180)
  const exact = Rational.create(
    BigInt(Math.round(depth.canonical * tan * MICRONS)),
    BigInt(MICRONS),
  ).unwrap()
  return derivedLength(exact, units).unwrap()
}

/**
 * The slot width (a source in the project units) a new profile `id` added without `slotWidth`
 * takes instead of the default (hardening DF51, design-v0.2.md § Tool choice fixes): with a given
 * tool, its Ø rounded up when it is a flat end mill wider than the slot; else the narrowest wider
 * library flat end mill that fits when no library tool fits the default (`defaultSlotWidth`).
 * None: keep the default (also when the part's geometry input does not build: the add reports it).
 */
function librarySlotWidth(
  doc: ProjectDoc,
  loaded: LoadedPart,
  ops: readonly Operation[],
  id: string,
  ctx: CommandContext,
): Option<string> {
  const index = ops.findIndex((o) => o.id === id)
  const op = ops[index]
  if (op?.kind !== 'profile') return None
  if (op.tool.isSome()) {
    const t = resolveDesignTool(op.tool.unwrap(), doc.snapshots)
    return t.isSome() &&
      t.unwrap().type === 'flatEndMill' &&
      t.unwrap().diameter > op.slotWidth.canonical
      ? Some(lengthSourceUp(t.unwrap().diameter, loaded.units))
      : None
  }
  const library = ctx.services.library
  if (library === undefined) return None
  const items = library.list('tool').items.filter((i) => i.values instanceof Tool)
  if (items.length === 0) return None
  const shapes = shapesOf(ops, loaded.dto)
  if (shapes.isErr()) return None
  const part = {
    ...loaded.part,
    operations: ops,
    ...(shapes.unwrap().size === 0 ? {} : { shapes: shapes.unwrap() }),
  }
  const input = toGeometryInput(part, loaded.stock, ctx.services.region2d)
  if (input.isErr()) return None
  const g = input.unwrap()
  const choice = {
    op,
    geometry: g.operations[index]!,
    stock: g.stock,
    units: loaded.units,
    materialClass: loaded.stock.material.class,
    library: items,
    snapshots: doc.snapshots,
    ...(ctx.services.region2d !== undefined && { region2d: ctx.services.region2d }),
  }
  const df51 = defaultSlotWidth(choice)
  if (df51.isSome()) return df51
  // FR4: a through outside profile's slot as wide as the fastest flat end mill up to 1/4"
  return slotWidthByTime({ ...choice, part: g, machine: partMachine(doc, loaded.dto.id, library) })
}

/**
 * FR4: the machine a new operation of part `partId` would be cut on: the machine of its last plan
 * that has one, else the library's only machine; None (no limits) otherwise.
 * Doc: docs/modes/design-v0.2.md#tool-choice-fixes
 */
function partMachine(doc: ProjectDoc, partId: string, library: Library): Option<Machine> {
  const plans = Object.keys(doc.plans).filter((id) => plansPart(doc.plans[id]!, partId))
  for (const id of plans.reverse()) {
    const m = loadPlan(doc, id, 'design.profile.add').map((p) => p.machine)
    if (m.isOk() && m.unwrap().isSome()) return m.unwrap()
  }
  const machines = library
    .list('machine')
    .items.flatMap((i) => (i.values instanceof Machine ? [i.values] : []))
  return machines.length === 1 ? Some(machines[0]!) : None
}

/**
 * Hardening DF545 (UX audit 3 H3): the outside profile `id` cuts its slot through the stock margin
 * on every side (`dfm.slotLeavesStock`): no frame is left, so its tabs would hold nothing. False
 * when it has no tabs or the geometry input does not build.
 * Doc: docs/modes/design-v0.2.md#tool-choice-fixes
 */
function framelessProfile(
  loaded: LoadedPart,
  ops: readonly Operation[],
  id: string,
  region2d: Region2dPort | undefined,
): boolean {
  const op = ops.find((o) => o.id === id)
  if (op?.kind !== 'profile' || op.side !== 'outside' || op.tabs.count.canonical === 0) return false
  const shapes = shapesOf(ops, loaded.dto)
  if (shapes.isErr()) return false
  const part = {
    ...loaded.part,
    operations: ops,
    ...(shapes.unwrap().size === 0 ? {} : { shapes: shapes.unwrap() }),
  }
  const input = toGeometryInput(part, loaded.stock, region2d)
  if (input.isErr()) return false
  const g = input.unwrap()
  return parameterChecks(
    { ...g, operations: g.operations.filter((o) => o.id === id) },
    {
      tools: [],
      unitSystem: loaded.units === 'inch' ? 'inch' : 'metric',
      ...(region2d !== undefined && { region2d }),
    },
  ).some((w) => w.code === 'dfm.slotLeavesStock')
}

/** Which tab values the caller of `design.profile.add` gave. */
function givenTabs(args: unknown): { readonly count: boolean; readonly width: boolean } {
  const tabs = (args as { tabs?: { count?: unknown; width?: unknown; positions?: unknown } }).tabs
  const placed = tabs?.positions !== undefined && tabs.positions !== null
  return {
    count: placed || tabs?.count !== undefined,
    width: placed || tabs?.width !== undefined,
  }
}

const tabUnits = (units: UnitSystem) => (units === 'inch' ? 'inch' : 'metric')

/** Is the only fault of an edit that the tabs do not fit on the perimeter? */
const onlyTabsFit = (e: AppError): boolean =>
  (e.issues?.length ?? 0) > 0 && e.issues!.every((i) => i.rule === 'tabsFit')

type Tabs = Extract<Operation, { kind: 'profile' }>['tabs']

/** `tabs` with another count and width (mm, as written in the project's units). */
function sizedTabs(
  tabs: Tabs,
  size: { readonly count: number; readonly width: number },
  units: UnitSystem,
): Tabs {
  const width =
    units === 'inch' ? `${Math.round((size.width / 25.4) * 32)}/32"` : `${size.width} mm`
  const q = (source: string, kind: 'scalar' | 'length', same: Quantity) =>
    Quantity.parse(source, fieldContext(kind, units)).unwrapOr(same)
  return {
    ...tabs,
    ...(size.count === tabs.count.canonical
      ? {}
      : { count: q(String(size.count), 'scalar', tabs.count) }),
    ...(size.width === tabs.width.canonical ? {} : { width: q(width, 'length', tabs.width) }),
  }
}

/**
 * DF811: the tabs of a new profile whose `wanted` ones (the defaults) would merge on the tool
 * path: fewer, then narrower, for the widest tool its slot takes (the plan may cut with any up to
 * that). `given`: what the caller set, which stays. Undefined: keep what the profile has.
 * Doc: docs/modes/design.md#tabs-that-merge-df811
 */
function defaultTabs(
  loaded: LoadedPart,
  ops: readonly Operation[],
  id: string,
  region2d: Region2dPort | undefined,
  wanted: Tabs,
  given: { readonly count: boolean; readonly width: boolean },
): Tabs | undefined {
  if ((given.count && given.width) || wanted.count.canonical === 0) return undefined
  const shapes = shapesOf(ops, loaded.dto)
  if (shapes.isErr()) return undefined
  const part = {
    ...loaded.part,
    operations: ops,
    ...(shapes.unwrap().size === 0 ? {} : { shapes: shapes.unwrap() }),
  }
  const input = toGeometryInput(part, loaded.stock, region2d)
  if (input.isErr()) return undefined
  const { operations, stock } = input.unwrap()
  // DF1285: where other tabs than the current ones would hold
  const g = withTabHolds(operations, stock, region2d, { always: id }).find((o) => o.id === id)
  if (g?.kind !== 'profile' || g.plane !== undefined || slotCovers(g, region2d)) return undefined
  const fits = fittingTabs(
    {
      ...g,
      tabs: { ...g.tabs, count: wanted.count.canonical, width: wanted.width.canonical },
    },
    localStock(g.direction ?? '+z', stock),
    g.slotWidth / 2,
    tabWidths(tabUnits(loaded.units)),
    given,
  )
  if (fits === undefined) return undefined
  const same = fits.count === g.tabs.count && fits.width === g.tabs.width
  return same ? undefined : sizedTabs(wanted, fits, loaded.units)
}

/** The add tools' `tool` arg in tools/list (llm-api.md#schemas, listed sketches). */
const TOOL_LISTED = listedAs('object', 'design.operation.tool.set tool')

/**
 * `lean` (v0.4 chamfer, tools/list budget): no `tool` and `generalTolerance` args (the tool via
 * `design.operation.tool.set` or Apply's auto choice, tolerances on the values themselves).
 */
function kindCommands<P extends z.ZodRawShape, O extends Operation>(
  spec: KindSpec<P, O>,
  lean = false,
): AnyCommand[] {
  const label = KIND_LABEL[spec.kind]
  const lower = label.toLowerCase()
  const optionalParams = Object.fromEntries(
    Object.entries(spec.params).map(([k, s]) => [k, (s as z.ZodType).optional()]),
  ) as unknown as { [K in keyof P]: z.ZodOptional<P[K]> }
  const addParams = Object.fromEntries(
    Object.entries(spec.params).map(([k, s]) => [
      k,
      spec.required.includes(k) ? s : (s as z.ZodType).optional(),
    ]),
  ) as P

  const add = defineCommand({
    kind: 'document',
    name: `design.${spec.kind}.add`,
    summary: lean
      ? `Add a ${lower} at the end of the part.`
      : `Add a ${lower} operation at the end of the part.`,
    title: () => `Add ${lower}`,
    machine: false,
    ...(spec.unlisted === true ? { listed: false as const } : {}),
    args: z.object({
      ...PartArg,
      name: NameArg.optional(),
      ...(lean ? {} : { generalTolerance: ToleranceArg.optional() }),
      ...addParams,
      ...(lean ? {} : { tool: ToolArg.optional() }),
    }),
    // the tool union is listed in full on design.operation.tool.set only (tools/list budget)
    ...(lean
      ? spec.addListed === undefined
        ? {}
        : { listedArgs: spec.addListed }
      : { listedArgs: { ...spec.addListed, tool: TOOL_LISTED } }),
    result: z.object({
      operationId: OperationIdSchema,
      tool: DesignToolDtoSchema.optional().describe('Absent: chosen on Apply'),
      toolLocked: z.boolean(),
      warnings: Warnings,
      placed: PlacedSchema.optional(),
      ...ROUND_RESULT,
    }),
    run(draft, rawArgs, ctx) {
      const where = `design.${spec.kind}.add`
      const args = rawArgs as {
        partId: string
        name?: string
        generalTolerance?: ToleranceArgs
        tool?: ToolArgs
      } & Args<P>
      const loaded = load(draft, args.partId, where)
      if (loaded.isErr()) return loaded
      const { part, stock, units } = loaded.unwrap()
      const ops = part.operations
      const env = shapeEnv(loaded.unwrap(), ctx.services.region2d)
      const f = new Fields(
        units,
        SurfaceTable.build(ops, stock).resolver(ops.length, env.variables),
        env,
      )
      const n = nextIdNumber(draft, args.partId, ID_PREFIX[spec.kind])
      const id = `${ID_PREFIX[spec.kind]}${n}`
      // a given tool is a user choice, so it is locked (design-v0.2.md § Tool lock)
      const tool: AppResult<Option<DesignTool>> =
        args.tool === undefined
          ? Ok(None)
          : toolFromArg(args.tool, draft, units, ctx, where).map((t) => Some(t))
      const built = spec.build(args, undefined, {
        f,
        vBit: vBitFor(tool.unwrapOr(None), draft.snapshots, ctx.services.library),
        id,
        name: args.name ?? `${label} ${n}`,
        ops,
        stock,
        ...frameOf(loaded.unwrap().part.frame),
        ...(loaded.unwrap().snapshots === undefined
          ? {}
          : { snapshots: loaded.unwrap().snapshots }),
      })
      const generalTolerance = f.tolerance(args.generalTolerance, NO_TOLERANCE)
      const parsed = f.done()
      if (parsed.isErr()) return Err(parsed.unwrapErr().withContext(where))
      if (tool.isErr()) return tool
      const op = {
        ...built,
        generalTolerance,
        tool: tool.unwrap(),
        toolLocked: args.tool !== undefined,
        owner: None as Option<FeatureOwner>,
      } as O
      let settled = settle([...ops, op], stock, id, false, where, env, ops)
      // DF811: default tabs longer than the whole outline: placed with the smallest, sized below
      if (settled.isErr() && op.kind === 'profile' && onlyTabsFit(settled.unwrapErr())) {
        const given = givenTabs(args)
        const { tabs } = op
        const least = sizedTabs(
          tabs,
          {
            count: given.count ? tabs.count.canonical : FEWEST_TABS,
            width: given.width ? tabs.width.canonical : tabWidths(tabUnits(units)).at(-1)!,
          },
          units,
        )
        const again = settle([...ops, { ...op, tabs: least }], stock, id, false, where, env, ops)
        if (again.isOk()) settled = again
      }
      if (settled.isErr()) return settled
      // DF51: a profile's default slot is widened to the library's tool when none fits it
      if (spec.kind === 'profile' && (args as { slotWidth?: unknown }).slotWidth === undefined) {
        const wider = librarySlotWidth(
          draft as ProjectDoc,
          loaded.unwrap(),
          settled.unwrap(),
          id,
          ctx,
        )
        const q = wider.map((w) => Quantity.parse(w, fieldContext('length', units)))
        if (q.isSome() && q.unwrap().isOk()) {
          const widened = { ...op, slotWidth: q.unwrap().unwrap() } as O
          const again = settle([...ops, widened], stock, id, false, where, env, ops)
          if (again.isOk()) settled = again
        }
      }
      // DF545 (UX audit 3 H3): an outside profile added without tabs args on a stock whose margin
      // is narrower than the slot on every side gets no tabs (no frame is left to hold them)
      const frameless =
        spec.kind === 'profile' &&
        (args as { tabs?: unknown }).tabs === undefined &&
        framelessProfile(loaded.unwrap(), settled.unwrap(), id, ctx.services.region2d)
      if (frameless) {
        const cur = settled.unwrap().find((o) => o.id === id) as Operation & { kind: 'profile' }
        const zero = Quantity.parse('0', fieldContext('scalar', units))
        if (zero.isOk()) {
          const tabless = { ...cur, tabs: { ...cur.tabs, count: zero.unwrap() } } as unknown as O
          const ops2 = settled.unwrap().map((o) => (o.id === id ? tabless : o))
          const again = settle(ops2, stock, id, false, where, env, ops)
          if (again.isOk()) settled = again
        }
      }
      // DF811: on a small outline the default tabs would merge on the tool path
      if (op.kind === 'profile' && !frameless) {
        const tabs = defaultTabs(
          loaded.unwrap(),
          settled.unwrap(),
          id,
          ctx.services.region2d,
          op.tabs,
          givenTabs(args),
        )
        if (tabs !== undefined) {
          const ops2 = settled.unwrap().map((o) => (o.id === id ? ({ ...o, tabs } as O) : o))
          const again = settle(ops2, stock, id, false, where, env, ops)
          if (again.isErr()) return again
          settled = again
        }
      }
      const synced = settled.unwrap()
      writeOperations(draft, args.partId, synced)
      const result = {
        operationId: id,
        ...(op.tool.isSome() ? { tool: designToolToDTO(op.tool.unwrap()) } : {}),
        toolLocked: op.toolLocked,
        ...roundResult(synced, id, f.adjusted),
      }
      return withPlaced(
        withWarnings(result, loaded.unwrap(), synced, ctx, where),
        loaded.unwrap(),
        synced,
        id,
        ctx.services.region2d,
      )
    },
  })

  const update = defineCommand({
    kind: 'document',
    name: `design.${spec.kind}.update`,
    summary: lean
      ? `Change a ${lower}.`
      : `Change a ${lower} operation; dependent formulas follow.`,
    title: () => `Update ${lower}`,
    machine: false,
    // an operation as read has its tool
    args: setElsewhere(
      z.object({
        ...OpArg,
        name: NameArg.optional(),
        ...(lean ? {} : { generalTolerance: ToleranceArg.optional() }),
        ...optionalParams,
      }),
      {
        tool: 'design.operation.tool.set',
        toolLocked: 'design.operation.tool.lock or .unlock',
      },
    ),
    ...(spec.updateListed === undefined ? {} : { listedArgs: spec.updateListed }),
    ...(spec.unlisted === true ? { listed: false as const } : {}),
    result: z.object({ warnings: Warnings, placed: PlacedSchema.optional(), ...ROUND_RESULT }),
    run(draft, rawArgs, ctx) {
      const where = `design.${spec.kind}.update`
      const args = rawArgs as { partId: string; operationId: string } & UpdateArgs<P>
      const loaded = load(draft, args.partId, where)
      if (loaded.isErr()) return loaded
      // an owned operation keeps only its name and tolerance; its geometry is the feature's; a
      // read-only kind's operations (Clones instances) keep nothing of their own
      const geometric = Object.keys(args).some(
        (k) => !OWNED_EDITABLE.has(k) && (args as Record<string, unknown>)[k] !== undefined,
      )
      if (geometric || readOnlyOwned(loaded.unwrap(), args.operationId)) {
        const found = findOperation(loaded.unwrap().part, args.operationId, spec.kind, where)
        if (found.isErr()) return found
        const owned = refuseOwned(loaded.unwrap(), found.unwrap(), where)
        if (owned.isErr()) return owned
      }
      const l = loaded.unwrap()
      const adjusted: Adjusted[] = []
      const settled = applyUpdate(
        spec,
        l,
        args.operationId,
        args,
        where,
        ctx.services.region2d,
        adjusted,
        ctx.services.library,
      )
      if (settled.isErr())
        return Err(mapFeatureIssues(settled.unwrapErr(), l.part.operations, l.features))
      // feature fields written as expressions follow the edit (design-v0.4.md#implementation-f3)
      const env = shapeEnv(l, ctx.services.region2d)
      const synced = settleFeatures(settled.unwrap(), l.features, l.stock, l.units, where, env)
      if (synced.isErr()) return synced
      const { features, changed } = synced.unwrap()
      const ops = synced.unwrap().ops
      writeOperations(draft, args.partId, ops)
      writeFeatures(draft, args.partId, features, changed)
      return withPlaced(
        withWarnings(roundResult(ops, args.operationId, adjusted), l, ops, ctx, where, features),
        l,
        ops,
        args.operationId,
        ctx.services.region2d,
      )
    },
  })
  return [add, update]
}

/** DF120 output fields of pocket and profile results (output schema only, tools/list unchanged). */
const ROUND_RESULT = {
  round: z.literal(true).optional().describe('The rectangle is Round after the edit'),
  adjusted: AdjustedSchema.optional(),
}

/** `round` and `adjusted` of operation `id` after an edit, each only when there is one. */
function roundResult(
  ops: readonly Operation[],
  id: string,
  adjusted: readonly Adjusted[],
): { round?: true; adjusted?: Adjusted[] } {
  const op = ops.find((o) => o.id === id)
  const round =
    (op?.kind === 'pocket' || op?.kind === 'profile') &&
    op.shape.kind === 'rectangle' &&
    op.shape.round === true
  return {
    ...(round ? { round: true as const } : {}),
    ...(adjusted.length > 0 ? { adjusted: [...adjusted] } : {}),
  }
}

type UpdateArgs<P extends z.ZodRawShape> = {
  name?: string
  generalTolerance?: ToleranceArgs
} & Args<P>

/**
 * One operation of a loaded part updated from args as entered, with the whole-part check
 * (`settle`). Returns all operations; writes nothing.
 */
function applyUpdate<P extends z.ZodRawShape, O extends Operation>(
  spec: KindSpec<P, O>,
  loaded: LoadedPart,
  operationId: string,
  args: UpdateArgs<P>,
  where: string,
  port?: Region2dPort,
  /** Receives what the DF120 apply rule changed (`adjusted`). */
  adjusted?: Adjusted[],
  /** A new spot's V-bit (`vBitFor`). */
  library?: CommandContext['services']['library'],
): AppResult<readonly Operation[]> {
  const { part, stock, units } = loaded
  const env = shapeEnv(loaded, port)
  const index = findOperation(part, operationId, spec.kind, where)
  if (index.isErr()) return index
  const i = index.unwrap()
  const ops = part.operations
  const prev = ops[i] as O
  const f = new Fields(units, SurfaceTable.build(ops, stock).resolver(i, env.variables), env)
  const built = spec.build(args, prev, {
    f,
    vBit: vBitFor(prev.tool, loaded.snapshots, library),
    id: prev.id,
    name: args.name ?? prev.name,
    ops,
    stock,
    ...frameOf(loaded.part.frame),
    ...(loaded.snapshots === undefined ? {} : { snapshots: loaded.snapshots }),
  })
  // DF1198: Engrave ↔ Cut: an automatic tool is chosen afresh (a flat end mill also fits an
  // engraved Line, so it would be kept); one picked by hand stays
  const now = built as unknown as Operation
  const rechoose =
    !prev.toolLocked &&
    ((prev.kind === 'line' && isCutLine(prev) !== isCutLine(now)) ||
      // DF1294: a hole's drill cuts no spot, a spot's V-bit no hole
      (prev.kind === 'drilling' &&
        now.kind === 'drilling' &&
        (prev.bottom === 'spot') !== (now.bottom === 'spot')))
  const op = {
    ...built,
    generalTolerance: f.tolerance(args.generalTolerance, prev.generalTolerance),
    tool: rechoose ? None : prev.tool,
    toolLocked: prev.toolLocked,
    owner: prev.owner,
  } as O
  const parsed = f.done()
  if (parsed.isErr()) return Err(parsed.unwrapErr().withContext(where))
  adjusted?.push(...f.adjusted)
  const next = ops.map((o, k) => (k === i ? op : o))
  return settle(next, stock, prev.id, true, where, env, ops)
}

// ── part and shared operation commands ────────────────────────────────────────────────────

/** A part's own stock (DF13): the block values of `library.stock.add`, quantity strings. */
const STOCK_VALUES = StockInputDtoSchema
const StockArg = valuesInputSchema(STOCK_VALUES).describe(
  'Own block, not from the library: values as library.stock.add, bare numbers in project units',
)
/**
 * DF193: `design.part.update` takes only the values that change; the rest are the part's own.
 * Strict, so an unknown key is refused rather than dropped (every key is optional here).
 */
const StockPatchArg = (valuesInputSchema(STOCK_VALUES.partial()) as z.ZodObject)
  .strict()
  .describe('Values that change; the rest are kept from the current stock')

/**
 * The current stock's values a patch leaves as they are: with another shape only those every
 * shape has (DF1532).
 */
function keptStockInput(prev: ItemValuesDTO, patch: object, units: UnitSystem): object {
  // (`axis` has one value and is no argument)
  const { axis: _, ...kept } = valuesInputFromDTO(prev, units)
  const shape = 'shape' in patch ? patch.shape : kept['shape']
  if (shape === kept['shape']) return kept
  const { name, notes, length, material } = kept
  return { name, ...(notes === undefined ? {} : { notes }), length, material }
}

/** DF1531: a form alone, which the part's copy does not keep: nothing changes. */
const onlyForm = (stock: object): boolean => Object.keys(stock).every((k) => k === 'form')

/** DF1132: whether two stocks' values differ in the flatness and nothing else. */
function onlyFlatnessDiffers(a: ItemValuesDTO, b: ItemValuesDTO): boolean {
  if (a.kind !== 'stock' || b.kind !== 'stock') return false
  if (a.shape !== 'block' || b.shape !== 'block' || a.flatness === b.flatness) return false
  return deepEqual({ ...a, flatness: undefined }, { ...b, flatness: undefined })
}

/**
 * PF1: the part frame arg (docs/plans/proposal-stock-and-part.md#implementation-pf1): sizes and
 * the corner from the stock top's front-left corner; `at: null` centres it, `frame: null` removes
 * it (the part is its stock).
 */
const FrameArg = z
  .object({
    size: PointArg.optional(),
    at: PointArg.nullable().optional(),
  })
  .strict()
  .nullable()
  .describe('Part frame in the stock: size [l, w], at [x, y] (null centres); null = whole stock')

/**
 * PF1: sets, moves, resizes or removes part `partId`'s frame in the draft (one undo step with the
 * command). Writes no operation position: formulas that read the frame (`part.*`, `.x`/`.y`)
 * are evaluated again and features expand again. A part with already-cut operations refuses
 * (`frameCut`): the material is where it was cut.
 */
function applyFrame(
  draft: Draft<ProjectDoc>,
  partId: string,
  arg: z.output<typeof FrameArg>,
  ctx: CommandContext,
  where: string,
): AppResult<void> {
  const first = load(draft, partId, where)
  if (first.isErr()) return first
  const l = first.unwrap()
  const target = draft.parts[partId]!
  const prev = l.dto.frame
  if ((target.alreadyCut?.length ?? 0) > 0)
    return invalid(
      [
        {
          path: ['frame'],
          rule: 'frameCut',
          message: `${target.name} is already cut on this stock: clear the cut marks to move it`,
        },
      ],
      where,
    )
  let next: PartDTO['frame']
  if (arg !== null) {
    const size = arg.size ?? undefined
    if (size === undefined && prev === undefined)
      return malformed(
        [{ path: ['frame', 'size'], rule: 'required', message: 'a new frame needs its size' }],
        where,
      )
    // the frame itself is in stock coordinates: its formulas read the stock, not the old frame
    const f = new Fields(
      l.units,
      SurfaceTable.build(l.part.operations, l.stock).resolver(0, l.variables.withFrame(undefined)),
    )
    const pt = (key: string, p: readonly [string, string]) =>
      [f.q(`frame.${key}.0`, 'length', p[0]), f.q(`frame.${key}.1`, 'length', p[1])] as const
    const sz = size === undefined ? undefined : pt('size', size)
    const at = arg.at === undefined || arg.at === null ? undefined : pt('at', arg.at)
    const parsed = f.done()
    if (parsed.isErr()) return Err(parsed.unwrapErr().withContext(where))
    const issues: Issue[] = []
    for (const [i, q] of (sz ?? []).entries())
      if (q.exact.compare(Rational.ZERO) <= 0)
        issues.push({
          path: ['frame', 'size', i],
          rule: 'positive',
          message: 'the part frame needs a size above zero',
        })
    if (issues.length > 0) return invalid(issues, where)
    const keptAt = arg.at === undefined ? prev?.at : undefined
    next = {
      size: sz === undefined ? prev!.size : (frameDto(sz) as PartFrameDTO['size']),
      ...(at !== undefined
        ? { at: frameDto(at) as PartFrameDTO['size'] }
        : keptAt === undefined
          ? {}
          : { at: keptAt }),
    }
  }
  if (deepEqual(prev, next)) return Ok(undefined)
  if (next === undefined) delete target.frame
  else target.frame = next
  // DF914: the part's references move with the frame's corner (reference-follow.ts)
  const nextFrame = frameFromDTO(next)
  if (nextFrame.isErr()) return Err(nextFrame.unwrapErr().withContext(where))
  const carried = carryReferences(
    draft,
    partId,
    frameBox(l.part.frame, l.stock),
    frameBox(nextFrame.unwrap(), l.stock),
    l.units,
    where,
  )
  if (carried.isErr()) return carried
  // the follow: what reads the frame, as a variable's follow (variable-commands.ts followPart)
  const loaded = load(draft, partId, where)
  if (loaded.isErr()) return loaded
  const p = loaded.unwrap()
  const ops = recalculateFrame(p.part.operations, p.stock, p.variables, p.part.planes)
  if (ops.isErr()) return Err(ops.unwrapErr().withContext(where))
  const env = shapeEnv(p, ctx.services.region2d)
  const synced = settleFeatures(ops.unwrap(), p.features, p.stock, p.units, where, env)
  if (synced.isErr()) return synced
  const { features, changed } = synced.unwrap()
  const settled = settle(
    synced.unwrap().ops,
    p.stock,
    undefined,
    false,
    where,
    { ...env, features },
    p.part.operations,
  )
  if (settled.isErr()) return settled
  writeOperations(draft, partId, settled.unwrap())
  writeFeatures(draft, partId, features, changed)
  return Ok(undefined)
}

const frameDto = (p: readonly [Quantity, Quantity]) => [p[0].toDTO(), p[1].toDTO()]

const partAdd = defineCommand({
  kind: 'document',
  name: 'design.part.add',
  summary:
    "Create a part from a library block (stockLibraryItemId), its own block (stock) or a part's (onStockOf: shared).",
  title: () => 'Add part',
  machine: false,
  args: z.object({
    name: NameArg,
    stockLibraryItemId: ItemIdSchema.optional().describe('Library stock to take a snapshot of'),
    stock: StockArg.optional() as z.ZodOptional<z.ZodType<object>>,
    frame: FrameArg.optional(),
    onStockOf: PartIdSchema.optional().describe('Part whose stock it shares'),
  }),
  // the stock values are listed in full on library.stock.add (tools/list budget); validated in full
  listedArgs: {
    stock: listedAs('object', 'library.stock.add values: own block, bare numbers in project units'),
    frame: listedAs('object', 'design.part.update frame'),
  },
  result: z.object({ partId: PartIdSchema }),
  run(draft, args, ctx) {
    const where = 'design.part.add'
    const sources = [args.stockLibraryItemId, args.stock, args.onStockOf]
    if (sources.filter((x) => x !== undefined).length !== 1)
      return fail(
        'input.malformed',
        'pass exactly one of stockLibraryItemId, stock and onStockOf',
        {
          issues: [
            {
              path: ['stock'],
              rule: 'stockSource',
              message: 'pass exactly one of stockLibraryItemId, stock and onStockOf',
            },
          ],
          where,
        },
      )
    if (args.onStockOf !== undefined) {
      // PF5: a part on another part's stock (a shared stock, proposal-stock-and-part.md#implementation-pf5)
      const shared = shareStock(draft, args.onStockOf, ctx, where)
      if (shared.isErr()) return shared
      const { workpiece, stock } = shared.unwrap()
      const partId = ctx.ids.next('part')
      draft.parts[partId] = { id: partId, name: args.name, stock, workpiece, operations: [] }
      if (args.frame !== undefined && args.frame !== null) {
        const framed = applyFrame(draft, partId, args.frame, ctx, where)
        if (framed.isErr()) return framed
      }
      return Ok({ partId })
    }
    const snapshotId = freshId(ctx.ids, 'snapshot', (x) => Object.hasOwn(draft.snapshots, x))
    const snap = stockSnapshot(draft, args, snapshotId, ctx, where)
    if (snap.isErr()) return snap
    const allowed = refuseUnlessExperimental(ctx.services, snap.unwrap().values, undefined, where)
    if (allowed.isErr()) return Err(allowed.unwrapErr())
    const partId = ctx.ids.next('part')
    draft.snapshots[snapshotId] = snap.unwrap()
    draft.parts[partId] = { id: partId, name: args.name, stock: snapshotId, operations: [] }
    if (args.frame !== undefined && args.frame !== null) {
      const framed = applyFrame(draft, partId, args.frame, ctx, where)
      if (framed.isErr()) return framed
    }
    return Ok({ partId })
  },
})

/**
 * PF5: the workpiece of `sourceId`'s stock, made when the source still has its own stock (the
 * source then names it); a split source or piece does not share its stock (its pieces have their
 * own blanks). Doc: docs/plans/proposal-stock-and-part.md#implementation-pf5
 */
function shareStock(
  draft: Draft<ProjectDoc>,
  sourceId: string,
  ctx: CommandContext,
  where: string,
): AppResult<{ workpiece: string; stock: string }> {
  const source = Object.hasOwn(draft.parts, sourceId) ? draft.parts[sourceId] : undefined
  if (source === undefined)
    return malformed(
      [{ path: ['onStockOf'], rule: 'unknownPart', message: `part ${sourceId} does not exist` }],
      where,
    )
  if (source.derivedFrom !== undefined || source.split !== undefined)
    return invalid(
      [
        {
          path: ['onStockOf'],
          rule: 'splitStock',
          message: `${source.name} is split: its pieces have their own blanks, so its stock is not shared`,
        },
      ],
      where,
    )
  if (source.workpiece !== undefined)
    return Ok({ workpiece: source.workpiece, stock: source.stock })
  draft.workpieces ??= {}
  const workpieces = draft.workpieces
  const workpiece = freshId(ctx.ids, 'workpiece', (x) => Object.hasOwn(workpieces, x))
  workpieces[workpiece] = { id: workpiece, stock: source.stock }
  source.workpiece = workpiece
  return Ok({ workpiece, stock: source.stock })
}

/**
 * PF5: after parts left workpiece `id`, a workpiece with one part or none is gone: a last part
 * has its own stock again (its file as before sharing).
 */
export function dropLoneWorkpiece(draft: Draft<ProjectDoc>, id: string | undefined): void {
  if (id === undefined || draft.workpieces === undefined) return
  const on = Object.values(draft.parts).filter((p) => p.workpiece === id)
  if (on.length > 1) return
  for (const p of on) delete p.workpiece
  delete draft.workpieces[id]
  if (Object.keys(draft.workpieces).length === 0) delete draft.workpieces
}

/**
 * A part's stock snapshot `snapshotId` from exactly one of `stock` (the project's own block,
 * linked to no library item, library.md#snapshots) and `stockLibraryItemId` (a linked copy).
 * Shared by `design.part.add` and the stock change of `design.part.update` (hardening DF95).
 */
function stockSnapshot(
  draft: Draft<ProjectDoc>,
  args: { stock?: object | undefined; stockLibraryItemId?: string | undefined },
  snapshotId: string,
  ctx: CommandContext,
  where: string,
): AppResult<SnapshotDTO> {
  const takenAt = new Date(ctx.clock.now()).toISOString()
  if (args.stock !== undefined) {
    const own = valuesFromInput(STOCK_VALUES, args.stock, draft.unitSystem, ['stock'])
      .andThen((v) => stockFromInput(v as StockInputDTO))
      .andThen(valuesFromDTO)
      .mapErr((e) => (e.issues.some((i) => i.path[0] === 'stock') ? e : e.prefixIssues('stock')))
      .andThen((values) => ownSnapshot(values, snapshotId, takenAt))
    if (own.isErr()) return Err(own.unwrapErr().withContext(where))
    return Ok(own.unwrap().toDTO())
  }
  const stockLibraryItemId = args.stockLibraryItemId!
  // a synchronous, read-only library lookup (docs/architecture/commands.md#command-definition)
  const library = ctx.services.library
  if (library === undefined)
    return fail('internal.unexpected', 'no library service configured', { where })
  const found = library.lookup('stock', stockLibraryItemId)
  if (found.state !== 'found')
    return fail('input.malformed', `stock ${stockLibraryItemId} is not in the library`, {
      issues: [
        {
          path: ['stockLibraryItemId'],
          rule: found.state === 'missing' ? 'unknownItem' : 'unreadableItem',
          message:
            found.state === 'missing' ? 'no such library stock' : 'the stock file does not load',
        },
      ],
      where,
    })
  const snap = takeSnapshot(found.item, snapshotId, takenAt)
  if (snap.isErr()) return Err(snap.unwrapErr().withContext(where))
  return Ok(snap.unwrap().toDTO())
}

const partUpdate = defineCommand({
  kind: 'document',
  name: 'design.part.update',
  summary:
    "Change a part's name, stock, frame, general tolerance or notes, a split piece's blank, or detach a piece.",
  title: () => 'Update part',
  machine: false,
  args: z.object({
    ...PartArg,
    name: NameArg.optional(),
    generalTolerance: ToleranceArg.optional(),
    stock: StockPatchArg.optional() as z.ZodOptional<z.ZodType<object>>,
    stockLibraryItemId: ItemIdSchema.optional(),
    blank: z
      .union([z.enum(['auto', 'own']), z.object({ stockLibraryItemId: ItemIdSchema })])
      .optional()
      .describe('Split piece: auto, own block or a library stock'),
    detach: z.literal(true).optional().describe('Split piece: make it a plain part'),
    frame: FrameArg.optional(),
    disabled: z.array(z.string().min(1)).optional().describe('Ids switched off (replaces list)'),
    notes: NotesArg.optional(),
    alreadyCut: z
      .array(z.string().min(1))
      .optional()
      .describe('Ids already cut in stock (replaces list)'),
    cutByRun: z.string().min(1).optional().describe('Plan of real run that cut ids added'),
    recut: z
      .array(z.string().min(1))
      .optional()
      .describe('Listed ids that run cut again after an edit'),
    skinsCut: z
      .array(z.string().min(1))
      .optional()
      .describe('With alreadyCut: skinned profiles whose skin is cut too (replaces list)'),
  }),
  // the stock is listed on library.stock.add only (tools/list budget, DF95); validated in full
  listedArgs: {
    stock: listedAs('object', 'library.stock.add values, project units (changes the stock)'),
    notes: listedNotes,
  },
  result: z.object({ warnings: Warnings }),
  run(draft, args, ctx) {
    const where = 'design.part.update'
    const first = load(draft, args.partId, where)
    if (first.isErr()) return first
    // a new stock (DF95): the part's snapshot replaced in place (its id kept), one undo step;
    // operations that no longer fit show as warnings, nothing is clamped
    const restock = args.stock !== undefined || args.stockLibraryItemId !== undefined
    if (restock) {
      if (args.stock !== undefined && args.stockLibraryItemId !== undefined)
        return malformed(
          [
            {
              path: ['stock'],
              rule: 'stockSource',
              message: 'pass at most one of stockLibraryItemId and stock',
            },
          ],
          where,
        )
      const target = draft.parts[args.partId]!
      const prev = draft.snapshots[target.stock]
      // DF193: a partial stock keeps the other values of the current one (design.md#changing-the-stock-df95)
      const stockArg =
        args.stock !== undefined && prev !== undefined
          ? { ...keptStockInput(prev.values, args.stock, draft.unitSystem), ...args.stock }
          : args.stock
      const snap = stockSnapshot(
        draft,
        { stock: stockArg, stockLibraryItemId: args.stockLibraryItemId },
        target.stock,
        ctx,
        where,
      )
      if (snap.isErr()) return snap
      // the same values and link write nothing (not even a new takenAt)
      const taken = snap.unwrap()
      // DF1132: another flatness alone is the same plate: its link, date and cut marks stay
      // (library.md#flatness-df1132)
      const allowed = refuseUnlessExperimental(ctx.services, taken.values, prev?.values, where)
      if (allowed.isErr()) return Err(allowed.unwrapErr())
      const samePlate =
        args.stock !== undefined &&
        prev !== undefined &&
        (onlyFlatnessDiffers(prev.values, taken.values) || onlyForm(args.stock))
      const next = samePlate ? ({ ...prev, values: taken.values } as SnapshotDTO) : taken
      if (prev?.libraryItemId !== next.libraryItemId || !deepEqual(prev?.values, next.values)) {
        draft.snapshots[target.stock] = next
        // DF249: a new stock is a new plate; the run marks keep only their latest run
        // (cut-state.md#run-marks-remember-every-run-df249); PF5: of every part on a shared one
        const on =
          target.workpiece === undefined
            ? [target]
            : Object.values(draft.parts).filter((p) => p.workpiece === target.workpiece)
        const was = first.unwrap().stock
        for (const p of on) {
          const latest = samePlate ? undefined : withoutEarlierRuns(p.alreadyCutMarks)
          if (latest !== undefined) p.alreadyCutMarks = latest
          // DF914: a centred frame's corner moves with the stock's size, the references with it
          if (p.frame === undefined) continue
          const l = load(draft, p.id, where)
          if (l.isErr()) return l
          const { part, stock, units } = l.unwrap()
          const [a, b] = [frameBox(part.frame, was), frameBox(part.frame, stock)]
          const carried = carryReferences(draft, p.id, a, b, units, where)
          if (carried.isErr()) return carried
        }
      }
    }
    const loaded = restock ? load(draft, args.partId, where) : first
    if (loaded.isErr()) return loaded
    const { part, stock, units, variables } = loaded.unwrap()
    const f = new Fields(units, SurfaceTable.build(part.operations, stock).resolver(0, variables))
    const tol = f.tolerance(args.generalTolerance, part.generalTolerance)
    const parsed = f.done()
    if (parsed.isErr()) return Err(parsed.unwrapErr().withContext(where))
    const target = draft.parts[args.partId]!
    if (args.disabled !== undefined) {
      // DF106 (design.md#disabling-operations-and-features-df106): one gesture, one undo step
      const { list, issues } = checkDisabledList(baseOf(target), args.disabled, 'disabled')
      const unknown = issues.filter((i) => i.rule === 'unknownItem')
      if (unknown.length > 0) return malformed(unknown, where)
      if (issues.length > 0) return invalid(issues, where)
      if (list.length === 0) delete target.disabled
      else if (!deepEqual(target.disabled, list)) target.disabled = list
    }
    if (args.notes !== undefined) {
      const ids = [...target.operations, ...(target.features ?? [])].map((o) => o.id)
      const notes = changedNotes(target.notes, args.notes, new Set(ids), where)
      if (notes.isErr()) return Err(notes.unwrapErr())
      if (notes.unwrap() === undefined) delete target.notes
      else target.notes = notes.unwrap()
    }
    if (args.alreadyCut !== undefined) {
      const set = setCutList(
        draft,
        args.partId,
        { ...args, alreadyCut: args.alreadyCut },
        ctx,
        where,
      )
      if (set.isErr()) return set
    }
    if (args.name !== undefined) target.name = args.name
    if (args.blank !== undefined) {
      const set = pieceBlankChoice(draft, target, args.blank, ctx, where)
      if (set.isErr()) return set
    }
    if (args.detach === true) {
      const done = detachPiece(draft, target, where)
      if (done.isErr()) return done
    }
    const dto = generalToleranceToDTO(tol)
    if (dto === undefined) delete target.generalTolerance
    else if (!deepEqual(target.generalTolerance, dto)) target.generalTolerance = dto
    if (args.frame !== undefined) {
      const framed = applyFrame(draft, args.partId, args.frame, ctx, where)
      if (framed.isErr()) return framed
      const after = load(draft, args.partId, where)
      if (after.isErr()) return after
      return withWarnings({}, after.unwrap(), after.unwrap().part.operations, ctx, where)
    }
    return withWarnings({}, loaded.unwrap(), part.operations, ctx, where)
  },
})

/**
 * The setup of plan `planId` the last run cut, when the plan is still the one it was exported
 * from: only then do its tools say what cut the material (DF1319).
 * Doc: docs/modes/cut-state.md#which-tool-cut-a-line-df1315
 */
function lastRunSetup(
  draft: Draft<ProjectDoc>,
  planId: string,
  last:
    { readonly planId?: string; readonly setupId?: string; readonly planHash?: string } | undefined,
): string | undefined {
  const plan = Object.hasOwn(draft.plans, planId) ? baseOf(draft.plans[planId]!) : undefined
  if (last?.planId !== planId || plan === undefined || last.setupId === undefined) return undefined
  return runPlanHash(plan, last.setupId) === last.planHash ? last.setupId : undefined
}

/**
 * DF1167: the stretches of chamfer edges the last run cut of part `partId`, by the part's own
 * operation ids; none when that run was of another plan, or the plan has changed since.
 * Doc: docs/modes/cut-state.md#which-edges-a-run-cut-df1167
 */
function runCutEdges(
  draft: Draft<ProjectDoc>,
  planId: string,
  partId: string,
  ctx: CommandContext,
): Record<string, CutStretches> {
  const last = ctx.services.machine?.lastCutEdges?.()
  if (last === undefined || lastRunSetup(draft, planId, last) === undefined) return {}
  const plan = baseOf(draft.plans[planId]!)
  return Object.fromEntries(
    idsByPart(
      plan,
      last.edges.map((c) => c.operation),
    )
      .filter((g) => g.partId === partId)
      .flatMap((g) => {
        const own = partPlanView(plan, partId)
        return g.ids.flatMap((id) => {
          const cut = last.edges.filter((c) => c.operation === own?.toMerged(id))
          // cut by two plan operations: which cut what is not known
          return cut.length === 1 ? [[id, cut[0]!] as const] : []
        })
      }),
  )
}

/**
 * DF1688: the last run's plan operations that machined the units `list` takes off part `partId`'s
 * already-cut list, by the plan's design copy. The run takes note before the change is stored; if
 * that then fails, a mark is missing at most.
 * Doc: docs/modes/cut-state.md#over-a-crash-df1688
 */
function clearedOperations(
  draft: Draft<ProjectDoc>,
  partId: string,
  list: readonly string[],
  ctx: CommandContext,
): string[] {
  const gone = new Set((draft.parts[partId]?.alreadyCut ?? []).filter((id) => !list.includes(id)))
  const planId = ctx.services.machine?.status().operationRecord?.plan?.planId
  const plan = planId === undefined || gone.size === 0 ? undefined : draft.plans[planId]
  const view = plan === undefined ? undefined : partPlanView(baseOf(plan), partId)
  if (view === undefined) return []
  const part = view.plan.design.part
  return view.plan.setups.flatMap((s) =>
    s.operations
      .filter((o) =>
        o.designOperationIds.some((d) => gone.has(d) || gone.has(unitOfOperation(part, d))),
      )
      .map((o) => o.id),
  )
}

/**
 * `design.part.update`'s marks (DF135, cut-state.md#marking): part `partId`'s already-cut list
 * replaced by `alreadyCut`, its marks kept or made (by `cutByRun`'s plan, else by hand). One undo
 * step with the command that calls it. DF930: the run's plan may be a plan of several parts; the
 * marks then take the part's own view of it (`partPlanView`), as after a plan of the part alone.
 */
function setCutList(
  draft: Draft<ProjectDoc>,
  partId: string,
  args: {
    readonly alreadyCut: readonly string[]
    readonly cutByRun?: string | undefined
    readonly recut?: readonly string[] | undefined
    readonly skinsCut?: readonly string[] | undefined
  },
  ctx: CommandContext,
  where: string,
): AppResult<void> {
  const target = draft.parts[partId]!
  // DF135 (cut-state.md#marking): material already gone from the stock, one undo step
  // a nested id listed before its item went into a Clones stays (cut-state.md#marks-on-clones)
  const { list, issues } = checkCutList(baseOf(target), [...args.alreadyCut], 'alreadyCut')
  const unknown = issues.filter((i) => i.rule === 'unknownItem')
  if (unknown.length > 0) return malformed(unknown, where)
  if (issues.length > 0)
    return invalid(
      issues.map((i) => ({
        ...i,
        message: `${String(i.params?.['id'])} is part of ${String(i.params?.['featureId'])}: mark ${String(i.params?.['featureId'])} instead`,
      })),
      where,
    )
  // C2: who marked each id and when; a run mark keeps the geometry as the run cut it (the
  // plan's design copy), so a later edit warns (cut-state.md#editing-an-already-cut-operation)
  let runPart: PartDTO | undefined
  let runPlan: PlanDTO | undefined
  if (args.cutByRun !== undefined) {
    const plan = draft.plans[args.cutByRun]
    // DF930: a plan of several parts marks each of its parts by its own view
    const view = plan === undefined ? undefined : partPlanView(baseOf(plan), partId)
    if (view === undefined)
      return malformed(
        [
          {
            path: ['cutByRun'],
            rule: 'unknownPlan',
            message: `${args.cutByRun} is no plan of ${partId}`,
            params: { planId: args.cutByRun },
          },
        ],
        where,
      )
    runPlan = view.plan
    runPart = runPlan.design.part
  }
  // DF1319: the plan names the tool of an operation only where the last run cut it as it is now
  const ran =
    args.cutByRun === undefined
      ? undefined
      : lastRunSetup(draft, args.cutByRun, ctx.services.machine?.status().lastRun)
  const ranWith =
    <T>(tool: (plan: PlanDTO, id: string) => T | undefined) =>
    (id: string): T | undefined =>
      ran !== undefined &&
      runPlan?.setups.every(
        (s) => s.id === ran || !s.operations.some((o) => o.designOperationIds.includes(id)),
      ) === true
        ? tool(runPlan, id)
        : undefined
  // DF1334: the floors the run finished flat
  const left = ranWith((plan, id) =>
    finishedFlat(plan, ctx.services.machine?.status(), baseOf(draft.plans[args.cutByRun!]!), id),
  )
  // C4: recut units the run cut again take a new run mark (cut-state.md#cutting-only-the-difference-c4)
  const marks = cutMarksFor(
    baseOf(target),
    list,
    runPart,
    new Date(ctx.clock.now()).toISOString(),
    args.recut ?? [],
    args.skinsCut,
    ranWith(plannedDiameter),
    args.cutByRun === undefined ? {} : runCutEdges(draft, args.cutByRun, partId, ctx),
    ranWith(plannedCutter),
    (id) => left(id) === true,
  )
  const cleared = clearedOperations(draft, partId, list, ctx)
  if (cleared.length > 0) ctx.services.machine?.cutMarksCleared?.(cleared)
  if (list.length === 0) delete target.alreadyCut
  else if (!deepEqual(target.alreadyCut, list)) target.alreadyCut = list
  if (marks === undefined) delete target.alreadyCutMarks
  else if (!deepEqual(target.alreadyCutMarks, marks)) target.alreadyCutMarks = marks
  return Ok(undefined)
}

/**
 * Hardening DF930: the marks of several parts in one undo step (a run of a plan of several parts
 * marks, or Undo unmarks, each of its parts): each entry as `design.part.update`'s `alreadyCut`,
 * `recut` and `skinsCut`, all by `cutByRun`'s run when given. UI first (Run): not an agent tool
 * (`design.part.update` marks a part; tools/list budget).
 * Doc: docs/plans/proposal-stock-and-part.md#run-marks-df930
 */
const cutMarksUpdate = defineCommand({
  kind: 'document',
  name: 'design.cutMarks.update',
  summary: 'Set the already-cut marks of several parts at once.',
  title: () => 'Mark as cut',
  machine: false,
  agentTool: false,
  args: z.object({
    marks: z
      .array(
        z.object({
          ...PartArg,
          alreadyCut: z.array(z.string().min(1)),
          recut: z.array(z.string().min(1)).optional(),
          skinsCut: z.array(z.string().min(1)).optional(),
        }),
      )
      .min(1),
    cutByRun: z.string().min(1).optional(),
  }),
  result: z.object({}),
  run(draft, args, ctx) {
    const where = 'design.cutMarks.update'
    for (const m of args.marks) {
      const loaded = load(draft, m.partId, where)
      if (loaded.isErr()) return loaded
      const set = setCutList(draft, m.partId, { ...m, cutByRun: args.cutByRun }, ctx, where)
      if (set.isErr()) return set
    }
    return Ok({})
  },
})

/**
 * A split piece's blank choice (split parts 4c, docs/modes/split-parts.md#implementation-4c):
 * stored on the piece; the split follow regenerates it and refuses a stock too small.
 */
const malformed = (issues: Issue[], where: string): AppResult<never> =>
  fail('input.malformed', issues.map((x) => x.message).join('; '), { issues, where })

function pieceBlankChoice(
  draft: Draft<ProjectDoc>,
  target: Draft<PartDTO>,
  blank: 'auto' | 'own' | { stockLibraryItemId: string },
  ctx: CommandContext,
  where: string,
): AppResult<void> {
  if (target.derivedFrom === undefined)
    return malformed(
      [{ path: ['blank'], rule: 'pieceOnly', message: 'only a split piece has a blank choice' }],
      where,
    )
  if (typeof blank === 'object') {
    const found = ctx.services.library?.lookup('stock', blank.stockLibraryItemId)
    if (found?.state !== 'found')
      return malformed(
        [
          {
            path: ['blank', 'stockLibraryItemId'],
            rule: 'unknownItem',
            message: 'no such library stock',
          },
        ],
        where,
      )
  }
  const old = oldSplitOf(draft, target.derivedFrom.partId, where)
  if (old.isErr()) return old
  const { choice: _, ...rest } = target.blank ?? {}
  const choice =
    blank === 'auto'
      ? undefined
      : blank === 'own'
        ? { kind: 'own' as const }
        : { kind: 'library' as const, libraryItemId: blank.stockLibraryItemId }
  const next = choice === undefined ? rest : { ...rest, choice }
  if (Object.keys(next).length === 0) delete target.blank
  else target.blank = next
  return Ok(undefined)
}

/** Refuses a change of a piece that an old split of a framed part made: it is wrong as it is. */
function oldSplitOf(draft: Draft<ProjectDoc>, sourceId: string, where: string): AppResult<void> {
  const source = load(draft, sourceId, where)
  if (source.isErr()) return source
  return isOldFramed(source.unwrap())
    ? invalid([oldSplitIssue(source.unwrap().dto)], where)
    : Ok(undefined)
}

/**
 * Detach (split parts 4d, docs/modes/split-parts.md#implementation-4d): the piece becomes a plain
 * part (no `derivedFrom`, `offset` or `blank`; its operations, shapes, blank snapshot and plans
 * stay) and its number goes into the source's `split.detached`, so the source no longer makes it.
 */
function detachPiece(
  draft: Draft<ProjectDoc>,
  target: Draft<PartDTO>,
  where: string,
): AppResult<void> {
  const from = target.derivedFrom
  if (from === undefined)
    return malformed(
      [{ path: ['detach'], rule: 'pieceOnly', message: 'only a split piece can be detached' }],
      where,
    )
  const old = oldSplitOf(draft, from.partId, where)
  if (old.isErr()) return old
  const source = Object.hasOwn(draft.parts, from.partId) ? draft.parts[from.partId] : undefined
  if (source?.split !== undefined) {
    const detached = new Set([...(source.split.detached ?? []), from.index])
    source.split.detached = [...detached].sort((a, b) => a - b)
  }
  delete target.derivedFrom
  delete target.offset
  delete target.blank
  return Ok(undefined)
}

/**
 * Removes a part with what belongs only to it: its references, its plans (`confirm` when it has
 * any; refused while one is `inUse`, as `plan.remove`), its stock snapshot and the tool snapshots
 * no other part uses. One undo step. Doc: docs/modes/split-parts.md#prerequisite-several-parts-per-project
 */
const partRemove = defineCommand({
  kind: 'document',
  name: 'design.part.remove',
  summary:
    'Remove a part with its references, plans and split pieces (confirm: true when any have plans).',
  title: () => 'Remove part',
  machine: false,
  args: z.object({
    ...PartArg,
    confirm: z.literal(true).optional().describe('Required when the part has plans: they go too'),
  }),
  result: z.object({ removedPlans: z.array(z.string()) }),
  run(draft, args) {
    const where = 'design.part.remove'
    const part = Object.hasOwn(draft.parts, args.partId) ? draft.parts[args.partId] : undefined
    if (part === undefined) return unknownPart(args.partId, where)
    // a piece goes with its split (split-parts.md § Source and pieces); a source takes its pieces
    if (part.derivedFrom !== undefined) return derivedPartError(draft, part, where)
    const gone = new Set([
      args.partId,
      ...Object.values(draft.parts)
        .filter((p) => p.derivedFrom?.partId === args.partId)
        .map((p) => p.id),
    ])
    // PF6: a plan of several parts goes with any of them
    const plans = Object.values(draft.plans).filter((p) =>
      planPartIds(p).some((id) => gone.has(id)),
    )
    const inUse = plans.find((p) => p.status === 'inUse')
    if (inUse !== undefined)
      return invalid(
        [
          {
            path: ['partId'],
            rule: 'planInUse',
            message: `plan ${inUse.name} is in use; archive it first`,
          },
        ],
        where,
      )
    if (plans.length > 0 && args.confirm !== true)
      return fail('input.malformed', `the part has ${plans.length} plan(s); pass confirm: true`, {
        issues: [
          {
            path: ['confirm'],
            rule: 'partHasPlans',
            message: `removing the part removes its ${plans.length} plan(s); pass confirm: true`,
          },
        ],
        where,
      })
    const removed = [...gone].map((id) => draft.parts[id]!)
    const tools = new Set(
      removed.flatMap((q) =>
        q.operations.flatMap((o) => (o.tool?.kind === 'specific' ? [o.tool.snapshotId] : [])),
      ),
    )
    const workpieces = new Set(removed.map((q) => q.workpiece))
    for (const id of gone) delete draft.parts[id]
    // PF5: a shared stock left with one part is that part's own again
    for (const w of workpieces) dropLoneWorkpiece(draft, w)
    for (const p of plans) delete draft.plans[p.id]
    for (const r of Object.values(draft.references))
      if (gone.has(r.partId)) delete draft.references[r.id]
    for (const q of removed)
      if (!Object.values(draft.parts).some((p) => p.stock === q.stock))
        delete draft.snapshots[q.stock]
    for (const id of tools) dropUnusedToolSnapshot(draft, id)
    return Ok({ removedPlans: plans.map((p) => p.id) })
  },
})

const operationRemove = defineCommand({
  kind: 'document',
  name: 'design.operation.remove',
  summary: 'Remove an operation; fails with design.referenced if later operations refer to it.',
  title: () => 'Remove operation',
  machine: false,
  args: z.object(OpArg),
  result: z.object({ warnings: Warnings, dropped: DroppedSchema.optional() }),
  run(draft, args, ctx) {
    const where = 'design.operation.remove'
    const loaded = load(draft, args.partId, where)
    if (loaded.isErr()) return loaded
    const { part, stock } = loaded.unwrap()
    const index = findOperation(part, args.operationId, undefined, where)
    if (index.isErr()) return index
    const owned = refuseOwned(loaded.unwrap(), index.unwrap(), where, true)
    if (owned.isErr()) return owned
    // EBQ4: an edge break targeting it drops that edge (proposal-edge-finishes.md)
    const drop = dropRemovedTargets(
      loaded.unwrap().features,
      new Set([args.operationId]),
      part.operations,
    )
    const rest = part.operations.filter((_, k) => k !== index.unwrap())
    const followed = followEdgeBreaks(
      rest,
      drop.features,
      loaded.unwrap().dto.shapes ?? [],
      stock,
      ctx.services.region2d,
    )
    if (followed.isErr()) return Err(followed.unwrapErr().withContext(where))
    const next = followed.unwrap()
    const refs = checkReferences(next, stock, part.planes)
    if (refs.isErr())
      return Err(refs.unwrapErr().withContext(where, { operationId: args.operationId }))
    if (next === rest) draft.parts[args.partId]!.operations.splice(index.unwrap(), 1)
    else writeOperations(draft, args.partId, next)
    writeFeatures(draft, args.partId, drop.features, drop.changed)
    return withWarnings(
      drop.dropped.length === 0 ? {} : { dropped: drop.dropped },
      loaded.unwrap(),
      next,
      ctx,
      where,
      drop.features,
    )
  },
})

const operationMove = defineCommand({
  kind: 'document',
  name: 'design.operation.move',
  summary: 'Move an operation to another position; references must still point to earlier ones.',
  title: () => 'Move operation',
  machine: false,
  args: z.object({
    ...OpArg,
    toIndex: z.number().int().min(0).describe('New 0-based position in operation list'),
  }),
  result: z.object({ warnings: Warnings }),
  run(draft, args, ctx) {
    const where = 'design.operation.move'
    const loaded = load(draft, args.partId, where)
    if (loaded.isErr()) return loaded
    const { part, stock } = loaded.unwrap()
    const index = findOperation(part, args.operationId, undefined, where)
    if (index.isErr()) return index
    const from = index.unwrap()
    const owned = refuseOwned(loaded.unwrap(), from, where, true)
    if (owned.isErr()) return owned
    if (args.toIndex >= part.operations.length)
      return fail('input.malformed', 'toIndex is past the end of the operation list', {
        issues: [
          {
            path: ['toIndex'],
            rule: 'range',
            message: `must be at most ${part.operations.length - 1}`,
            params: { max: part.operations.length - 1 },
          },
        ],
        where,
      })
    if (from === args.toIndex) return withWarnings({}, loaded.unwrap(), part.operations, ctx, where)
    const moving = [...part.operations]
    const [moved] = moving.splice(from, 1)
    moving.splice(args.toIndex, 0, moved!)
    const next = moving
    const resynced = next.some((o, k) => o !== moving[k])
    const split = splitFeature(
      next,
      args.toIndex,
      args.toIndex + 1,
      where,
      loaded.unwrap().features,
    )
    if (split.isErr()) return split
    const refs = checkReferences(next, stock, part.planes)
    if (refs.isErr())
      return Err(refs.unwrapErr().withContext(where, { operationId: args.operationId }))
    if (resynced) writeOperations(draft, args.partId, next)
    else {
      const list = draft.parts[args.partId]!.operations
      const [dto] = list.splice(from, 1)
      list.splice(args.toIndex, 0, dto!)
    }
    return withWarnings({}, loaded.unwrap(), next, ctx, where)
  },
})

/**
 * `input.malformed` (`insideFeature`) when the unit at `[start, end)` of `ops` (a moved operation
 * or block) sits inside another feature's block: a block stays contiguous (features.md § Order
 * and references).
 */
export function splitFeature(
  ops: readonly Operation[],
  start: number,
  end: number,
  where: string,
  features: readonly LoadedFeature[] = [],
): AppResult<void> {
  // spans (nested operations plus the block, F5) count as their feature
  const units = spanUnits(ops, features)
  const before = start > 0 ? units[start - 1] : undefined
  const after = end < ops.length ? units[end] : undefined
  if (before === undefined || before !== after) return Ok(undefined)
  return fail('input.malformed', `position ${start} is inside feature ${before}`, {
    issues: [
      {
        path: ['toIndex'],
        rule: 'insideFeature',
        message: `inside feature ${before}: move before or after it`,
        params: { featureId: before },
      },
    ],
    where,
  })
}

// ── queries ───────────────────────────────────────────────────────────────────────────────

const partList = defineQuery({
  name: 'design.part.list',
  summary: 'List the parts of the project with their ids.',
  args: z.object({}),
  result: z.object({
    parts: z.array(
      z.object({
        id: PartIdSchema,
        name: z.string(),
        // a split piece (split parts 4a): its source and number
        derivedFrom: DerivedFromDtoSchema.optional(),
      }),
    ),
  }),
  run(doc) {
    return Ok({
      parts: Object.values(doc.parts).map((p) => ({
        id: p.id,
        name: p.name,
        ...(p.derivedFrom === undefined ? {} : { derivedFrom: p.derivedFrom }),
      })),
    })
  },
})

/**
 * DF890: the part as `design.part.get` gives it: each plane carries `toward` (the edge it falls
 * toward, the hinge's opposite) beside the stored `hinge`. Not stored; a part read back drops it.
 * Doc: docs/plans/proposal-plane-placement.md#agent-api
 */
const PartGetDtoSchema = PartDtoSchema.extend({
  planes: z.array(UserPlaneDtoSchema.extend({ toward: z.enum(PLANE_HINGES) })).optional(),
})

const withToward = (part: PartDTO): z.output<typeof PartGetDtoSchema> => {
  const { planes, ...rest } = part
  return planes === undefined
    ? rest
    : { ...rest, planes: planes.map((p) => ({ ...p, toward: oppositeEdge(p.hinge) })) }
}

const partGet = defineQuery({
  name: 'design.part.get',
  summary: 'Get a part with its operations and its stock snapshot.',
  args: z.object(PartArg),
  result: z.object({
    part: PartGetDtoSchema,
    stock: SnapshotDtoSchema,
    neighbours: z
      .array(z.object({ id: PartIdSchema, name: z.string(), frame: PartFrameDtoSchema.optional() }))
      .optional()
      .describe('PF5: the other parts on its shared stock (part.workpiece); absent = own stock'),
  }),
  run(doc, args) {
    const part = Object.hasOwn(doc.parts, args.partId) ? doc.parts[args.partId] : undefined
    if (part === undefined) return unknownPart(args.partId, 'design.part.get')
    const stock = Object.hasOwn(doc.snapshots, part.stock) ? doc.snapshots[part.stock] : undefined
    if (stock === undefined)
      return fail('input.malformed', `stock snapshot ${part.stock} is missing`, {
        where: 'design.part.get',
      })
    const neighbours =
      part.workpiece === undefined
        ? []
        : partsOnWorkpiece(doc, part.workpiece)
            .filter((p) => p.id !== part.id)
            .map((p) => ({
              id: p.id,
              name: p.name,
              ...(p.frame === undefined ? {} : { frame: p.frame }),
            }))
    return Ok({
      part: withToward(part),
      stock,
      ...(neighbours.length === 0 ? {} : { neighbours }),
    })
  },
})

/**
 * The sharp inside corners of every operation with corner reliefs, relieved or not, for agents to
 * pick from; none when the part does not resolve (its own errors say why).
 */
function relievedCorners(
  doc: ProjectDoc,
  part: PartDTO,
  region2d: Region2dPort | undefined,
): z.output<typeof RelievedCorner>[] {
  if (!part.operations.some((o) => (o.kind === 'pocket' || o.kind === 'profile') && o.reliefs))
    return []
  const loaded = loadEnabledPart(doc, part.id, 'design.operation.list')
  if (loaded.isErr()) return []
  const l = loaded.unwrap()
  const input = toGeometryInput(l.part, l.stock, region2d, l.snapshots)
  if (input.isErr()) return []
  return input.unwrap().operations.flatMap((g) =>
    (g.kind === 'pocket' || g.kind === 'profile') && g.relief !== undefined
      ? insideCorners(g).map((c) => {
          const r = g.relief!.corners.find((x) => x.index === c.index)
          return {
            operation: g.id,
            index: c.index,
            at: [to3(c.at[0]), to3(c.at[1])] as [number, number],
            ...(r === undefined ? {} : { kind: g.relief!.kind }),
            ...(r?.wall === undefined ? {} : { wall: r.wall }),
          }
        })
      : [],
  )
}

const to3 = (v: number): number => Number(v.toFixed(3))

const RelievedCorner = z.object({
  operation: z.string(),
  index: z.number(),
  at: z.tuple([z.number(), z.number()]),
  kind: z.enum(RELIEF_KINDS).optional(),
  wall: z.enum(['a', 'b']).optional(),
})

const operationList = defineQuery({
  name: 'design.operation.list',
  summary: 'List the operations of a part in design order.',
  args: z.object(PartArg),
  result: z.object({
    operations: z.array(OperationDtoSchema),
    disabled: z
      .array(z.string())
      .optional()
      .describe('Off: switched off or depending on a switched-off item (DF106); absent = none'),
    notes: NotesDtoSchema.optional().describe('Markdown notes by operation or feature id'),
    reliefs: z
      .array(RelievedCorner)
      .optional()
      .describe(
        'The inside corners of operations with corner reliefs (index for corners, [u, v] on the face in mm); no kind = not relieved',
      ),
  }),
  run(doc, args, ctx) {
    const part = Object.hasOwn(doc.parts, args.partId) ? doc.parts[args.partId] : undefined
    if (part === undefined) return unknownPart(args.partId, 'design.operation.list')
    const state = disabledState(part)
    const off = [...state.features, ...state.operations]
    const reliefs = relievedCorners(doc, part, ctx.services.region2d)
    return Ok({
      operations: part.operations,
      ...(part.notes === undefined ? {} : { notes: part.notes }),
      ...(off.length === 0 ? {} : { disabled: off }),
      ...(reliefs.length === 0 ? {} : { reliefs }),
    })
  },
})

/** Rules against the operation's own tool: Apply may swap an unlocked tool and clear them. */
const TOOL_RULES: ReadonlySet<string> = new Set(['dfm.toolUnfit', 'dfm.toolNotInLibrary'])

/**
 * Operations of a part whose tool Apply chooses again: unlocked, with a pending change (a new
 * part or a changed stock: all of them; a shape: the operations using it), as the
 * `design.toolAutoChoice` hook targets them (docs/architecture/apply.md#queries-for-pending-state).
 */
function choosesAgain(
  part: {
    readonly operations: readonly {
      readonly id: string
      readonly toolLocked?: boolean | undefined
      readonly shape?: unknown
    }[]
  },
  partId: string,
  pending: readonly PendingChange[],
): Set<string> {
  const out = new Set<string>()
  for (const c of pending) {
    if (c.kind !== 'design' || c.partId !== partId) continue
    for (const id of designChangeTargets(part, c)) out.add(id)
  }
  for (const op of part.operations) if (op.toolLocked === true) out.delete(op.id)
  return out
}

interface KeptWarnings {
  readonly doc: ProjectDoc
  readonly from: readonly unknown[]
  readonly warnings: ReturnType<typeof partWarnings>
}
let keptWarnings: readonly KeptWarnings[] = []
/** Parts held: an open project's few, and those of the last undo. */
const KEPT_WARNINGS = 8

/**
 * DF1260: a part's own checks, kept while nothing of the document but its plans changes: every
 * Apply after a plan edit asks for them. Only for a committed document, whose records never change.
 */
function keptBesidePlans(
  doc: ProjectDoc,
  from: readonly unknown[],
  port: Region2dPort | undefined,
  compute: () => KeptWarnings['warnings'],
): KeptWarnings['warnings'] {
  if (!isFrozenRecord(doc)) return compute()
  const fields = (Object.keys(doc) as (keyof ProjectDoc)[]).filter((k) => k !== 'plans')
  const known = keptWarnings.find(
    (k) =>
      fields.every((f) => k.doc[f] === doc[f]) &&
      Object.keys(k.doc).length === Object.keys(doc).length &&
      k.from.every((x, i) => x === from[i]),
  )
  if (known !== undefined) return known.warnings
  return keepUnlessTrapped(port, compute, (warnings) => {
    keptWarnings = [{ doc, from, warnings }, ...keptWarnings].slice(0, KEPT_WARNINGS)
  })
}

const warningList = defineQuery({
  name: 'design.warning.list',
  summary:
    "List a part's DFM warnings: parameters and tools (whole library) now, geometry once evaluated.",
  args: z.object(PartArg),
  result: z.object({
    warnings: z
      .array(
        z.intersection(
          DfmWarningSchema,
          z.object({
            pendingApply: z
              .literal(true)
              .exactOptional()
              .describe('May change on Apply: a check against an unlocked tool chosen again'),
          }),
        ),
      )
      .describe('In design order; geometry ones only when done'),
    dismissed: z
      .array(DfmWarningSchema)
      .optional()
      .describe('Differences from the model that a plan of the part has dismissed'),
    modelMatch: z
      .literal('pending')
      .optional()
      .describe('Not compared with the reference model yet: design.part.evaluate does'),
    construction: ConstructionSchema,
    evaluation: EvaluationStatusSchema,
    error: EvaluationErrorSchema.optional(),
  }),
  run(doc, args, ctx) {
    const where = 'design.warning.list'
    const library = ctx.services.library
    if (library === undefined)
      return fail('internal.unexpected', 'no library service configured', { where })
    const loaded = loadEnabledPart(doc, args.partId, where)
    if (loaded.isErr()) return loaded
    const { part, stock, units, features, dto, neighbours } = loaded.unwrap()
    const state = ctx.services.evaluations?.state(doc, args.partId) ?? { status: 'pending' }
    const again = choosesAgain(doc.parts[args.partId]!, args.partId, ctx.apply?.pending() ?? [])
    const port = ctx.services.region2d
    const from = [args.partId, library, library.version, port]
    return keptBesidePlans(doc, from, port, () =>
      partWarnings(
        part,
        stock,
        units,
        libraryTools(library),
        doc.snapshots,
        port,
        features,
        dto.shapes,
        neighbours,
      ).map((own) => [...own, ...misplacedWarnings(doc, args.partId, port)]),
    )
      .map((warnings) => {
        const r = warningsWithEvaluation(doc, args.partId, warnings, state)
        // only what is known: `design.part.evaluate` measures
        const match = currentModelMatch(doc, args.partId, ctx.services, false)
        const models = designModelFindings(doc, args.partId, match)
        return {
          ...r,
          ...(models.dismissed.length === 0 ? {} : { dismissed: models.dismissed }),
          ...(match.state === 'pending' ? { modelMatch: 'pending' as const } : {}),
          warnings: [
            ...r.warnings.map((w) =>
              TOOL_RULES.has(w.code) && again.has(w.operation)
                ? { ...w, pendingApply: true as const }
                : w,
            ),
            // split findings (split parts 4a) after the part's own
            ...(dto.split === undefined ? [] : splitWarnings(doc, loaded.unwrap(), ctx.services)),
            ...models.active,
          ],
        }
      })
      .mapErr((e) => e.withContext(where))
  },
  // DF630: DFM warnings computed through a 2D-library trap are not shown: the evaluation failed
  trapped: (e) => ({
    warnings: [],
    construction: [],
    evaluation: 'failed' as const,
    error: e.toWireData(),
  }),
})

/**
 * A Line (engraved-patterns.md E1): named shapes placed as a pocket's, a constant depth or
 * `{ start, end }`. A plan copy's update shares the other kinds' `depth` (a string: constant).
 */
const lineSpec: KindSpec<typeof lineParams, Line> = {
  kind: 'line',
  params: lineParams,
  required: ['paths'],
  addListed: { tabs: LINE_TABS_LISTED },
  updateListed: {
    paths: listedAs('array', 'design.line.add paths'),
    depth: z.unknown().describe('As design.line.add depth'),
    tabs: listedAs('object', 'design.line.add tabs'),
  },
  build: (a, prev, { f, id, name, ops, stock }) => {
    const on = a.on ?? prev?.on ?? defaultOn(ops)
    const depth = lineDepthOf(f, a.depth, prev?.depth)
    // DF1198: through is a Cut; a Cut stays one until `cut: false`
    if (a.cut === false && depth.kind === 'through')
      f.refuse('cut', 'lineThroughCut', 'a through Line is cut: give it a depth to engrave it')
    const cut = depth.kind === 'through' || (a.cut ?? isCutLine(prev))
    const paths = a.paths === undefined ? prev!.paths : a.paths.map((p, i) => f.linePath(p, i))
    // LC4: tabs go with what they hold: no longer through, or one open Straight / Arc
    const holds = depth.kind === 'through' && !paths.some(isInlinePath)
    return {
      kind: 'line',
      id,
      name,
      generalTolerance: prev?.generalTolerance ?? NO_TOLERANCE,
      on,
      paths,
      depth,
      ...(cut ? { cut: true as const } : {}),
      blend:
        a.blend === undefined
          ? (prev?.blend ?? None)
          : a.blend === null
            ? None
            : Some(f.q('blend', 'length', a.blend)),
      // a split piece's cell stays through an edit of the piece's copy
      within: prev?.within ?? None,
      ...lineTabsOf(f, a.tabs, holds ? prev?.tabs : undefined, on, ops, stock),
    }
  },
}

/**
 * A Line's tabs from their arg (null: none), else `prev`'s. Doc: docs/modes/engraved-patterns.md#implementation-lc-3
 */
function lineTabsOf(
  f: Fields,
  a: z.output<typeof lineParams.tabs> | undefined,
  prev: LineTabs | undefined,
  on: string,
  ops: readonly Operation[],
  stock: Stock | undefined,
): { tabs?: LineTabs } {
  if (a === null || (a === undefined && prev === undefined)) return {}
  return {
    tabs: {
      count: f.pick('tabs.count', 'scalar', a?.count, prev?.count, 'tabCount'),
      width: f.pick('tabs.width', 'length', a?.width, prev?.width, 'tabWidth'),
      thickness: tabThickness(f, a?.thickness, prev?.thickness, on, ops, stock),
    },
  }
}

/** A Line's depth from its arg, else `prev`, else `fallback()` (default: the constant default). */
export function lineDepthOf(
  f: Fields,
  a: z.output<typeof LineDepthArg> | null | undefined,
  prev: LineDepth | undefined,
  fallback: () => LineDepth = () => ({
    kind: 'constant',
    depth: f.pick('depth', 'length', undefined, undefined, 'lineDepth'),
  }),
): LineDepth {
  if (a === undefined || a === null) return prev ?? fallback()
  // DF147 SL3: through the stock (engraved-patterns.md § Cutting the part out along a line)
  if (a === 'through') return { kind: 'through' }
  if (typeof a === 'string') return { kind: 'constant', depth: f.q('depth', 'length', a) }
  if ('min' in a)
    return {
      kind: 'levels',
      min: f.q('depth.min', 'length', a.min),
      max: f.q('depth.max', 'length', a.max),
    }
  return {
    kind: 'ramp',
    start: f.q('depth.start', 'length', a.start),
    end: f.q('depth.end', 'length', a.end),
  }
}

/**
 * DF234 LZ7: a mark, drawn by the plan's laser pass; no depth and no tool.
 * Doc: docs/modes/design-mark.md#model
 */
const markSpec: KindSpec<typeof markParams, Mark> = {
  kind: 'mark',
  params: markParams,
  required: ['shape'],
  addListed: { shape: listedAs('object', 'design.pocket.add shape'), anchor: ANCHOR_LISTED },
  updateListed: { shape: listedAs('object', 'design.pocket.add shape'), anchor: ANCHOR_LISTED },
  build: (a, prev, { f, id, name, ops }) => ({
    kind: 'mark',
    id,
    name,
    generalTolerance: prev?.generalTolerance ?? NO_TOLERANCE,
    on: a.on ?? prev?.on ?? defaultOn(ops),
    // a rectangle's corners are sharp unless given: the laser has no radius to leave
    shape: f.placedShape(
      a.shape?.kind === 'rectangle' && a.shape.cornerRadius === undefined && a.shape.round !== true
        ? { ...a.shape, cornerRadius: '0' }
        : a.shape,
      a.anchor,
      prev?.shape,
    ),
    fill: a.fill ?? prev?.fill ?? false,
  }),
}

/**
 * DF1359: a surface finish: no depth and no tool; `shape: null` is the whole face again.
 * Doc: docs/modes/surface-finish.md#agent-api
 */
const surfaceFinishSpec: KindSpec<typeof surfaceFinishParams, SurfaceFinish> = {
  kind: 'surfaceFinish',
  params: surfaceFinishParams,
  required: [],
  // callable, not in tools/list (its budget): the primer names it
  unlisted: true,
  build: (a, prev, { f, id, name, ops }) => {
    const before = prev?.finish
    // an angle alone means a brushed finish: the only one that has one
    const look =
      a.finish?.kind ?? (a.finish?.angle === undefined ? (before?.kind ?? 'perlage') : 'brushed')
    if (look === 'perlage' && a.finish?.angle !== undefined)
      f.issue('finish.angle', 'notForKind', 'perlage has no grain')
    const shape =
      a.shape === null || (a.shape === undefined && prev?.shape === undefined)
        ? undefined
        : f.placedShape(
            // sharp corners unless given: nothing is cut that a tool's radius would limit
            a.shape?.kind === 'rectangle' &&
              a.shape.cornerRadius === undefined &&
              a.shape.round !== true
              ? { ...a.shape, cornerRadius: '0' }
              : a.shape,
            a.anchor,
            prev?.shape,
          )
    return {
      kind: 'surfaceFinish',
      id,
      name,
      generalTolerance: prev?.generalTolerance ?? NO_TOLERANCE,
      on: a.on ?? prev?.on ?? defaultOn(ops),
      ...(shape === undefined ? {} : { shape }),
      finish:
        look === 'perlage'
          ? { kind: look }
          : {
              kind: look,
              angle: f.pick(
                'finish.angle',
                'angle',
                a.finish?.angle,
                before?.kind === 'brushed' ? before.angle : undefined,
                'finishAngle',
              ),
            },
    }
  },
}

const KIND_SPECS = {
  facing: facingSpec,
  pocket: pocketSpec,
  drilling: drillingSpec,
  profile: profileSpec,
  chamfer: chamferSpec,
  line: lineSpec,
  mark: markSpec,
  surfaceFinish: surfaceFinishSpec,
} as const

type AnyParamKey =
  | keyof typeof facingParams
  | keyof typeof pocketParams
  | keyof typeof drillingParams
  | keyof typeof profileParams
  | keyof typeof chamferParams

/**
 * The parameter args of `design.<kind>.update` for every kind, all optional (equal names share
 * one schema). Used by `plan.design.operation.update` (docs/modes/plan-v0.1.md#plans-are-snapshots).
 */
export const OPERATION_UPDATE_ARGS = {
  name: NameArg.optional(),
  generalTolerance: ToleranceArg.optional(),
  // equal names keep the last kind's schema; the chamfer adds `angle` and `width` (its edge is
  // not re-pointed from a plan; `depth` shares the other kinds')
  ...Object.fromEntries(
    Object.values(KIND_SPECS)
      // a Line's `paths` and `{ start, end }` are not edited from a plan (its `depth` string is);
      // a mark's `fill` neither (its shape shares the pocket's args; tools/list budget)
      // nor a surface finish's (its shape may be null)
      .filter(
        (spec) =>
          spec.kind !== 'chamfer' &&
          spec.kind !== 'line' &&
          spec.kind !== 'mark' &&
          spec.kind !== 'surfaceFinish',
      )
      .flatMap((spec) =>
        Object.entries(spec.params).map(([k, schema]) => [k, (schema as z.ZodType).optional()]),
      ),
  ),
  angle: chamferParams.angle.optional(),
  width: chamferParams.width.optional(),
  // E4b: a plan copy's chamfer takes its chosen loops and corner lift too (E4a gap)
  loops: chamferParams.loops.optional(),
  cornerLift: chamferParams.cornerLift.optional(),
  edgeSide: chamferParams.edgeSide.optional(),
} as unknown as {
  name: z.ZodOptional<typeof NameArg>
  generalTolerance: z.ZodOptional<typeof ToleranceArg>
} & { [K in AnyParamKey]: z.ZodOptional<z.ZodType> }

/**
 * Updates any operation of a loaded part with the rules of `design.<its kind>.update`, so a
 * plan's design snapshot is edited exactly like the design. Parameters of another kind are
 * `input.malformed` (rule `notForKind`). Returns all operations; writes nothing.
 */
export function updateOperation(
  loaded: LoadedPart,
  operationId: string,
  args: Readonly<Record<string, unknown>>,
  where: string,
  port?: Region2dPort,
): AppResult<readonly Operation[]> {
  const found = findOperation(loaded.part, operationId, undefined, where)
  if (found.isErr()) return found
  const kind = loaded.part.operations[found.unwrap()]!.kind
  const spec = KIND_SPECS[kind] as unknown as KindSpec<z.ZodRawShape, Operation>
  const allowed = new Set(['name', 'generalTolerance', ...Object.keys(spec.params)])
  const foreign = Object.keys(args).filter((k) => args[k] !== undefined && !allowed.has(k))
  if (foreign.length > 0)
    return fail('input.malformed', `${foreign.join(', ')}: not a parameter of a ${kind}`, {
      issues: foreign.map((k) => ({
        path: [k],
        rule: 'notForKind',
        message: `not a parameter of a ${kind} operation`,
      })),
      where,
    })
  return applyUpdate(spec, loaded, operationId, args as UpdateArgs<z.ZodRawShape>, where, port)
}

export const DESIGN_COMMANDS: readonly AnyCommand[] = [
  partAdd,
  partUpdate,
  cutMarksUpdate,
  partRemove,
  ...kindCommands(facingSpec),
  ...kindCommands(pocketSpec),
  ...kindCommands(drillingSpec),
  ...kindCommands(profileSpec),
  ...kindCommands(chamferSpec, true),
  ...kindCommands(lineSpec, true),
  // a mark has no tool (docs/modes/design-mark.md#model)
  ...kindCommands(markSpec, true),
  ...kindCommands(surfaceFinishSpec, true),
  operationRemove,
  operationMove,
  partEvaluate,
]

export const DESIGN_QUERIES: readonly QueryDef[] = [partList, partGet, operationList, warningList]
