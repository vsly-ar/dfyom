/**
 * The linked source of an imported shape or reference (IM5): the file it came from with its
 * fingerprint at import, the group of the file it was made from and the options used, so a
 * change is detected and "Update from file" repeats the import. An optional field, no
 * `schemaVersion` bump: an SVG shape's earlier `{ file, element }` (the file name only) still
 * loads and reads as `path` and `group.element` (`linkedSource`, import-source.ts).
 * Doc: docs/modes/import.md#source-record
 */
import { z } from 'zod'
import { NAME_MAX } from '../library/item'

export const SOURCE_FORMATS = ['svg', 'dxf', 'stl', 'step'] as const
export type SourceFormat = (typeof SOURCE_FORMATS)[number]

export const ImportSourceSchema = z
  .object({
    path: z.string().min(1).max(4096).optional().describe('Absolute path at import'),
    /** Before IM5: the SVG's file name (no folder); read as `path`. */
    file: z.string().min(1).max(1024).optional(),
    /** Before IM5: the SVG element or DXF layer; read as `group.element`. */
    element: z.string().min(1).max(NAME_MAX).optional(),
    format: z.enum(SOURCE_FORMATS).optional(),
    group: z
      .object({
        /** The SVG element, the DXF layer (the split's group name). */
        element: z.string().max(NAME_MAX).optional(),
        /** Its order among the shapes of the same element (a DXF read one shape per loop). */
        index: z.number().int().min(0).optional(),
        /** A STEP body's name. */
        body: z.string().max(NAME_MAX).optional(),
      })
      .optional(),
    size: z.number().int().nonnegative().optional(),
    mtime: z.number().nonnegative().optional().describe('ms since the epoch'),
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    importedAt: z.number().nonnegative().optional().describe('ms since the epoch'),
    /** The read options of the import (unit, split, tolerances, layers), repeated by an update. */
    options: z.record(z.string(), z.unknown()).optional(),
    /** The group was not in the file at the last update ("not in the file any more"). */
    gone: z.literal(true).optional(),
  })
  .refine((s) => s.path !== undefined || s.file !== undefined, 'a path (or an earlier file name)')
export type ImportSource = z.output<typeof ImportSourceSchema>
