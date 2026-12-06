/**
 * Persisted shape of a machine's bed hole pattern (hardening DF198 SP5, slice BH1): the bolt holes
 * of the bed or spoilboard as rectangular grids, extra holes and left-out holes, in the placement
 * frame (from the travel's left/front ends to each hole's centre). Shape only; domain rules live
 * in bed.ts. Doc: docs/modes/bed-hole-pattern.md#machine-field-bed
 */
import { z } from 'zod'
import { quantityDto } from './item'

/** A point or a per-axis length pair `[x, y]` (lengths). */
const xy = z.tuple([quantityDto('length'), quantityDto('length')])

/**
 * One rectangular grid: the front-left hole at `at`, `count[0]` columns `pitch[0]` apart along +X,
 * `count[1]` rows `pitch[1]` apart along +Y.
 */
export const BedGridDtoSchema = z.object({
  at: xy,
  pitch: xy,
  count: z.tuple([z.number().int(), z.number().int()]),
})
export type BedGridDTO = z.output<typeof BedGridDtoSchema>

// One description line and no field descriptions (tools/list budget, bed-hole-pattern.md#agent-api).
export const BedDtoSchema = z
  .object({
    grids: z.array(BedGridDtoSchema),
    extra: z.array(xy).optional(),
    omit: z.array(z.string()).optional(),
    holeDiameter: quantityDto('length'),
    thread: z.string().optional(),
    // BH8: flush metal inserts at the spoilboard top (breakthrough over a hole warns)
    inserts: z.boolean().optional(),
    bolt: z.object({ headDiameter: quantityDto('length'), headHeight: quantityDto('length') }),
  })
  .describe("Bed bolt holes from the travel's left/front ends")
export type BedDTO = z.output<typeof BedDtoSchema>
