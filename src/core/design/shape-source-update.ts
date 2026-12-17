/**
 * "Update from file" of imported shapes (IM5): `design.shape.import { update: { shapeIds } }`
 * re-reads the linked file with the stored read options, matches the new groups to the shapes
 * (the element or layer, then the order within it), replaces the matched shapes' items in place
 * (ids, names and every operation using them stay), marks the shapes whose group is gone, adds
 * new groups as new shapes, and moves each operation's `center` by the change of its anchor
 * point so the cut stays where the drawing puts it. Repeats (FR8) on replaced items are lost; the
 * diff counts them (`repeatsLost`). `preview` returns the same diff, writing
 * nothing. One undo step. Doc: docs/modes/import.md#change-detection-and-update
 */
import type { Draft } from 'immer'
import { z } from 'zod'
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import type { CommandContext } from '../commands/context'
import { quantityFromSource } from '../expression/quantity'
import type { Bounds2 } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import type { SvgShape } from '../import/svg'
import type { ProjectDoc } from '../project/document'
import type { Quantity } from '../quantity/quantity'
import { withWarnings, writeOperationList } from './commands'
import { groupKey, linkedSource, type LinkedSource } from './import-source'
import type { ImportSource } from './import-source.dto'
import type { LoadedPart } from './load'
import { mmSource } from './mesh-holes'
import { CENTRE_ANCHOR, fieldContext, type Operation, type Shape } from './operation'
import { orientedShape, shapeOrientation } from './placement'
import { definitionOf, resolveShape, shapeFromDTO, shapeSummary } from './shape'
import { ShapeIdSchema, type ShapeDTO } from './shape.dto'
import {
  drawnItems,
  READ_OPTIONS,
  sourcesOf,
  writeShapes,
  type FileImportArgs,
  type PreparedFile,
} from './shape-file-import'
import { draftShapes } from './shape-store'
import { SurfaceTable } from './surfaces'

const Size = z.tuple([z.number(), z.number()]).describe('mm')
const Measure = z.object({ size: Size, area: z.number().describe('mm²') })

export const SourceDiffSchema = z.object({
  path: z.string(),
  shapes: z.array(
    z.object({
      shapeId: ShapeIdSchema,
      name: z.string(),
      change: z.enum(['same', 'changed', 'gone']),
      before: Measure.optional(),
      after: Measure.optional(),
      moved: z.number().optional().describe('Bounds centre moved, mm'),
      repeatsLost: z
        .number()
        .int()
        .optional()
        .describe('Repeats (FR8) of replaced items, dropped by the update'),
    }),
  ),
  added: z.array(z.object({ name: z.string(), shapeId: ShapeIdSchema.optional() })),
  recentred: z.number().int().describe('Operation placements moved with their shape'),
})
export type SourceDiff = z.output<typeof SourceDiffSchema>

/** The read options a record stores, checked before they are repeated. */
const ReadOptionsSchema = z
  .object({
    unit: z.enum(['mm', 'in', 'px96', 'px72']).optional(),
    split: z.enum(['element', 'layer', 'file', 'loop']).optional(),
    joinTolerance: z.number().optional(),
    fitPolylines: z.boolean().optional(),
    keepCurves: z.boolean().optional(),
    fitTolerance: z.number().optional(),
    layers: z.array(z.string()).optional(),
  })
  .partial()

const notLinked = (i: number, message: string, rule: string, where: string) =>
  fail('input.malformed', `update.shapeIds[${i}]: ${message}`, {
    issues: [{ path: ['update', 'shapeIds', i], rule, message }],
    where,
  })

/**
 * The import args of an update: the shapes are the part's, linked to one file; the stored read
 * options with the given `path` (Locate) or the stored one.
 */
export function updateArgs(
  doc: ProjectDoc,
  args: FileImportArgs,
  where: string,
): AppResult<FileImportArgs> {
  const ids = args.update!.shapeIds
  const shapes = doc.parts[args.partId]?.shapes ?? []
  let first: LinkedSource | undefined
  for (const [i, id] of ids.entries()) {
    const s = shapes.find((x) => x.id === id)
    if (s === undefined) return notLinked(i, `no shape ${id} in this part`, 'unknownShape', where)
    if (s.source === undefined)
      return notLinked(i, `${id} was not imported from a file`, 'notLinked', where)
    const l = linkedSource(s.source)
    if (first !== undefined && l.path !== first.path)
      return notLinked(i, `${id} comes from another file`, 'oneSource', where)
    first ??= l
  }
  const stored = ReadOptionsSchema.safeParse(first!.options ?? {})
  // a record without Keep curves (DF457) fits, the default
  const options: Partial<FileImportArgs> = stored.success
    ? { ...stored.data, keepCurves: stored.data.keepCurves ?? false }
    : {}
  const given: Partial<FileImportArgs> = Object.fromEntries(
    READ_OPTIONS.flatMap((k) => (args[k] === undefined ? [] : [[k, args[k]]])),
  )
  const read: FileImportArgs = {
    partId: args.partId,
    path: args.path ?? first!.path,
    ...(first!.options === undefined ? given : options),
    update: args.update!,
  }
  return Ok(read)
}

/** A shape's size, area and bounds (mm). */
function measure(port: Region2dPort, dto: ShapeDTO) {
  return shapeFromDTO(dto)
    .andThen((named) => resolveShape(port, definitionOf(named.items)))
    .map(shapeSummary)
    .map((s) => {
      const b = s.bounds
      return {
        size: [r3(b.max[0] - b.min[0]), r3(b.max[1] - b.min[1])] as [number, number],
        area: r3(s.area),
        centre: [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2] as const,
      }
    })
}

const r3 = (v: number) => {
  const r = Math.round(v * 1000) / 1000
  return r === 0 ? 0 : r
}

/** The run of an update: the diff, and unless `preview` the shapes and operations written. */
export function runUpdate(
  draft: Draft<ProjectDoc>,
  args: FileImportArgs,
  ctx: CommandContext,
  loaded: LoadedPart,
  port: Region2dPort,
  prepared: PreparedFile,
  where: string,
) {
  const preview = args.update!.preview === true
  const ids = args.update!.shapeIds
  const drawn: readonly SvgShape[] =
    prepared.kind === 'svg' ? prepared.svg.shapes : prepared.dxf.shapes
  const sources = sourcesOf(prepared.link, drawn)
  const byKey = new Map(sources.map((s, i) => [groupKey(s.group ?? {}), i]))
  const partShapes = draft.parts[args.partId]!.shapes ?? []
  // plain copies: the draft's shapes are replaced below
  const before = new Map(
    ids.map((id) => [
      id,
      JSON.parse(JSON.stringify(partShapes.find((s) => s.id === id)!)) as ShapeDTO,
    ]),
  )
  const oldPath = linkedSource(before.get(ids[0]!)!.source!).path
  const diff: SourceDiff = { path: prepared.link.path, shapes: [], added: [], recentred: 0 }
  const after = new Map<string, ShapeDTO>()
  const used = new Set<number>()
  for (const [id, old] of before) {
    const key = groupKey(linkedSource(old.source!).group)
    const i = byKey.get(key)
    if (i === undefined || used.has(i)) {
      diff.shapes.push({ shapeId: id, name: old.name, change: 'gone' })
      continue
    }
    used.add(i)
    const items = drawnItems(port, loaded.units, drawn[i]!, partShapes, id, where)
    if (items.isErr()) return items
    const next: ShapeDTO = { ...old, items: items.unwrap(), source: sources[i]! }
    const m0 = measure(port, old)
    const m1 = measure(port, next)
    if (m0.isErr()) return Err(m0.unwrapErr().withContext(where))
    if (m1.isErr()) return Err(m1.unwrapErr().withContext(where))
    const a = m0.unwrap()
    const b = m1.unwrap()
    const changed = JSON.stringify(old.items) !== JSON.stringify(next.items)
    const repeats = old.items.filter((it) => it.repeat !== undefined).length
    if (changed) after.set(id, next)
    diff.shapes.push({
      shapeId: id,
      name: old.name,
      change: changed ? 'changed' : 'same',
      before: { size: a.size, area: a.area },
      after: { size: b.size, area: b.area },
      ...(changed
        ? { moved: r3(Math.hypot(b.centre[0] - a.centre[0], b.centre[1] - a.centre[1])) }
        : {}),
      // FR8: the file's items replace the stored ones, so their repeats go (the preview says so)
      ...(changed && repeats > 0 ? { repeatsLost: repeats } : {}),
    })
    if (!preview) replaceShape(draft, args.partId, next)
  }
  // new groups: in the elements (layers) the shapes came from, or any when they are the file's all
  const elements = new Set([...before.values()].map((s) => linkedSource(s.source!).group.element))
  const whole = Object.values(draft.parts).every((p) =>
    (p.shapes ?? []).every(
      (s) =>
        s.source === undefined ||
        linkedSource(s.source).path !== oldPath ||
        (p.id === args.partId && before.has(s.id)),
    ),
  )
  const fresh = drawn.flatMap((s, i) =>
    used.has(i) || !(whole || elements.has(sources[i]!.group?.element)) ? [] : [i],
  )
  let ops: readonly Operation[] = loaded.part.operations
  if (!preview) {
    for (const s of diff.shapes) if (s.change === 'gone') markGone(draft, args.partId, s.shapeId)
    const added = writeShapes(
      draft,
      args.partId,
      port,
      loaded.units,
      fresh.map((i) => drawn[i]!),
      fresh.map((i) => sources[i]!),
      where,
    )
    if (added.isErr()) return added
    diff.added.push(...added.unwrap().map((s) => ({ name: s.name, shapeId: s.id })))
    const moved = recentre(loaded, port, before, after, where)
    if (moved.isErr()) return moved
    ops = moved.unwrap().ops
    diff.recentred = moved.unwrap().count
    if (diff.recentred > 0) writeOperationList(draft.parts[args.partId]!.operations, ops)
  } else diff.added.push(...fresh.map((i) => ({ name: drawn[i]!.name })))
  const shapeIds = [
    ...diff.shapes.filter((s) => s.change !== 'gone').map((s) => s.shapeId),
    ...diff.added.flatMap((a) => (a.shapeId === undefined ? [] : [a.shapeId])),
  ]
  return withWarnings({ shapeIds, diff }, loaded, ops, ctx, where)
}

function replaceShape(draft: Draft<ProjectDoc>, partId: string, next: ShapeDTO) {
  const list = draftShapes(draft, partId)
  const i = list.findIndex((s) => s.id === next.id)
  list[i] = next
}

function markGone(draft: Draft<ProjectDoc>, partId: string, id: string) {
  const s = draftShapes(draft, partId).find((x) => x.id === id)
  if (s?.source !== undefined) s.source = { ...s.source, gone: true } as ImportSource
}

const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && Object.getPrototypeOf(v) === Object.prototype

/** A point of a box by the anchor (min, centre, max per axis). */
const anchorPoint = (b: Bounds2, a: { u: string; v: string }): [number, number] => [
  a.u === 'min' ? b.min[0] : a.u === 'max' ? b.max[0] : (b.min[0] + b.max[0]) / 2,
  a.v === 'min' ? b.min[1] : a.v === 'max' ? b.max[1] : (b.min[1] + b.max[1]) / 2,
]

/**
 * The operations with every placement of a changed shape (`{ kind: 'named', shapeId, center }`,
 * also a Line's paths) moved by the change of its anchor point in the oriented shape, so a
 * drawing point keeps its place on the face.
 */
function recentre(
  loaded: LoadedPart,
  port: Region2dPort,
  before: ReadonlyMap<string, ShapeDTO>,
  after: ReadonlyMap<string, ShapeDTO>,
  where: string,
): AppResult<{ ops: Operation[]; count: number }> {
  let count = 0
  let failed: AppResult<never> | undefined
  const resolver = SurfaceTable.build(loaded.part.operations, loaded.stock).resolver(
    0,
    loaded.variables,
  )
  const ctx = fieldContext('length', loaded.units)
  const shift = (q: Quantity, d: number): Quantity => {
    if (Math.abs(d) < 1e-9) return q
    const plain = /^\s*-?\d+(\.\d+)?\s*(mm)?\s*$/.test(q.source)
    const src = plain
      ? mmSource(q.canonical + d)
      : `${q.source} ${d < 0 ? '-' : '+'} ${mmSource(Math.abs(d))}`
    const r = quantityFromSource(src, ctx, resolver).orElse(() =>
      quantityFromSource(mmSource(q.canonical + d), ctx, resolver),
    )
    if (r.isErr()) {
      failed ??= Err(r.unwrapErr().withContext(where))
      return q
    }
    return r.unwrap()
  }
  const bounds = (dto: ShapeDTO, o: Shape) =>
    shapeFromDTO(dto).andThen((n) =>
      orientedShape(port, definitionOf(n.items), shapeOrientation(o)).map((x) => x.bounds),
    )
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      const out = v.map(walk)
      return out.some((x, i) => x !== v[i]) ? out : v
    }
    if (!isPlain(v)) return v
    const id = v['shapeId']
    if (v['kind'] === 'named' && typeof id === 'string' && after.has(id)) {
      const centre = v['center'] as [Quantity, Quantity]
      const b0 = bounds(before.get(id)!, v as unknown as Shape)
      const b1 = bounds(after.get(id)!, v as unknown as Shape)
      if (b0.isErr() || b1.isErr()) {
        failed ??= Err((b0.isErr() ? b0 : b1).unwrapErr().withContext(where))
        return v
      }
      const a = (v['anchor'] as { u: string; v: string } | undefined) ?? CENTRE_ANCHOR
      const p0 = anchorPoint(b0.unwrap(), a)
      const p1 = anchorPoint(b1.unwrap(), a)
      if (Math.abs(p1[0] - p0[0]) < 1e-9 && Math.abs(p1[1] - p0[1]) < 1e-9) return v
      count++
      return { ...v, center: [shift(centre[0], p1[0] - p0[0]), shift(centre[1], p1[1] - p0[1])] }
    }
    let changed = false
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) {
      const y = walk(x)
      if (y !== x) changed = true
      out[k] = y
    }
    return changed ? out : v
  }
  const ops = loaded.part.operations.map((op) => walk(op) as Operation)
  if (failed !== undefined) return failed
  return Ok({ ops, count })
}
