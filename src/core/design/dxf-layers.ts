/**
 * The layer rows of a DXF import's result (IM2) with their hints and ready-to-send operation
 * suggestions (IM3, never applied by the import itself), and the inch hint for a unitless drawing.
 * Doc: docs/modes/import.md#layer-mapping, docs/modes/import.md#units
 */
import { z } from 'zod'
import { chainBounds, type Bounds2, type Element } from '../geometry/2d/model'
import type { DxfImport, DxfImportReport } from '../import/dxf'
import { circleOf, layerHints, outlineOf, type LayerHintRow } from '../import/dxf/hints'
import { mmSource } from './mesh-holes'
import { ShapeIdSchema } from './shape.dto'

const Vec = z.tuple([z.number(), z.number()])
const ROLES = ['outline', 'opening', 'pocket', 'step', 'groove', 'drill', 'info', 'ignore'] as const
const Args = z.record(z.string(), z.unknown())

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
  hint: z.object({
    role: z.enum(ROLES),
    depth: z.number().optional(),
    thickness: z.number().optional().describe('A part this thick'),
    from: z.enum(['name', 'geometry']),
  }),
  checked: z.boolean().describe('Suggested to add'),
  unchecked: z.enum(['outside', 'info', 'noDepth', 'hidden']).optional(),
  suggest: z
    .object({
      command: z.enum([
        'design.profile.add',
        'design.pocket.add',
        'design.line.add',
        'design.drilling.add',
      ]),
      args: Args.describe('Centred on stock.top; noDepth: add depth'),
      also: z.array(Args).optional().describe('Same command, more calls'),
    })
    .optional(),
})
export type DxfLayerRow = z.output<typeof DxfLayerRowSchema>
type Suggest = NonNullable<DxfLayerRow['suggest']>

const r3 = (v: number) => {
  const r = Math.round(v * 1000) / 1000
  return r === 0 ? 0 : r
}
const centre = (b: Bounds2): [number, number] => [
  (b.min[0] + b.max[0]) / 2,
  (b.min[1] + b.max[1]) / 2,
]

/** The stock's face size the suggestions centre the drawing on (mm). */
export interface StockSize {
  readonly length: number
  readonly width: number
}

/**
 * The import's layers with the created shape ids (`shapeIds[i]` was made from `shapes[i]`), their
 * hints and suggestions. Placement: the file's outline (else its bounds) centred on `stock.top`,
 * one offset for every layer so they stay together (IM4 adds faces, mirror and origin placement).
 */
export function dxfLayerRows(
  dxf: DxfImport,
  shapeIds: readonly string[],
  stock: StockSize,
): DxfLayerRow[] {
  const hints = layerHints(dxf)
  const frame = outlineOf(dxf)
  const fc = frame === undefined ? ([0, 0] as const) : centre(frame.bounds)
  const at = (p: readonly [number, number]): [string, string] => [
    mmSource(stock.length / 2 + p[0] - fc[0]),
    mmSource(stock.width / 2 + p[1] - fc[1]),
  ]
  return dxf.layers.map((l) => {
    const h = hints.get(l.name)!
    const ids = l.shapes.flatMap((i) => (shapeIds[i] === undefined ? [] : [{ i, id: shapeIds[i] }]))
    const suggest = suggestion(dxf, h, ids, at)
    return {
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
      shapeIds: ids.map((x) => x.id),
      hint: { ...h.hint, ...(h.hint.depth === undefined ? {} : { depth: r3(h.hint.depth) }) },
      checked: h.checked,
      ...(h.unchecked === undefined ? {} : { unchecked: h.unchecked }),
      ...(suggest === undefined ? {} : { suggest }),
    }
  })
}

function suggestion(
  dxf: DxfImport,
  h: LayerHintRow,
  ids: readonly { i: number; id: string }[],
  at: (p: readonly [number, number]) => [string, string],
): Suggest | undefined {
  const { role, depth } = h.hint
  const depthArg = depth === undefined ? {} : { depth: mmSource(depth) }
  const elementsOf = (i: number): Element[] =>
    dxf.shapes[i]!.items.flatMap((it) => [...(it.kind === 'loop' ? it.loop : it.path).elements])
  const named = ({ i, id }: { i: number; id: string }) => {
    const b = chainBounds(elementsOf(i))
    return { kind: 'named', shapeId: id, center: at(b === undefined ? [0, 0] : centre(b)) }
  }
  const many = (
    command: Suggest['command'],
    args: Record<string, unknown>[],
  ): Suggest | undefined =>
    args.length === 0
      ? undefined
      : { command, args: args[0]!, ...(args.length > 1 ? { also: args.slice(1) } : {}) }
  switch (role) {
    case 'outline':
    case 'opening':
    case 'step':
      return many(
        'design.profile.add',
        ids.map((x) => ({
          shape: named(x),
          side: role === 'opening' ? 'inside' : 'outside',
          ...(role === 'step' ? depthArg : {}),
        })),
      )
    case 'pocket':
      return many(
        'design.pocket.add',
        ids.map((x) => ({ shape: named(x), ...depthArg })),
      )
    case 'groove': {
      const open = ids.filter((x) => dxf.shapes[x.i]!.items.every((it) => it.kind === 'path'))
      if (open.length > 0)
        return {
          command: 'design.line.add',
          args: {
            paths: open.map((x) => {
              const { shapeId, center } = named(x)
              return { shapeId, center }
            }),
            ...depthArg,
          },
        }
      return many(
        'design.profile.add',
        ids.map((x) => ({ shape: named(x), side: 'on', ...depthArg })),
      )
    }
    case 'drill': {
      const circles = ids.flatMap(({ i }) =>
        dxf.shapes[i]!.items.flatMap((it) => {
          const c = it.kind === 'loop' && it.op === 'add' ? circleOf(it.loop.elements) : undefined
          return c === undefined ? [] : [c]
        }),
      )
      return many(
        'design.drilling.add',
        circles.map((c) => ({
          center: at(c.centre),
          diameter: mmSource(c.diameter),
          ...(depth === undefined ? {} : { bottom: 'drillPoint', depth: mmSource(depth) }),
        })),
      )
    }
    default:
      return undefined
  }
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
