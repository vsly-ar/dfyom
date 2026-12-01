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
  unchecked: z.enum(['outside', 'info', 'noDepth', 'hidden', 'face']).optional(),
  partId: z.string().optional().describe('parts: the new part this row belongs to'),
  suggest: z
    .object({
      command: z.enum([
        'design.profile.add',
        'design.pocket.add',
        'design.line.add',
        'design.drilling.add',
      ]),
      args: Args.describe('Placed as the import says; noDepth: add depth'),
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

/** The stock's face size the suggestions place the drawing on (mm). */
export interface StockSize {
  readonly length: number
  readonly width: number
}

/** Where the drawing lands (IM4): one transform for the whole file. */
export type DxfPlace = 'center' | 'origin' | 'corner' | readonly [number, number]

/**
 * The drawing's placement on the stock (import.md § Placement and faces): a drawing point `p`
 * lands at `p + offset` in the frame the drawing is seen from (the top face when seen from the
 * top), then on the target face, flipped in `v` when the face is not the one it is seen from
 * (`mirror`: the operations get `mirror: true` and a half turn, which together flip `v`).
 */
export interface DxfPlacement {
  readonly face: 'stock.top' | 'stock.bottom'
  readonly mirror: boolean
  /** mm, added to drawing points. */
  readonly offset: [number, number]
}

const r6 = (v: number) => {
  const r = Math.round(v * 1e6) / 1e6
  return r === 0 ? 0 : r
}

/**
 * The placement of `place` (default `center`: the outline layer's largest loop, else the
 * drawing's bounds, centred on the stock; `origin`: the drawing origin at the face centre;
 * `corner`: at the face's lower-left corner; `[dx, dy]`: an earlier import's `offset`).
 */
export function dxfPlacement(
  dxf: DxfImport,
  stock: StockSize,
  opts: {
    readonly face?: 'stock.top' | 'stock.bottom' | undefined
    readonly seenFrom?: 'top' | 'bottom' | undefined
    readonly place?: DxfPlace | undefined
  } = {},
): DxfPlacement {
  const face = opts.face ?? 'stock.top'
  const mirror = (face === 'stock.bottom') !== (opts.seenFrom === 'bottom')
  const place = opts.place ?? 'center'
  let offset: readonly [number, number]
  if (typeof place !== 'string') offset = [place[0], place[1]]
  else if (place === 'origin') offset = [stock.length / 2, stock.width / 2]
  else if (place === 'corner') offset = [0, 0]
  else {
    const frame = outlineOf(dxf)
    const fc = frame === undefined ? ([0, 0] as const) : centre(frame.bounds)
    offset = [stock.length / 2 - fc[0], stock.width / 2 - fc[1]]
  }
  return { face, mirror, offset: [r6(offset[0]), r6(offset[1])] }
}

/** How the suggestions place shapes: the face point of a drawing point, orientation, face. */
interface Placement {
  readonly at: (p: readonly [number, number]) => [string, string]
  readonly orient?: { readonly mirror: true; readonly rotation: string }
  readonly on?: string
}

/**
 * The import's layers with the created shape ids (`shapeIds[i]` was made from `shapes[i]`), their
 * hints and suggestions, placed by `placement` (default: centred on `stock.top`), one offset for
 * every layer so they stay together. A bottom-face row starts from `bottomOn` (the last whole-face
 * bottom facing's floor) when given, as a top row starts from the top facing's by default. On the bottom face the outline row starts unchecked
 * (`face`: it is cut from the top).
 */
export function dxfLayerRows(
  dxf: DxfImport,
  shapeIds: readonly string[],
  stock: StockSize,
  placement: DxfPlacement = dxfPlacement(dxf, stock),
  bottomOn?: string,
): DxfLayerRow[] {
  const hints = layerHints(dxf)
  const { offset, mirror, face } = placement
  const place: Placement = {
    at: (p) => {
      const v = p[1] + offset[1]
      return [mmSource(p[0] + offset[0]), mmSource(mirror ? stock.width - v : v)]
    },
    ...(mirror ? { orient: { mirror: true, rotation: '180°' } } : {}),
    // on the bottom: from the last bottom facing's floor, as a top row from the top's (IM10)
    ...(face === 'stock.top' ? {} : { on: bottomOn ?? face }),
  }
  return dxf.layers.map((l) => {
    const h0 = hints.get(l.name)!
    const h: LayerHintRow =
      face !== 'stock.top' && h0.hint.role === 'outline' && h0.unchecked === undefined
        ? { hint: h0.hint, checked: false, unchecked: 'face' }
        : h0
    const ids = l.shapes.flatMap((i) => (shapeIds[i] === undefined ? [] : [{ i, id: shapeIds[i] }]))
    const suggest = suggestion(dxf, h, ids, place)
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
  { at, orient, on }: Placement,
): Suggest | undefined {
  const { role, depth } = h.hint
  const onArg = on === undefined ? {} : { on }
  const depthArg = depth === undefined ? {} : { depth: mmSource(depth) }
  const elementsOf = (i: number): Element[] =>
    dxf.shapes[i]!.items.flatMap((it) => [...(it.kind === 'loop' ? it.loop : it.path).elements])
  const named = ({ i, id }: { i: number; id: string }) => {
    const b = chainBounds(elementsOf(i))
    return {
      kind: 'named',
      shapeId: id,
      center: at(b === undefined ? [0, 0] : centre(b)),
      ...orient,
    }
  }
  const many = (
    command: Suggest['command'],
    args: Record<string, unknown>[],
  ): Suggest | undefined =>
    args.length === 0
      ? undefined
      : {
          command,
          args: { ...onArg, ...args[0]! },
          ...(args.length > 1 ? { also: args.slice(1).map((a) => ({ ...onArg, ...a })) } : {}),
        }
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
            ...onArg,
            paths: open.map((x) => {
              const { shapeId, center } = named(x)
              return { shapeId, center, ...orient }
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
