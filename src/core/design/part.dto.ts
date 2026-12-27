/**
 * Persisted shape of a part, its operations and named shapes (record `parts/<id>.json`).
 * Shape only; constraints live in validate.ts and shape.ts. Doc: docs/modes/design.md#part-and-stock-v01,
 * docs/modes/design.md#operations-v01, docs/modes/design.md#implementation-task-25
 */
import { z } from 'zod'
import { ItemIdSchema, NAME_MAX, quantityDto } from '../library/item'
import { GENERALIZED_TOOL_TYPES } from '../library/tool.dto'
import { FeatureDtoSchema, FeatureIdSchema, FeatureRoleSchema } from './feature.dto'
import { NotesDtoSchema } from './notes'
import { ShapeDtoSchema, ShapeIdSchema, StoredShapeIdSchema } from './shape.dto'
import { DIRECTIONS } from '../geometry/face'
import { LineCutterSchema } from '../geometry/schemas'
import { PLANE_HINGES, PLANE_ID_PATTERN } from '../geometry/plane'
import { RELIEF_KINDS, RELIEF_WALLS } from '../geometry/relief'

const length = () => quantityDto('length')

/**
 * `facing1`, `pocket2`, `drill3`, `profile1`: kind prefix + number, immutable; an owned operation
 * of a feature (v0.4) is `<featureId>_<role>` (`hole1_drill`, `clones1_3_pocket2`,
 * docs/modes/features.md#expansion-and-owned-operations A3). Kept short: it is in many schemas.
 */
export const OPERATION_ID_PATTERN = /^[a-z][a-zA-Z]*[1-9]\d*(_\w+)*$/

// No description: the primer says once that pocket1's surfaces are pocket1.floor… (tools/list budget).
export const OperationIdSchema = z.string().regex(OPERATION_ID_PATTERN)

/**
 * `stock.top`, `stock.side[1]`, `facing1.floor`, `profile1.tab[0].top`, …
 * (docs/architecture/geometry.md); a face target, docs/modes/design-v0.2.md#face-targets-generalised-on.
 */
export const SurfaceIdSchema = z
  .string()
  .min(1)
  .max(128)
  .describe('Surface id, e.g. stock.top or facing1.floor')

/** A surface id without the description (tools/list budget: it is listed three times below). */
const runSurface = z.string().min(1).max(128)

/** RE3: one run of an edge: on this face, between these two end surfaces. */
export const EdgeRunAtSchema = z.object({
  face: runSurface,
  ends: z.tuple([runSurface, runSurface]).optional(),
})

/** Point `[u, v]` in the face frame of the operation's `on` (`[x, y]` on the top face). */
export const PointDtoSchema = z.tuple([length(), length()])
export type PointDTO = z.output<typeof PointDtoSchema>

/** One coordinate of a placement anchor in the face frame (design-v0.2.md#placement-anchors). */
export const ANCHOR_POINTS = ['min', 'centre', 'max'] as const
export type AnchorPoint = (typeof ANCHOR_POINTS)[number]

/** Which of the nine points of the shape's bounding rectangle its `center` gives. */
export const AnchorDtoSchema = z.object({ u: z.enum(ANCHOR_POINTS), v: z.enum(ANCHOR_POINTS) })
export type AnchorDTO = z.output<typeof AnchorDtoSchema>

/**
 * The shape of a pocket or profile: an inline rectangle or circle, or (v0.3) a part's named shape
 * placed by the `named` kind (docs/modes/design-v0.3.md#placing-a-shape-on-a-face). `center` is
 * the anchor point of the placed (rotated, mirrored) bounding box; absent `anchor` = the centre
 * (v0.1 records load unchanged, and it is written only when it is not the centre). `rotation`
 * (counter-clockwise about the anchor point) and `mirror` are written only when set.
 */
export const OperationShapeDtoSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('rectangle'),
    center: PointDtoSchema,
    anchor: AnchorDtoSchema.optional(),
    length: length().describe('Size along X'),
    width: length().describe('Size along Y'),
    cornerRadius: length(),
    // DF120: cornerRadius is half the narrowest side and follows size edits
    round: z.literal(true).optional(),
    rotation: quantityDto('angle').optional(),
  }),
  z.object({
    kind: z.literal('circle'),
    center: PointDtoSchema,
    anchor: AnchorDtoSchema.optional(),
    diameter: length(),
  }),
  z.object({
    kind: z.literal('named'),
    shapeId: StoredShapeIdSchema,
    center: PointDtoSchema,
    anchor: AnchorDtoSchema.optional(),
    rotation: quantityDto('angle').optional(),
    /** Flips the shape frame's x before rotating; absent = not mirrored. */
    mirror: z.literal(true).optional(),
    /**
     * Uniform scale about the anchor point, before rotation and mirror; absent = 1 (Line paths
     * E2; pockets and profiles D2, docs/modes/design-llm-first.md#placement-scale).
     */
    scale: z.number().positive().max(1000).optional(),
  }),
])
/**
 * Shapes one mark draws at most, the first included (DF1364; measured in `mark-shapes.perf.ts`,
 * docs/modes/design-mark.md#several-shapes-df1364).
 */
export const MARK_SHAPES_MAX = 1000

const [rectangleShape, circleShape, namedShape] = OperationShapeDtoSchema.options
/**
 * A mark's shape: a pocket's, or several named shapes placed as one (DF1364). `moreShapeIds` are
 * drawn with `shapeId`, each where it lies to it in their own coordinates; the placement is that
 * of their common box. Absent = the one shape, as before.
 */
export const MarkShapeDtoSchema = z.discriminatedUnion('kind', [
  rectangleShape,
  circleShape,
  namedShape.extend({
    moreShapeIds: z
      .array(StoredShapeIdSchema)
      .min(1)
      .max(MARK_SHAPES_MAX - 1)
      .optional(),
  }),
])
/** Any operation's shape; only a mark's has `moreShapeIds`. */
export type OperationShapeDTO = z.output<typeof MarkShapeDtoSchema>

/** One symmetric `±` per kind; the value is the deviation (`0.1 mm` = ±0.1 mm). */
export const GeneralToleranceDtoSchema = z.object({
  length: length().optional(),
  angle: quantityDto('angle').optional(),
})
export type GeneralToleranceDTO = z.output<typeof GeneralToleranceDtoSchema>

/**
 * The operation's tool field (docs/modes/design-v0.2.md#data-model): a generalized tool (type and
 * diameter, no lengths) or a specific library tool held as a tool snapshot of the project.
 */
export const DesignToolDtoSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('generalized'),
    type: z.enum(GENERALIZED_TOOL_TYPES),
    diameter: length(),
    cornerRadius: length().optional().describe('Bull nose only'),
    angle: quantityDto('angle').optional().describe('Chamfer mill only: included angle'),
  }),
  z.object({ kind: z.literal('specific'), snapshotId: z.string().min(1) }),
])
export type DesignToolDTO = z.output<typeof DesignToolDtoSchema>

const common = {
  id: OperationIdSchema,
  name: z.string().min(1).max(NAME_MAX),
  generalTolerance: GeneralToleranceDtoSchema.optional(),
  /** Absent = auto, nothing chosen yet (v0.1 records); the next Apply chooses one. */
  tool: DesignToolDtoSchema.optional(),
  /** Set by any user choice of the tool; absent = auto. */
  toolLocked: z.literal(true).optional(),
  /** Owned operations of a feature (v0.4): both or neither (features.md#persistence-high-level). */
  featureId: FeatureIdSchema.optional(),
  featureRole: FeatureRoleSchema.optional(),
}

/** A Hole feature's bottoms. */
export const HOLE_BOTTOMS = ['through', 'flat', 'drillPoint'] as const
export type HoleBottomKind = (typeof HOLE_BOTTOMS)[number]
/** `spot` (DF1294): the cone of a V-bit on a hole's centre (docs/modes/design.md#spot-df1294). */
export const DRILL_BOTTOMS = [...HOLE_BOTTOMS, 'spot'] as const
export type DrillBottomKind = (typeof DRILL_BOTTOMS)[number]
/** `on` (v0.3) cuts centred on the loop or open path (design-v0.3.md#cut-side-and-open-shapes). */
export const PROFILE_SIDES = ['outside', 'inside', 'on'] as const
export type ProfileSide = (typeof PROFILE_SIDES)[number]

/** Absent on a facing or profile = `stock.top` (v0.1 records load unchanged). */
const stockFaceOn = SurfaceIdSchema.optional().describe(
  'Stock face it starts from; default stock.top',
)

export const BAND_EDGE_VALUES = ['front', 'back', 'left', 'right'] as const

/**
 * DF145: the part of the face a facing faces: a band `width` deep from one stock edge (face
 * frame: front = lowest v, left = lowest u), or a shape placed as a pocket's; absent = the whole
 * face (records stay unchanged). Doc: docs/modes/design.md#facing-region-hardening-df145
 */
export const FacingRegionDtoSchema = z.union([
  z.object({
    band: z.object({ edge: z.enum(BAND_EDGE_VALUES), width: length() }),
  }),
  z.object({ shape: OperationShapeDtoSchema }),
])

export const FacingDtoSchema = z.object({
  kind: z.literal('facing'),
  ...common,
  on: stockFaceOn,
  depth: length(),
  region: FacingRegionDtoSchema.optional(),
  /** DF280: a sloped floor parallel to this user plane (absent: flat). Doc: docs/modes/sloped-floor.md#model */
  slope: z.string().optional(),
})
export type FacingDTO = z.output<typeof FacingDtoSchema>
/** DF122: a roughing pass's stock to leave on walls and floor (docs/modes/roughing.md#stock-to-leave-wall-and-floor). */
export const RoughingMarginsDtoSchema = z.object({
  wall: length().optional(),
  floor: length().optional(),
})

/** Corner reliefs (docs/modes/corner-reliefs.md#model) of a pocket or profile. */
export const ReliefsDtoSchema = z.object({
  kind: z.enum(RELIEF_KINDS),
  /** The picked corners; absent: every sharp inside corner. */
  corners: z.array(z.number().int().nonnegative()).optional(),
  /** Absent: `longer`. */
  tboneWall: z.enum(RELIEF_WALLS).optional(),
  cornerWalls: z
    .array(z.object({ corner: z.number().int().nonnegative(), wall: z.enum(RELIEF_WALLS) }))
    .optional(),
  clearance: length(),
  /** Only in a run mark's as-cut operations: the cutter's Ø (mm), which sets the reliefs' size. */
  cutDiameter: z.number().positive().optional(),
})
export type ReliefsDTO = z.output<typeof ReliefsDtoSchema>

export const PocketDtoSchema = z.object({
  kind: z.literal('pocket'),
  ...common,
  on: SurfaceIdSchema,
  shape: OperationShapeDtoSchema,
  depth: length(),
  floorRadius: length(),
  /** Patterns P4: a through pocket (a pattern's `through`; since DF116 any pocket's). */
  through: z.literal(true).optional(),
  /** DF108: a roughing pocket (a pattern's `roughing`, DF122 a pocket's `roughingPass`). */
  roughing: z.literal(true).optional(),
  /**
   * DF122: this pocket owns the roughing pocket `<id>_roughing` (absent = off); the stock to leave
   * (absent = the defaults). Doc: docs/modes/roughing.md#model
   */
  roughingPass: RoughingMarginsDtoSchema.optional(),
  /** DF122: the roughing pocket's owner (a plain pocket with `roughingPass`). */
  roughingOf: OperationIdSchema.optional(),
  /** DF122: the roughing pocket's stock to leave, copied from its owner (absent = defaults). */
  leave: RoughingMarginsDtoSchema.optional(),
  /** DF280: a sloped floor parallel to this user plane (absent: flat). Doc: docs/modes/sloped-floor.md#model */
  slope: z.string().optional(),
  /**
   * DF1194: a mirrored Clones instance's slope: the face axes it is mirrored in (absent: none).
   * Written by the Clones expansion only. Doc: docs/modes/clones-mirror.md#slopes-and-the-flip-switch-df1194
   */
  slopeFlip: z.enum(['u', 'v', 'uv']).optional(),
  reliefs: ReliefsDtoSchema.optional(),
  /**
   * EB3c: an edge break's corner pocket: the vertical stock corner it breaks (0–3: front-left,
   * front-right, back-right, back-left), the setback in mm and a fillet's `round`.
   * Doc: docs/plans/proposal-edge-finishes.md#implementation-eb3c
   */
  stockCorner: z
    .object({
      corner: z.number().int().min(0).max(3),
      size: z.number().positive(),
      round: z.literal(true).optional(),
    })
    .optional(),
})
export const DrillingDtoSchema = z.object({
  kind: z.literal('drilling'),
  ...common,
  on: SurfaceIdSchema,
  center: PointDtoSchema,
  diameter: length(),
  bottom: z.enum(DRILL_BOTTOMS),
  depth: length().optional().describe('Not for through holes'),
  pointAngle: quantityDto('angle').optional().describe('drillPoint, spot only'),
})
/** Onion skin (docs/modes/onion-skin.md#model): what holds a through profile instead of tabs. */
export const ProfileSkinDtoSchema = z.object({
  /** Up from the slot's bottom, as a tab's. */
  thickness: length(),
  /** A skin pass cuts it at the end of the setup; false: it stays, to be cut by hand. */
  pass: z.boolean(),
  /** A program pause before the skin pass. */
  pause: z.boolean(),
})
export type ProfileSkinDTO = z.output<typeof ProfileSkinDtoSchema>

export const ProfileDtoSchema = z.object({
  kind: z.literal('profile'),
  ...common,
  on: stockFaceOn,
  shape: OperationShapeDtoSchema,
  side: z.enum(PROFILE_SIDES),
  slotWidth: length(),
  /** A blind groove's or step's (DF53) depth below `on`; absent = through (as every v0.2 profile). */
  depth: length().optional(),
  tabs: z.object({
    count: quantityDto('scalar'),
    width: length(),
    thickness: length(),
    /** Distances along the loop from its start point; replace `count` when present (v0.3). */
    positions: z.array(length()).optional(),
  }),
  /** Onion skin: absent = tabs. Present, `tabs` is kept but not built. */
  skin: ProfileSkinDtoSchema.optional(),
  reliefs: ReliefsDtoSchema.optional(),
  /**
   * Machining view only (never stored): the through cut of this profile's skin, the `skin` pass's
   * own operation (src/core/plan/passes/skin.ts).
   */
  skinOf: OperationIdSchema.optional(),
  /** DF122 R4: an `inside`/`outside` profile's roughing pass (as a pocket's `roughingPass`). */
  roughingPass: RoughingMarginsDtoSchema.optional(),
  /** DF122 R4: a roughing profile (no removal of its own, no finishing pass, no tabs). */
  roughing: z.literal(true).optional(),
  /** DF122 R4: the roughing profile's owner. */
  roughingOf: OperationIdSchema.optional(),
  /** DF122 R4: the roughing profile's stock to leave, copied from its owner. */
  leave: RoughingMarginsDtoSchema.optional(),
})

/** A profile's tab count when nothing is to stand in its slot. */
export const NO_TABS: z.output<typeof ProfileDtoSchema>['tabs']['count'] = {
  kind: 'scalar',
  source: '0',
  defaultUnit: '1',
  exact: { num: '0', den: '1' },
}

/**
 * v0.4: a conical bevel at the mouth of an earlier circular drilling, pocket or inside profile (`edgeOf`). `on`
 * is always the edge operation's `on` (commands keep it so; it is stored so every reader sees
 * the face without the edge). docs/modes/design-v0.4.md#chamfer-operation-v04-circular-edges
 */
export const ChamferDtoSchema = z.object({
  kind: z.literal('chamfer'),
  ...common,
  on: SurfaceIdSchema,
  /** An earlier operation, or (EB3b) a stock face whose outline it breaks (`stock.top`, `stock.bottom`). */
  edgeOf: z.union([OperationIdSchema, z.enum(['stock.top', 'stock.bottom'])]),
  /** The chamfer's width at the face (D45); diameter = edge Ø + 2 × width. */
  width: length(),
  angle: quantityDto('angle'),
  /** Present = stepped (v0.4 F7): terraces of at most this height by a flat end mill. */
  stepdown: length().optional(),
  /**
   * Written by a split only, on a piece's loop chamfer whose edge the split clipped
   * (edge-chamfers.md E2): the source's edge shape in the piece's face frame and the piece's
   * cell there (`min`, `max`). The bevel follows that shape within the cell, so the split line
   * and keys are never chamfered. Absent everywhere else.
   */
  sourceEdge: z
    .object({
      shape: OperationShapeDtoSchema,
      within: z.object({ min: PointDtoSchema, max: PointDtoSchema }),
    })
    .optional(),
  /**
   * A general edge's chosen loops (edge-chamfers.md E4a): indices into its loops, per piece the
   * outer loop then its islands; absent = every loop.
   */
  loops: z.array(z.number().int().nonnegative()).min(1).optional(),
  /** E4a: lift the V-bit into sharp inside corners (a mitre); absent = off. */
  cornerLift: z.literal(true).optional(),
  /** DF147 SL4: a through Line's chamfer: the side that stays (of the Line, start to end). */
  edgeSide: z.enum(['left', 'right']).optional(),
  /**
   * EB3b: a stock face's outline: the chosen sides (0–3: front, right, back, left in the face
   * frame); absent = the whole outline. EB3d: a cut loop's chosen elements (`loops` one loop).
   */
  sides: z.array(z.number().int().min(0).max(9999)).min(1).max(500).optional(),
  /** EB3d: a cut loop's element count when its `sides` were picked. */
  sideCount: z.number().int().min(1).max(10000).optional(),
  /** EB6: a fillet (round-over) of this radius; width = radius, angle 90°. Absent = a bevel. */
  radius: length().optional(),
  /** DF668: the surface a general edge's bevel is measured from; absent = the edge's real height. */
  levelFrom: SurfaceIdSchema.optional(),
  /** RE3: only the run of its edge on this face, between these two end surfaces. */
  at: EdgeRunAtSchema.optional(),
})

/** The most placed shapes one Line takes (docs/modes/engraved-patterns.md#line-operation). */
export const LINE_PATHS_MAX = 50

/**
 * A named shape a Line places, as a pocket's `named` shape (E2: with its `scale`, absent = 1,
 * about its anchor point).
 */
export const LinePathDtoSchema = OperationShapeDtoSchema.options[2]

/**
 * DF147 SL2 (engraved-patterns.md § Simple Line): one inline element on the `on` face, in its face
 * frame, instead of a placed shape: a straight segment, or an arc from `start` through `through`
 * to `end` (any sweep below 360°). It is the Line's only path (`inlineAlone`).
 */
export const LineSegmentDtoSchema = z.object({
  segment: z.object({ start: PointDtoSchema, end: PointDtoSchema }),
})
export const LineArcDtoSchema = z.object({
  arc: z.object({ start: PointDtoSchema, through: PointDtoSchema, end: PointDtoSchema }),
})
/** A Line's `paths` item: a placed named shape (Shape mode) or an inline Straight / Arc. */
export const LinePathItemDtoSchema = z.union([
  LinePathDtoSchema,
  LineSegmentDtoSchema,
  LineArcDtoSchema,
])
export type LinePathItemDTO = z.output<typeof LinePathItemDtoSchema>

/**
 * A Line's depth below `on`: one length (constant), `{ start, end }` (linear along each line by
 * arc length) or, E2, `{ min, max }` (from the paths' levels: level 0 → `min`, 1 → `max`), or
 * (DF147 SL3) `'through'`: through the stock (engraved-patterns.md § Cutting the part out along a line).
 */
export const LineDepthDtoSchema = z.union([
  z.literal('through'),
  length(),
  z.object({ start: length(), end: length() }),
  z.object({ min: length(), max: length() }),
])
export type LineDepthDTO = z.output<typeof LineDepthDtoSchema>

/**
 * A Line (engraved-patterns.md E1, E2): a groove along the centreline of every loop and open path
 * of its placed named shapes, at a depth that may change along the line. `blend` (E2, absent =
 * 1 mm): a level step is blended over ±`blend`.
 * Doc: docs/modes/engraved-patterns.md#line-operation
 */
export const LineDtoSchema = z.object({
  kind: z.literal('line'),
  ...common,
  on: SurfaceIdSchema,
  paths: z.array(LinePathItemDtoSchema).min(1).max(LINE_PATHS_MAX),
  depth: LineDepthDtoSchema,
  /** DF1198: a slot cut with a flat end mill; absent = Engrave (a through Line is always a Cut). */
  cut: z.literal(true).optional(),
  blend: length().optional(),
  /**
   * Written by a split only, on a piece's Line that crosses its cell (engraved-patterns.md § Split
   * pieces): the cell in the piece's face frame grown by the groove's half width; the resolved
   * lines are cut there. Absent everywhere else.
   */
  within: z.object({ min: PointDtoSchema, max: PointDtoSchema }).optional(),
  /** DF185: a layer joint's groove: only a V-bit of this angle cuts it (layer-joints.md LJ-F). */
  angle: quantityDto('angle').optional(),
  /** DF1198 LC4: a through Cut's tabs, `count` on each closed path; absent = none. */
  tabs: z.object({ count: quantityDto('scalar'), width: length(), thickness: length() }).optional(),
})

/**
 * A mark (DF234 LZ7): shapes or text drawn on a face by the machine's laser, removing nothing: the
 * shape's outline or open paths, or (`fill`) its area hatched. No depth, no tool; how the beam
 * draws it (power, speed, passes, line interval) is the plan's laser pass.
 * Doc: docs/modes/design-mark.md#model
 */
export const MarkDtoSchema = z.object({
  kind: z.literal('mark'),
  ...common,
  on: SurfaceIdSchema,
  shape: MarkShapeDtoSchema,
  /** Fill the shape's area with lines; absent = trace its outline (or open paths). */
  fill: z.literal(true).optional(),
})

/**
 * How a surface finish looks. Each kind brings its own fields: a brushed one the angle of its grain
 * from the face's X. Doc: docs/modes/surface-finish.md#model
 */
export const SurfaceFinishKindSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('perlage') }),
  z.object({ kind: z.literal('brushed'), angle: quantityDto('angle') }),
])
export type SurfaceFinishKind = z.output<typeof SurfaceFinishKindSchema>

/**
 * A surface finish (DF1359): a look given to a flat face, which stays where it is. No depth and no
 * tool: the plan's own-tool pass sets how it is cut. Absent `shape` = the whole face.
 * Doc: docs/modes/surface-finish.md#model
 */
export const SurfaceFinishDtoSchema = z.object({
  kind: z.literal('surfaceFinish'),
  ...common,
  on: SurfaceIdSchema,
  shape: OperationShapeDtoSchema.optional(),
  finish: SurfaceFinishKindSchema,
})

export const OperationDtoSchema = z.discriminatedUnion('kind', [
  FacingDtoSchema,
  PocketDtoSchema,
  DrillingDtoSchema,
  ProfileDtoSchema,
  ChamferDtoSchema,
  LineDtoSchema,
  MarkDtoSchema,
  SurfaceFinishDtoSchema,
])
export type OperationDTO = z.output<typeof OperationDtoSchema>
export type OperationKind = OperationDTO['kind']

/** Part, plan, setup and plan operation ids: file-name safe. */
export const RECORD_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

// No description: the primer says once that ids come from results (llm-api.md#schemas).
export const PartIdSchema = z.string().regex(RECORD_ID_PATTERN)

/** `split1`: one split per part (SP-D); generated operations are `<splitId>_<role>`. */
export const SPLIT_ID_PATTERN = /^split[1-9]\d{0,5}$/
export const SplitIdSchema = z.string().regex(SPLIT_ID_PATTERN)
/**
 * The lines' joint: butt (glue faces, no geometry), puzzle or dovetail key (split parts 4b-2,
 * docs/modes/split-parts.md#implementation-4b), finger or half lap (4d,
 * docs/modes/split-parts.md#implementation-4d).
 */
export const SPLIT_JOINTS = ['butt', 'puzzle', 'dovetail', 'finger', 'halfLap'] as const
export type SplitJoint = (typeof SPLIT_JOINTS)[number]

/**
 * A line's and a level's own id (docs/modes/split-parts.md#a-piece-keeps-its-plans); absent on
 * splits made before it.
 */
export const SplitLineIdSchema = z.string().regex(/^cut[1-9]\d{0,8}$/)
export const SplitLevelIdSchema = z.string().regex(/^level[1-9]\d{0,8}$/)

/**
 * A straight vertical split line through the whole part (4a): `axis` is the coordinate it fixes,
 * `{ axis: 'x', at: 125 }` is the plane x = 125 (it runs along Y).
 */
export const StraightSplitLineDtoSchema = z.object({
  id: SplitLineIdSchema.optional(),
  axis: z.enum(['x', 'y']),
  at: length(),
})
/**
 * A split line along an open named shape of the source part, read in the part frame's top view,
 * edge to edge (split parts 4e, docs/modes/split-parts.md#implementation-4e).
 */
export const ShapeSplitLineDtoSchema = z.object({
  id: SplitLineIdSchema.optional(),
  shape: ShapeIdSchema,
})
export const SplitLineDtoSchema = z.union([StraightSplitLineDtoSchema, ShapeSplitLineDtoSchema])
export type SplitLineDTO = z.output<typeof SplitLineDtoSchema>
export type StraightSplitLineDTO = z.output<typeof StraightSplitLineDtoSchema>
export const isShapeLine = (l: SplitLineDTO): l is z.output<typeof ShapeSplitLineDtoSchema> =>
  'shape' in l

/**
 * The split of a source part (docs/modes/split-parts.md#split): lines and levels (part-frame z,
 * between the stock bottom −T and the top 0) cut it into pieces; `margin` per side of each blank.
 */
/**
 * Dowels joining the levels (split parts 4b, docs/modes/split-parts.md#implementation-4b): the
 * dowel Ø (the hole is 0.2 mm larger, design/dowel.ts), each hole's depth in each piece, and the
 * holes: `level` indexes `split.levels` as stored, `at` is in the source part frame.
 */
export const SplitDowelsDtoSchema = z.object({
  diameter: length(),
  depth: length(),
  holes: z.array(z.object({ level: z.number().int().min(0), at: z.tuple([length(), length()]) })),
})
export type SplitDowelsDTO = z.output<typeof SplitDowelsDtoSchema>

export const SplitDtoSchema = z.object({
  id: SplitIdSchema,
  lines: z.array(SplitLineDtoSchema),
  levels: z.array(length()),
  /**
   * The levels' ids, by index. Absent on splits made before lines and levels had ids; on a framed
   * part those count from the stock (docs/modes/split-parts.md#old-splits-of-a-framed-part).
   */
  levelIds: z.array(SplitLevelIdSchema).optional(),
  margin: length(),
  /**
   * `kind`: the lines' joint; `clearance`: a key's socket offset (keys only, absent = 0.15 mm);
   * `dowels`: the levels' joint (absent = butt levels).
   */
  joint: z.object({
    kind: z.enum(SPLIT_JOINTS),
    clearance: length().optional(),
    dowels: SplitDowelsDtoSchema.optional(),
  }),
  /** Nest the pieces on library stocks (split parts 4c); absent = own blanks as in 4a. */
  useStocks: z.literal(true).optional(),
  /**
   * Pieces detached by their number (split parts 4d): plain parts now, no longer regenerated;
   * dropped when the lines or levels change. Absent = none.
   */
  detached: z.array(z.number().int().min(1)).optional(),
  /**
   * The pieces' numbers in the order of their positions, once they are not the positions
   * (docs/modes/split-parts.md#a-piece-keeps-its-plans).
   */
  numbers: z.array(z.number().int().min(1)).optional(),
  /** The pieces of an old split of a framed part were made anew: older copies are wrong. */
  remade: z.literal(true).optional(),
})
export type SplitDTO = z.output<typeof SplitDtoSchema>

/** A piece's source: the part, its split, the piece's number and whether that split was `remade`. */
export const DerivedFromDtoSchema = z.object({
  partId: z.string().regex(RECORD_ID_PATTERN),
  splitId: SplitIdSchema,
  index: z.number().int().min(1),
  remade: z.literal(true).optional(),
})
export type DerivedFromDTO = z.output<typeof DerivedFromDtoSchema>

/**
 * A piece's blank (split parts 4c, docs/modes/split-parts.md#implementation-4c): the library
 * stock it is cut from (absent = own block), turned 90° about Z, and the user's choice (absent =
 * automatic), kept by the piece's number across regeneration.
 */
export const PieceBlankDtoSchema = z.object({
  libraryItemId: ItemIdSchema.optional(),
  rotation: z.literal(90).optional(),
  choice: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('own') }),
      z.object({ kind: z.literal('library'), libraryItemId: ItemIdSchema }),
    ])
    .optional(),
})
export type PieceBlankDTO = z.output<typeof PieceBlankDtoSchema>

/**
 * Who set an already-cut mark and when (hardening DF135 C2, docs/modes/cut-state.md#what-is-stored):
 * `hand` or `run` (a real run finished it); `at` ISO time; a run mark's `fingerprint` is the
 * marked unit's geometry as the run cut it (`unitFingerprint`, design/already-cut.ts), `asCut` its
 * operations (C4).
 */
export const CutMarkDtoSchema = z.object({
  by: z.enum(['hand', 'run']),
  at: z.string(),
  fingerprint: z.string().optional(),
  /**
   * DF135 C4 (docs/modes/cut-state.md#cutting-only-the-difference-c4): a run mark's unit
   * operations as the run cut them (roughing passes left out); once the unit is edited, plans cut
   * only the difference to them. Absent on hand marks and run marks written before C4.
   */
  asCut: z.array(OperationDtoSchema).optional(),
  /**
   * DF1167 (docs/modes/cut-state.md#which-edges-a-run-cut-df1167): per chamfer of `asCut` the
   * stretches of its edges the run cut, in the face frame (mm); `whole`: nothing stayed sharp.
   * A chamfer not listed: not known, so it is cut in full again.
   */
  cutEdges: z
    .record(
      z.string(),
      z.object({
        runs: z.array(z.array(z.tuple([z.number(), z.number(), z.number()]))),
        whole: z.literal(true).optional(),
      }),
    )
    .optional(),
  /**
   * DF1315 (docs/modes/cut-state.md#which-tool-cut-a-line-df1315): per Line of `asCut` the shape
   * of the tool the run cut its groove with. A Line not listed: not known.
   */
  cutters: z.record(z.string(), LineCutterSchema).optional(),
  /**
   * DF1334 (docs/modes/z-reference.md#the-floor-a-run-left-df1334): the operations of `asCut` whose
   * floor the run cut to the end with a flat end mill: a surface to touch off on once the unit is
   * cut again. One not listed: not known.
   */
  flatFloors: z.array(z.string()).optional(),
  /**
   * DF249 (docs/modes/cut-state.md#run-marks-remember-every-run-df249): the as-cut operations of
   * the earlier runs that cut this unit on this stock (each recut's run pushes the mark's `asCut`
   * here), newest first, at most `RUN_HISTORY` (design/already-cut.ts). Plans count every run's
   * removal, so the recut cuts the difference to all of them. Absent: only the latest run's.
   */
  earlier: z
    .array(
      z.object({
        at: z.string(),
        asCut: z.array(OperationDtoSchema),
        context: z.string().optional(),
      }),
    )
    .optional(),
  /**
   * DF250 (docs/modes/cut-state.md#as-cut-placement-frozen-df250): a hash of what the run's unit
   * stood on outside itself (`placementContext`: the operations whose surfaces or edges it is
   * placed on, the named shapes it places), as the run cut it; an earlier run's in its entry.
   * Absent: it stood on nothing outside (stock faces only), or the mark predates DF250.
   */
  context: z.string().optional(),
  /**
   * Onion skin (docs/modes/onion-skin.md#run): the unit's skinned profiles that are cut only down
   * to their skin: it still holds the parts, and plans cut it in their skin pass. Absent: none.
   */
  toSkin: z.array(z.string()).optional(),
})
export type CutMarkDTO = z.output<typeof CutMarkDtoSchema>

/**
 * A user plane (stock model SM-10b, docs/architecture/stock-model.md#the-user-plane-design): the
 * base stock face tilted about one of its edges by `angle` (0° < angle < 90°), the face beyond
 * the hinge going into the stock; its id is a face target (`on: 'plane1'`).
 */
export const UserPlaneDtoSchema = z.object({
  id: z.string().regex(PLANE_ID_PATTERN),
  name: z.string().min(1).max(NAME_MAX),
  face: z.enum(DIRECTIONS),
  hinge: z.enum(PLANE_HINGES),
  angle: quantityDto('angle'),
})
export type UserPlaneDTO = z.output<typeof UserPlaneDtoSchema>

/**
 * The part frame (stock and part PF1, docs/plans/proposal-stock-and-part.md#implementation-pf1):
 * the region of the stock reserved for the part, from the stock top's front-left corner; part zero
 * is its front-left top corner. `at` absent = centred in the stock.
 */
export const PartFrameDtoSchema = z.object({
  size: z.tuple([length(), length()]),
  at: z.tuple([length(), length()]).optional(),
})
export type PartFrameDTO = z.output<typeof PartFrameDtoSchema>

/**
 * A shared stock (stock and part PF5, docs/plans/proposal-stock-and-part.md#implementation-pf5,
 * record `workpieces/<id>.json`): one block stock snapshot several parts of the project sit on,
 * each in its own frame. Its parts name it by `workpiece` and keep `stock` equal to its `stock`.
 */
export const WorkpieceDtoSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(NAME_MAX).optional(),
  stock: z.string().min(1).describe('Id of the block stock snapshot the parts share'),
})
export type WorkpieceDTO = z.output<typeof WorkpieceDtoSchema>

export const PartDtoSchema = z.object({
  id: PartIdSchema,
  name: z.string().min(1).max(NAME_MAX),
  stock: z.string().min(1).describe('Id of the block stock snapshot (snapshots/<id>.json)'),
  /** PF1: the part's region of the stock; absent = the whole stock (every older file). */
  frame: PartFrameDtoSchema.optional().describe('Part frame in the stock; absent = whole stock'),
  /**
   * PF5: the shared stock the part sits on (`workpieces/<id>.json`); absent = its own stock (every
   * older file). `stock` is then the workpiece's snapshot, the same id on every part on it.
   */
  workpiece: z.string().min(1).optional().describe('Shared stock (workpiece id); absent = own'),
  generalTolerance: GeneralToleranceDtoSchema.optional(),
  /** Named shapes (v0.3, docs/modes/design-v0.3.md#persistence); absent = none. */
  shapes: z.array(ShapeDtoSchema).optional().describe('Named shapes operations place'),
  /** User planes (SM-10b, docs/architecture/stock-model.md#the-user-plane-design); absent = none. */
  planes: z.array(UserPlaneDtoSchema).optional().describe('Tilted stock faces'),
  /** Features (v0.4, docs/modes/features.md#persistence-high-level); absent = none. */
  features: z.array(FeatureDtoSchema).optional().describe('Features owning operations'),
  /**
   * Operations and features the user switched off (hardening DF106,
   * docs/modes/design.md#disabling-operations-and-features-df106): top-level ids in design order;
   * absent = none. Their dependants are off too (design/disabled.ts, derived, never stored).
   */
  disabled: z
    .array(OperationIdSchema)
    .optional()
    .describe('Switched-off operation and feature ids'),
  /** DF1533: Markdown notes by operation or feature id (docs/modes/notes.md); absent = none. */
  notes: NotesDtoSchema.optional().describe('Markdown notes by operation or feature id'),
  /**
   * Operations and features whose material is already gone from the stock (hardening DF135,
   * docs/modes/cut-state.md#what-is-stored): top-level ids in design order; absent = none. Plans
   * keep them as removed material and export nothing for them (design/already-cut.ts).
   */
  alreadyCut: z
    .array(OperationIdSchema)
    .optional()
    .describe('Already-cut operation and feature ids'),
  /**
   * DF135 C2 (docs/modes/cut-state.md#what-is-stored): who marked each `alreadyCut` id and when –
   * `hand` (Design's row menu, an agent) or `run` (a real run that finished it, with the unit's
   * geometry `fingerprint` as the run cut it, so a later edit warns `plan.cutChanged`). Keyed by
   * the listed id; absent for marks set before C2 (read as `hand`).
   */
  alreadyCutMarks: z
    .record(OperationIdSchema, CutMarkDtoSchema)
    .optional()
    .describe('Who marked each already-cut id, and when'),
  operations: z.array(OperationDtoSchema).describe('Design order; references go to earlier ones'),
  /** Split parts 4a (docs/modes/split-parts.md#model): on a source part; absent = not split. */
  split: SplitDtoSchema.optional(),
  /** On a piece: its source. A piece is derived, regenerated from the source, read-only. */
  derivedFrom: DerivedFromDtoSchema.optional(),
  /** On a piece: source part frame + offset = piece frame (mm). */
  offset: z.tuple([length(), length(), length()]).optional(),
  /** On a piece: where its blank comes from (split parts 4c); absent = own block, automatic. */
  blank: PieceBlankDtoSchema.optional(),
})
export type PartDTO = z.output<typeof PartDtoSchema>
