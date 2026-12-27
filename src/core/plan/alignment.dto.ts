/**
 * Persisted shape of a setup's work zero and alignment points (alignment phase 1, hardening
 * DF78). Shape only; positions, findings and texts live in `alignment.ts`.
 * Doc: docs/modes/alignment.md#setup-work-zero-q61, docs/modes/alignment.md#alignment-points,
 * docs/modes/alignment.md#implementation-slice-1 (S1)
 */
import { z } from 'zod'
import { DOWEL_DEFAULT, dowelHole } from '../design/dowel'
import { PartIdSchema, RECORD_ID_PATTERN } from '../design/part.dto'

/** The eight stock corners by part faces: top/bottom, front/back, left/right. */
export const STOCK_CORNERS = [
  'top front left',
  'top front right',
  'top back left',
  'top back right',
  'bottom front left',
  'bottom front right',
  'bottom back left',
  'bottom back right',
] as const
export type StockCorner = (typeof STOCK_CORNERS)[number]

/** The twelve stock edges by their two part faces (top/bottom, front/back, left/right order). */
export const STOCK_EDGES = [
  'top front',
  'top back',
  'top left',
  'top right',
  'bottom front',
  'bottom back',
  'bottom left',
  'bottom right',
  'front left',
  'front right',
  'back left',
  'back right',
] as const
export type StockEdge = (typeof STOCK_EDGES)[number]

/** Points a setup may list at most (the header lists each; the cycle steps through all). */
export const ALIGNMENT_POINTS_MAX = 16
/** A zero this far from the corner (mm) is a typo, not a choice. */
export const ZERO_LIMIT_MM = 10_000

const AlignmentIdSchema = z.string().regex(RECORD_ID_PATTERN)

/** A string out of `values`, validated but listed only by example (keeps tools/list small). */
function oneOf<T extends string>(values: readonly T[], example: string) {
  return z
    .string()
    .refine((v): v is T => (values as readonly string[]).includes(v), {
      message: `one of ${values.join(', ')}`,
      params: { oneOf: values }, // a value outside is a later version's (file-versions.md)
    })
    .describe(example)
}
const index = z.int().min(0).max(9999)

/**
 * Where an alignment point is (S1): a stock corner, a point on a stock edge, or a hole centre or
 * outline vertex of a plan operation cut before the setup.
 */
export const AlignmentSourceDtoSchema = z.union([
  // free strings checked by refine: the enums cost ≈ 0.5 K of tools/list (llm-api.md budget)
  z.object({ corner: oneOf(STOCK_CORNERS, "e.g. 'top front left'") }).strict(),
  z
    .object({
      edge: oneOf(STOCK_EDGES, "e.g. 'top front', 'front left'"),
      t: z.number().min(0).max(1).optional().describe('Default 0.5'),
    })
    .strict(),
  z
    .object({
      operation: AlignmentIdSchema,
      hole: index.describe('0-based'),
    })
    .strict(),
  z
    .object({
      operation: AlignmentIdSchema,
      vertex: index.describe('0-based'),
    })
    .strict(),
  // S16: an alignment aid (a plan operation with `source: 'aid'`) cut before the setup
  z.object({ aid: AlignmentIdSchema }).strict(),
])
export type AlignmentSourceDTO = z.output<typeof AlignmentSourceDtoSchema>

export const AlignmentPointDtoSchema = z.object({
  id: AlignmentIdSchema,
  name: z.string().min(1).max(80).optional().describe('Absent = named after the source'),
  source: AlignmentSourceDtoSchema,
})
export type AlignmentPointDTO = z.output<typeof AlignmentPointDtoSchema>

const coord = z.number().min(-ZERO_LIMIT_MM).max(ZERO_LIMIT_MM)

/**
 * Stock and part PF4: the part frame's corners a work zero may sit on, as the up face lies on the
 * machine (the setup frame: front = machine −Y, left = machine −X).
 */
export const PART_CORNERS = ['frontLeft', 'frontRight', 'backLeft', 'backRight'] as const
export type PartCorner = (typeof PART_CORNERS)[number]

/** PF4: a work zero on a corner of the part frame (it follows the frame). */
export const PartZeroDtoSchema = z
  .object({
    part: PartIdSchema.describe("The plan's part"),
    corner: z.enum(PART_CORNERS).describe('As it lies on the machine'),
  })
  .strict()
export type PartZeroDTO = z.output<typeof PartZeroDtoSchema>

/**
 * The setup's work zero G54 X0 Y0 (Q61): `at` in the setup frame (mm from the front-left corner of
 * the up face, any value, negative too), on one of the setup's alignment points, or (stock and
 * part PF4, docs/plans/proposal-stock-and-part.md#implementation-pf4) on a corner of the part
 * frame of a top or bottom setup.
 */
export const SetupZeroDtoSchema = z.union([
  z.object({ at: z.tuple([coord, coord]).describe('X, Y in mm from the corner') }).strict(),
  z
    .object({ point: AlignmentIdSchema.describe("One of the setup's alignment point ids") })
    .strict(),
  PartZeroDtoSchema,
])
export type SetupZeroDTO = z.output<typeof SetupZeroDtoSchema>

// ── alignment aids (S13, docs/modes/alignment.md#alignment-aids) ─────────────────────────────

/** Aid kinds (docs/modes/alignment.md#alignment-aids). */
export const AID_KINDS = ['witnessMark', 'registrationHole'] as const
export type AidKind = (typeof AID_KINDS)[number]

/** Defaults and limits of the aid parameters (mm). */
export const AID = {
  markDiameter: 1,
  markDiameterMax: 10,
  /** A laser mark's cross at a spot: its size when none is entered (proposal-laser.md § 4.1). */
  crossSize: 2,
  /** A line mark: this far inside the edge and past it (default 6 mm long). */
  lineInside: 4,
  linePast: 2,
  /** The hole helper's wall between the stock edge and the hole (DF83: its `inset`). */
  holeInset: 3,
  /** DF812: material kept between a registration hole and any cut (mm). */
  holeCutClearance: 1,
  /** A helper inset above this (mm) is a typo (DF83). */
  insetMax: 50,
  /** A 6 mm dowel + 0.2 mm (the dowel sizes and fit: design/dowel.ts). */
  holeDiameter: dowelHole(DOWEL_DEFAULT),
  holeDiameterMax: 50,
  spoilboardDepth: 10,
  spoilboardDepthMax: 15,
  /** A line longer than this is not a mark. */
  lineMax: 100,
  nameMax: 80,
} as const

const xy = z.tuple([coord, coord])
/**
 * DF234 LZ4: a witness mark drawn by the machine's laser head instead of cut with a V-bit (no
 * tool). `toolOut`: the program stops before the marks for the tool to be taken out of the spindle.
 * Doc: docs/modes/alignment.md#laser-witness-marks
 */
const laserHead = {
  head: z.literal('laser').optional(),
  toolOut: z.literal(true).optional(),
}
const name = z.string().min(1).max(AID.nameMax)

/**
 * An aid's parameters, in the setup frame of its setup (mm): a witness mark is a V-bit spot `at`
 * (with the laser a cross, `markDiameter` wide) or a short line `from` → `to` (across an edge), a registration hole goes through the stock and
 * `spoilboardDepth` into the base. `name` is given on add ("Witness mark 1") and kept.
 */
export const AidDtoSchema = z.union([
  z
    .object({
      kind: z.literal('witnessMark'),
      name,
      at: xy,
      markDiameter: z.number().positive().max(AID.markDiameterMax).optional(),
      ...laserHead,
    })
    .strict(),
  z
    .object({
      kind: z.literal('witnessMark'),
      name,
      from: xy,
      to: xy,
      markDiameter: z.number().positive().max(AID.markDiameterMax).optional(),
      ...laserHead,
    })
    .strict(),
  z
    .object({
      kind: z.literal('registrationHole'),
      name,
      center: xy,
      diameter: z.number().positive().max(AID.holeDiameterMax),
      spoilboardDepth: z.number().min(0).max(AID.spoilboardDepthMax).optional(),
    })
    .strict(),
])
export type AidDTO = z.output<typeof AidDtoSchema>
