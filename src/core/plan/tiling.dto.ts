/**
 * Persisted shape of a tile setup (alignment phase 3, tiling): each tile of a tiled setup carries
 * the same record but its `index`. Shape only; layout, clipping and the follow rule live in
 * `tiling.ts`. Lengths in mm (like `zero` and aids).
 * Doc: docs/modes/tiling.md#model
 */
import { z } from 'zod'
import { RECORD_ID_PATTERN } from '../design/part.dto'

/** Defaults and limits (mm), docs/modes/tiling.md#layout. */
export const TILING = {
  overlap: 50,
  overlapMin: 10,
  margin: 5,
  marginMax: 100,
  seam: 0.5,
  seamMax: 5,
  countMax: 20,
  /** A profile's lead past a boundary, as a share of the overlap. */
  leadShare: 0.2,
  /** Where the overlap marks sit past the boundary, as a share of the overlap. */
  markShare: 0.3,
} as const

export const TILE_AXES = ['x', 'y'] as const
export type TileAxis = (typeof TILE_AXES)[number]
export const TILE_AIDS = ['marks', 'holes'] as const

export const TileDtoSchema = z
  .object({
    group: z.string().regex(RECORD_ID_PATTERN).describe("Tile 1's setup id: the group key"),
    index: z.number().int().min(0).describe('0-based'),
    count: z.number().int().min(2).max(TILING.countMax),
    axis: z.enum(TILE_AXES).describe('Setup axis the stock is pushed along'),
    window: z.number().positive().describe('Reach per tile along the axis (mm)'),
    start: z.number().describe("Where tile 1's window starts on the axis (setup frame, mm)"),
    overlap: z.number().positive().describe('Shared length of neighbouring windows (mm)'),
    asked: z
      .number()
      .positive()
      .optional()
      .describe(
        'Overlap entered, when the push was rounded down to whole bed hole pitches and `overlap` grew (mm, DF198 BH6)',
      ),
    margin: z.number().min(0).describe('Safety margin per side of the window (mm)'),
    seam: z.number().min(0).describe('Clearing past a boundary (mm)'),
    aids: z.enum(TILE_AIDS).optional().describe('Overlap aids; absent = marks'),
    islands: z
      .literal(false)
      .optional()
      .describe('false: marks only in the waste; absent = also on the part the next tile clears'),
  })
  .strict()
export type TileDTO = z.output<typeof TileDtoSchema>
