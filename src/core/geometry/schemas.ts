/**
 * Zod schemas of the geometry data that crosses a worker boundary: `PartGeometryInput` (checked
 * in the worker), `PartEvaluation` and `DfmWarning` (checked in the host).
 * Doc: docs/architecture/workers.md#zod-at-the-boundary
 *
 * Each schema is checked against its interface in `model.ts` / `evaluate.ts` by `exactSchema` (a
 * key the schema lacks fails the typecheck); the input's are strict objects (a key the type lacks
 * fails the parse), so neither drops a field (DF710, DF971, DF1083). Optional fields use
 * `exactOptional` (the project compiles with `exactOptionalPropertyTypes`).
 */
import { z } from 'zod'
import { exactSchema } from '../../shared/exact-schema'
import type { AheadWall, ChamferRecess, FilletRay, RampPlace, RecessWall } from './chamfer-recess'
import type { PartAtStep, PartEvaluation } from './evaluate'
import { DIRECTIONS } from './face'
import type { Element, Loop, Region } from './2d/model'
import {
  DFM_WARNING_CODES,
  type DfmWarning,
  type LineCutter,
  type OperationGeometry,
  type PartGeometryInput,
  type ProfileSkin,
  type ProfileTabs,
  type StockGeometry,
  CutLimit,
} from './model'
import type { EdgeBreakResult } from './edge-break-bevels'
import type { PartEdge } from './part-edges'
import { RELIEF_KINDS, type CornerRelief, type ReliefGeometry } from './relief'

export const Vec2Schema = z.tuple([z.number(), z.number()]).readonly()
export const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]).readonly()

/** 2D elements, loops and regions (src/core/geometry/2d/model.ts) for v0.3 shape contours. */
export const ElementSchema = exactSchema<Element>()(
  z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('line'), a: Vec2Schema, b: Vec2Schema }),
    z.strictObject({
      kind: z.literal('arc'),
      a: Vec2Schema,
      b: Vec2Schema,
      centre: Vec2Schema,
      ccw: z.boolean(),
    }),
  ]),
)
export const LoopSchema = exactSchema<Loop>()(
  z.strictObject({ elements: z.array(ElementSchema).readonly() }),
)
export const RegionSchema = exactSchema<Region>()(
  z.strictObject({
    pieces: z
      .array(z.strictObject({ outer: LoopSchema, holes: z.array(LoopSchema).readonly() }))
      .readonly(),
  }),
)

const ContourSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('rectangle'),
    length: z.number(),
    width: z.number(),
    cornerRadius: z.number(),
  }),
  z.strictObject({ kind: z.literal('circle'), radius: z.number() }),
  z.strictObject({ kind: z.literal('region'), region: RegionSchema }),
  z.strictObject({ kind: z.literal('path'), path: LoopSchema }),
])

const ShapeSchema = z.strictObject({ center: Vec2Schema, contour: ContourSchema })
/** v0.1 contours only: what the v0.1 pocket and profile generators take. */
const AnalyticShapeSchema = z.strictObject({
  center: Vec2Schema,
  contour: z.discriminatedUnion('kind', [ContourSchema.options[0], ContourSchema.options[1]]),
})

export const StockGeometrySchema = exactSchema<StockGeometry>()(
  z.strictObject({
    length: z.number(),
    width: z.number(),
    thickness: z.number(),
    shape: z.literal('roundBar').exactOptional(),
  }),
)

const DrillBottomSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('through') }),
  z.strictObject({ kind: z.literal('flat'), depth: z.number() }),
  z.strictObject({ kind: z.literal('drillPoint'), depth: z.number(), pointAngle: z.number() }),
])

const direction = z.enum(DIRECTIONS).exactOptional()
/** SM-10b: the user plane a facing, pocket or drilling stands on (docs/architecture/stock-model.md#the-user-plane-design). */
const plane = z
  .strictObject({
    id: z.string(),
    frame: z.strictObject({ origin: Vec3Schema, u: Vec3Schema, v: Vec3Schema, n: Vec3Schema }),
    // DF409: the raw stock above the plane, a through cut's material below it (tool reach)
    above: z.number().exactOptional(),
    through: z.number().exactOptional(),
  })
  .exactOptional()

/**
 * DF280: a sloped floor (face frame). Without it the geometry worker's parse dropped the slope and
 * the app drew a flat floor (slice 2, docs/modes/sloped-floor.md#implementation-notes-df280-slice-2).
 */
const slope = z
  .strictObject({ gradient: Vec2Schema, z0: z.number(), runsOut: z.literal(true).exactOptional() })
  .exactOptional()

/** EB3b: what takes a stock outline off (a pocket, an outline profile, a facing region). */
const StockEdgeCutSchema = z.strictObject({
  by: z.string(),
  shape: ShapeSchema,
  gone: z.enum(['inside', 'outside']),
})

const CornerReliefSchema = z.strictObject({
  index: z.number(),
  at: Vec2Schema,
  centre: Vec2Schema,
  from: Vec2Schema.exactOptional(),
  wall: z.enum(['a', 'b']).exactOptional(),
} satisfies Record<keyof CornerRelief, z.ZodType>)
/** Corner reliefs: the tabs and checks read the outline without them. */
const ReliefSchema = z
  .strictObject({
    kind: z.enum(RELIEF_KINDS),
    bare: ShapeSchema,
    toolRadius: z.number().exactOptional(),
    radius: z.number().exactOptional(),
    corners: z.array(CornerReliefSchema).readonly(),
    unjoined: z.array(CornerReliefSchema).readonly().exactOptional(),
    picked: z.array(z.number()).readonly().exactOptional(),
    missing: z.array(z.number()).readonly().exactOptional(),
  } satisfies Record<keyof ReliefGeometry, z.ZodType>)
  .exactOptional()

export const FacingGeometrySchema = z.strictObject({
  kind: z.literal('facing'),
  id: z.string(),
  direction,
  plane,
  depth: z.number(),
  region: ShapeSchema.exactOptional(),
  slope,
})
export const PocketGeometrySchema = z.strictObject({
  kind: z.literal('pocket'),
  id: z.string(),
  direction,
  plane,
  onZ: z.number(),
  shape: ShapeSchema,
  depth: z.number(),
  floorRadius: z.number(),
  through: z.literal(true).exactOptional(),
  letters: z.literal(true).exactOptional(),
  cells: z.literal(true).exactOptional(),
  runsOut: z.literal(true).exactOptional(),
  // DF108, DF122, DF180: a roughing pocket, its owner and its tool's share
  roughing: z.literal(true).exactOptional(),
  roughingOf: z.string().exactOptional(),
  roughingShare: z.number().exactOptional(),
  throughDepth: z.number().exactOptional(),
  slope,
  relief: ReliefSchema,
  // EB3c: an edge break's vertical stock corner
  stockCorner: z
    .strictObject({
      corner: z.number().int().min(0).max(3),
      probe: Vec2Schema,
      cuts: z.array(StockEdgeCutSchema).readonly().exactOptional(),
    })
    .exactOptional(),
})
export const DrillingGeometrySchema = z.strictObject({
  kind: z.literal('drilling'),
  id: z.string(),
  direction,
  plane,
  onZ: z.number(),
  center: Vec2Schema,
  diameter: z.number(),
  bottom: DrillBottomSchema,
  throughDepth: z.number().exactOptional(),
})
// a field missing here is dropped on the way to the worker: the tabs lost their `lift` (DF971)
const TabsSchema = z.strictObject({
  count: z.number(),
  width: z.number(),
  thickness: z.number(),
  lift: z.number().exactOptional(),
  lifts: z.array(z.number()).readonly().exactOptional(),
  positions: z.array(z.number()).readonly().exactOptional(),
  holds: z
    .array(z.tuple([z.number(), z.number()]).readonly())
    .readonly()
    .exactOptional(),
} satisfies Record<keyof ProfileTabs, z.ZodType>)
export const ProfileGeometrySchema = z.strictObject({
  kind: z.literal('profile'),
  id: z.string(),
  direction,
  plane,
  shape: ShapeSchema,
  side: z.enum(['outside', 'inside', 'on']),
  slotWidth: z.number(),
  depth: z.number().exactOptional(),
  onZ: z.number().exactOptional(),
  throughDepth: z.number().exactOptional(),
  tabs: TabsSchema,
  // DF122 R4: a roughing profile and its owner
  roughing: z.literal(true).exactOptional(),
  roughingOf: z.string().exactOptional(),
  // a field missing here is dropped on the way to the worker (DF710): the part would lose its skin
  skin: z
    .strictObject({
      thickness: z.number(),
      pass: z.boolean(),
      extent: z.number(),
      lift: z.number().exactOptional(),
    } satisfies Record<keyof ProfileSkin, z.ZodType>)
    .exactOptional(),
  relief: ReliefSchema,
  // DF1198 LC4: a tabbed through Line
  line: z.literal(true).exactOptional(),
})

/** The generator input of `generatePocket` (v0.1 contours). */
export const AnalyticPocketGeometrySchema = PocketGeometrySchema.extend({
  shape: AnalyticShapeSchema,
})
/** The generator input of `generateProfile` (v0.1 contours, outside / inside through). */
export const AnalyticProfileGeometrySchema = ProfileGeometrySchema.omit({
  depth: true,
  onZ: true,
  skin: true,
}).extend({
  shape: AnalyticShapeSchema,
  side: z.enum(['outside', 'inside']),
  tabs: TabsSchema.omit({ positions: true }),
})

/**
 * The walls around a chamfer (chamfer-recess.ts). `satisfies Record<keyof …>`: a field missing here
 * is dropped on the way to the worker, and the generator then cuts a wall it does not know (DF710).
 */
const recessWall = {
  clearance: z.number(),
  height: z.number().exactOptional(),
  fillet: z.strictObject({ radius: z.number(), from: z.number() }).exactOptional(),
  across: z.literal(true).exactOptional(),
  ahead: z
    .strictObject({
      along: z.number(),
      from: z.number(),
      to: z.number(),
      runOut: z.literal(true).exactOptional(),
      corner: z.strictObject({ room: z.number(), short: z.number() }).exactOptional(),
    } satisfies Record<keyof AheadWall, z.ZodType>)
    .exactOptional(),
  ramp: z
    .strictObject({
      along: z.number(),
      turn: z.number(),
      room: z.number().exactOptional(),
    } satisfies Record<keyof RampPlace, z.ZodType>)
    .exactOptional(),
} satisfies Record<keyof RecessWall, z.ZodType>
const RecessWallSchema = z.strictObject(recessWall)
const ChamferRecessSchema = z.strictObject({
  ...recessWall,
  more: z.array(RecessWallSchema).readonly().exactOptional(),
  mitre: z.array(RecessWallSchema).readonly().exactOptional(),
  room: z.number().exactOptional(),
  bore: z.number().exactOptional(),
  slope: z
    .array(
      z.strictObject({
        at: Vec2Schema,
        into: Vec2Schema,
        edge: z.number(),
        up: z.number(),
        room: z.number(),
        from: z.number(),
        to: z.number(),
        face: z.number(),
        rise: z.number(),
        steep: z.number(),
      } satisfies Record<keyof FilletRay, z.ZodType>),
    )
    .readonly()
    .exactOptional(),
  followed: z.literal(true).exactOptional(),
} satisfies Record<keyof ChamferRecess, z.ZodType>)

export const ChamferGeometrySchema = z.strictObject({
  kind: z.literal('chamfer'),
  id: z.string(),
  direction,
  plane,
  onZ: z.number(),
  center: Vec2Schema,
  edgeOf: z.string(),
  edgeDiameter: z.number(),
  diameter: z.number(),
  angle: z.number(),
  stepdown: z.number().exactOptional(),
  edgeCore: z.literal(true).exactOptional(),
  recess: ChamferRecessSchema.exactOptional(),
  tipLimit: z.number().exactOptional(),
})

/** Edge chamfer (E1, E2): a bevel along a general edge (docs/modes/edge-chamfers.md#implementation-e1). */
export const LoopChamferGeometrySchema = z.strictObject({
  kind: z.literal('chamfer'),
  id: z.string(),
  direction,
  plane,
  onZ: z.number(),
  edgeOf: z.string(),
  edge: z.strictObject({
    shape: ShapeSchema,
    side: z.enum(['inside', 'outside']),
    depth: z.number().exactOptional(),
    within: z.strictObject({ min: Vec2Schema, max: Vec2Schema }).exactOptional(),
    loops: z.array(z.number().int().nonnegative()).readonly().exactOptional(),
    tabs: z
      .array(z.strictObject({ at: Vec2Schema, width: z.number() }))
      .readonly()
      .exactOptional(),
    pattern: z.literal(true).exactOptional(),
    // EB3b: a stock face's outline
    stock: z
      .strictObject({
        sides: z.array(z.number().int().min(0).max(3)).readonly().exactOptional(),
        cuts: z.array(StockEdgeCutSchema).readonly().exactOptional(),
        // EB3c: the vertical corners corner pockets clip
        clips: z
          .array(
            z.strictObject({
              corner: z.number().int().min(0).max(3),
              size: z.number().positive(),
              round: z.literal(true).exactOptional(),
            }),
          )
          .readonly()
          .exactOptional(),
      })
      .exactOptional(),
    // EB3d: single sides of a cut loop
    sides: z
      .strictObject({
        sides: z.array(z.number().int().nonnegative()).readonly(),
        count: z.number().int().positive(),
      })
      .exactOptional(),
    // DF668: the material's top along an edge that is not level
    top: z
      .strictObject({
        chains: z
          .array(z.array(z.tuple([z.number(), z.number(), z.number()]).readonly()).readonly())
          .readonly(),
      })
      .exactOptional(),
  }),
  width: z.number(),
  angle: z.number(),
  cornerLift: z.literal(true).exactOptional(),
  // EB6: a fillet's radius
  radius: z.number().exactOptional(),
  recess: ChamferRecessSchema.exactOptional(),
  tipLimit: z.number().exactOptional(),
})

/** The groove a one-sided chamfer bevels. */
export const ChamferWallSchema = z.strictObject({
  elements: z.array(ElementSchema).min(1).readonly(),
  closed: z.literal(true).exactOptional(),
  halfWidth: z.number(),
  side: z.enum(['left', 'right']),
  capped: z.literal(true).exactOptional(),
  floor: z.number().exactOptional(),
})

/** DF147 SL4: a one-sided chamfer along a through Line (engraved-patterns.md § Simple Line). */
export const WallChamferGeometrySchema = z.strictObject({
  kind: z.literal('chamfer'),
  id: z.string(),
  direction,
  plane,
  onZ: z.number(),
  edgeOf: z.string(),
  wall: ChamferWallSchema,
  width: z.number(),
  angle: z.number(),
  recess: ChamferRecessSchema.exactOptional(),
})

/** Line (engraved-patterns.md E1): docs/modes/engraved-patterns.md#implementation-e1. */
/** A Line's cutter, in its geometry and in a run mark (`CutMarkDTO.cutters`). */
export const LineCutterSchema = exactSchema<LineCutter>()(
  z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('vBit'),
      diameter: z.number(),
      angle: z.number(),
      tipDiameter: z.number(),
    }),
    z.strictObject({
      kind: z.literal('taperedBall'),
      diameter: z.number(),
      tipDiameter: z.number(),
      taperAngle: z.number(),
    }),
    z.strictObject({ kind: z.literal('ball'), diameter: z.number() }),
    z.strictObject({ kind: z.literal('flat'), diameter: z.number() }),
  ]),
)

export const LineGeometrySchema = z.strictObject({
  kind: z.literal('line'),
  id: z.string(),
  direction,
  plane,
  onZ: z.number(),
  paths: z.array(ShapeSchema).readonly(),
  depth: z.union([
    z.strictObject({ start: z.number(), end: z.number() }),
    z.strictObject({ min: z.number(), max: z.number() }),
  ]),
  levels: z
    .array(
      z
        .discriminatedUnion('kind', [
          z.strictObject({
            kind: z.literal('path'),
            u: z.array(z.number()).readonly(),
            level: z.array(z.number()).readonly(),
          }),
          z.strictObject({ kind: z.literal('loops'), level: z.number() }),
        ])
        .nullable(),
    )
    .readonly()
    .exactOptional(),
  blend: z.number().exactOptional(),
  // a split piece's cell: the lines are cut there
  within: z.strictObject({ min: Vec2Schema, max: Vec2Schema }).exactOptional(),
  cutter: LineCutterSchema,
  through: z.literal(true).exactOptional(),
  walled: z.literal(true).exactOptional(),
  cut: z.literal(true).exactOptional(),
  // DF185: a layer joint's groove's V-bit angle
  vAngle: z.number().exactOptional(),
})

/** DF234 LZ7: a mark the laser draws (docs/modes/design-mark.md#geometry): removes nothing. */
export const MarkGeometrySchema = z.strictObject({
  kind: z.literal('mark'),
  id: z.string(),
  direction,
  plane,
  onZ: z.number(),
  shapes: z.array(ShapeSchema).readonly(),
  fill: z.literal(true).exactOptional(),
  fillOpen: z.literal(true).exactOptional(),
})

/** DF1359: a surface finish (docs/modes/surface-finish.md#model): the face stays where it is. */
export const SurfaceFinishGeometrySchema = z.strictObject({
  kind: z.literal('surfaceFinish'),
  id: z.string(),
  direction,
  plane,
  onZ: z.number(),
  shape: ShapeSchema.exactOptional(),
  floor: z.strictObject({ shape: ShapeSchema, radius: z.number() }).exactOptional(),
  finish: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('perlage') }),
    z.strictObject({ kind: z.literal('brushed'), angle: z.number() }),
  ]),
})

// two chamfer shapes share `kind`: the circular one first (it needs `center`), then the loop one
export const OperationGeometrySchema = exactSchema<OperationGeometry>()(
  z.union([
    z.discriminatedUnion('kind', [
      FacingGeometrySchema,
      PocketGeometrySchema,
      DrillingGeometrySchema,
      ProfileGeometrySchema,
      ChamferGeometrySchema,
      LineGeometrySchema,
      MarkGeometrySchema,
      SurfaceFinishGeometrySchema,
    ]),
    LoopChamferGeometrySchema,
    WallChamferGeometrySchema,
  ]),
)

const EdgeBreakEdgeSchema = z.strictObject({
  operation: z.string(),
  level: z.string().exactOptional(),
  at: z
    .strictObject({
      face: z.string(),
      ends: z.tuple([z.string(), z.string()]).readonly().exactOptional(),
    })
    .exactOptional(),
})

/** `PartEdge` (part-edges.ts). */
const PartEdgeSchema = exactSchema<PartEdge>()(
  z.object({
    direction: z.enum(DIRECTIONS),
    wall: z.string(),
    face: z.string(),
    ends: z.tuple([z.string(), z.string()]).readonly().nullable(),
    open: z.tuple([z.boolean(), z.boolean()]).readonly(),
    foot: z
      .tuple([z.array(Vec2Schema).readonly(), z.array(Vec2Schema).readonly()])
      .readonly()
      .exactOptional(),
    beside: z
      .array(z.tuple([Vec2Schema, Vec2Schema]).readonly())
      .readonly()
      .exactOptional(),
    points: z.array(Vec3Schema).readonly(),
    element: ElementSchema.nullable(),
    length: z.number(),
  }),
)

/** `EdgeBreakResult` (edge-break-bevels.ts). */
const EdgeBreakResultSchema = exactSchema<EdgeBreakResult>()(
  z.object({
    operation: z.string(),
    bevel: z.enum(['loops', 'runs', 'none']),
    none: z.enum(['gone', 'level', 'at', 'steep', 'failed']).exactOptional(),
    uncut: z.enum(['height', 'slope', 'step', 'more']).exactOptional(),
    missed: z.number().exactOptional(),
    steep: z.number().exactOptional(),
    failed: z.number().exactOptional(),
    beside: z.number().exactOptional(),
    runs: z.array(PartEdgeSchema).readonly().exactOptional(),
  }),
)

const CutLimitSchema = exactSchema<CutLimit>()(
  z.strictObject({
    operation: z.string(),
    within: z
      .array(z.strictObject({ min: Vec3Schema, max: Vec3Schema }))
      .readonly()
      .exactOptional(),
    uncut: z.array(z.number()).readonly().exactOptional(),
  }),
)

export const PartGeometryInputSchema = exactSchema<PartGeometryInput>()(
  z.strictObject({
    stock: StockGeometrySchema,
    operations: z.array(OperationGeometrySchema).readonly(),
    references: z
      .array(z.strictObject({ operation: z.string(), parameter: z.string(), surface: z.string() }))
      .readonly()
      .exactOptional(),
    dependants: z.record(z.string(), z.array(z.string()).readonly()).readonly().exactOptional(),
    cloneGroups: z.array(z.array(z.string()).readonly()).readonly().exactOptional(),
    edgeBreaks: z.array(z.array(EdgeBreakEdgeSchema).readonly()).readonly().exactOptional(),
    bevels: z.array(EdgeBreakResultSchema).readonly().exactOptional(),
    readEdges: z.literal(true).exactOptional(),
    limits: z.array(CutLimitSchema).readonly().exactOptional(),
  }),
)

/** `DfmWarning` (model.ts); values in mm. Also the result schema of the design commands. */
export const DfmWarningSchema = exactSchema<DfmWarning>()(
  z
    .object({
      code: z.enum(DFM_WARNING_CODES),
      severity: z.enum(['warning', 'info']),
      message: z.string().describe('English, values in mm'),
      operation: z.string().describe('Id of the operation the warning is about'),
      parameter: z
        .string()
        .exactOptional()
        .describe('Its parameter to change, e.g. shape.cornerRadius'),
      params: z.record(
        z.string(),
        z.union([
          z.number(),
          z.string(),
          z.boolean(),
          z.array(z.string()).readonly(),
          z.array(z.number()).readonly(),
        ]),
      ),
      suggestion: z
        .object({ relation: z.enum(['atLeast', 'atMost']), value: z.number() })
        .exactOptional()
        .describe('Suggested value of the parameter (mm)'),
    })
    .describe('A DFM warning: never blocks, derived, never stored'),
)

const partAtStep = {
  positions: z.instanceof(Float32Array),
  indices: z.instanceof(Uint32Array),
  triangleSurface: z.instanceof(Uint32Array),
  surfaces: z.array(z.string()).readonly(),
  volume: z.number(),
  stats: z.object({ ms: z.number(), triangles: z.number() }),
}

/** `PartAtStep` (evaluate.ts). */
export const PartAtStepSchema = exactSchema<PartAtStep>()(
  z.object({
    ...partAtStep,
    solidEdges: z
      .object({
        runs: z.array(PartEdgeSchema).readonly(),
        ridges: z.array(PartEdgeSchema).readonly(),
      })
      .exactOptional(),
  }),
)

export const PartEvaluationSchema = exactSchema<PartEvaluation>()(
  z.object({
    ...partAtStep,
    pieces: z.number(),
    warnings: z.array(DfmWarningSchema).readonly(),
    edges: z
      .array(
        z.object({
          operations: z.array(z.string()).readonly(),
          runs: z.array(PartEdgeSchema).readonly().nullable(),
        }),
      )
      .readonly(),
    breaks: z.array(EdgeBreakResultSchema).readonly(),
    construction: z
      .array(
        z.object({
          surface: z.string(),
          consumedBy: z.array(z.string()).readonly(),
          referencedBy: z
            .array(z.object({ operationId: z.string(), param: z.string() }).readonly())
            .readonly(),
          patch: z.object({
            direction: z.enum(DIRECTIONS),
            z: z.number(),
            loops: z
              .array(z.array(z.tuple([z.number(), z.number()]).readonly()).readonly())
              .readonly(),
          }),
        }),
      )
      .readonly(),
  }),
)
