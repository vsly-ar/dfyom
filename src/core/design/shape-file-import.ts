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
import {
  defaultParts,
  infoLayers,
  outerLoops,
  partGroups,
  subImport,
  type DxfParts,
} from '../import/dxf/parts'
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
import { fingerprint, fingerprintFields, groupsOf, type FileFingerprint } from './import-source'
import type { ImportSource } from './import-source.dto'
import { nextIdNumber } from './last-ids'
import type { LoadedPart } from './load'
import type { Operation } from './operation'
import { ABSOLUTE_PATH, isEmptyPart, partForBody } from './reference-commands'
import { shapeName } from './shape'
import type { ShapeDTO } from './shape.dto'
import { svgShapeItems } from './shape-import'
import { draftShapes, settleItems } from './shape-store'
import { pushAll } from '../../shared/long-arrays'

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
  /** SVG: Béziers as `bezier` segments (DF457); default false (D-se-3). */
  readonly keepCurves?: boolean | undefined
  readonly fitTolerance?: number | undefined
  readonly layers?: readonly string[] | undefined
  readonly face?: 'stock.top' | 'stock.bottom' | undefined
  readonly seenFrom?: 'top' | 'bottom' | undefined
  readonly place?: DxfPlace | undefined
  readonly parts?: DxfParts | 'auto' | undefined
  /** IM5: re-read the file into these shapes (ids kept); `preview`: the diff only. */
  readonly update?:
    { readonly shapeIds: readonly string[]; readonly preview?: boolean | undefined } | undefined
}

/** The link an import writes on its shapes (IM5): file, fingerprint and read options. */
export interface SourceLink {
  readonly path: string
  readonly format: 'svg' | 'dxf'
  readonly fingerprint?: FileFingerprint | undefined
  /** The read options used, repeated by an update. */
  readonly options: Readonly<Record<string, unknown>>
  readonly importedAt: number
}

export type PreparedFile = (
  | { readonly kind: 'svg'; readonly svg: SvgImport }
  | { readonly kind: 'dxf'; readonly dxf: DxfImport; readonly parts: DxfParts }
) & { readonly link: SourceLink }

/** The read options an import records and an update repeats (IM5). */
export const READ_OPTIONS = [
  'unit',
  'split',
  'joinTolerance',
  'fitPolylines',
  'keepCurves',
  'fitTolerance',
  'layers',
] as const

/** The shapes' records: the link and each drawn shape's group (its element, its order in it). */
export function sourcesOf(link: SourceLink, drawn: readonly SvgShape[]): ImportSource[] {
  return groupsOf(drawn.map((s) => s.source.element.slice(0, NAME_MAX))).map((group) => ({
    path: link.path,
    format: link.format,
    group,
    ...fingerprintFields(link.fingerprint),
    importedAt: link.importedAt,
    options: { ...link.options },
  }))
}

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
    // new parts take a shape per outer loop (a profile cuts one loop); an update reads as one part
    const wanted = args.update === undefined ? (args.parts ?? 'one') : 'one'
    let split = wanted === 'one' || wanted === 'auto' ? asked : 'loop'
    let d = await read(split)
    if (d.isErr()) return Err(d.unwrapErr().withContext(where, { path }))
    let parts: DxfParts = wanted === 'auto' ? defaultParts(d.unwrap()) : wanted
    if (wanted === 'auto' && parts !== 'one' && asked !== 'loop') {
      d = await read((split = 'loop'))
      if (d.isErr()) return Err(d.unwrapErr().withContext(where, { path }))
      parts = defaultParts(d.unwrap()) === 'one' ? 'one' : parts
    }
    const options = readOptions({ ...args, split: split ?? 'layer' })
    const link = await linkOf(ctx, path, 'dxf', options)
    return Ok({ kind: 'dxf' as const, dxf: d.unwrap(), parts, link })
  }
  const dxfOnly = DXF_ONLY.find((k) => args[k] !== undefined)
  if (dxfOnly !== undefined)
    return fail('input.malformed', `${dxfOnly}: only for a DXF`, {
      issues: [{ path: [dxfOnly], rule: 'dxfOnly', message: 'only for a DXF' }],
      where,
    })
  // `layer` reads as `element` for an SVG (an editor's layers are its top-level groups)
  const split = args.split === 'layer' ? 'element' : args.split
  // Keep curves on by default (shape-curves.md D-se-5; a fillet beside a kept Bézier works)
  const keepCurves = args.keepCurves ?? true
  const r = await ctx.services.workers.run(
    svgImportTask,
    { path, unit: args.unit, split, fitPolylines: args.fitPolylines, keepCurves },
    noSignal,
  )
  if (r.isErr()) return Err(r.unwrapErr().withContext(where, { path }))
  const link = await linkOf(
    ctx,
    path,
    'svg',
    // keepCurves always recorded, so an update repeats it (records without it fit)
    readOptions({
      unit: args.unit,
      split,
      fitPolylines: args.fitPolylines,
      keepCurves,
    }),
  )
  return Ok({ kind: 'svg' as const, svg: r.unwrap(), link })
}

/** The read options given (only those set). */
function readOptions(args: Partial<Record<(typeof READ_OPTIONS)[number], unknown>>) {
  return Object.fromEntries(
    READ_OPTIONS.flatMap((k) => (args[k] === undefined ? [] : [[k, args[k]]])),
  )
}

async function linkOf(
  ctx: CommandContext,
  path: string,
  format: 'svg' | 'dxf',
  options: Readonly<Record<string, unknown>>,
): Promise<SourceLink> {
  return {
    path,
    format,
    fingerprint: await fingerprint(ctx, path),
    options,
    importedAt: ctx.clock.now(),
  }
}

const stockOf = (l: LoadedPart) => ({
  length: l.stock.length.canonical,
  width: l.stock.width.canonical,
  thickness: l.stock.thickness.canonical,
})

/**
 * `base`, else with the first free " (2)", " (3)" … when another shape of the part has it, so two
 * imports of one drawing never give two shapes one name (DF517, shapes.md § SVG import); within
 * NAME_MAX.
 */
export function uniqueShapeName(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base
  for (let k = 2; ; k++) {
    const suffix = ` (${k})`
    const name = `${base.slice(0, NAME_MAX - suffix.length)}${suffix}`
    if (!taken.has(name)) return name
  }
}

/**
 * Writes the drawing's shapes as named shapes of the part (`shape<n>` on), in order; each
 * shape's `source` (`sources[i]`, IM5) links it to the file and the group it came from.
 */
export function writeShapes(
  draft: Draft<ProjectDoc>,
  partId: string,
  port: Region2dPort,
  units: LoadedPart['units'],
  drawn: readonly SvgShape[],
  sources: readonly ImportSource[],
  where: string,
): AppResult<ShapeDTO[]> {
  const shapes = draft.parts[partId]!.shapes ?? []
  let n = nextIdNumber(draft, partId, 'shape')
  const added: ShapeDTO[] = []
  const taken = new Set(shapes.map((s) => s.name))
  for (const [i, s] of drawn.entries()) {
    const dtos = drawnItems(port, units, s, [...shapes, ...added], `shape${n}`, where)
    if (dtos.isErr()) return dtos
    const own = s.name.trim().slice(0, NAME_MAX)
    const name = uniqueShapeName(own.length > 0 ? own : shapeName(n), taken)
    taken.add(name)
    added.push({
      id: `shape${n}`,
      name,
      items: dtos.unwrap(),
      ...(sources[i] === undefined ? {} : { source: sources[i] }),
    })
    n++
  }
  pushAll(draftShapes(draft, partId), added)
  return Ok(added)
}

/** A drawn shape's items, settled as shape `id` among `shapes`. */
export function drawnItems(
  port: Region2dPort,
  units: LoadedPart['units'],
  s: SvgShape,
  shapes: readonly ShapeDTO[],
  id: string,
  where: string,
): AppResult<ShapeDTO['items']> {
  const items = svgShapeItems(s, units)
  if (items.isErr()) return Err(items.unwrapErr().withContext(where))
  const dtos = settleItems(port, items.unwrap(), where, shapes, id)
  return dtos.isErr() ? Err(dtos.unwrapErr().withContext(where, { shape: s.name })) : dtos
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
  const ops = loaded.part.operations
  const { link } = prepared
  if (prepared.kind === 'svg') {
    const drawn = prepared.svg.shapes
    const added = writeShapes(
      draft,
      args.partId,
      port,
      loaded.units,
      drawn,
      sourcesOf(link, drawn),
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
    const sources = sourcesOf(link, dxf.shapes)
    const added = writeShapes(draft, args.partId, port, loaded.units, dxf.shapes, sources, where)
    if (added.isErr()) return added
    const shapeIds = added.unwrap().map((s) => s.id)
    const placement = dxfPlacement(dxf, stock, args)
    const layers = dxfLayerRows(dxf, shapeIds, stock, placement, bottomFacingFloor(ops))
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
  // the empty open part becomes the first new part (DF190), checked before any is made
  const reuse = isEmptyPart(draft as ProjectDoc, args.partId)
  const made = newParts(draft, args, ctx, loaded, port, dxf, link, prepared.parts, reuse, where)
  if (made.isErr()) return made
  const { parts, layers } = made.unwrap()
  // information layers (a round-over, a reference) go into no part: the report says so
  const info = infoLayers(dxf)
  const withInfo =
    info.length === 0
      ? report
      : {
          ...report,
          warnings: [
            ...report.warnings,
            {
              rule: 'infoLayersLeftOut',
              message: `information layer(s) not cut and left out of the parts: ${info.join(', ')}`,
            },
          ],
        }
  return withWarnings({ shapeIds: [], report: withInfo, layers, parts }, loaded, ops, ctx, where)
}

/**
 * One new part per layer or outline (IQ9): its own block of the open part's stock values,
 * length and width the outlines' bounds + 2 × 10 mm (up to 0.1 mm), thickness the outline
 * layer's thickness hint (else the open part's); the group's shapes in it and its layer rows
 * placed with the outlines centred on its face. With `reuse` the open part (empty) is the first.
 */
function newParts(
  draft: Draft<ProjectDoc>,
  args: FileImportArgs,
  ctx: CommandContext,
  loaded: LoadedPart,
  port: Region2dPort,
  dxf: DxfImport,
  link: SourceLink,
  mode: 'layer' | 'outline',
  reuse: boolean,
  where: string,
): AppResult<{ parts: z.output<typeof ImportedPartSchema>[]; layers: DxfLayerRow[] }> {
  const parts: z.output<typeof ImportedPartSchema>[] = []
  const layers: DxfLayerRow[] = []
  const sources = sourcesOf(link, dxf.shapes)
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
      reuse && parts.length === 0 ? args.partId : undefined,
    )
    if (made.isErr()) return made
    const { partId, l } = made.unwrap()
    const sub = subImport(dxf, g.shapes)
    const added = writeShapes(
      draft,
      partId,
      port,
      l.units,
      sub.shapes,
      g.shapes.map((i) => sources[i]!),
      where,
    )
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

/** The last whole-face bottom facing's floor (IM10): where a bottom drawing's depths start. */
function bottomFacingFloor(ops: readonly Operation[]): string | undefined {
  const f = ops.findLast(
    (o) => o.kind === 'facing' && o.on === 'stock.bottom' && o.region === undefined,
  )
  return f === undefined ? undefined : `${f.id}.floor`
}
