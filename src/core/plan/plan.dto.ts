/**
 * Persisted shape of a plan (record `plans/<id>.json`): status, design snapshot, own library
 * copies, setups and plan operations. Shape only; rules live in the plan module.
 * Doc: docs/modes/plan-v0.1.md#plan-record, docs/modes/plan-v0.1.md#plans-are-snapshots
 */
import { z } from 'zod'
import {
  OperationDtoSchema,
  PartDtoSchema,
  PartFrameDtoSchema,
  PartIdSchema,
  OperationIdSchema,
  RECORD_ID_PATTERN,
  type OperationKind,
} from '../design/part.dto'
import { DIRECTIONS as FACE_DIRECTIONS } from '../geometry/face'
import { PLANE_ID_PATTERN } from '../geometry/plane'
import { NAME_MAX, quantityDto } from '../library/item'
import { LASER_PASSES_MAX, LASER_TEXT_MAX } from '../library/laser.dto'
import { FeedsLevelSchema } from '../library/machine.dto'
import { LOAD_MAX, LOAD_MIN, LOAD_STEP } from '../feeds-speeds/levels'
import { SnapshotDtoSchema } from '../library/snapshot'
import { NotesDtoSchema } from '../design/notes'
import { VariablesDtoSchema } from '../design/variables'
import { RETRACTIONS } from '../toolpath/links'
import { MARGIN_SIDES, type MarginSide } from '../toolpath/slope-finish'
import {
  AidDtoSchema,
  ALIGNMENT_POINTS_MAX,
  AlignmentPointDtoSchema,
  SetupZeroDtoSchema,
  ZERO_LIMIT_MM,
} from './alignment.dto'
import { PRESET_NAME_MAX } from '../library/tool.dto'
import { PROVENANCES } from '../library/cutting-preset.dto'
import type { Quantity } from '../quantity/quantity'
import type { QuantityDTO } from '../quantity/quantity.dto'
import { WorkholdingItemDtoSchema } from './workholding/items'
import { hasOwnTool, OVERRIDABLE, ownsTool, typeKeys } from './passes/fields'
import { COVER_PATTERNS } from './passes/cover'
import { PASS_TYPES, type LaserWorkType } from './passes/model'
import { TileDtoSchema } from './tiling.dto'

export type LengthDTO = QuantityDTO & { kind: 'length' }

/** DTO of a length quantity (the kind is a model invariant, so the narrow type holds). */
export const lengthDTO = (q: Quantity): LengthDTO => q.toDTO() as LengthDTO

const length = () => quantityDto('length')

/** Plan ids, setup ids and plan operation ids are file-name safe like part ids; no description (the primer names ids once, llm-api.md#schemas). */
export const PlanIdSchema = z.string().regex(RECORD_ID_PATTERN)
export const PlanRecordIdSchema = z.string().regex(RECORD_ID_PATTERN)

/**
 * A plan operation, or (Plan workbench PW7) one of its passes (`<planOperationId>.<type>`): where
 * `run.job.start { from }` resumes. Agents pass back ids from results (not listed, A8).
 */
export const OPERATION_OR_PASS_PATTERN = /^[A-Za-z0-9_-]{1,128}(\.[a-zA-Z]{1,16})?$/

/** docs/modes/plan-v0.1.md#plan-status */
export const PLAN_STATUSES = ['draft', 'settledDesign', 'finalized', 'inUse', 'archived'] as const
export type PlanStatus = (typeof PLAN_STATUSES)[number]
export const PlanStatusSchema = z.enum(PLAN_STATUSES).describe('Plan status')

/**
 * The plan's copy of one part. `taken` is the part as copied from the design (its `hash` is the
 * hash of `taken`); `part` is the plan's version, which differs only by plan-only edits
 * (`plan.design.operation.update`), so `editedInPlan` is derived by comparing the two.
 * `part.stock` is the id of the stock copy in the plan's `snapshots`.
 */
/**
 * Stock and part PF6: one part of a plan of several parts on one shared stock, its enabled copy as
 * taken (in its own frame and ids); the plan's `part` is their merged part (plan-parts.ts).
 * Doc: docs/plans/proposal-stock-and-part.md#implementation-pf6
 */
export const PlanPartDtoSchema = z.object({
  id: PartIdSchema,
  taken: PartDtoSchema,
})
export type PlanPartDTO = z.output<typeof PlanPartDtoSchema>

/** PF6 (DF917): a part on the plan's shared stock the plan leaves out: its frame is a keep-out. */
export const PlanOtherPartDtoSchema = z.object({
  id: PartIdSchema,
  name: z.string().min(1).max(NAME_MAX),
  frame: PartFrameDtoSchema.optional(),
})
export type PlanOtherPartDTO = z.output<typeof PlanOtherPartDtoSchema>

export const DesignSnapshotDtoSchema = z.object({
  partId: PartIdSchema,
  takenAt: z.iso.datetime({ offset: true }).describe('When the design was copied'),
  hash: z.string().min(1).describe('Hash of `taken` (stable JSON)'),
  taken: PartDtoSchema.describe('The part as copied from the design'),
  part: PartDtoSchema.describe("The plan's version of the part (plan-only edits applied)"),
  // DF697: docs/modes/plan-v0.1.md#the-plans-stock-copy-df697
  stock: SnapshotDtoSchema.optional().describe(
    "The part's stock as taken, once the plan's own copy was updated from the library alone; absent = the copy is as taken",
  ),
  // FR7: docs/modes/variables.md#plans
  variables: VariablesDtoSchema.optional().describe(
    'The project variables as taken, so a plan-only edit evaluates; absent = none',
  ),
  // PF6: docs/plans/proposal-stock-and-part.md#implementation-pf6
  parts: z
    .array(PlanPartDtoSchema)
    .min(2)
    .optional()
    .describe('Parts planned together, in order; absent = the one part partId'),
  others: z
    .array(PlanOtherPartDtoSchema)
    .min(1)
    .optional()
    .describe('Parts on the shared stock left out: keep-outs; absent = none'),
})
export type DesignSnapshotDTO = z.output<typeof DesignSnapshotDtoSchema>

/** The five feeds-and-speeds fields (docs/modes/plan-v0.1.md#feeds-and-speeds). */
export const FEED_FIELDS = [
  'spindleSpeed',
  'feedRate',
  'plungeRate',
  'stepdown',
  'stepover',
] as const
export type FeedField = (typeof FEED_FIELDS)[number]

/**
 * The feeds fields an operation kind takes (an override of another is `notForKind`): a drilling
 * and a chamfer have no stepdown or stepover (their passes follow from the strategy and the tool;
 * hardening DF142, TG #490: the Plan inspector offers only these). DF959: a chamfer's `rough` pass
 * (`passType`) mills terraces with a flat end mill: it takes both
 * (docs/modes/edge-chamfers.md#the-roughings-feeds-df959). DF1338: a groove's one-sided chamfer
 * (`oneSided`) has a stepdown, for a groove that is still solid
 * (docs/architecture/feeds-speeds.md#a-chamfer-in-a-solid-slot-hardening-df1338).
 */
export function feedFieldsOf(
  kind: string,
  passType?: string,
  oneSided = false,
): readonly FeedField[] {
  if (kind === 'chamfer' && passType !== 'rough' && oneSided)
    return ['spindleSpeed', 'feedRate', 'plungeRate', 'stepdown']
  return kind === 'drilling' || (kind === 'chamfer' && passType !== 'rough')
    ? ['spindleSpeed', 'feedRate', 'plungeRate']
    : FEED_FIELDS
}

export const OverridesDtoSchema = z
  .object({
    spindleSpeed: quantityDto('spindleSpeed').optional(),
    feedRate: quantityDto('feedRate').optional(),
    plungeRate: quantityDto('feedRate').optional(),
    stepdown: length().optional(),
    stepover: length().optional(),
  })
  .describe(
    'Per-operation feeds-and-speeds values entered by the user; they win over preset and calculator',
  )
export type OverridesDTO = z.output<typeof OverridesDtoSchema>

export const DIRECTIONS = ['climb', 'conventional'] as const
export const FACING_PATTERNS = ['zigzag', 'oneWay'] as const
/** FP1 (docs/modes/covering-finish.md): a facing's floor pass also has the covering patterns. */
export const FLOOR_PATTERNS = [...FACING_PATTERNS, ...COVER_PATTERNS] as const
export type FloorPattern = (typeof FLOOR_PATTERNS)[number]
export const FACING_AXES = ['x', 'y'] as const
export const POCKET_ENTRIES = ['helix', 'ramp', 'plunge'] as const
export const PROFILE_ENTRIES = ['ramp', 'plunge'] as const
/** Chamfer (v0.4 T1); absent = auto (plunge when DC covers the chamfer, else contour). */
export const CHAMFER_ENTRIES = ['plunge', 'contour'] as const
/** Every stored `entry` value; which ones a kind takes is checked in strategy.ts. */
export const ENTRIES = ['helix', 'ramp', 'plunge', 'contour'] as const
export const DRILL_CYCLES = ['simple', 'peck', 'chipBreak', 'helix'] as const
/** A wall finishing pass's spring pass (PW6): `on` repeats the last finishing level once. */
export const SPRING_PASS = ['off', 'on'] as const
/**
 * A pocket's clearing (AC1, docs/plans/proposal-adaptive-clearing.md#ac1-implementation-notes):
 * offset rings (the default) or adaptive (engagement held at the stepover).
 */
export const CLEARINGS = ['offset', 'adaptive'] as const
/**
 * AC4b: adaptive passes both ways (`on`: a pass that ends with material on its other side is
 * followed by a conventional return at half the optimal load instead of a link back), else one
 * way (docs/plans/proposal-adaptive-clearing.md#ac4b-implementation-notes).
 */
export const BOTH_WAYS = ['off', 'on'] as const
/** A pass option that is on or off. */
export const OFF_ON = ['off', 'on'] as const
/** DF1359: how a perlée spot is made; the longest dwell of a touch (s). */
export const SPOT_MOTIONS = ['swirl', 'touch'] as const
export const SPOT_DWELL_MOST = 2
/** DF891: the sides a slope finish's pass margin applies to (toolpath/slope-finish.ts). */
export { MARGIN_SIDES, type MarginSide }
/**
 * DF256: a facing's toolpath clipped to the machine's work area on X, Y or both (machine axes):
 * the overshoot (and the rows) stop at the reach less a safety margin; `off` (the default) keeps
 * the fixed overshoot (docs/modes/plan-v0.1.md#overshoot-clipped-to-the-work-area-df256).
 */
export const WORK_AREA_CLIPS = ['off', 'x', 'y', 'xy'] as const
/**
 * PW13: the walls pass's lead-in/out (docs/plans/proposal-plan-workbench.md#implementation-pw13):
 * `arc` (the default, DF220 A2: tangent arcs, else straight, else none), `line` (straight leads
 * along the normal only) or `none` (the tool goes down on the wall ring).
 */
export const LEADS = ['arc', 'line', 'none'] as const
/**
 * PW13: a pocket clearing's order over its separate regions: `depth` (the default: every region at
 * one level, then the next level) or `region` (each region down to its floor before the next).
 */
export const CUT_ORDERS = ['depth', 'region'] as const

/**
 * The strategy parameters the user set (sparse: an omitted one takes its default when the plan
 * is evaluated, docs/modes/plan-v0.1.md#pass-strategies-v01). Which keys a kind accepts is in
 * strategy.ts. `stepover`/`stepdown` are feeds fields (`overrides`), not strategy parameters.
 */
export const StrategyDtoSchema = z
  .object({
    direction: z.enum(DIRECTIONS).optional(),
    pattern: z.enum(FACING_PATTERNS).optional(),
    axis: z.enum(FACING_AXES).optional(),
    overshoot: length().optional(),
    workAreaClip: z.enum(WORK_AREA_CLIPS).optional(),
    entry: z.enum(ENTRIES).optional(),
    helixDiameter: length().optional(),
    rampAngle: quantityDto('angle').optional(),
    finishAllowance: length().optional(),
    finishStepdown: length().optional(),
    springPass: z.enum(SPRING_PASS).optional(),
    // PW13 (docs/plans/proposal-plan-workbench.md#implementation-pw13): absent = today's
    finishDirection: z.enum(DIRECTIONS).optional(),
    lead: z.enum(LEADS).optional(),
    leadRadius: length().optional(),
    // FR1 (docs/modes/fits.md): the walls' size adjustment, wanted minus measured; absent = 0
    sizeAdjustment: length().optional(),
    order: z.enum(CUT_ORDERS).optional(),
    helixAngle: quantityDto('angle').optional(),
    floorAllowance: length().optional(),
    // DF1002 (docs/modes/plan-v0.1.md#the-floor-levels-own-pattern-df1002): absent = `pattern`
    floorPattern: z.enum(FLOOR_PATTERNS).optional(),
    cornerRadius: length().optional(),
    clearing: z.enum(CLEARINGS).optional(),
    bothWays: z.enum(BOTH_WAYS).optional(),
    cycle: z.enum(DRILL_CYCLES).optional(),
    peckDepth: length().optional(),
    chipBreakBack: length().optional(),
    peckDecrement: length().optional(),
    minPeck: length().optional(),
    helixPitch: length().optional(),
    breakthrough: length().optional(),
    // PW8: a roughing pass's stock to leave (docs/plans/proposal-plan-workbench.md#implementation-pw8)
    stockRadial: length().optional(),
    stockAxial: length().optional(),
    // PW14: a decorative pass's (docs/plans/proposal-plan-workbench.md#implementation-pw14)
    depthMax: length().optional(),
    depthMin: z.number().min(0).max(100).optional(),
    pitch: length().optional(),
    scallop: length().optional(),
    // DF886: a chamfer's V-bit point below the bevel (docs/modes/edge-chamfers.md#tip-offset-df886)
    tipOffset: length().optional(),
    // DF891: a slope finish's margin and the sides it applies to (docs/plans/proposal-pass-margins.md)
    margin: length().optional(),
    marginSides: z.array(z.enum(MARGIN_SIDES)).max(4).optional(),
    angle: quantityDto('angle').optional(),
    angle2: quantityDto('angle').optional(),
    strokeLength: length().optional(),
    strokeMin: z.number().min(0).max(100).optional(),
    overlap: z.number().min(0).max(90).optional(),
    variation: z.number().min(0).max(100).optional(),
    boundaryOffset: length().optional(),
    seed: z.number().int().min(0).max(999_999).optional(),
    // PW15 (docs/plans/proposal-plan-workbench.md#implementation-pw15)
    centreX: length().optional(),
    centreY: length().optional(),
    // FP3 (docs/modes/covering-finish.md#outline-rings)
    morph: z.number().min(0.5).max(4).optional(),
    waves: z.number().int().min(0).max(72).optional(),
    hub: length().optional(),
    spot: length().optional(),
    // DF1359 (docs/modes/surface-finish.md#touch-spots)
    spotMotion: z.enum(SPOT_MOTIONS).optional(),
    dwell: z.number().min(0).max(SPOT_DWELL_MOST).optional(),
    // DF1360: a brush pass's (docs/modes/surface-finish.md#brushed)
    press: length().optional(),
    spacing: length().optional(),
    testStrip: z.enum(OFF_ON).optional(),
    ramp: length().optional(),
    // DF234 LZ4: a laser mark's (docs/modes/alignment.md#laser-witness-marks)
    laserPreset: z.string().min(1).max(LASER_TEXT_MAX).optional(),
    power: z.number().min(0).max(100).optional(),
    speed: quantityDto('feedRate').optional(),
    passes: z.number().int().min(1).max(LASER_PASSES_MAX).optional(),
    zStepPerPass: length().optional(),
    // LZ6: a laser line's and fill's (docs/modes/laser-passes.md#parameters)
    lineInterval: length().optional(),
    overscan: length().optional(),
    outline: z.enum(OFF_ON).optional(),
    toolOut: z.enum(OFF_ON).optional(),
  })
  .describe('Pass strategy parameters set for this operation; omitted ones take defaults')
export type StrategyDTO = z.output<typeof StrategyDtoSchema>

/**
 * Where a plan operation's tool comes from (docs/modes/plan-v0.2.md#tool-resolution-from-the-design-tool-field):
 * absent on records taken before task E4, treated as `plan` (never swapped by a rebuild).
 */
export const TOOL_SOURCES = ['design', 'plan'] as const
export type ToolSource = (typeof TOOL_SOURCES)[number]

/**
 * The Z reference surface and touch-off spot the user chose for the tool run an operation starts
 * (hardening DF69, docs/modes/z-reference.md#agent-api-compact): `surface` absent = the default
 * surface with a chosen spot; `at` absent = the surface's default spot.
 */
export const ZRefDtoSchema = z.object({
  surface: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("Surface id: the setup's stock face (stock.top) or <operation id>.floor"),
  at: z
    .tuple([z.number(), z.number()])
    .optional()
    .describe('Touch-off spot X, Y in the setup WCS (mm)'),
  manual: z
    .literal(true)
    .optional()
    .describe('DF670: confirmed by the user although the rules reject it (findings warn)'),
})
export type ZRefDTO = z.output<typeof ZRefDtoSchema>

/**
 * Plan workbench PW9: where the operation drawing's dimensions were dragged, keyed
 * `<pass id>.<dimension key>` ("pocket1.clear.stepover"): the offset (mm, in the dimension's view:
 * plan X, Y or section X, Z) of the dimension line's middle from its anchor's middle. Layout
 * only: no toolpath reads it. Doc: docs/plans/proposal-plan-workbench.md#implementation-pw9
 */
export const DRAWING_KEY_MAX = 240
export const DRAWING_ENTRIES_MAX = 200
export const DRAWING_OFFSET_MAX_MM = 10_000
const DrawingOffset = z.number().finite().min(-DRAWING_OFFSET_MAX_MM).max(DRAWING_OFFSET_MAX_MM)
export const DrawingKeySchema = z
  .string()
  .min(3)
  .max(DRAWING_KEY_MAX)
  .regex(/^[^.]+(\.[^.]+)*\.[A-Za-z]+$/)
export const DrawingOffsetsDtoSchema = z
  .record(DrawingKeySchema, z.tuple([DrawingOffset, DrawingOffset]))
  .refine((r) => Object.keys(r).length <= DRAWING_ENTRIES_MAX, {
    message: `at most ${DRAWING_ENTRIES_MAX} dimension positions`,
  })
export type DrawingOffsetsDTO = z.output<typeof DrawingOffsetsDtoSchema>

export const PlanOperationDtoSchema = z
  .object({
    id: PlanRecordIdSchema.describe('Plan operation id'),
    designOperationIds: z
      .array(OperationIdSchema)
      .describe(
        'Operations of the design snapshot it machines (drillings may share one); empty for an aid',
      ),
    // alignment phase 1 (S13): an alignment aid, a plan operation without a design operation
    source: z.literal('aid').optional().describe('aid: an alignment aid (no design operation)'),
    aid: AidDtoSchema.optional().describe("The aid's parameters (source 'aid' only)"),
    tool: z.string().min(1).optional().describe("Id of the tool copy in the plan's snapshots"),
    toolSource: z
      .enum(TOOL_SOURCES)
      .optional()
      .describe(
        'design: resolved from the design tool field (re-resolved when it changes); plan: plan.tool.assign (kept)',
      ),
    designToolChanged: z
      .literal(true)
      .optional()
      .describe("A rebuild kept this plan-assigned tool although the design's tool field changed"),
    // DF945: the same on every user of the tool copy (plan/set-stickout.ts)
    stickout: length().optional().describe('Set by the user; absent = the recommended one'),
    zRef: ZRefDtoSchema.optional().describe(
      'Z reference of the tool run this operation starts; absent = the default rule',
    ),
    // tiling (docs/modes/tiling.md#tile-copies-follow-tile-1)
    tileOf: PlanRecordIdSchema.optional().describe(
      'A tile copy: the id of the operation in tile 1 it follows',
    ),
    // PW9: the drawing's dragged dimension positions (layout only)
    drawing: DrawingOffsetsDtoSchema.optional().describe(
      'Drawing dimension offsets (mm) by <passId>.<dimKey>',
    ),
  })
  .superRefine((op, ctx) => {
    // an aid has parameters and no design operation; every other plan operation has one or more
    const aid = op.source === 'aid'
    if (aid !== (op.aid !== undefined))
      ctx.addIssue({ code: 'custom', path: ['aid'], message: "an aid needs source 'aid' and aid" })
    if (aid ? op.designOperationIds.length > 0 : op.designOperationIds.length === 0)
      ctx.addIssue({
        code: 'custom',
        path: ['designOperationIds'],
        message: aid ? 'an aid machines no design operation' : 'at least one design operation',
      })
  })
export type PlanOperationDTO = z.output<typeof PlanOperationDtoSchema> & {
  /** In a plan's machining view only, never stored: the laser's work (passes/laser.ts). */
  readonly laser?: LaserWork
  /** In a plan's machining view only, never stored: its passes are marked as cut (DF1187). */
  readonly cutPass?: true
}

/** What a machining-view operation of a `laserLine` or `laserFill` pass draws. */
export interface LaserWork {
  readonly type: LaserWorkType
  /** The stored plan operation the pass belongs to. */
  readonly of: string
  /** Its label, for messages and the program's comments. */
  readonly label: string
  /** Its design operations: the lines, the outline or the area. */
  readonly designOperationIds: readonly string[]
  readonly kind: OperationKind
  /** `true`: drawn instead of the cut, on the surface the cut would start from. */
  readonly instead: boolean
  /** Why it can't be drawn (its finding's rule), known from the plan alone. */
  readonly refused?: 'cutToo' | 'throughFill' | 'keepsCut'
}

/**
 * A pass's own feeds inputs (PW4; the plan operation's before): the preset or auto mode, values
 * as entered and locks. Absent keys = the defaults; an empty object is not stored.
 * Doc: docs/plans/proposal-plan-workbench.md#passes-belong-to-the-setup
 */
/**
 * PW12: the cutting preset a pass applied, copied into the pass (a project never reads the
 * library to evaluate): its reference and revision (the Update chip compares them) and its values
 * scaled to the pass's tool and adapted to the plan machine when applied. A cutting pass uses
 * them as its preset (source `preset`, the level rules of a preset); `walls`/`floor` as their own
 * values under any entered ones.
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw12
 */
export const AppliedPresetDtoSchema = z.object({
  id: z.string().min(1).max(200),
  source: z.enum(['library', 'builtin']),
  name: z.string().min(1).max(PRESET_NAME_MAX),
  revision: z.number().int().min(1),
  provenance: z.enum(PROVENANCES),
  values: OverridesDtoSchema,
})
export type AppliedPresetDTO = z.output<typeof AppliedPresetDtoSchema>

export const PassFeedsDtoSchema = z.object({
  level: FeedsLevelSchema.optional().describe("PW11: feeds level; default: the machine's"),
  load: z
    .number()
    .int()
    .min(LOAD_MIN)
    .max(LOAD_MAX)
    .multipleOf(LOAD_STEP)
    .optional()
    .describe('AC3: load %, the levels as stops (60/80/100/120); replaces the level'),
  preset: AppliedPresetDtoSchema.optional().describe('PW12: applied cutting preset'),
  presetName: z.string().min(1).max(PRESET_NAME_MAX).optional().describe('Default: by material'),
  auto: z
    .literal(true)
    .optional()
    .describe('Auto mode chosen: feeds from the calculator (excludes presetName)'),
  overrides: OverridesDtoSchema.optional(),
  locked: z
    .array(z.enum(FEED_FIELDS))
    .optional()
    .describe('Locked feeds fields (auto mode only): the other recommendations follow them'),
})
export type PassFeedsDTO = z.output<typeof PassFeedsDtoSchema>

/**
 * Reserved for cross-setup targets (proposal § Later: cross-setup targets): how much of the
 * operation the pass reaches. Absent = the whole operation, the only value today.
 */
export const TargetReachDtoSchema = z.object({}).strict()

/** One operation a pass cuts, with the values it overrides in a shared pass (PW4). */
export const PassTargetDtoSchema = z.object({
  op: PlanRecordIdSchema.describe('Plan operation id (of this setup)'),
  overrides: StrategyDtoSchema.optional().describe(
    "This operation's own values of the pass's overridable params",
  ),
  reach: TargetReachDtoSchema.optional().describe('Absent = the whole operation'),
  // DF1131 (docs/modes/z-reference.md#a-run-that-starts-with-a-passs-own-tool-df1131)
  zRef: ZRefDtoSchema.optional().describe(
    'Own-tool pass: Z reference of the tool run it starts on this operation; absent = default',
  ),
  // DF1187 (docs/modes/cut-state.md#marking-a-single-pass-hardening-df1187)
  cut: z
    .object({ at: z.iso.datetime({ offset: true }), key: z.string().min(1) })
    .optional()
    .describe('Marked as cut: when, and the hash of the cut it was; another hash = stale, ignored'),
})
export type PassTargetDTO = z.output<typeof PassTargetDtoSchema>

/**
 * A pass of a setup (Plan workbench PW4, docs/plans/proposal-plan-workbench.md#passes-belong-to-the-setup):
 * its type, the operations it cuts, its params (sparse: absent = the resolved default) and feeds.
 * The only place a pass value lives; derived ids are `<plan operation id>.<type>`.
 */
export const PassDtoSchema = z
  .object({
    id: z.string().min(1).max(200),
    type: z.enum(PASS_TYPES),
    targets: z.array(PassTargetDtoSchema).min(1).describe('The operations it cuts'),
    enabled: z.boolean(),
    params: StrategyDtoSchema,
    feeds: PassFeedsDtoSchema.optional(),
    // PW8: a roughing pass's own tool (a tool copy in the plan's snapshots); absent = not chosen
    // yet (no library tool fits: the pass cuts nothing until one is assigned)
    tool: z
      .string()
      .min(1)
      .optional()
      .describe("Roughing, decorative, skin, floor: id of its tool copy in the plan's snapshots"),
    // DF966: the stickout set for its own tool, as an operation's
    stickout: length()
      .optional()
      .describe('Of its own tool, set by the user; absent = recommended'),
  })
  .superRefine((p, ctx) => {
    // PW14: a decorative pass has its own tool too, a skin pass may
    // FP1: a facing's floor pass may too (docs/modes/covering-finish.md#a-tool-of-its-own)
    if (p.tool !== undefined && p.type !== 'floor' && !ownsTool(p.type))
      ctx.addIssue({
        code: 'custom',
        path: ['tool'],
        message: 'only a roughing, decorative, skin or floor pass has a tool',
      })
    if (p.stickout !== undefined && p.tool === undefined)
      ctx.addIssue({
        code: 'custom',
        path: ['stickout'],
        message: 'only a pass with its own tool has a stickout',
      })
    // DF1131: any other pass is in the run of its operation, which has the reference
    p.targets.forEach((t, i) => {
      if (t.zRef !== undefined && !hasOwnTool(p))
        ctx.addIssue({
          code: 'custom',
          path: ['targets', i, 'zRef'],
          message: 'only a roughing, decorative or skin pass has a Z reference of its own',
        })
    })
    // the params a type owns, the overridable ones per target (passes/fields.ts)
    const own = typeKeys(p.type)
    for (const k of Object.keys(p.params))
      if (!(own as readonly string[]).includes(k))
        ctx.addIssue({ code: 'custom', path: ['params', k], message: `not a ${p.type} param` })
    p.targets.forEach((t, i) => {
      for (const k of Object.keys(t.overrides ?? {}))
        if (!(OVERRIDABLE[p.type] as readonly string[]).includes(k))
          ctx.addIssue({
            code: 'custom',
            path: ['targets', i, 'overrides', k],
            message: `not overridable in a ${p.type} pass`,
          })
    })
  })
export type PassDTO = z.output<typeof PassDtoSchema>

/**
 * What holds a tilted setup at its angle (stock model SM-10c, STQ8): a sine vise, an angle plate
 * or a wedge, drawn as a wedge under the stock, no obstacle above it.
 * Doc: docs/architecture/stock-model.md#the-tilted-setup-plan
 */
export const TILT_FIXTURES = ['sineVise', 'anglePlate', 'wedge'] as const
export type TiltFixture = (typeof TILT_FIXTURES)[number]

/** Setup rotations about the spindle axis, degrees (docs/modes/plan-v0.2.md#setups-from-face-directions). */
export const SETUP_ROTATIONS = [0, 90, 180, 270] as const
export type SetupRotation = (typeof SETUP_ROTATIONS)[number]

/** Placement values are within this distance of the travel's ends (mm), as a work zero. */
export const PLACEMENT_LIMIT_MM = ZERO_LIMIT_MM

const placementMm = z.number().min(-PLACEMENT_LIMIT_MM).max(PLACEMENT_LIMIT_MM)

/**
 * Hardening DF198: where a setup's stock sits on the machine, per axis, mm from the travel's
 * left (X min) and front (Y min) end to the setup frame's origin (the up face's front-left
 * corner); an absent axis = anywhere. Doc: docs/modes/stock-placement.md#model
 */
export const PlacementDtoSchema = z
  .object({ x: placementMm.optional(), y: placementMm.optional() })
  .strict()
export type PlacementDTO = z.output<typeof PlacementDtoSchema>

/**
 * One setup (v0.2: one per approach direction, docs/modes/plan-v0.2.md#setups-from-face-directions).
 * `direction` and `rotation` are omitted for `+z` and 0° (v0.1 records stay valid unchanged).
 */
export const SetupDtoSchema = z
  .object({
    id: PlanRecordIdSchema,
    name: z.string().min(1).max(NAME_MAX),
    direction: z
      .enum(FACE_DIRECTIONS)
      .optional()
      .describe('Part direction pointing up to the spindle; absent = +z'),
    rotation: z
      .literal(SETUP_ROTATIONS)
      .optional()
      .describe('Degrees about the spindle axis; absent = 0'),
    // stock model SM-10c: docs/architecture/stock-model.md#the-tilted-setup-plan
    plane: z
      .string()
      .regex(PLANE_ID_PATTERN)
      .optional()
      .describe(
        'A tilted setup: the user plane that faces the spindle (its base face is `direction`); absent = an axis setup',
      ),
    fixture: z
      .enum(TILT_FIXTURES)
      .optional()
      .describe(
        'What holds a tilted setup at its angle (a wedge under the stock, no obstacle above it); only with `plane`; absent = wedge',
      ),
    // stock model SM-10d: docs/architecture/stock-model.md#sm-10d-implemented
    fixtureHeight: length()
      .optional()
      .describe(
        "A tilted setup's fixture under the stock's lowest point (the Z headroom and travel checks); only with `plane`; absent = unknown",
      ),
    workOffset: z.literal('G54').describe('Work coordinate system (v0.1: G54 only)'),
    clearanceHeight: length().describe('Up from the stock top'),
    clearanceHeightSet: z
      .literal(true)
      .optional()
      .describe(
        'The user set the clearance height: it stays as entered; absent = at least the top of the workholding + margin (docs/modes/workholding.md#links-and-safe-heights)',
      ),
    retractHeight: length().describe("Up from the operation's `on` surface"),
    retraction: z
      .enum(RETRACTIONS)
      .optional()
      .describe(
        'Links between operations (DF64): minimum over the stock, or full; absent = minimum',
      ),
    clampHeight: length()
      .optional()
      .describe('How far clamps rise above the stock top (DF64); absent = unknown'),
    moduleOff: z
      .literal(true)
      .optional()
      .describe(
        'The laser module is taken off while this setup is milled (docs/modes/module-clearance.md#module-taken-off); absent = mounted',
      ),
    // DF831: docs/modes/laser-passes.md#a-setup-that-mills-nothing-df831
    zeroTool: z
      .object({
        tool: z.string().min(1).describe("Id of the tool copy in the plan's snapshots"),
        stickout: length().optional().describe('Set by the user; absent = the recommended one'),
      })
      .strict()
      .optional()
      .describe(
        'A setup that mills nothing: the tool that takes Z0 for the laser; absent = the default (the tool left in the spindle)',
      ),
    workholding: z
      .array(WorkholdingItemDtoSchema)
      .optional()
      .describe(
        'What holds the stock in this setup (docs/modes/workholding.md#model); absent = none',
      ),
    workholdingMargin: length()
      .optional()
      .describe('Kept around every workholding item, sideways and above; absent = 2 mm / 0.08"'),
    operations: z.array(PlanOperationDtoSchema).describe('Machining order'),
    // Plan workbench PW4: docs/plans/proposal-plan-workbench.md#passes-belong-to-the-setup
    passes: z.array(PassDtoSchema).describe("The setup's passes (machining order)"),
    // alignment phase 1 (DF78): docs/modes/alignment.md#setup-work-zero-q61
    zero: SetupZeroDtoSchema.optional().describe(
      'Work zero X/Y; absent = front-left corner of the top',
    ),
    alignment: z
      .array(AlignmentPointDtoSchema)
      .max(ALIGNMENT_POINTS_MAX)
      .optional()
      .describe('Alignment points in cycle order (after the zero)'),
    // tiling (docs/modes/tiling.md#model)
    tile: TileDtoSchema.optional().describe('A tile of a tiled setup'),
    // hardening DF198: docs/modes/stock-placement.md#model
    placement: PlacementDtoSchema.optional().describe(
      'Where the stock sits on the machine (mm from the travel left/front ends); absent = anywhere',
    ),
  })
  .superRefine((s, ctx) => {
    // SM-10c (STQ8): a tilted setup's fixture is its own; no item stands on or beside the stock
    if (s.fixture !== undefined && s.plane === undefined)
      ctx.addIssue({
        code: 'custom',
        path: ['fixture'],
        message: 'fixtureNeedsPlane: only on a tilted setup',
      })
    if (s.fixtureHeight !== undefined && s.plane === undefined)
      ctx.addIssue({
        code: 'custom',
        path: ['fixtureHeight'],
        message: 'fixtureNeedsPlane: only on a tilted setup',
      })
    if (s.plane !== undefined)
      (s.workholding ?? []).forEach((w, i) => {
        if (w.kind !== 'base')
          ctx.addIssue({
            code: 'custom',
            path: ['workholding', i],
            message: 'tiltedWorkholding: a tilted setup is held by its fixture (no clamps or vise)',
          })
      })
    // targets of this setup only (a validation rule, not a type limit: cross-setup targets may
    // relax it, proposal § Later: cross-setup targets); unique pass ids; one pass of a type per
    // operation
    const ops = new Set(s.operations.filter((o) => o.tileOf === undefined).map((o) => o.id))
    const ids = new Set<string>()
    const typed = new Set<string>()
    s.passes.forEach((p, i) => {
      if (ids.has(p.id))
        ctx.addIssue({ code: 'custom', path: ['passes', i, 'id'], message: 'duplicate pass id' })
      ids.add(p.id)
      p.targets.forEach((t, k) => {
        if (!ops.has(t.op))
          ctx.addIssue({
            code: 'custom',
            path: ['passes', i, 'targets', k, 'op'],
            message: 'targetOtherSetup: not an operation of this setup',
          })
        const key = `${t.op}>${p.type}`
        if (typed.has(key))
          ctx.addIssue({
            code: 'custom',
            path: ['passes', i, 'targets', k, 'op'],
            message: `a second ${p.type} pass of the operation`,
          })
        typed.add(key)
      })
    })
  })

export type SetupDTO = z.output<typeof SetupDtoSchema>

/**
 * What of a setup stores the Z reference of a tool run: its operations, and the targets of the
 * passes with their own tool (DF1131).
 */
export const zRefHolders = (
  setup: Pick<SetupDTO, 'operations' | 'passes'>,
): { zRef?: ZRefDTO | undefined }[] => [
  ...setup.operations,
  ...setup.passes.flatMap((p) => p.targets),
]

/**
 * A plan operation set aside while every design operation it machines is off (hardening DF106
 * follow-up, docs/modes/plan-v0.4.md#disabling-in-a-plan-df106): switched off in the design or in
 * this plan. A rebuild that brings them back restores it (its tool, passes, Z
 * reference) at its place instead of adding a new plan operation; one whose design operations
 * are gone from the design is dropped.
 */
export const ParkedOperationDtoSchema = z.object({
  setupId: z.string().min(1).describe('The setup it was in'),
  index: z.number().int().min(0).describe('Its index in that setup'),
  operation: PlanOperationDtoSchema,
  passes: z
    .array(PassDtoSchema)
    .optional()
    .describe('Its passes, restored with it (PW4); absent = its default passes'),
  edits: z
    .array(OperationDtoSchema)
    .optional()
    .describe("The plan's own edits of its design operations (settled plans)"),
})
export type ParkedOperationDTO = z.output<typeof ParkedOperationDtoSchema>

export const PlanDtoSchema = z.object({
  id: PlanIdSchema,
  name: z.string().min(1).max(NAME_MAX),
  status: PlanStatusSchema,
  statusBeforeArchive: PlanStatusSchema.exclude(['archived'])
    .optional()
    .describe('Set while archived; un-archiving restores it'),
  /**
   * The plans this one was duplicated from, oldest first (`plan.duplicate`; hardening DF85): a run
   * stopped on any of them resumes on this copy, whose setups and operations keep their ids
   * (docs/modes/run-machine.md#section-resume-m5). Absent = not a copy.
   */
  duplicateOf: z.array(PlanIdSchema).optional().describe('Plans this copy was duplicated from'),
  design: DesignSnapshotDtoSchema,
  snapshots: z
    .array(SnapshotDtoSchema)
    .describe("The plan's own library copies: stock, machine, tools"),
  machine: z.string().min(1).optional().describe("Id of the machine copy in the plan's snapshots"),
  setups: z.array(SetupDtoSchema).min(1).describe('Setups in machining order'),
  /**
   * Design operations and features switched off in this plan only (hardening DF106,
   * docs/modes/plan-v0.4.md#disabling-in-a-plan-df106): left out of `design.part` and its plan
   * operations; Design never sees it. Absent = none.
   */
  disabled: z
    .array(OperationIdSchema)
    .optional()
    .describe('Design operation/feature ids switched off in this plan only'),
  /**
   * Hardening DF893 PR2: the keys (`findingKey`, core/plan/finding-key.ts) of the warnings and
   * notes dismissed in this plan; out of `plan.warning.list`'s `warnings` and every count, listed
   * as its `dismissed`. Errors and "stock changed" are never
   * dismissed. Absent = none.
   */
  dismissed: z.array(z.string().min(1)).optional().describe('Keys of dismissed findings'),
  /** DF1533: Markdown notes by setup, plan operation or pass id (docs/modes/notes.md). */
  notes: NotesDtoSchema.optional().describe('Markdown notes by setup, operation or pass id'),
  parked: z
    .array(ParkedOperationDtoSchema)
    .optional()
    .describe('Plan operations kept aside while their design operations are off (DF106)'),
})
export type PlanDTO = z.output<typeof PlanDtoSchema>
