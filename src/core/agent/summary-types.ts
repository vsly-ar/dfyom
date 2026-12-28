/**
 * The replies of `plan.get` and `plan.operation.list` without `detail: "full"`, as shaped by
 * `ResultShaper` (shape.ts): the source of their types in code mode's API. The shaper builds
 * plain objects; summary-types.test.ts parses real replies with these strict schemas.
 * Doc: docs/architecture/llm-api.md#result-size, #the-generated-api
 */
import { z } from 'zod'
import { AidDtoSchema } from '../plan/alignment.dto'
import { OperationMetricsSchema, PlanMetricsSchema } from '../plan/metrics'
import { FEED_FIELDS } from '../plan/plan.dto'

const QuantityReply = z.union([
  z.number(),
  z.strictObject({
    source: z.string(),
    value: z.number(),
    tolerance: z.strictObject({ upper: z.number(), lower: z.number() }).optional(),
  }),
])
const Point = z.tuple([z.number(), z.number()])
const Feeds = z
  .partialRecord(z.enum(FEED_FIELDS), z.number().nullable())
  .describe('mm, mm/min, rpm; null: no value yet')
const Counts = z.partialRecord(z.enum(['error', 'warning', 'info']), z.number())
const Seconds = z.number().nullable().describe('null while a toolpath is missing or stale')
const ClassTotals = z.strictObject({ seconds: z.number(), length: z.number() })
const ByClass = z
  .strictObject({ cutting: ClassTotals, entry: ClassTotals, nonCutting: ClassTotals })
  .nullable()
const StickoutSource = z.enum(['set', 'recommended']).nullable()
const Hint = z.string().describe('How to get the full record')

export const PlanOperationListSummarySchema = z.strictObject({
  operations: z.array(
    z.strictObject({
      id: z.string(),
      kind: z.string(),
      designOperationIds: z.array(z.string()),
      passes: z.array(z.string()),
      tool: z.string().nullable().describe('Name'),
      presetName: z.string().nullable(),
      auto: z.union([z.enum(['on', 'off']), z.strictObject({ unavailable: z.string() })]),
      stickout: z.number().nullable().describe('mm'),
      stickoutSource: StickoutSource,
      feeds: Feeds,
      entered: z.array(z.enum(FEED_FIELDS)).optional().describe('Feeds entered by hand'),
      strategy: z.record(z.string(), z.union([z.number(), z.string()])).describe('Resolved; mm, °'),
      throughDepth: z.number().optional().describe('mm'),
      rework: z.number().optional().describe('mm'),
      laserFill: z.string().optional(),
    }),
  ),
  detail: Hint,
})

const Metrics = OperationMetricsSchema.omit({ planOperationId: true })
const { operations: _operations, plan: planMetrics, ...metricsShape } = PlanMetricsSchema.shape

const OperationSummary = z.strictObject({
  id: z.string(),
  kind: z.string().nullable(),
  designOperationIds: z.array(z.string()),
  label: z.string().optional(),
  aid: AidDtoSchema.optional(),
  tileOf: z.string().optional(),
  alreadyCut: z.literal(true).optional(),
  tool: z.string().nullable().describe('Name'),
  passes: z.array(z.string()).optional(),
  feeds: Feeds.nullable(),
  adapted: z
    .partialRecord(
      z.enum(FEED_FIELDS),
      z.strictObject({ from: z.number(), reason: z.string(), torque: z.literal(true).optional() }),
    )
    .optional(),
  seconds: Seconds,
  passSeconds: z.record(z.string(), z.number().nullable()).optional(),
  metrics: Metrics.optional(),
  roughMetrics: Metrics.optional(),
  skinMetrics: Metrics.optional(),
  decorMetrics: z.record(z.string(), Metrics).optional(),
  toolpath: z.enum(['none', 'stale', 'current']),
  findings: Counts.optional(),
})

const ToolRun = z.strictObject({
  tool: z.string().nullable(),
  operations: z.array(z.string()),
  seconds: Seconds,
  byClass: ByClass,
  stickout: z.number().nullable(),
  stickoutSource: StickoutSource,
  stickoutNeeded: z.number().nullable(),
  stickoutReason: z
    .strictObject({
      kind: z.string(),
      operationId: z.string().optional(),
      itemId: z.string().optional(),
      item: z.string().optional(),
      part: z.string().optional(),
      at: Point.optional(),
    })
    .optional(),
  zRef: z
    .strictObject({
      surface: z.string(),
      label: z.string(),
      level: z.number(),
      at: Point.nullable(),
      chosen: z.boolean(),
      manual: z.literal(true).optional(),
      candidates: z.array(z.string()),
    })
    .nullable()
    .optional(),
})

const SetupSummary = z.strictObject({
  id: z.string(),
  name: z.string(),
  direction: z.string(),
  rotation: z.number(),
  passes: z.array(
    z.strictObject({
      id: z.string(),
      type: z.string(),
      targets: z.array(z.string()),
      enabled: z.literal(false).optional(),
    }),
  ),
  tile: z
    .strictObject({
      index: z.number(),
      count: z.number(),
      axis: z.string(),
      step: z.number(),
      window: Point,
      overlap: z.number(),
    })
    .optional(),
  zero: Point.nullable().optional(),
  zeroPoint: z.unknown().optional(),
  alignment: z
    .array(z.strictObject({ id: z.string(), name: z.string(), wcs: Point.nullable() }))
    .optional(),
  placement: z
    .strictObject({ x: QuantityReply.optional(), y: QuantityReply.optional() })
    .optional(),
  reach: z.strictObject({ x: Point.optional(), y: Point.optional() }).optional(),
  bedMatch: z.string().optional(),
  clearanceHeight: QuantityReply,
  effectiveClearance: z.strictObject({ value: z.number(), reason: z.string() }).optional(),
  retractHeight: QuantityReply,
  retraction: z.string(),
  clampHeight: QuantityReply.nullable(),
  moduleOff: z.literal(true).optional(),
  links: z
    .strictObject({
      count: z.number(),
      low: z.number(),
      atClearance: z.number(),
      seconds: z.number().nullable(),
      savedSeconds: z.number().nullable(),
      raised: z.number(),
      raisedSeconds: z.number().nullable(),
    })
    .nullable(),
  overreach: z
    .strictObject({ xMin: z.number(), xMax: z.number(), yMin: z.number(), yMax: z.number() })
    .nullable(),
  operations: z.array(OperationSummary),
  seconds: Seconds,
  byClass: ByClass,
  toolChanges: z.number(),
  toolRuns: z.array(ToolRun),
})

export const PlanGetSummarySchema = z.strictObject({
  plan: z
    .strictObject({
      id: z.string(),
      name: z.string(),
      status: z.string(),
      notes: z.string().optional(),
      design: z.strictObject({
        partId: z.string(),
        takenAt: z.string(),
        hash: z.string(),
        operations: z.number().describe('How many'),
        planEdits: z.boolean(),
      }),
      machine: z.string().nullable(),
      stock: z.string().nullable(),
      setups: z.array(SetupSummary),
      seconds: Seconds,
      metrics: z.strictObject({ ...metricsShape, ...planMetrics.shape }).optional(),
      findings: Counts,
    })
    .describe(
      "Setup and tool run lengths in the project's units (mm or inches); feeds and metrics in mm",
    ),
  detail: Hint,
})

/** Summary schemas by tool name; a summarized read without one is typed loosely. */
export const SUMMARY_SCHEMAS: ReadonlyMap<string, z.ZodType> = new Map<string, z.ZodType>([
  ['plan.get', PlanGetSummarySchema],
  ['plan.operation.list', PlanOperationListSummarySchema],
])
