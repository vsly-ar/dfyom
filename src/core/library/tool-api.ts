/**
 * A library tool as the commands take and return it (forms, agents): the stored values with the
 * field `stickout` called `maxStickout`, what it means since hardening DF945. The file keeps the old
 * name, so stored values stay (TSQ4); nothing else differs.
 * Doc: docs/architecture/library.md#max-and-min-stickout-df945
 */
import { z } from 'zod'
import type { LibraryItemDTO } from './library-item'
import { ToolValuesDtoSchema, type ToolValuesDTO } from './tool.dto'

/** `stickout` → `maxStickout` (or back), every other key and the key order kept. */
const renamed = (o: object, from: string, to: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k === from ? to : k, v]))

export type ToolApiValuesDTO = Omit<ToolValuesDTO, 'stickout'> & {
  readonly maxStickout?: ToolValuesDTO['stickout']
}

export const ToolApiValuesDtoSchema = z.object(
  renamed(ToolValuesDtoSchema.shape, 'stickout', 'maxStickout') as Omit<
    typeof ToolValuesDtoSchema.shape,
    'stickout'
  > & { maxStickout: typeof ToolValuesDtoSchema.shape.stickout },
)

/** Stored tool values (or an item) → as the API names them. */
export const toolToApi = <T extends ToolValuesDTO>(
  dto: T,
): Omit<T, 'stickout'> & Pick<ToolApiValuesDTO, 'maxStickout'> =>
  renamed(dto, 'stickout', 'maxStickout') as never

/** Tool values as the API names them → as stored. */
export const toolFromApi = (values: ToolApiValuesDTO): ToolValuesDTO =>
  renamed(values, 'maxStickout', 'stickout') as ToolValuesDTO

/** A library item as `library.<kind>.get` and `.list` return it. */
export type LibraryItemApiDTO =
  | Exclude<LibraryItemDTO, { kind: 'tool' }>
  | (Omit<Extract<LibraryItemDTO, { kind: 'tool' }>, 'stickout'> &
      Pick<ToolApiValuesDTO, 'maxStickout'>)

export const itemToApi = (dto: LibraryItemDTO): LibraryItemApiDTO =>
  dto.kind === 'tool' ? toolToApi(dto) : dto
