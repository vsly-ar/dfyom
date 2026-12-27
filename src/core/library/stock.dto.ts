/**
 * Persisted shape of a stock item's values (snapshot `values` and library file minus meta).
 * Shape only; domain rules live in Stock. Doc: docs/architecture/library.md#stock
 */
import { z } from 'zod'
import { commonValuesShape, MaterialClassSchema, NAME_MAX, quantityDto } from './item'

/**
 * How flat the raw top and bottom are: flat within that many mm, or worse than the last.
 * Doc: docs/architecture/library.md#flatness-df1132
 */
export const STOCK_FLATNESS = ['0.05', '0.1', '0.2', '0.5', 'uneven'] as const
export type StockFlatness = (typeof STOCK_FLATNESS)[number]
/** What the field and the commands say for a stock without a flatness; never stored. */
export const FLATNESS_UNKNOWN = 'unknown'

/**
 * What a piece is called, a label only; absent: suggested from the sizes (`suggestedForm`).
 * Doc: docs/architecture/library.md#form-df1531
 */
export const STOCK_FORMS = ['sheet', 'plate', 'flatBar', 'strip', 'block', 'offcut'] as const
export type StockForm = (typeof STOCK_FORMS)[number]

export const StockValuesDtoSchema = z.object({
  kind: z.literal('stock'),
  ...commonValuesShape,
  shape: z.literal('block'),
  form: z.enum(STOCK_FORMS).exactOptional().describe('Label; default by size'),
  length: quantityDto('length').describe('Size along X'),
  width: quantityDto('length').describe('Size along Y'),
  thickness: quantityDto('length').describe('Size along Z; its tolerance is real variation'),
  flatness: z
    .enum([...STOCK_FLATNESS, FLATNESS_UNKNOWN])
    .optional()
    .describe('Raw top/bottom flat within, mm'),
  material: z.object({
    name: z.string().min(1).max(NAME_MAX).describe('e.g. "6061-T6", "birch plywood"'),
    class: MaterialClassSchema.describe('Key for feeds-and-speeds presets and DFM hints'),
  }),
})

export type StockValuesDTO = z.output<typeof StockValuesDtoSchema>
