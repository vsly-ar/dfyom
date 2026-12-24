/**
 * Zod schemas of the toolpath data that crosses a worker boundary: the generator inputs
 * (checked in the worker) and `Toolpath` (checked in the host, and the result of
 * `plan.toolpath.get`). `exactSchema` checks each against its interface at compile time (a key the
 * schema lacks fails the typecheck); the inputs are strict objects (a key the type lacks fails the
 * parse), so no field is dropped on the way to the generator (DF1080, DF1083).
 * Doc: docs/architecture/workers.md#zod-at-the-boundary
 */
import { z } from 'zod'
import { exactSchema } from '../../shared/exact-schema'
import {
  ChamferGeometrySchema,
  LoopChamferGeometrySchema,
  LineGeometrySchema,
  DrillingGeometrySchema,
  FacingGeometrySchema,
  AnalyticPocketGeometrySchema,
  AnalyticProfileGeometrySchema,
  LoopSchema,
  RegionSchema,
  StockGeometrySchema,
  ChamferWallSchema,
  ElementSchema,
  Vec2Schema,
  Vec3Schema,
} from '../geometry/schemas'
import type {
  ChamferInput,
  DrillingInput,
  FacingInput,
  Move,
  PocketInput,
  ProfileInput,
  Toolpath,
  ToolpathTool,
} from './model'
import type { Footprint } from '../plan/workholding/obstacles'
import type { EdgeChamferInput } from './edge-chamfer'
import type { MarkInput } from './mark'
import type { LineInput } from './line'
import { DECOR_PATTERNS, type DecorInput } from './decorative'
import { MARGIN_SIDES } from './slope-finish'
import type { RegionPocketInput } from './region-pocket'
import type { RegionProfileInput } from './region-profile'

/** DF225 R1: what each move is for (docs/modes/plan-v0.1.md#move-roles). */
const RapidRoleSchema = z.enum(['approach', 'retract', 'traverse', 'drill'])
const FeedRoleSchema = z.enum([
  'cut',
  'plunge',
  'ramp',
  'leadIn',
  'leadOut',
  'link',
  'approach',
  'retract',
  'drill',
])

export const RapidMoveSchema = z.object({
  kind: z.literal('rapid'),
  to: Vec3Schema,
  role: RapidRoleSchema,
})

const LineMoveSchema = z.object({
  kind: z.literal('line'),
  to: Vec3Schema,
  feed: z.number(),
  role: FeedRoleSchema,
  engagement: z.number().exactOptional(),
})

/** A move of a raised run (`TravelEdit`, DF1331). */
export const TravelEditMoveSchema = z.discriminatedUnion('kind', [RapidMoveSchema, LineMoveSchema])

const MoveSchema = exactSchema<Move>()(
  z.discriminatedUnion('kind', [
    RapidMoveSchema,
    LineMoveSchema,
    z.object({
      kind: z.literal('arc'),
      to: Vec3Schema,
      center: Vec2Schema,
      cw: z.boolean(),
      feed: z.number(),
      role: FeedRoleSchema,
      engagement: z.number().exactOptional(),
    }),
    z.object({
      kind: z.literal('dwell'),
      to: Vec3Schema,
      seconds: z.number(),
      role: z.literal('plunge'),
    }),
    z.object({
      kind: z.literal('drill'),
      at: Vec2Schema,
      top: z.number(),
      bottom: z.number(),
      cycle: z.enum(['simple', 'peck', 'chipBreak']),
      peck: z.number().exactOptional(),
      decrement: z.number().exactOptional(),
      minPeck: z.number().exactOptional(),
      back: z.number().exactOptional(),
      retract: z.number(),
      feed: z.number(),
    }),
  ]),
)

const ClassAmountSchema = z.object({ length: z.number(), seconds: z.number() })

export const ToolpathStatsSchema = z.object({
  cutLength: z.number(),
  rapidLength: z.number(),
  estimatedSeconds: z.number(),
  byClass: z.object({
    cutting: ClassAmountSchema,
    entry: ClassAmountSchema,
    nonCutting: ClassAmountSchema,
  }),
  starvedSeconds: z
    .number()
    .exactOptional()
    .describe('Seconds waiting for lines over a 115200-baud serial link (DF1043)'),
})

const PassEngagementSchema = z
  .object({ limit: z.number(), max: z.number(), p95: z.number() })
  .describe('Adaptive engagement, degrees: limit, max and p95 measured')

/** SM-13: docs/architecture/stock-model.md#air-cut-trimming-sm-13 */
const AirTrimSchema = z
  .object({ seconds: z.number(), length: z.number(), spans: z.number().int() })
  .describe('Air-cut trimming: seconds saved, fed mm turned into links, spans')

const PassSchema = z.object({
  kind: z.enum(['rough', 'finish', 'through', 'floor', 'drill']),
  moves: z.array(MoveSchema).readonly(),
  operationId: z.string().exactOptional(),
  passId: z.string().exactOptional(),
  spindleSpeed: z.number().exactOptional(),
  engagement: PassEngagementSchema.exactOptional(),
})

const SharpSchema = z
  .array(
    z.object({
      operation: z.string(),
      length: z.number(),
      of: z.number(),
      steep: z.number().exactOptional(),
      places: z.array(z.array(z.number()).readonly()).readonly(),
    }),
  )
  .readonly()
  .exactOptional()

/** DF1167 */
const CutEdgesSchema = z
  .array(
    z.object({
      operation: z.string(),
      runs: z.array(z.array(z.tuple([z.number(), z.number()]).readonly()).readonly()).readonly(),
    }),
  )
  .readonly()
  .exactOptional()

/** Full check of every move. */
export const ToolpathSchema = exactSchema<Toolpath>()(
  z
    .object({
      planOperationId: z.string(),
      tool: z.string().describe('Tool snapshot id'),
      spindleSpeed: z.number().describe('rpm'),
      passes: z.array(PassSchema).readonly(),
      stats: ToolpathStatsSchema,
      adaptiveFallbacks: z
        .array(z.enum(['narrow', 'boundary', 'stalled']))
        .readonly()
        .exactOptional(),
      trimmed: AirTrimSchema.exactOptional(),
      adaptiveUnused: z.literal(true).exactOptional(),
      slopeLayers: z.number().exactOptional(),
      decorated: z.number().exactOptional(),
      sharp: SharpSchema,
      intoOffcut: z.number().exactOptional(),
      cutEdges: CutEdgesSchema,
    })
    .describe('Toolpath of one plan operation: float64 mm in the setup WCS, feeds in mm/min'),
)

/**
 * Envelope plus spot checks: every field but the moves, and the first and last move of each
 * pass (docs/architecture/workers.md#zod-at-the-boundary; used if the full check exceeds 5 ms).
 */
export const ToolpathSpotSchema = exactSchema<Toolpath>()(
  z.object({
    planOperationId: z.string(),
    tool: z.string(),
    spindleSpeed: z.number(),
    passes: z
      .array(
        z.object({
          kind: z.enum(['rough', 'finish', 'through', 'floor', 'drill']),
          moves: z
            .array(z.unknown())
            .readonly()
            .superRefine((moves, ctx) => {
              for (const i of moves.length === 0 ? [] : [0, moves.length - 1]) {
                const r = MoveSchema.safeParse(moves[i])
                if (!r.success)
                  ctx.addIssue({ code: 'custom', path: [i], message: 'malformed move' })
              }
            }) as unknown as z.ZodType<readonly Move[]>,
          operationId: z.string().exactOptional(),
          passId: z.string().exactOptional(),
          spindleSpeed: z.number().exactOptional(),
          engagement: PassEngagementSchema.exactOptional(),
        }),
      )
      .readonly(),
    stats: ToolpathStatsSchema,
    adaptiveFallbacks: z
      .array(z.enum(['narrow', 'boundary', 'stalled']))
      .readonly()
      .exactOptional(),
    trimmed: AirTrimSchema.exactOptional(),
    adaptiveUnused: z.literal(true).exactOptional(),
    slopeLayers: z.number().exactOptional(),
    decorated: z.number().exactOptional(),
    sharp: SharpSchema,
    intoOffcut: z.number().exactOptional(),
    cutEdges: CutEdgesSchema,
  }),
)

export const ToolpathToolSchema = exactSchema<ToolpathTool>()(
  z.strictObject({
    id: z.string(),
    type: z.enum([
      'flatEndMill',
      'bullNoseEndMill',
      'ballEndMill',
      'drill',
      'chamferMill',
      'taperedBallEndMill',
      'cornerRoundingMill',
      'brush',
    ]),
    diameter: z.number(),
    cornerRadius: z.number(),
    fluteLength: z.number(),
    pointAngle: z.number().exactOptional(),
    angle: z.number().exactOptional(),
    tipDiameter: z.number().exactOptional(),
    taperAngle: z.number().exactOptional(),
    roundRadius: z.number().exactOptional(),
  }),
)

const CuttingSchema = z.strictObject({
  spindleSpeed: z.number(),
  feedRate: z.number(),
  plungeRate: z.number(),
  stepdown: z.number(),
  stepover: z.number(),
  // DF1178: the first row's depth in a facing rated for narrow rows
  firstRowStepdown: z.number().exactOptional(),
  // DF1153: a slope's steps, cut from each layer's deepest level up
  stepUp: z.number().exactOptional(),
  finishFeedRate: z.number().exactOptional(),
  adaptive: z
    .strictObject({
      slotFeedRate: z.number(),
      slotPlungeRate: z.number(),
      slotStepdown: z.number(),
      slotStepover: z.number(),
      maxFeed: z.number().exactOptional(),
    })
    .exactOptional(),
  engagementFeed: z
    .strictObject({ rated: z.number(), finishRated: z.number().exactOptional() })
    .exactOptional(),
})
const DrillCuttingSchema = CuttingSchema.pick({
  spindleSpeed: true,
  feedRate: true,
  plungeRate: true,
  // FR2: a helical bore's lap (docs/modes/fits.md#bores-fr2)
  finishFeedRate: true,
})
const Direction = z.enum(['climb', 'conventional'])

const base = {
  planOperationId: z.string(),
  tool: ToolpathToolSchema,
  heights: z.strictObject({ clearanceHeight: z.number(), retractHeight: z.number() }),
  stock: StockGeometrySchema,
  maxFeedRate: Vec3Schema.exactOptional(),
  planner: z
    .strictObject({
      acceleration: Vec3Schema,
      junctionDeviation: z.number(),
      arcTolerance: z.number(),
      blocks: z.number().int().exactOptional(),
      rxBytes: z.number().int().exactOptional(),
    })
    .exactOptional(),
  material: z
    .strictObject({
      top: z.number().exactOptional(),
      bottom: z.number().exactOptional(),
      airDown: z.literal(true).exactOptional(),
    })
    .exactOptional(),
  trustSetup: z.literal(true).exactOptional(),
  trustBeside: z
    .array(z.tuple([Vec2Schema, Vec2Schema]).readonly())
    .readonly()
    .exactOptional(),
}

const FacingWindowSchema = z.strictObject({
  u: z.tuple([z.number(), z.number()]).readonly().exactOptional(),
  v: z.tuple([z.number(), z.number()]).readonly().exactOptional(),
})

const CoverAreaShape = {
  area: RegionSchema,
  free: RegionSchema.exactOptional(),
  walls: z
    .strictObject({
      centres: RegionSchema,
      stands: RegionSchema.exactOptional(),
      held: z.literal(true).exactOptional(),
      cleared: z.literal(true).exactOptional(),
    })
    .exactOptional(),
  rest: z.literal(true).exactOptional(),
}

const CoverSchema = z.discriminatedUnion('pattern', [
  z.strictObject({
    pattern: z.literal('crosshatch'),
    ...CoverAreaShape,
    angles: z.array(z.number()).readonly(),
    oneWay: z.literal(true).exactOptional(),
  }),
  z.strictObject({
    pattern: z.literal('rings'),
    ...CoverAreaShape,
    centre: Vec2Schema,
    cw: z.literal(true).exactOptional(),
  }),
  z.strictObject({
    pattern: z.literal('outlineRings'),
    ...CoverAreaShape,
    face: RegionSchema,
    morph: z.number(),
    cw: z.literal(true).exactOptional(),
  }),
])

export const FacingInputSchema = exactSchema<FacingInput>()(
  z.strictObject({
    ...base,
    cutting: CuttingSchema,
    operation: FacingGeometrySchema,
    travel: Vec2Schema.exactOptional(),
    part: z.strictObject({ at: Vec2Schema, length: z.number(), width: z.number() }).exactOptional(),
    framedClosed: z.boolean().exactOptional(),
    cover: CoverSchema.exactOptional(),
    strategy: z.strictObject({
      pattern: z.enum(['zigzag', 'oneWay']),
      axis: z.enum(['x', 'y']),
      overshoot: z.number(),
      direction: Direction,
      floorPass: z.literal(true).exactOptional(),
      window: FacingWindowSchema.exactOptional(),
      reach: FacingWindowSchema.exactOptional(),
    }),
  }),
)

const PocketStrategySchema = z.strictObject({
  entry: z.enum(['helix', 'ramp', 'plunge']),
  helixDiameter: z.number(),
  rampAngle: z.number(),
  finishAllowance: z.number(),
  finishStepdown: z.number(),
  direction: Direction,
  cornerRadius: z.number().exactOptional(),
  springPass: z.literal(true).exactOptional(),
  finishDirection: Direction.exactOptional(),
  lead: z.enum(['line', 'none']).exactOptional(),
  leadRadius: z.number().exactOptional(),
  helixAngle: z.number().exactOptional(),
  order: z.literal('region').exactOptional(),
  floorPass: z.literal(true).exactOptional(),
  clearing: z.literal('adaptive').exactOptional(),
  bothWays: z.literal(true).exactOptional(),
})

export const PocketInputSchema = exactSchema<PocketInput>()(
  z.strictObject({
    ...base,
    cutting: CuttingSchema,
    operation: AnalyticPocketGeometrySchema,
    strategy: PocketStrategySchema,
  }),
)

/** A pocket of a general region (v0.3 T1): the region placed in the face frame. */
export const RegionPocketInputSchema = exactSchema<
  RegionPocketInput,
  // set inside `generateRegionPocket` only (its open roots), never in a request
  '.operation.centres'
>()(
  z.strictObject({
    ...base,
    cutting: CuttingSchema,
    // FP6: a covering pattern on its floor
    cover: CoverSchema.exactOptional(),
    operation: z.strictObject({
      region: RegionSchema,
      onZ: z.number(),
      depth: z.number(),
      // DF108/DF122: a roughing pocket; rest machining after it (DF246 follow-up: or after the
      // region a recut's as-cut pocket cleared)
      roughing: z.literal(true).optional(),
      restAfter: z
        .union([
          z.strictObject({
            radius: z.number(),
            cornerRadius: z.number(),
            wall: z.number(),
            floorDepth: z.number(),
          }),
          z.strictObject({ cleared: RegionSchema, floorDepth: z.number() }),
        ])
        .optional(),
      // H1: the slot rule's slots (geometry/slots.ts); DF164: a narrow slot's finishing loop
      slots: z
        .array(
          z.strictObject({
            a: Vec2Schema,
            b: Vec2Schema,
            openA: z.boolean(),
            openB: z.boolean(),
            wasteA: z.literal(true).optional(),
            wasteB: z.literal(true).optional(),
            finish: z
              .strictObject({ offset: z.number(), roundA: z.boolean(), roundB: z.boolean() })
              .optional(),
          }),
        )
        .optional(),
      // SM-8: the area each roughing level finds cleared (adaptive seeding)
      seed: z
        .strictObject({ levels: z.array(z.strictObject({ z: z.number(), cleared: RegionSchema })) })
        .optional(),
      // PF7: an adaptive pocket opened into the waste: the part frame and the stock face
      entryFrom: z
        .strictObject({
          frame: z.strictObject({
            length: z.number(),
            width: z.number(),
            at: Vec2Schema.exactOptional(),
          }),
          stock: z.strictObject({
            length: z.number(),
            width: z.number(),
            at: Vec2Schema.exactOptional(),
          }),
          others: z
            .array(
              z.strictObject({
                length: z.number(),
                width: z.number(),
                at: Vec2Schema.exactOptional(),
              }),
            )
            .exactOptional(),
        })
        .optional(),
      // DF933: the workholding beside it: no air to link or enter through
      held: RegionSchema.optional(),
      overHeld: RegionSchema.optional(),
      // DF280 slice 2: the truth before the operation left nothing to cut here
      air: z.literal(true).optional(),
      // DF280 slice 2: the finishing ring only where its tool reaches material
      finishKeep: RegionSchema.optional(),
      // DF280 slice 3: the highest material over the walls' region (the partial runs' entries)
      finishKeepTop: z.number().optional(),
      // DF1152: that where the side passes did not cut the level whole
      finishKeepRest: RegionSchema.optional(),
      // DF995: the earlier cut between the pieces of a partly cleared pocket's rest
      // DF1161: what earlier operations cleared of an adaptive pocket
      partly: z.strictObject({ claim: RegionSchema, floorDepth: z.number() }).optional(),
      across: z.strictObject({ claim: RegionSchema, cleared: RegionSchema.optional() }).optional(),
      // SE-e: the earlier cut beside a partly cleared pocket's rest (its leaves entered from it)
      beside: z.strictObject({ claim: RegionSchema, cleared: RegionSchema.optional() }).optional(),
      within: RegionSchema.optional(),
      // SE-c: a sloped level cleared by side passes from the stock's edge
      side: z
        .strictObject({
          region: RegionSchema,
          present: RegionSchema.optional(),
          blocked: RegionSchema.optional(),
          reach: z.number().optional(),
          last: z.literal(true).optional(),
          // SE-d: no side pass cut: generated whole, the walls' input left out
          alone: z.literal(true).optional(),
          // DF1110: beside an earlier cut, side passes whatever the width
          beside: z.literal(true).optional(),
          // DF1153: the material's edge is this operation's own cut
          known: z.literal(true).optional(),
        })
        .optional(),
      // SE-c: the walls' ring after side passes
      afterSide: z.literal(true).optional(),
      // SE-d, SE-e: rings entered from past the stock's edge (or the part frame's pad)
      fromEdge: z.literal(true).optional(),
    }),
    strategy: PocketStrategySchema,
  }),
)

export const DrillingInputSchema = exactSchema<DrillingInput>()(
  z.strictObject({
    ...base,
    cutting: DrillCuttingSchema,
    operation: DrillingGeometrySchema,
    strategy: z.discriminatedUnion('cycle', [
      z.strictObject({ cycle: z.literal('simple'), breakthrough: z.number() }),
      z.strictObject({
        cycle: z.literal('peck'),
        breakthrough: z.number(),
        peckDepth: z.number(),
        peckDecrement: z.number().exactOptional(),
        minPeck: z.number().exactOptional(),
      }),
      z.strictObject({
        cycle: z.literal('chipBreak'),
        breakthrough: z.number(),
        peckDepth: z.number(),
        chipBreakBack: z.number(),
        peckDecrement: z.number().exactOptional(),
        minPeck: z.number().exactOptional(),
      }),
      z.strictObject({
        cycle: z.literal('helix'),
        breakthrough: z.number(),
        helixPitch: z.number(),
        rampAngle: z.number(),
        direction: Direction,
        finish: z.strictObject({ allowance: z.number(), stepdown: z.number() }).exactOptional(),
      }),
    ]),
  }),
)

const ProfileStrategySchema = z.strictObject({
  entry: z.enum(['ramp', 'plunge']),
  rampAngle: z.number(),
  breakthrough: z.number(),
  finishAllowance: z.number(),
  finishStepdown: z.number().exactOptional(),
  direction: Direction,
  cornerRadius: z.number().exactOptional(),
  springPass: z.literal(true).exactOptional(),
  finishDirection: Direction.exactOptional(),
  lead: z.enum(['line', 'none']).exactOptional(),
  leadRadius: z.number().exactOptional(),
  clearing: z.literal('adaptive').exactOptional(),
  bothWays: z.literal(true).exactOptional(),
})

export const ProfileInputSchema = exactSchema<
  ProfileInput,
  // never on a v0.1 profile (`isAnalyticOperation`: through, count tabs, no skin)
  '.operation.depth' | '.operation.onZ' | '.operation.tabs.positions' | '.operation.skin'
>()(
  z.strictObject({
    ...base,
    cutting: CuttingSchema,
    operation: AnalyticProfileGeometrySchema,
    strategy: ProfileStrategySchema,
  }),
)

/** A profile of a general loop or open path (v0.3 T2), placed in the face frame. */
export const RegionProfileInputSchema = exactSchema<RegionProfileInput>()(
  z.strictObject({
    ...base,
    cutting: CuttingSchema,
    operation: z.strictObject({
      chain: LoopSchema,
      closed: z.boolean(),
      side: z.enum(['outside', 'inside', 'on']),
      slotWidth: z.number(),
      onZ: z.number(),
      depth: z.number(),
      through: z.boolean(),
      tabs: z.strictObject({
        positions: z.array(z.number()).readonly(),
        // with corner reliefs: where the bands are built (DF1087: the worker dropped it)
        bands: z
          .strictObject({
            chain: LoopSchema,
            positions: z.array(z.number()).readonly(),
            into: z.number(),
          })
          .optional(),
        width: z.number(),
        thickness: z.number(),
        // DF965: each tab's own height
        heights: z.array(z.number()).readonly().optional(),
        // DF1213: how far the part's bottom lies above the cut's
        lift: z.number().optional(),
      }),
      // DF122 R4: a roughing profile; rest machining after it
      roughing: z.literal(true).optional(),
      restAfter: z
        .strictObject({
          radius: z.number(),
          cornerRadius: z.number(),
          wall: z.number(),
          floorDepth: z.number(),
          slotWidth: z.number(),
        })
        .optional(),
      // AC7b: an adaptive roughing slot widened into the offcut
      widened: RegionSchema.optional(),
    }),
    strategy: ProfileStrategySchema.extend({ leadRadius: z.number() }),
  }),
)

/** A circular chamfer (v0.4 T1), placed in the face frame; `entry` resolved by the plan. */
export const ChamferInputSchema = exactSchema<ChamferInput>()(
  z.strictObject({
    ...base,
    cutting: DrillCuttingSchema,
    // the design's operation as it is (its `direction` too: the generators ignore it)
    operation: ChamferGeometrySchema,
    strategy: z.strictObject({
      entry: z.enum(['plunge', 'contour', 'stepped']),
      rampAngle: z.number(),
      direction: Direction,
      // DF886: the V-bit's point below the bevel, in air already cut (edge-chamfers.md)
      tipOffset: z.number().exactOptional(),
    }),
  }),
)

/** DF601: a bevel's roughing with a flat end mill (edge-chamfers.md § Roughing a wide bevel). */
const BevelRoughSchema = z.strictObject({
  stepdown: z.number(),
  stepover: z.number(),
  leave: z.number(),
  // DF950: depths that get a terrace floor of their own
  floors: z.array(z.number()).readonly().exactOptional(),
})

/** An item's footprint (`plan/workholding/obstacles.ts`). */
export const FootprintSchema = exactSchema<Footprint>()(
  z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('polygon'), points: z.array(Vec2Schema) }),
    z.strictObject({ kind: z.literal('circle'), center: Vec2Schema, radius: z.number() }),
  ]),
)

/** An edge chamfer along a general edge (E1), placed in the face frame. */
export const EdgeChamferInputSchema = exactSchema<EdgeChamferInput>()(
  z.strictObject({
    ...base,
    cutting: DrillCuttingSchema,
    // the design's operation as it is (its `direction` too: the generators ignore it)
    operation: LoopChamferGeometrySchema,
    strategy: z.strictObject({
      direction: Direction,
      // DF601: a flat end mill's terraces, or the V-bit after them (edge-chamfers.md)
      rough: BevelRoughSchema.exactOptional(),
      roughed: BevelRoughSchema.extend({ diameter: z.number() }).exactOptional(),
      // EB3b: a stock outline's bevel lifts over the workholding
      keepOut: z
        .array(z.strictObject({ itemId: z.string(), region: RegionSchema }))
        .readonly()
        .exactOptional(),
      // EB6: a fillet's ball end mill's scallop
      scallop: z.number().exactOptional(),
      // DF886: the V-bit's point below the bevel, in air already cut (edge-chamfers.md)
      tipOffset: z.number().exactOptional(),
      // DF1338: a groove that is still solid (feeds-speeds.md)
      slot: z
        .union([z.strictObject({ area: z.number() }), z.strictObject({ stepdown: z.number() })])
        .exactOptional(),
      // DF1344: what bounds the V-bit beside a wall (edge-chamfers.md § Up to the wall)
      atWall: z
        .strictObject({
          depth: z.number(),
          shank: z.number().exactOptional(),
          held: z
            .strictObject({
              items: z
                .array(z.strictObject({ footprint: FootprintSchema, zMax: z.number() }))
                .readonly(),
              margin: z.number(),
              parts: z.array(z.strictObject({ radius: z.number(), zFrom: z.number() })).readonly(),
            })
            .exactOptional(),
        })
        .exactOptional(),
    }),
    // DF1299: the groove whose side it bevels
    groove: z
      .strictObject({
        wall: ChamferWallSchema,
        face: z.strictObject({ length: z.number(), width: z.number() }),
        rampAngle: z.number(),
      })
      .exactOptional(),
    // RE7: its real edges and the part around them
    edges: z
      .strictObject({
        runs: z.array(z.array(Vec3Schema).readonly()).readonly(),
        faces: z
          .array(z.strictObject({ gradient: Vec2Schema, element: ElementSchema.nullable() }))
          .readonly(),
        part: z.instanceof(Float32Array),
        waste: z.instanceof(Float32Array),
        // DF1168: what of the part belongs to a fillet's edges
        own: z
          .strictObject({ of: z.instanceof(Uint32Array), runs: z.array(z.number()).readonly() })
          .exactOptional(),
        // DF1344: the feet of the walls beside each run
        beside: z
          .array(z.array(z.tuple([Vec2Schema, Vec2Schema]).readonly()).readonly())
          .readonly()
          .exactOptional(),
      })
      .exactOptional(),
    // DF1167: what of a recut chamfer's edges was cut
    cutBefore: z
      .strictObject({
        runs: z.array(z.array(Vec3Schema).readonly()).readonly(),
        whole: z.literal(true).exactOptional(),
      })
      .exactOptional(),
  }),
)

/** A Line (engraved-patterns.md E1), in the face frame; `entry`/`rampAngle` resolved by the plan. */
export const LineInputSchema = exactSchema<LineInput>()(
  z.strictObject({
    ...base,
    cutting: CuttingSchema.pick({
      spindleSpeed: true,
      feedRate: true,
      plungeRate: true,
      stepdown: true,
    }),
    // the design's operation as it is (its `direction` too: the generators ignore it)
    operation: LineGeometrySchema,
    strategy: z.strictObject({ entry: z.enum(['ramp', 'plunge']), rampAngle: z.number() }),
  }),
)

/** DF982: one run of a slope finish (slope-finish.ts). */
const SlopeRowSchema = z.strictObject({
  from: Vec2Schema,
  to: Vec2Schema,
  entry: z.number().exactOptional(),
  over: z.number().exactOptional(),
})

/** PW14: a decorative pass: its surface, the tool-centre area and the resolved params. */
export const DecorInputSchema = exactSchema<DecorInput>()(
  z.strictObject({
    ...base,
    cutting: CuttingSchema.pick({ spindleSpeed: true, feedRate: true, plungeRate: true }),
    operation: z.strictObject({
      id: z.string(),
      surface: z.number(),
      area: RegionSchema,
      slope: z
        .strictObject({
          gradient: Vec2Schema,
          z0: z.number(),
          runsOut: z.literal(true).exactOptional(),
        })
        .exactOptional(),
      bounds: z.tuple([z.number(), z.number(), z.number(), z.number()]).exactOptional(),
      rows: z.array(SlopeRowSchema).readonly().exactOptional(),
      clamped: z.literal(true).exactOptional(),
      layers: z
        .array(z.strictObject({ lift: z.number(), rows: z.array(SlopeRowSchema).readonly() }))
        .readonly()
        .exactOptional(),
      brush: z
        .strictObject({ stock: Vec2Schema, free: RegionSchema.exactOptional() })
        .exactOptional(),
    }),
    strategy: z.strictObject({
      pattern: z.enum(DECOR_PATTERNS),
      depthMax: z.number(),
      depthMin: z.number(),
      pitch: z.number(),
      angle: z.number(),
      angle2: z.number().exactOptional(),
      strokeLength: z.number().exactOptional(),
      strokeMin: z.number().exactOptional(),
      overlap: z.number().exactOptional(),
      variation: z.number().exactOptional(),
      seed: z.number().int(),
      centreX: z.number().exactOptional(),
      centreY: z.number().exactOptional(),
      waves: z.number().exactOptional(),
      hub: z.number().exactOptional(),
      spot: z.number().exactOptional(),
      ramp: z.number().exactOptional(),
      scallop: z.number().exactOptional(),
      stockAxial: z.number().exactOptional(),
      margin: z.number().exactOptional(),
      marginSides: z.array(z.enum(MARGIN_SIDES)).exactOptional(),
      bothWays: z.literal(true).exactOptional(),
      strip: z.array(z.number()).readonly().exactOptional(),
      spotMotion: z.literal('touch').exactOptional(),
      dwell: z.number().exactOptional(),
    }),
  }),
)

/** A witness mark (alignment aid, S14): a spot (`from` = `to`) or a line at `depth`, face frame. */
export const MarkInputSchema = exactSchema<MarkInput>()(
  z.strictObject({
    ...base,
    cutting: DrillCuttingSchema,
    operation: z.strictObject({
      id: z.string(),
      from: Vec2Schema,
      to: Vec2Schema,
      depth: z.number(),
    }),
    strategy: z.strictObject({}).strict() as unknown as z.ZodType<Record<string, never>>,
  }),
)
