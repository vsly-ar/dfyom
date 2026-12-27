/**
 * Persisted shape of a stock item's values (snapshot `values` and library file minus meta).
 * Shape only; domain rules live in Stock. Doc: docs/architecture/library.md#stock
 */
import { z } from 'zod'
import type { Issue } from '../../shared/errors/app-error'
import { fail, Ok, type AppResult } from '../../shared/result'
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
export const STOCK_FORMS = [
  'sheet',
  'plate',
  'flatBar',
  'strip',
  'block',
  'offcut',
  'roundBar',
] as const
export type StockForm = (typeof STOCK_FORMS)[number]

/** What a piece is, for the geometry. Doc: docs/architecture/library.md#shape-df1532 */
export const STOCK_SHAPES = ['block', 'roundBar'] as const
export type StockShape = (typeof STOCK_SHAPES)[number]

/** The forms a stock of a shape can be called. */
export const FORMS_OF = {
  block: ['sheet', 'plate', 'flatBar', 'strip', 'block', 'offcut'],
  roundBar: ['roundBar', 'offcut'],
} as const satisfies Record<StockShape, readonly StockForm[]>

const material = z.object({
  name: z.string().min(1).max(NAME_MAX).describe('e.g. "6061-T6"'),
  class: MaterialClassSchema.describe('Key for presets and DFM hints'),
})
const formSchema = z.enum(STOCK_FORMS).exactOptional().describe('Label')
const flatness = z
  .enum([...STOCK_FLATNESS, FLATNESS_UNKNOWN])
  .optional()
  .describe('Raw top/bottom flat within, mm')

export const StockBlockDtoSchema = z.object({
  kind: z.literal('stock'),
  ...commonValuesShape,
  shape: z.literal('block'),
  form: formSchema,
  length: quantityDto('length').describe('Along X'),
  width: quantityDto('length').describe('Along Y'),
  thickness: quantityDto('length').describe('Along Z; its tolerance is real variation'),
  flatness,
  material,
})

/** A round bar lying flat, its axis along X (DF1532): its box is length × diameter × diameter. */
export const StockRoundBarDtoSchema = z.object({
  kind: z.literal('stock'),
  ...commonValuesShape,
  shape: z.literal('roundBar'),
  form: formSchema,
  length: quantityDto('length').describe('Along X'),
  diameter: quantityDto('length'),
  axis: z.literal('x'),
  material,
})

export const StockValuesDtoSchema = z.discriminatedUnion('shape', [
  StockBlockDtoSchema,
  StockRoundBarDtoSchema,
])
export type StockValuesDTO = z.output<typeof StockValuesDtoSchema>
export type StockBlockDTO = z.output<typeof StockBlockDtoSchema>

/** Length, width and thickness of the bounding box of any shape. */
export const stockBoxOf = (v: StockValuesDTO) =>
  v.shape === 'roundBar'
    ? ([v.length, v.diameter, v.diameter] as const)
    : ([v.length, v.width, v.thickness] as const)

/** The stock values with more fields on every shape (the item's meta). */
export const stockWith = <T extends z.ZodRawShape>(more: T) =>
  z.discriminatedUnion('shape', [
    StockBlockDtoSchema.extend(more),
    StockRoundBarDtoSchema.extend(more),
  ])

/**
 * What the commands take: the fields of every shape in one flat object (`stockFromInput` then says
 * which of them the shape has). Doc: docs/architecture/library.md#shape-df1532
 */
export const StockInputDtoSchema = z.object({
  ...commonValuesShape,
  shape: z.enum(STOCK_SHAPES),
  form: formSchema,
  length: quantityDto('length').describe('Along X'),
  width: quantityDto('length').optional().describe('Along Y'),
  thickness: quantityDto('length').optional().describe('Along Z; its tolerance is real variation'),
  diameter: quantityDto('length').optional().describe('Of a roundBar, axis along X'),
  flatness,
  material,
})
export type StockInputDTO = z.output<typeof StockInputDtoSchema>

const SIZES_OF: Record<StockShape, readonly (keyof StockInputDTO)[]> = {
  block: ['width', 'thickness'],
  roundBar: ['diameter'],
}

/** The stored values of a command's: a size the shape lacks or does not have is refused. */
export function stockFromInput(input: StockInputDTO): AppResult<StockValuesDTO> {
  const own = SIZES_OF[input.shape]
  const other = STOCK_SHAPES.filter((s) => s !== input.shape).flatMap((s) => SIZES_OF[s])
  const { flatness: flat, form, width, thickness, diameter, ...common } = input
  const issues: Issue[] = [
    ...own
      .filter((f) => input[f] === undefined)
      .map((f) => ({ path: [f], rule: 'required', message: `a ${input.shape} needs a ${f}` })),
    ...[...other, ...(input.shape === 'block' || flat === FLATNESS_UNKNOWN ? [] : ['flatness'])]
      .filter((f) => input[f as keyof StockInputDTO] !== undefined)
      .map((f) => ({ path: [f], rule: 'notForShape', message: `a ${input.shape} has no ${f}` })),
  ]
  if (issues.length > 0)
    return fail('model.invariant', `values do not fit the shape ${input.shape}`, { issues })
  const label = form === undefined ? {} : { form }
  return Ok(
    input.shape === 'block'
      ? ({
          kind: 'stock',
          ...common,
          shape: 'block',
          ...label,
          width: width!,
          thickness: thickness!,
          ...(flat === undefined ? {} : { flatness: flat }),
        } satisfies StockValuesDTO)
      : ({
          kind: 'stock',
          ...common,
          shape: 'roundBar',
          ...label,
          diameter: diameter!,
          axis: 'x',
        } satisfies StockValuesDTO),
  )
}
