/**
 * The layer rows of a DXF import's result (IM2) and the inch hint for a unitless drawing.
 * Doc: docs/modes/import.md#layer-mapping, docs/modes/import.md#units
 */
import { z } from 'zod'
import type { DxfImport, DxfImportReport } from '../import/dxf'
import { ShapeIdSchema } from './shape.dto'

const Vec = z.tuple([z.number(), z.number()])

export const DxfLayerRowSchema = z.object({
  name: z.string(),
  color: z.number().int().describe('AutoCAD colour index'),
  hidden: z.boolean().optional().describe('Off or frozen in the file'),
  entities: z.number().int(),
  loops: z.number().int(),
  openPaths: z.number().int(),
  bounds: z.object({ min: Vec, max: Vec }).optional(),
  area: z.number().describe('mm²'),
  shapeIds: z.array(ShapeIdSchema),
})
export type DxfLayerRow = z.output<typeof DxfLayerRowSchema>

const r3 = (v: number) => {
  const r = Math.round(v * 1000) / 1000
  return r === 0 ? 0 : r
}

/** The import's layers with the created shape ids (`shapeIds[i]` was made from `shapes[i]`). */
export function dxfLayerRows(dxf: DxfImport, shapeIds: readonly string[]): DxfLayerRow[] {
  return dxf.layers.map((l) => ({
    name: l.name,
    color: l.color,
    ...(l.hidden ? { hidden: true } : {}),
    entities: l.entities,
    loops: l.loops,
    openPaths: l.openPaths,
    ...(l.bounds
      ? {
          bounds: {
            min: [r3(l.bounds.min[0]), r3(l.bounds.min[1])] as [number, number],
            max: [r3(l.bounds.max[0]), r3(l.bounds.max[1])] as [number, number],
          },
        }
      : {}),
    area: r3(l.area),
    shapeIds: l.shapes.flatMap((i) => (shapeIds[i] === undefined ? [] : [shapeIds[i]])),
  }))
}

/**
 * A unitless drawing read in mm that is under a tenth of the stock while its inch reading fits
 * the stock: the report says so (as the STL unit guess, reference-model.md § Source unit guess).
 */
export function inchHint(
  report: DxfImportReport,
  stock: { readonly length: number; readonly width: number },
): { rule: string; message: string } | undefined {
  if (!report.unitAssumed || report.unit !== 'mm' || report.bounds === undefined) return undefined
  const w = report.bounds.max[0] - report.bounds.min[0]
  const h = report.bounds.max[1] - report.bounds.min[1]
  const big = Math.max(w, h)
  const stockBig = Math.max(stock.length, stock.width)
  const stockSmall = Math.min(stock.length, stock.width)
  if (!(big > 0 && big < stockBig / 10)) return undefined
  if (Math.max(w, h) * 25.4 > stockBig || Math.min(w, h) * 25.4 > stockSmall) return undefined
  return {
    rule: 'unitInch',
    message: `the drawing is ${r3(w)} × ${r3(h)} mm read as mm, under a tenth of the stock; it may be in inches (import with unit: in)`,
  }
}
