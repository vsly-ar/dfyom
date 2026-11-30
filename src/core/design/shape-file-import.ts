/**
 * `design.shape.import` of a file (SVG, DXF): the worker read in `prepare` and the shapes written
 * in `run`, into the open part or, for a DXF of several parts, into new parts with their own
 * stock (IM4), with the DXF's layer rows placed by face, seen-from and placement.
 * Doc: docs/modes/import.md#placement-and-faces, docs/modes/import.md#several-parts-in-one-file
 */
import type { Draft } from 'immer'
import { z } from 'zod'
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import type { CommandContext } from '../commands/context'
import type { Region2dPort } from '../geometry/2d/port'
import type { DxfImport } from '../import/dxf'
import { defaultParts, outerLoops, partGroups, subImport, type DxfParts } from '../import/dxf/parts'
import { dxfImportTask } from '../import/dxf/task'
import type { SvgImport, SvgShape } from '../import/svg'
import { svgImportTask } from '../import/svg/task'
import { NAME_MAX } from '../library/item'
import type { ProjectDoc } from '../project/document'
import { withWarnings } from './commands'
import {
  dxfLayerRows,
  dxfPlacement,
  inchHint,
  type DxfLayerRow,
  type DxfPlace,
  type StockSize,
} from './dxf-layers'
import type { LoadedPart } from './load'
import { ABSOLUTE_PATH, partForBody } from './reference-commands'
import { shapeName } from './shape'
import type { ShapeDTO } from './shape.dto'
import { svgShapeItems } from './shape-import'
import { draftShapes, nextShapeNumber, settleItems } from './shape-store'

/** The stock margin round a new part's outline (import.md § Several parts in one file). */
export const PARTS_MARGIN_MM = 10

/** The file import's own args (the command's schema holds them). */
export interface FileImportArgs {
  readonly partId: string
  readonly path?: string | undefined
  readonly unit?: 'mm' | 'in' | 'px96' | 'px72' | undefined
  readonly split?: 'element' | 'layer' | 'file' | 'loop' | undefined
  readonly joinTolerance?: number | undefined
  readonly fitPolylines?: boolean | undefined
  readonly fitTolerance?: number | undefined
  readonly layers?: readonly string[] | undefined
  readonly face?: 'stock.top' | 'stock.bottom' | undefined
  readonly seenFrom?: 'top' | 'bottom' | undefined
  readonly place?: DxfPlace | undefined
  readonly parts?: DxfParts | 'auto' | undefined
}

export type PreparedFile =
  | { readonly kind: 'svg'; readonly svg: SvgImport }
  | { readonly kind: 'dxf'; readonly dxf: DxfImport; readonly parts: DxfParts }

/** The IM4 options that only a DXF takes. */
const DXF_ONLY = ['face', 'seenFrom', 'place', 'parts'] as const

export const PlacementSchema = z.object({
  face: z.enum(['stock.top', 'stock.bottom']),
  mirror: z.boolean(),
  offset: z.tuple([z.number(), z.number()]).describe('mm added to drawing points: place it again'),
})

export const ImportedPartSchema = z.object({
  partId: z.string(),
  name: z.string(),
  shapeIds: z.array(z.string()),
  thickness: z.number().describe('Stock thickness, mm'),
})

const noSignal = { signal: new AbortController().signal, progress: () => undefined }

/** Reads the file in a worker (`dxf.import` / `svg.import`). */
export async function prepareFile(
  args: FileImportArgs,
  ctx: CommandContext,
  where: string,
): Promise<AppResult<PreparedFile>> {
  const path = args.path!
  if (!ABSOLUTE_PATH.test(path))
    return fail('input.malformed', `${path}: not an absolute path`, {
      issues: [{ path: ['path'], rule: 'absolutePath', message: 'must be an absolute path' }],
      where,
    })
  if (/\.dwg$/i.test(path))
    return fail('input.malformed', `${path}: DWG is a closed format; save the drawing as DXF`, {
      issues: [{ path: ['path'], rule: 'dxfDwg', message: 'save the drawing as DXF' }],
      where,
    })
  if (/\.dxf$/i.test(path)) {
    if (args.unit === 'px96' || args.unit === 'px72')
      return fail('input.malformed', 'unit: a DXF is in mm or in', {
        issues: [{ path: ['unit'], rule: 'dxfUnit', message: 'mm or in for a DXF' }],
        where,
      })
    // `element` reads as `loop` for a DXF (its entities are not elements of a drawing tree)
    const asked = args.split === 'element' ? 'loop' : args.split
    const read = (split: typeof asked) =>
      ctx.services.workers.run(
        dxfImportTask,
        {
          path,
          unit: args.unit === 'in' ? 'in' : args.unit === 'mm' ? 'mm' : undefined,
          split,
          joinTolerance: args.joinTolerance,
          fitPolylines: args.fitPolylines,
          fitTolerance: args.fitTolerance,
          layers: args.layers,
        },
        noSignal,
      )
    // new parts take a shape per outer loop (a profile cuts one loop)
    const wanted = args.parts ?? 'one'
    let d = await read(wanted === 'one' || wanted === 'auto' ? asked : 'loop')
    if (d.isErr()) return Err(d.unwrapErr().withContext(where, { path }))
    let parts: DxfParts = wanted === 'auto' ? defaultParts(d.unwrap()) : wanted
    if (wanted === 'auto' && parts !== 'one' && asked !== 'loop') {
      d = await read('loop')
      if (d.isErr()) return Err(d.unwrapErr().withContext(where, { path }))
      parts = defaultParts(d.unwrap()) === 'one' ? 'one' : parts
    }
    return Ok({ kind: 'dxf' as const, dxf: d.unwrap(), parts })
  }
  const dxfOnly = DXF_ONLY.find((k) => args[k] !== undefined)
  if (dxfOnly !== undefined)
    return fail('input.malformed', `${dxfOnly}: only for a DXF`, {
      issues: [{ path: [dxfOnly], rule: 'dxfOnly', message: 'only for a DXF' }],
      where,
    })
  const r = await ctx.services.workers.run(
    svgImportTask,
    // `layer` reads as `element` for an SVG (an editor's layers are its top-level groups)
    { path, unit: args.unit, split: args.split === 'layer' ? 'element' : args.split },
    noSignal,
  )
  return r.isErr()
    ? Err(r.unwrapErr().withContext(where, { path }))
    : Ok({ kind: 'svg' as const, svg: r.unwrap() })
}

const stockOf = (l: LoadedPart) => ({
  length: l.stock.length.canonical,
  width: l.stock.width.canonical,
  thickness: l.stock.thickness.canonical,
})

/** The file name of a path (either separator). */
export const fileName = (path: string): string => path.split(/[\\/]/).pop() || path

/**
 * Writes the drawing's shapes as named shapes of the part (`shape<n>` on), in order; the shapes'
 * `source` names the file and the element (layer) each came from.
 */
export function writeShapes(
  draft: Draft<ProjectDoc>,
  partId: string,
  port: Region2dPort,
  units: LoadedPart['units'],
  drawn: readonly SvgShape[],
  path: string,
  where: string,
): AppResult<ShapeDTO[]> {
  const shapes = draft.parts[partId]!.shapes ?? []
  let n = nextShapeNumber(shapes)
  const file = fileName(path)
  const added: ShapeDTO[] = []
  for (const s of drawn) {
    const items = svgShapeItems(s, units)
    if (items.isErr()) return Err(items.unwrapErr().withContext(where))
    const dtos = settleItems(port, items.unwrap(), where, [...shapes, ...added], `shape${n}`)
    if (dtos.isErr()) return Err(dtos.unwrapErr().withContext(where, { shape: s.name }))
    const name = s.name.trim().slice(0, NAME_MAX)
    added.push({
      id: `shape${n}`,
      name: name.length > 0 ? name : shapeName(n),
      items: dtos.unwrap(),
      source: { file: file.slice(-1024), element: s.source.element.slice(0, NAME_MAX) },
    })
    n++
  }
  draftShapes(draft, partId).push(...added)
  return Ok(added)
}

/** The run of a file import: shapes, and for a DXF the placed layer rows (and new parts). */
export function runFile(
  draft: Draft<ProjectDoc>,
  args: FileImportArgs,
  ctx: CommandContext,
  loaded: LoadedPart,
  port: Region2dPort,
  prepared: PreparedFile,
  where: string,
) {
  const path = args.path ?? ''
  const ops = loaded.part.operations
  if (prepared.kind === 'svg') {
    const added = writeShapes(
      draft,
      args.partId,
      port,
      loaded.units,
      prepared.svg.shapes,
      path,
      where,
    )
    if (added.isErr()) return added
    const result = { shapeIds: added.unwrap().map((s) => s.id), report: prepared.svg.report }
    return withWarnings(result, loaded, ops, ctx, where)
  }
  const { dxf } = prepared
  const stock = stockOf(loaded)
  const hint = inchHint(dxf.report, stock)
  const report =
    hint === undefined ? dxf.report : { ...dxf.report, warnings: [...dxf.report.warnings, hint] }
  if (prepared.parts === 'one') {
    const added = writeShapes(draft, args.partId, port, loaded.units, dxf.shapes, path, where)
    if (added.isErr()) return added
    const shapeIds = added.unwrap().map((s) => s.id)
    const placement = dxfPlacement(dxf, stock, args)
    const layers = dxfLayerRows(dxf, shapeIds, stock, placement)
    // several outlines and no choice made: say which choice IQ9 would make
    const partsHint =
      args.parts === undefined && outerLoops(dxf).length >= 2
        ? defaultParts(dxf) === 'one'
          ? ('outline' as const)
          : ('layer' as const)
        : undefined
    return withWarnings(
      {
        shapeIds,
        report,
        layers,
        placement,
        ...(partsHint === undefined ? {} : { partsHint }),
      },
      loaded,
      ops,
      ctx,
      where,
    )
  }
  const made = newParts(draft, args, ctx, loaded, port, dxf, prepared.parts, where)
  if (made.isErr()) return made
  const { parts, layers } = made.unwrap()
  return withWarnings({ shapeIds: [], report, layers, parts }, loaded, ops, ctx, where)
}

/**
 * One new part per layer or outline (IQ9): its own block of the open part's stock values,
 * length and width the outlines' bounds + 2 × 10 mm (up to 0.1 mm), thickness the outline
 * layer's thickness hint (else the open part's); the group's shapes in it and its layer rows
 * placed with the outlines centred on its face.
 */
function newParts(
  draft: Draft<ProjectDoc>,
  args: FileImportArgs,
  ctx: CommandContext,
  loaded: LoadedPart,
  port: Region2dPort,
  dxf: DxfImport,
  mode: 'layer' | 'outline',
  where: string,
): AppResult<{ parts: z.output<typeof ImportedPartSchema>[]; layers: DxfLayerRow[] }> {
  const parts: z.output<typeof ImportedPartSchema>[] = []
  const layers: DxfLayerRow[] = []
  const path = args.path ?? ''
  for (const g of partGroups(dxf, mode)) {
    const w = g.bounds.max[0] - g.bounds.min[0]
    const h = g.bounds.max[1] - g.bounds.min[1]
    const thickness = g.thickness ?? loaded.stock.thickness.canonical
    const made = partForBody(
      draft,
      loaded,
      args.partId,
      g.name.slice(0, NAME_MAX),
      { x: w, y: h, z: thickness },
      PARTS_MARGIN_MM,
      thickness,
      ctx,
      where,
    )
    if (made.isErr()) return made
    const { partId, l } = made.unwrap()
    const sub = subImport(dxf, g.shapes)
    const added = writeShapes(draft, partId, port, l.units, sub.shapes, path, where)
    if (added.isErr()) return added
    const shapeIds = added.unwrap().map((s) => s.id)
    const size: StockSize = { length: l.stock.length.canonical, width: l.stock.width.canonical }
    const placement = dxfPlacement(sub, size, {
      face: args.face,
      seenFrom: args.seenFrom,
      place: [
        size.length / 2 - (g.bounds.min[0] + g.bounds.max[0]) / 2,
        size.width / 2 - (g.bounds.min[1] + g.bounds.max[1]) / 2,
      ],
    })
    parts.push({ partId, name: g.name.slice(0, NAME_MAX), shapeIds, thickness })
    layers.push(...dxfLayerRows(sub, shapeIds, size, placement).map((r) => ({ ...r, partId })))
  }
  return Ok({ parts, layers })
}
