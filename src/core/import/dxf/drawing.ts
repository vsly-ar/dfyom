/**
 * A DXF file read into geometry (IM1): the sections (`read.ts`), the unit from `$INSUNITS` (else
 * `$MEASUREMENT`, else mm assumed; the `unit` option overrides), and every model-space entity as
 * pieces of source segments in mm (`entities.ts`). Pure and headless; never throws.
 * Doc: docs/modes/import.md#reading, docs/modes/import.md#units
 */
import { Ok, type AppResult } from '../../../shared/result'
import type { Affine } from '../common/affine'
import { emptyWalk, walkEntity, type EntityWalk } from './entities'
import { dxfError, readDxf, releaseOf, type DxfLayer } from './read'

/** Import limits (docs/modes/import.md#curves-chaining-and-arc-fitting); beyond them `dxfLimit`. */
export const DXF_LIMITS = {
  /** File size in bytes. */
  maxBytes: 50 * 2 ** 20,
  /** Source segments before fitting (a guard for time and memory). */
  maxSegments: 1_000_000,
  /** Lines and arcs after fitting, over all shapes (as SVG). */
  maxElements: 20_000,
} as const

export interface DxfLimits {
  readonly maxBytes: number
  readonly maxSegments: number
  readonly maxElements: number
}

export type DxfUnit = 'mm' | 'in'

export interface DxfDrawing {
  /** `$ACADVER` and its release name (`AC1009`, `R12`). */
  readonly version: string
  readonly release: string
  /** The unit read (`mm`, `in`, `ft`, `cm`, `m`) or assumed. */
  readonly unit: string
  readonly unitAssumed: boolean
  /** Every layer of the table plus layers only named by entities, in table order. */
  readonly layers: readonly DxfLayer[]
  readonly walk: EntityWalk
}

const INSUNITS: Readonly<Record<number, { unit: string; mm: number }>> = {
  1: { unit: 'in', mm: 25.4 },
  2: { unit: 'ft', mm: 304.8 },
  4: { unit: 'mm', mm: 1 },
  5: { unit: 'cm', mm: 10 },
  6: { unit: 'm', mm: 1000 },
}

export interface ReadDrawingOptions {
  /** Unit for a file without one, or to override the file's (`mm` default). */
  readonly unit?: DxfUnit
  readonly limits?: Partial<DxfLimits>
}

export function readDrawing(text: string, options: ReadDrawingOptions = {}): AppResult<DxfDrawing> {
  const limits: DxfLimits = { ...DXF_LIMITS, ...options.limits }
  // UTF-16 code units: a lower bound of the bytes, exact for ASCII files
  if (text.length > limits.maxBytes)
    return dxfError('dxfLimit', `the drawing has more bytes than the limit (${limits.maxBytes})`, {
      limit: limits.maxBytes,
      actual: text.length,
    })
  const read = readDxf(text)
  if (read.isErr()) return read
  const doc = read.unwrap()
  const insunits = Math.round(
    Number(doc.header.get('$INSUNITS')?.find((p) => p.code === 70)?.value ?? 0),
  )
  const measurement = doc.header.get('$MEASUREMENT')?.find((p) => p.code === 70)?.value
  let unit: { unit: string; mm: number }
  let assumed = false
  if (options.unit !== undefined) unit = options.unit === 'in' ? INSUNITS[1]! : INSUNITS[4]!
  else if (insunits !== 0 && Number.isFinite(insunits)) {
    const u = INSUNITS[insunits]
    if (u === undefined)
      return dxfError(
        'dxfUnits',
        `the drawing unit ($INSUNITS ${insunits}) is not read; give the unit (mm or in)`,
        { insunits },
      )
    unit = u
  } else {
    assumed = true
    unit = measurement !== undefined && Number(measurement) === 0 ? INSUNITS[1]! : INSUNITS[4]!
  }
  const w = emptyWalk()
  for (const wn of doc.warnings) w.warnings.push(wn)
  const m: Affine = [unit.mm, 0, 0, unit.mm, 0, 0]
  for (const e of doc.entities) {
    walkEntity(e, m, undefined, doc.blocks, w, 0, limits.maxSegments)
    if (w.segments > limits.maxSegments)
      return dxfError(
        'dxfLimit',
        `the drawing has more segments than the limit (${limits.maxSegments})`,
        {
          limit: limits.maxSegments,
        },
      )
  }
  if (w.zs.size > 1) {
    const zs = [...w.zs].sort((a, b) => a - b)
    w.warnings.push({
      rule: 'zLevels',
      message: `entities lie at different Z (${zs.slice(0, 6).join(', ')}${zs.length > 6 ? ', …' : ''}); Z is ignored`,
    })
  }
  const layers = [...doc.layers.values()]
  const known = new Set(layers.map((l) => l.name))
  for (const p of w.pieces)
    if (!known.has(p.layer)) {
      known.add(p.layer)
      layers.push({ name: p.layer, color: 7, hidden: false })
    }
  return Ok({
    version: doc.version ?? 'unknown',
    release: releaseOf(doc.version),
    unit: unit.unit,
    unitAssumed: assumed,
    layers,
    walk: w,
  })
}
